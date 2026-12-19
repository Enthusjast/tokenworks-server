// Runtime API 服务端（/runtime/v1）：传输、鉴权、作用域、限流、运行与幂等、事件流、产物下载、审批。
// 真实的 startApiServer 跑在临时目录的 Unix 套接字上；令牌、运行存储、runner、Host 桥与审计用内存替身，
// 只把接口本身（校验、边界、状态迁移）测透。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startApiServer } from '../../edition/runtime/cli/lib/api/server.mjs'

const temp = prefix => mkdtempSync(join(tmpdir(), prefix))
const ALL_SCOPES = ['runs:read', 'runs:write', 'runs:cancel', 'events:read', 'artifacts:read', 'approvals:read', 'approvals:write']

const waitFor = async (predicate, { timeoutMs = 5000, stepMs = 10 } = {}) => {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('等待超时')
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}

function makeLayout(root) {
  const stateHome = join(root, 'state')
  const dataHome = join(root, 'data')
  mkdirSync(stateHome, { recursive: true, mode: 0o700 })
  mkdirSync(join(stateHome, 'api'), { recursive: true, mode: 0o700 })
  mkdirSync(dataHome, { recursive: true, mode: 0o700 })
  return {
    stateHome,
    dataHome,
    apiDir: join(stateHome, 'api'),
    apiSocket: join(stateHome, 'api.sock'),
    apiTokensFile: join(stateHome, 'api-tokens.json'),
    apiRunsDir: join(stateHome, 'api', 'runs'),
    apiAuditFile: join(stateHome, 'api', 'audit.jsonl'),
    apiWorkspacesDir: join(dataHome, 'api-workspaces'),
    buildFile: join(root, 'build.json'),
  }
}

const tokenRecord = (id, scopes, extra = {}) => ({
  id,
  name: `令牌-${id}`,
  scopes,
  workspaceRoots: null,
  createdAt: new Date().toISOString(),
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  ...extra,
})

/** 令牌替身：按密钥查记录，过期与吊销各自给出理由。 */
function createTokens() {
  const secrets = new Map()
  return {
    add(secret, record) { secrets.set(secret, record) },
    async verifyToken(layout, secret) {
      const record = secrets.get(secret)
      if (record === undefined) return { record: null, reason: 'unknown' }
      if (record.revokedAt !== null) return { record: null, reason: 'revoked' }
      if (record.expiresAt !== null && Date.parse(record.expiresAt) <= Date.now()) return { record: null, reason: 'expired' }
      return { record }
    },
  }
}

const canonical = value => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** 运行存储替身：字段与契约一致，序号从 1 开始、按运行各自计数。 */
function createRuns() {
  const runs = new Map()
  const events = new Map()
  return {
    RUN_STATUSES: ['queued', 'running', 'waiting-approval', 'waiting-input', 'succeeded', 'failed', 'cancelled'],
    TERMINAL_STATUSES: ['succeeded', 'failed', 'cancelled'],
    newRunId: () => `run_${randomUUID()}`,
    requestHash: request => createHash('sha256').update(canonical(request)).digest('hex'),
    async createRun(layout, init) {
      const run = { ...init }
      runs.set(run.id, run)
      events.set(run.id, [])
      return run
    },
    async readRun(layout, id) { return runs.get(id) ?? null },
    async updateRun(layout, id, patch) {
      const run = runs.get(id)
      if (run === undefined) throw Object.assign(new Error('没有这个运行'), { code: 'no-such-run' })
      const next = { ...run, ...patch, updatedAt: new Date().toISOString() }
      runs.set(id, next)
      return next
    },
    async listRuns(layout, { status, limit = 20, after } = {}) {
      let all = [...runs.values()].sort((left, right) => (left.createdAt === right.createdAt
        ? (left.id < right.id ? 1 : -1)
        : (left.createdAt < right.createdAt ? 1 : -1)))
      if (status !== undefined) all = all.filter(run => run.status === status)
      if (after !== undefined) {
        const index = all.findIndex(run => run.id === after)
        all = index < 0 ? [] : all.slice(index + 1)
      }
      return all.slice(0, limit)
    },
    async findByIdempotencyKey(layout, key) {
      return [...runs.values()].find(run => run.idempotencyKey === key) ?? null
    },
    async appendEvent(layout, runId, { type, data }) {
      const list = events.get(runId) ?? []
      const event = { seq: list.length + 1, at: new Date().toISOString(), runId, type, data }
      list.push(event)
      events.set(runId, list)
      return event
    },
    async readEvents(layout, runId, { since = 0, limit = 1000 } = {}) {
      return (events.get(runId) ?? []).filter(event => event.seq > since).slice(0, limit)
    },
  }
}

function createRunner() {
  const listeners = new Set()
  return {
    submitted: [],
    cancelled: [],
    active: () => 1,
    queued: () => 2,
    async start() {},
    async stop() {},
    submit(run) { this.submitted.push(run) },
    async cancel(runId, options = {}) { this.cancelled.push({ runId, ...options }) },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    emit(event) { for (const listener of [...listeners]) listener(event) },
  }
}

function createBridge(overrides = {}) {
  const handlers = {
    'agentPresets/list': () => ({ presets: [{ id: 'default', isDefault: true }, { id: 'broken-preset', broken: true }] }),
    'permissionPresets/catalog': () => ({ options: [{ value: 'ask' }, { value: 'auto' }], defaultOptions: [], defaultPreset: 'ask' }),
    'models/catalog': () => ({
      default: { provider: 'p1', model: 'm1' },
      routableProviders: ['p1', 'p2'],
      groups: [
        { id: 'p1', models: [{ id: 'm1' }, { id: 'shared' }] },
        { id: 'p2', models: [{ id: 'm2' }, { id: 'shared' }] },
      ],
      failures: [],
    }),
    'tokenworksRemote/approvals': () => ({ items: [] }),
    'tokenworksRemote/answerApproval': args => ({ ok: true, id: args.id, outcome: 'allowed' }),
    ...overrides,
  }
  return {
    calls: [],
    async call(endpoint, args = {}) {
      this.calls.push({ endpoint, args })
      const handler = handlers[endpoint]
      if (handler === undefined) throw Object.assign(new Error(`没有实现 ${endpoint}`), { code: 'not-implemented' })
      return handler(args)
    },
  }
}

function createAudit() {
  const lines = []
  return { lines, write(event, fields = {}) { lines.push({ at: new Date().toISOString(), event, ...fields }) } }
}

/** 令牌桶替身：容量 burst，按每分钟 perMinute 补充。 */
function createLimiter({ perMinute = 120, burst = 30, now = () => Date.now() } = {}) {
  const buckets = new Map()
  return {
    take(key, cost = 1) {
      const at = now()
      let bucket = buckets.get(key)
      if (bucket === undefined) { bucket = { tokens: burst, at }; buckets.set(key, bucket) }
      bucket.tokens = Math.min(burst, bucket.tokens + (perMinute / 60000) * (at - bucket.at))
      bucket.at = at
      if (bucket.tokens >= cost) {
        bucket.tokens -= cost
        return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterMs: 0 }
      }
      return { allowed: false, remaining: 0, retryAfterMs: Math.ceil((cost - bucket.tokens) / (perMinute / 60000)) }
    },
    reset(key) { buckets.delete(key) },
  }
}

function readResponse(res, chunks) {
  const text = Buffer.concat(chunks).toString('utf8')
  let json = null
  try { json = JSON.parse(text) } catch { /* 不是 JSON（例如产物内容）。 */ }
  return { status: res.statusCode, headers: res.headers, text, json }
}

function request({ socketPath, host, port, method = 'GET', path, token, headers = {}, body }) {
  const payload = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      agent: false,
      ...(port === undefined ? { socketPath } : { host, port }),
      method,
      path,
      headers: {
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        ...headers,
      },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve(readResponse(res, chunks)))
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

function parseSseBlock(block) {
  const parsed = { id: null, event: 'message', data: null, comment: null }
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) { parsed.comment = line.slice(1).trim(); continue }
    const cut = line.indexOf(':')
    const field = cut < 0 ? line : line.slice(0, cut)
    const value = cut < 0 ? '' : line.slice(cut + 1).replace(/^ /, '')
    if (field === 'id') parsed.id = value
    else if (field === 'event') parsed.event = value
    else if (field === 'data') parsed.data = value
  }
  return parsed
}

/** 打开一个事件流；events 里是按到达顺序解析好的块，done 在流结束（end 事件或响应结束）时兑现。 */
function openStream({ socketPath, path, token, headers = {} }) {
  const events = []
  const state = { status: null, headers: null, text: '', error: null }
  let settle
  const done = new Promise(resolve => { settle = resolve })
  const req = httpRequest({
    agent: false,
    socketPath,
    method: 'GET',
    path,
    headers: { accept: 'text/event-stream', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...headers },
  }, res => {
    state.status = res.statusCode
    state.headers = res.headers
    res.setEncoding('utf8')
    let buffer = ''
    res.on('data', chunk => {
      state.text += chunk
      buffer += chunk
      for (let index = buffer.indexOf('\n\n'); index >= 0; index = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const parsed = parseSseBlock(block)
        events.push(parsed)
        if (parsed.event === 'end') settle(state)
      }
    })
    res.on('end', () => settle(state))
  })
  req.on('error', error => { state.error = error; settle(state) })
  req.end()
  return { events, state, done, destroy: () => req.destroy() }
}

async function harness({ config = {}, limiter, bridge } = {}) {
  const root = temp('tokenworks-runtime-api-')
  const layout = makeLayout(root)
  const workspace = join(layout.apiWorkspacesDir, 'project')
  mkdirSync(workspace, { recursive: true, mode: 0o700 })
  const outside = join(root, 'outside')
  mkdirSync(outside, { recursive: true })
  const tokens = createTokens()
  const runs = createRuns()
  const runner = createRunner()
  const audit = createAudit()
  const apiConfig = {
    enabled: true,
    socketPath: null,
    listen: null,
    tls: null,
    workspaceRoots: [],
    maxConcurrentRuns: 4,
    maxRunSeconds: 3600,
    maxInputBytes: 64,
    artifactMaxBytes: 1048576,
    artifactScanMaxFiles: 20000,
    rateLimit: { perMinute: 120, burst: 30 },
    waitTimeoutMs: 20000,
    ...config,
  }
  const server = await startApiServer({
    layout,
    config: apiConfig,
    tokens,
    runs,
    runner,
    bridge: bridge ?? createBridge(),
    audit,
    limiter: limiter ?? createLimiter(),
    now: () => Date.now(),
    log: () => {},
    runtimeVersion: '9.9.9',
  })
  const call = options => request({ socketPath: server.socketPath, ...options })
  const seedRun = async (overrides = {}) => {
    const at = new Date().toISOString()
    return runs.createRun(layout, {
      schemaVersion: 1,
      id: runs.newRunId(),
      idempotencyKey: null,
      requestHash: 'seed',
      status: 'queued',
      workspace,
      preset: null,
      permissionMode: null,
      model: null,
      input: { text: '种子' },
      sessionId: null,
      createdAt: at,
      startedAt: null,
      updatedAt: at,
      finishedAt: null,
      result: null,
      error: null,
      usage: null,
      artifacts: [],
      artifactsTruncated: false,
      cancelRequested: false,
      createdBy: null,
      ...overrides,
    })
  }
  return {
    root,
    layout,
    workspace,
    outside,
    tokens,
    runs,
    runner,
    audit,
    server,
    call,
    seedRun,
    token(secret, id, scopes = ALL_SCOPES, extra = {}) {
      tokens.add(secret, tokenRecord(id, scopes, extra))
      return secret
    },
    async close() {
      await server.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

test('令牌缺失、格式不对、未知、过期、吊销一律 401，且响应与审计里没有令牌明文', async () => {
  const h = await harness()
  try {
    const secret = h.token('twrt_tok_ok_known-secret-value', 'tok_ok')
    const expired = h.token('twrt_tok_expired_expired-secret', 'tok_expired', ALL_SCOPES, { expiresAt: new Date(Date.now() - 1000).toISOString() })
    const revoked = h.token('twrt_tok_revoked_revoked-secret', 'tok_revoked', ALL_SCOPES, { revokedAt: new Date().toISOString() })

    const missing = await h.call({ path: '/runtime/v1/health' })
    assert.equal(missing.status, 401)
    assert.equal(missing.json.error.code, 'unauthorized')
    const malformed = await h.call({ path: '/runtime/v1/health', headers: { authorization: 'Basic abc' } })
    assert.equal(malformed.status, 401)
    assert.equal(malformed.json.error.code, 'unauthorized')
    const unknown = await h.call({ path: '/runtime/v1/health', token: 'twrt_tok_nope_unknown-secret' })
    assert.equal(unknown.status, 401)
    assert.equal(unknown.json.error.code, 'unauthorized')
    const expiredResponse = await h.call({ path: '/runtime/v1/health', token: expired })
    assert.equal(expiredResponse.status, 401)
    assert.equal(expiredResponse.json.error.code, 'token-expired')
    const revokedResponse = await h.call({ path: '/runtime/v1/health', token: revoked })
    assert.equal(revokedResponse.status, 401)
    assert.equal(revokedResponse.json.error.code, 'token-revoked')

    const ok = await h.call({ path: '/runtime/v1/health', token: secret })
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.json, { ok: true, apiVersion: 1, runtimeVersion: '9.9.9', status: 'ready', activeRuns: 1, queuedRuns: 2 })
    assert.equal(ok.headers['cache-control'], 'no-store')
    assert.equal(ok.headers['x-runtime-api-version'], '1')
    assert.ok(Object.hasOwn(ok.headers, 'x-ratelimit-remaining'))

    const failures = h.audit.lines.filter(line => line.event === 'auth.failed')
    assert.deepEqual(failures.map(line => line.reason).sort(), ['expired', 'malformed', 'missing', 'revoked', 'unknown'])
    for (const line of failures) assert.equal(line.path, '/runtime/v1/health')
    const everything = [missing, malformed, unknown, expiredResponse, revokedResponse, ok]
      .map(response => response.text).concat(h.audit.lines.map(line => JSON.stringify(line))).join('\n')
    for (const leak of [secret, expired, revoked, 'twrt_tok_nope_unknown-secret']) {
      assert.equal(everything.includes(leak), false, `泄露了 ${leak}`)
    }
  } finally { await h.close() }
})

test('缺作用域是 403 并点名要哪个；artifacts:read 不由 runs:read 顺带给出', async () => {
  const h = await harness()
  try {
    const reader = h.token('reader-secret', 'tok_reader', ['runs:read'])
    const run = await h.seedRun({ artifacts: [{ id: 'a1', path: 'out.txt', name: 'out.txt', bytes: 1, source: 'presented' }] })

    const listed = await h.call({ path: '/runtime/v1/runs', token: reader })
    assert.equal(listed.status, 200)

    const created = await h.call({ method: 'POST', path: '/runtime/v1/runs', token: reader, body: { workspace: h.workspace, input: { text: '你好' } } })
    assert.equal(created.status, 403)
    assert.equal(created.json.error.code, 'forbidden')
    assert.equal(created.json.error.details.requiredScope, 'runs:write')

    const artifacts = await h.call({ path: `/runtime/v1/runs/${run.id}/artifacts`, token: reader })
    assert.equal(artifacts.status, 200)
    const download = await h.call({ path: `/runtime/v1/runs/${run.id}/artifacts/a1`, token: reader })
    assert.equal(download.status, 403)
    assert.equal(download.json.error.details.requiredScope, 'artifacts:read')

    const events = await h.call({ path: `/runtime/v1/runs/${run.id}/events`, token: reader, headers: { accept: 'application/json' } })
    assert.equal(events.status, 403)
    assert.equal(events.json.error.details.requiredScope, 'events:read')

    const approvals = await h.call({ path: `/runtime/v1/runs/${run.id}/approvals`, token: reader })
    assert.equal(approvals.status, 403)
    assert.equal(approvals.json.error.details.requiredScope, 'approvals:read')
  } finally { await h.close() }
})

test('限流桶空了就是 429，带 Retry-After，并且记审计', async () => {
  const h = await harness({ limiter: createLimiter({ perMinute: 1, burst: 1 }) })
  try {
    const token = h.token('limited-secret', 'tok_limited')
    const first = await h.call({ path: '/runtime/v1/health', token })
    assert.equal(first.status, 200)
    const second = await h.call({ path: '/runtime/v1/health', token })
    assert.equal(second.status, 429)
    assert.equal(second.json.error.code, 'rate-limited')
    assert.equal(second.json.error.retryable, true)
    assert.ok(Number(second.headers['retry-after']) >= 1)
    assert.equal(second.headers['x-ratelimit-remaining'], '0')
    const hit = h.audit.lines.find(line => line.event === 'request.rate-limited')
    assert.equal(hit.tokenId, 'tok_limited')
    assert.equal(hit.path, '/runtime/v1/health')
  } finally { await h.close() }
})

test('创建运行：工作区、输入、预设、权限模式与模型各自校验', async () => {
  const h = await harness()
  try {
    const token = h.token('writer-secret', 'tok_writer')
    const post = body => h.call({ method: 'POST', path: '/runtime/v1/runs', token, body })

    const relative = await post({ workspace: 'project', input: { text: '你好' } })
    assert.equal(relative.status, 400)
    assert.equal(relative.json.error.code, 'invalid-request')
    assert.equal(relative.json.error.details.field, 'workspace')

    const outside = await post({ workspace: h.outside, input: { text: '你好' } })
    assert.equal(outside.status, 403)
    assert.equal(outside.json.error.code, 'workspace-not-allowed')

    const notDirectory = await post({ workspace: join(h.workspace, 'missing'), input: { text: '你好' } })
    assert.equal(notDirectory.status, 403)
    assert.equal(notDirectory.json.error.code, 'workspace-not-allowed')

    const empty = await post({ workspace: h.workspace, input: { text: '' } })
    assert.equal(empty.status, 400)
    assert.equal(empty.json.error.details.field, 'input.text')

    const oversized = await post({ workspace: h.workspace, input: { text: 'x'.repeat(65) } })
    assert.equal(oversized.status, 400)
    assert.equal(oversized.json.error.code, 'invalid-request')
    assert.equal(oversized.json.error.details.field, 'input.text')

    const huge = await h.call({ method: 'POST', path: '/runtime/v1/runs', token, body: JSON.stringify({ workspace: h.workspace, input: { text: 'x'.repeat(1024 * 1024 + 16) } }) })
    assert.equal(huge.status, 413)
    assert.equal(huge.json.error.code, 'payload-too-large')

    const malformed = await h.call({ method: 'POST', path: '/runtime/v1/runs', token, body: '{' })
    assert.equal(malformed.status, 400)
    assert.equal(malformed.json.error.code, 'invalid-json')

    const unknownPreset = await post({ workspace: h.workspace, preset: 'nope', input: { text: '你好' } })
    assert.equal(unknownPreset.status, 400)
    assert.equal(unknownPreset.json.error.code, 'preset-unknown')

    const brokenPreset = await post({ workspace: h.workspace, preset: 'broken-preset', input: { text: '你好' } })
    assert.equal(brokenPreset.status, 400)
    assert.equal(brokenPreset.json.error.code, 'preset-unknown')

    const unknownMode = await post({ workspace: h.workspace, permissionMode: 'yolo', input: { text: '你好' } })
    assert.equal(unknownMode.status, 400)
    assert.equal(unknownMode.json.error.code, 'permission-mode-unknown')

    const unknownModel = await post({ workspace: h.workspace, model: 'p1/nope', input: { text: '你好' } })
    assert.equal(unknownModel.status, 400)
    assert.equal(unknownModel.json.error.code, 'model-unavailable')

    const ambiguous = await post({ workspace: h.workspace, model: 'shared', input: { text: '你好' } })
    assert.equal(ambiguous.status, 400)
    assert.equal(ambiguous.json.error.code, 'model-ambiguous')

    assert.equal(h.runner.submitted.length, 0)

    const created = await post({ workspace: h.workspace, preset: 'default', permissionMode: 'ask', model: 'p2/m2', input: { text: '你好' } })
    assert.equal(created.status, 201)
    assert.equal(created.json.ok, true)
    assert.equal(created.json.run.status, 'queued')
    assert.equal(created.json.run.workspace, h.workspace)
    assert.deepEqual(created.json.run.model, { provider: 'p2', model: 'm2' })
    assert.deepEqual(created.json.run.createdBy, { tokenId: 'tok_writer', name: '令牌-tok_writer' })
    assert.equal(h.runner.submitted.length, 1)
    assert.equal(h.runner.submitted[0].id, created.json.run.id)

    const events = await h.runs.readEvents(h.layout, created.json.run.id)
    assert.equal(events.length, 1)
    assert.equal(events[0].type, 'run.created')

    const audited = h.audit.lines.find(line => line.event === 'run.created')
    assert.equal(audited.runId, created.json.run.id)
    assert.equal(audited.tokenId, 'tok_writer')
    assert.equal(audited.workspace, h.workspace)
    assert.equal(audited.preset, 'default')
    assert.equal(audited.permissionMode, 'ask')
    assert.deepEqual(audited.model, { provider: 'p2', model: 'm2' })
  } finally { await h.close() }
})

test('幂等键：同样的请求回同一个运行，不同的请求是 409', async () => {
  const h = await harness()
  try {
    const token = h.token('idem-secret', 'tok_idem')
    const body = { workspace: h.workspace, input: { text: '你好' }, idempotencyKey: 'key-1' }
    const first = await h.call({ method: 'POST', path: '/runtime/v1/runs', token, body })
    assert.equal(first.status, 201)
    const second = await h.call({ method: 'POST', path: '/runtime/v1/runs', token, body })
    assert.equal(second.status, 200)
    assert.equal(second.json.run.id, first.json.run.id)
    assert.equal(h.runner.submitted.length, 1)

    const conflict = await h.call({ method: 'POST', path: '/runtime/v1/runs', token, body: { ...body, input: { text: '别的内容' } } })
    assert.equal(conflict.status, 409)
    assert.equal(conflict.json.error.code, 'idempotency-conflict')

    const headerOnly = await h.call({
      method: 'POST',
      path: '/runtime/v1/runs',
      token,
      headers: { 'idempotency-key': 'key-1' },
      body: { workspace: h.workspace, input: { text: '你好' } },
    })
    assert.equal(headerOnly.status, 200)
    assert.equal(headerOnly.json.run.id, first.json.run.id)

    const mismatch = await h.call({
      method: 'POST',
      path: '/runtime/v1/runs',
      token,
      headers: { 'idempotency-key': 'key-2' },
      body,
    })
    assert.equal(mismatch.status, 400)
    assert.equal(mismatch.json.error.details.field, 'idempotencyKey')
  } finally { await h.close() }
})

test('列表与详情：分页游标、参数边界与 404', async () => {
  const h = await harness()
  try {
    const token = h.token('list-secret', 'tok_list')
    const first = await h.seedRun({ status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z' })
    const second = await h.seedRun({ status: 'queued', createdAt: '2026-01-02T00:00:00.000Z' })

    const page = await h.call({ path: '/runtime/v1/runs?limit=1', token })
    assert.equal(page.status, 200)
    assert.deepEqual(page.json.runs.map(run => run.id), [second.id])
    assert.equal(page.json.nextCursor, second.id)

    const next = await h.call({ path: `/runtime/v1/runs?limit=1&cursor=${second.id}`, token })
    assert.deepEqual(next.json.runs.map(run => run.id), [first.id])
    // 满页就给游标（下一页可能为空）；不满页就说明到底了。
    assert.equal(next.json.nextCursor, first.id)
    const drained = await h.call({ path: `/runtime/v1/runs?limit=1&cursor=${first.id}`, token })
    assert.deepEqual(drained.json.runs, [])
    assert.equal(drained.json.nextCursor, null)

    const filtered = await h.call({ path: '/runtime/v1/runs?status=succeeded', token })
    assert.deepEqual(filtered.json.runs.map(run => run.id), [first.id])

    for (const query of ['limit=0', 'limit=101', 'limit=abc', 'status=bogus']) {
      const bad = await h.call({ path: `/runtime/v1/runs?${query}`, token })
      assert.equal(bad.status, 400, query)
      assert.equal(bad.json.error.code, 'invalid-request', query)
    }

    const detail = await h.call({ path: `/runtime/v1/runs/${first.id}`, token })
    assert.equal(detail.status, 200)
    assert.equal(detail.json.run.id, first.id)

    const missing = await h.call({ path: '/runtime/v1/runs/run_00000000-0000-0000-0000-000000000000', token })
    assert.equal(missing.status, 404)
    assert.equal(missing.json.error.code, 'run-not-found')

    const notFound = await h.call({ path: '/runtime/v1/nope', token })
    assert.equal(notFound.status, 404)
    assert.equal(notFound.json.error.code, 'not-found')

    const wrongMethod = await h.call({ method: 'DELETE', path: '/runtime/v1/runs', token })
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.json.error.code, 'method-not-allowed')
    assert.equal(wrongMethod.headers.allow, 'GET, POST')
  } finally { await h.close() }
})

test('取消：已经结束的运行是 409，还在跑的就交给 runner', async () => {
  const h = await harness()
  try {
    const token = h.token('cancel-secret', 'tok_cancel')
    const done = await h.seedRun({ status: 'succeeded' })
    const running = await h.seedRun({ status: 'running' })

    const refused = await h.call({ method: 'POST', path: `/runtime/v1/runs/${done.id}/cancel`, token })
    assert.equal(refused.status, 409)
    assert.equal(refused.json.error.code, 'run-not-cancellable')
    assert.equal(h.runner.cancelled.length, 0)

    const accepted = await h.call({ method: 'POST', path: `/runtime/v1/runs/${running.id}/cancel`, token })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.json.run.id, running.id)
    assert.deepEqual(h.runner.cancelled, [{ runId: running.id, by: { tokenId: 'tok_cancel', name: '令牌-tok_cancel' } }])
  } finally { await h.close() }
})

test('事件流：按 since 回放，再接实时事件，运行结束后发 end 并关闭', async () => {
  const h = await harness()
  try {
    const token = h.token('stream-secret', 'tok_stream')
    const run = await h.seedRun({ status: 'running' })
    await h.runs.appendEvent(h.layout, run.id, { type: 'turn.started', data: { turn: 1 } })
    await h.runs.appendEvent(h.layout, run.id, { type: 'message.assistant', data: { text: '一' } })

    const stream = openStream({ socketPath: h.server.socketPath, path: `/runtime/v1/runs/${run.id}/events?since=1`, token })
    try {
      await waitFor(() => stream.events.length >= 1)
      assert.equal(stream.events[0].id, '2')
      assert.equal(stream.events[0].event, 'message.assistant')
      assert.equal(JSON.parse(stream.events[0].data).seq, 2)

      const live = await h.runs.appendEvent(h.layout, run.id, { type: 'tool.called', data: { name: 'ls' } })
      h.runner.emit(live)
      await waitFor(() => stream.events.length >= 2)
      assert.equal(stream.events[1].id, '3')
      assert.equal(stream.events[1].event, 'tool.called')

      const last = await h.runs.appendEvent(h.layout, run.id, { type: 'run.finished', data: { status: 'succeeded' } })
      await h.runs.updateRun(h.layout, run.id, { status: 'succeeded' })
      h.runner.emit(last)

      const state = await stream.done
      assert.equal(state.error, null)
      const seqs = stream.events.filter(event => event.event !== 'end').map(event => Number(event.id))
      assert.deepEqual(seqs, [2, 3, 4])
      const end = stream.events.at(-1)
      assert.equal(end.event, 'end')
      assert.deepEqual(JSON.parse(end.data), { runId: run.id })
    } finally { stream.destroy() }
  } finally { await h.close() }
})

test('一个令牌最多同时开 16 个事件流；流关掉之后名额就还回来', async () => {
  const h = await harness()
  try {
    const token = h.token('streams-secret', 'tok_streams')
    const run = await h.seedRun({ status: 'running' })
    const streams = []
    try {
      for (let index = 0; index < 16; index += 1) {
        const stream = openStream({ socketPath: h.server.socketPath, path: `/runtime/v1/runs/${run.id}/events`, token })
        streams.push(stream)
        await waitFor(() => stream.state.status !== null)
        assert.equal(stream.state.status, 200)
      }
      const refused = await h.call({ path: `/runtime/v1/runs/${run.id}/events`, token })
      assert.equal(refused.status, 429)
      assert.equal(refused.json.error.code, 'too-many-streams')

      streams[0].destroy()
      const reopened = openStream({ socketPath: h.server.socketPath, path: `/runtime/v1/runs/${run.id}/events`, token })
      streams.push(reopened)
      await waitFor(() => reopened.state.status !== null)
      assert.equal(reopened.state.status, 200)
    } finally { for (const stream of streams) stream.destroy() }
  } finally { await h.close() }
})

test('事件接口不带 SSE 时一次给全，并告诉调用方是否已经结束', async () => {
  const h = await harness()
  try {
    const token = h.token('json-events-secret', 'tok_events')
    const run = await h.seedRun({ status: 'running' })
    await h.runs.appendEvent(h.layout, run.id, { type: 'turn.started', data: { turn: 1 } })
    await h.runs.appendEvent(h.layout, run.id, { type: 'turn.ended', data: { outcome: 'completed' } })

    const listed = await h.call({ path: `/runtime/v1/runs/${run.id}/events`, token, headers: { accept: 'application/json' } })
    assert.equal(listed.status, 200)
    assert.deepEqual(listed.json.events.map(event => event.seq), [1, 2])
    assert.equal(listed.json.nextSince, 2)
    assert.equal(listed.json.finished, false)

    await h.runs.updateRun(h.layout, run.id, { status: 'failed' })
    const after = await h.call({ path: `/runtime/v1/runs/${run.id}/events?since=1`, token, headers: { accept: 'application/json' } })
    assert.deepEqual(after.json.events.map(event => event.seq), [2])
    assert.equal(after.json.finished, true)

    const bad = await h.call({ path: `/runtime/v1/runs/${run.id}/events?since=-1`, token, headers: { accept: 'application/json' } })
    assert.equal(bad.status, 400)
    assert.equal(bad.json.error.details.field, 'since')
  } finally { await h.close() }
})

test('产物下载：要 artifacts:read，带校验和与审计；越出工作区或不存在都是 404', async () => {
  const h = await harness()
  try {
    const token = h.token('artifact-secret', 'tok_artifact')
    const content = '报告内容\n'
    mkdirSync(join(h.workspace, 'out'), { recursive: true })
    writeFileSync(join(h.workspace, 'out', 'report.txt'), content)
    writeFileSync(join(h.outside, 'secret.txt'), '不该被读到')
    const run = await h.seedRun({
      artifacts: [
        { id: 'a1', path: 'out/report.txt', name: 'report.txt', bytes: Buffer.byteLength(content), source: 'presented' },
        { id: 'a2', path: '../outside/secret.txt', name: 'secret.txt', bytes: 1, source: 'workspace' },
      ],
    })

    const listed = await h.call({ path: `/runtime/v1/runs/${run.id}/artifacts`, token })
    assert.equal(listed.status, 200)
    assert.equal(listed.json.artifacts.length, 2)

    const download = await h.call({ path: `/runtime/v1/runs/${run.id}/artifacts/a1`, token })
    assert.equal(download.status, 200)
    assert.equal(download.text, content)
    assert.equal(download.headers['content-type'], 'text/plain; charset=utf-8')
    assert.equal(download.headers['content-length'], String(Buffer.byteLength(content)))
    assert.match(download.headers['content-disposition'], /^attachment; filename="report\.txt"/)
    assert.equal(download.headers['x-artifact-sha256'], createHash('sha256').update(content).digest('hex'))

    const audited = h.audit.lines.find(line => line.event === 'artifact.downloaded')
    assert.equal(audited.runId, run.id)
    assert.equal(audited.artifactId, 'a1')
    assert.equal(audited.tokenId, 'tok_artifact')
    assert.equal(audited.bytes, Buffer.byteLength(content))

    const escaped = await h.call({ path: `/runtime/v1/runs/${run.id}/artifacts/a2`, token })
    assert.equal(escaped.status, 404)
    assert.equal(escaped.json.error.code, 'artifact-not-found')

    const unknown = await h.call({ path: `/runtime/v1/runs/${run.id}/artifacts/nope`, token })
    assert.equal(unknown.status, 404)
    assert.equal(unknown.json.error.code, 'artifact-not-found')
  } finally { await h.close() }
})

test('审批：只认本会话的待处理审批；口令错误码翻成 403，口令不进审计', async () => {
  const bridge = createBridge({
    'tokenworksRemote/approvals': () => ({
      items: [
        { id: 'ap-1', sessionId: 'sess-1', state: 'pending', toolName: 'bash', title: '跑一条命令' },
        { id: 'ap-2', sessionId: 'sess-1', state: 'allowed', toolName: 'bash', title: '已经处理过' },
        { id: 'ap-3', sessionId: 'sess-2', state: 'pending', toolName: 'bash', title: '别的会话' },
      ],
    }),
    'tokenworksRemote/answerApproval': args => {
      if (args.passphrase === undefined) throw Object.assign(new Error('要口令'), { code: 'owner-passphrase-required' })
      return { ok: true, id: args.id, outcome: 'allowed' }
    },
  })
  const h = await harness({ bridge })
  try {
    const token = h.token('approval-secret', 'tok_approval')
    const run = await h.seedRun({ sessionId: 'sess-1', status: 'waiting-approval' })
    const answer = body => h.call({ method: 'POST', path: `/runtime/v1/runs/${run.id}/approvals`, token, body })

    const listed = await h.call({ path: `/runtime/v1/runs/${run.id}/approvals`, token })
    assert.equal(listed.status, 200)
    assert.deepEqual(listed.json.approvals.map(item => item.id), ['ap-1', 'ap-2'])

    const wrongSession = await answer({ approvalId: 'ap-3', decision: 'allow' })
    assert.equal(wrongSession.status, 404)
    assert.equal(wrongSession.json.error.code, 'approval-not-found')

    const notPending = await answer({ approvalId: 'ap-2', decision: 'allow' })
    assert.equal(notPending.status, 409)
    assert.equal(notPending.json.error.code, 'approval-not-pending')

    const badDecision = await answer({ approvalId: 'ap-1', decision: 'maybe' })
    assert.equal(badDecision.status, 400)
    assert.equal(badDecision.json.error.details.field, 'decision')

    const needsPassphrase = await answer({ approvalId: 'ap-1', decision: 'allow' })
    assert.equal(needsPassphrase.status, 403)
    assert.equal(needsPassphrase.json.error.code, 'owner-passphrase-required')

    const passphrase = 'owner-passphrase-value'
    const answered = await answer({ approvalId: 'ap-1', decision: 'allow', passphrase })
    assert.equal(answered.status, 200)
    assert.equal(answered.json.outcome, 'allowed')
    const audited = h.audit.lines.find(line => line.event === 'approval.answered')
    assert.deepEqual(audited, {
      at: audited.at,
      event: 'approval.answered',
      runId: run.id,
      approvalId: 'ap-1',
      decision: 'allow',
      tokenId: 'tok_approval',
      outcome: 'allowed',
    })
    assert.equal(JSON.stringify(h.audit.lines).includes(passphrase), false)

    const withoutSession = await h.seedRun({ sessionId: null })
    const empty = await h.call({ path: `/runtime/v1/runs/${withoutSession.id}/approvals`, token })
    assert.equal(empty.status, 200)
    assert.deepEqual(empty.json.approvals, [])
  } finally { await h.close() }
})

test('Host 连不上时是 503，并且可以重试', async () => {
  const bridge = createBridge({
    'agentPresets/list': () => { throw Object.assign(new Error('连不上'), { code: 'rpc-transport' }) },
  })
  const h = await harness({ bridge })
  try {
    const token = h.token('host-secret', 'tok_host')
    const response = await h.call({ method: 'POST', path: '/runtime/v1/runs', token, body: { workspace: h.workspace, preset: 'default', input: { text: '你好' } } })
    assert.equal(response.status, 503)
    assert.equal(response.json.error.code, 'host-unavailable')
    assert.equal(response.json.error.retryable, true)
  } finally { await h.close() }
})

test('TCP 监听：回环地址可明文，非回环没有 TLS 一律拒绝', async () => {
  const root = temp('tokenworks-runtime-api-tcp-')
  try {
    const layout = makeLayout(root)
    const base = {
      layout,
      tokens: createTokens(),
      runs: createRuns(),
      runner: createRunner(),
      bridge: createBridge(),
      audit: createAudit(),
      limiter: createLimiter(),
    }
    const server = await startApiServer({ ...base, config: { socketPath: null, listen: { host: '127.0.0.1', port: 0 }, tls: null, workspaceRoots: [], maxInputBytes: 64, artifactMaxBytes: 1024 } })
    try {
      assert.ok(server.address.port > 0)
      base.tokens.add('tcp-secret', tokenRecord('tok_tcp', ALL_SCOPES))
      const overSocket = await request({ socketPath: server.socketPath, path: '/runtime/v1/health', token: 'tcp-secret' })
      assert.equal(overSocket.status, 200)
      const overTcp = await request({ host: '127.0.0.1', port: server.address.port, path: '/runtime/v1/health', token: 'tcp-secret' })
      assert.equal(overTcp.status, 200)
      assert.equal(statSync(server.socketPath).mode & 0o777, 0o600)
    } finally { await server.close() }

    await assert.rejects(
      startApiServer({ ...base, config: { socketPath: null, listen: { host: '10.1.2.3', port: 0 }, tls: null, workspaceRoots: [] } }),
      error => error.code === 'insecure-listener',
    )
  } finally { rmSync(root, { recursive: true, force: true }) }
})

const peerModules = ['tokens', 'runs', 'normalize', 'audit', 'ratelimit', 'bridge', 'runner']
const peersReady = await (async () => {
  for (const name of peerModules) {
    try { await import(`../../edition/runtime/cli/lib/api/${name}.mjs`) } catch { return false }
  }
  return true
})()

test('createRuntimeApi 用注入的桥把真实模块接到接口上', { skip: peersReady ? false : 'Core/Runner 模块尚未就位' }, async () => {
  const root = temp('tokenworks-runtime-api-wire-')
  try {
    const layout = makeLayout(root)
    const { DEFAULT_CONFIG } = await import('../../edition/runtime/cli/lib/config.mjs')
    const { createRuntimeApi } = await import('../../edition/runtime/cli/lib/api/host-api.mjs')
    const { createToken } = await import('../../edition/runtime/cli/lib/api/tokens.mjs')
    const config = { ...DEFAULT_CONFIG, api: { ...DEFAULT_CONFIG.api, socketPath: join(root, 'api.sock'), listen: null } }
    const factoryOptions = []
    const bridgeFactory = options => {
      factoryOptions.push(options)
      return {
        async call(endpoint) {
          if (endpoint === 'agentPresets/list') return { presets: [] }
          if (endpoint === 'permissionPresets/catalog') return { options: [], defaultOptions: [], defaultPreset: null }
          if (endpoint === 'models/catalog') return { default: null, routableProviders: [], groups: [], failures: [] }
          if (endpoint === 'tokenworksRemote/approvals') return { items: [] }
          return { ok: true }
        },
      }
    }
    const api = await createRuntimeApi({ layout, config, host: { baseURL: 'http://127.0.0.1:1/', token: 'process-token' }, bridgeFactory })
    try {
      assert.equal(typeof api.server.socketPath, 'string')
      const { record, secret } = await createToken(layout, { name: '接线', scopes: ['runs:read'], ttlSeconds: 3600 })
      assert.match(record.id, /^tok_[0-9a-f]{16}$/)

      const health = await request({ socketPath: api.server.socketPath, path: '/runtime/v1/health', token: secret })
      assert.equal(health.status, 200)
      assert.equal(health.json.ok, true)

      const denied = await request({ socketPath: api.server.socketPath, method: 'POST', path: '/runtime/v1/runs', token: secret, body: { workspace: layout.apiWorkspacesDir, input: { text: '你好' } } })
      assert.equal(denied.status, 403)
      assert.equal(denied.json.error.details.requiredScope, 'runs:write')

      const anonymous = await request({ socketPath: api.server.socketPath, path: '/runtime/v1/health' })
      assert.equal(anonymous.status, 401)
    } finally { await api.close() }
    // 桥是注入的：接口没有自己去连 Host。
    assert.deepEqual(factoryOptions, [{ baseURL: 'http://127.0.0.1:1/', token: 'process-token', ca: undefined }])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
