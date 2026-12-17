import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLegacyRegistry, placeImported, placeExisting, restoreLegacyArchive, archiveNotice, detachSubagentSessions } from '../lib/legacy-archive.js'

async function oldHome(t, state) {
  const root = await mkdtemp(join(tmpdir(), 'tw-archive-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'old', 'storages'), { recursive: true })
  if (state !== undefined) await writeFile(join(root, 'old', 'storages', 'workspace.json'), typeof state === 'string' ? state : JSON.stringify(state))
  return { root, old: join(root, 'old') }
}
const state = { unit: { name: 'workspace', version: 1 }, global: { archivedSessionIds: ['a-listed', 'a-orphan', 7], pinnedSessionIds: ['open'] },
  tables: { workspaces: { w1: { path: '/p', title: 'p', sessionIds: ['open', 'a-listed'] } } } }

test('reads the archive set and the listed sessions of the old version', async t => {
  const { old } = await oldHome(t, state), legacy = await readLegacyRegistry(old)
  assert.deepEqual([...legacy.archived], ['a-listed', 'a-orphan'])
  assert.deepEqual([...legacy.listed], ['open', 'a-listed'])
  assert.deepEqual([...legacy.pinned], ['open'])
})

test('a missing, damaged or linked file reads as nothing archived', async t => {
  for (const content of [undefined, '{', '[]', JSON.stringify({ global: { archivedSessionIds: 'x' }, tables: { workspaces: [] } })]) {
    const { old } = await oldHome(t, content), legacy = await readLegacyRegistry(old)
    assert.equal(legacy.archived.size + legacy.listed.size, 0)
  }
  const { root, old } = await oldHome(t)
  await writeFile(join(root, 'real.json'), JSON.stringify(state))
  // Windows without Developer Mode refuses file symbolic links to ordinary users; the other cases still ran.
  try { await symlink(join(root, 'real.json'), join(old, 'storages', 'workspace.json')) } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.diagnostic('file symbolic links unavailable')
    throw error
  }
  assert.equal((await readLegacyRegistry(old)).archived.size, 0)
})

test('a new import attaches and archives as the old version had it', async t => {
  const { old } = await oldHome(t, state), legacy = await readLegacyRegistry(old)
  const run = async (id, parentSession, origin) => { const calls = []; await placeImported(legacy, { id, parentSession, ...(origin ? { origin } : {}) }, { register: async () => calls.push('register'), archive: async () => calls.push('archive'), pin: async () => calls.push('pin') }); return calls }
  assert.deepEqual(await run('open'), ['register', 'pin'])
  assert.deepEqual(await run('a-listed'), ['register', 'archive'])
  assert.deepEqual(await run('a-orphan'), ['archive'])
  // Forked ordinary conversations stay registered; sub-agent children belong to their parent catalog, never a workspace.
  assert.deepEqual(await run('forked', 'open'), ['register'])
  assert.deepEqual(await run('sub-agent', 'open', 'subagent'), [])
  assert.deepEqual(await run('removed-workspace'), [])
  // Without a usable old list every ordinary session is shown, while sub-agent children still stay out of workspaces.
  const none = await readLegacyRegistry(join(old, 'missing'))
  const calls = []; await placeImported(none, { id: 'removed-workspace' }, { register: async () => calls.push('register'), archive: async () => calls.push('archive') })
  assert.deepEqual(calls, ['register'])
  const subCalls = []; await placeImported(none, { id: 'sub-agent', parentSession: 'open', origin: 'subagent' }, { register: async () => subCalls.push('register'), archive: async () => subCalls.push('archive') })
  assert.deepEqual(subCalls, [])
})

test('a session met again is not archived again and an orphan or sub-agent gets no workspace', async t => {
  const { old } = await oldHome(t, state), legacy = await readLegacyRegistry(old)
  const run = async (id, extra = {}) => { let n = 0; await placeExisting(legacy, { id, ...extra }, { register: async () => { n++ } }); return n }
  assert.deepEqual([await run('open'), await run('a-listed'), await run('a-orphan'), await run('removed-workspace'), await run('sub-agent', { parentSession: 'open', origin: 'subagent' })], [1, 1, 0, 0, 0])
})

function fakeRegistry(workspaces, busy = new Set()) {
  const registry = { archivedSessionIds: [], deleted: [],
    async archiveSession(id) { if (busy.has(id)) throw new Error('active'); registry.archivedSessionIds.push(id) },
    async resolveByPath(path) { return workspaces.find(row => row.path === path && !registry.deleted.includes(row.id)) },
    async delete(id) { registry.deleted.push(id); return true } }
  return registry
}

test('repairs an earlier import once: archives, and removes a workspace made only for archived orphans', async t => {
  const { root, old } = await oldHome(t, { ...state, global: { archivedSessionIds: ['a-listed', 'a-orphan', 'a-orphan2'] } })
  const home = join(root, 'home'); await mkdir(join(home, 'imports'), { recursive: true })
  await writeFile(join(home, 'imports', 'sessions.json'), JSON.stringify({ 'open:f1': 'open', 'a-listed:f2': 'a-listed', 'a-orphan:f3': 'new-orphan', 'a-orphan2:f4': 'a-orphan2', 'gone:f5': 'gone' }))
  const workspaces = [{ id: 'w-kept', path: '/p', sessionIds: ['open', 'a-listed'] }, { id: 'w-orphans', path: '/q', sessionIds: ['new-orphan'] }, { id: 'w-mixed', path: '/r', sessionIds: ['a-orphan2', 'later'] }]
  const registry = fakeRegistry(workspaces), cwd = { 'new-orphan': '/q', 'a-orphan2': '/r', 'a-listed': '/p' }, lines = []
  const options = { home, findSource: async () => old, registry, cwdOf: async id => cwd[id], lastActivity: async () => 0, log: line => lines.push(line) }
  assert.deepEqual(await restoreLegacyArchive(options), { archived: 3, kept: 0, gone: 0, failed: 0, workspaces: 1 })
  assert.deepEqual(registry.archivedSessionIds, ['a-listed', 'new-orphan', 'a-orphan2'])
  assert.deepEqual(registry.deleted, ['w-orphans'])
  assert.match(lines[0], /^tokenworks-import: archive restored=3 kept=0 gone=0 failed=0 workspaces=1$/)
  // A later start does nothing, so a conversation the user restores afterwards stays restored.
  registry.archivedSessionIds.length = 0
  assert.equal(await restoreLegacyArchive(options), null)
  assert.deepEqual(registry.archivedSessionIds, [])
  assert.equal(JSON.parse(await readFile(join(home, '.tokenworks-archive-restore.json'), 'utf8')).archived, 3)
})

test('a running conversation leaves the repair to the next start; no import means nothing to do', async t => {
  const { root, old } = await oldHome(t, state)
  const home = join(root, 'home'); await mkdir(join(home, 'imports'), { recursive: true })
  const registry = fakeRegistry([], new Set(['a-listed']))
  const options = { home, findSource: async () => old, registry, cwdOf: async () => undefined, lastActivity: async () => undefined }
  assert.equal(await restoreLegacyArchive(options), null)
  await writeFile(join(home, 'imports', 'sessions.json'), JSON.stringify({ 'a-listed:f': 'a-listed', 'a-orphan:g': 'a-orphan' }))
  assert.deepEqual(await restoreLegacyArchive(options), { archived: 1, kept: 0, gone: 0, failed: 1, workspaces: 0 })
  registry.archiveSession = async id => { registry.archivedSessionIds.push(id) }
  assert.deepEqual(await restoreLegacyArchive(options), { archived: 1, kept: 0, gone: 0, failed: 0, workspaces: 0 })
  assert.equal(await restoreLegacyArchive(options), null)
})

test('leaves a conversation the user went on with after the import, and tells the total once the repair is done', async t => {
  const { root, old } = await oldHome(t, { ...state, global: { archivedSessionIds: ['a-listed', 'a-orphan', 'a-orphan2', 'damaged'] } })
  const home = join(root, 'home'), imported = new Date('2026-11-10T08:00:00Z')
  await mkdir(join(home, 'imports', 'backup-later'), { recursive: true }); await mkdir(join(home, 'imports', 'backup-first'))
  await utimes(join(home, 'imports', 'backup-first'), imported, imported)
  await writeFile(join(home, 'imports', 'sessions.json'), JSON.stringify({ 'a-listed:f2': 'a-listed', 'a-orphan:f3': 'new-orphan',
    'a-orphan2:f4': 'a-orphan2', 'damaged:f5': 'damaged' }))
  const workspaces = [{ id: 'w-orphans', path: '/q', sessionIds: ['new-orphan'] }]
  // a-listed: last message before the import; new-orphan: the user wrote in 0.2.201; a-orphan2: running on the first
  // start; damaged: its log cannot be read, so it is archived as before.
  const last = { 'a-listed': imported.getTime() - 60_000, 'new-orphan': imported.getTime() + 86_400_000 }
  const registry = fakeRegistry(workspaces, new Set(['a-orphan2'])), lines = []
  const options = { home, findSource: async () => old, registry, cwdOf: async () => '/q', log: line => lines.push(line),
    lastActivity: async id => { if (id === 'damaged') throw new Error('bad log'); return last[id] } }
  assert.deepEqual(await restoreLegacyArchive(options), { archived: 2, kept: 1, gone: 0, failed: 1, workspaces: 0 })
  assert.deepEqual(registry.archivedSessionIds, ['a-listed', 'damaged'])
  // The continued conversation keeps its workspace listed.
  assert.deepEqual(registry.deleted, [])
  const notice = archiveNotice({ home })
  assert.equal(await notice.pending(), 0, 'not told before the repair is done')
  registry.archiveSession = async id => { registry.archivedSessionIds.push(id) }
  assert.deepEqual(await restoreLegacyArchive(options), { archived: 1, kept: 1, gone: 0, failed: 0, workspaces: 0 })
  assert.deepEqual(registry.archivedSessionIds, ['a-listed', 'damaged', 'a-orphan2'])
  assert.match(lines.at(-1), /^tokenworks-import: archive restored=1 kept=1 gone=0 failed=0 workspaces=0$/)
  assert.equal(await restoreLegacyArchive(options), null)

  // Both runs count; a count the user was not shown stays pending.
  assert.equal(await notice.pending(), 3)
  await notice.acknowledge(2)
  assert.equal(await notice.pending(), 3)
  await notice.acknowledge(3)
  assert.equal(await notice.pending(), 0)
  assert.equal(await archiveNotice({ home: join(root, 'nowhere') }).pending(), 0)
})

test('a repair that keeps failing stops after three starts', async t => {
  const { root, old } = await oldHome(t, state)
  const home = join(root, 'home'); await mkdir(join(home, 'imports'), { recursive: true })
  await writeFile(join(home, 'imports', 'sessions.json'), JSON.stringify({ 'a-listed:f': 'a-listed' }))
  const registry = fakeRegistry([], new Set(['a-listed']))
  const options = { home, findSource: async () => old, registry, cwdOf: async () => undefined, lastActivity: async () => undefined }
  for (let run = 0; run < 3; run++) assert.equal((await restoreLegacyArchive(options)).failed, 1)
  assert.equal(await restoreLegacyArchive(options), null)
})

test('the archived count written by 0.2.203 is told too; nothing archived tells nothing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tw-archive-notice-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, '.tokenworks-archive-restore.json'), JSON.stringify({ schemaVersion: 1, archived: 4, failed: 0, workspaces: 1 }))
  const notice = archiveNotice({ home: root })
  assert.equal(await notice.pending(), 4)
  await notice.acknowledge(4)
  assert.equal(await notice.pending(), 0)
  await writeFile(join(root, '.tokenworks-archive-restore.json'), JSON.stringify({ schemaVersion: 1, archived: 0 }))
  await rm(join(root, '.tokenworks-archive-notice.json'))
  assert.equal(await notice.pending(), 0)
  await notice.acknowledge(0)
  await assert.rejects(readFile(join(root, '.tokenworks-archive-notice.json')), { code: 'ENOENT' })
})

test('a conversation the user deleted since is not a failure, and the repair finishes', async t => {
  const { root, old } = await oldHome(t, { ...state, global: { archivedSessionIds: ['a-listed', 'a-orphan', 'a-orphan2'] } })
  const home = join(root, 'home'); await mkdir(join(home, 'imports'), { recursive: true })
  await writeFile(join(home, 'imports', 'sessions.json'), JSON.stringify({ 'a-listed:f2': 'a-listed', 'a-orphan:f3': 'deleted', 'a-orphan2:f4': 'raced' }))
  const registry = fakeRegistry([]), lines = []
  const unknown = Object.assign(new Error('no such session'), { name: 'WorkspaceUnknownSessionError' })
  const archive = registry.archiveSession
  registry.archiveSession = async id => { if (id === 'raced') throw unknown; return archive(id) }
  const options = { home, findSource: async () => old, registry, cwdOf: async () => undefined, log: line => lines.push(line),
    lastActivity: async id => id === 'deleted' ? null : 0 }
  assert.deepEqual(await restoreLegacyArchive(options), { archived: 1, kept: 0, gone: 2, failed: 0, workspaces: 0 })
  assert.equal(await restoreLegacyArchive(options), null)
  // Other failures name their kind in the log, without ids or paths.
  await rm(join(home, '.tokenworks-archive-restore.json'))
  registry.archivedSessionIds.length = 0
  registry.archiveSession = async () => { throw Object.assign(new Error('active /secret/path'), { name: 'WorkspaceActiveSessionError' }) }
  await restoreLegacyArchive(options)
  assert.match(lines.at(-1), /failed=2 \(WorkspaceActiveSessionError=2\) workspaces=0$/)
})

test('detaches sub-agent sessions from workspaces without touching ordinary or forked sessions', async () => {
  let listed = 0
  const emptyRegistry = { list: () => [{ sessionIds: [] }] }
  const persistence = { async list() { listed++; return [] } }
  assert.deepEqual(await detachSubagentSessions({ registry: emptyRegistry, persistence }), { detached: 0, failed: 0 })
  assert.equal(listed, 0, 'empty workspace memberships skip persistence scan')

  const makeWorkspace = (ids, failId) => {
    const ws = { sessionIds: [...ids], async detachSession(id) {
      if (id === failId) throw new Error('detach failed /secret/path')
      ws.sessionIds = ws.sessionIds.filter(row => row !== id)
    } }
    return ws
  }
  const w1 = makeWorkspace(['parent', 'sub-stored', 'forked', 'sub-live']), w2 = makeWorkspace(['sub-fail', 'other'], 'sub-fail')
  const lines = []
  const result = await detachSubagentSessions({
    registry: { list: () => [w1, w2] },
    sessions: { list: () => [{ header: { id: 'sub-live', origin: 'subagent' } }] },
    persistence: { async list() {
      return [
        { header: { id: 'parent' } },
        { header: { id: 'forked', parentSession: 'parent' } },
        { header: { id: 'sub-stored', parentSession: 'parent', origin: 'subagent' } },
        { header: { id: 'sub-fail', parentSession: 'other', origin: 'subagent' } },
        { header: { id: 'unattached-sub', parentSession: 'parent', origin: 'subagent' } },
      ]
    } },
    log: line => lines.push(line),
  })
  assert.deepEqual(result, { detached: 2, failed: 1 })
  assert.deepEqual(w1.sessionIds, ['parent', 'forked'])
  assert.deepEqual(w2.sessionIds, ['sub-fail', 'other'])
  assert.deepEqual(lines, ['tokenworks-import: subagents detached=2 failed=1'])

  const abort = new AbortController(); abort.abort()
  assert.deepEqual(await detachSubagentSessions({ registry: { list: () => [w2] }, persistence, signal: abort.signal }), { detached: 0, failed: 0 })

  // Mid-flight abort while detachSession rejects during shutdown does not count or log a failure.
  const midAbort = new AbortController(), shutdownLines = []
  const wShutdown = { sessionIds: ['sub-shutdown'], async detachSession() { midAbort.abort(); throw new Error('domain closed') } }
  assert.deepEqual(await detachSubagentSessions({
    registry: { list: () => [wShutdown] },
    persistence: { async list() { return [{ header: { id: 'sub-shutdown', origin: 'subagent' } }] } },
    signal: midAbort.signal,
    log: line => shutdownLines.push(line),
  }), { detached: 0, failed: 0 })
  assert.deepEqual(shutdownLines, [])
})
