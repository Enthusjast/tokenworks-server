// Runtime API 的端到端接线（§13）：真实的令牌、运行记录、事件归一、执行循环与 HTTP 服务，
// 只把 Host 换成脚本化的假桥接（它按锁定提交的 RPC 形状回话）。验证的是各模块合在一起时的行为：
// 建任务 → 事件 → 产物 → 幂等 → 权限边界 → 审计。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG } from '../../edition/runtime/cli/lib/config.mjs'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'
import { createRuntimeApi } from '../../edition/runtime/cli/lib/api/host-api.mjs'
import { createToken } from '../../edition/runtime/cli/lib/api/tokens.mjs'
import { readEvents, readRun } from '../../edition/runtime/cli/lib/api/runs.mjs'

/** 审计是异步落盘的（调用方不等它写完）：等目标行出现再断言，免得和写入抢跑。 */
async function auditWith(f, predicate, what) {
  const deadline = Date.now() + 3000
  for (;;) {
    const lines = readFileSync(f.layout.apiAuditFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (lines.some(predicate)) return lines
    if (Date.now() > deadline) throw new Error(`审计里等不到：${what}`)
    await new Promise(done => setTimeout(done, 10))
  }
}

/** 事件是异步落盘的：任务状态先变成终态，最后一条事件随后才写完；等它出现再断言。 */
async function eventsWith(f, id, type) {
  const deadline = Date.now() + 3000
  for (;;) {
    const events = await readEvents(f.layout, id, { since: 0, limit: 1000 })
    if (events.some(event => event.type === type) || Date.now() > deadline) return events
    await new Promise(done => setTimeout(done, 10))
  }
}

/** 一次调用：走 Unix socket，带令牌。 */
function call(socketPath, { method = 'GET', path, token, body, headers = {} }) {
  return new Promise((resolvePromise, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const requestHeaders = { ...headers }
    if (token !== undefined) requestHeaders.authorization = `Bearer ${token}`
    if (payload !== undefined) {
      requestHeaders['content-type'] = 'application/json'
      requestHeaders['content-length'] = String(Buffer.byteLength(payload))
    }
    const outgoing = request({ socketPath, method, path, headers: requestHeaders }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolvePromise({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    outgoing.on('error', reject)
    if (payload !== undefined) outgoing.write(payload)
    outgoing.end()
  })
}

const json = response => JSON.parse(response.text)

/** 一轮对话的会话事件（形状取自锁定提交：SessionWireEvent）。 */
function conversation(text, workspace) {
  const event = (seq, type, data) => ({ type, seq, time: 1_700_000_000_000 + seq, data })
  return {
    events: [
      event(0, 'turn/start', { turn: 1 }),
      event(1, 'user/message', { turn: 1, message: { role: 'user', content: [{ type: 'text', text }] } }),
      event(2, 'assistant/message', {
        turn: 1, step: 1,
        message: { role: 'assistant', content: [{ type: 'text', text: '已完成。' }] },
        stream: [],
        usage: { inputTokens: 10, outputTokens: 5 },
      }),
      event(3, 'tool/call', { turn: 1, step: 1, callId: 'c1', name: 'write', arguments: '{"path":"out.txt"}' }),
      event(4, 'tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }], isError: false } }),
      event(5, 'deliverables/presented', { turn: 1, callId: 'c1', files: [{ path: 'report.md', description: '报告' }] }),
      event(6, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    ],
    // 工具写出的文件：presented 的报告与一个新文件。
    files: { 'report.md': '# 报告\n', 'out.txt': 'out\n', [workspace]: null },
  }
}

/**
 * 假桥接：只认 Runtime API 用到的那几个 Host 方法，其余一律报错（防止执行循环偷偷依赖别的）。
 * @param {{workspace: string, failCreate?: string, outcome?: object}} options
 */
function fakeBridge({ workspace, failCreate, outcome = { kind: 'completed' } }) {
  const calls = []
  const sessions = new Map()
  const bridge = {
    calls,
    session: () => ({ baseURL: 'http://127.0.0.1:1', cookie: 'fake' }),
    refresh: async () => {},
    async call(endpoint, args = {}) {
      calls.push({ endpoint, args })
      const fail = code => { throw Object.assign(new Error(`${endpoint} failed: ${code}`), { code }) }
      switch (endpoint) {
        case 'agentPresets/list':
          return { presets: [{ id: 'tw-standard', isDefault: true }, { id: 'tw-broken', broken: true }] }
        case 'permissionPresets/catalog':
          return { options: [{ value: 'default', name: '默认' }, { value: 'auto', name: '自动' }], defaultOptions: [], defaultPreset: 'default' }
        case 'models/catalog':
          return {
            default: { provider: 'gateway', model: 'gpt' }, routableProviders: ['gateway'],
            groups: [{ id: 'gateway', models: [{ id: 'gpt', name: 'GPT' }] }, { id: 'other', models: [{ id: 'gpt', name: 'GPT' }] }], failures: [],
          }
        case 'session/create': {
          if (failCreate !== undefined) fail(failCreate)
          const sessionId = `sess_${sessions.size + 1}`
          sessions.set(sessionId, { cwd: args.request?.cwd })
          return { sessionId, agentPreset: args.request?.agentPreset }
        }
        case 'session/selectModel':
          return { selected: args.request }
        case 'permissionPresets/set':
          return { currentValue: args.request.preset }
        case 'session/prompt': {
          const session = sessions.get(args.request.sessionId)
          const text = args.request.content[0].text
          const script = conversation(text)
          const events = script.events.map(event => (event.type === 'turn/end' ? { ...event, data: { turn: 1, reason: outcome } } : event))
          session.events = events
          // 工具真的往工作区写了文件。
          writeFileSync(join(workspace, 'report.md'), '# 报告\n')
          writeFileSync(join(workspace, 'out.txt'), 'out\n')
          return { accepted: true }
        }
        case 'session/wait': {
          const session = sessions.get(args.request.sessionId)
          if (session === undefined) fail('session/not-found')
          return {
            reason: 'idle',
            state: { cursor: session.events.length, active: true, running: false, queue: null, pendingInput: [] },
            output: { records: [], truncated: false },
          }
        }
        case 'session/events': {
          const session = sessions.get(args.request.address.sessionId)
          if (session === undefined) fail('session/not-found')
          const through = args.request.throughSeq ?? session.events.length - 1
          const end = Math.min(through + 1, args.request.beforeSeq ?? through + 1)
          return { records: session.events.slice(0, end).map(event => ({ type: 'event', event })), hasMore: false, cursor: through }
        }
        case 'session/projections':
          return { kind: 'sequenced', asOfSeq: 7, values: { tokenUsage: { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } } }
        case 'session/cancel':
          return { accepted: true }
        case 'tokenworksRemote/approvals':
          return { items: [] }
        default:
          return fail('gateway/bad-request')
      }
    },
  }
  return bridge
}

async function fixture(options = {}) {
  // Unix 套接字的路径上限是 107 字节：目录名压到最短，免得在 TMPDIR 很长的机器上 listen 报 EINVAL。
  const root = mkdtempSync(join(tmpdir(), 'tw-api-'))
  const workspace = join(root, 'w')
  mkdirSync(workspace, { recursive: true })
  const layout = resolve({
    TOKENWORKS_PREFIX: join(root, 'p'), XDG_DATA_HOME: join(root, 'd'),
    XDG_STATE_HOME: join(root, 's'), XDG_CONFIG_HOME: join(root, 'c'),
  })
  const config = { ...DEFAULT_CONFIG, api: { ...DEFAULT_CONFIG.api, workspaceRoots: [workspace] } }
  const bridge = fakeBridge({ workspace, ...options })
  const api = await createRuntimeApi({ layout, config, host: { baseURL: 'http://127.0.0.1:1/', token: 'process-token' }, bridgeFactory: () => bridge })
  const full = (await createToken(layout, { name: 'ci', scopes: ['runs:read', 'runs:write', 'runs:cancel', 'events:read', 'artifacts:read', 'approvals:read'], ttlSeconds: 600 })).secret
  const readOnly = (await createToken(layout, { name: 'reader', scopes: ['runs:read', 'events:read'], ttlSeconds: 600 })).secret
  const cleanup = async () => {
    await api.close()
    rmSync(root, { recursive: true, force: true })
  }
  return { root, workspace, layout, config, bridge, api, full, readOnly, cleanup }
}

async function waitForTerminal(f, id, token) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const response = await call(f.layout.apiSocket, { path: `/runtime/v1/runs/${id}`, token })
    assert.equal(response.status, 200, response.text)
    const { run } = json(response)
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) return run
    await new Promise(done => setTimeout(done, 25))
  }
  throw new Error(`run ${id} 没有在限定时间内结束`)
}

test('a run goes from creation to result, events and artifacts over the Unix socket', async () => {
  const f = await fixture()
  try {
    const created = await call(f.layout.apiSocket, {
      method: 'POST', path: '/runtime/v1/runs', token: f.full,
      body: { workspace: f.workspace, preset: 'tw-standard', permissionMode: 'auto', model: 'gateway/gpt', input: { text: '写一份报告' }, idempotencyKey: 'job-1' },
    })
    assert.equal(created.status, 201, created.text)
    const { run } = json(created)
    assert.equal(run.status, 'queued')
    assert.equal(run.workspace, f.workspace)
    assert.deepEqual(run.model, { provider: 'gateway', model: 'gpt' })

    const finished = await waitForTerminal(f, run.id, f.full)
    assert.equal(finished.status, 'succeeded')
    assert.equal(finished.result.text, '已完成。')
    assert.deepEqual(finished.usage, { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })
    assert.equal(finished.sessionId, 'sess_1')
    assert.deepEqual(finished.artifacts.map(artifact => artifact.path).sort(), ['out.txt', 'report.md'])
    const presented = finished.artifacts.find(artifact => artifact.path === 'report.md')
    assert.equal(presented.source, 'presented')
    assert.equal(presented.description, '报告')
    assert.match(presented.id, /^art_[0-9a-f]{16}$/)

    // 事件：按序号递增，归一后的词汇表，没有凭据。
    const events = await eventsWith(f, run.id, 'run.finished')
    assert.deepEqual(events.map(event => event.seq), events.map((_, index) => index + 1))
    const types = events.map(event => event.type)
    for (const expected of ['run.created', 'run.started', 'turn.started', 'message.assistant', 'tool.called', 'tool.result', 'artifact.added', 'run.finished']) {
      assert.ok(types.includes(expected), `缺事件 ${expected}：${types.join('、')}`)
    }
    assert.equal(types.filter(type => type === 'run.status').length >= 1, true)
    const assistant = events.find(event => event.type === 'message.assistant')
    assert.equal(assistant.data.text, '已完成。')
    assert.deepEqual(assistant.data.usage, { inputTokens: 10, outputTokens: 5 })
    assert.equal(JSON.stringify(events).includes('process-token'), false)

    // 只调了约定的那些 Host 方法。
    const endpoints = new Set(f.bridge.calls.map(entry => entry.endpoint))
    for (const endpoint of endpoints) {
      assert.ok([
        'agentPresets/list', 'permissionPresets/catalog', 'models/catalog', 'session/create', 'session/selectModel',
        'permissionPresets/set', 'session/prompt', 'session/wait', 'session/events', 'session/projections', 'session/cancel',
        'tokenworksRemote/approvals',
      ].includes(endpoint), `意外的 Host 调用：${endpoint}`)
    }
    const create = f.bridge.calls.find(entry => entry.endpoint === 'session/create')
    assert.deepEqual(create.args, { request: { cwd: f.workspace, agentPreset: 'tw-standard' } })

    // JSON 页与 SSE 都能拿到事件；SSE 以 end 收尾。
    const page = await call(f.layout.apiSocket, { path: `/runtime/v1/runs/${run.id}/events?since=2`, token: f.full, headers: { accept: 'application/json' } })
    assert.equal(page.status, 200, page.text)
    const pageBody = json(page)
    assert.equal(pageBody.finished, true)
    assert.equal(pageBody.events[0].seq, 3)
    const stream = await call(f.layout.apiSocket, { path: `/runtime/v1/runs/${run.id}/events?since=0`, token: f.full, headers: { accept: 'text/event-stream' } })
    assert.equal(stream.status, 200, stream.text)
    assert.match(stream.headers['content-type'], /text\/event-stream/)
    assert.match(stream.text, /event: run\.finished/)
    assert.match(stream.text, /event: end/)

    // 幂等：同键同内容重放拿到同一个任务；同键不同内容是冲突。
    const replay = await call(f.layout.apiSocket, {
      method: 'POST', path: '/runtime/v1/runs', token: f.full,
      body: { workspace: f.workspace, preset: 'tw-standard', permissionMode: 'auto', model: 'gateway/gpt', input: { text: '写一份报告' }, idempotencyKey: 'job-1' },
    })
    assert.equal(replay.status, 200, replay.text)
    assert.equal(json(replay).run.id, run.id)
    const conflict = await call(f.layout.apiSocket, {
      method: 'POST', path: '/runtime/v1/runs', token: f.full,
      body: { workspace: f.workspace, preset: 'tw-standard', permissionMode: 'auto', model: 'gateway/gpt', input: { text: '别的内容' }, idempotencyKey: 'job-1' },
    })
    assert.equal(conflict.status, 409, conflict.text)
    assert.equal(json(conflict).error.code, 'idempotency-conflict')

    // 审计：建任务与结束都留痕，令牌不进审计。
    const audit = await auditWith(f, entry => entry.event === 'run.finished' && entry.runId === run.id && entry.status === 'succeeded', 'run.finished')
    assert.ok(audit.some(entry => entry.event === 'run.created' && entry.runId === run.id))
    assert.equal(readFileSync(f.layout.apiAuditFile, 'utf8').includes(f.full), false)
  } finally { await f.cleanup() }
})

test('scopes, workspace boundary and artifact authorization are enforced', async () => {
  const f = await fixture()
  try {
    // 没有令牌、越界的 workspace、坏 preset、坏模型、坏权限模式。
    const anonymous = await call(f.layout.apiSocket, { path: '/runtime/v1/runs' })
    assert.equal(anonymous.status, 401)
    const outside = await call(f.layout.apiSocket, {
      method: 'POST', path: '/runtime/v1/runs', token: f.full, body: { workspace: f.root, input: { text: 'x' } },
    })
    assert.equal(outside.status, 403, outside.text)
    assert.equal(json(outside).error.code, 'workspace-not-allowed')
    for (const [body, code] of [
      [{ preset: 'tw-missing', input: { text: 'x' } }, 'preset-unknown'],
      [{ preset: 'tw-broken', input: { text: 'x' } }, 'preset-unknown'],
      [{ model: 'gateway/none', input: { text: 'x' } }, 'model-unavailable'],
      [{ model: 'gpt', input: { text: 'x' } }, 'model-ambiguous'],
      [{ permissionMode: 'yolo', input: { text: 'x' } }, 'permission-mode-unknown'],
      [{ input: { text: '' } }, 'invalid-request'],
    ]) {
      const response = await call(f.layout.apiSocket, {
        method: 'POST', path: '/runtime/v1/runs', token: f.full, body: { workspace: f.workspace, ...body },
      })
      assert.equal(response.status, 400, `${JSON.stringify(body)} → ${response.text}`)
      assert.equal(json(response).error.code, code)
    }
    // 只读令牌不能建任务。
    const forbidden = await call(f.layout.apiSocket, {
      method: 'POST', path: '/runtime/v1/runs', token: f.readOnly, body: { workspace: f.workspace, input: { text: 'x' } },
    })
    assert.equal(forbidden.status, 403, forbidden.text)
    assert.equal(json(forbidden).error.details.requiredScope, 'runs:write')
    // 越界的请求没有碰 Host。
    assert.equal(f.bridge.calls.some(entry => entry.endpoint === 'session/create'), false)

    const created = await call(f.layout.apiSocket, {
      method: 'POST', path: '/runtime/v1/runs', token: f.full, body: { workspace: f.workspace, input: { text: '写一份报告' } },
    })
    assert.equal(created.status, 201, created.text)
    const run = await waitForTerminal(f, json(created).run.id, f.full)
    const artifact = run.artifacts.find(entry => entry.path === 'report.md')

    // 产物下载要单独的权限：runs:read 不蕴含 artifacts:read。
    const denied = await call(f.layout.apiSocket, { path: `/runtime/v1/runs/${run.id}/artifacts/${artifact.id}`, token: f.readOnly })
    assert.equal(denied.status, 403, denied.text)
    const download = await call(f.layout.apiSocket, { path: `/runtime/v1/runs/${run.id}/artifacts/${artifact.id}`, token: f.full })
    assert.equal(download.status, 200, download.text)
    assert.equal(download.text, '# 报告\n')
    assert.match(download.headers['content-disposition'], /attachment; filename="report\.md"/)
    assert.match(download.headers['x-artifact-sha256'], /^[0-9a-f]{64}$/)
    const missing = await call(f.layout.apiSocket, { path: `/runtime/v1/runs/${run.id}/artifacts/art_0000000000000000`, token: f.full })
    assert.equal(missing.status, 404, missing.text)

    const audit = await auditWith(f, entry => entry.event === 'artifact.downloaded' && entry.artifactId === artifact.id, 'artifact.downloaded')
    assert.ok(audit.some(entry => entry.event === 'auth.failed'))
  } finally { await f.cleanup() }
})

test('a Host failure fails the run with the remote error code, and a finished run cannot be cancelled', async () => {
  const f = await fixture({ failCreate: 'agent-preset/conflict' })
  try {
    const created = await call(f.layout.apiSocket, {
      method: 'POST', path: '/runtime/v1/runs', token: f.full, body: { workspace: f.workspace, input: { text: 'x' } },
    })
    assert.equal(created.status, 201, created.text)
    const run = await waitForTerminal(f, json(created).run.id, f.full)
    assert.equal(run.status, 'failed')
    assert.equal(run.error.code, 'agent-preset/conflict')
    // 审计里错误码要看得见（名叫 code 的字段会被当成授权码涂掉，所以写的是 errorCode）。
    await auditWith(f, entry => entry.event === 'run.finished' && entry.runId === run.id && entry.errorCode === 'agent-preset/conflict', 'run.finished 的 errorCode')
    const cancelled = await call(f.layout.apiSocket, { method: 'POST', path: `/runtime/v1/runs/${run.id}/cancel`, token: f.full })
    assert.equal(cancelled.status, 409, cancelled.text)
    assert.equal(json(cancelled).error.code, 'run-not-cancellable')
    const unknown = await call(f.layout.apiSocket, { path: '/runtime/v1/runs/run_00000000-0000-4000-8000-000000000000', token: f.full })
    assert.equal(unknown.status, 404)
    const traversal = await call(f.layout.apiSocket, { path: '/runtime/v1/runs/..%2f..%2fapi-tokens', token: f.full })
    assert.equal(traversal.status, 404)
    const stored = await readRun(f.layout, run.id)
    assert.equal(stored.status, 'failed')
  } finally { await f.cleanup() }
})

test('concurrent submissions with one idempotency key create a single run, and event pages are bounded', async () => {
  const f = await fixture()
  try {
    const body = { workspace: f.workspace, input: { text: '并发提交' }, idempotencyKey: 'job-2' }
    const responses = await Promise.all(Array.from({ length: 5 }, () => call(f.layout.apiSocket, {
      method: 'POST', path: '/runtime/v1/runs', token: f.full, body,
    })))
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 200, 200, 200, 201])
    const ids = new Set(responses.map(response => json(response).run.id))
    assert.equal(ids.size, 1)
    const [id] = [...ids]
    await waitForTerminal(f, id, f.full)
    // Host 只建了一个会话：重复提交没有漏到执行层。
    assert.equal(f.bridge.calls.filter(entry => entry.endpoint === 'session/create').length, 1)

    const page = await call(f.layout.apiSocket, {
      path: `/runtime/v1/runs/${id}/events?since=0&limit=2`, token: f.full, headers: { accept: 'application/json' },
    })
    assert.equal(page.status, 200, page.text)
    const pageBody = json(page)
    assert.equal(pageBody.events.length, 2)
    assert.equal(pageBody.nextSince, 2)
    const badLimit = await call(f.layout.apiSocket, {
      path: `/runtime/v1/runs/${id}/events?since=0&limit=0`, token: f.full, headers: { accept: 'application/json' },
    })
    assert.equal(badLimit.status, 400, badLimit.text)

    const anonymous = await call(f.layout.apiSocket, { path: '/runtime/v1/health' })
    assert.equal(anonymous.status, 401)
    assert.equal(anonymous.headers['www-authenticate'], 'Bearer')
  } finally { await f.cleanup() }
})

test('closing the API removes the socket and a disabled API opens nothing', async () => {
  const f = await fixture()
  try {
    assert.equal(existsSync(f.layout.apiSocket), true)
    await f.api.close()
    assert.equal(existsSync(f.layout.apiSocket), false)
  } finally { rmSync(f.root, { recursive: true, force: true }) }

  const root = mkdtempSync(join(tmpdir(), 'tw-off-'))
  try {
    const layout = resolve({ TOKENWORKS_PREFIX: join(root, 'p'), XDG_STATE_HOME: join(root, 's'), XDG_DATA_HOME: join(root, 'd') })
    const config = { ...DEFAULT_CONFIG, api: { ...DEFAULT_CONFIG.api, enabled: false } }
    const api = await createRuntimeApi({ layout, config, host: { baseURL: 'http://127.0.0.1:1/', token: 'x' }, bridgeFactory: () => { throw new Error('不应创建桥接') } })
    await api.close()
    assert.equal(existsSync(layout.apiSocket), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
