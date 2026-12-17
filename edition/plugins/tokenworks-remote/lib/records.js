// 两份小记录：请求标识的幂等（MOBILE-BRIDGE.md §6.4）和本地审计日志（§9.8）。
import { appendFile, mkdir, readdir, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { CompanionError, sha256, stableStringify } from './util.js'
import { writeAtomic } from './store.js'

const DAY = 24 * 60 * 60 * 1000

/**
 * requestId → {fingerprint, result, state}，保留 24 小时，持久化：插件重启后手机重发也认得。
 * sessions.create 在调用 DSH 之前先写「正在建」，避免中途重启时重复建会话。
 */
export class RequestLedger {
  #file
  #entries = new Map()
  #writing = Promise.resolve()

  constructor(directory, { now = Date.now } = {}) {
    this.#file = directory ? path.join(directory, 'requests.json') : undefined
    this.now = now
    if (this.#file) {
      try {
        const record = JSON.parse(readFileSync(this.#file, 'utf8'))
        for (const entry of record.entries ?? []) this.#entries.set(entry.requestId, entry)
      } catch { /* 没有或坏了：从空开始 */ }
    }
  }

  static fingerprint(method, params, body) {
    return sha256(stableStringify({ method, params, body: body?.length ? sha256(body).toString('base64url') : '' })).toString('base64url')
  }

  #prune() {
    const cutoff = this.now() - DAY
    for (const [id, entry] of this.#entries) if (entry.at < cutoff) this.#entries.delete(id)
  }

  async #save() {
    if (!this.#file) return
    const text = `${JSON.stringify({ version: 1, entries: [...this.#entries.values()].map(({ running, ...entry }) => entry) })}\n`
    this.#writing = this.#writing.then(() => writeAtomic(this.#file, text), () => writeAtomic(this.#file, text))
    await this.#writing
  }

  /**
   * 同一个 requestId：内容相同返回第一次的结果；内容不同回 conflict；还在执行中的回 rate-limited 让手机稍后重发。
   * @returns {Promise<any>}
   */
  async run(requestId, fingerprint, operation) {
    this.#prune()
    const existing = this.#entries.get(requestId)
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new CompanionError('conflict', 'requestId was already used with different content')
      if (existing.state === 'done') return structuredClone(existing.result)
      if (existing.running) throw new CompanionError('rate-limited', 'The same request is still running', { retryable: true, details: { retryAfterMs: 1000 } })
      // 上次执行到一半（出错或插件重启过）：带着已记下的中间状态（建好的 sessionId、预设是否已设好）接着做，没做完的步骤重做。DSH 的 prompt 按 requestId 幂等。
    }
    const entry = existing ?? { requestId, fingerprint, at: this.now(), state: 'started' }
    entry.running = true
    this.#entries.set(requestId, entry)
    await this.#save()
    try {
      const result = await operation(entry)
      entry.state = 'done'
      entry.running = false
      entry.result = result
      await this.#save()
      return structuredClone(result)
    } catch (error) {
      entry.running = false
      if (entry.sessionId) { await this.#save().catch(() => undefined); throw error }
      this.#entries.delete(requestId)
      await this.#save().catch(() => undefined)
      throw error
    }
  }

  /** sessions.create 的中间状态：建好会话后先记下 sessionId，设好预设后记下 presetApplied，再发第一条消息。 */
  async note(entry, fields) {
    let changed = false
    for (const [key, value] of Object.entries(fields)) {
      if (entry[key] !== value) { entry[key] = value; changed = true }
    }
    if (changed) await this.#save()
  }

  get(requestId) { return this.#entries.get(requestId) }
}

/**
 * 本地审计日志：一行一条 JSON，只记标识和时间，不记任何内容。按天一个文件，权限 0600，保留 180 天。
 * 写不进去不影响功能，由调用方在设置页提示。
 */
const PHONE_ACTIVITY = new Set(['phone-connect', 'phone-disconnect', 'phone-create', 'phone-prompt', 'phone-cancel', 'phone-approval', 'phone-approval-refused', 'phone-question'])

export class AuditLog {
  #directory
  #now
  failed = false

  constructor(directory, { now = () => new Date() } = {}) {
    this.#directory = directory ? path.join(directory, 'audit') : undefined
    this.#now = now
  }

  async write(event, fields = {}) {
    if (!this.#directory) return
    const time = this.#now()
    const line = `${JSON.stringify({ time: time.toISOString(), event, ...fields })}\n`
    try {
      await mkdir(this.#directory, { recursive: true, mode: 0o700 })
      await appendFile(path.join(this.#directory, `${time.toISOString().slice(0, 10)}.jsonl`), line, { mode: 0o600 })
      this.failed = false
    } catch {
      this.failed = true
    }
  }

  async prune(days = 180) {
    if (!this.#directory) return
    const cutoff = new Date(this.#now().getTime() - days * DAY).toISOString().slice(0, 10)
    let names = []
    try { names = await readdir(this.#directory) } catch { return }
    for (const name of names) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name.slice(0, 10) < cutoff) await rm(path.join(this.#directory, name), { force: true })
  }

  /**
   * 设置页的「最近操作」（remote-trust.md §4.4，评审中 4）：每台手机最近的连接、发消息、审批、回答提问等记录，新的在前。
   * 只有标识、时间和结果，不含消息内容。
   */
  async activityByDevice({ perDevice = 10, days = 7 } = {}) {
    if (!this.#directory) return {}
    let names = []
    try { names = (await readdir(this.#directory)).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort().slice(-days) } catch { return {} }
    const result = {}
    for (const name of names.reverse()) {
      let text = ''
      try { text = readFileSync(path.join(this.#directory, name), 'utf8') } catch { continue }
      const lines = text.split('\n').filter(Boolean).reverse()
      for (const line of lines) {
        let entry
        try { entry = JSON.parse(line) } catch { continue }
        if (!entry.deviceId || !PHONE_ACTIVITY.has(entry.event)) continue
        const list = result[entry.deviceId] ??= []
        if (list.length >= perDevice) continue
        list.push({ time: entry.time, event: entry.event, ...(entry.sessionId ? { sessionId: entry.sessionId } : {}), ...(entry.outcome ? { outcome: entry.outcome } : {}),
          // 审批的工具名和越出沙箱标记（审计 M-2(a)）：设置页把手机批准的越出沙箱申请单独标出来。
          ...(typeof entry.toolName === 'string' && entry.toolName ? { toolName: entry.toolName.slice(0, 64) } : {}),
          ...(entry.escalation === true ? { escalation: true } : {}) })
      }
    }
    return result
  }

  /** 设置页的「最近活动」：每台手机最近一条记录的时间和事件。 */
  async recentByDevice(limitDays = 30) {
    if (!this.#directory) return {}
    const result = {}
    let names = []
    try { names = (await readdir(this.#directory)).filter(name => name.endsWith('.jsonl')).sort().slice(-limitDays) } catch { return result }
    for (const name of names) {
      let text = ''
      try { text = readFileSync(path.join(this.#directory, name), 'utf8') } catch { continue }
      for (const line of text.split('\n')) {
        if (!line) continue
        try {
          const entry = JSON.parse(line)
          if (entry.deviceId) result[entry.deviceId] = { time: entry.time, event: entry.event }
        } catch { /* 跳过坏行 */ }
      }
    }
    return result
  }
}
