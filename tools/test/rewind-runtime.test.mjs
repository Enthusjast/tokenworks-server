// Extracted from school core 1d375d8834a91dca6d954d954cd0ba9850eaf5b5:scripts/test/published-ui-runtime.test.mjs; MIT historical / MulanPSL-2.0 current.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { applyBuildPatchSet, patchSet } from '../build/vendored-patches.mjs'

const repo = fileURLToPath(new URL('../..', import.meta.url))

test('rewind 0.28 no longer drops an auto-cleanup switch turned off (cleanup-switch-v1 retired)', async () => {
  const { rewindCleanupPatch, assertRewindCleanupRetired } = await import('../upstream/patch-rewind-cleanup-runtime.mjs')
  const server = await readFile(new URL('../../edition/plugins/dsh-rewind/' + rewindCleanupPatch.file, import.meta.url))
  assert.equal(assertRewindCleanupRetired(server).retiredIn, '0.28.0')
  // The guard fails the build if upstream brings the clearing writer back.
  assert.throws(() => assertRewindCleanupRetired(Buffer.from('if (x) clear.push("autoCleanupEnabled");')), /restore rewind-cleanup-switch-v1/)
  // The settings card, now the only writer, stores the choice either way.
  const client = await readFile(new URL('../../edition/plugins/dsh-rewind/lib/client.js', import.meta.url), 'utf8')
  assert.match(client, /field: "autoCleanupEnabled",\n\s+format: \(value\) => String\(value === true\),\n\s+parse: \(text\) => \(\{ kind: "set", value: text === "true" \}\)/)
})

test('the build refuses rewind patches when the old cleanup writer comes back', async () => {
  const { cp, mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const modules = await mkdtemp(join(tmpdir(), 'rewind-guard-'))
  try {
    const root = join(modules, 'dsh-rewind-plugin')
    await cp(new URL('../../edition/plugins/dsh-rewind/', import.meta.url), root, { recursive: true })
    await writeFile(join(root, 'lib/index.js'), (await readFile(join(root, 'lib/index.js'), 'utf8')) + '\nfunction volatileCleanupStore() {}\n')
    await assert.rejects(applyBuildPatchSet(repo, patchSet('dsh-rewind'), modules), /restore rewind-cleanup-switch-v1/)
  } finally { await rm(modules, { recursive: true, force: true }) }
})

test('rewind official runtime patch hardens parent matching, byte-accurate mtime handling and concurrent pruning', async () => {
  const { cp, lstat, mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { pathToFileURL } = await import('node:url')

  const modules = await mkdtemp(join(tmpdir(), 'rewind-runtime-'))
  try {
    const root = join(modules, 'dsh-rewind-plugin')
    await cp(new URL('../../edition/plugins/dsh-rewind/', import.meta.url), root, { recursive: true })
    const records = await applyBuildPatchSet(repo, patchSet('dsh-rewind'), modules)
    assert.deepEqual(records.map(r => `${r.id}:${r.file}`), [
      'rewind-official-runtime-v4:lib/index.js',
      'rewind-client-cache-cap-v1:lib/client.js',
    ])

    // Load the patched module without needing host peer packages installed.
    const patchedSrc = await readFile(join(root, 'lib/index.js'), 'utf8')
    const harnessPath = join(modules, 'rewind-patched-harness.mjs')
    const stubSchema = 'const _c = () => new Proxy(function(){}, { get: () => _c, apply: () => _c() }); const z = new Proxy({}, { get: () => _c });'
    const testableSrc = patchedSrc
      .replace('import z from "@deepseek-ai/schemastery";', stubSchema)
      .replace('import { createUserMessage } from "@deepseek-ai/dsh-llm";', 'const createUserMessage = (x) => ({ role: "user", content: x });')
      .replace('import { SessionLogOffset } from "@deepseek-ai/dsh-session";', 'const SessionLogOffset = (x) => x;')
      .replace('import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";', 'const resolveDshHome = () => "";')
      .replace('import { resolveDshHome as resolveDshHome2 } from "@deepseek-ai/dsh-home-paths";', 'const resolveDshHome2 = () => "";')
      + '\nexport { parentStillMatches as __parentStillMatches, collectActiveSessionIds as __collectActiveSessionIds, RewindEngine as __RewindEngine };\n'
    await writeFile(harnessPath, testableSrc, 'utf8')
    const mod = await import(pathToFileURL(harnessPath).href)

    // 1. TW-12: parentStillMatches rejects symlinked ancestor escapes, sibling directories, and non-directory files.
    const ws = join(modules, 'ws')
    const outside = join(modules, 'outside')
    const subA = join(ws, 'sub-a')
    await Promise.all([mkdir(join(subA, 'nested'), { recursive: true }), mkdir(outside, { recursive: true })])
    const recordedParent = await realpath(join(subA, 'nested'))
    // Legitimate recreation after deleting nested dir succeeds.
    await rm(join(subA, 'nested'), { recursive: true, force: true })
    assert.equal(await mod.__parentStillMatches(join(subA, 'nested', 'file.txt'), recordedParent), true)
    // Sibling path under the same ancestor must NOT match recordedParent.
    assert.equal(await mod.__parentStillMatches(join(subA, 'other', 'file.txt'), recordedParent), false)
    // Replacing nested dir or ancestor with a regular file must return false (not abort rewind on Windows).
    await writeFile(join(subA, 'nested'), 'not-a-dir', 'utf8')
    assert.equal(await mod.__parentStillMatches(join(subA, 'nested', 'file.txt'), recordedParent), false)
    await rm(subA, { recursive: true, force: true })
    await writeFile(subA, 'ancestor-is-file', 'utf8')
    assert.equal(await mod.__parentStillMatches(join(subA, 'nested', 'file.txt'), recordedParent), false)
    // Replacing sub-a with a symlink/junction to outside must be rejected.
    await rm(subA, { force: true })
    await symlink(outside, subA, process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal(await mod.__parentStillMatches(join(subA, 'nested', 'file.txt'), recordedParent), false)

    // 2. TW-24: backdated same-size file modification must NOT be skipped by mtime shortcut during snapshot or restore,
    //    and rapid back-to-back restores within 1 ms must not collide on preserveDir.
    const snapRoot = join(modules, 'snapshots')
    const store = new mod.SnapshotStore(snapRoot)
    const project = join(modules, 'project')
    await mkdir(project, { recursive: true })
    const targetFile = join(project, 'config.txt')
    await writeFile(targetFile, 'AAAA', 'utf8')
    await store.loadSession({ id: 'sess-mtime', version: 1, messageIds: [] })
    await store.createCheckpoints('sess-mtime', 1, ['msg-1'])
    await store.captureFirstTouch('sess-mtime', targetFile)

    // Overwrite with DIFFERENT content of the EXACT SAME 4-byte length AND backdate mtime by 1 hour.
    await writeFile(targetFile, 'BBBB', 'utf8')
    const past = new Date(Date.now() - 3_600_000)
    await utimes(targetFile, past, past)
    // Turn 2 checkpoint scan must detect the change despite older mtime (contentUnchanged -> false) and write v2!
    await store.createCheckpoints('sess-mtime', 1, ['msg-2'])
    // Restore to msg-1 must detect live ('BBBB', older mtime) != version ('AAAA') in planLocked and restore 'AAAA'!
    const restored = await store.restoreAfter('sess-mtime', 'msg-1')
    assert.deepEqual(restored.restored, [targetFile])
    assert.equal(await readFile(targetFile, 'utf8'), 'AAAA')
    // Immediate back-to-back restore to msg-2 must succeed without preserveDir EEXIST and restore 'BBBB'.
    const restored2 = await store.restoreAfter('sess-mtime', 'msg-2')
    assert.deepEqual(restored2.restored, [targetFile])
    assert.equal(await readFile(targetFile, 'utf8'), 'BBBB')
    // preserveCurrent rejects non-regular targets (e.g., directories).
    await assert.rejects(store.preserveCurrent(join(modules, 'preserve-out'), project), /non-regular target/)

    // 3. TW-60: pruneStale respects keepActiveIds/activeSessionIds, deletes genuinely stale dirs, skips symlinks,
    //    synchronizes with withLock (including sessions loaded mid-sweep), and never breaks lock mutual exclusion
    //    or evicts newly-loaded active sessions with no directory yet.
    const oldSessionDir = join(snapRoot, 'sess-old-active')
    const staleToDeleteDir = join(snapRoot, 'sess-delete-me')
    const lockFirstDir = join(snapRoot, 'aaa-lock-first')
    const midSweepDir = join(snapRoot, 'zzz-mid-sweep')
    const symExternalDir = join(modules, 'external-sym-target')
    await Promise.all([
      mkdir(oldSessionDir, { recursive: true }),
      mkdir(staleToDeleteDir, { recursive: true }),
      mkdir(lockFirstDir, { recursive: true }),
      mkdir(midSweepDir, { recursive: true }),
      mkdir(symExternalDir, { recursive: true }),
    ])
    await writeFile(join(oldSessionDir, 'marker.txt'), 'keep', 'utf8')
    await writeFile(join(staleToDeleteDir, 'marker.txt'), 'delete', 'utf8')
    await writeFile(join(lockFirstDir, 'marker.txt'), 'lock-first', 'utf8')
    await writeFile(join(midSweepDir, 'marker.txt'), 'mid-sweep', 'utf8')
    await writeFile(join(symExternalDir, 'marker.txt'), 'do-not-delete', 'utf8')
    await symlink(symExternalDir, join(snapRoot, 'sess-symlinked'), process.platform === 'win32' ? 'junction' : 'dir')

    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000)
    for (const p of [
      join(oldSessionDir, 'marker.txt'), oldSessionDir,
      join(staleToDeleteDir, 'marker.txt'), staleToDeleteDir,
      join(lockFirstDir, 'marker.txt'), lockFirstDir,
      join(midSweepDir, 'marker.txt'), midSweepDir,
      join(symExternalDir, 'marker.txt'), symExternalDir,
    ]) {
      await utimes(p, tenDaysAgo, tenDaysAgo)
    }

    // Active newly-loaded session with NO directory on disk yet must survive pruneStale -> forgetMissingSessions.
    await store.loadSession({ id: 'sess-active-no-dir', version: 1, messageIds: [] })
    await store.loadSession({ id: 'aaa-lock-first', version: 1, messageIds: [] })
    await store.loadSession({ id: 'sess-delete-me', version: 1, messageIds: [] })

    // Deterministic synchronization: hold aaa-lock-first's lock so pruneStale blocks on it,
    // then mid-sweep load zzz-mid-sweep AND touch it while holding its lock, and also queue loadSession on sess-delete-me!
    let releaseFirst
    let firstEntered
    const firstEnteredPromise = new Promise(r => { firstEntered = r })
    const holdFirst = store.withLock('aaa-lock-first', async () => {
      firstEntered()
      await new Promise(r => { releaseFirst = r })
      // Make aaa-lock-first fresh before releasing its lock.
      await writeFile(join(lockFirstDir, 'fresh.txt'), 'now-fresh', 'utf8')
    })
    await firstEnteredPromise

    const prunePromise = store.pruneStale({
      keepActiveId: 'sess-mtime',
      keepActiveIds: ['sess-old-active', 'sess-active-no-dir'],
      maxAgeDays: 1,
      dryRun: false,
    })

    // While pruneStale is blocked on aaa-lock-first, dynamically load zzz-mid-sweep (which was NOT in this.sessions at start!)
    // and hold its lock until we mark it fresh.
    await store.loadSession({ id: 'zzz-mid-sweep', version: 1, messageIds: [] })
    let releaseMid
    const holdMid = store.withLock('zzz-mid-sweep', async () => {
      await new Promise(r => { releaseMid = r })
      await writeFile(join(midSweepDir, 'fresh.txt'), 'saved-mid-sweep', 'utf8')
    })
    releaseFirst()
    await holdFirst
    releaseMid()
    await holdMid
    const report = await prunePromise

    assert.equal(report.scanned, report.deleted + report.kept + report.skippedActive)
    assert.equal(report.skippedActive, 2) // sess-mtime + sess-old-active
    assert.equal(report.deleted, 1) // sess-delete-me
    assert.equal(report.kept, 2) // aaa-lock-first + zzz-mid-sweep
    assert.equal((await lstat(oldSessionDir)).isDirectory(), true)
    assert.equal((await lstat(join(lockFirstDir, 'fresh.txt'))).isFile(), true)
    assert.equal((await lstat(join(midSweepDir, 'fresh.txt'))).isFile(), true)
    assert.equal((await lstat(join(symExternalDir, 'marker.txt'))).isFile(), true)
    await assert.rejects(lstat(staleToDeleteDir), { code: 'ENOENT' })
    assert.equal(store.isLoaded('sess-delete-me'), false)
    assert.equal(store.isLoaded('sess-active-no-dir'), true)

    // Deterministic deferred-eviction & mutual-exclusion test (no split-brain lock when loadSession queues behind eviction).
    await store.loadSession({ id: 'sess-evict-race', version: 1, messageIds: [] })
    await store.createCheckpoints('sess-evict-race', 1, ['m1'])
    await rm(join(snapRoot, 'sess-evict-race'), { recursive: true, force: true })
    let releaseGate
    let gateEntered
    const gateEnteredPromise = new Promise(r => { gateEntered = r })
    const gate = store.withLock('sess-evict-race', async () => {
      gateEntered()
      await new Promise(r => { releaseGate = r })
    })
    await gateEnteredPromise
    // Queue forgetMissingSessions -> loadSession -> concurrent withLock in strict sequence behind gate.
    const forgetTask = store.forgetMissingSessions()
    let activeLocks = 0
    let maxConcurrentLocks = 0
    const reloadTask = store.loadSession({ id: 'sess-evict-race', version: 1, messageIds: [] }, { force: true })
    const serializedA = store.withLock('sess-evict-race', async () => {
      activeLocks++
      maxConcurrentLocks = Math.max(maxConcurrentLocks, activeLocks)
      await new Promise(r => setImmediate(r))
      activeLocks--
    })
    const serializedB = store.withLock('sess-evict-race', async () => {
      activeLocks++
      maxConcurrentLocks = Math.max(maxConcurrentLocks, activeLocks)
      await new Promise(r => setImmediate(r))
      activeLocks--
    })
    releaseGate()
    await Promise.all([gate, forgetTask, reloadTask, serializedA, serializedB])
    assert.equal(maxConcurrentLocks, 1)
    assert.equal(store.isLoaded('sess-evict-race'), true)

    // collectActiveSessionIds tolerates throwing host services and aggregates sessions + agents.
    const activeIds = mod.__collectActiveSessionIds({
      get: (name) => name === 'sessions'
        ? { list: () => { throw new Error('shutting down') } }
        : { list: () => [{ session: { id: 'agent-s2' } }] },
    }, 'current-s1')
    assert.deepEqual(activeIds.sort(), ['agent-s2', 'current-s1'])

    // 4. rewind-official-runtime-v4: files are restored before the conversation marker; a failed file writes no marker.
    const fakeAgent = () => {
      const events = [{ seq: 0, type: 'user/message', data: { id: 'm-target', source: { kind: 'user' }, content: [{ type: 'text', text: 'target' }] } }]
      const appended = []
      const order = []
      const session = {
        id: 'engine-order', seq: 1, surface: { nodes: [0] },
        readEvents: async (from, to) => events.slice(from ?? 0, to ?? events.length),
        append: (...args) => { order.push('marker'); appended.push(args) },
      }
      return { agent: { session, status: 'idle', inbox: { nextStep: [], remove() {} } }, appended, order }
    }
    const engineWith = (files, order) => {
      const engine = new mod.__RewindEngine({ store: {}, checkpointingEnabled: () => true, log: () => {} })
      engine.commitFiles = async (_session, messageId) => { assert.equal(messageId, 'm-target'); order.push('files'); return files }
      return engine
    }
    const failedFiles = { applied: true, restored: [], deleted: [], skipped: [], failed: [{ path: '/x', message: 'synthetic' }] }
    const failing = fakeAgent()
    const refused = await engineWith(failedFiles, failing.order).commit({ agent: failing.agent, seq: 0, headSeq: 0, mode: 'both' })
    assert.equal(refused.ok, false)
    assert.match(refused.message, /conversation was not rewound/)
    assert.deepEqual(refused.files, failedFiles)
    assert.deepEqual(failing.order, ['files'], 'No marker after a failed file')
    const okFiles = { applied: true, restored: ['/x'], deleted: [], skipped: [], failed: [] }
    const passing = fakeAgent()
    const done = await engineWith(okFiles, passing.order).commit({ agent: passing.agent, seq: 0, headSeq: 0, mode: 'both' })
    assert.equal(done.ok, true, JSON.stringify(done))
    assert.deepEqual(done.value, { conversation: { rewound: true }, files: okFiles })
    assert.deepEqual(passing.order, ['files', 'marker'])
    assert.deepEqual(passing.appended[0][2].surfaceOp, { op: 'replace', startSeq: 0, endSeq: 0 })
    const conversationOnly = fakeAgent()
    const convo = await engineWith(okFiles, conversationOnly.order).commit({ agent: conversationOnly.agent, seq: 0, headSeq: 0, mode: 'conversation' })
    assert.equal(convo.ok, true)
    assert.deepEqual(conversationOnly.order, ['marker'])

    // Verify perf & leak fixes: unloadSession evicts in-memory state cleanly, createCheckpoints
    // skips full gc() scan while <= RETAINED_CHECKPOINTS, and client hostCandidates is capped.
    const { execFileSync } = await import('node:child_process')
    execFileSync(process.execPath, ['--check', join(root, 'lib/client.js')])
    const clientPatched = await readFile(join(root, 'lib/client.js'), 'utf8')
    assert.ok(clientPatched.includes('const MAX_HOST_CANDIDATES = 32;'))
    let gcCalls = 0
    const origGc = store.gc.bind(store)
    store.gc = async (...args) => { gcCalls += 1; return origGc(...args) }
    await store.loadSession({ id: 'sess-unload', version: 1, messageIds: [] })
    assert.equal(store.isLoaded('sess-unload'), true)
    const gcAfterLoad = gcCalls
    await store.createCheckpoints('sess-unload', 1, ['m-1'])
    assert.equal(gcCalls, gcAfterLoad, 'createCheckpoints below retention cap must skip directory-scan GC')
    await store.unloadSession('sess-unload', () => false)
    assert.equal(store.isLoaded('sess-unload'), true, 'stale dispose must not unload when predicate rejects')
    await store.unloadSession('sess-unload', () => true)
    assert.equal(store.isLoaded('sess-unload'), false)
    assert.equal(store.sessions.has('sess-unload'), false)
  } finally {
    await rm(modules, { recursive: true, force: true })
  }
})
