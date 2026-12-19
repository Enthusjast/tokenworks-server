// 统一确认中心（计划 §10.4）：把「等机主处理」的事（手机接入、owner 口令确认、审批）合成一张带序号的清单，
// 并把变化记成一段带单调序号的环形事件日志。CLI 用序号确认，不用复制长 id；WebUI 用同一份清单。
import { truncateBytes } from './util.js'
import { isPrivileged } from './dsh/approvals.js'

/** 事件环的长度：只给 CLI 的 watch 用，超过这个量的旧事件不保留。 */
const RING_SIZE = 512
/** owner 确认的说明最多 2 KiB。 */
const DETAIL_BYTES = 2 * 1024

const failure = (code, message, details) => Object.assign(new Error(message), { code, ...(details ? { details } : {}) })

/**
 * 在电脑上回答一条审批（CLI、确认中心走这里）。提权审批要 owner 口令（计划 §10.5）：
 * 没带口令是 owner-passphrase-required，口令不对是 confirm-rejected，锁定期间是 confirm-locked。
 * 拒绝不需要口令。id 不存在或已经结束是 gateway/bad-request。
 */
export async function answerApprovalOnComputer({ broker, ownerConfirmation }, id, decision, passphrase) {
  if (decision !== 'allow-once' && decision !== 'reject') {
    throw failure('gateway/bad-request', 'decision 只能是 allow-once 或 reject / decision must be allow-once or reject')
  }
  const record = broker.approvalRecord(id)
  if (!record || record.state !== 'pending') throw failure('gateway/bad-request', '这条审批已经结束 / The approval has already been resolved')
  if (decision === 'allow-once' && isPrivileged(record)) {
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
      throw failure('owner-passphrase-required', '提权审批要带 owner 口令 / This approval needs the owner passphrase')
    }
    await ownerConfirmation.verify(passphrase)
  }
  let outcome
  try { outcome = broker.answerApproval(id, decision, undefined, { by: { kind: 'cli' }, ownerConfirmed: true }).outcome }
  catch (error) {
    // 校验口令那一步是异步的：等它的这段时间里桌面或手机可能已经答了。
    if (error?.code === 'already-resolved' || error?.code === 'not-found') throw failure('gateway/bad-request', '这条审批已经结束 / The approval has already been resolved')
    throw error
  }
  return { ok: true, id, outcome }
}

export class ConfirmationCenter {
  #remote
  #broker
  #ownerConfirmation
  #channel
  #secretBox
  #configuration
  #now
  #log
  #events = []
  #seq = 0
  /** 上一条手机接入请求：结束时（'enrollment' 事件带 undefined）才知道是哪台手机。 */
  #enrollment = null

  /**
   * @param {{remote: object, broker: object, ownerConfirmation: object, channel: () => string | undefined,
   *   secretBox: object, configuration: () => Promise<boolean | null>, now?: () => number, log?: Function}} options
   */
  constructor({ remote, broker, ownerConfirmation, channel, secretBox, configuration, now = Date.now, log }) {
    this.#remote = remote
    this.#broker = broker
    this.#ownerConfirmation = ownerConfirmation
    this.#channel = channel
    this.#secretBox = secretBox
    this.#configuration = configuration
    this.#now = now
    this.#log = log
    remote.on('status', status => this.push('remote.status', { state: status?.state, ...(status?.reason ? { reason: status.reason } : {}) }))
    remote.on('enrollment', request => {
      if (request) {
        this.#enrollment = { deviceId: request.deviceId, name: request.name, platform: request.platform }
        this.push('device.join-requested', { ...this.#enrollment })
      } else if (this.#enrollment) {
        this.push('device.join-resolved', { ...this.#enrollment })
        this.#enrollment = null
      }
    })
    // 已信任的手机变了（移除、换账号）：归到 remote.status，类型不超出约定的集合。
    remote.on('devices', () => this.push('remote.status', { state: remote.status?.state, devices: remote.devices?.list?.().length ?? 0 }))
  }

  /** 记一条事件：单调序号，环形保留最近 RING_SIZE 条。 */
  push(type, fields = {}) {
    const event = { seq: ++this.#seq, at: new Date(this.#now()).toISOString(), type, ...fields }
    this.#events.push(event)
    if (this.#events.length > RING_SIZE) this.#events.splice(0, this.#events.length - RING_SIZE)
    return event
  }

  /** OwnerConfirmation 的 onChange（requested / confirmed / rejected / cancelled / expired / failed）。 */
  recordOwnerConfirmation(change) {
    const entry = change?.entry
    this.push(`owner-confirm.${change?.type}`, { id: entry?.id ?? null, kind: entry?.kind ?? null })
  }

  /** ApprovalBroker 的 onChange（approval.add / approval.resolved / question.add / question.resolved）。 */
  recordBrokerChange(change) {
    const record = change?.record
    if (!record) return
    if (change.type === 'approval.add') this.push('approval.added', { id: record.id, sessionId: record.sessionId, toolName: record.toolName, privileged: isPrivileged(record) })
    else if (change.type === 'approval.resolved') this.push('approval.resolved', { id: record.id, outcome: record.state, by: record.by ?? null })
    else if (change.type === 'question.add') this.push('question.added', { id: record.id, sessionId: record.sessionId })
    else if (change.type === 'question.resolved') this.push('question.resolved', { id: record.id, by: record.by ?? null })
  }

  /** 还能处理的事项，按创建时间、再按 id 排序，序号从 1 开始。 */
  #items() {
    const items = []
    const enrollment = this.#remote.enrollmentRequest?.() ?? null
    if (enrollment) {
      items.push({
        type: 'enrollment', id: enrollment.deviceId, kind: 'enrollment', title: enrollment.name ?? '',
        detail: `平台：${enrollment.platform ?? ''} · 核对码：${enrollment.code ?? ''}`,
        state: 'pending', at: enrollment.startedAt ?? this.#now(), createdAt: new Date(enrollment.startedAt ?? this.#now()).toISOString(),
        expiresAt: enrollment.expiresAt ? new Date(enrollment.expiresAt).toISOString() : null, requiresPassphrase: true, source: null,
      })
    }
    for (const entry of this.#ownerConfirmation.list()) {
      if (entry.state !== 'pending') continue
      items.push({
        type: 'owner-confirm', id: entry.id, kind: entry.kind, title: entry.kind,
        detail: truncateBytes(JSON.stringify(entry.data ?? {}), DETAIL_BYTES).text,
        state: 'pending', at: Date.parse(entry.createdAt), createdAt: entry.createdAt, expiresAt: entry.expiresAt,
        requiresPassphrase: true, source: null,
      })
    }
    for (const record of this.#broker.pendingRecords()) {
      items.push({
        type: 'approval', id: record.id, kind: record.toolName || 'tool', title: record.title ?? '',
        detail: record.detail?.text ?? null, state: 'pending', at: record.createdAt, createdAt: new Date(record.createdAt).toISOString(),
        expiresAt: null, requiresPassphrase: isPrivileged(record), source: record.sessionId ?? null,
      })
    }
    items.sort((left, right) => left.at - right.at || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    return items.map(({ at, ...item }, index) => ({ index: index + 1, ...item }))
  }

  pending() { return { items: this.#items(), generatedAt: new Date(this.#now()).toISOString() } }

  #resolve(index) {
    const item = this.#items().find(entry => entry.index === index)
    if (!item) throw failure('gateway/bad-request', `没有第 ${index} 项待确认 / There is no pending item #${index}`)
    return item
  }

  async confirmPending(index, passphrase) {
    const item = this.#resolve(index)
    if (item.type === 'owner-confirm') {
      const result = await this.#ownerConfirmation.confirm(item.id, passphrase)
      return { ok: true, type: item.type, id: item.id, kind: item.kind, outcome: result.state }
    }
    if (item.type === 'enrollment') {
      // 信任新手机要有 owner 口令（§10.2），但不再额外挂一条确认：口令校验过就直接放行。
      await this.#ownerConfirmation.verify(passphrase)
      if (!this.#remote.decideEnrollment(item.id, true)) throw failure('gateway/bad-request', '这次请求已经结束 / The request has ended')
      return { ok: true, type: item.type, id: item.id, kind: item.kind, outcome: 'allowed' }
    }
    const result = await answerApprovalOnComputer({ broker: this.#broker, ownerConfirmation: this.#ownerConfirmation }, item.id, 'allow-once', passphrase)
    return { ok: true, type: item.type, id: item.id, kind: item.kind, outcome: result.outcome }
  }

  async cancelPending(index) {
    const item = this.#resolve(index)
    if (item.type === 'owner-confirm') {
      const result = this.#ownerConfirmation.cancel(item.id)
      return { ok: true, type: item.type, id: item.id, outcome: result.state }
    }
    if (item.type === 'enrollment') {
      if (!this.#remote.decideEnrollment(item.id, false)) throw failure('gateway/bad-request', '这次请求已经结束 / The request has ended')
      return { ok: true, type: item.type, id: item.id, outcome: 'declined' }
    }
    const result = await answerApprovalOnComputer({ broker: this.#broker, ownerConfirmation: this.#ownerConfirmation }, item.id, 'reject')
    return { ok: true, type: item.type, id: item.id, outcome: result.outcome }
  }

  /** since 省略时只给「当前序号之后」的事件，也就是空列表；调用方先拿 seq，再按 seq 增量取。 */
  async events(since) {
    const from = Number.isInteger(since) && since >= 0 ? since : this.#seq
    return {
      seq: this.#seq,
      events: this.#events.filter(event => event.seq > from),
      state: await this.state(),
      generatedAt: new Date(this.#now()).toISOString(),
    }
  }

  async state() {
    const confirm = await this.#ownerConfirmation.status().catch(() => ({ available: false, reason: 'confirm-file-unreadable' }))
    const ownerConfirm = { available: confirm.available === true, ...(confirm.available === true ? {} : { reason: confirm.reason }), ...(confirm.lockedUntil ? { lockedUntil: confirm.lockedUntil } : {}) }
    const secretStore = this.#remote.enabled
      ? { available: true }
      : await this.#secretBox.status().catch(() => ({ available: false, reason: 'secret-store-unavailable' }))
    let awaitingConfirmation = null
    try { awaitingConfirmation = await this.#configuration() } catch (error) { this.#log?.('warn', `configuration status unavailable: ${error?.message ?? error}`) }
    return {
      remote: { enabled: this.#remote.enabled === true, status: this.#remote.status },
      channel: { channel: this.#channel?.() ?? null },
      secretStore,
      ownerConfirm,
      enrollment: this.#remote.enrollmentRequest?.() ?? null,
      configuration: { awaitingConfirmation: typeof awaitingConfirmation === 'boolean' ? awaitingConfirmation : null },
    }
  }
}
