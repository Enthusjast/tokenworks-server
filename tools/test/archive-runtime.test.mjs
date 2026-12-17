// Extracted from school core 1d375d8834a91dca6d954d954cd0ba9850eaf5b5:scripts/test/published-ui-runtime.test.mjs; MIT historical / MulanPSL-2.0 current.
import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile as writeText } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyBuildPatchSet, patchSet } from '../build/vendored-patches.mjs'

const repo = fileURLToPath(new URL('../..', import.meta.url))

test('archive settings no longer link to the author project or issues', async t => {
  const modules = await mkdtemp(join(tmpdir(), 'archive-links-'))
  t.after(() => rm(modules, { recursive: true, force: true }))
  const root = join(modules, '@michengai/dsh-archive-manager')
  await cp(new URL('../../edition/plugins/dsh-archive-manager/', import.meta.url), root, { recursive: true })
  await writeText(join(root, 'lib/client.js'), 'x')
  await assert.rejects(applyBuildPatchSet(repo, patchSet('dsh-archive-manager'), modules), /01-archive-settings-links-hidden-v1\.replace\.json .* lib\/client\.js: input changed/)
  await cp(new URL('../../edition/plugins/dsh-archive-manager/lib/client.js', import.meta.url), join(root, 'lib/client.js'))
  await applyBuildPatchSet(repo, patchSet('dsh-archive-manager'), modules)
  const output = await readFile(join(root, 'lib/client.js'), 'utf8')
  assert.equal(output.split('false&&(0,s.jsxs)("div",{className:"dsham_settingsLinks",').length, 2)
})

test('archive official runtime patches apply to the vendored package', async () => {
  const { mkdir, writeFile, readFile: rf, lstat, symlink } = await import('node:fs/promises')
  const { EventEmitter } = await import('node:events')
  const { pathToFileURL } = await import('node:url')
  const zlib = (await import('node:zlib')).default
  const modules = await mkdtemp(join(tmpdir(), 'archive-runtime-'))
  try {
    const root = join(modules, '@michengai/dsh-archive-manager')
    await cp(new URL('../../edition/plugins/dsh-archive-manager/', import.meta.url), root, { recursive: true })
    // 1.8.0's session-lifecycle.js imports `symbols` from cordis; give the copied package a minimal stand-in.
    const cordisStub = join(modules, 'node_modules/@deepseek-ai/cordis')
    await mkdir(cordisStub, { recursive: true })
    await writeFile(join(cordisStub, 'package.json'), JSON.stringify({ name: '@deepseek-ai/cordis', type: 'module', exports: './index.js' }))
    await writeFile(join(cordisStub, 'index.js'), "export const symbols = { original: Symbol('cordis.original') }\n")
    const records = await applyBuildPatchSet(repo, patchSet('dsh-archive-manager'), modules)
    assert.deepEqual(records.map(row => `${row.id}:${row.file}`), [
      'archive-settings-links-hidden-v1:lib/client.js', 'archive-settings-header-v2:lib/client.js',
      'archive-local-security-v1:lib/index.js',
      'archive-official-lifecycle-v3:lib/session-move.js', 'archive-official-lifecycle-v3:lib/workspace.js',
      'archive-lifecycle-cleanup-v1:lib/session-lifecycle.js',
      'archive-organizer-favorites-cache-v1:lib/archive-organizer.js'])
    const move = await rf(join(root, 'lib/session-move.js'), 'utf8')
    const release = move.indexOf('await ctx.disposeAgent(heldAgent);')
    assert.ok(release > move.indexOf('return withReleasedSession('), 'Retire inside upstream withReleasedSession')
    assert.ok(release < move.indexOf('      requireReleasedSession();\n      if (!persistence'), 'Retire the idle Agent before the release check')
    assert.ok(move.includes('await refreshMovedSessionCache(ctx, cleanSessionId, targetHeader);'), 'Post-move cache refresh uses the 0.2/0.3 helper')
    assert.ok(!move.includes('post-move coldSnapshot failed'), 'Old coldSnapshot-only refresh is gone')
    const workspace = await rf(join(root, 'lib/workspace.js'), 'utf8')
    const core = workspace.slice(workspace.indexOf('  async deleteSessionCore('), workspace.indexOf('  /** 删除完成后通知全部客户端'))
    assert.ok(core.includes('.disposeAgent(agent)') && !core.includes('publishColdSessionRemoval'), 'Deletion retires Agents and skips the prepare() round-trip')
    assert.ok(workspace.includes('return deletedIds;'), 'Cascade returns deleted descendant ids')
    assert.ok(workspace.includes('const result = await this.deleteSessionCore(childId, storedHeaders, deferred);'), 'Cascade keeps 1.8.2 batch bookkeeping (deferred) for subagent children')
    assert.ok(workspace.includes('failures.push(...await this.flushDeferredSessionCleanup(deferred));'), 'Batch deletion flushes bookkeeping once')
    const client = await rf(join(root, 'lib/client.js'), 'utf8')
    assert.ok(client.includes('.dsham_settingsHeaderCard{display:flex;flex-direction:column;gap:0}'))

    // 1. Verify patched session-move.js preserves multi-line zstd frame 0, validates only frame 0,
    //    preserves sibling files in dedicated session directories, rejects symlinks, and never
    //    moves/deletes shared flat directories.
    const { rewriteSessionArtifactCwd, moveSessionToWorkspace } = await import(pathToFileURL(join(root, 'lib/session-move.js')).href)
    const frame0 = zlib.zstdCompressSync(Buffer.from(
      JSON.stringify({ id: 'sess-1', cwd: '/ws-a' }) + '\n' + JSON.stringify({ type: 'msg', text: 'kept-in-frame-0' }) + '\n',
      'utf8',
    ))
    const frame1 = zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'msg', text: 'kept-in-frame-1' }) + '\n', 'utf8'))
    const rewritten = rewriteSessionArtifactCwd(Buffer.concat([frame0, frame1]), '/ws-b', true)
    const headFrame = rewritten.subarray(0, rewritten.length - frame1.length)
    const tailFrame = rewritten.subarray(rewritten.length - frame1.length)
    const frame0Lines = zlib.zstdDecompressSync(headFrame).toString('utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.equal(frame0Lines.length, 2)
    assert.equal(frame0Lines[0].cwd, '/ws-b')
    assert.equal(frame0Lines[1].text, 'kept-in-frame-0')
    assert.equal(tailFrame.equals(frame1), true)
    assert.equal(JSON.parse(zlib.zstdDecompressSync(tailFrame).toString('utf8').trim()).text, 'kept-in-frame-1')

    // Dedicated session directory move preserves sibling files/subdirs and rejects symlinked sources.
    const storeRoot = join(modules, 'sessions-store')
    const wsA = join(modules, 'ws-a')
    const wsB = join(modules, 'ws-b')
    await Promise.all([mkdir(wsA, { recursive: true }), mkdir(wsB, { recursive: true })])
    const srcDir = join(storeRoot, '--ws-a--', 'sess-1')
    const dstDir = join(storeRoot, '--ws-b--', 'sess-1')
    await mkdir(join(srcDir, 'attachments'), { recursive: true })
    await writeFile(join(srcDir, 'session.jsonl.zstd'), Buffer.concat([frame0, frame1]))
    await writeFile(join(srcDir, 'attachments', 'note.txt'), 'sibling-preserved')

    const makeWs = (id, path, ids) => ({
      id, path, title: id, sessionIds: [...ids],
      async attachSession(sid) { if (!this.sessionIds.includes(sid)) this.sessionIds.push(sid) },
      async detachSession(sid) { this.sessionIds = this.sessionIds.filter(x => x !== sid) },
    })
    const wsObjA = makeWs('ws-a', wsA, ['sess-1'])
    const wsObjB = makeWs('ws-b', wsB, [])
    const makeCtx = (locateFn) => ({
      workspaceRegistry: {
        list: () => [wsObjA, wsObjB],
        readSessionHeader: async () => ({ id: 'sess-1', cwd: wsA }),
        sessionPaths: new Map([['sess-1', wsA]]),
        headers: new Map(),
      },
      sessionPersistence: { root: storeRoot, locate: locateFn },
    })
    const res = await moveSessionToWorkspace(
      makeCtx(({ cwd }) => ({ path: join(cwd === wsA ? srcDir : dstDir, 'session.jsonl.zstd') })),
      'sess-1',
      'ws-b',
    )
    assert.equal(res.ok, true)
    assert.equal(await rf(join(dstDir, 'attachments', 'note.txt'), 'utf8'), 'sibling-preserved')
    const movedRaw = await rf(join(dstDir, 'session.jsonl.zstd'))
    const movedFrame0 = movedRaw.subarray(0, movedRaw.length - frame1.length)
    assert.equal(movedRaw.subarray(movedRaw.length - frame1.length).equals(frame1), true)
    const movedLines = zlib.zstdDecompressSync(movedFrame0).toString('utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.equal(movedLines.length, 2)
    assert.equal(movedLines[0].cwd, wsB)
    assert.equal(movedLines[1].text, 'kept-in-frame-0')

    // Flat/shared directory layout (even if sessionId matches folder name "sessions") must only move the session file.
    const flatSrc = join(storeRoot, 'ws-flat-a', 'sessions')
    const flatDst = join(storeRoot, 'ws-flat-b', 'sessions')
    await Promise.all([mkdir(flatSrc, { recursive: true }), mkdir(flatDst, { recursive: true })])
    await writeFile(join(flatSrc, 'sessions.jsonl'), JSON.stringify({ id: 'sessions', cwd: wsA }) + '\n')
    await writeFile(join(flatSrc, 'other-session.jsonl'), 'must-not-be-moved')
    const wsFlatA = makeWs('ws-a', wsA, ['sessions'])
    const wsFlatB = makeWs('ws-b', wsB, [])
    await moveSessionToWorkspace({
      workspaceRegistry: {
        list: () => [wsFlatA, wsFlatB],
        readSessionHeader: async () => ({ id: 'sessions', cwd: wsA }),
        sessionPaths: new Map([['sessions', wsA]]),
        headers: new Map(),
      },
      sessionPersistence: {
        root: storeRoot,
        locate: ({ cwd }) => ({ path: join(cwd === wsA ? flatSrc : flatDst, 'sessions.jsonl') }),
      },
    }, 'sessions', 'ws-b')
    assert.equal(await rf(join(flatSrc, 'other-session.jsonl'), 'utf8'), 'must-not-be-moved')
    assert.equal(JSON.parse((await rf(join(flatDst, 'sessions.jsonl'), 'utf8')).trim()).cwd, wsB)

    // Rollback on partial attachSession failure restores source + siblings, removes target dir, and detaches targetWorkspace.
    const rbSrcDir = join(storeRoot, '--ws-a--', 'sess-rb')
    const rbDstDir = join(storeRoot, '--ws-b--', 'sess-rb')
    await mkdir(join(rbSrcDir, 'sub'), { recursive: true })
    await writeFile(join(rbSrcDir, 'session.jsonl'), JSON.stringify({ id: 'sess-rb', cwd: wsA }) + '\n')
    await writeFile(join(rbSrcDir, 'sub', 'keep.txt'), 'restore-me')
    const wsRbA = makeWs('ws-a', wsA, ['sess-rb'])
    const wsRbB = {
      id: 'ws-b', path: wsB, title: 'ws-b', sessionIds: [],
      async attachSession(sid) { this.sessionIds.push(sid); throw new Error('post-attach-boom') },
      async detachSession(sid) { this.sessionIds = this.sessionIds.filter(x => x !== sid) },
    }
    await assert.rejects(
      moveSessionToWorkspace({
        workspaceRegistry: {
          list: () => [wsRbA, wsRbB],
          readSessionHeader: async () => ({ id: 'sess-rb', cwd: wsA }),
          sessionPaths: new Map([['sess-rb', wsA]]),
          headers: new Map(),
        },
        sessionPersistence: {
          root: storeRoot,
          locate: ({ cwd }) => ({ path: join(cwd === wsA ? rbSrcDir : rbDstDir, 'session.jsonl') }),
        },
      }, 'sess-rb', 'ws-b'),
      /post-attach-boom/,
    )
    assert.equal(await rf(join(rbSrcDir, 'sub', 'keep.txt'), 'utf8'), 'restore-me')
    await assert.rejects(lstat(rbDstDir), { code: 'ENOENT' })
    assert.deepEqual(wsRbB.sessionIds, [])

    // Escaping persistenceRoot must throw (never silently fall back to flat mode).
    const outsideEscape = join(modules, 'escaped-outside')
    await mkdir(outsideEscape, { recursive: true })
    await writeFile(join(outsideEscape, 'session.jsonl'), JSON.stringify({ id: 'sess-esc', cwd: wsA }) + '\n')
    await assert.rejects(
      moveSessionToWorkspace({
        workspaceRegistry: {
          list: () => [makeWs('ws-a', wsA, ['sess-esc']), makeWs('ws-b', wsB, [])],
          readSessionHeader: async () => ({ id: 'sess-esc', cwd: wsA }),
        },
        sessionPersistence: {
          root: storeRoot,
          locate: ({ cwd }) => ({ path: join(cwd === wsA ? outsideEscape : join(storeRoot, '--ws-b--', 'sess-esc'), 'session.jsonl') }),
        },
      }, 'sess-esc', 'ws-b'),
      /超出持久化存储根目录/,
    )

    // Pre-existing targetSessionDir and nested symlinks inside sourceSessionDir must be refused.
    const nestedSymSrc = join(storeRoot, '--ws-a--', 'sess-nested-sym')
    await mkdir(nestedSymSrc, { recursive: true })
    await writeFile(join(nestedSymSrc, 'session.jsonl'), JSON.stringify({ id: 'sess-nested-sym', cwd: wsA }) + '\n')
    await symlink(outsideEscape, join(nestedSymSrc, 'linked-sub'), process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(
      moveSessionToWorkspace({
        workspaceRegistry: {
          list: () => [makeWs('ws-a', wsA, ['sess-nested-sym']), makeWs('ws-b', wsB, [])],
          readSessionHeader: async () => ({ id: 'sess-nested-sym', cwd: wsA }),
        },
        sessionPersistence: {
          root: storeRoot,
          locate: ({ cwd }) => ({ path: join(cwd === wsA ? nestedSymSrc : join(storeRoot, '--ws-b--', 'sess-nested-sym'), 'session.jsonl') }),
        },
      }, 'sess-nested-sym', 'ws-b'),
      /符号链接/,
    )

    const existingDst = join(storeRoot, '--ws-b--', 'sess-occupied')
    const occupiedSrc = join(storeRoot, '--ws-a--', 'sess-occupied')
    await Promise.all([mkdir(existingDst, { recursive: true }), mkdir(occupiedSrc, { recursive: true })])
    await writeFile(join(occupiedSrc, 'session.jsonl'), JSON.stringify({ id: 'sess-occupied', cwd: wsA }) + '\n')
    await assert.rejects(
      moveSessionToWorkspace({
        workspaceRegistry: {
          list: () => [makeWs('ws-a', wsA, ['sess-occupied']), makeWs('ws-b', wsB, [])],
          readSessionHeader: async () => ({ id: 'sess-occupied', cwd: wsA }),
        },
        sessionPersistence: {
          root: storeRoot,
          locate: ({ cwd }) => ({ path: join(cwd === wsA ? occupiedSrc : existingDst, 'session.jsonl') }),
        },
      }, 'sess-occupied', 'ws-b'),
      /目标会话目录已存在/,
    )

    // Case-only basename difference (Session.jsonl -> session.jsonl) must not delete the newly written target log.
    const caseSrc = join(storeRoot, '--ws-a--', 'sess-case')
    const caseDst = join(storeRoot, '--ws-b--', 'sess-case')
    await mkdir(caseSrc, { recursive: true })
    await writeFile(join(caseSrc, 'Session.jsonl'), JSON.stringify({ id: 'sess-case', cwd: wsA }) + '\n')
    const wsCaseA = makeWs('ws-a', wsA, ['sess-case'])
    const wsCaseB = makeWs('ws-b', wsB, [])
    await moveSessionToWorkspace({
      workspaceRegistry: {
        list: () => [wsCaseA, wsCaseB],
        readSessionHeader: async () => ({ id: 'sess-case', cwd: wsA }),
        sessionPaths: new Map([['sess-case', wsA]]),
        headers: new Map(),
      },
      sessionPersistence: {
        root: storeRoot,
        locate: ({ cwd }) => ({ path: join(cwd === wsA ? caseSrc : caseDst, cwd === wsA ? 'Session.jsonl' : 'session.jsonl') }),
      },
    }, 'sess-case', 'ws-b')
    assert.equal(JSON.parse((await rf(join(caseDst, 'session.jsonl'), 'utf8')).trim()).cwd, wsB)

    // Symlinked source session directory must be refused.
    const outsideDir = join(modules, 'outside-target')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(outsideDir, 'session.jsonl'), JSON.stringify({ id: 'sess-sym', cwd: wsA }) + '\n')
    const symSrcDir = join(storeRoot, '--ws-a--', 'sess-sym')
    await symlink(outsideDir, symSrcDir, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(
      moveSessionToWorkspace({
        workspaceRegistry: {
          list: () => [makeWs('ws-a', wsA, ['sess-sym']), makeWs('ws-b', wsB, [])],
          readSessionHeader: async () => ({ id: 'sess-sym', cwd: wsA }),
        },
        sessionPersistence: {
          root: storeRoot,
          locate: ({ cwd }) => ({ path: join(cwd === wsA ? symSrcDir : join(storeRoot, '--ws-b--', 'sess-sym'), 'session.jsonl') }),
        },
      }, 'sess-sym', 'ws-b'),
      /符号链接/,
    )

    // An idle Agent the upstream lifecycle wrapper never saw is retired through ctx.disposeAgent before the move.
    const idleSrc = join(storeRoot, '--ws-a--', 'sess-idle')
    const idleDst = join(storeRoot, '--ws-b--', 'sess-idle')
    await mkdir(idleSrc, { recursive: true })
    await writeFile(join(idleSrc, 'session.jsonl'), JSON.stringify({ id: 'sess-idle', cwd: wsA }) + '\n')
    let held = { id: 'sess-idle', busy: false, status: 'idle' }
    const disposed = []
    await moveSessionToWorkspace({
      workspaceRegistry: {
        list: () => [makeWs('ws-a', wsA, ['sess-idle']), makeWs('ws-b', wsB, [])],
        readSessionHeader: async () => ({ id: 'sess-idle', cwd: wsA }),
        sessionPaths: new Map([['sess-idle', wsA]]),
        headers: new Map(),
      },
      sessionPersistence: {
        root: storeRoot,
        locate: ({ cwd }) => ({ path: join(cwd === wsA ? idleSrc : idleDst, 'session.jsonl') }),
      },
      agents: { get: id => id === 'sess-idle' ? held : undefined },
      disposeAgent: async agent => { disposed.push(agent.id); held = undefined },
    }, 'sess-idle', 'ws-b')
    assert.deepEqual(disposed, ['sess-idle'])
    assert.equal(JSON.parse((await rf(join(idleDst, 'session.jsonl'), 'utf8')).trim()).cwd, wsB)

    // 2. Verify patched lib/index.js accepts valid local requests, rejects spoofed loopback/Host, and bounds JSON bodies cleanly.
    const indexSrc = await rf(join(root, 'lib/index.js'), 'utf8')
    assert.ok(indexSrc.includes('LOOPBACK_IPV4'))
    assert.ok(indexSrc.includes('let overflow = false;'))
    const loopbackFn = new Function(`${indexSrc.slice(indexSrc.indexOf('const TRUSTED_MUTATION_HEADER'), indexSrc.indexOf('const managedRoutes'))}\nreturn { isLoopbackAddress, isTrustedLocalRequest };`)()
    assert.equal(loopbackFn.isLoopbackAddress('127.0.0.1'), true)
    assert.equal(loopbackFn.isLoopbackAddress('::1'), true)
    assert.equal(loopbackFn.isLoopbackAddress('[::1]'), true)
    assert.equal(loopbackFn.isLoopbackAddress('::ffff:127.0.0.1'), true)
    assert.equal(loopbackFn.isLoopbackAddress('::ffff:7f00:1'), true)
    assert.equal(loopbackFn.isLoopbackAddress('127.evil.com'), false)
    assert.equal(loopbackFn.isLoopbackAddress('127.0.0.1.evil.com'), false)
    assert.equal(loopbackFn.isLoopbackAddress('localhost%evil.com'), false)
    assert.equal(loopbackFn.isLoopbackAddress('[::1'), false)
    assert.equal(loopbackFn.isTrustedLocalRequest({
      headers: { 'x-michengai-archive-settings': '1', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
      socket: { remoteAddress: '127.0.0.1' },
    }), true)
    assert.equal(loopbackFn.isTrustedLocalRequest({
      headers: { 'x-michengai-archive-settings': '1', host: '[::1]:3000' },
      socket: { remoteAddress: '::1' },
    }), true)
    assert.equal(loopbackFn.isTrustedLocalRequest({
      headers: { 'x-michengai-archive-settings': '1', host: 'evil.com@127.0.0.1:3000' },
      socket: { remoteAddress: '127.0.0.1' },
    }), false)
    assert.equal(loopbackFn.isTrustedLocalRequest({
      headers: { 'x-michengai-archive-settings': '1', host: '127.evil.com:3000', origin: 'http://127.evil.com:3000' },
      socket: { remoteAddress: '127.0.0.1' },
    }), false)
    const readJsonFn = new Function(`${indexSrc.slice(indexSrc.indexOf('function readJsonBody'), indexSrc.indexOf('function registerSettingsRoutes'))}\nreturn readJsonBody;`)()
    // Valid JSON body succeeds and detaches listeners.
    const validReq = new EventEmitter()
    const validPromise = readJsonFn(validReq)
    validReq.emit('data', Buffer.from('{"location":"both"}'))
    validReq.emit('end')
    assert.deepEqual(await validPromise, { location: 'both' })
    assert.equal(validReq.listenerCount('data'), 0)
    // Oversized body resolves null, pauses stream, and detaches listeners.
    let paused = false
    const oversizedReq = new EventEmitter()
    oversizedReq.pause = () => { paused = true }
    const oversizedPromise = readJsonFn(oversizedReq)
    oversizedReq.emit('data', Buffer.from('{"location":"both"}'))
    oversizedReq.emit('data', Buffer.alloc(65 * 1024, 0x20))
    oversizedReq.emit('end')
    assert.equal(await oversizedPromise, null)
    assert.equal(paused, true)
    assert.equal(oversizedReq.listenerCount('data'), 0)
    // Aborted stream resolves null cleanly.
    const abortedReq = new EventEmitter()
    const abortedPromise = readJsonFn(abortedReq)
    abortedReq.emit('aborted')
    assert.equal(await abortedPromise, null)

    // Verify perf & leak fixes: session-lifecycle detaches agent/disposed on teardown,
    // organizer caches getFavorites once per batch, workspace cleans missingCacheSources,
    // and session-move verifies non-empty target via lstat instead of full readFile.
    assert.ok(!move.includes('const readbackBytes = await readFile(targetLogPath)'))
    assert.ok(workspace.includes('missingCacheSources.get(Reflect.get(this, symbols.original) ?? this)?.delete(sessionId)'))
    const { installSessionLifecycle } = await import(pathToFileURL(join(root, 'lib/session-lifecycle.js')).href)
    const emitter = new EventEmitter()
    const fakeOwner = { agents: { create: () => {}, resume: () => {} }, on: (ev, fn) => { emitter.on(ev, fn); return () => emitter.off(ev, fn) } }
    const teardownLifecycle = installSessionLifecycle(fakeOwner)
    assert.equal(emitter.listenerCount('agent/disposed'), 1)
    teardownLifecycle()
    assert.equal(emitter.listenerCount('agent/disposed'), 0)

    const { createSessionOrganizer } = await import(pathToFileURL(join(root, 'lib/archive-organizer.js')).href)
    let favCalls = 0
    const archivedSet = new Set()
    const oldTime = Date.now() - 40 * 86_400_000
    const organizer = createSessionOrganizer({
      workspaces: { getSnapshot: () => ({ archivedSessionIds: [...archivedSet] }) },
      sessions: { getSnapshot: () => ({ byId: { s1: { id: 's1', updatedAt: oldTime }, s2: { id: 's2', updatedAt: oldTime }, s3: { id: 's3', updatedAt: oldTime } } }) },
      archive: async (id) => { archivedSet.add(id) },
      restore: async () => ({ archivedSessionIds: [...archivedSet] }),
      deleteOne: async () => {},
      getFavorites: async () => { favCalls += 1; return { favoriteSessionIds: ['s2'] } },
      currentSessionId: () => 'active',
    })
    await organizer('archive', ['s1', 's2', 's3'], { idleDays: 30 })
    assert.equal(favCalls, 1, 'idle-archive batch must fetch favorites only once')
    assert.deepEqual([...archivedSet].sort(), ['s1', 's3'])
  } finally { await rm(modules, { recursive: true, force: true }) }
})
