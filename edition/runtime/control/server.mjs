// 控制面 HTTP 门面（/control/v1）：把「一个用户一个 Runtime 实例」暴露成一套最小接口。
//
// 不变量：
// 1. 令牌明文永远不出现在响应、日志与审计里；审计只记实例、主体与结果，不记请求体。
// 2. 隔离边界是实例：普通用户只能看见、操作 owner.subject 与自己一致的那个实例；别人的实例一律 404
//    （不是 403），实例编号因此不可枚举。
// 3. 控制面不依赖 Host RPC：所有动作都落到调度器后端（进程、systemd、podman）与注册表上。
// 4. 每个响应都带 cache-control: no-store 与接口版本号。
import { createHash, timingSafeEqual } from 'node:crypto'
import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { createRateLimiter } from '../cli/lib/api/ratelimit.mjs'
import { failure } from '../cli/lib/errors.mjs'
import { ensurePrivateDir } from '../cli/lib/private-dir.mjs'
import { redact } from '../cli/lib/redact.mjs'
import { AuthError } from './auth.mjs'
import { instanceIdFor } from './layout.mjs'

export const CONTROL_API_VERSION = 1

const BASE_PATH = '/control/v1'
/** 请求体上限：256 KiB。控制面只收几个字段，更大的输入在读的时候就被拒（413），不会先堆进内存。 */
const MAX_BODY_BYTES = 256 * 1024
/** 每个主体一只令牌桶：每分钟补 120 个，桶深 30。 */
const RATE_PER_MINUTE = 120
const RATE_BURST = 30
/** 实例编号的形状（与 layout 的校验一致）：不合规的编号直接当「没有这个实例」，不拿去问注册表。 */
const INSTANCE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const FIRST_PORT = 3100
const JOB_STATES = new Set(['queued', 'running', 'succeeded', 'failed'])
/** 只有这些状态下的实例才有调度器状态可看；其余（stopped、failed、creating、destroying）就是停着。 */
const LIVE_STATES = new Set(['running', 'starting', 'stopping'])
const DEFAULT_QUOTA = Object.freeze({
  maxConcurrentRuns: 4,
  maxRunSeconds: 3600,
  maxWorkspaceBytes: 2 * 1024 ** 3,
  maxArtifactsBytes: 1024 ** 3,
})
const QUOTA_FIELDS = Object.freeze(['maxConcurrentRuns', 'maxRunSeconds', 'maxWorkspaceBytes', 'maxArtifactsBytes'])
/** 更新后的健康检查：最多等 60 秒，每秒问一次调度器。 */
const HEALTH_TIMEOUT_MS = 60_000
const HEALTH_INTERVAL_MS = 1_000

const controlError = (status, code, message, options = {}) => Object.assign(failure(code, message, options), { status })
const instanceNotFound = () => controlError(404, 'instance-not-found', '没有这个实例')
/** 令牌先各自摘要再比：长度不同也走同一条常时间路径，不泄露管理员令牌的长度。 */
const digest = text => createHash('sha256').update(text, 'utf8').digest()
const defaultSleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const importedAt = entry => (typeof entry.importedAt === 'number' ? entry.importedAt : Date.parse(String(entry.importedAt ?? '')) || 0)

/** 最新导入的版本：按导入时间取最大，同一时间戳取列表里靠后的（列表按导入顺序排）。 */
function newestVersion(list) {
  let newest = null
  for (const entry of Array.isArray(list) ? list : []) {
    if (entry === null || typeof entry !== 'object' || typeof entry.version !== 'string') continue
    if (newest === null || importedAt(entry) >= importedAt(newest)) newest = entry
  }
  return newest
}

/** 按 key 串行执行：同一个实例的「查状态—动调度器—写注册表」是一段临界区，并发请求不能交错。 */
function createKeyedSerial() {
  const chains = new Map()
  return (key, task) => {
    const previous = chains.get(key) ?? Promise.resolve()
    const run = previous.then(task, task)
    const settled = run.then(() => {}, () => {})
    chains.set(key, settled)
    // 队列走空就丢掉：实例删掉之后不留尾巴。
    settled.then(() => { if (chains.get(key) === settled) chains.delete(key) })
    return run
  }
}

/** 审计写不成功也不能影响主流程：状态已经变了，不能因为记不上账就把请求或任务判成失败。 */
const record = (ctx, event, fields) => Promise.resolve().then(() => ctx.audit.write(event, fields)).catch(() => {})

function sendJson(res, status, body) {
  if (res.writableEnded) return
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', String(Buffer.byteLength(text)))
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-control-api-version', String(CONTROL_API_VERSION))
  res.end(text)
}

function sendError(res, error) {
  sendJson(res, error.status ?? 500, {
    ok: false,
    error: {
      code: typeof error.code === 'string' ? error.code : 'internal',
      message: error.message ?? '请求失败',
      retryable: error.retryable === true,
      details: error.details ?? {},
    },
  })
}

/** 意外错误一律 500，消息过一遍涂改再出门；注册表在并发下抛的两个冲突码翻成 404 与 409。 */
function toControlError(error) {
  if (typeof error?.status === 'number') return error
  if (error?.code === 'no-such-instance') return instanceNotFound()
  if (error?.code === 'invalid-transition') {
    return controlError(409, 'invalid-transition', '实例状态已经变了，请重试', { details: error.details })
  }
  return controlError(500, 'internal', redact(String(error?.message ?? error)))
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
  if (head === 'instances') {
    if (rest.length === 0) return { name: 'instances', methods: ['GET', 'POST'], params: {} }
    const id = decode(rest[0])
    if (id === null) return null
    if (rest.length === 1) return { name: 'instance', methods: ['GET', 'DELETE'], params: { id } }
    if (rest.length !== 2) return null
    const params = { id }
    switch (rest[1]) {
      case 'start': return { name: 'instance-start', methods: ['POST'], params }
      case 'stop': return { name: 'instance-stop', methods: ['POST'], params }
      case 'backups': return { name: 'instance-backups', methods: ['GET', 'POST'], params }
      case 'restore': return { name: 'instance-restore', methods: ['POST'], params }
      case 'update': return { name: 'instance-update', methods: ['POST'], params }
      default: return null
    }
  }
  if (head === 'jobs') {
    if (rest.length === 0) return { name: 'jobs', methods: ['GET'], params: {} }
    const id = decode(rest[0])
    if (id === null || rest.length !== 1) return null
    return { name: 'job', methods: ['GET'], params: { id } }
  }
  if (head === 'reclaim') return rest.length === 0 ? { name: 'reclaim', methods: ['POST'], params: {} } : null
  if (head === 'versions') return rest.length === 0 ? { name: 'versions', methods: ['GET'], params: {} } : null
  return null
}

function bearerToken(req) {
  const header = req.headers.authorization
  if (typeof header !== 'string') return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match === null ? null : match[1]
}

/**
 * Bearer 令牌只有两种来路：本机管理员令牌（常时间比较）与 OIDC 令牌（交给 verifier）。
 * 校验失败一律 401；verifier 抛 AuthError 时沿用它的错误码（token-expired 等），其余失败都叫 unauthorized。
 */
async function authenticate(ctx, req) {
  const token = bearerToken(req)
  if (token === null) throw controlError(401, 'unauthorized', '缺少 Authorization: Bearer <令牌>')
  if (ctx.adminDigest !== null && timingSafeEqual(digest(token), ctx.adminDigest)) {
    return { subject: 'admin', userName: 'admin', email: null, admin: true, claims: {} }
  }
  if (typeof ctx.verifier?.verify !== 'function') throw controlError(401, 'unauthorized', '令牌无效')
  let identity
  try {
    identity = await ctx.verifier.verify(token)
  } catch (error) {
    if (error instanceof AuthError) {
      throw controlError(401, typeof error.code === 'string' ? error.code : 'unauthorized', '令牌无效或已过期', { details: error.details })
    }
    throw controlError(401, 'unauthorized', '令牌无效')
  }
  if (identity === null || typeof identity !== 'object' || typeof identity.subject !== 'string' || identity.subject.length === 0) {
    throw controlError(401, 'unauthorized', '令牌无效')
  }
  return {
    subject: identity.subject,
    userName: typeof identity.userName === 'string' && identity.userName.length > 0 ? identity.userName : identity.subject,
    email: identity.email ?? null,
    admin: identity.admin === true,
    claims: identity.claims ?? {},
  }
}

/** 读 JSON 请求体：空体当作 {}；超上限立刻拒（413），不把剩下的字节收进内存。 */
function readObjectBody(req) {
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
      if (size > MAX_BODY_BYTES) {
        finish(controlError(413, 'payload-too-large', '请求体超过 256 KiB 上限'))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      if (size === 0) { finish(null, {}); return }
      let parsed
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
        finish(controlError(400, 'invalid-json', '请求体不是合法的 JSON'))
        return
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish(controlError(400, 'invalid-request', '请求体必须是一个 JSON 对象'))
        return
      }
      finish(null, parsed)
    })
    req.on('error', () => finish(controlError(400, 'invalid-json', '请求体没有读完')))
    req.on('aborted', () => finish(controlError(400, 'invalid-json', '请求被中断')))
  })
}

const visibleTo = (identity, instance) => identity.admin === true || instance?.owner?.subject === identity.subject

/** 注册表对未知编号抛 no-such-instance；门面这一层统一成 null，其余错误照常往上抛。 */
function findInstance(ctx, id) {
  try {
    return ctx.registry.get(id)
  } catch (error) {
    if (error?.code === 'no-such-instance') return null
    throw error
  }
}

/** 取一个调用者看得见的实例；不存在与看不见是同一个 404。 */
function loadInstance(ctx, identity, id) {
  if (!INSTANCE_ID.test(id)) throw instanceNotFound()
  const instance = findInstance(ctx, id)
  if (instance === null || !visibleTo(identity, instance)) throw instanceNotFound()
  return instance
}

/** 一个主体名下的实例（一个用户一个实例，所以至多一条）。 */
function ownedInstances(ctx, subject) {
  const instance = ctx.registry.findBySubject(subject)
  return instance === null || instance === undefined ? [] : [instance]
}

/** 主体自己的实例编号：注册表里归属它的实例，加上由主体推导出来的那个（记录还没建或已删时任务仍归它）。 */
function ownedInstanceIds(ctx, identity) {
  const ids = new Set(ownedInstances(ctx, identity.subject).map(instance => instance.id))
  ids.add(instanceIdFor(identity.subject))
  return ids
}

function requireAdmin(identity) {
  if (identity.admin !== true) throw controlError(403, 'forbidden', '这个接口只给管理员用')
}

/** 端口从 3100 起挑最低的空闲值；已被别的实例占用的端口不算。 */
function allocatePort(ctx) {
  const used = new Set(ctx.registry.list().map(instance => instance.port).filter(port => Number.isInteger(port)))
  let port = FIRST_PORT
  while (used.has(port)) port += 1
  return port
}

/** 管理员给的配额逐项盖在默认值上；非管理员的配额请求直接忽略，普通人拿不到更大的额度。 */
function resolveQuota(raw) {
  const quota = { ...DEFAULT_QUOTA }
  if (raw === undefined || raw === null) return quota
  if (typeof raw !== 'object' || Array.isArray(raw)) throw controlError(400, 'invalid-quota', 'quota 必须是一个对象')
  for (const field of QUOTA_FIELDS) {
    const value = raw[field]
    if (value === undefined) continue
    if (!Number.isInteger(value) || value <= 0) {
      throw controlError(400, 'invalid-quota', `quota.${field} 必须是正整数`, { details: { field } })
    }
    quota[field] = value
  }
  return quota
}

/** 启动：注册表先到 starting，调度器给出结果后再落到 running 或 failed。 */
async function startInstance(ctx, id) {
  const starting = ctx.registry.update(id, { state: 'starting', error: null })
  const result = await ctx.scheduler.start(starting)
  const ok = result?.ok === true
  const instance = ctx.registry.update(id, ok
    ? { state: 'running', error: null, lastActiveAt: ctx.now() }
    : { state: 'failed', error: { code: 'start-failed', message: String(result?.detail ?? '启动失败') } })
  return { ok, instance, detail: result?.detail }
}

/** 停止：注册表先到 stopping，调度器给出结果后再落到 stopped 或 failed。 */
async function stopInstance(ctx, id) {
  const stopping = ctx.registry.update(id, { state: 'stopping' })
  const result = await ctx.scheduler.stop(stopping)
  const ok = result?.ok === true
  const instance = ctx.registry.update(id, ok
    ? { state: 'stopped', error: null }
    : { state: 'failed', error: { code: 'stop-failed', message: String(result?.detail ?? '停止失败') } })
  return { ok, instance, detail: result?.detail }
}

/** 更新后的健康检查：轮询调度器状态，直到它说 running 或超时。 */
async function waitForRunning(ctx, id) {
  const deadline = ctx.now() + ctx.healthTimeoutMs
  // 次数上限兜底：时钟被冻住（测试里的假时钟）时也一定会退出。
  const maxAttempts = Math.max(1, Math.ceil(ctx.healthTimeoutMs / Math.max(1, ctx.healthIntervalMs))) + 1
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const status = await ctx.scheduler.status(ctx.registry.get(id))
    if (status?.state === 'running') return true
    if (ctx.now() >= deadline) return false
    await ctx.sleep(ctx.healthIntervalMs)
  }
  return false
}

async function ensureInstance(ctx, identity, req, res) {
  const body = await readObjectBody(req)
  // 配额是请求本身的合法性问题：先核，实例已存在时也一样。
  const quota = identity.admin ? resolveQuota(body.quota) : { ...DEFAULT_QUOTA }
  const outcome = await ctx.serial(identity.subject, async () => {
    const existing = ownedInstances(ctx, identity.subject)
    if (existing.length > 0) return { instance: existing[0], job: null, created: false }
    const id = instanceIdFor(identity.subject)
    const owner = { subject: identity.subject, userName: identity.userName }
    const port = allocatePort(ctx)
    // describe 只读编号；记录还没落盘，先拿草稿去问。
    const scheduler = ctx.scheduler.describe({ id, owner, port, quota })
    const instance = ctx.registry.create({ id, owner, state: 'creating', port, quota, scheduler })
    let job
    try {
      job = ctx.jobs.enqueue('instance.create', id, {})
    } catch (error) {
      // 任务没排上就留着一条 creating 记录，谁也推进不了它：撤掉，让调用者重试。
      ctx.registry.remove(id)
      throw error
    }
    return { instance, job, created: true }
  })
  if (outcome.created) {
    await record(ctx, 'control.instance-requested', { instanceId: outcome.instance.id, subject: identity.subject, port: outcome.instance.port })
  }
  sendJson(res, outcome.created ? 202 : 200, { ok: true, instance: outcome.instance, job: outcome.job })
}

async function startRoute(ctx, identity, req, res, params) {
  const instance = loadInstance(ctx, identity, params.id)
  if (instance.state !== 'stopped' && instance.state !== 'failed') {
    throw controlError(409, 'instance-not-startable', `实例当前是 ${instance.state}，不能启动`, { details: { state: instance.state } })
  }
  const result = await startInstance(ctx, instance.id)
  await record(ctx, 'control.instance-started', { instanceId: instance.id, subject: identity.subject, ok: result.ok })
  sendJson(res, 200, { ok: true, instance: result.instance })
}

async function stopRoute(ctx, identity, req, res, params) {
  const instance = loadInstance(ctx, identity, params.id)
  if (instance.state !== 'running' && instance.state !== 'starting') {
    throw controlError(409, 'instance-not-stoppable', `实例当前是 ${instance.state}，不能停止`, { details: { state: instance.state } })
  }
  const result = await stopInstance(ctx, instance.id)
  await record(ctx, 'control.instance-stopped', { instanceId: instance.id, subject: identity.subject, ok: result.ok })
  sendJson(res, 200, { ok: true, instance: result.instance })
}

async function destroyRoute(ctx, identity, req, res, params) {
  const instance = loadInstance(ctx, identity, params.id)
  const body = await readObjectBody(req)
  if (body.confirm !== instance.id) {
    throw controlError(400, 'confirmation-required', `删除实例不可恢复，请在请求体里带上 {"confirm": "${instance.id}"}`)
  }
  if (instance.state !== 'stopped' && instance.state !== 'failed') {
    throw controlError(409, 'instance-not-destroyable', `实例当前是 ${instance.state}，先停掉再删除`, { details: { state: instance.state } })
  }
  // 先落 destroying 再排队：作业一排上就可能跑完并删掉注册表记录，之后路由再碰注册表就会拿到 404。
  const destroying = ctx.registry.update(instance.id, { state: 'destroying' })
  const job = ctx.jobs.enqueue('instance.destroy', instance.id, {})
  await record(ctx, 'control.instance-destroy-requested', { instanceId: instance.id, subject: identity.subject })
  sendJson(res, 202, { ok: true, instance: destroying, job })
}

async function restoreRoute(ctx, identity, req, res, params) {
  const instance = loadInstance(ctx, identity, params.id)
  const body = await readObjectBody(req)
  const file = body.file
  if (typeof file !== 'string' || file.length === 0) throw controlError(400, 'invalid-request', 'file 必须是非空字符串')
  if (instance.state !== 'stopped') {
    throw controlError(409, 'instance-not-stopped', `实例当前是 ${instance.state}，先停掉再恢复`, { details: { state: instance.state } })
  }
  const job = ctx.jobs.enqueue('instance.restore', instance.id, { file })
  await record(ctx, 'control.restore-requested', { instanceId: instance.id, subject: identity.subject, file: path.basename(file) })
  sendJson(res, 202, { ok: true, job })
}

async function updateRoute(ctx, identity, req, res, params) {
  requireAdmin(identity)
  const instance = loadInstance(ctx, identity, params.id)
  const body = await readObjectBody(req)
  const available = ctx.versions.list()
  const wanted = body.version
  let version
  if (wanted === undefined || wanted === null) {
    version = newestVersion(available)?.version
  } else if (typeof wanted === 'string' && available.some(entry => entry?.version === wanted)) {
    version = wanted
  }
  if (version === undefined) {
    throw controlError(400, 'version-not-found', wanted === undefined || wanted === null ? '还没有导入任何版本' : `没有导入这个版本：${String(wanted)}`)
  }
  const job = ctx.jobs.enqueue('instance.update', instance.id, { version })
  await record(ctx, 'control.update-requested', { instanceId: instance.id, subject: identity.subject, version })
  sendJson(res, 202, { ok: true, job })
}

async function jobsRoute(ctx, identity, req, res, url) {
  const state = url.searchParams.get('state')
  if (state !== null && !JOB_STATES.has(state)) {
    throw controlError(400, 'invalid-request', `不认识的作业状态：${state}`, { details: { state } })
  }
  const requested = url.searchParams.get('instanceId')
  const filter = state === null ? {} : { state }
  let jobs
  if (identity.admin === true) {
    if (requested !== null) {
      if (findInstance(ctx, requested) === null) throw instanceNotFound()
      jobs = ctx.jobs.list({ ...filter, instanceId: requested })
    } else {
      jobs = ctx.jobs.list(filter)
    }
  } else {
    const own = ownedInstanceIds(ctx, identity)
    if (requested !== null && !own.has(requested)) throw instanceNotFound()
    jobs = ctx.jobs.list(filter).filter(job => own.has(job.instanceId))
  }
  sendJson(res, 200, { ok: true, jobs })
}

async function jobRoute(ctx, identity, req, res, params) {
  const job = ctx.jobs.get(params.id)
  if (job === null || job === undefined) throw controlError(404, 'job-not-found', '没有这个作业')
  if (identity.admin !== true && !ownedInstanceIds(ctx, identity).has(job.instanceId)) {
    throw controlError(404, 'job-not-found', '没有这个作业')
  }
  sendJson(res, 200, { ok: true, job })
}

async function reclaimRoute(ctx, identity, req, res) {
  requireAdmin(identity)
  const body = await readObjectBody(req)
  const idleSeconds = body.idleSeconds
  if (typeof idleSeconds !== 'number' || !Number.isFinite(idleSeconds) || idleSeconds <= 0) {
    throw controlError(400, 'invalid-request', 'idleSeconds 必须是正数（秒）')
  }
  const result = await ctx.idle.reclaim({ idleSeconds })
  await record(ctx, 'control.reclaim', { subject: identity.subject, checked: result.checked, stopped: result.stopped })
  sendJson(res, 200, { ok: true, ...result })
}

async function handle(ctx, req, res) {
  const identity = await authenticate(ctx, req)
  const verdict = ctx.limiter.take(identity.subject)
  if (verdict.allowed !== true) {
    res.setHeader('retry-after', String(Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))))
    throw controlError(429, 'rate-limited', '请求太频繁，稍后再试', { retryable: true, details: { retryAfterMs: verdict.retryAfterMs } })
  }
  const url = new URL(req.url ?? '/', 'http://control.invalid')
  const route = matchRoute(url.pathname)
  if (route === null) throw controlError(404, 'not-found', '没有这个接口')
  const method = req.method ?? 'GET'
  if (!route.methods.includes(method)) {
    res.setHeader('allow', route.methods.join(', '))
    throw controlError(405, 'method-not-allowed', '这个接口不支持该方法', { details: { allow: route.methods } })
  }

  switch (route.name) {
    case 'health': {
      const instances = ctx.registry.list()
      sendJson(res, 200, {
        ok: true,
        apiVersion: CONTROL_API_VERSION,
        instances: instances.length,
        running: instances.filter(instance => instance.state === 'running').length,
        queuedJobs: ctx.jobs.list({ state: 'queued' }).length,
      })
      return
    }
    case 'instances':
      if (method === 'POST') return ensureInstance(ctx, identity, req, res)
      sendJson(res, 200, {
        ok: true,
        instances: identity.admin === true ? ctx.registry.list() : ownedInstances(ctx, identity.subject),
      })
      return
    case 'instance':
      if (method === 'DELETE') return ctx.serial(route.params.id, () => destroyRoute(ctx, identity, req, res, route.params))
      {
        const instance = loadInstance(ctx, identity, route.params.id)
        const status = LIVE_STATES.has(instance.state) ? await ctx.scheduler.status(instance) : { state: 'stopped' }
        sendJson(res, 200, { ok: true, instance, status })
      }
      return
    case 'instance-start': return ctx.serial(route.params.id, () => startRoute(ctx, identity, req, res, route.params))
    case 'instance-stop': return ctx.serial(route.params.id, () => stopRoute(ctx, identity, req, res, route.params))
    case 'instance-backups': {
      const instance = loadInstance(ctx, identity, route.params.id)
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, backups: await ctx.backup.list(instance.id) })
        return
      }
      const job = ctx.jobs.enqueue('instance.backup', instance.id, {})
      await record(ctx, 'control.backup-requested', { instanceId: instance.id, subject: identity.subject })
      sendJson(res, 202, { ok: true, job })
      return
    }
    case 'instance-restore': return restoreRoute(ctx, identity, req, res, route.params)
    case 'instance-update': return updateRoute(ctx, identity, req, res, route.params)
    case 'jobs': return jobsRoute(ctx, identity, req, res, url)
    case 'job': return jobRoute(ctx, identity, req, res, route.params)
    case 'reclaim': return reclaimRoute(ctx, identity, req, res)
    case 'versions':
      requireAdmin(identity)
      sendJson(res, 200, { ok: true, versions: await ctx.versions.list() })
      return
    default: throw controlError(404, 'not-found', '没有这个接口')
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
  return new Promise(resolve => {
    server.close(() => resolve())
    // 保活连接不会自己结束：close 之后强制断开，close() 才能真的返回。
    server.closeAllConnections?.()
  })
}

/**
 * 控制面的任务处理器：创建、删除、备份、恢复、更新。
 * 它们由作业队列在后台跑；抛出的错误按 code 落进作业的 error 字段，所以失败要抛 failure()。
 * @param {{control: object, registry: object, scheduler: object, backup: object, versions: object, audit: {write: Function},
 *   now?: () => number, log?: (line: string) => void, healthTimeoutMs?: number, healthIntervalMs?: number,
 *   sleep?: (ms: number) => Promise<void>}} options
 */
export function createJobHandlers({ control, registry, scheduler, backup, versions, audit, now = () => Date.now(), log = () => {}, healthTimeoutMs = HEALTH_TIMEOUT_MS, healthIntervalMs = HEALTH_INTERVAL_MS, sleep = defaultSleep }) {
  const ctx = { control, registry, scheduler, backup, versions, audit, now, healthTimeoutMs, healthIntervalMs, sleep }

  function requireInstance(id) {
    const instance = findInstance(ctx, id)
    if (instance === null) throw failure('no-such-instance', `没有这个实例：${id}`)
    return instance
  }

  return {
    /** 建目录、写配置、激活最新导入的版本；一个版本都没有时实例停在 failed，作业也失败。 */
    async 'instance.create'(job) {
      const instance = requireInstance(job.instanceId)
      const layout = control.instance(instance.id)
      for (const directory of [layout.dir, layout.prefix, layout.dataHome, layout.stateHome, layout.configHome]) {
        await ensurePrivateDir(directory)
      }
      const quota = { ...DEFAULT_QUOTA, ...instance.quota }
      const config = {
        port: instance.port,
        host: '127.0.0.1',
        api: {
          workspaceRoots: [path.join(layout.dataHome, 'api-workspaces')],
          maxConcurrentRuns: quota.maxConcurrentRuns,
          maxRunSeconds: quota.maxRunSeconds,
        },
        connector: { enabled: false },
      }
      await writeFile(path.join(layout.configHome, 'runtime.json'), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
      const newest = newestVersion(versions.list())
      if (newest === null) {
        const message = '还没有导入任何 Runtime 版本；先导入一个版本，再重建实例。'
        registry.update(instance.id, { state: 'failed', error: { code: 'no-version', message } })
        await record(ctx, 'control.instance-create-failed', { instanceId: instance.id, code: 'no-version' })
        throw failure('no-version', message)
      }
      versions.activate(instance, newest.version)
      registry.update(instance.id, { state: 'stopped', error: null })
      await record(ctx, 'control.instance-created', { instanceId: instance.id, version: newest.version })
      return { instanceId: instance.id, version: newest.version, port: instance.port }
    },

    /** 调度器先停干净，再删目录、删记录：进程还活着就删目录会留下孤儿。 */
    async 'instance.destroy'(job) {
      const instance = requireInstance(job.instanceId)
      const result = await scheduler.destroy(instance)
      if (result?.ok !== true) {
        const detail = String(result?.detail ?? '未知原因')
        await record(ctx, 'control.instance-destroy-failed', { instanceId: instance.id, detail })
        throw failure('destroy-failed', `停止实例失败：${detail}`)
      }
      await rm(control.instance(instance.id).dir, { recursive: true, force: true })
      registry.remove(instance.id)
      await record(ctx, 'control.instance-destroyed', { instanceId: instance.id })
      return { instanceId: instance.id }
    },

    async 'instance.backup'(job) {
      const instance = requireInstance(job.instanceId)
      const result = await backup.create(instance)
      await record(ctx, 'control.instance-backed-up', { instanceId: instance.id, file: path.basename(result.file), bytes: result.bytes, sha256: result.sha256 })
      return result
    },

    async 'instance.restore'(job) {
      const instance = requireInstance(job.instanceId)
      const file = job.input?.file
      if (typeof file !== 'string' || file.length === 0) throw failure('invalid-request', '恢复需要指定备份文件')
      const result = await backup.restore(instance, file)
      await record(ctx, 'control.instance-restored', { instanceId: instance.id, file: path.basename(file) })
      return result
    },

    /**
     * 换版本：原来在跑就先停；激活新版本后拉起来并轮询调度器状态。
     * 健康检查不过就停掉、换回旧版本、把实例恢复到更新前的状态，作业以 update-health-check-failed 失败。
     */
    async 'instance.update'(job) {
      const instance = requireInstance(job.instanceId)
      const available = versions.list()
      const wanted = job.input?.version
      const version = typeof wanted === 'string' && wanted.length > 0 ? wanted : newestVersion(available)?.version
      if (version === undefined || !available.some(entry => entry?.version === version)) {
        throw failure('version-not-found', `没有导入这个版本：${String(wanted)}`)
      }
      const wasRunning = instance.state === 'running'
      if (wasRunning) {
        const stopped = await stopInstance(ctx, instance.id)
        if (!stopped.ok) throw failure('stop-failed', `更新前停止实例失败：${stopped.detail ?? '未知原因'}`)
      }
      let previous = null
      try {
        previous = (await versions.activate(requireInstance(instance.id), version))?.previous ?? null
      } catch (error) {
        // 版本没换、实例却停着：原来在跑就原样拉起来。
        if (wasRunning) await startInstance(ctx, instance.id)
        await record(ctx, 'control.update-failed', { instanceId: instance.id, version, code: error?.code ?? 'failed' })
        throw error
      }
      if (wasRunning) {
        const started = await startInstance(ctx, instance.id)
        const healthy = started.ok && await waitForRunning(ctx, instance.id)
        if (!healthy) {
          if (started.ok) await stopInstance(ctx, instance.id)
          try {
            await versions.rollback(requireInstance(instance.id))
          } catch (error) {
            log(`control: 实例 ${instance.id} 回滚失败：${redact(String(error?.message ?? error))}`)
          }
          const restored = await startInstance(ctx, instance.id)
          await record(ctx, 'control.update-failed', { instanceId: instance.id, version, code: 'update-health-check-failed', restored: restored.ok })
          throw failure('update-health-check-failed', restored.ok
            ? '更新后的实例没有通过健康检查，已回滚到旧版本并重新启动。'
            : '更新后的实例没有通过健康检查；已回滚到旧版本，但旧版本也起不来。')
        }
      }
      await record(ctx, 'control.instance-updated', { instanceId: instance.id, version, previous })
      return { instanceId: instance.id, version, previous }
    },
  }
}

/**
 * 起控制面：一个 Unix 套接字（0600，目录 0700），给了 listen 与 tls 再起一个 HTTPS 监听。
 * TCP 监听必须带 TLS：控制面握着管理员令牌与所有实例的启停权，明文监听等于把令牌送给网络上的人。
 * @param {{control: object, registry: object, scheduler: object, jobs: object, backup: object, idle: object,
 *   versions: object, verifier: {verify: Function}|null, adminToken?: string, audit: {write: Function},
 *   now?: () => number, log?: (line: string) => void, tls?: {cert: string, key: string}|null,
 *   listen?: {host: string, port: number}|null}} options
 * @returns {Promise<{close: () => Promise<void>, socketPath: string, address: {host: string, port: number}|null}>}
 */
export async function createControlServer({ control, registry, scheduler, jobs, backup, idle, versions, verifier = null, adminToken = null, audit, now = () => Date.now(), log = () => {}, tls = null, listen = null }) {
  if (control === null || typeof control !== 'object' || typeof control.socketPath !== 'string' || control.socketPath.length === 0) {
    throw failure('invalid-config', 'control.socketPath 必须是非空字符串')
  }
  const ctx = {
    control, registry, scheduler, jobs, backup, idle, versions, verifier, audit, now, log,
    limiter: createRateLimiter({ perMinute: RATE_PER_MINUTE, burst: RATE_BURST, now }),
    // 管理员令牌先摘要成定长：之后每次比较都是两条摘要的常时间比较。
    adminDigest: typeof adminToken === 'string' && adminToken.length > 0 ? digest(adminToken) : null,
    serial: createKeyedSerial(),
  }
  const handler = (req, res) => {
    handle(ctx, req, res).catch(error => {
      if (res.writableEnded) return
      const mapped = toControlError(error)
      if (mapped.status >= 500) log(`control: ${req.method} ${req.url} 失败：${redact(String(error?.message ?? error))}`)
      if (res.headersSent) { res.destroy(); return }
      sendError(res, mapped)
    })
  }

  // TCP 监听的参数在动套接字之前就核一遍：配置不对时什么都不留下。
  let tcpOptions = null
  if (listen !== null && listen !== undefined) {
    const { host, port } = listen
    if (typeof host !== 'string' || host.length === 0 || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw failure('invalid-config', 'listen 必须是 { host, port }')
    }
    if (tls === null || tls === undefined || typeof tls.cert !== 'string' || typeof tls.key !== 'string') {
      throw failure('insecure-listener', 'TCP 监听必须配置 tls（证书与私钥）；控制面握着管理员令牌，不能明文监听。')
    }
    tcpOptions = { cert: await readFile(tls.cert), key: await readFile(tls.key) }
  }

  const socketPath = control.socketPath
  await ensurePrivateDir(path.dirname(socketPath))
  // 上次异常退出留下的套接字文件会让 listen 直接 EADDRINUSE：先清掉。
  await rm(socketPath, { force: true }).catch(() => {})

  const unix = http.createServer(handler)
  const servers = [unix]
  let address = null
  let tcp = null
  if (tcpOptions !== null) {
    tcp = https.createServer(tcpOptions, handler)
    servers.push(tcp)
  }
  try {
    await listenServer(unix, { path: socketPath })
    if (tcp !== null) await listenServer(tcp, listen)
  } catch (error) {
    await Promise.all(servers.map(closeServer))
    await rm(socketPath, { force: true }).catch(() => {})
    throw error
  }
  await chmod(socketPath, 0o600)
  if (tcp !== null) {
    const bound = tcp.address()
    address = typeof bound === 'object' && bound !== null ? { host: bound.address, port: bound.port } : { host: listen.host, port: listen.port }
  }

  return {
    socketPath,
    address,
    close: async () => {
      await Promise.all(servers.map(closeServer))
      await rm(socketPath, { force: true }).catch(() => {})
    },
  }
}
