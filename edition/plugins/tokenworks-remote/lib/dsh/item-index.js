// 每个会话一份「条目编号索引」（MOBILE-BRIDGE.md §6.3）。只记编号，不记内容：
// - baseSeq：这份索引建立时的起点，所有条目 seq 都在它之上；索引丢了重建，新的起点更大，旧的 sinceSeq 一律回快照。
// - owners：逐字输出的助手消息提交后，「DSH 事件编号 → 条目 id、seq」，保证重连前后同一个 id。
// - requests：手机发的每条消息，「requestId → 设备标识」，跟着会话一直保存（§5.2 的 from，§10 的 wake done）。
// - answerers：在手机上处理掉的审批，「协议审批 id → 设备标识」（approval 条目的 by）。
// - approvals：「DSH 审批 id → 协议审批 id」。协议 id 是收到请求时随机生成的（§7.2），记下来重读日志时才对得上。
// 文件是追加写的 JSON 行，一个会话一个文件；读坏了就当丢失。
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { sha256 } from '../util.js'

const MAX_SAFE_BASE = 2 ** 52

export function newBaseSeq(now = Date.now()) {
  // 毫秒数乘 1000，低于 2^53；同一会话重建索引时一定比旧的大。
  return Math.min(now * 1000, MAX_SAFE_BASE)
}

export class ItemIndex {
  #file
  #streams = new Map()

  constructor(file, { now = Date.now } = {}) {
    this.#file = file
    this.owners = new Map()
    this.requests = new Map()
    this.answerers = new Map()
    this.approvals = new Map()
    this.baseSeq = undefined
    if (file) this.#load()
    if (this.baseSeq === undefined) {
      this.baseSeq = newBaseSeq(now())
      this.#write({ k: 'base', baseSeq: this.baseSeq }, true)
    }
  }

  /** 一个会话的索引文件名：会话 id 的 sha256 前 32 位十六进制。 */
  static fileName(sessionId) {
    return `${sha256(sessionId).toString('hex').slice(0, 32)}.jsonl`
  }

  static forSession(directory, sessionId) {
    if (!directory) return new ItemIndex(undefined)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    return new ItemIndex(path.join(directory, ItemIndex.fileName(sessionId)))
  }

  static remove(directory, sessionId) {
    if (!directory) return
    rmSync(path.join(directory, ItemIndex.fileName(sessionId)), { force: true })
  }

  #load() {
    let text
    try { text = readFileSync(this.#file, 'utf8') } catch { return }
    try {
      for (const line of text.split('\n')) {
        if (!line) continue
        const entry = JSON.parse(line)
        if (entry.k === 'base' && Number.isSafeInteger(entry.baseSeq)) this.baseSeq = entry.baseSeq
        else if (entry.k === 'owner') this.owners.set(entry.e, { id: entry.id, seq: entry.seq })
        else if (entry.k === 'request') this.requests.set(entry.requestId, entry.deviceId)
        else if (entry.k === 'answer') this.answerers.set(entry.approvalId, entry.by)
        else if (entry.k === 'approval' && typeof entry.d === 'string' && typeof entry.id === 'string') this.approvals.set(entry.d, entry.id)
      }
    } catch {
      // 坏了：当作没有索引，重建，起点更大（§6.3「索引是可以丢的」）。
      this.owners.clear()
      this.requests.clear()
      this.answerers.clear()
      this.approvals.clear()
      this.baseSeq = undefined
    }
  }

  #write(entry, truncate = false) {
    if (!this.#file) return
    try {
      if (truncate) rmSync(this.#file, { force: true })
      appendFileSync(this.#file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    } catch {
      // 写不进去只影响重连时能不能给增量，不影响功能。
    }
  }

  ownerOf(dshSeq) { return this.owners.get(dshSeq) }

  claimStream(attemptId, owner) { this.#streams.set(attemptId, owner) }
  dropStream(attemptId) { this.#streams.delete(attemptId) }

  bindEvent(dshSeq, owner) {
    if (this.owners.has(dshSeq)) return
    this.owners.set(dshSeq, owner)
    this.#write({ k: 'owner', e: dshSeq, id: owner.id, seq: owner.seq })
  }

  /** 在调用 DSH 之前写入（§6.3）。 */
  recordRequest(requestId, deviceId) {
    if (this.requests.get(requestId) === deviceId) return
    this.requests.set(requestId, deviceId)
    this.#write({ k: 'request', requestId, deviceId })
  }

  deviceOfRequest(requestId) { return this.requests.get(requestId) }

  recordAnswer(approvalId, by) {
    this.answerers.set(approvalId, by)
    this.#write({ k: 'answer', approvalId, by })
  }

  answererOf(approvalId) { return this.answerers.get(approvalId) }

  bindApproval(dshId, approvalId) {
    if (typeof dshId !== 'string' || this.approvals.has(dshId)) return
    this.approvals.set(dshId, approvalId)
    this.#write({ k: 'approval', d: dshId, id: approvalId })
  }

  approvalIdOf(dshId) { return typeof dshId === 'string' ? this.approvals.get(dshId) : undefined }

  /** 换账号时清掉「哪台手机发的」：这些设备不会再来（§9.6）。 */
  forgetDevices() {
    this.requests.clear()
    this.answerers.clear()
    const owners = [...this.owners]
    this.#write({ k: 'base', baseSeq: this.baseSeq }, true)
    for (const [e, owner] of owners) this.#write({ k: 'owner', e, id: owner.id, seq: owner.seq })
    for (const [d, id] of this.approvals) this.#write({ k: 'approval', d, id })
  }
}
