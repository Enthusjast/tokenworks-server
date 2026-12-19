// Runtime API（/runtime/v1）：无头 Runtime 对外的稳定 HTTP 门面。
// 调用方只看这里的资源（运行、事件、产物、审批），看不到 DSH 的 Typert RPC；令牌、运行存储、runner、
// Host 桥、审计与限流都由外部注入，这里不静态依赖它们的实现（测试可以换内存替身）。
// 不变量：令牌明文永远不出现在响应体、日志与审计里；每个响应都带 cache-control: no-store 与接口版本号。
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { failure } from '../errors.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { redact } from '../redact.mjs'

export const API_VERSION = 1

const BASE_PATH = '/runtime/v1'
/** 请求体上限：1 MiB。更大的输入在读的时候就被拒（413），不会先堆进内存。 */
const MAX_BODY_BYTES = 1024 * 1024
/** 一个令牌同时打开的事件流上限：流会一直占着连接与订阅，不设上限就能把进程拖住。 */
const MAX_STREAMS_PER_TOKEN = 16
const KEEP_ALIVE_MS = 15_000
/** 终态检测的轮询间隔：runner 的终态事件可能比状态落盘晚到，只靠事件会漏掉收尾。 */
const END_POLL_MS = 1_000
const MAX_PAGE = 1000
/** 匿名请求（没有有效令牌）共用的限流桶键。 */
const ANONYMOUS_KEY = 'anonymous'

const DEFAULT_STATUSES = Object.freeze(['queued', 'running', 'waiting-approval', 'waiting-input', 'succeeded', 'failed', 'cancelled'])
const DEFAULT_TERMINAL = Object.freeze(['succeeded', 'failed', 'cancelled'])

const CONTENT_TYPES = Object.freeze({
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
})

/** Host 连不上（桥重试过一次仍然失败）时的错误码：这些码一律翻成 503，调用方可以原样重试。 */
const HOST_UNAVAILABLE_CODES = new Set([
  'rpc-transport', 'connect-refused', 'no-token',
  'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
])

const apiError = (status, code, message, options = {}) => Object.assign(failure(code, message, options), { status })
const invalidRequest = (field, message) => apiError(400, 'invalid-request', message ?? `请求里的 ${field} 不合法`, { details: { field } })

const isLoopbackHost = host => host === '::1' || host === '127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(host)
const isInside = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
/** runner.active()/queued() 既可能是数字也可能是数组：健康检查只要个数。 */
const countOf = value => (typeof value === 'number' ? value : Array.isArray(value) ? value.length : 0)
const hasScope = (record, scope) => Array.isArray(record?.scopes) && record.scopes.includes(scope)

function statusesOf(ctx) {
  return Array.isArray(ctx.runs.RUN_STATUSES) ? ctx.runs.RUN_STATUSES : DEFAULT_STATUSES
}

function terminalOf(ctx) {
  return Array.isArray(ctx.runs.TERMINAL_STATUSES) ? ctx.runs.TERMINAL_STATUSES : DEFAULT_TERMINAL
}

function sendJson(res, status, body) {
  if (res.writableEnded) return
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', String(Buffer.byteLength(text)))
  res.end(text)
}

function sendError(res, error) {
  if (res.writableEnded) return
  sendJson(res, error.status ?? 500, {
    ok: false,
    error: {
      code: error.code ?? 'internal',
      message: error.message ?? '请求失败',
      retryable: error.retryable === true,
      details: error.details ?? {},
    },
  })
}

/** 意外错误翻成对外错误：Host 连不上是 503，其余一律 500 且消息过一遍涂改。 */
function toApiError(error) {
  if (typeof error?.status === 'number') return error
  if (HOST_UNAVAILABLE_CODES.has(error?.code)) {
    return apiError(503, 'host-unavailable', 'Host 暂时连不上，稍后再试。', { retryable: true })
  }
  return apiError(500, 'internal', redact(String(error?.message ?? error)))
}

/** 路径 → 路由；方法不在 methods 里就是 405，路径对不上就是 404。 */
function matchRoute(pathname) {
  if (pathname !== BASE_PATH && !pathname.startsWith(`${BASE_PATH}/`)) return null
  const segments = pathname.slice(BASE_PATH.length).split('/').filter(part => part.length > 0)
  if (segments.length === 0) return null
  const decode = part => {
    try { return decodeURIComponent(part) } catch { return null }
  }
  const [head, ...rest] = segments
  if (head === 'health') return rest.length === 0 ? { name: 'health', methods: ['GET'], params: {} } : null
  if (head !== 'runs') return null
  if (rest.length === 0) return { name: 'runs', methods: ['GET', 'POST'], params: {} }
  const id = decode(rest[0])
  if (id === null) return null
  if (rest.length === 1) return { name: 'run', methods: ['GET'], params: { id } }
  const tail = rest[1]
  if (rest.length === 2) {
    if (tail === 'events') return { name: 'events', methods: ['GET'], params: { id } }
    if (tail === 'cancel') return { name: 'cancel', methods: ['POST'], params: { id } }
    if (tail === 'artifacts') return { name: 'artifacts', methods: ['GET'], params: { id } }
    if (tail === 'approvals') return { name: 'approvals', methods: ['GET', 'POST'], params: { id } }
    return null
  }
  if (rest.length === 3 && tail === 'artifacts') {
    const artifactId = decode(rest[2])
    if (artifactId === null) return null
    return { name: 'artifact', methods: ['GET'], params: { id, artifactId } }
  }
  return null
}

/** 路由与方法 → 需要的作用域；健康检查只要有效令牌。 */
function scopeFor(name, method) {
  switch (name) {
    case 'runs': return method === 'POST' ? 'runs:write' : 'runs:read'
    case 'run': return 'runs:read'
    case 'events': return 'events:read'
    case 'cancel': return 'runs:cancel'
    case 'artifacts': return 'runs:read'
    // 产物内容单独要 artifacts:read：runs:read 只给清单，不给文件本体。
    case 'artifact': return 'artifacts:read'
    case 'approvals': return method === 'POST' ? 'approvals:write' : 'approvals:read'
    default: return null
  }
}

async function authenticate(ctx, req) {
  const header = req.headers.authorization
  if (typeof header !== 'string' || header.length === 0) {
    return { record: null, reason: 'missing', code: 'unauthorized', message: '缺少 Authorization: Bearer <令牌>' }
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  if (match === null) return { record: null, reason: 'malformed', code: 'unauthorized', message: 'Authorization 头必须是 Bearer <令牌>' }
  const result = await ctx.tokens.verifyToken(ctx.layout, match[1], ctx.now())
  const record = result?.record ?? null
  if (record !== null) return { record, reason: null, code: null, message: null }
  const reason = result?.reason ?? 'unknown'
  if (reason === 'expired') return { record: null, reason, code: 'token-expired', message: '令牌已经过期' }
  if (reason === 'revoked') return { record: null, reason, code: 'token-revoked', message: '令牌已经被吊销' }
  return { record: null, reason: 'unknown', code: 'unauthorized', message: '令牌无效' }
}

/** 读 JSON 请求体：超上限立刻拒（413），不把剩下的字节收进内存。 */
function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (error === null) resolve(value)
      else reject(error)
    }
    req.on('data', chunk => {
      if (settled) return
      size += chunk.length
      if (size > maxBytes) {
        finish(apiError(413, 'payload-too-large', '请求体超过 1 MiB 上限'))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      let parsed
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
        finish(apiError(400, 'invalid-json', '请求体不是合法的 JSON'))
        return
      }
      finish(null, parsed)
    })
    req.on('error', () => finish(apiError(400, 'invalid-json', '请求体没有读完')))
    req.on('aborted', () => finish(apiError(400, 'invalid-json', '请求被中断')))
  })
}

async function readObjectBody(req) {
  const body = await readJsonBody(req)
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalidRequest('body', '请求体必须是一个 JSON 对象')
  return body
}

async function requireRun(ctx, id) {
  const run = await ctx.runs.readRun(ctx.layout, id)
  if (run === null || run === undefined) throw apiError(404, 'run-not-found', '没有这个运行')
  return run
}

/** 把 since 之后的已落盘事件按序读全；send 收到的事件序号一定递增。 */
async function drainEvents(ctx, runId, since, send) {
  let cursor = since
  for (;;) {
    const page = await ctx.runs.readEvents(ctx.layout, runId, { since: cursor, limit: MAX_PAGE })
    if (!Array.isArray(page) || page.length === 0) return cursor
    let advanced = false
    for (const event of page) {
      if (typeof event?.seq !== 'number' || event.seq <= cursor) continue
      cursor = event.seq
      advanced = true
      send(event)
    }
    if (!advanced || page.length < MAX_PAGE) return cursor
  }
}

async function resolveRoots(entries) {
  const roots = []
  for (const entry of entries) {
    if (typeof entry !== 'string' || !path.isAbsolute(entry)) continue
    try { roots.push(await realpath(entry)) } catch { /* 根目录不存在：它下面不可能有工作区，跳过。 */ }
  }
  return roots
}

/** 工作区必须落在配置允许的根里；令牌自带 workspaceRoots 时再取一次交集。 */
async function resolveWorkspace(ctx, record, raw) {
  if (typeof raw !== 'string' || raw.length === 0) throw invalidRequest('workspace', 'workspace 必须是非空字符串')
  if (!path.isAbsolute(raw)) throw invalidRequest('workspace', 'workspace 必须是绝对路径')
  const configured = Array.isArray(ctx.config.workspaceRoots) && ctx.config.workspaceRoots.length > 0
    ? ctx.config.workspaceRoots
    : [ctx.layout.apiWorkspacesDir]
  // 默认根目录按需创建：令牌刚签发时目录还不存在，第一次用就有了。
  if (configured.includes(ctx.layout.apiWorkspacesDir)) {
    await mkdir(ctx.layout.apiWorkspacesDir, { recursive: true, mode: 0o700 }).catch(() => {})
  }
  const roots = await resolveRoots(configured)
  let resolved
  try { resolved = await realpath(raw) } catch { throw apiError(403, 'workspace-not-allowed', '工作区不存在或不可访问') }
  const stats = await stat(resolved).catch(() => null)
  if (stats === null || !stats.isDirectory()) throw apiError(403, 'workspace-not-allowed', '工作区不是一个目录')
  if (!roots.some(root => isInside(root, resolved))) throw apiError(403, 'workspace-not-allowed', '工作区不在允许的目录里')
  const tokenRoots = record?.workspaceRoots
  if (Array.isArray(tokenRoots) && tokenRoots.length > 0) {
    const allowed = await resolveRoots(tokenRoots)
    if (!allowed.some(root => isInside(root, resolved))) throw apiError(403, 'workspace-not-allowed', '这个令牌无权使用该工作区')
  }
  return resolved
}

async function resolvePreset(ctx, raw) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string' || raw.length === 0) throw invalidRequest('preset', 'preset 必须是非空字符串')
  const result = await ctx.bridge.call('agentPresets/list', {})
  const presets = Array.isArray(result?.presets) ? result.presets : []
  const found = presets.find(preset => preset?.id === raw)
  if (found === undefined || found.broken === true) throw apiError(400, 'preset-unknown', `没有可用的预设：${raw}`)
  return found.id
}

async function resolvePermissionMode(ctx, raw) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string' || raw.length === 0) throw invalidRequest('permissionMode', 'permissionMode 必须是非空字符串')
  const catalog = await ctx.bridge.call('permissionPresets/catalog', {})
  const options = Array.isArray(catalog?.options) ? catalog.options : []
  if (!options.some(option => option?.value === raw)) throw apiError(400, 'permission-mode-unknown', `没有这个权限模式：${raw}`)
  return raw
}

/** `provider/model` 直接定位；裸 model id 在目录里找，同名跨多个提供方就是歧义。 */
async function resolveModel(ctx, raw) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string' || raw.length === 0) throw invalidRequest('model', 'model 必须是 provider/model 或模型 id')
  const catalog = await ctx.bridge.call('models/catalog', {})
  const groups = Array.isArray(catalog?.groups) ? catalog.groups : []
  const routable = Array.isArray(catalog?.routableProviders) ? catalog.routableProviders : null
  const unavailable = () => apiError(400, 'model-unavailable', `没有这个模型：${raw}`)
  const slash = raw.indexOf('/')
  if (slash > 0) {
    const provider = raw.slice(0, slash)
    const model = raw.slice(slash + 1)
    const group = groups.find(entry => entry?.id === provider)
    const found = Array.isArray(group?.models) ? group.models.find(entry => entry?.id === model) : undefined
    if (found === undefined || (routable !== null && !routable.includes(provider))) throw unavailable()
    return { provider, model }
  }
  const providers = new Set()
  for (const group of groups) {
    for (const entry of Array.isArray(group?.models) ? group.models : []) {
      if (entry?.id === raw) providers.add(group.id)
    }
  }
  if (providers.size === 0) throw unavailable()
  if (providers.size > 1) throw apiError(400, 'model-ambiguous', `模型 ${raw} 在多个提供方下都有，请写成 provider/model`)
  const [provider] = [...providers]
  if (routable !== null && !routable.includes(provider)) throw unavailable()
  return { provider, model: raw }
}

async function createRun(ctx, req, res, record) {
  const body = await readObjectBody(req)
  const headerKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : null
  const bodyKey = body.idempotencyKey === undefined || body.idempotencyKey === null ? null : body.idempotencyKey
  if (bodyKey !== null && (typeof bodyKey !== 'string' || bodyKey.length === 0)) throw invalidRequest('idempotencyKey', 'idempotencyKey 必须是非空字符串')
  if (headerKey !== null && headerKey.length === 0) throw invalidRequest('idempotencyKey', 'Idempotency-Key 头不能为空')
  if (bodyKey !== null && headerKey !== null && bodyKey !== headerKey) {
    throw invalidRequest('idempotencyKey', '请求体与 Idempotency-Key 头里的幂等键不一致')
  }
  const idempotencyKey = bodyKey ?? headerKey ?? null
  const create = () => createRunOnce(ctx, res, record, body, idempotencyKey)
  if (idempotencyKey === null) return create()
  // 同一个幂等键的并发请求排成一队：后一个等前一个落盘后再查一次，重复提交不会建出两条运行。
  const previous = ctx.creating.get(idempotencyKey) ?? Promise.resolve()
  const mine = previous.then(create, create)
  const settled = mine.then(() => {}, () => {})
  ctx.creating.set(idempotencyKey, settled)
  settled.then(() => { if (ctx.creating.get(idempotencyKey) === settled) ctx.creating.delete(idempotencyKey) })
  return mine
}

async function createRunOnce(ctx, res, record, body, idempotencyKey) {
  const workspace = await resolveWorkspace(ctx, record, body.workspace)
  const input = body.input
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw invalidRequest('input', 'input 必须是 { text } 对象')
  const text = input.text
  if (typeof text !== 'string' || text.length === 0) throw invalidRequest('input.text', 'input.text 必须是非空字符串')
  const maxInputBytes = Number.isInteger(ctx.config.maxInputBytes) ? ctx.config.maxInputBytes : 262144
  if (Buffer.byteLength(text, 'utf8') > maxInputBytes) {
    throw invalidRequest('input.text', `input.text 超过 ${maxInputBytes} 字节上限`)
  }
  const preset = await resolvePreset(ctx, body.preset)
  const permissionMode = await resolvePermissionMode(ctx, body.permissionMode)
  const model = await resolveModel(ctx, body.model)

  const requestHash = ctx.runs.requestHash({ workspace, preset, permissionMode, model, input: { text } })
  if (idempotencyKey !== null) {
    const existing = await ctx.runs.findByIdempotencyKey(ctx.layout, idempotencyKey)
    if (existing !== null && existing !== undefined) {
      if (existing.requestHash === requestHash) return sendJson(res, 200, { ok: true, run: existing })
      throw apiError(409, 'idempotency-conflict', '这个幂等键已经用于另一个请求')
    }
  }

  const at = new Date(ctx.now()).toISOString()
  const run = await ctx.runs.createRun(ctx.layout, {
    schemaVersion: 1,
    id: ctx.runs.newRunId(),
    idempotencyKey,
    requestHash,
    status: 'queued',
    workspace,
    preset,
    permissionMode,
    model,
    input: { text },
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
    createdBy: { tokenId: record.id, name: record.name ?? null },
  })
  await ctx.runs.appendEvent(ctx.layout, run.id, {
    type: 'run.created',
    data: { workspace, preset, permissionMode, model, createdBy: { tokenId: record.id, name: record.name ?? null } },
  })
  ctx.audit.write('run.created', {
    runId: run.id,
    tokenId: record.id,
    workspace,
    ...(preset === null ? {} : { preset }),
    ...(permissionMode === null ? {} : { permissionMode }),
    ...(model === null ? {} : { model }),
  })
  // runner 自己在后台跑；提交失败不能把已经建好的运行吞掉，只记日志。
  try {
    Promise.resolve(ctx.runner.submit(run)).catch(error => ctx.log(`api: 提交运行 ${run.id} 失败：${redact(String(error?.message ?? error))}`))
  } catch (error) {
    ctx.log(`api: 提交运行 ${run.id} 失败：${redact(String(error?.message ?? error))}`)
  }
  return sendJson(res, 201, { ok: true, run })
}

async function listRuns(ctx, res, url) {
  const status = url.searchParams.get('status')
  if (status !== null && !statusesOf(ctx).includes(status)) throw invalidRequest('status', `不认识的运行状态：${status}`)
  let limit = 20
  const rawLimit = url.searchParams.get('limit')
  if (rawLimit !== null) {
    const parsed = Number(rawLimit)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw invalidRequest('limit', 'limit 必须是 1–100 的整数')
    limit = parsed
  }
  const cursor = url.searchParams.get('cursor')
  const runs = await ctx.runs.listRuns(ctx.layout, {
    ...(status === null ? {} : { status }),
    limit,
    ...(cursor === null || cursor.length === 0 ? {} : { after: cursor }),
  })
  const page = Array.isArray(runs) ? runs : []
  // 满页才给游标：不满页说明已经到底；给了游标的那一页后面可能只剩空页，调用方按空页收尾。
  return sendJson(res, 200, {
    ok: true,
    runs: page,
    nextCursor: page.length === limit ? page[page.length - 1].id : null,
  })
}

async function cancelRun(ctx, res, id, record) {
  const run = await requireRun(ctx, id)
  if (terminalOf(ctx).includes(run.status)) throw apiError(409, 'run-not-cancellable', '运行已经结束，不能取消')
  await ctx.runner.cancel(run.id, { by: { tokenId: record.id, name: record.name ?? null } })
  ctx.audit.write('run.cancel-requested', { runId: run.id, tokenId: record.id })
  const current = await ctx.runs.readRun(ctx.layout, run.id)
  return sendJson(res, 200, { ok: true, run: current ?? run })
}

function parseSince(req, url) {
  const header = req.headers['last-event-id']
  const raw = typeof header === 'string' && header.length > 0 ? header : url.searchParams.get('since')
  if (raw === null || raw === undefined || raw === '') return 0
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) throw invalidRequest('since', 'since 必须是非负整数')
  return parsed
}

async function streamEvents(ctx, req, res, run, since, record) {
  const open = ctx.streams.get(record.id) ?? 0
  if (open >= MAX_STREAMS_PER_TOKEN) throw apiError(429, 'too-many-streams', `一个令牌最多同时打开 ${MAX_STREAMS_PER_TOKEN} 个事件流`, { retryable: true })
  ctx.streams.set(record.id, open + 1)

  res.statusCode = 200
  res.setHeader('content-type', 'text/event-stream; charset=utf-8')
  res.setHeader('connection', 'keep-alive')
  res.setHeader('x-accel-buffering', 'no')
  res.flushHeaders()

  const write = chunk => { if (!res.writableEnded) res.write(chunk) }
  let lastSeq = since
  let replaying = true
  let ended = false
  let cleaned = false
  // 定时器与退订函数在订阅之后才有：先声明成可空，清理路径不会撞上未初始化的绑定。
  let keepAlive = null
  let poll = null
  let unsubscribe = () => {}
  const pending = []

  const sendEvent = event => {
    if (typeof event?.seq !== 'number' || event.seq <= lastSeq) return
    lastSeq = event.seq
    write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  function cleanup() {
    if (cleaned) return
    cleaned = true
    clearInterval(keepAlive)
    clearInterval(poll)
    try { unsubscribe() } catch { /* 订阅已经断了。 */ }
    const current = ctx.streams.get(record.id) ?? 1
    if (current <= 1) ctx.streams.delete(record.id)
    else ctx.streams.set(record.id, current - 1)
  }
  function finish() {
    if (ended) return
    ended = true
    write(`event: end\ndata: ${JSON.stringify({ runId: run.id })}\n\n`)
    cleanup()
    if (!res.writableEnded) res.end()
  }
  async function maybeEnd() {
    if (ended || cleaned || replaying) return
    try {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await drainEvents(ctx, run.id, lastSeq, sendEvent)
        const current = await ctx.runs.readRun(ctx.layout, run.id)
        if (current !== null && current !== undefined && !terminalOf(ctx).includes(current.status)) return
        const before = lastSeq
        await drainEvents(ctx, run.id, lastSeq, sendEvent)
        // 终态之后又冒出新事件：下一轮再判断，避免把尾巴事件截掉。
        if (lastSeq === before) { finish(); return }
      }
    } catch (error) {
      ctx.log(`api: 事件流 ${run.id} 收尾失败：${redact(String(error?.message ?? error))}`)
    }
  }
  // 先订阅再回放：回放期间新到的事件先进缓冲，回放完按序号去重后补发，不会漏也不会重。
  const listener = event => {
    if (event?.runId !== run.id) return
    if (replaying) { pending.push(event); return }
    sendEvent(event)
    void maybeEnd()
  }
  const unsubscribeRaw = ctx.runner.subscribe(listener)
  unsubscribe = typeof unsubscribeRaw === 'function' ? unsubscribeRaw : () => {}
  keepAlive = setInterval(() => write(': keep-alive\n\n'), KEEP_ALIVE_MS)
  poll = setInterval(() => { void maybeEnd() }, END_POLL_MS)
  req.on('close', cleanup)
  res.on('close', cleanup)

  try {
    await drainEvents(ctx, run.id, lastSeq, sendEvent)
  } catch (error) {
    ctx.log(`api: 事件流 ${run.id} 回放失败：${redact(String(error?.message ?? error))}`)
  } finally {
    replaying = false
  }
  pending.sort((left, right) => left.seq - right.seq)
  for (const event of pending) sendEvent(event)
  pending.length = 0
  await maybeEnd()
}

async function listEvents(ctx, req, res, url, id) {
  const run = await requireRun(ctx, id)
  const since = parseSince(req, url)
  // 一页最多 MAX_PAGE 条：事件文件可以到几十 MB，一次全量返回会把内存顶爆。
  let limit = MAX_PAGE
  const rawLimit = url.searchParams.get('limit')
  if (rawLimit !== null) {
    const parsed = Number(rawLimit)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_PAGE) throw invalidRequest('limit', `limit 必须是 1–${MAX_PAGE} 的整数`)
    limit = parsed
  }
  const page = await ctx.runs.readEvents(ctx.layout, run.id, { since, limit })
  const events = Array.isArray(page) ? page : []
  const current = await ctx.runs.readRun(ctx.layout, run.id)
  const finished = current === null || current === undefined ? true : terminalOf(ctx).includes(current.status)
  return sendJson(res, 200, {
    ok: true,
    events,
    nextSince: events.length > 0 ? events[events.length - 1].seq : since,
    finished,
  })
}

async function listArtifacts(ctx, res, id) {
  const run = await requireRun(ctx, id)
  return sendJson(res, 200, { ok: true, artifacts: Array.isArray(run.artifacts) ? run.artifacts : [] })
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('error', reject)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function attachmentName(raw, fallback) {
  const name = typeof raw === 'string' && raw.length > 0 ? raw : fallback
  // 头里不能出现引号、反斜杠、控制字符与路径分隔符：否则响应头会被文件名截断或注入。
  return name.replace(/[^\w.\-一-鿿]+/g, '_').slice(0, 120) || 'artifact'
}

async function downloadArtifact(ctx, res, id, artifactId, record) {
  const run = await requireRun(ctx, id)
  const artifacts = Array.isArray(run.artifacts) ? run.artifacts : []
  const artifact = artifacts.find(entry => entry?.id === artifactId)
  if (artifact === undefined) throw apiError(404, 'artifact-not-found', '没有这个产物')
  const workspace = await realpath(run.workspace).catch(() => null)
  if (workspace === null) throw apiError(404, 'artifact-not-found', '没有这个产物')
  const target = path.resolve(workspace, String(artifact.path ?? ''))
  const resolved = await realpath(target).catch(() => null)
  // 落盘后的真实路径才可信：符号链接、.. 与绝对路径都可能把文件带出工作区。
  if (resolved === null || !isInside(workspace, resolved)) throw apiError(404, 'artifact-not-found', '没有这个产物')
  const stats = await stat(resolved).catch(() => null)
  const maxBytes = Number.isInteger(ctx.config.artifactMaxBytes) ? ctx.config.artifactMaxBytes : 67108864
  if (stats === null || !stats.isFile() || stats.size > maxBytes) throw apiError(404, 'artifact-not-found', '没有这个产物')

  const digest = await sha256File(resolved)
  res.statusCode = 200
  res.setHeader('content-type', CONTENT_TYPES[path.extname(resolved).toLowerCase()] ?? 'application/octet-stream')
  const name = attachmentName(artifact.name, path.basename(resolved))
  res.setHeader('content-disposition', `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`)
  res.setHeader('content-length', String(stats.size))
  res.setHeader('x-artifact-sha256', digest)
  ctx.audit.write('artifact.downloaded', { runId: run.id, artifactId, tokenId: record.id, bytes: stats.size })
  await pipeline(createReadStream(resolved), res)
}

async function listApprovals(ctx, run) {
  if (typeof run.sessionId !== 'string' || run.sessionId.length === 0) return []
  const result = await ctx.bridge.call('tokenworksRemote/approvals', {})
  const items = Array.isArray(result?.items) ? result.items : []
  return items.filter(item => item?.sessionId === run.sessionId)
}

async function answerApproval(ctx, req, res, id, record) {
  const body = await readObjectBody(req)
  const approvalId = body.approvalId
  if (typeof approvalId !== 'string' || approvalId.length === 0) throw invalidRequest('approvalId', 'approvalId 必须是非空字符串')
  const decision = body.decision
  if (decision !== 'allow' && decision !== 'deny') throw invalidRequest('decision', "decision 只能是 allow 或 deny")
  const passphrase = body.passphrase
  if (passphrase !== undefined && passphrase !== null && typeof passphrase !== 'string') throw invalidRequest('passphrase', 'passphrase 必须是字符串')

  const run = await requireRun(ctx, id)
  const items = await listApprovals(ctx, run)
  const item = items.find(entry => entry?.id === approvalId)
  if (item === undefined) throw apiError(404, 'approval-not-found', '这个运行里没有这条审批')
  if (item.state !== 'pending') throw apiError(409, 'approval-not-pending', `这条审批已经是 ${item.state} 状态`)

  let result
  try {
    result = await ctx.bridge.call('tokenworksRemote/answerApproval', {
      id: approvalId,
      decision: decision === 'allow' ? 'allow-once' : 'reject',
      ...(typeof passphrase === 'string' && passphrase.length > 0 ? { passphrase } : {}),
    })
  } catch (error) {
    if (error?.code === 'owner-passphrase-required') {
      throw apiError(403, 'owner-passphrase-required', '这条审批越出沙箱或改了设置，需要 owner 口令', { details: { approvalId } })
    }
    throw error
  }
  const outcome = typeof result?.outcome === 'string' ? result.outcome : (result?.ok === true ? 'ok' : 'unknown')
  // 口令不进审计：这里只记审批编号、决定与结果。
  ctx.audit.write('approval.answered', { runId: run.id, approvalId, decision, tokenId: record.id, outcome })
  return sendJson(res, 200, { ok: true, runId: run.id, approvalId, decision, outcome })
}

async function handle(ctx, req, res) {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-runtime-api-version', String(API_VERSION))

  let url
  try { url = new URL(req.url ?? '/', 'http://runtime.invalid') } catch { throw apiError(404, 'not-found', '没有这个接口') }
  const route = matchRoute(url.pathname)
  if (route === null) throw apiError(404, 'not-found', '没有这个接口')
  const method = req.method ?? 'GET'
  if (!route.methods.includes(method)) {
    res.setHeader('allow', route.methods.join(', '))
    throw apiError(405, 'method-not-allowed', `${method} 不适用于这个接口`)
  }

  const auth = await authenticate(ctx, req)
  // 限流对所有请求生效：没有有效令牌的请求共用一个桶，免得匿名请求把接口打满。
  const limit = ctx.limiter.take(auth.record?.id ?? ANONYMOUS_KEY)
  res.setHeader('x-ratelimit-remaining', String(Math.max(0, Number(limit?.remaining ?? 0))))
  if (limit?.allowed !== true) {
    ctx.audit.write('request.rate-limited', { tokenId: auth.record?.id ?? null, path: url.pathname })
    res.setHeader('retry-after', String(Math.max(1, Math.ceil(Number(limit?.retryAfterMs ?? 1000) / 1000))))
    throw apiError(429, 'rate-limited', '请求太频繁，稍后再试。', { retryable: true })
  }
  if (auth.record === null) {
    ctx.audit.write('auth.failed', { reason: auth.reason, path: url.pathname })
    res.setHeader('www-authenticate', 'Bearer')
    throw apiError(401, auth.code, auth.message)
  }
  const record = auth.record
  const scope = scopeFor(route.name, method)
  if (scope !== null && !hasScope(record, scope)) {
    throw apiError(403, 'forbidden', `这个令牌没有 ${scope} 作用域`, { details: { requiredScope: scope } })
  }

  switch (route.name) {
    case 'health':
      return sendJson(res, 200, {
        ok: true,
        apiVersion: API_VERSION,
        runtimeVersion: ctx.runtimeVersion,
        status: 'ready',
        activeRuns: countOf(ctx.runner.active?.()),
        queuedRuns: countOf(ctx.runner.queued?.()),
      })
    case 'runs':
      return method === 'POST' ? createRun(ctx, req, res, record) : listRuns(ctx, res, url)
    case 'run':
      return sendJson(res, 200, { ok: true, run: await requireRun(ctx, route.params.id) })
    case 'events': {
      const run = await requireRun(ctx, route.params.id)
      const since = parseSince(req, url)
      const accept = String(req.headers.accept ?? '')
      if (accept.includes('text/event-stream') || accept === '' || accept === '*/*') return streamEvents(ctx, req, res, run, since, record)
      return listEvents(ctx, req, res, url, route.params.id)
    }
    case 'cancel':
      return cancelRun(ctx, res, route.params.id, record)
    case 'artifacts':
      return listArtifacts(ctx, res, route.params.id)
    case 'artifact':
      return downloadArtifact(ctx, res, route.params.id, route.params.artifactId, record)
    case 'approvals': {
      if (method === 'POST') return answerApproval(ctx, req, res, route.params.id, record)
      const run = await requireRun(ctx, route.params.id)
      return sendJson(res, 200, { ok: true, approvals: await listApprovals(ctx, run) })
    }
    default:
      throw apiError(404, 'not-found', '没有这个接口')
  }
}

function listenServer(server, options) {
  return new Promise((resolve, reject) => {
    const onError = error => reject(error)
    server.once('error', onError)
    server.listen(options, () => {
      server.off('error', onError)
      resolve()
    })
  })
}

function closeServer(server) {
  if (server === null) return Promise.resolve()
  return new Promise(resolve => {
    server.close(() => resolve())
    // 长连接（SSE、keep-alive）不会自己结束：close 之后强制断开，close() 才能真的返回。
    server.closeAllConnections?.()
  })
}

/**
 * 起 Runtime API：一个 Unix 套接字（本地通道），可选再起一个 TCP 监听（有 TLS 用 https）。
 * @param {{layout: object, config: object, tokens: object, runs: object, runner: object, bridge: object,
 *   audit: {write: Function}, limiter: {take: Function}, now?: () => number, log?: (line: string) => void,
 *   allowInsecureHttp?: boolean, runtimeVersion?: string}} options
 * @returns {Promise<{close: () => Promise<void>, socketPath: string, address: {host: string, port: number}|null}>}
 */
export async function startApiServer({ layout, config, tokens, runs, runner, bridge, audit, limiter, now = () => Date.now(), log = () => {}, allowInsecureHttp = false, runtimeVersion = 'unknown' }) {
  const ctx = { layout, config, tokens, runs, runner, bridge, audit, limiter, now, log, runtimeVersion, streams: new Map(), creating: new Map() }
  const handler = (req, res) => {
    handle(ctx, req, res).catch(error => {
      const mapped = toApiError(error)
      // 客户端自己断开（下载中途、SSE 关闭）不算服务端故障，不写日志。
      if (res.destroyed || res.writableEnded) return
      if (mapped.status >= 500) log(`api: ${req.method} ${req.url} 失败：${redact(String(error?.message ?? error))}`)
      if (res.headersSent) { res.destroy(); return }
      sendError(res, mapped)
    })
  }

  const socketPath = config.socketPath ?? layout.apiSocket
  if (typeof socketPath !== 'string' || socketPath.length === 0) throw failure('invalid-config', 'api.socketPath 必须是绝对路径')
  await ensurePrivateDir(path.dirname(socketPath))
  // 上次异常退出留下的套接字文件会让 listen 直接 EADDRINUSE：先清掉。
  await rm(socketPath, { force: true }).catch(() => {})

  const unix = http.createServer(handler)
  const servers = [unix]
  let address = null

  if (config.listen !== null && config.listen !== undefined) {
    const host = config.listen.host
    const port = config.listen.port
    if (typeof host !== 'string' || host.length === 0 || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw failure('invalid-config', 'api.listen 必须是 { host, port }')
    }
    const tls = config.tls
    if ((tls === null || tls === undefined) && !isLoopbackHost(host) && allowInsecureHttp !== true) {
      throw failure('insecure-listener', `监听地址 ${host} 不是本机回环地址，又没有配置 TLS；明文监听会把令牌和对话暴露给网络上的人。配 api.tls，或只监听 127.0.0.1。`)
    }
    let tcp
    if (tls === null || tls === undefined) {
      tcp = http.createServer(handler)
    } else {
      tcp = https.createServer({ cert: await readFile(tls.cert), key: await readFile(tls.key) }, handler)
    }
    servers.push(tcp)
    try {
      await listenServer(unix, { path: socketPath })
      await listenServer(tcp, { host, port })
    } catch (error) {
      await Promise.all(servers.map(closeServer))
      await rm(socketPath, { force: true }).catch(() => {})
      throw error
    }
    const bound = tcp.address()
    address = typeof bound === 'object' && bound !== null ? { host: bound.address, port: bound.port } : { host, port }
  } else {
    try {
      await listenServer(unix, { path: socketPath })
    } catch (error) {
      await closeServer(unix)
      await rm(socketPath, { force: true }).catch(() => {})
      throw error
    }
  }
  await chmod(socketPath, 0o600)

  return {
    socketPath,
    address,
    close: async () => {
      await Promise.all(servers.map(closeServer))
      await rm(socketPath, { force: true }).catch(() => {})
    },
  }
}
