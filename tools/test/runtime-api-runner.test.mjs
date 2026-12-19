// Runtime API 的执行器与 Host 桥：会话重连、事件翻页、产物、审批、并发与取消。
// 全部用内存替身：bridge / store / normalize 都是注入的，不碰网络与真实状态目录。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createHostBridge } from '../../edition/runtime/cli/lib/api/bridge.mjs'
import { createRunner } from '../../edition/runtime/cli/lib/api/runner.mjs'
import { failure } from '../../edition/runtime/cli/lib/errors.mjs'

// ---- 替身 ------------------------------------------------------------------

function deferred() {
  let resolve
  const promise = new Promise(resolve_ => { resolve = resolve_ })
  return { promise, resolve }
}

/** 记录事件，并提供「等到某类事件出现」的等待点。 */
function collector(runner) {
  const events = []
  const waiters = new Set()
  const matches = (event, type, runId) => event.type === type && (runId === undefined || event.runId === runId)
  runner.subscribe(event => {
    events.push(event)
    for (const waiter of [...waiters]) {
      if (!matches(event, waiter.type, waiter.runId)) continue
      waiters.delete(waiter)
      waiter.resolve()
    }
  })
  return {
    events,
    until(type, runId) {
      if (events.some(event => matches(event, type, runId))) return Promise.resolve()
      return new Promise(resolve => { waiters.add({ type, runId, resolve }) })
    },
  }
}

function createStore(runs = []) {
  const records = new Map(runs.map(run => [run.id, run]))
  const events = new Map()
  return {
    records,
    events,
    async readRun(layout, id) { return records.get(id) ?? null },
    async updateRun(layout, id, patch) {
      const run = records.get(id)
      if (run === undefined) throw failure('no-such-run', id)
      const next = { ...run, ...patch, updatedAt: new Date().toISOString() }
      records.set(id, next)
      return next
    },
    async appendEvent(layout, runId, { type, data }) {
      const list = events.get(runId) ?? []
      const event = { seq: list.length + 1, at: new Date().toISOString(), runId, type, data }
      list.push(event)
      events.set(runId, list)
      return event
    },
    async listRuns() { return [...records.values()] },
    async markInterrupted() {
      let count = 0
      for (const run of [...records.values()]) {
        if (['succeeded', 'failed', 'cancelled'].includes(run.status)) continue
        records.set(run.id, { ...run, status: 'failed', error: { code: 'host-restarted', message: '监督进程重启' } })
        count += 1
      }
      return count
    },
  }
}

function createAudit() {
  const entries = []
  return { entries, write(event, fields = {}) { entries.push({ event, ...fields }) } }
}

/** 与 normalize.mjs 同形的最小实现：只覆盖这里用到的宿主事件。 */
const normalize = {
  normalizeHostEvent(event) {
    const data = event?.data ?? {}
    switch (event?.type) {
      case 'turn/start':
        return { type: 'turn.started', data: { turn: data.turn } }
      case 'turn/end': {
        const reason = data.reason ?? {}
        const mapped = { turn: data.turn, outcome: reason.kind ?? 'unknown' }
        if (reason.kind === 'error') mapped.error = { code: reason.error?.code ?? 'unknown', message: reason.error?.message ?? '' }
        return { type: 'turn.ended', data: mapped }
      }
      case 'assistant/message': {
        const text = (data.message?.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('')
        return {
          type: 'message.assistant',
          data: { turn: data.turn, step: data.step, text, ...(data.usage ? { usage: data.usage } : {}), ...(data.interrupted ? { interrupted: true } : {}) },
        }
      }
      case 'tool/call':
        return { type: 'tool.called', data: { turn: data.turn, step: data.step, callId: data.callId, name: data.name, arguments: data.arguments } }
      case 'tool/result':
        return {
          type: 'tool.result',
          data: {
            turn: data.turn,
            step: data.step,
            callId: data.message?.toolCallId,
            isError: data.message?.isError === true,
            text: String(data.message?.content ?? ''),
          },
        }
      default:
        return null
    }
  },
  presentedPaths(event) {
    const files = event?.data?.files
    return Array.isArray(files) ? files.map(file => file?.path).filter(value => typeof value === 'string') : []
  },
  modelOf(event) {
    if (event?.type === 'request/header') {
      const config = event.data?.header?.config
      return config === undefined || config === null ? null : { provider: config.provider, model: config.model, ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}) }
    }
    if (event?.type === 'request/context') {
      if (typeof event.data?.model !== 'string') return null
      return { provider: event.data.provider, model: event.data.model, ...(event.data.reasoningEffort ? { reasoningEffort: event.data.reasoningEffort } : {}) }
    }
    return null
  },
  usageOf(event) {
    if (event?.type !== 'assistant/message') return null
    return event.data?.usage ?? null
  },
}

/** 记录每次调用；handler 可以是函数，也可以是按第几次调用取值的数组（最后一项会重复使用）。 */
function createBridge(handlers) {
  const calls = []
  const counters = new Map()
  const call = async (endpoint, args = {}, options = {}) => {
    calls.push({ endpoint, args, options })
    const handler = handlers[endpoint]
    if (handler === undefined) throw failure('unexpected-endpoint', `测试没有安排 ${endpoint}`)
    const nth = counters.get(endpoint) ?? 0
    counters.set(endpoint, nth + 1)
    const step = Array.isArray(handler) ? handler[Math.min(nth, handler.length - 1)] : handler
    return step(args, nth)
  }
  return { calls, call }
}

/** 按 Host 的分页语义取事件：一页最多 pageSize 条，从新往旧切。 */
function pagedEvents(events, pageSize = 5) {
  return args => {
    const { throughSeq, beforeSeq } = args.request
    let window = events
    if (Number.isInteger(throughSeq)) window = window.filter(event => event.seq <= throughSeq)
    if (Number.isInteger(beforeSeq)) window = window.filter(event => event.seq < beforeSeq)
    const page = window.slice(-pageSize)
    return { records: page.map(event => ({ type: 'event', event })), hasMore: page.length < window.length, cursor: window.at(-1)?.seq ?? -1 }
  }
}

const state = (cursor, running, pendingInput = []) => ({ cursor, active: running, running, queue: null, pendingInput })
const waited = (reason, sessionState) => ({ reason, state: sessionState, output: { records: [], truncated: false } })

function runRecord(id, workspace, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    idempotencyKey: null,
    requestHash: 'hash',
    status: 'queued',
    workspace,
    preset: null,
    permissionMode: null,
    model: null,
    input: { text: '看看这个目录' },
    sessionId: null,
    createdAt: new Date().toISOString(),
    startedAt: null,
    updatedAt: new Date().toISOString(),
    finishedAt: null,
    result: null,
    error: null,
    usage: null,
    artifacts: [],
    artifactsTruncated: false,
    cancelRequested: false,
    createdBy: null,
    ...overrides,
  }
}

const apiConfig = (overrides = {}) => ({
  maxConcurrentRuns: 4,
  maxRunSeconds: 3600,
  maxInputBytes: 262144,
  artifactMaxBytes: 67108864,
  artifactScanMaxFiles: 20000,
  waitTimeoutMs: 20000,
  ...overrides,
})

const layout = { apiRunsDir: '/nonexistent/runs' }

function tempWorkspace() {
  return realpathSync(mkdtempSync(path.join(tmpdir(), 'tw-runner-')))
}

function makeRunner(options) {
  const store = options.store ?? createStore()
  const audit = options.audit ?? createAudit()
  const runner = createRunner({
    layout,
    bridge: options.bridge,
    config: options.config ?? apiConfig(),
    audit,
    store,
    normalize,
    emit: options.emit ?? (() => {}),
    now: options.now ?? (() => Date.now()),
    sleep: options.sleep ?? (async () => {}),
    randomUUIDImpl: options.randomUUIDImpl ?? (() => 'req-1'),
  })
  return { runner, store, audit, seen: collector(runner) }
}

const completed = seq => ({ seq, type: 'turn/end', time: seq, data: { turn: 1, reason: { kind: 'completed' } } })
const turnStart = seq => ({ seq, type: 'turn/start', time: seq, data: { turn: 1 } })

// ---- 桥 --------------------------------------------------------------------

test('bridge：传输层错误重开一次会话再试一次，业务错误不重试，第二次失败原样抛出', async () => {
  let opened = 0
  const openSessionImpl = async ({ baseURL, token, ca }) => {
    opened += 1
    return { baseURL, token, ca, id: opened }
  }

  // 第一次 rpc-transport → 重开一次会话；第二次成功。
  let attempts = 0
  const retrying = createHostBridge({
    baseURL: 'https://host', token: 't', openSessionImpl,
    callImpl: async (session, endpoint, args, options) => {
      attempts += 1
      if (attempts === 1) throw failure('rpc-transport', 'HTTP 500')
      return { session: session.id, endpoint, args, options }
    },
  })
  assert.deepEqual(await retrying.call('session/state', { request: { sessionId: 's1' } }, { timeoutMs: 1000 }), {
    session: 2, endpoint: 'session/state', args: { request: { sessionId: 's1' } }, options: { timeoutMs: 1000 },
  })
  assert.equal(opened, 2)
  assert.equal(retrying.session().id, 2)
  assert.equal(await retrying.refresh().then(session => session.id), 3)

  // 业务错误不重试：会话只开一次。
  let businessOpened = 0
  const business = createHostBridge({
    baseURL: 'https://host', token: 't',
    openSessionImpl: async () => { businessOpened += 1; return { id: businessOpened } },
    callImpl: async () => { throw failure('session/not-found', '没有这个会话') },
  })
  await assert.rejects(business.call('session/cancel', { request: { sessionId: 's1' } }), error => error.code === 'session/not-found')
  assert.equal(businessOpened, 1)

  // 两次都是传输层错误：只重试一次，第二次的错误原样抛出。
  let failingOpened = 0
  let failingAttempts = 0
  const failing = createHostBridge({
    baseURL: 'https://host', token: 't',
    openSessionImpl: async () => { failingOpened += 1; return { id: failingOpened } },
    callImpl: async () => { failingAttempts += 1; throw failure('connect-refused', 'Host 拒绝了连接') },
  })
  await assert.rejects(failing.call('session/wait', { request: {} }), error => error.code === 'connect-refused')
  assert.equal(failingAttempts, 2)
  assert.equal(failingOpened, 2)
})

// ---- 正常路径 --------------------------------------------------------------

test('正常路径：建会话、翻页读完事件窗口、结果/用量/产物落盘', async () => {
  const workspace = tempWorkspace()
  const outside = tempWorkspace()
  try {
    writeFileSync(path.join(workspace, 'a.txt'), 'one')
    writeFileSync(path.join(workspace, 'keep.txt'), 'unchanged')
    writeFileSync(path.join(outside, 'secret.txt'), 'nope')
    symlinkSync(path.join(outside, 'secret.txt'), path.join(workspace, 'link.txt'))

    const events = [
      turnStart(0),
      { seq: 1, type: 'assistant/message', time: 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '先看看' }] }, usage: { inputTokens: 1, outputTokens: 2 } } },
      { seq: 2, type: 'tool/call', time: 2, data: { turn: 1, step: 1, callId: 'c1', name: 'read', arguments: '{"path":"a.txt"}' } },
      { seq: 3, type: 'tool/result', time: 3, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: 'one' } } },
      { seq: 4, type: 'deliverables/presented', time: 4, data: { turn: 1, callId: 'c1', files: [{ path: 'report.md', description: '报告' }, { path: path.join(outside, 'secret.txt') }] } },
      { seq: 5, type: 'request/header', time: 5, data: { header: { config: { provider: 'p', model: 'm', reasoningEffort: 'high' } }, reason: 'turn' } },
      { seq: 6, type: 'assistant/message', time: 6, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: '最终答案' }] }, usage: { inputTokens: 3, outputTokens: 4 } } },
      completed(7),
    ]

    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1', agentPreset: 'preset-x' }),
      'session/selectModel': async () => ({ selected: { provider: 'p', model: 'm', reasoningEffort: 'high' } }),
      'permissionPresets/set': async () => ({ currentValue: 'ask' }),
      // 快照之后才动工作区：报告是呈现的文件，a.txt 是被改过的文件。
      'session/prompt': async () => {
        writeFileSync(path.join(workspace, 'report.md'), '# 报告')
        writeFileSync(path.join(workspace, 'a.txt'), 'one-changed')
        return { accepted: true }
      },
      'session/wait': [
        async () => waited('idle', state(7, true)),
        async () => waited('idle', state(7, false)),
      ],
      'session/events': pagedEvents(events),
      'session/projections': async () => ({
        kind: 'sequenced',
        asOfSeq: 7,
        values: { tokenUsage: { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 2 } },
      }),
    })

    const { runner, store, audit, seen } = makeRunner({ bridge })
    await runner.start()
    const run = runRecord('run-1', workspace, {
      preset: 'preset-x',
      permissionMode: 'ask',
      model: { provider: 'p', model: 'm', reasoningEffort: 'high' },
    })
    store.records.set(run.id, run)
    await runner.submit(run)
    await seen.until('run.finished')
    await runner.stop()

    const record = store.records.get('run-1')
    assert.equal(record.status, 'succeeded')
    assert.equal(record.error, null)
    assert.equal(record.sessionId, 's1')
    assert.ok(typeof record.finishedAt === 'string' && record.startedAt !== null)
    assert.deepEqual(record.usage, { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 2 })
    assert.equal(record.result.text, '最终答案')
    assert.equal(record.result.messages.length, 2)
    assert.deepEqual(record.result.messages.map(message => message.text), ['先看看', '最终答案'])
    assert.deepEqual(record.result.messages[1].usage, { inputTokens: 3, outputTokens: 4 })

    // 产物：呈现的文件 + 变过的文件；越出工作区的、没动过的不收。
    assert.deepEqual(record.artifacts.map(artifact => [artifact.path, artifact.source]), [['report.md', 'presented'], ['a.txt', 'workspace']])
    assert.equal(record.artifacts[0].description, '报告')
    assert.equal(record.artifacts[0].name, 'report.md')
    assert.equal(record.artifacts[0].bytes, Buffer.byteLength('# 报告'))
    assert.equal(record.artifacts[1].bytes, Buffer.byteLength('one-changed'))
    assert.ok(record.artifacts.every(artifact => /^art_[0-9a-f]{16}$/.test(artifact.id)))
    assert.equal(new Set(record.artifacts.map(artifact => artifact.id)).size, 2)
    assert.equal(record.artifactsTruncated, false)

    // 会话参数与事件窗口翻页：先读 (afterSeq, throughSeq]，第一页没顶到起点就再往前翻一页。
    const create = bridge.calls.find(call => call.endpoint === 'session/create')
    assert.deepEqual(create.args, { request: { cwd: workspace, agentPreset: 'preset-x' } })
    const prompt = bridge.calls.find(call => call.endpoint === 'session/prompt')
    assert.deepEqual(prompt.args.request.content, [{ type: 'text', text: '看看这个目录' }])
    assert.equal(prompt.args.request.mode, 'queue')
    assert.equal(prompt.args.request.requestId, 'req-1')
    assert.deepEqual(bridge.calls.filter(call => call.endpoint === 'session/wait').map(call => call.args.request.afterSeq), [-1, 7])
    const eventRequests = bridge.calls.filter(call => call.endpoint === 'session/events').map(call => call.args.request)
    assert.deepEqual(eventRequests[0], { address: { kind: 'session', sessionId: 's1' }, throughSeq: 7 })
    assert.deepEqual(eventRequests[1], { address: { kind: 'session', sessionId: 's1' }, throughSeq: 2, beforeSeq: 3 })

    // 事件流：状态、宿主事件、产物、收尾，各一次且顺序稳定。
    assert.deepEqual(seen.events.map(event => event.type), [
      'run.status', 'run.started', 'turn.started', 'message.assistant', 'tool.called', 'tool.result',
      'model.selected', 'message.assistant', 'turn.ended', 'artifact.added', 'artifact.added', 'run.finished',
    ])
    assert.deepEqual(seen.events.filter(event => event.type === 'run.status').map(event => event.data.status), ['running'])
    const assistantSeqs = seen.events.filter(event => event.type === 'message.assistant').map(event => event.seq)
    assert.deepEqual(record.result.messages.map(message => message.seq), assistantSeqs)
    const finished = seen.events.at(-1)
    assert.deepEqual(finished.data, { status: 'succeeded', usage: record.usage })
    assert.deepEqual(audit.entries.filter(entry => entry.event === 'run.finished'), [{ event: 'run.finished', runId: 'run-1', status: 'succeeded' }])
    assert.ok(audit.entries.some(entry => entry.event === 'run.started' && entry.runId === 'run-1'))
  } finally {
    rmSync(workspace, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

// ---- 终态映射 --------------------------------------------------------------

test('结局映射：turn/end 是 error 时按 turn-error 失败并带上原因', async () => {
  const workspace = tempWorkspace()
  try {
    const events = [
      turnStart(0),
      { seq: 1, type: 'assistant/message', time: 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '半句' }] } } },
      { seq: 2, type: 'turn/end', time: 2, data: { turn: 1, reason: { kind: 'error', error: { code: 'provider', message: '上游炸了' } } } },
    ]
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/wait': async () => waited('idle', state(2, false)),
      'session/events': pagedEvents(events),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 2, values: {} }),
    })
    const { runner, store, seen } = makeRunner({ bridge })
    await runner.start()
    const run = runRecord('run-err', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await seen.until('run.finished')
    await runner.stop()

    const record = store.records.get('run-err')
    assert.equal(record.status, 'failed')
    assert.deepEqual(record.error, { code: 'turn-error', message: '上游炸了' })
    assert.equal(record.result.text, '半句')
    assert.equal(record.usage, null)
    assert.deepEqual(seen.events.at(-1).data, { status: 'failed', error: { code: 'turn-error', message: '上游炸了' } })
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

test('取消运行中的运行：turn/end 是 aborted 时按取消收尾', async () => {
  const workspace = tempWorkspace()
  try {
    const gate = deferred()
    const reached = deferred()
    const events = [turnStart(0), { seq: 1, type: 'tool/call', time: 1, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{}' } }, { seq: 2, type: 'turn/end', time: 2, data: { turn: 1, reason: { kind: 'aborted' } } }]
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/cancel': async () => ({ accepted: true }),
      'session/wait': [
        async () => waited('idle', state(1, true)),
        async () => { reached.resolve(); await gate.promise; return waited('idle', state(2, false)) },
      ],
      'session/events': pagedEvents(events),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 2, values: {} }),
    })
    const { runner, store, audit, seen } = makeRunner({ bridge })
    await runner.start()
    const run = runRecord('run-cancel', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await reached.promise
    const cancelled = await runner.cancel('run-cancel', { by: { tokenId: 'tok_1', name: '手机' } })
    assert.equal(cancelled.cancelRequested, true)
    gate.resolve()
    await seen.until('run.finished')
    await runner.stop()

    const record = store.records.get('run-cancel')
    assert.equal(record.status, 'cancelled')
    assert.equal(record.error, null)
    assert.equal(record.cancelRequested, true)
    assert.deepEqual(bridge.calls.filter(call => call.endpoint === 'session/cancel').map(call => call.args), [{ request: { sessionId: 's1' } }])
    assert.ok(audit.entries.some(entry => entry.event === 'run.cancelRequested' && entry.runId === 'run-cancel'))
    assert.deepEqual(audit.entries.filter(entry => entry.event === 'run.finished'), [{ event: 'run.finished', runId: 'run-cancel', status: 'cancelled' }])
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

test('取消时会话已经没有活的 agent：忽略该错误并按取消收尾', async () => {
  const workspace = tempWorkspace()
  try {
    const reached = deferred()
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/cancel': async () => { throw failure('session/not-found', '没有活的 agent') },
      'session/wait': async () => { reached.resolve(); return new Promise(() => {}) },
      'session/events': pagedEvents([]),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 0, values: {} }),
    })
    const { runner, store, seen } = makeRunner({ bridge })
    await runner.start()
    const run = runRecord('run-gone', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await reached.promise
    await runner.cancel('run-gone')
    await seen.until('run.finished')
    await runner.stop()

    assert.equal(store.records.get('run-gone').status, 'cancelled')
    assert.equal(seen.events.at(-1).type, 'run.finished')
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

// ---- 审批 ------------------------------------------------------------------

test('审批：等待期间进 waiting-approval，审批请求与结果各发一次', async () => {
  const workspace = tempWorkspace()
  try {
    const events = [turnStart(0), { seq: 1, type: 'tool/call', time: 1, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{}' } }, completed(2)]
    const approvals = [
      { id: 'ap-1', sessionId: 's1', toolName: 'bash', title: '运行命令', detail: 'ls -la', privileged: false, state: 'pending' },
      { id: 'ap-other', sessionId: 's-other', toolName: 'bash', title: '别的会话', detail: '', privileged: false, state: 'pending' },
    ]
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'tokenworksRemote/approvals': [
        async () => ({ items: approvals }),
        async () => ({ items: [{ ...approvals[0], state: 'allowed', resolvedAt: 1 }, approvals[1]] }),
      ],
      'session/wait': [
        async () => waited('input-required', state(1, false, ['approval'])),
        async () => waited('input-required', state(1, false, ['approval'])),
        async () => waited('idle', state(2, false)),
      ],
      'session/events': pagedEvents(events),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 2, values: {} }),
    })
    const { runner, store, seen } = makeRunner({ bridge })
    await runner.start()
    const run = runRecord('run-approval', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await seen.until('run.finished')
    await runner.stop()

    assert.equal(store.records.get('run-approval').status, 'succeeded')
    assert.deepEqual(seen.events.filter(event => event.type === 'run.status').map(event => event.data.status), ['running', 'waiting-approval', 'running'])
    const requested = seen.events.filter(event => event.type === 'approval.requested')
    assert.equal(requested.length, 1)
    assert.deepEqual(requested[0].data, { approvalId: 'ap-1', toolName: 'bash', title: '运行命令', detail: 'ls -la', privileged: false })
    const resolved = seen.events.filter(event => event.type === 'approval.resolved')
    assert.equal(resolved.length, 1)
    assert.deepEqual(resolved[0].data, { approvalId: 'ap-1', state: 'allowed' })
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

// ---- 并发与队列 ------------------------------------------------------------

test('并发上限：槽位没空出来之前第二条运行一直排队', async () => {
  const workspace = tempWorkspace()
  try {
    const log = []
    const gates = new Map()
    const scripts = new Map()
    const firstCreated = deferred()
    const secondCreated = deferred()
    let sessions = 0
    const bridge = createBridge({
      'session/create': async () => {
        sessions += 1
        const id = `s${sessions}`
        gates.set(id, deferred())
        scripts.set(id, [turnStart(0), completed(1)])
        log.push(`create:${id}`)
        if (sessions === 1) firstCreated.resolve()
        if (sessions === 2) secondCreated.resolve()
        return { sessionId: id }
      },
      'session/prompt': async () => ({ accepted: true }),
      'session/wait': async args => {
        const id = args.request.sessionId
        await gates.get(id).promise
        return waited('idle', state(1, false))
      },
      'session/events': async args => pagedEvents(scripts.get(args.request.address.sessionId))(args),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 1, values: {} }),
    })
    const { runner, store, seen } = makeRunner({
      bridge,
      config: apiConfig({ maxConcurrentRuns: 1 }),
      emit: event => { if (event.type === 'run.finished') log.push(`finished:${event.runId}`) },
    })
    await runner.start()
    const first = runRecord('run-a', workspace)
    const second = runRecord('run-b', workspace)
    store.records.set(first.id, first)
    store.records.set(second.id, second)
    await runner.submit(first)
    await runner.submit(second)
    await firstCreated.promise

    assert.deepEqual(runner.active(), ['run-a'])
    assert.deepEqual(runner.queued(), ['run-b'])
    assert.equal(store.records.get('run-b').status, 'queued')
    assert.equal(bridge.calls.filter(call => call.endpoint === 'session/create').length, 1)

    gates.get('s1').resolve()
    await seen.until('run.finished', 'run-a')
    assert.equal(store.records.get('run-a').status, 'succeeded')
    await secondCreated.promise
    // 第二条只会在第一条收尾之后才开跑。
    assert.ok(log.indexOf('create:s2') > log.indexOf('finished:run-a'), log.join(' → '))
    gates.get('s2').resolve()
    await seen.until('run.finished', 'run-b')
    await runner.stop()
    assert.equal(store.records.get('run-b').status, 'succeeded')
    assert.deepEqual(runner.active(), [])
    assert.deepEqual(runner.queued(), [])
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

test('取消排队中的运行：立刻落成取消；未知与已结束的运行按约定处理', async () => {
  const workspace = tempWorkspace()
  try {
    const gate = deferred()
    const reached = deferred()
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/wait': async () => { reached.resolve(); await gate.promise; return waited('idle', state(-1, false)) },
      'session/events': pagedEvents([]),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 0, values: {} }),
    })
    const { runner, store, audit, seen } = makeRunner({ bridge, config: apiConfig({ maxConcurrentRuns: 1 }) })
    await runner.start()
    const first = runRecord('run-1', workspace)
    const second = runRecord('run-2', workspace)
    store.records.set(first.id, first)
    store.records.set(second.id, second)
    await runner.submit(first)
    await runner.submit(second)
    await reached.promise

    const cancelled = await runner.cancel('run-2', { by: { tokenId: 'tok_1', name: '手机' } })
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(cancelled.cancelRequested, true)
    assert.ok(typeof cancelled.finishedAt === 'string')
    assert.deepEqual(runner.queued(), [])
    assert.deepEqual(store.events.get('run-2').map(event => [event.type, event.data.status]), [['run.finished', 'cancelled']])
    assert.ok(audit.entries.some(entry => entry.event === 'run.cancelRequested' && entry.runId === 'run-2'))

    await assert.rejects(runner.cancel('run-nope'), error => error.code === 'no-such-run')

    gate.resolve()
    await seen.until('run.finished', 'run-1')
    await runner.stop()
    // 已结束的运行原样返回，不再改写。
    const finished = store.records.get('run-1')
    const again = await runner.cancel('run-1')
    assert.equal(again.status, 'failed')
    assert.deepEqual(again.error, { code: 'no-turn', message: '这次运行没有产生任何一轮对话' })
    assert.equal(finished.finishedAt, again.finishedAt)
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

// ---- 超时、停止与轮询 ------------------------------------------------------

test('超时：超过 maxRunSeconds 先停会话，再按 run-timeout 失败', async () => {
  const workspace = tempWorkspace()
  try {
    const clock = { value: 0 }
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/cancel': async () => ({ accepted: true }),
      'session/wait': async () => { clock.value += 1500; return waited('idle', state(0, true)) },
      'session/events': pagedEvents([turnStart(0)]),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 0, values: {} }),
    })
    const { runner, store, seen } = makeRunner({ bridge, config: apiConfig({ maxRunSeconds: 1 }), now: () => clock.value })
    await runner.start()
    const run = runRecord('run-slow', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await seen.until('run.finished')
    await runner.stop()

    const record = store.records.get('run-slow')
    assert.equal(record.status, 'failed')
    assert.equal(record.error.code, 'run-timeout')
    assert.equal(bridge.calls.filter(call => call.endpoint === 'session/cancel').length, 1)
    assert.equal(seen.events.at(-1).data.status, 'failed')
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

test('停止：进行中的运行原样留着，不写终态也不读投影', async () => {
  const workspace = tempWorkspace()
  try {
    const gate = deferred()
    const reached = deferred()
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/wait': async () => { reached.resolve(); await gate.promise; return waited('idle', state(0, false)) },
      'session/events': pagedEvents([turnStart(0)]),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 0, values: {} }),
    })
    const { runner, store, seen } = makeRunner({ bridge })
    await runner.start()
    const run = runRecord('run-stopped', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await reached.promise

    const stopped = runner.stop()
    gate.resolve()
    await stopped

    const record = store.records.get('run-stopped')
    assert.equal(record.status, 'running')
    assert.equal(record.finishedAt, null)
    assert.equal(record.error, null)
    assert.equal(seen.events.some(event => event.type === 'run.finished'), false)
    assert.equal(bridge.calls.some(call => call.endpoint === 'session/projections'), false)
    assert.equal(bridge.calls.some(call => call.endpoint === 'session/events'), false)
    assert.deepEqual(runner.active(), [])
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

test('停止：卡在轮询间隔里的循环被立刻叫醒', async () => {
  const workspace = tempWorkspace()
  try {
    const reached = deferred()
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/wait': async () => { reached.resolve(); throw failure('session/wait-timeout', '这一轮没等到') },
      'session/events': pagedEvents([]),
    })
    const { runner, store } = makeRunner({ bridge, sleep: () => new Promise(() => {}) })
    await runner.start()
    const run = runRecord('run-sleeping', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await reached.promise
    await new Promise(resolve => setTimeout(resolve, 0))

    const timer = setTimeout(() => { throw new Error('stop() 没有在 2 秒内返回') }, 2000)
    try {
      await runner.stop()
    } finally { clearTimeout(timer) }
    assert.equal(store.records.get('run-sleeping').status, 'running')
    assert.deepEqual(runner.active(), [])
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

test('轮询：session/wait-timeout 只当作「再等一次」，运行照常成功', async () => {
  const workspace = tempWorkspace()
  try {
    let slept = 0
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/wait': [
        async () => { throw failure('session/wait-timeout', '没等到') },
        async () => { throw failure('session/observation-ended', '观察结束') },
        async () => waited('idle', state(1, false)),
      ],
      'session/events': pagedEvents([turnStart(0), completed(1)]),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 1, values: {} }),
    })
    const { runner, store, seen } = makeRunner({ bridge, sleep: async () => { slept += 1 } })
    await runner.start()
    const run = runRecord('run-poll', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await seen.until('run.finished')
    await runner.stop()

    assert.equal(store.records.get('run-poll').status, 'succeeded')
    assert.equal(slept, 2)
    assert.equal(bridge.calls.filter(call => call.endpoint === 'session/wait').length, 3)
    assert.equal(bridge.calls.some(call => call.endpoint === 'session/events'), true)
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

// ---- 错误收尾 --------------------------------------------------------------

test('桥错误：业务码原样落成失败，信息涂改并截断；传输码落成 host-unreachable', async () => {
  const workspace = tempWorkspace()
  try {
    const long = 'x'.repeat(4096)
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => ({ accepted: true }),
      'session/wait': async () => { throw failure('session/model-unavailable', `模型不可用 https://host/connect?token=s3cret ${long}`) },
      'session/events': pagedEvents([]),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 0, values: {} }),
    })
    const { runner, store, seen } = makeRunner({ bridge })
    await runner.start()
    const run = runRecord('run-failed', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await seen.until('run.finished')
    await runner.stop()

    const record = store.records.get('run-failed')
    assert.equal(record.status, 'failed')
    assert.equal(record.error.code, 'session/model-unavailable')
    assert.ok(!record.error.message.includes('s3cret'))
    assert.ok(record.error.message.includes('token=***'))
    assert.ok(Buffer.byteLength(record.error.message) <= 2048)

    const unreachableBridge = createBridge({
      'session/create': async () => { throw failure('rpc-transport', 'HTTP 502') },
      'session/events': pagedEvents([]),
    })
    const second = makeRunner({ bridge: unreachableBridge })
    await second.runner.start()
    const other = runRecord('run-unreachable', workspace)
    second.store.records.set(other.id, other)
    await second.runner.submit(other)
    await second.seen.until('run.finished')
    await second.runner.stop()
    assert.equal(second.store.records.get('run-unreachable').status, 'failed')
    assert.deepEqual(second.store.records.get('run-unreachable').error, { code: 'host-unreachable', message: '连不上 Host', retryable: true })
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})

// ---- 产物边界 --------------------------------------------------------------

test('产物：扫描超过上限时标记 truncated，超大文件不收', async () => {
  const workspace = tempWorkspace()
  try {
    writeFileSync(path.join(workspace, 'big.bin'), 'x'.repeat(64))
    writeFileSync(path.join(workspace, 'small.txt'), 'ok')
    const bridge = createBridge({
      'session/create': async () => ({ sessionId: 's1' }),
      'session/prompt': async () => {
        writeFileSync(path.join(workspace, 'big.bin'), 'y'.repeat(128))
        writeFileSync(path.join(workspace, 'small.txt'), 'ok-changed')
        mkdirSync(path.join(workspace, 'nested'))
        writeFileSync(path.join(workspace, 'nested', 'note.txt'), 'new')
        return { accepted: true }
      },
      'session/wait': async () => waited('idle', state(1, false)),
      'session/events': pagedEvents([turnStart(0), completed(1)]),
      'session/projections': async () => ({ kind: 'sequenced', asOfSeq: 1, values: {} }),
    })
    const { runner, store, seen } = makeRunner({ bridge, config: apiConfig({ artifactMaxBytes: 32, artifactScanMaxFiles: 1 }) })
    await runner.start()
    const run = runRecord('run-artifacts', workspace)
    store.records.set(run.id, run)
    await runner.submit(run)
    await seen.until('run.finished')
    await runner.stop()

    const record = store.records.get('run-artifacts')
    assert.equal(record.artifactsTruncated, true)
    assert.ok(record.artifacts.every(artifact => artifact.bytes <= 32))
    assert.ok(!record.artifacts.some(artifact => artifact.name === 'big.bin'))
  } finally { rmSync(workspace, { recursive: true, force: true }) }
})
