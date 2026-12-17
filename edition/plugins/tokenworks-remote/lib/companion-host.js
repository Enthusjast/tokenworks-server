// 伴侣协议的方法实现（MOBILE-BRIDGE.md §5.1），每台电脑一个，常驻。连接来来去去，它不跟着走（§6）。
//
// 手机能做什么完全由这里决定：DSH 的进程内调用没有访问控制（§3.1），协议里没有的一律不提供（§8.1）。
import { randomUUID } from 'node:crypto'
import { RequestLedger } from './records.js'
import { CompanionError, codePoints, LIMITS } from './util.js'
import { DshAdapter } from './dsh/adapter.js'
import { byFor } from './dsh/translate.js'
import { revealInvisible } from './dsh/approvals.js'

const ATTACHMENT_TTL_MS = 60 * 60 * 1000
const MAX_ATTACHMENTS = 16
const MAX_ATTACHMENT_TOTAL_BYTES = 48 * 1024 * 1024
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const PREVIEW_POINTS = 200
const APPROVAL_PRESET = 'workspace-write'
/** 允许类的审批结果（现在手机只能发 allow-once；以后加 allow-always 也算）。 */
const ALLOWING = new Set(['allowed', 'allowed-once', 'allowed-always', 'allow-once', 'allow-always'])

function attachmentToken(ref) { return `d_${Buffer.from(JSON.stringify(ref)).toString('base64url')}` }

export class CompanionHost {
  /**
   * @param {{dsh: import('./dsh/adapter.js').DshAdapter, hub: import('./dsh/sessions.js').SessionHub,
   *   broker: import('./dsh/approvals.js').ApprovalBroker, ledger: RequestLedger, audit: import('./records.js').AuditLog,
   *   hostName: () => string, productVersion: () => string, openWorkspaces: () => string[],
   *   onPhoneTurn?: (sessionId: string, deviceId: string) => void,
   *   onEscalationAllowed?: (event: { deviceId: string, approvalId: string, toolName: string, category?: string, sessionId?: string }) => void,
   *   log?: Function}} options
   */
  constructor(options) {
    Object.assign(this, options)
    this.sessions = new Set()
    this.attachments = new Map()
    options.hub.summaryListeners.add(sessionId => this.#publishSummary(sessionId))
  }

  // ---- 连接 ----

  attach(session) { this.sessions.add(session) }
  detach(session) { this.sessions.delete(session); session.close() }
  clearAttachments() { this.attachments.clear() }
  connectedDevices() { return new Set([...this.sessions].filter(session => session.helloDone).map(session => session.deviceId)) }

  // ---- 摘要 ----

  #modelLabel(catalog, selection) {
    if (!selection) return undefined
    const group = catalog?.groups?.find(entry => entry.id === selection.provider)
    const model = group?.models?.find(entry => entry.id === selection.model)
    return { id: `${selection.provider}/${selection.model}`, label: model?.name ?? selection.model }
  }

  async #context() {
    let catalog
    try { catalog = await this.dsh.modelCatalog() } catch { catalog = undefined }
    const registered = this.dsh.workspaces()
    const owner = new Map()
    for (const workspace of registered) for (const id of workspace.sessionIds) owner.set(id, workspace.id)
    return { catalog, owner, registered }
  }

  summaryOf(item, context) {
    const values = item.projections?.values ?? {}
    const view = this.hub.existingView(item.sessionId)
    const pendingApprovals = this.broker.pendingApprovals().filter(record => record.sessionId === item.sessionId).length
    const pendingQuestions = this.broker.pendingQuestions().filter(record => record.sessionId === item.sessionId).length
      + (values.userQuestions?.active?.length && !this.broker.pendingQuestions().some(record => record.sessionId === item.sessionId) ? values.userQuestions.active.length : 0)
    const pending = { approvals: pendingApprovals, questions: pendingQuestions }
    const state = pending.approvals + pending.questions > 0 ? 'waiting' : item.running ? 'running' : 'idle'
    const selection = values.modelSelection?.lastUsed ?? values.modelSelection?.next ?? context.catalog?.default
    const model = this.#modelLabel(context.catalog, selection) ?? { id: 'default', label: '默认模型' }
    const workspaceId = context.owner.get(item.sessionId) ?? DshAdapter.cwdWorkspace(item.cwd ?? values.workingDirectory).id
    const previewText = view?.translator.lastAssistantText || values.turnOutline?.at?.(-1)?.response || ''
    const preview = [...previewText.replace(/\s+/g, ' ').trim()].slice(0, PREVIEW_POINTS).join('')
    return {
      id: item.sessionId,
      title: typeof values.title === 'string' ? values.title : '',
      workspaceId,
      state,
      pending,
      updatedAt: Math.trunc(item.updatedAt ?? Date.now()),
      ...(preview ? { preview } : {}),
      model,
    }
  }

  async #summaries() {
    const [items, context] = await Promise.all([this.dsh.list(), this.#context()])
    return items.filter(item => !item.parentSessionId && item.origin !== 'subagent' && !item.blank).map(item => this.summaryOf(item, context))
  }

  async #summary(sessionId) {
    const items = await this.dsh.list()
    const item = items.find(entry => entry.sessionId === sessionId)
    if (!item) return undefined
    return this.summaryOf(item, await this.#context())
  }

  async #publishSummary(sessionId) {
    if (![...this.sessions].some(session => session.subscriptions('sessions.watch').length || session.subscriptions('sessions.open').length)) return
    const summary = await this.#summary(sessionId).catch(() => undefined)
    if (!summary) return
    for (const session of this.sessions) {
      for (const sub of session.subscriptions('sessions.watch')) sub.publish('session.upsert', summary)
    }
    this.hub.existingView(sessionId)?.publishSummary(summary)
  }

  /** DSH 的 api-session/* 事件。 */
  sessionEvent(kind, sessionId) {
    if (!sessionId) return
    if (kind === 'removed') {
      for (const session of this.sessions) for (const sub of session.subscriptions('sessions.watch')) sub.publish('session.remove', { id: sessionId })
      this.hub.forget(sessionId)
      return
    }
    void this.#publishSummary(sessionId)
  }

  // ---- 审批和提问 ----

  approvalWire(record) {
    return {
      id: record.id, sessionId: record.sessionId, sessionTitle: record.sessionTitle ?? '', callId: record.callId || record.id,
      // 标题和理由是模型写的，和 detail 一样把看不见的字符标成 ⟦U+…⟧ 再发给手机（旧项 DR-3，审计 M-2(d)）。
      toolName: record.toolName || 'tool', category: record.category, title: revealInvisible(record.title ?? ''), desktopOnly: record.desktopOnly === true,
      ...(record.desktopOnly === true && record.desktopOnlyReason ? { desktopOnlyReason: record.desktopOnlyReason } : {}),
      // v1.2（负责人 2026-12-10）：越出沙箱的申请手机可以允许，手机据此提示。
      escalation: record.escalation === true,
      ...(record.detail ? { detail: record.detail } : {}), ...(record.reason ? { reason: revealInvisible(record.reason) } : {}), createdAt: record.createdAt,
    }
  }

  questionWire(record) {
    return { id: record.id, sessionId: record.sessionId, sessionTitle: record.sessionTitle ?? '', late: record.late === true, questions: record.questions, createdAt: record.createdAt }
  }

  /** ApprovalBroker 的变化推给订阅的连接，`by` 按收件人改写（§7.3）。 */
  async brokerChanged(change) {
    const { record } = change
    if (change.type === 'approval.add' || change.type === 'question.add') {
      try { record.sessionTitle = (await this.#summary(record.sessionId))?.title ?? '' } catch { /* 标题取不到就空着 */ }
    }
    for (const session of this.sessions) {
      const method = change.type.startsWith('approval') ? 'approvals.watch' : 'questions.watch'
      for (const sub of session.subscriptions(method)) {
        if (change.type === 'approval.add') sub.publish('approval.add', this.approvalWire(record))
        else if (change.type === 'approval.resolved') sub.publish('approval.resolved', { id: record.id, outcome: record.state, by: byFor(record.by, session.deviceId) })
        else if (change.type === 'question.add') sub.publish('question.add', this.questionWire(record))
        else if (change.type === 'question.update') sub.publish('question.update', this.questionWire(record))
        else if (change.type === 'question.resolved') sub.publish('question.resolved', { id: record.id, by: byFor(record.by, session.deviceId) })
      }
    }
    void this.#publishSummary(record.sessionId)
  }

  // ---- 方法 ----

  async execute(method, params, body, session) {
    const deviceId = session.deviceId
    switch (method) {
      case 'workspaces.list': {
        const { registered } = await this.#context()
        const items = registered.map(({ id, title, path }) => ({ id, title, path: this.#displayPath(path) }))
        const known = new Set(items.map(item => item.id))
        for (const item of await this.dsh.list()) {
          if (item.parentSessionId || item.blank || registered.some(workspace => workspace.sessionIds.includes(item.sessionId))) continue
          const synthetic = DshAdapter.cwdWorkspace(item.cwd ?? item.projections?.values?.workingDirectory)
          if (known.has(synthetic.id)) continue
          known.add(synthetic.id)
          items.push({ id: synthetic.id, title: synthetic.title, path: this.#displayPath(synthetic.path) })
        }
        return { result: { items } }
      }
      case 'sessions.list': {
        let items = (await this.#summaries()).sort((a, b) => b.updatedAt - a.updatedAt)
        if (params.workspaceId) items = items.filter(item => item.workspaceId === params.workspaceId)
        const limit = Math.min(200, params.limit ?? 50)
        const start = params.cursor ? Number.parseInt(params.cursor, 10) || 0 : 0
        const page = items.slice(start, start + limit)
        return { result: { items: page, ...(start + limit < items.length ? { nextCursor: String(start + limit) } : {}) } }
      }
      case 'sessions.watch': {
        const sub = session.subscribe('sessions.watch')
        return { result: { sub: sub.sub }, after: sub.start }
      }
      case 'sessions.search': {
        const found = await this.dsh.search(params.query)
        const summaries = await this.#summaries()
        const byId = new Map(summaries.map(item => [item.id, item]))
        return { result: { items: found.map(item => byId.get(item.sessionId)).filter(Boolean).slice(0, 20) } }
      }
      case 'sessions.open': return this.#open(params, session)
      case 'sessions.page': {
        const view = await this.hub.view(params.sessionId)
        try { return { result: view.page(params, deviceId) } } finally { if (!view.subscriberCount) view.close() }
      }
      case 'sessions.create': return this.#create(params, body, session)
      case 'sessions.prompt': return this.#prompt(params, body, session)
      case 'sessions.cancel': {
        await this.#requireSession(params.sessionId)
        await this.dsh.cancel(params.sessionId)
        await this.audit.write('phone-cancel', { deviceId, sessionId: params.sessionId })
        return { result: { accepted: true } }
      }
      case 'models.list': {
        const catalog = await this.dsh.modelCatalog()
        const items = (catalog.groups ?? []).flatMap(group => (group.models ?? []).map(model => ({ id: `${group.id}/${model.id}`, label: model.name ?? model.id })))
        return { result: { items } }
      }
      case 'sessions.setModel': {
        await this.#requireSession(params.sessionId)
        const [provider, ...rest] = String(params.modelId).split('/')
        if (!provider || !rest.length) throw new CompanionError('bad-request', 'Unknown model')
        await this.dsh.selectModel(params.sessionId, provider, rest.join('/'), params.effort)
        return { result: {} }
      }
      case 'attachments.put': return this.#putAttachment(params, body, session)
      case 'attachments.get': return this.#getAttachment(params)
      case 'approvals.watch': {
        const sub = session.subscribe('approvals.watch')
        return { result: { sub: sub.sub, items: this.broker.pendingApprovals().map(record => this.approvalWire(record)) }, after: sub.start }
      }
      case 'approvals.answer': {
        const facts = this.broker.approvalFacts(params.id)
        const sessionId = facts?.sessionId
        // 审计行带上工具名、类别，越出沙箱的申请再加 escalation:true，事后分得出来（审计 M-2(a)）。只有标识，没有参数内容。
        const described = facts ? { toolName: facts.toolName, ...(facts.category ? { category: facts.category } : {}), ...(facts.escalation ? { escalation: true } : {}) } : {}
        let result
        try { result = this.broker.answerApproval(params.id, params.decision, deviceId) } catch (error) {
          // 手机想批准只能在电脑上允许的审批：记一笔，设置页的「最近操作」里看得到（评审高 1、中 4）。
          if (error?.details?.reason === 'desktop-only') await this.audit.write('phone-approval-refused', { deviceId, approvalId: params.id, ...(sessionId ? { sessionId } : {}), ...described })
          throw error
        }
        await this.audit.write('phone-approval', { deviceId, approvalId: params.id, outcome: result.outcome, ...(sessionId ? { sessionId } : {}), ...described })
        // 手机批准了越出沙箱的申请：电脑上弹系统通知（负责人 12-10 允许手机批准这类申请，审计 M-2(a) 要求电脑上看得见）。
        if (facts?.escalation && ALLOWING.has(result.outcome)) {
          try { this.onEscalationAllowed?.({ deviceId, approvalId: params.id, toolName: facts.toolName, category: facts.category, sessionId }) } catch (error) {
            this.log?.('warn', `escalation notice failed: ${error?.message ?? error}`)
          }
        }
        return { result }
      }
      case 'questions.watch': {
        const sub = session.subscribe('questions.watch')
        return { result: { sub: sub.sub, items: this.broker.pendingQuestions().map(record => this.questionWire(record)) }, after: sub.start }
      }
      case 'questions.answer': {
        // 回答提问等于让会话继续往下跑：和发消息一样，跳过审批的会话不接受手机的回答（评审中 3，§8.2）。
        const sessionId = this.broker.questionSession(params.id)
        if (sessionId) await this.#requireApproval(sessionId, await this.#requireSession(sessionId))
        const result = await this.broker.answerQuestion(params.id, params.answers, deviceId)
        await this.audit.write('phone-question', { deviceId, questionId: params.id, ...(sessionId ? { sessionId } : {}) })
        return { result }
      }
      default:
        throw new CompanionError('not-supported', `Method is not supported: ${method}`)
    }
  }

  #displayPath(value) {
    const home = process.env.HOME || process.env.USERPROFILE
    return home && value.startsWith(home) ? `~${value.slice(home.length)}` : value
  }

  async #requireSession(sessionId) {
    const items = await this.dsh.list()
    const item = items.find(entry => entry.sessionId === sessionId)
    if (!item) throw new CompanionError('not-found', 'Session not found')
    return item
  }

  async #open(params, session) {
    const view = await this.hub.view(params.sessionId)
    const summary = await this.#summary(params.sessionId)
    if (!summary) { if (!view.subscriberCount) view.close(); throw new CompanionError('not-found', 'Session not found') }
    let subscriber
    const sub = session.subscribe('sessions.open', { sessionId: params.sessionId, onClose: () => view.detach(subscriber) })
    subscriber = { deviceId: session.deviceId, publish: sub.publish }
    view.attach(subscriber)
    const opened = view.openResult(params, session.deviceId)
    return { result: { sub: sub.sub, ...opened, summary }, after: sub.start }
  }

  /**
   * §8.2：手机发起的任务必须走审批。实际生效的审批设置是 ask、预设不是 auto、沙箱不是完全权限，
   * 或者工作区在电脑上放开了。沙箱读实际生效的值，不看预设标签（DshAdapter.sandboxMode）。
   */
  async #requireApproval(sessionId, item) {
    const values = item.projections?.values ?? {}
    const workspaceId = (await this.#context()).owner.get(sessionId) ?? DshAdapter.cwdWorkspace(item.cwd ?? values.workingDirectory).id
    if (this.openWorkspaces().includes(workspaceId)) return
    const preset = values.permissions?.currentValue
    const [policy, sandbox] = await Promise.all([this.dsh.approvalPolicy(sessionId), this.dsh.sandboxMode(sessionId)])
    if (DshAdapter.skipsApprovals({ policy, preset, sandbox })) {
      throw new CompanionError('forbidden', 'This session skips approvals on the computer; continue there')
    }
  }

  async #content(parts, deviceId) {
    const content = []
    let chars = 0
    for (const part of parts ?? []) {
      if (part.type === 'text') {
        chars += codePoints(part.text)
        content.push({ type: 'text', text: part.text })
      } else if (part.type === 'image') {
        const attachment = this.attachments.get(part.attachmentId)
        if (!attachment || attachment.deviceId !== deviceId) throw new CompanionError('not-found', 'Attachment not found')
        attachment.used = true
        content.push({ type: 'image', mediaType: attachment.mediaType, data: attachment.bytes.toString('base64'), name: attachment.name })
      } else throw new CompanionError('bad-request', 'Unsupported content part')
    }
    if (chars > LIMITS.maxPromptChars) throw new CompanionError('too-large', 'Prompt is too long')
    // 续跑失败会话（空内容）v1 不提供（§8.1）。
    if (!content.length || !content.some(part => part.type === 'image' || part.text.trim())) throw new CompanionError('bad-request', 'Prompt is empty')
    return content
  }

  async #prompt(params, body, session) {
    const deviceId = session.deviceId
    const fingerprint = RequestLedger.fingerprint('sessions.prompt', params, body)
    return { result: await this.ledger.run(params.requestId, fingerprint, async () => {
      const item = await this.#requireSession(params.sessionId)
      await this.#requireApproval(params.sessionId, item)
      const content = await this.#content(params.parts, deviceId)
      // 先记「这条消息是哪台手机发的」，再调 DSH（§6.3）。
      this.hub.index(params.sessionId).recordRequest(params.requestId, deviceId)
      try {
        await this.dsh.prompt({ requestId: params.requestId, sessionId: params.sessionId, mode: params.mode === 'interrupt' ? 'steer' : 'queue', content })
      } catch (error) {
        // DSH 拒收附件（例如当前模型不收图片，session/attachment-invalid）：同样的内容再发也不会成功，不让手机重试。
        const retryable = error?.code !== 'session/attachment-invalid'
        throw new CompanionError('agent-unavailable', `Session cannot take the message: ${error?.message ?? error}`, { retryable })
      }
      this.onPhoneTurn?.(params.sessionId, deviceId)
      this.#releaseUsedAttachments(params.parts, deviceId)
      await this.audit.write('phone-prompt', { deviceId, sessionId: params.sessionId, requestId: params.requestId })
      return { accepted: true }
    }) }
  }

  async #create(params, body, session) {
    const deviceId = session.deviceId
    const fingerprint = RequestLedger.fingerprint('sessions.create', params, body)
    return { result: await this.ledger.run(params.requestId, fingerprint, async entry => {
      const content = params.parts?.length ? await this.#content(params.parts, deviceId) : undefined
      let sessionId = entry.sessionId
      if (!sessionId) {
        const { registered } = await this.#context()
        const workspace = registered.find(item => item.id === params.workspaceId)
        let cwd
        if (!workspace) {
          for (const item of await this.dsh.list()) {
            const synthetic = DshAdapter.cwdWorkspace(item.cwd ?? item.projections?.values?.workingDirectory)
            if (synthetic.id === params.workspaceId) { cwd = synthetic.path; break }
          }
          if (!cwd) throw new CompanionError('not-found', 'Workspace not found')
        }
        sessionId = await this.dsh.create(workspace ? { workspaceId: workspace.id } : { cwd })
        await this.ledger.note(entry, { sessionId })
        await this.audit.write('phone-create', { deviceId, sessionId, requestId: params.requestId })
      }
      // §8.2：手机建的会话设成需要审批的预设。「设好了」单独记下：上次设失败（或设到一半插件重启），
      // 重试和恢复时都要再设一次，不能因为 sessionId 已经有了就跳过。
      if (!entry.presetApplied) {
        await this.dsh.setPreset(sessionId, APPROVAL_PRESET)
        await this.ledger.note(entry, { presetApplied: true })
      }
      if (params.modelId) {
        const [provider, ...rest] = String(params.modelId).split('/')
        if (provider && rest.length) await this.dsh.selectModel(sessionId, provider, rest.join('/')).catch(() => undefined)
      }
      if (content) {
        // 和 sessions.prompt 一样，发第一条消息之前核对实际生效的审批设置；不满足时会话留着，消息不发。
        const item = await this.#requireSession(sessionId)
        try { await this.#requireApproval(sessionId, item) } catch (error) {
          if (error instanceof CompanionError && error.code === 'forbidden') {
            throw new CompanionError('forbidden', 'The new session skips approvals on the computer, so the message was not sent; continue there', { details: { sessionId } })
          }
          throw error
        }
        this.hub.index(sessionId).recordRequest(params.requestId, deviceId)
        await this.dsh.prompt({ requestId: params.requestId, sessionId, mode: 'queue', content })
        this.onPhoneTurn?.(sessionId, deviceId)
        this.#releaseUsedAttachments(params.parts, deviceId)
        await this.audit.write('phone-prompt', { deviceId, sessionId, requestId: params.requestId })
      }
      return { sessionId }
    }) }
  }

  async #putAttachment(params, body, session) {
    if (!IMAGE_TYPES.has(params.mediaType)) throw new CompanionError('bad-request', 'Unsupported image type')
    if (body.length !== params.size) throw new CompanionError('bad-request', 'Attachment size mismatch')
    const fingerprint = RequestLedger.fingerprint('attachments.put', params, body)
    this.#pruneAttachments()
    return { result: await this.ledger.run(params.requestId, fingerprint, async () => {
      const attachmentId = `a_${randomUUID()}`
      const bytes = Buffer.from(body)
      this.#enforceAttachmentLimits(bytes.length)
      this.attachments.set(attachmentId, { deviceId: session.deviceId, name: params.name, mediaType: params.mediaType, bytes, at: Date.now(), width: params.width, height: params.height })
      return { attachmentId }
    }) }
  }

  #releaseUsedAttachments(parts, deviceId) {
    for (const part of parts ?? []) {
      if (part?.type !== 'image' || typeof part.attachmentId !== 'string') continue
      const attachment = this.attachments.get(part.attachmentId)
      if (attachment && attachment.deviceId === deviceId) this.attachments.delete(part.attachmentId)
    }
    this.#pruneAttachments()
  }

  #enforceAttachmentLimits(incomingBytes) {
    let totalBytes = 0
    for (const attachment of this.attachments.values()) totalBytes += attachment.bytes.length
    const evict = predicate => {
      for (const [id, attachment] of this.attachments) {
        if (this.attachments.size < MAX_ATTACHMENTS && totalBytes + incomingBytes <= MAX_ATTACHMENT_TOTAL_BYTES) break
        if (!predicate(attachment)) continue
        totalBytes -= attachment.bytes.length
        this.attachments.delete(id)
      }
    }
    evict(attachment => attachment.used === true)
    evict(() => true)
  }

  #pruneAttachments() {
    const cutoff = Date.now() - ATTACHMENT_TTL_MS
    for (const [id, attachment] of this.attachments) if (attachment.at < cutoff) this.attachments.delete(id)
  }

  async #getAttachment(params) {
    const pending = this.attachments.get(params.attachmentId)
    if (pending) {
      return { result: { mediaType: pending.mediaType, size: pending.bytes.length, width: pending.width, height: pending.height }, body: new Uint8Array(pending.bytes) }
    }
    if (!params.attachmentId.startsWith('d_')) throw new CompanionError('not-found', 'Attachment not found')
    let reference
    try { reference = JSON.parse(Buffer.from(params.attachmentId.slice(2), 'base64url').toString('utf8')) } catch { throw new CompanionError('not-found', 'Attachment not found') }
    const { sessionId, ref } = reference ?? {}
    if (typeof sessionId !== 'string' || !ref) throw new CompanionError('not-found', 'Attachment not found')
    let value
    try { value = await this.dsh.attachment(sessionId, ref) } catch { throw new CompanionError('not-found', 'Attachment not found') }
    const bytes = Buffer.from(value.data, 'base64')
    if (bytes.length > LIMITS.maxAttachmentBytes) throw new CompanionError('too-large', 'Attachment is too large')
    // v1 没有缩放：thumb 也给原图（已知差异，见设计文档 §15）。
    return { result: { mediaType: value.attachment.mediaType, size: bytes.length, width: value.attachment.width ?? 1, height: value.attachment.height ?? 1 }, body: new Uint8Array(bytes) }
  }
}

export { attachmentToken }
