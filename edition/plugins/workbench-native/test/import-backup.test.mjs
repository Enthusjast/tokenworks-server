import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm, readdir, symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {DataImporter, openImportStore} from '../lib/data-import.js'
import {loadImportFormats} from '../lib/import-inspection.js'

async function fixture(t, direct = false, cwdKind = 'project') {
  const root = await mkdtemp(join(tmpdir(), 'tokenworks-import-backup-'))
  let src, dst, importer
  t.after(async () => {
    await importer?.close(); await src?.close(); await dst?.close()
    await rm(root, {recursive:true, force:true})
  })
  const source = join(root, 'old'), sourceHome = direct ? source : join(source, 'data/dsh')
  const home = join(root, 'new'), workspace = join(source, 'project')
  await mkdir(home); await mkdir(workspace, {recursive:true})
  await mkdir(join(sourceHome, 'attachments'), {recursive:true})
  await writeFile(join(sourceHome, 'attachments/file.txt'), 'original attachment')
  await writeFile(join(workspace, 'note.txt'), 'original project')
  await writeFile(join(sourceHome, 'credentials.json'), 'synthetic credential must not transfer')
  src = await openImportStore(join(sourceHome, 'sessions')); dst = await openImportStore(join(home, 'sessions'))
  const formats = await loadImportFormats()
  const cwd = cwdKind === 'absent' ? {} : {cwd:cwdKind === 'program' ? source : workspace}
  const handle = await src.persistence.create({version:formats.currentVersion,id:'backup-session',createdAt:100,...cwd,isSeeded:false,delegationDepth:0,agentPreset:'standard'})
  await handle.append([{seq:0,type:'session/title',time:100,data:{title:join(sourceHome, 'attachments/file.txt'),messageSeqs:[],source:{kind:'user'}}}])
  await handle.flush(); await handle.close()
  importer = new DataImporter({home, persistence:dst.persistence})
  return {source, sourceHome, workspace, home, dst, importer}
}

for (const direct of [false, true]) test(`retains the inspected session and attachment backup before importing ${direct ? 'a data directory' : 'a program directory'}`, async t => {
  const {source, sourceHome, workspace, home, dst, importer} = await fixture(t, direct)
  importer.preview(source); await importer.running
  assert.equal(importer.status().state, 'ready', JSON.stringify(importer.status()))
  assert.deepEqual(await dst.persistence.list(), [])
  // Confirmation consumes the inspected snapshot even if source files change later.
  await writeFile(join(sourceHome, 'attachments/file.txt'), 'later attachment')
  if (!direct) await writeFile(join(workspace, 'note.txt'), 'later project')
  importer.start(importer.status().id); await importer.running
  const status = importer.status()
  assert.equal(status.state, 'complete', JSON.stringify(status))
  const manifest = JSON.parse(await readFile(join(status.backup, 'snapshot.json'), 'utf8'))
  assert.ok(manifest.some(row => row.source.endsWith('.jsonl.zstd')))
  assert.ok(!manifest.some(row => row.source.endsWith('credentials.json')))
  for (const row of manifest) assert.equal(createHash('sha256').update(await readFile(join(status.backup, row.file))).digest('hex'), row.sha256)
  const imported = await dst.persistence.open('backup-session', 'read')
  try {
    const {events} = await imported.read()
    assert.equal(await readFile(events[0].data.title, 'utf8'), 'original attachment')
    if (!direct) assert.equal(await readFile(join(imported.header.cwd, 'note.txt'), 'utf8'), 'original project')
  } finally { await imported.close() }
  assert.equal(await readFile(join(sourceHome, 'attachments/file.txt'), 'utf8'), 'later attachment')
  await importer.close()
  assert.ok((await readdir(join(home, 'imports'))).includes(`backup-${status.id}`), 'backup survives completion and disposal')
})

test('cancelling a preview discards only staging and never publishes sessions', async t => {
  const {source, home, dst, importer} = await fixture(t)
  importer.preview(source); await importer.running
  assert.equal(importer.status().state, 'ready')
  await importer.cancel()
  assert.deepEqual(await dst.persistence.list(), [])
  assert.ok(!(await readdir(join(home, 'imports'))).some(name => name.startsWith('.staging-') || name.startsWith('backup-')))
})

test('a new preview survives cancellation finishing removal of the previous snapshot', async t => {
  const {source, importer} = await fixture(t)
  importer.preview(source); await importer.running
  const oldId = importer.status().id
  const cancelled = importer.cancel()
  const next = importer.preview(source)
  await Promise.all([cancelled, importer.running])
  assert.notEqual(next.id, oldId)
  assert.equal(importer.status().id, next.id)
  assert.equal(importer.status().state, 'ready', JSON.stringify(importer.status()))
})

for (const direct of [false,true]) test(`imports a session without cwd from ${direct ? 'a data home' : 'a program root'} into an empty workspace`, async t => {
  const {source, dst, importer} = await fixture(t, direct, 'absent')
  importer.preview(source); await importer.running
  importer.start(importer.status().id); await importer.running
  assert.equal(importer.status().imported, 1, JSON.stringify(importer.status()))
  const imported = await dst.persistence.open('backup-session', 'read')
  try { assert.deepEqual(await readdir(imported.header.cwd), []) } finally { await imported.close() }
})

test('a program-root workspace never copies the source data home or its credentials', async t => {
  const {source, sourceHome, dst, importer} = await fixture(t, false, 'program')
  importer.preview(source); await importer.running
  importer.start(importer.status().id); await importer.running
  const job = importer.status()
  assert.equal(job.imported, 1, JSON.stringify(job))
  const manifest = JSON.parse(await readFile(join(job.backup, 'snapshot.json'), 'utf8'))
  assert.ok(!manifest.some(row => row.source === join(sourceHome, 'credentials.json')))
  const imported = await dst.persistence.open('backup-session', 'read')
  try { assert.deepEqual(await readdir(imported.header.cwd), []) } finally { await imported.close() }
})

test('an intermediate attachment junction cannot redirect imported writes', async t => {
  const {source, home, dst, importer} = await fixture(t)
  const outside = join(home, 'outside'); await mkdir(outside)
  await mkdir(join(home, 'attachments'))
  await symlink(outside, join(home, 'attachments/imports'), 'junction')
  importer.preview(source); await importer.running
  importer.start(importer.status().id); await importer.running
  assert.equal(importer.status().state, 'error', JSON.stringify(importer.status()))
  assert.deepEqual(await dst.persistence.list(), [])
  assert.deepEqual(await readdir(outside), [])
})
