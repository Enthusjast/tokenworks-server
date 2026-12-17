// 一条连接上的伴侣协议 v1（companion-v1 §2–§3）：握手、能力协商、请求分发、订阅和事件。
// 帧的编解码和校验用 vendor 的 companion-protocol（和三端手机同一份）。
//
// 每个请求独立处理，不互相阻塞；订阅类请求的事件一定在它的响应之后发出（companion-v1 §2）。
import { ProtocolValidationError, decodePlaintextFrame, encodePlaintextFrame, responseOptions } from '../vendor/companion-protocol/index.js'
import { CompanionError, LIMITS, hostPlatform } from './util.js'

export const CAPABILITIES = Object.freeze([
  'workspaces.list', 'sessions.list', 'sessions.search', 'sessions.follow', 'sessions.create',
  'sessions.prompt', 'sessions.cancel', 'approvals', 'questions', 'models.select', 'attachments.image',
])

export const METHOD_CAPABILITIES = Object.freeze({
  'workspaces.list': 'workspaces.list',
  'sessions.list': 'sessions.list', 'sessions.watch': 'sessions.list',
  'sessions.search': 'sessions.search',
  'sessions.open': 'sessions.follow', 'sessions.page': 'sessions.follow',
  'sessions.create': 'sessions.create', 'sessions.prompt': 'sessions.prompt',
  'sessions.cancel': 'sessions.cancel',
  'approvals.watch': 'approvals', 'approvals.answer': 'approvals',
  'questions.watch': 'questions', 'questions.answer': 'questions',
  'models.list': 'models.select', 'sessions.setModel': 'models.select',
  'attachments.put': 'attachments.image', 'attachments.get': 'attachments.image',
})

const decoder = new TextDecoder('utf-8', { fatal: true })

export class CompanionSession {
  #connection
  #host
  #hello = false
  #lastRequestId = 0
  #nextSub = 0
  #subscriptions = new Map()
  #capabilities = new Set()
  #maxHeader
  #maxBody = 0
  closed = false

  /**
   * @param connection SecureConnection（sendFrame / setLimits / deviceId）
   * @param host CompanionHost：方法实现和事件源
   */
  constructor(connection, host) {
    this.#connection = connection
    this.#host = host
    this.#maxHeader = 64 * 1024
  }

  get deviceId() { return this.#connection.deviceId }
  get helloDone() { return this.#hello }

  async receive(header, body) {
    let request
    try {
      const decoded = decodePlaintextFrame(header, body, { direction: 'c2h', maxHeaderBytes: this.#maxHeader, maxAttachmentBytes: LIMITS.maxAttachmentBytes })
      if (decoded.frame.t !== 'req') throw new ProtocolValidationError('only requests are accepted from a device', '$.t')
      request = decoded.frame
    } catch (error) {
      // 非法帧：hello 之前直接断开；之后能读出 id 就回 bad-request，不影响同一连接上的其他请求（companion-v1 §8）。
      const id = requestIdOf(header)
      if (!this.#hello || id === undefined) throw Object.assign(error instanceof Error ? error : new Error('bad frame'), { closeCode: 4400 })
      this.#sendError(id, undefined, new CompanionError('bad-request', 'Invalid request'))
      return
    }
    if (request.id <= this.#lastRequestId) {
      this.#sendError(request.id, request.method, new CompanionError('bad-request', 'Request ids must be strictly increasing'))
      return
    }
    this.#lastRequestId = request.id
    if (!this.#hello && request.method !== 'hello') {
      this.#sendError(request.id, request.method, new CompanionError('bad-request', 'hello must be the first request'))
      return
    }
    if (request.method === 'hello') {
      await this.#handle(request, () => this.#helloResult(request.params))
      return
    }
    // 其余请求并发处理，互不等待。
    void this.#handle(request, () => this.#dispatch(request, body))
  }

  async #handle(request, run) {
    try {
      const outcome = await run()
      if (this.closed) return
      const { result, body, after } = outcome ?? { result: {} }
      this.#sendSuccess(request, result, body)
      after?.()
    } catch (error) {
      if (this.closed) return
      if (error instanceof CompanionError) this.#sendError(request.id, request.method, error)
      else if (error instanceof ProtocolValidationError) this.#sendError(request.id, request.method, new CompanionError('bad-request', error.message))
      else {
        this.#host.log?.('warn', `companion ${request.method} failed: ${error?.message ?? error}`)
        this.#sendError(request.id, request.method, new CompanionError('internal', 'Internal error', { retryable: true }))
      }
    }
  }

  #helloResult(params) {
    if (this.#hello) throw new CompanionError('bad-request', 'hello was already completed')
    if (!params.supportedMajors.includes(1)) {
      const highest = Math.max(...params.supportedMajors)
      throw new CompanionError('version-unsupported', 'No common companion protocol major version', {
        // 手机只会更新的大版本：电脑该升级；只会更旧的：手机该升级（companion-v1 §3）。
        details: { hostMajors: [1], upgrade: highest > 1 ? 'host' : 'client' },
      })
    }
    const requested = new Set(params.capabilities)
    this.#capabilities = new Set(CAPABILITIES.filter(capability => requested.has(capability)))
    const result = {
      major: 1, minor: 0,
      host: { name: this.#host.hostName(), productVersion: this.#host.productVersion(), platform: hostPlatform() },
      capabilities: [...this.#capabilities], limits: { ...LIMITS }, time: Date.now(),
    }
    return {
      result,
      after: () => {
        this.#hello = true
        this.#maxHeader = LIMITS.maxFrameBytes
        this.#maxBody = LIMITS.maxAttachmentBytes
        this.#connection.setLimits(this.#maxHeader, this.#maxBody)
        this.#host.helloCompleted?.(this, params)
      },
    }
  }

  async #dispatch(request, body) {
    if (request.method === 'ping') return { result: { time: Date.now() } }
    if (request.method === 'unsubscribe') {
      this.unsubscribe(request.params?.sub)
      return { result: {} }
    }
    const capability = METHOD_CAPABILITIES[request.method]
    if (!capability || !this.#capabilities.has(capability)) throw new CompanionError('not-supported', `Method is not negotiated: ${request.method}`)
    return this.#host.execute(request.method, request.params ?? {}, body, this)
  }

  /**
   * 建一个订阅。事件先排队，直到 `start()`（在响应发出之后调用）才开始发送，保证事件不早于响应。
   * @returns {{sub: number, publish: (event: string, data: object) => void, start: () => void}}
   */
  subscribe(method, { sessionId, onClose } = {}) {
    const sub = ++this.#nextSub
    const pending = []
    const entry = { method, sessionId, started: false, onClose }
    entry.publish = (event, data) => {
      if (this.closed || !this.#subscriptions.has(sub)) return
      if (!entry.started) { pending.push([event, data]); return }
      this.#sendEvent(sub, event, data)
      if (event === 'sub.end') this.#drop(sub)
    }
    entry.start = () => {
      entry.started = true
      for (const [event, data] of pending.splice(0)) entry.publish(event, data)
    }
    this.#subscriptions.set(sub, entry)
    return { sub, publish: entry.publish, start: entry.start }
  }

  subscriptions(method) { return [...this.#subscriptions.values()].filter(entry => entry.method === method) }

  unsubscribe(sub) { this.#drop(sub) }

  #drop(sub) {
    const entry = this.#subscriptions.get(sub)
    if (!entry) return
    this.#subscriptions.delete(sub)
    try { entry.onClose?.() } catch { /* 清理失败不影响其他订阅 */ }
  }

  /** 电脑主动结束订阅（companion-v1 §2）。 */
  endAll(reason) {
    for (const [sub, entry] of [...this.#subscriptions]) {
      if (entry.started) this.#sendEvent(sub, 'sub.end', { reason })
      this.#drop(sub)
    }
  }

  close() {
    this.closed = true
    for (const sub of [...this.#subscriptions.keys()]) this.#drop(sub)
  }

  #limits() { return { header: this.#maxHeader, body: this.#maxBody } }

  #sendEvent(sub, event, data) {
    try {
      const encoded = encodePlaintextFrame({ t: 'evt', sub, event, data }, new Uint8Array(), { direction: 'h2c' })
      this.#connection.sendFrame(JSON.parse(decoder.decode(encoded.header)), encoded.body, this.#limits())
    } catch (error) {
      this.#host.log?.('warn', `dropping invalid ${event} event: ${error?.message ?? error}`)
    }
  }

  #sendSuccess(request, result, body = new Uint8Array()) {
    const response = { t: 'res', id: request.id, ok: true, result }
    const encoded = encodePlaintextFrame(response, body, responseOptions(request.method, { direction: 'h2c', maxAttachmentBytes: LIMITS.maxAttachmentBytes }))
    this.#connection.sendFrame(response, encoded.body, this.#limits())
  }

  #sendError(id, method, error) {
    const response = {
      t: 'res', id, ok: false,
      error: {
        code: error.code ?? 'internal', message: error.message,
        ...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    }
    try { this.#connection.sendFrame(response, new Uint8Array(), this.#limits()) } catch { /* 连接已断开 */ }
  }
}

function requestIdOf(header) {
  try {
    const value = JSON.parse(decoder.decode(header))
    return Number.isSafeInteger(value?.id) && value.id > 0 ? value.id : undefined
  } catch { return undefined }
}
