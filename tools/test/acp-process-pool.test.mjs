import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import {
  MAIN_IDLE_MS,
  PoolBusyError,
  SUBAGENT_IDLE_MS,
  createProcessPool,
  defaultPoolLimits,
  getSharedProcessPool,
} from '../../edition/shared/acp-process-pool.mjs'
import { sharedForward } from '../build/shared-files.mjs'
import { getSharedProcessPool as getQoderPool } from '../../edition/plugins/tokenworks-qoder/lib/acp-process-pool.mjs'
import { getSharedProcessPool as getCodexPool } from '../../edition/plugins/tokenworks-codex/lib/acp-process-pool.mjs'
import { getSharedProcessPool as getAgyPool } from '../../edition/plugins/tokenworks-antigravity/lib/acp-process-pool.mjs'
import { createQoderModels } from '../../edition/plugins/tokenworks-qoder/lib/llm.js'
import { createModels as createQoderStore } from '../../edition/plugins/tokenworks-qoder/lib/models.js'
import { CLI as QODER_FAKE, subprocess as qoderSubprocess } from '../../edition/plugins/tokenworks-qoder/test/harness.mjs'
import { createAntigravityModels } from '../../edition/plugins/tokenworks-antigravity/lib/llm.js'
import { applyPlugin as applyAntigravity } from '../../edition/plugins/tokenworks-antigravity/lib/plugin.js'
import { createModels as createAgyStore } from '../../edition/plugins/tokenworks-antigravity/lib/models.js'
import { FAKE_ACP as AGY_FAKE, createTestSubprocess as createAgySubprocess } from '../../edition/plugins/tokenworks-antigravity/test/harness.mjs'
import { createCodexModels } from '../../edition/plugins/tokenworks-codex/lib/llm.js'
import { createModels as createCodexStore } from '../../edition/plugins/tokenworks-codex/lib/models.js'
import { ACP_PROVIDERS, installConcurrency } from '../../edition/plugins/dsh-request-concurrency/lib/index.js'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const GIB = 1024 ** 3

async function withTempDir(prefix, fn) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

function makeFakeCodexSdk() {
  return {
    PROTOCOL_VERSION: 1,
    RequestError: { methodNotFound: m => new Error(m) },
    methods: {
      agent: {
        initialize: 'initialize',
        session: {
          new: 'session/new',
          setConfigOption: 'session/set_config_option',
          prompt: 'session/prompt',
          cancel: 'session/cancel',
          close: 'session/close',
        },
      },
      client: {
        session: { requestPermission: 'session/request_permission', update: 'session/update' },
      },
    },
    ndJsonStream: () => ({}),
    client() {
      const notifHandlers = new Map()
      return {
        onRequest() { return this },
        onNotification(method, fn) { notifHandlers.set(method, fn); return this },
        connect() {
          return {
            agent: {
              async notify() {},
              async request(method, params) {
                if (method === 'initialize') {
                  return {
                    protocolVersion: 1,
                    agentInfo: { name: '@agentclientprotocol/codex-acp', version: '2.18.0' },
                    agentCapabilities: { sessionCapabilities: { close: {} } },
                  }
                }
                if (method === 'session/new') {
                  return {
                    sessionId: 'codex-mix-1',
                    configOptions: [
                      { id: 'mode', category: 'mode', currentValue: 'read-only', options: [{ value: 'read-only' }] },
                      { id: 'model', category: 'model', currentValue: 'gpt-5.2-codex', options: [{ value: 'gpt-5.2-codex' }] },
                    ],
                  }
                }
                if (method === 'session/set_config_option') {
                  return {
                    configOptions: [
                      { id: 'mode', category: 'mode', currentValue: 'read-only', options: [{ value: 'read-only' }] },
                      { id: 'model', category: 'model', currentValue: params.value, options: [{ value: params.value }] },
                    ],
                  }
                }
                if (method === 'session/close') return {}
                if (method === 'session/prompt') {
                  notifHandlers.get('session/update')({
                    params: {
                      sessionId: 'codex-mix-1',
                      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'codex-ok' } },
                    },
                  })
                  return { stopReason: 'end_turn' }
                }
                throw new Error(`unexpected ${method}`)
              },
            },
          }
        },
      }
    },
  }
}

test('all three ACP plugins use shared-files forwarding to edition/shared/acp-process-pool.mjs and share one runtime pool', () => {
  for (const plugin of ['tokenworks-qoder', 'tokenworks-codex', 'tokenworks-antigravity']) {
    const text = readFileSync(join(REPO, 'edition/plugins', plugin, 'lib/acp-process-pool.mjs'), 'utf8')
    const forwarded = sharedForward(text)
    assert.deepEqual(forwarded, {
      specifier: '../../../shared/acp-process-pool.mjs',
      name: 'acp-process-pool.mjs',
    }, `${plugin}/lib/acp-process-pool.mjs must be a single-line shared forwarding module`)
  }
  const shared = getSharedProcessPool()
  assert.equal(getQoderPool(), shared)
  assert.equal(getCodexPool(), shared)
  assert.equal(getAgyPool(), shared)
})

test('RAM tier defaults follow <12 GiB -> 2/1, 12-<24 GiB -> 3/2, >=24 GiB -> 4/3 with 120s/10s idle TTLs', () => {
  assert.deepEqual(defaultPoolLimits(8 * GIB), { maxProcesses: 2, maxSubagents: 1 })
  assert.deepEqual(defaultPoolLimits(16 * GIB), { maxProcesses: 3, maxSubagents: 2 })
  assert.deepEqual(defaultPoolLimits(32 * GIB), { maxProcesses: 4, maxSubagents: 3 })
  assert.equal(MAIN_IDLE_MS, 120_000)
  assert.equal(SUBAGENT_IDLE_MS, 10_000)
})

test('P1-1: disabling plugin or stopping model while request is queued causes ZERO subsequent CLI spawns across all 3 adapters', async () => {
  await withTempDir('tw-acp-p1-1-', async dir => {
    const pool = createProcessPool({ maxProcesses: 2, maxSubagents: 1, queueTimeoutMs: 5_000 })
    // 占满子代理名额，使后续子代理请求全部进入队列
    const blocker = await pool.acquire({ sessionId: 'hold-sub', isSubagent: true })
    blocker.setState('running')

    let qoderSpawns = 0
    await mkdir(join(dir, 'q'), { recursive: true })
    const qModels = createQoderStore(join(dir, 'q'))
    await qModels.replace([{ id: 'qwen', name: 'Qwen', rate: 1 }])
    await qModels.set('qwen', true)
    const qoder = createQoderModels({
      subprocess: { spawn() { qoderSpawns++; throw new Error('must not spawn after close') } },
      cliPath: () => QODER_FAKE,
      configDir: join(dir, 'q'),
      models: qModels,
      pool,
    })

    let agySpawns = 0
    const aModels = createAgyStore(join(dir, 'a'))
    await aModels.agree()
    await aModels.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }])
    await aModels.set('gemini-4-neon', true)
    const agy = createAntigravityModels({
      subprocess: { spawn() { agySpawns++; throw new Error('must not spawn after stopAll') } },
      cliPath: () => AGY_FAKE,
      root: join(dir, 'a'),
      models: aModels,
      pool,
    })

    let codexSpawns = 0
    const cModels = createCodexStore(join(dir, 'c'))
    await cModels.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }])
    await cModels.set('gpt-5.2-codex', true)
    const codex = createCodexModels({
      loadSdk: async () => makeFakeCodexSdk(),
      launch: () => { codexSpawns++; throw new Error('must not spawn after stopAll') },
      executable: () => join(dir, 'codex-acp'),
      home: join(dir, 'c'),
      models: cModels,
      pool,
    })

    const drain = async iter => { for await (const _ of iter) { /* noop */ } }
    const p1 = drain(qoder.adapter.stream({ sessionId: 'q-sub', origin: 'subagent', model: 'qwen', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))
    const p2 = drain(agy.adapter.stream({ sessionId: 'a-sub', origin: 'subagent', model: 'gemini-4-neon', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))
    const p3 = drain(codex.adapter.stream({ sessionId: 'c-sub', origin: 'subagent', model: 'gpt-5.2-codex', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))

    await delay(15)
    assert.equal(pool.stats().queuedSubagents, 3)

    // 撤销授权并停用插件，随后释放阻塞名额
    await Promise.all([qoder.close(), agy.stopAll(), codex.stopAll()])
    blocker.release()

    const settled = await Promise.allSettled([p1, p2, p3])
    assert.ok(settled.every(r => r.status === 'rejected'))
    assert.equal(qoderSpawns, 0, 'Qoder must not spawn after close')
    assert.equal(agySpawns, 0, 'Antigravity must not spawn after stopAll')
    assert.equal(codexSpawns, 0, 'Codex must not spawn after stopAll')
    assert.equal(pool.stats().active, 0)
    assert.equal(pool.stats().queuedSubagents, 0)
  })
})

test('P1-2: stubborn CLI refusing to exit keeps pool lease occupied until child.done actually resolves', async () => {
  await withTempDir('tw-acp-p1-2-', async dir => {
    const pool = createProcessPool({ maxProcesses: 2, maxSubagents: 1, queueTimeoutMs: 5_000 })
    let releaseOsExit
    const stubbornDone = new Promise(resolve => { releaseOsExit = resolve })

    const models = createAgyStore(dir)
    await models.agree()
    await models.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }])
    await models.set('gemini-4-neon', true)

    const agy = createAntigravityModels({
      subprocess: {
        spawn() {
          const stdin = new PassThrough()
          stdin.resume()
          const stdout = new PassThrough()
          // 故意不响应 initialize，触发 start_timeout；且 waitForExit 超时返回 false，OS 进程仍未退出
          return {
            stdin,
            stdout,
            done: stubbornDone,
            collected: { stderr: { readFrom: () => ({ text: '' }) } },
            terminate() {},
            async waitForExit() { return false },
          }
        },
      },
      cliPath: () => AGY_FAKE,
      root: dir,
      models,
      pool,
      startMs: 30,
    })

    await assert.rejects(async () => {
      for await (const _ of agy.adapter.stream({
        sessionId: 'stubborn-sub',
        origin: 'subagent',
        model: 'gemini-4-neon',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      })) { /* noop */ }
    })

    // 即使 openAcp.close() 已返回，因 OS 子进程尚未真正退出，名额绝不能提前释放
    await delay(20)
    assert.equal(pool.stats().active, 1, 'lease must remain held while OS process is still alive')
    assert.equal(pool.stats().subagents, 1)

    // 一旦 OS 进程真实退出（child.done resolve），名额立刻归还
    releaseOsExit({ exitCode: 137, signal: 'SIGKILL' })
    await delay(20)
    assert.equal(pool.stats().active, 0, 'lease must release once OS process actually exits')
    assert.equal(pool.stats().subagents, 0)
  })
})

test('P2-1: cross-plugin PoolBusyError from foreign module realm is recognized via error.code === pool_busy', async () => {
  await withTempDir('tw-acp-p2-1-', async dir => {
    // 构造来自另一模块域（非 instanceof PoolBusyError）但带稳定 code: 'pool_busy' 的错误
    const foreignPool = {
      async acquire() {
        const err = new Error('acp_pool_busy')
        err.code = 'pool_busy'
        throw err
      },
    }

    await mkdir(join(dir, 'q'), { recursive: true })
    const qModels = createQoderStore(join(dir, 'q'))
    await qModels.replace([{ id: 'qwen', name: 'Qwen', rate: 1 }])
    await qModels.set('qwen', true)
    const qoder = createQoderModels({ subprocess: qoderSubprocess, cliPath: () => QODER_FAKE, configDir: join(dir, 'q'), models: qModels, pool: foreignPool })

    const aModels = createAgyStore(join(dir, 'a'))
    await aModels.agree()
    await aModels.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }])
    await aModels.set('gemini-4-neon', true)
    const agy = createAntigravityModels({ subprocess: createAgySubprocess(), cliPath: () => AGY_FAKE, root: join(dir, 'a'), models: aModels, pool: foreignPool })

    const cModels = createCodexStore(join(dir, 'c'))
    await cModels.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }])
    await cModels.set('gpt-5.2-codex', true)
    const codex = createCodexModels({ loadSdk: async () => makeFakeCodexSdk(), launch: () => { throw new Error('unused') }, executable: () => join(dir, 'codex-acp'), home: join(dir, 'c'), models: cModels, pool: foreignPool })

    for (const [label, adapter, model] of [
      ['qoder', qoder.adapter, 'qwen'],
      ['antigravity', agy.adapter, 'gemini-4-neon'],
      ['codex', codex.adapter, 'gpt-5.2-codex'],
    ]) {
      await assert.rejects(async () => {
        for await (const _ of adapter.stream({
          sessionId: `busy-${label}`,
          model,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        })) { /* noop */ }
      }, err => err.code === 'TIMEOUT' && /并发上限|process limit/i.test(err.message), `${label} must map foreign pool_busy to TIMEOUT concurrency message`)
    }
  })
})

test('P1-3: real Qoder + Antigravity + Codex adapters share one pool under concurrent load, complete tool round-trips, and reclaim subagents', async () => {
  await withTempDir('tw-acp-real-mix-', async dir => {
    const pool = createProcessPool({ maxProcesses: 3, maxSubagents: 2, queueTimeoutMs: 15_000 })

    // 1. Real Qoder adapter with fake-qoder.mjs
    const qDir = join(dir, 'q')
    await mkdir(qDir, { recursive: true })
    const qModels = createQoderStore(qDir)
    await qModels.replace([{ id: 'qwen', name: 'Qwen', rate: 1 }])
    await qModels.set('qwen', true)
    const qoder = createQoderModels({
      subprocess: Object.assign(Object.create(qoderSubprocess), { spawned: 0 }),
      cliPath: () => QODER_FAKE,
      configDir: qDir,
      models: qModels,
      pool,
    })

    // 2. Real Antigravity adapter with fake-acp.mjs (ok mode)
    const aDir = join(dir, 'a')
    const aModels = createAgyStore(aDir)
    await aModels.agree()
    await aModels.replace([{ id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' }])
    await aModels.set('gemini-4-hydrogen', true)
    const agy = createAntigravityModels({
      subprocess: createAgySubprocess({ extraEnv: { FAKE_AGY_MODE: 'ok' } }),
      cliPath: () => AGY_FAKE,
      root: aDir,
      models: aModels,
      pool,
    })

    // 3. Real Codex adapter with fake SDK
    const cDir = join(dir, 'c')
    const cModels = createCodexStore(cDir)
    await cModels.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }])
    await cModels.set('gpt-5.2-codex', true)
    const codex = createCodexModels({
      loadSdk: async () => makeFakeCodexSdk(),
      launch: () => {
        let resolveExit
        const exited = new Promise(resolve => { resolveExit = resolve })
        return {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          exited,
          async stop() { resolveExit() },
        }
      },
      executable: () => join(dir, 'codex-acp'),
      home: cDir,
      models: cModels,
      pool,
    })

    const runOne = async (adapter, opts) => {
      let text = ''
      for await (const ev of adapter.stream(opts)) {
        if (ev.type === 'text-delta') text += ev.text
      }
      return text
    }

    // 并发跑 6 个子代理（每家 2 个）+ 1 个主会话（Antigravity），全部经真实 adapter.stream()
    const jobs = [
      runOne(agy.adapter, { sessionId: 'main-agy', model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: [{ type: 'text', text: 'main' }] }] }),
      ...[0, 1].map(i => {
        const sid = `sub-q-${i}`
        qoder.markSubagent(sid)
        return runOne(qoder.adapter, { sessionId: sid, model: 'qwen', messages: [{ role: 'user', content: [{ type: 'text', text: `q${i}` }] }] })
          .finally(() => qoder.forget(sid))
      }),
      ...[0, 1].map(i => {
        const sid = `sub-a-${i}`
        agy.markSubagent(sid)
        return runOne(agy.adapter, { sessionId: sid, model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: [{ type: 'text', text: `a${i}` }] }] })
          .finally(() => agy.forget(sid))
      }),
      ...[0, 1].map(i => {
        const sid = `sub-c-${i}`
        codex.markSubagent(sid)
        return runOne(codex.adapter, { sessionId: sid, model: 'gpt-5.2-codex', messages: [{ role: 'user', content: [{ type: 'text', text: `c${i}` }] }] })
          .finally(() => codex.forget(sid))
      }),
    ]

    const outputs = await Promise.all(jobs)
    assert.ok(outputs.every(t => t.length > 0), 'every real adapter turn must return non-empty text')
    assert.ok(pool.stats().peakTotal <= 3, `real mixed peakTotal exceeded 3: ${pool.stats().peakTotal}`)
    assert.ok(pool.stats().peakSubagents <= 2, `real mixed peakSubagents exceeded 2: ${pool.stats().peakSubagents}`)
    // 所有子代理经 forget() 立即回收后，等待 OS 子进程确认退出释放名额，只剩 1 个空闲主会话
    const waitFor = async pred => {
      for (let i = 0; i < 100; i++) { if (pred()) return; await delay(20) }
    }
    await waitFor(() => pool.stats().subagents === 0)
    assert.equal(pool.stats().subagents, 0)
    assert.equal(pool.stats().active, 1)

    await Promise.all([qoder.close(), agy.stopAll(), codex.stopAll()])
    await waitFor(() => pool.stats().active === 0)
    assert.equal(pool.stats().active, 0)
  })
})

test('eviction strictly targets idle subagents then idle main sessions and never force-evicts waiting-tool sessions', async () => {
  const pool = createProcessPool({ maxProcesses: 3, maxSubagents: 2, queueTimeoutMs: 200 })
  const closed = []

  const main1 = await pool.acquire({ sessionId: 'main-1', isSubagent: false })
  main1.bindClose(async () => { closed.push('main-1'); main1.release() })
  main1.setState('idle')

  const sub1 = await pool.acquire({ sessionId: 'sub-1', isSubagent: true })
  sub1.bindClose(async () => { closed.push('sub-1'); sub1.release() })
  sub1.setState('waiting-tool')

  const sub2 = await pool.acquire({ sessionId: 'sub-2', isSubagent: true })
  sub2.bindClose(async () => { closed.push('sub-2'); sub2.release() })
  sub2.setState('idle')

  const sub3 = await pool.acquire({ sessionId: 'sub-3', isSubagent: true })
  assert.deepEqual(closed, ['sub-2'])
  sub3.setState('waiting-tool')

  await assert.rejects(
    () => pool.acquire({ sessionId: 'sub-nested', isSubagent: true, timeoutMs: 60 }),
    err => err instanceof PoolBusyError && err.code === 'pool_busy',
  )
  assert.deepEqual(closed, ['sub-2'])

  main1.release()
  sub1.release()
  sub3.release()
  assert.equal(pool.stats().active, 0)
})

test('dual-limiter deadlock regression: dsh-request-concurrency + ACP pool never deadlock on tool continuation', async () => {
  const listeners = []
  const disposers = []
  const ctx = {
    effect: fn => disposers.push(fn()),
    on: (name, fn) => { if (name === 'llm/stream') listeners.push(fn) },
  }
  installConcurrency(ctx, 3)
  const runStream = (options, impl) => listeners[0](options, impl)

  const acpPool = createProcessPool({ maxProcesses: 3, maxSubagents: 2, queueTimeoutMs: 5_000 })
  assert.ok(ACP_PROVIDERS.has('tokenworks-qoder'))
  assert.ok(ACP_PROVIDERS.has('tokenworks-codex'))
  assert.ok(ACP_PROVIDERS.has('tokenworks-antigravity'))

  const existing = [
    await acpPool.acquire({ sessionId: 'm1', isSubagent: false }),
    await acpPool.acquire({ sessionId: 's1', isSubagent: true }),
    await acpPool.acquire({ sessionId: 's2', isSubagent: true }),
  ]
  for (const l of existing) l.setState('waiting-tool')

  const newRequests = ['n1', 'n2', 'n3'].map((id, idx) => (async () => {
    const out = []
    for await (const ev of runStream({ provider: idx === 0 ? 'tokenworks-qoder' : idx === 1 ? 'tokenworks-codex' : 'tokenworks-antigravity' }, async function* () {
      const lease = await acpPool.acquire({ sessionId: id, isSubagent: idx > 0 })
      try { yield `done:${id}` } finally { lease.release() }
    })) out.push(ev)
    return out
  })())

  await delay(15)
  const continuations = existing.map((lease, idx) => (async () => {
    const out = []
    for await (const ev of runStream({ provider: 'tokenworks-codex', messages: [{ role: 'tool' }] }, async function* () {
      lease.setState('running')
      yield `resumed:${idx}`
      lease.release()
    })) out.push(ev)
    return out
  })())

  const [resumed, finished] = await Promise.all([Promise.all(continuations), Promise.all(newRequests)])
  assert.equal(resumed.length, 3)
  assert.equal(finished.length, 3)
  assert.equal(acpPool.stats().active, 0)
  for (const d of disposers) d?.()
})

test('R2-P1: Qoder start_timeout retry never spawns a second process if first stubborn process has not exited', async () => {
  await withTempDir('tw-acp-r2-retry-', async dir => {
    const pool = createProcessPool({ maxProcesses: 1, maxSubagents: 0, queueTimeoutMs: 5_000 })
    const qDir = join(dir, 'q')
    await mkdir(qDir, { recursive: true })
    const qModels = createQoderStore(qDir)
    await qModels.replace([{ id: 'qwen', name: 'Qwen', rate: 1 }])
    await qModels.set('qwen', true)

    let independentSpawns = 0
    let releaseFirstExit
    const firstDone = new Promise(resolve => { releaseFirstExit = resolve })

    const qoder = createQoderModels({
      subprocess: {
        spawn() {
          independentSpawns++
          const stdin = new PassThrough()
          stdin.resume()
          const stdout = new PassThrough()
          const stderr = new PassThrough()
          return {
            stdin,
            stdout,
            stderr,
            done: firstDone,
            collected: { stderr: { readFrom: () => ({ text: '' }) } },
            terminate() {},
            async waitForExit() { return false },
          }
        },
      },
      cliPath: () => QODER_FAKE,
      configDir: qDir,
      models: qModels,
      pool,
      startMs: 30,
    })

    await assert.rejects(async () => {
      for await (const _ of qoder.adapter.stream({
        sessionId: 'retry-main',
        model: 'qwen',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      })) { /* noop */ }
    })

    assert.equal(independentSpawns, 1, 'must NOT spawn a 2nd process while 1st stubborn process is still alive')
    assert.equal(pool.stats().active, 1, 'lease must remain occupied until 1st process exits')

    releaseFirstExit({ exitCode: 137, signal: 'SIGKILL' })
    await delay(30)
    assert.equal(pool.stats().active, 0)
  })
})

test('R2-P2: forget(sessionId) cancels queued requests so releasing pool triggers ZERO spawns across all 3 plugins', async () => {
  await withTempDir('tw-acp-r2-forget-', async dir => {
    const pool = createProcessPool({ maxProcesses: 2, maxSubagents: 1, queueTimeoutMs: 5_000 })
    const blocker = await pool.acquire({ sessionId: 'hold', isSubagent: true })
    blocker.setState('running')

    let qSpawns = 0, aSpawns = 0, cSpawns = 0
    await mkdir(join(dir, 'q'), { recursive: true })
    const qModels = createQoderStore(join(dir, 'q'))
    await qModels.replace([{ id: 'qwen', name: 'Qwen', rate: 1 }])
    await qModels.set('qwen', true)
    const qoder = createQoderModels({ subprocess: { spawn() { qSpawns++; throw new Error('no') } }, cliPath: () => QODER_FAKE, configDir: join(dir, 'q'), models: qModels, pool })

    const aModels = createAgyStore(join(dir, 'a'))
    await aModels.agree()
    await aModels.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }])
    await aModels.set('gemini-4-neon', true)
    const agy = createAntigravityModels({ subprocess: { spawn() { aSpawns++; throw new Error('no') } }, cliPath: () => AGY_FAKE, root: join(dir, 'a'), models: aModels, pool })

    const cModels = createCodexStore(join(dir, 'c'))
    await cModels.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }])
    await cModels.set('gpt-5.2-codex', true)
    const codex = createCodexModels({ loadSdk: async () => makeFakeCodexSdk(), launch: () => { cSpawns++; throw new Error('no') }, executable: () => join(dir, 'codex-acp'), home: join(dir, 'c'), models: cModels, pool })

    const drain = async iter => { for await (const _ of iter) { /* noop */ } }
    const p1 = drain(qoder.adapter.stream({ sessionId: 'q-forget', origin: 'subagent', model: 'qwen', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))
    const p2 = drain(agy.adapter.stream({ sessionId: 'a-forget', origin: 'subagent', model: 'gemini-4-neon', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))
    const p3 = drain(codex.adapter.stream({ sessionId: 'c-forget', origin: 'subagent', model: 'gpt-5.2-codex', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))

    await delay(15)
    assert.equal(pool.stats().queuedSubagents, 3)

    await Promise.all([qoder.forget('q-forget'), agy.forget('a-forget'), codex.forget('c-forget')])
    blocker.release()

    const settled = await Promise.allSettled([p1, p2, p3])
    assert.ok(settled.every(r => r.status === 'rejected'))
    assert.equal(qSpawns, 0)
    assert.equal(aSpawns, 0)
    assert.equal(cSpawns, 0)
    assert.equal(pool.stats().active, 0)
  })
})

test('20 concurrent subagents with delayed startup never overshoot budget and cancelling 15 queued waiters spawns zero extra', async () => {
  const pool = createProcessPool({ maxProcesses: 3, maxSubagents: 2, queueTimeoutMs: 10_000 })
  let liveProcs = 0
  let maxLiveProcs = 0
  let mainStartedWhileSubagentsQueued = false

  const subJobs = Array.from({ length: 20 }, (_, i) => (async () => {
    const lease = await pool.acquire({ sessionId: `sub-${i}`, isSubagent: true })
    try {
      await delay(10)
      liveProcs++
      if (liveProcs > maxLiveProcs) maxLiveProcs = liveProcs
      lease.setState('running')
      await delay(10)
    } finally {
      liveProcs--
      lease.release()
    }
  })())

  await delay(5)
  const mainLease = await pool.acquire({ sessionId: 'main-1', isSubagent: false })
  if (pool.stats().queuedSubagents > 0) mainStartedWhileSubagentsQueued = true
  mainLease.setState('running')
  await delay(5)
  mainLease.release()

  await Promise.all(subJobs)
  assert.equal(mainStartedWhileSubagentsQueued, true)
  assert.ok(maxLiveProcs <= 2)
  assert.ok(pool.stats().peakTotal <= 3)

  // 批量取消 15 个排队中的子代理，验证不会额外启动
  let spawned = 0
  const releaseFirst = []
  const controllers = Array.from({ length: 20 }, () => new AbortController())
  const tasks = controllers.map((c, i) => (async () => {
    const lease = await pool.acquire({ sessionId: `cancel-${i}`, isSubagent: true, signal: c.signal })
    spawned++
    if (i < 2) await new Promise(resolve => releaseFirst.push(resolve))
    lease.release()
  })())
  await delay(10)
  for (let i = 5; i < 20; i++) controllers[i].abort(new Error('user_cancelled'))
  for (const done of releaseFirst) done()
  const settled = await Promise.allSettled(tasks)
  assert.equal(settled.filter(r => r.status === 'rejected').length, 15)
  assert.equal(spawned, 5)
  assert.equal(pool.stats().active, 0)
})

test('R2-E2E: real adapter tool-bridge round-trip, independent live process counter, and host agent/status subagent reclamation', async () => {
  await withTempDir('tw-acp-r2-e2e-', async dir => {
    let liveOsProcs = 0
    let peakOsProcs = 0
    const baseSub = createAgySubprocess({ extraEnv: { FAKE_AGY_MODE: 'mcp-tool-call' } })
    const trackedSub = {
      spawn(opts) {
        const isAcp = Array.isArray(opts.argv) && opts.argv.includes('acp')
        if (isAcp) {
          liveOsProcs++
          if (liveOsProcs > peakOsProcs) peakOsProcs = liveOsProcs
        }
        const child = baseSub.spawn(opts)
        if (isAcp) child.done.finally(() => { liveOsProcs-- })
        return child
      },
    }

    const listeners = new Map()
    const ctx = {
      subprocess: trackedSub,
      tools: { register: () => () => {} },
      approval: { config: { policy: 'on-request' }, overrideOf: () => undefined, request: async () => 'allowed-once' },
      emit: () => {},
      inject: (deps, fn) => {
        if (deps.includes('llm')) {
          fn({
            llm: { registerAdapter: () => () => {} },
            effect: () => {},
            on: (name, handler) => listeners.set(name, handler),
          })
        }
      },
    }

    const plugin = applyAntigravity(ctx, { cliPath: AGY_FAKE }, { root: dir })
    await plugin.signIn()
    await plugin.setModel('gemini-4-neon', true, true)
    // signIn() 期间启动过一次 0-turn discover，重置计数器以专注统计对话期的进程峰值
    peakOsProcs = 0
    // 经真实宿主事件登记子代理
    const onStatus = listeners.get('agent/status')
    assert.equal(typeof onStatus, 'function')
    onStatus({ agent: { session: { id: 'host-sub-1', header: { origin: 'subagent' } } }, status: 'running' })

    const tools = [{ name: 'bash', description: 'Run command', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } }]
    const firstMessages = [{ role: 'user', content: [{ type: 'text', text: 'run tool' }] }]

    const turn1 = []
    for await (const ev of plugin.adapter.stream({
      sessionId: 'host-sub-1',
      model: 'gemini-4-neon',
      system: 'Be helpful',
      tools,
      messages: firstMessages,
    })) turn1.push(ev)
    const callBlock = turn1.find(e => e.type === 'block-end' && e.block?.type === 'tool-call')?.block
    assert.ok(callBlock, 'expected real MCP tool-call block')
    assert.equal(liveOsProcs, 1, 'process must stay alive while waiting for tool result')

    const turn2 = []
    for await (const ev of plugin.adapter.stream({
      sessionId: 'host-sub-1',
      model: 'gemini-4-neon',
      system: 'Be helpful',
      tools,
      messages: [
        ...firstMessages,
        { role: 'assistant', content: [{ type: 'tool-call', id: callBlock.id, name: callBlock.name, arguments: callBlock.arguments }] },
        { role: 'tool', toolCallId: callBlock.id, content: [{ type: 'text', text: 'e2e-ok' }] },
      ],
    })) turn2.push(ev)
    assert.ok(turn2.some(e => e.type === 'text-delta' && e.text === 'tool-result:e2e-ok'))

    // 经真实宿主 agent/status: idle 事件触发子代理立即回收
    onStatus({ agent: { session: { id: 'host-sub-1', header: { origin: 'subagent' } } }, status: 'idle' })
    for (let i = 0; i < 100 && liveOsProcs > 0; i++) await delay(20)
    assert.equal(liveOsProcs, 0, 'subagent OS process must be reclaimed immediately on host agent/status idle')
    assert.equal(peakOsProcs, 1)

    await plugin.dispose()
  })
})

test('R3-P2a: immediate 0ms forget(sessionId) before first await cancels request with ZERO queued and ZERO spawns across all 3 plugins', async () => {
  await withTempDir('tw-acp-r3-imm-forget-', async dir => {
    const pool = createProcessPool({ maxProcesses: 2, maxSubagents: 1, queueTimeoutMs: 5_000 })
    const blocker = await pool.acquire({ sessionId: 'hold', isSubagent: true })
    blocker.setState('running')

    let qSpawns = 0, aSpawns = 0, cSpawns = 0
    await mkdir(join(dir, 'q'), { recursive: true })
    const qModels = createQoderStore(join(dir, 'q'))
    await qModels.replace([{ id: 'qwen', name: 'Qwen', rate: 1 }])
    await qModels.set('qwen', true)
    const qoder = createQoderModels({ subprocess: { spawn() { qSpawns++; throw new Error('no') } }, cliPath: () => QODER_FAKE, configDir: join(dir, 'q'), models: qModels, pool })

    const aModels = createAgyStore(join(dir, 'a'))
    await aModels.agree()
    await aModels.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }])
    await aModels.set('gemini-4-neon', true)
    const agy = createAntigravityModels({ subprocess: { spawn() { aSpawns++; throw new Error('no') } }, cliPath: () => AGY_FAKE, root: join(dir, 'a'), models: aModels, pool })

    const cModels = createCodexStore(join(dir, 'c'))
    await cModels.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }])
    await cModels.set('gpt-5.2-codex', true)
    const codex = createCodexModels({ loadSdk: async () => makeFakeCodexSdk(), launch: () => { cSpawns++; throw new Error('no') }, executable: () => join(dir, 'codex-acp'), home: join(dir, 'c'), models: cModels, pool })

    const drain = async iter => { for await (const _ of iter) { /* noop */ } }
    const p1 = drain(qoder.adapter.stream({ sessionId: 'q-imm', origin: 'subagent', model: 'qwen', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))
    const p2 = drain(agy.adapter.stream({ sessionId: 'a-imm', origin: 'subagent', model: 'gemini-4-neon', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))
    const p3 = drain(codex.adapter.stream({ sessionId: 'c-imm', origin: 'subagent', model: 'gpt-5.2-codex', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))

    // 0ms 立即销毁（不等待任何微任务或计时器）
    await Promise.all([qoder.forget('q-imm'), agy.forget('a-imm'), codex.forget('c-imm')])
    assert.equal(pool.stats().queuedSubagents, 0, 'no request may remain queued after immediate forget()')
    blocker.release()

    const settled = await Promise.allSettled([p1, p2, p3])
    assert.ok(settled.every(r => r.status === 'rejected'))
    assert.equal(qSpawns, 0)
    assert.equal(aSpawns, 0)
    assert.equal(cSpawns, 0)
    assert.equal(pool.stats().active, 0)
  })
})

test('R3-P2b: forget(sessionId) while awaiting old talk.close() cancels replacement request with ZERO new spawns across all 3 plugins', async () => {
  await withTempDir('tw-acp-r3-mid-close-', async dir => {
    const pool = createProcessPool({ maxProcesses: 4, maxSubagents: 3, queueTimeoutMs: 5_000 })

    // 构造一个把第一次 spawn 的 waitForExit 卡在 deferred gate 的包装器
    const wrapSlowClose = baseSub => {
      let spawns = 0
      let markCloseStarted
      const closeStarted = new Promise(resolve => { markCloseStarted = resolve })
      let releaseClose
      const closeGate = new Promise(resolve => { releaseClose = resolve })
      return {
        get spawns() { return spawns },
        closeStarted,
        releaseClose,
        subprocess: {
          spawn(opts) {
            const idx = ++spawns
            const child = baseSub.spawn(opts)
            if (idx > 1) return child
            return {
              ...child,
              terminate(sig) {
                markCloseStarted()
                return child.terminate(sig)
              },
              async waitForExit(signal) {
                markCloseStarted()
                await closeGate
                return child.waitForExit(signal)
              },
            }
          },
        },
      }
    }

    // 1. Qoder
    await mkdir(join(dir, 'q'), { recursive: true })
    const qModels = createQoderStore(join(dir, 'q'))
    await qModels.replace([{ id: 'qwen', name: 'Qwen', rate: 1 }, { id: 'qwen-2', name: 'Qwen 2', rate: 1 }])
    await qModels.set('qwen', true)
    await qModels.set('qwen-2', true)
    const qWrap = wrapSlowClose(qoderSubprocess)
    const qoder = createQoderModels({ subprocess: qWrap.subprocess, cliPath: () => QODER_FAKE, configDir: join(dir, 'q'), models: qModels, pool })

    // 2. Antigravity
    const aModels = createAgyStore(join(dir, 'a'))
    await aModels.agree()
    await aModels.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }, { id: 'gemini-4-carbon', name: 'Gemini Carbon' }])
    await aModels.set('gemini-4-neon', true)
    await aModels.set('gemini-4-carbon', true)
    const aWrap = wrapSlowClose(createAgySubprocess())
    const agy = createAntigravityModels({ subprocess: aWrap.subprocess, cliPath: () => AGY_FAKE, root: join(dir, 'a'), models: aModels, pool })

    // 3. Codex
    const cModels = createCodexStore(join(dir, 'c'))
    await cModels.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }, { id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }])
    await cModels.set('gpt-5.2-codex', true)
    await cModels.set('gpt-5.3-codex', true)
    let cSpawns = 0
    let markCodexClose
    const codexCloseStarted = new Promise(resolve => { markCodexClose = resolve })
    let releaseCodexClose
    const codexCloseGate = new Promise(resolve => { releaseCodexClose = resolve })
    const baseCodexSdk = makeFakeCodexSdk()
    const slowCloseCodexSdk = {
      ...baseCodexSdk,
      client() {
        const cli = baseCodexSdk.client()
        const origConnect = cli.connect.bind(cli)
        cli.connect = () => {
          const conn = origConnect()
          const origReq = conn.agent.request.bind(conn.agent)
          conn.agent.request = async (method, params) => {
            if (method === 'session/close') {
              markCodexClose()
              await codexCloseGate
            }
            return origReq(method, params)
          }
          return conn
        }
        return cli
      },
    }
    const codex = createCodexModels({
      loadSdk: async () => slowCloseCodexSdk,
      launch: () => {
        cSpawns++
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        let onExit
        const done = new Promise(resolve => { onExit = resolve })
        return {
          stdin,
          stdout,
          stderr: new PassThrough(),
          done,
          kill() { onExit?.({ code: 0, signal: null }) },
          waitForExit: async () => { onExit?.({ code: 0, signal: null }); return true },
          stderrTail: () => '',
        }
      },
      executable: () => join(dir, 'codex-acp'),
      home: join(dir, 'c'),
      models: cModels,
      pool,
    })

    const drain = async iter => { for await (const _ of iter) { /* noop */ } }

    // Turn 1: 建立三个活跃会话
    await Promise.all([
      drain(qoder.adapter.stream({ sessionId: 'q-mid', model: 'qwen', messages: [{ role: 'user', content: [{ type: 'text', text: 't1' }] }] })),
      drain(agy.adapter.stream({ sessionId: 'a-mid', model: 'gemini-4-neon', messages: [{ role: 'user', content: [{ type: 'text', text: 't1' }] }] })),
      drain(codex.adapter.stream({ sessionId: 'c-mid', model: 'gpt-5.2-codex', messages: [{ role: 'user', content: [{ type: 'text', text: 't1' }] }] })),
    ])
    assert.equal(qWrap.spawns, 1)
    assert.equal(aWrap.spawns, 1)
    assert.equal(cSpawns, 1)

    // Turn 2: 切换模型触发 await talk.close()，并在 close 期间调用 forget(sessionId)
    const t2q = drain(qoder.adapter.stream({ sessionId: 'q-mid', model: 'qwen-2', messages: [{ role: 'user', content: [{ type: 'text', text: 't2' }] }] }))
    const t2a = drain(agy.adapter.stream({ sessionId: 'a-mid', model: 'gemini-4-carbon', messages: [{ role: 'user', content: [{ type: 'text', text: 't2' }] }] }))
    const t2c = drain(codex.adapter.stream({ sessionId: 'c-mid', model: 'gpt-5.3-codex', messages: [{ role: 'user', content: [{ type: 'text', text: 't2' }] }] }))

    await Promise.all([qWrap.closeStarted, aWrap.closeStarted, codexCloseStarted])
    const fQ = qoder.forget('q-mid')
    const fA = agy.forget('a-mid')
    const fC = codex.forget('c-mid')
    qWrap.releaseClose()
    aWrap.releaseClose()
    releaseCodexClose()

    const settled = await Promise.allSettled([t2q, t2a, t2c])
    await Promise.all([fQ, fA, fC])
    assert.ok(settled.every(r => r.status === 'rejected'), 'replacement turns must abort when forgotten mid-close')
    assert.equal(qWrap.spawns, 1, 'Qoder must NOT spawn replacement process')
    assert.equal(aWrap.spawns, 1, 'Antigravity must NOT spawn replacement process')
    assert.equal(cSpawns, 1, 'Codex must NOT spawn replacement process')
    for (let i = 0; i < 50 && pool.stats().active > 0; i++) await delay(20)
    assert.equal(pool.stats().active, 0)
  })
})
