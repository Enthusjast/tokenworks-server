import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { migrateLegacyMemories } from '../lib/memory-migration.js'

async function homes(t) {
  const root = await mkdtemp(join(tmpdir(), 'tw-memory-')), home = join(root, 'new'), old = join(root, 'old')
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(home); await mkdir(old)
  return { home, old }
}
// The 0.2.109 plugin's storage domain layout; the WAL stays un-checkpointed while the handle is open.
function legacyDatabase(old, rows) {
  const db = new DatabaseSync(join(old, 'memory.sqlite3'))
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE units (name TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT; CREATE TABLE u_local_memory_records (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT; INSERT INTO units VALUES ('local_memory', 1)")
  const insert = db.prepare('INSERT INTO u_local_memory_records VALUES (?, ?)')
  for (const [key, value] of rows) insert.run(key, typeof value === 'string' ? value : JSON.stringify(value))
  return db
}
const memory = (content, extra = {}) => ({ id: content, content, kind: 'fact', tags: [], scope: 'user', project: null, importance: 2, sources: [], ...extra })

test('old memories go through importData once; damaged rows are left out and the old file is not changed', async t => {
  const { home, old } = await homes(t)
  const db = legacyDatabase(old, [['a', memory('likes Chinese answers')], ['b', memory('studies physics', { userPinnedAt: '2026-11-01T00:00:00.000Z' })],
    ['c', '{broken'], ['d', memory('   ')], ['e', [1, 2]]])
  // Closed in the test body: Windows cannot remove the folder while the handle is open.
  try {
  const before = await readFile(join(old, 'memory.sqlite3'))
  const sent = []
  const importData = async document => {
    const parsed = JSON.parse(document)
    assert.equal(parsed.format, 'dsh-local-memory')
    sent.push(...parsed.records.map(row => [row.content, row.userPinnedAt ?? null]))
    return { imported: parsed.records.length, merged: 0, skipped: 0 }
  }
  const logs = []
  const result = await migrateLegacyMemories({ home, findSource: async () => old, importData, log: line => logs.push(line) })
  assert.deepEqual(result, { found: 2, imported: 2, merged: 0, skipped: 0, failed: 0 })
  assert.deepEqual(sent, [['likes Chinese answers', null], ['studies physics', '2026-11-01T00:00:00.000Z']])
  assert.match(logs[0], /memories found=2 imported=2/)
  assert.deepEqual(await readFile(join(old, 'memory.sqlite3')), before)
  assert.deepEqual((await readdir(home)).filter(name => name.startsWith('.memory-migration-')), [])
  assert.equal(await migrateLegacyMemories({ home, findSource: async () => old, importData }), null)
  assert.equal(sent.length, 2)
  } finally { db.close() }
})

test('a refused import is tried again on later starts, at most three times', async t => {
  const { home, old } = await homes(t)
  const db = legacyDatabase(old, [['a', memory('one')]])
  let calls = 0
  const importData = async () => { calls++; throw new Error('storage busy') }
  try {
    for (let run = 0; run < 3; run++) assert.equal((await migrateLegacyMemories({ home, findSource: async () => old, importData })).failed, 1)
    assert.equal(await migrateLegacyMemories({ home, findSource: async () => old, importData }), null)
    assert.equal(calls, 3)
  } finally { db.close() }
})

test('another source keeps its own record and is imported again when its key changes', async t => {
  const { home } = await homes(t)
  // 用户自装的记忆插件把库放在新数据目录里，与 0.2.109 同一格式。
  const db = legacyDatabase(home, [['a', memory('one')]])
  let calls = 0
  const importData = async document => { calls++; return { imported: JSON.parse(document).records.length } }
  const options = { home, findSource: async () => home, importData, marker: '.tokenworks-user-memory-import.json', label: 'user-memories' }
  try {
    const logs = []
    assert.equal((await migrateLegacyMemories({ ...options, key: '2026-11-15T08:00:00.000Z', log: line => logs.push(line) })).imported, 1)
    assert.match(logs[0], /^tokenworks-import: user-memories found=1 imported=1/)
    assert.equal(await migrateLegacyMemories({ ...options, key: '2026-11-15T08:00:00.000Z' }), null)
    assert.equal(JSON.parse(await readFile(join(home, '.tokenworks-user-memory-import.json'), 'utf8')).key, '2026-11-15T08:00:00.000Z')
    // 再装、再被停用一次：重新导入（相同内容由插件合并）。109 的导入记录不受影响。
    assert.equal((await migrateLegacyMemories({ ...options, key: '2026-11-20T08:00:00.000Z' })).imported, 1)
    assert.equal(calls, 2)
    await assert.rejects(readFile(join(home, '.tokenworks-memory-migration.json'), 'utf8'), { code: 'ENOENT' })
  } finally { db.close() }
})

test('without old data nothing is recorded; an old home without memories, or with another database, is done at once', async t => {
  const { home, old } = await homes(t)
  const importData = async () => assert.fail('nothing to import')
  assert.equal(await migrateLegacyMemories({ home, findSource: async () => null, importData }), null)
  await assert.rejects(readFile(join(home, '.tokenworks-memory-migration.json'), 'utf8'), { code: 'ENOENT' })
  assert.deepEqual(await migrateLegacyMemories({ home, findSource: async () => old, importData }), { found: 0, imported: 0, merged: 0, skipped: 0, failed: 0 })
  const other = await homes(t), db = new DatabaseSync(join(other.old, 'memory.sqlite3'))
  db.exec('CREATE TABLE unrelated (x TEXT)'); db.close()
  assert.equal((await migrateLegacyMemories({ home: other.home, findSource: async () => other.old, importData })).found, 0)
})
