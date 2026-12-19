// TokenWorks Runtime API 的无依赖客户端（Node ≥ 20，只用内置模块，不引第三方包）。
//
// 用法：
//   import { createClient, RuntimeApiError } from './tokenworks-runtime.mjs'
//   const client = createClient({ socketPath: '/…/api.sock', token })      // 或 { baseURL: 'http://127.0.0.1:3081', token }
//   const { run, created } = await client.runs.create({ workspace, input: { text }, preset, permissionMode, model, idempotencyKey })
//   for await (const event of client.runs.events(run.id, { since: 0, signal })) { /* {seq, at, runId, type, data} */ }
//
// 约定：
// - 传输只有两种：Unix 套接字（socketPath，请求行写成 http://localhost/runtime/v1/…）与 http(s) 的 baseURL。
// - 每个请求都带 `Authorization: Bearer <token>` 与 `accept: application/json`（SSE 与产物下载另有声明）。
// - 非 2xx 一律抛 RuntimeApiError：code/message/retryable/details 取自 `{ok:false,error:{…}}`，
//   响应体不是这个形状时退回 `http-<status>`；网络层失败抛 code `network`（retryable）。
// - 令牌永远不进错误信息：服务端回显的文本会被涂掉。
// - SSE 按规范解析：跨块折行、多行 data、注释行（心跳）、id/event 字段都处理，遇到 `event: end` 结束迭代；
//   signal 在流中途触发时结束迭代（不抛错）并断开连接。
// - downloadArtifact 边流边算 sha256，与 `x-artifact-sha256` 不一致时抛 `artifact-digest-mismatch`
//   （此时文件已经落盘，调用方应按不可信处理）。
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { Readable, Transform, Writable, pipeline } from 'node:stream'

const API_PREFIX = '/runtime/v1'

/** Runtime API 的错误：code 供机器分支，message 给人看。 */
export class RuntimeApiError extends Error {
  constructor(message, { code, status = null, retryable = false, details = null } = {}) {
    super(message)
    this.name = 'RuntimeApiError'
    this.code = code
    this.status = status
    this.retryable = retryable
    this.details = details
  }
}

/**
 * @param {{baseURL?: string, socketPath?: string, token: string, fetchImpl?: Function}} options
 *   baseURL 与 socketPath 二选一；fetchImpl 给定时用它代替 node:http（只支持 http(s)，套接字要靠实现方自己支持）。
 */
export function createClient({ baseURL, socketPath, token, fetchImpl } = {}) {
  if (!baseURL && !socketPath) throw new TypeError('createClient 需要 baseURL 或 socketPath')
  if (baseURL && socketPath) throw new TypeError('createClient 的 baseURL 与 socketPath 只能给一个')
  if (typeof token !== 'string' || token === '') throw new TypeError('createClient 需要 token')

  let origin = 'http://localhost'
  let prefix = ''
  if (baseURL) {
    const url = new URL(baseURL)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new TypeError('baseURL 只支持 http 与 https')
    origin = url.origin
    prefix = url.pathname.replace(/\/+$/, '')
  }

  const scrub = text => {
    const value = String(text ?? '')
    return value.includes(token) ? value.split(token).join('***') : value
  }
  const apiError = (message, options) => new RuntimeApiError(scrub(message), options)
  const networkError = error => apiError(`连接 Runtime API 失败：${error?.message ?? error}`, { code: 'network', retryable: true })
  const abortedError = () => apiError('请求已取消', { code: 'aborted', retryable: false })
  const retryableStatus = status => status === 429 || status >= 500

  function open(method, path, { headers = {}, body, signal } = {}) {
    const target = `${origin}${prefix}${API_PREFIX}${path}`
    const allHeaders = { Authorization: `Bearer ${token}`, accept: 'application/json', ...headers }
    let payload
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body), 'utf8')
      allHeaders['content-type'] = 'application/json'
      allHeaders['content-length'] = String(payload.byteLength)
    }
    if (signal?.aborted) return Promise.reject(abortedError())
    return fetchImpl
      ? openWithFetch(fetchImpl, method, target, allHeaders, payload, signal)
      : openWithNode(method, target, allHeaders, payload, signal)
  }

  function openWithNode(method, target, headers, payload, signal) {
    return new Promise((resolve, reject) => {
      const url = new URL(target)
      const options = { method, headers, path: `${url.pathname}${url.search}` }
      if (socketPath) options.socketPath = socketPath
      else {
        options.protocol = url.protocol
        options.hostname = url.hostname
        options.port = url.port
      }
      const transport = url.protocol === 'https:' ? https : http
      const request = transport.request(options, response => {
        resolve({ status: response.statusCode ?? 0, headers: name => response.headers[String(name).toLowerCase()] ?? null, body: response })
      })
      request.on('error', error => {
        reject(signal?.aborted ? abortedError() : networkError(error))
      })
      if (signal) {
        const onAbort = () => request.destroy(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }))
        signal.addEventListener('abort', onAbort, { once: true })
        request.on('close', () => signal.removeEventListener('abort', onAbort))
      }
      if (payload) request.write(payload)
      request.end()
    })
  }

  async function openWithFetch(impl, method, target, headers, payload, signal) {
    // content-length 由实现自己按 body 算，写死会被 fetch 拒掉。
    const { 'content-length': _length, ...rest } = headers
    let response
    try {
      response = await impl(target, { method, headers: rest, ...(payload ? { body: payload } : {}), signal })
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw abortedError()
      throw networkError(error)
    }
    return {
      status: response.status,
      headers: name => response.headers?.get?.(String(name)) ?? null,
      body: response.body ? Readable.fromWeb(response.body) : Readable.from([]),
    }
  }

  async function readAll(body) {
    const chunks = []
    try {
      for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    } catch (error) {
      throw networkError(error)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  /** 非 2xx 响应 → RuntimeApiError；响应体不是 `{ok:false,error:{…}}` 时退回 `http-<status>`。 */
  async function errorFrom(response) {
    const text = await readAll(response.body)
    let payload = null
    try { payload = JSON.parse(text) } catch { /* 不是 JSON，按通用形状处理。 */ }
    const error = payload && payload.ok === false && payload.error && typeof payload.error === 'object' ? payload.error : null
    const status = response.status
    if (error) {
      return apiError(error.message ?? `HTTP ${status}`, {
        code: String(error.code ?? `http-${status}`),
        status,
        retryable: typeof error.retryable === 'boolean' ? error.retryable : retryableStatus(status),
        details: error.details ?? null,
      })
    }
    const snippet = text.trim().slice(0, 200)
    return apiError(snippet ? `HTTP ${status}：${snippet}` : `HTTP ${status}`, {
      code: `http-${status}`,
      status,
      retryable: retryableStatus(status),
    })
  }

  const isOk = status => status >= 200 && status < 300

  /** 发一个 JSON 请求并校验响应体是 JSON 对象。 */
  async function json(method, path, options) {
    const response = await open(method, path, options)
    if (!isOk(response.status)) throw await errorFrom(response)
    const text = await readAll(response.body)
    let payload
    try { payload = JSON.parse(text) } catch {
      throw apiError('响应不是 JSON', { code: 'invalid-response', status: response.status })
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw apiError('响应不是 JSON 对象', { code: 'invalid-response', status: response.status })
    }
    return { status: response.status, payload }
  }

  /** to 的校验同步抛（参数写错不该等到请求发出去才知道）。 */
  function downloadArtifact(id, artifactId, { to } = {}) {
    if (typeof to !== 'string' && !(to instanceof Writable)) {
      throw new TypeError('downloadArtifact 需要 to（文件路径或 Writable）')
    }
    return streamArtifact(id, artifactId, to)
  }

  async function streamArtifact(id, artifactId, to) {
    const response = await open('GET', `/runs/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}`, {
      headers: { accept: 'application/octet-stream' },
    })
    if (!isOk(response.status)) throw await errorFrom(response)
    const expected = String(response.headers('x-artifact-sha256') ?? '').trim().toLowerCase() || null
    const hash = createHash('sha256')
    let bytes = 0
    let sourceFailed = false
    response.body.once('error', () => { sourceFailed = true })
    const tap = new Transform({
      transform(chunk, _encoding, done) {
        hash.update(chunk)
        bytes += chunk.length
        done(null, chunk)
      },
    })
    const destination = typeof to === 'string' ? createWriteStream(to) : to
    try {
      await new Promise((resolve, reject) => {
        pipeline(response.body, tap, destination, error => (error ? reject(error) : resolve()))
      })
    } catch (error) {
      // 源流断在中途算网络失败；写目的地失败（权限、磁盘）原样抛出，那不是 API 的问题。
      if (sourceFailed) throw networkError(error)
      throw error
    }
    const sha256 = hash.digest('hex')
    if (expected && expected !== sha256) {
      throw apiError('产物摘要与 x-artifact-sha256 不一致', {
        code: 'artifact-digest-mismatch',
        status: response.status,
        details: { expected, actual: sha256 },
      })
    }
    return { bytes, sha256 }
  }

  async function* events(id, { since = 0, signal } = {}) {
    const response = await open('GET', `/runs/${encodeURIComponent(id)}/events${query({ since })}`, {
      headers: { accept: 'text/event-stream' },
      signal,
    })
    if (!isOk(response.status)) throw await errorFrom(response)
    try {
      yield* sseEvents(response.body, signal)
    } finally {
      response.body.destroy()
    }
  }

  async function* sseEvents(body, signal) {
    const decoder = new TextDecoder('utf-8')
    const parser = createSseParser()
    let buffer = ''
    try {
      for await (const chunk of body) {
        buffer += decoder.decode(chunk, { stream: true })
        let index
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index)
          buffer = buffer.slice(index + 1)
          const event = parser.line(line)
          if (event === null) continue
          if (event.event === 'end') return
          let value
          try { value = JSON.parse(event.data) } catch {
            throw apiError('SSE 事件不是 JSON', { code: 'invalid-event' })
          }
          yield value
        }
      }
    } catch (error) {
      if (error instanceof RuntimeApiError) throw error
      // 取消是调用方的决定：结束迭代而不是抛错；其余读失败才算网络问题。
      if (signal?.aborted) return
      throw networkError(error)
    }
  }

  return {
    async health() {
      const { payload } = await json('GET', '/health')
      return payload
    },
    runs: {
      async create({ workspace, input, preset, permissionMode, model, idempotencyKey } = {}) {
        const body = { workspace, input }
        if (preset !== undefined) body.preset = preset
        if (permissionMode !== undefined) body.permissionMode = permissionMode
        if (model !== undefined) body.model = model
        if (idempotencyKey !== undefined) body.idempotencyKey = idempotencyKey
        const headers = idempotencyKey === undefined ? {} : { 'Idempotency-Key': String(idempotencyKey) }
        const { status, payload } = await json('POST', '/runs', { body, headers })
        return { run: payload.run, created: status === 201 }
      },
      async get(id) {
        const { payload } = await json('GET', `/runs/${encodeURIComponent(id)}`)
        return { run: payload.run }
      },
      async list({ status, limit, cursor } = {}) {
        const { payload } = await json('GET', `/runs${query({ status, limit, cursor })}`)
        return { runs: payload.runs ?? [], nextCursor: payload.nextCursor ?? null }
      },
      async cancel(id) {
        const { payload } = await json('POST', `/runs/${encodeURIComponent(id)}/cancel`)
        return { run: payload.run }
      },
      async artifacts(id) {
        const { payload } = await json('GET', `/runs/${encodeURIComponent(id)}/artifacts`)
        return { artifacts: payload.artifacts ?? [] }
      },
      downloadArtifact,
      events,
      async eventsPage(id, { since, limit } = {}) {
        const { payload } = await json('GET', `/runs/${encodeURIComponent(id)}/events${query({ since, limit })}`, {
          headers: { accept: 'application/json' },
        })
        return {
          events: payload.events ?? [],
          nextSince: payload.nextSince ?? null,
          finished: payload.finished === true,
        }
      },
      async approvals(id) {
        const { payload } = await json('GET', `/runs/${encodeURIComponent(id)}/approvals`)
        return { approvals: payload.approvals ?? [] }
      },
      async answerApproval(id, { approvalId, decision, passphrase } = {}) {
        const body = { approvalId, decision }
        if (passphrase !== undefined) body.passphrase = passphrase
        const { payload } = await json('POST', `/runs/${encodeURIComponent(id)}/approvals`, { body })
        return { approvalId: payload.approvalId ?? approvalId, outcome: payload.outcome ?? null }
      },
    },
  }
}

function query(params) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

/**
 * SSE 行解析器（WHATWG 事件流）：注释行忽略，`data:` 多行以换行拼接，空行才派发；
 * 流在事件中途结束时残留的数据按规范丢弃。
 */
function createSseParser() {
  let name = ''
  let id = null
  let data = []
  return {
    line(raw) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
      if (line === '') {
        if (data.length === 0) {
          name = ''
          id = null
          return null
        }
        const event = { id, event: name || 'message', data: data.join('\n') }
        name = ''
        id = null
        data = []
        return event
      }
      if (line.startsWith(':')) return null
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      let value = colon === -1 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') name = value
      else if (field === 'data') data.push(value)
      else if (field === 'id' && !value.includes('\0')) id = value
      return null
    },
  }
}
