import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import * as persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { importLegacyData } from '../migration/import-legacy-data.mjs'
import { PersonalSkillStore } from '../../edition/plugins/dsh-skill-manager/lib/core.js'

const local = fileURLToPath(new URL('../../.local/', import.meta.url))
async function fixture(t) {
  await mkdir(local, { recursive: true })
  const root = await mkdtemp(join(local, 'import-test-'))
  t.after(async () => { assert.equal(dirname(resolve(root)), resolve(local)); await rm(root, { recursive: true }) })
  const source = join(root, 'old'), target = join(root, 'new')
  await mkdir(join(source, 'sessions'), { recursive: true })
  await mkdir(join(source, 'profiles/desktop-017'), { recursive: true })
  await writeFile(join(source, 'profiles/desktop-017/cordis.patch.yml'), JSON.stringify([
    { id: 'tokenworks-guide', config: { tourSeen: true } },
    { id: 'dsh-mail-assistant', config: { email: 'synthetic@example.com' } },
  ]))
  return { root, source, target }
}
test('copies valid sessions and attachment bytes, preserves backup and reports unsupported preferences', async t => {
  const { source, target } = await fixture(t)
  const ctx = new Context()
  try {
    await ctx.plugin(persistence, { root: join(source, 'sessions') })
    const handle = await ctx.sessionPersistence.create({ id: 'legacy-import-test', version: 4, createdAt: 1000, isSeeded: false })
    await handle.flush()
    await handle.close()
  } finally { await ctx.fiber.dispose() }
  await mkdir(join(source, 'attachments/v1'), { recursive: true })
  await writeFile(join(source, 'attachments/v1/synthetic.bin'), Buffer.from([1, 2, 3]))
  const result = await importLegacyData(source, target)
  assert.equal(result.sessions, 1)
  assert.deepEqual(result.retainedPreferences, ['dsh-mail-assistant'])
  for (const root of [source, target, result.backup]) assert.deepEqual(await readFile(join(root, 'attachments/v1/synthetic.bin')), Buffer.from([1, 2, 3]))
  assert.deepEqual(JSON.parse(await readFile(join(target, 'profiles/desktop/cordis.patch.yml'))), [{ id: 'tokenworks-guide', config: { tourSeen: true } }])
  assert.equal(JSON.parse(await readFile(join(result.backup, 'profiles/desktop-017/cordis.patch.yml'))).length, 2)
})
test('refuses an existing destination without changing its files', async t => {
  const { source, target } = await fixture(t)
  await mkdir(target)
  await writeFile(join(target, 'keep.txt'), 'unchanged')
  await assert.rejects(importLegacyData(source, target), /already exists/)
  assert.equal(await readFile(join(target, 'keep.txt'), 'utf8'), 'unchanged')
})

for (const capacity of [4, 65, Number.MAX_SAFE_INTEGER]) test(`preserves saved child capacity ${capacity} separately from the request limit`, async t => {
  const { source, target } = await fixture(t)
  const original = [{ id:'subagent', config:{maxActiveSubagents:capacity} }, { id:'eduwork-concurrency', config:{maxConcurrentRequests:1} }]
  await writeFile(join(source,'profiles/desktop-017/cordis.patch.yml'),JSON.stringify(original))
  const result=await importLegacyData(source,target)
  assert.deepEqual(JSON.parse(await readFile(join(target,'profiles/desktop/cordis.patch.yml'))),original)
  assert.deepEqual(JSON.parse(await readFile(join(result.backup,'profiles/desktop-017/cordis.patch.yml'))),original)
})

test('rejects invalid saved child capacities before publishing the import', async t => {
  const { source, target } = await fixture(t)
  for (const value of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'2',null]) {
    await writeFile(join(source,'profiles/desktop-017/cordis.patch.yml'),JSON.stringify([{id:'subagent',config:{maxActiveSubagents:value}}]))
    await assert.rejects(importLegacyData(source,target),/Unsupported preferences/)
  }
})

test('preserves explicit skill preferences and canonicalizes retired names', async t => {
  const { source, target } = await fixture(t)
  const original = [{id:'chatecnu-skills',config:{disabled:['documents'],enabled:['cad-drawings'],defaultDisabled:['cad-drawings']}}]
  await writeFile(join(source,'profiles/desktop-017/cordis.patch.yml'),JSON.stringify(original))
  const result=await importLegacyData(source,target)
  assert.deepEqual(JSON.parse(await readFile(join(target,'profiles/desktop/cordis.patch.yml'))),[
    {id:'chatecnu-skills',config:{disabled:['artifact-documents'],enabled:['cad-drawings'],defaultDisabled:['cad-drawings']}},
  ])
  assert.deepEqual(JSON.parse(await readFile(join(result.backup,'profiles/desktop-017/cordis.patch.yml'))),original)
})

test('rejects malformed saved skill preferences before publishing the import', async t => {
  const { source, target } = await fixture(t)
  for(const config of [{disabled:'documents'},{enabled:['../outside']},{disabled:[5]},{unexpected:[]}]){
    await writeFile(join(source,'profiles/desktop-017/cordis.patch.yml'),JSON.stringify([{id:'chatecnu-skills',config}]))
    await assert.rejects(importLegacyData(source,target),/Unsupported preferences/)
  }
})

test('empty and partial old skill preferences retain the current default-off CAD policy', async t => {
  for (const config of [{},{disabled:['documents']}]) {
    const { source, target }=await fixture(t)
    await writeFile(join(source,'profiles/desktop-017/cordis.patch.yml'),JSON.stringify([{id:'chatecnu-skills',config}]))
    await importLegacyData(source,target)
    const rows=JSON.parse(await readFile(join(target,'profiles/desktop/cordis.patch.yml')))
    assert.deepEqual(rows,Object.keys(config).length
      ?[{id:'chatecnu-skills',config:{disabled:['artifact-documents'],defaultDisabled:['cad-drawings']}}]:[])
  }
})

test('backs up and imports personal skill definitions and resources without rewriting them', async t => {
  const { source, target } = await fixture(t)
  const store = new PersonalSkillStore(source)
  await store.create({ name: 'legacy-personal-skill', description: 'Synthetic imported skill', instructions: 'Read references/example.md.' })
  await mkdir(join(source, 'skills/legacy-personal-skill/references'))
  await writeFile(join(source, 'skills/legacy-personal-skill/references/example.md'), 'Synthetic resource bytes\n')
  const result = await importLegacyData(source, target)
  assert.deepEqual((await new PersonalSkillStore(target).list()).skills.map(skill => skill.name), ['legacy-personal-skill'])
  const manifest = JSON.parse(await readFile(join(result.backup, 'backup-manifest.json')))
  for (const file of ['skills/legacy-personal-skill/SKILL.md', 'skills/legacy-personal-skill/references/example.md']) {
    const original = await readFile(join(source, file))
    assert.deepEqual(await readFile(join(target, file)), original)
    assert.deepEqual(await readFile(join(result.backup, file)), original)
    assert.ok(manifest.files[file.replaceAll('/', process.platform === 'win32' ? '\\' : '/')])
  }
})

test('refuses a personal skill resource junction before taking a data snapshot', async t => {
  const { root, source, target } = await fixture(t)
  const outside = join(root, 'outside')
  await mkdir(outside)
  await mkdir(join(source, 'skills/linked-skill'), { recursive: true })
  await symlink(outside, join(source, 'skills/linked-skill/references'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(importLegacyData(source, target), /symbolic link/)
  assert.deepEqual(await readdir(outside), [])
  assert.equal((await readdir(root)).includes('new'), false)
})
test('rejects a linked profile directory before reading data outside the source', async t => {
  const { root, source, target } = await fixture(t)
  const linked = join(root, 'linked-old')
  await mkdir(linked)
  await symlink(join(source, 'profiles'), join(linked, 'profiles'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(importLegacyData(linked, target), /symbolic link/)
})
test('corrupt session data retains the backup and does not create the destination', async t => {
  const { root, source, target } = await fixture(t)
  const broken = 'sessions/_no-cwd/corrupt/session.v4.jsonl.zstd'
  await mkdir(dirname(join(source, broken)), { recursive: true })
  await writeFile(join(source, broken), 'not a session')
  await assert.rejects(importLegacyData(source, target), /validation failed/)
  const entries = await readdir(root)
  assert.equal(entries.includes('new'), false)
  const backup = entries.find(name => name.startsWith('new.backup-'))
  assert.ok(backup)
  assert.equal(await readFile(join(root, backup, broken), 'utf8'), 'not a session')
})
test('rejects malformed workspace storage before publishing the imported home', async t => {
  const { root, source, target } = await fixture(t)
  await mkdir(join(source, 'storages'))
  await writeFile(join(source, 'storages/workspace.json'), JSON.stringify({ unit: { name: 'workspace', version: 2 }, tables: [], global: null }))
  await assert.rejects(importLegacyData(source, target), /validation failed/)
  assert.equal((await readdir(root)).includes('new'), false)
})
