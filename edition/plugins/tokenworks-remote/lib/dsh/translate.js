// 把 DSH 会话日志的事件翻译成伴侣协议的条目（MOBILE-BRIDGE.md §5.2、§6.3）。
//
// 翻译是确定的：同一串事件，不管一次喂完还是分几段喂，得到的条目（id、seq、rev、内容）都一样。
// 条目的 seq = 索引的 baseSeq + 2 × 产生它的那个 DSH 事件编号；逐字输出中的助手消息在提交前还没有
// 事件编号，取 baseSeq + 2 × 开始时的游标 + 1，提交后由索引记下「这个事件属于那个条目」，保证重连前后同一个 id。
import { sha256, truncateBytes } from '../util.js'

/**
 * 审批在协议里的 id：每次请求一个新的随机 id，由 ApprovalBroker 在收到请求时生成（MOBILE-BRIDGE.md §7.2）。
 * 同一个 callId 可能先在沙箱内、再以越出沙箱的方式请求两次，id 不能由 callId 推出，否则迟到的回答会落到第二次上。
 * 审批监听器拿到请求时 approval/asked 还读不到（§14 实测），所以翻译器看到 approval/asked 时向 broker 认领那次请求的 id，
 * 并把「DSH 审批 id → 协议 id」记进条目索引，重连、重读日志都得到同一个 id。
 * 没有可认领的请求（例如当时远程没开）时，由会话和 DSH 的审批 id 推出一个，同样每次请求不同。
 */
export function approvalIdFor(sessionId, dshApprovalId) {
  return `ap_${sha256(`${sessionId}\0approval\0${dshApprovalId}`).toString('base64url').slice(0, 22)}`
}

/** 2026-11-28 之前的 id（由会话和 callId 推出）：只用来找回那时在手机上处理掉的审批是哪台手机答的。 */
export function legacyApprovalId(sessionId, callId) {
  return `ap_${sha256(`${sessionId}\0${callId}`).toString('base64url').slice(0, 22)}`
}

const MAX_TEXT_BYTES = 8 * 1024
const QUESTION_TOOL = 'ask_user_question'
const USER_SOURCES = new Set(['user', 'retry'])
/**
 * 只影响模型、不在界面上出现的事件；其余带 surfaceOp 的事件不认识时翻成 unknown。
 * system/message（系统提示词）和 developer/message（注入的上下文，如技能、工具说明）电脑界面不显示，也不发给手机（companion-v1 §4.3）。
 */
const SILENT = new Set(['system/message', 'developer/message', 'request/header', 'request/context', 'step/start', 'step/end', 'job/registered',
  'job/settled', 'agent/inbox/spliced', 'permission/preset', 'sandbox/mode', 'approval/policy', 'session/title'])

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('')
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

/** 图片字节数：DSH 的附件引用叫 bytes（旧写法 byteLength / size 也认），都没有时给 0。 */
function imageSize(ref) {
  const value = ref.bytes ?? ref.byteLength ?? ref.size
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/** 用户消息的内容块变成协议的 parts。图片只在带齐类型和尺寸时给出，attachmentId 里带着取图所需的引用。 */
export function userParts(content, sessionId) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  const parts = []
  for (const part of Array.isArray(content) ? content : []) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      const last = parts.at(-1)
      if (last?.type === 'text') last.text += part.text
      else parts.push({ type: 'text', text: part.text })
    } else if (part?.type === 'image') {
      const ref = part.attachment ?? part
      const mediaType = ref.mediaType
      const width = ref.width
      const height = ref.height
      if (!IMAGE_TYPES.has(mediaType) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) continue
      const reference = { sessionId, ref: part.attachment ?? Object.fromEntries(Object.entries(part).filter(([key]) => key !== 'data')) }
      parts.push({
        type: 'image', attachmentId: `d_${Buffer.from(JSON.stringify(reference)).toString('base64url')}`, name: typeof ref.name === 'string' ? ref.name : '图片',
        mediaType, width, height, size: imageSize(ref),
      })
    }
  }
  return parts
}

function parseArguments(value) {
  if (typeof value !== 'string') return value && typeof value === 'object' ? value : {}
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : {} } catch { return {} }
}

/** 给人看的工具标题和要展示的输入（companion-v1 §4.3 的 title、input）。 */
export function describeTool(name, rawArguments) {
  const args = parseArguments(rawArguments)
  const pick = key => (typeof args[key] === 'string' ? args[key] : undefined)
  if (name === 'bash' || name === 'pwsh' || name === 'shell') {
    return { title: pick('description') ?? `运行命令 ${pick('command') ?? ''}`.trim(), input: pick('command') ?? rawArguments }
  }
  if (name === 'write' || name === 'edit') return { title: `${name === 'write' ? '写入' : '修改'} ${pick('file_path') ?? ''}`.trim(), input: rawArguments }
  if (name === 'read') return { title: `读取 ${pick('file_path') ?? ''}`.trim(), input: pick('file_path') ?? rawArguments }
  if (name === 'web_fetch') return { title: `访问 ${pick('url') ?? ''}`.trim(), input: pick('url') ?? rawArguments }
  return { title: pick('description') ?? name, input: rawArguments }
}

/** companion-v1 §4.4 的 category。只用于手机弹层标题，认不出的都是 other。 */
export function approvalCategory(toolName, rawArguments) {
  if (toolName === 'bash' || toolName === 'pwsh' || toolName === 'shell') return 'command'
  if (toolName === 'write' || toolName === 'edit') return 'file-write'
  if (toolName === 'web_fetch') return 'network'
  void rawArguments
  return 'other'
}

function textField(value) {
  if (value === undefined || value === null || value === '') return undefined
  return truncateBytes(typeof value === 'string' ? value : JSON.stringify(value), MAX_TEXT_BYTES)
}

function questionsOf(rawArguments) {
  const questions = parseArguments(rawArguments).questions
  if (!Array.isArray(questions)) return []
  return questions.filter(question => question && typeof question.id === 'string' && typeof question.question === 'string')
    .map(question => ({
      id: question.id,
      question: question.question,
      ...(typeof question.header === 'string' || typeof question.detail === 'string' ? { detail: question.detail ?? question.header } : { detail: '' }),
      options: (Array.isArray(question.options) ? question.options : []).filter(option => typeof option?.label === 'string')
        .map((option, index) => ({ id: `o${index + 1}`, label: option.label, ...(typeof option.description === 'string' ? { description: option.description } : {}) })),
      multiSelect: question.multi_select === true || question.multiSelect === true,
      allowCustom: true,
    }))
}

export class SessionTranslator {
  /**
   * @param {{sessionId: string, index: import('./item-index.js').ItemIndex, now?: () => number}} options
   */
  constructor({ sessionId, index, claimApproval }) {
    this.sessionId = sessionId
    this.index = index
    this.claimApproval = claimApproval
    this.items = new Map()
    this.cursor = -1
    this.turn = 0
    this.toolByCall = new Map()
    this.approvalById = new Map()
    this.questionByCall = new Map()
    this.lastAssistantText = ''
    this.stream = undefined
  }

  #itemSeq(dshSeq) { return this.index.baseSeq + 2 * dshSeq }

  #add(changes, dshSeq, kind, fields, time) {
    const owner = this.index.ownerOf(dshSeq)
    const seq = owner?.seq ?? this.#itemSeq(dshSeq)
    const id = owner?.id ?? `i${seq}`
    const existing = this.items.get(id)
    if (existing) {
      // 逐字输出已经建过这个条目：提交的事件只更新它。
      const item = { ...existing, ...fields, kind, rev: existing.rev + 1 }
      this.items.set(id, item)
      changes.push({ type: 'update', item })
      return item
    }
    const item = { id, seq, rev: 1, time, turnId: `t${this.turn}`, kind, ...fields }
    this.items.set(id, item)
    changes.push({ type: 'add', item })
    return item
  }

  #update(changes, item, fields) {
    const next = { ...item, ...fields, rev: item.rev + 1 }
    this.items.set(item.id, next)
    changes.push({ type: 'update', item: next })
    return next
  }

  /**
   * 应用一个持久事件，返回 [{type:'add'|'update', item}]。重复或更早的事件忽略。
   * @param {{type: string, seq: number, time: number, data: any, surfaceOp?: unknown}} event
   */
  apply(event) {
    const changes = []
    if (!Number.isSafeInteger(event?.seq) || event.seq <= this.cursor) return changes
    this.cursor = event.seq
    const { type, data } = event
    const time = Number.isFinite(event.time) ? event.time : Date.now()
    switch (type) {
      case 'turn/start':
        this.turn = Number.isSafeInteger(data?.turn) ? data.turn : this.turn + 1
        break
      case 'user/message': {
        if (!USER_SOURCES.has(data?.source?.kind)) break
        const parts = userParts(data.content, this.sessionId)
        const requestId = typeof data.source.rpcId === 'string' ? data.source.rpcId : undefined
        this.#add(changes, event.seq, 'user-message', { parts, ...(requestId ? { requestId } : {}), fromDevice: requestId ? this.index.deviceOfRequest(requestId) : undefined }, time)
        break
      }
      case 'assistant/message': {
        const text = textOf(data?.message?.content)
        if (this.stream?.id && !this.index.ownerOf(event.seq)) {
          const live = this.items.get(this.stream.id)
          if (live) this.index.bindEvent(event.seq, { id: live.id, seq: live.seq })
        }
        if (!text) break
        this.lastAssistantText = text
        this.#add(changes, event.seq, 'assistant-message', { text, streaming: false }, time)
        break
      }
      case 'tool/call': {
        const callId = data?.callId
        if (typeof callId !== 'string') break
        if (data.name === QUESTION_TOOL) {
          const item = this.#add(changes, event.seq, 'question', { questionId: callId, state: 'open', questions: questionsOf(data.arguments) }, time)
          this.questionByCall.set(callId, item.id)
          break
        }
        const { title, input } = describeTool(data.name, data.arguments)
        const item = this.#add(changes, event.seq, 'tool-call', {
          callId, toolName: String(data.name ?? ''), title, status: 'running', ...(textField(input) ? { input: textField(input) } : {}),
          rawArguments: data.arguments,
        }, time)
        this.toolByCall.set(callId, item.id)
        break
      }
      case 'tool/result': {
        const callId = data?.message?.toolCallId ?? data?.message?.source?.callId
        const questionId = this.questionByCall.get(callId)
        if (questionId) {
          const question = this.items.get(questionId)
          const result = parseArguments(textOf(data.message.content))
          const state = result?.pending === true ? 'late' : data.message.isError ? 'closed' : 'answered'
          if (question) this.#update(changes, question, { state })
          break
        }
        const id = this.toolByCall.get(callId)
        const tool = id && this.items.get(id)
        if (!tool) break
        const status = tool.status === 'denied' ? 'denied' : data.message.isError ? 'error' : 'ok'
        this.#update(changes, tool, { status, ...(textField(textOf(data.message.content)) ? { output: textField(textOf(data.message.content)) } : {}) })
        break
      }
      case 'approval/asked': {
        if (typeof data?.id !== 'string') break
        let approvalId = this.index.approvalIdOf(data.id)
        if (!approvalId) {
          approvalId = this.claimApproval?.({ sessionId: this.sessionId, dshId: data.id, callId: data.callId, toolName: data.toolName, time })
          if (approvalId) this.index.bindApproval(data.id, approvalId)
        }
        const item = this.#add(changes, event.seq, 'approval', {
          approvalId: approvalId ?? approvalIdFor(this.sessionId, data.id), callId: data.callId ?? data.id, toolName: data.toolName, reason: data.reason, state: 'pending',
          ...(approvalId || !data.callId ? {} : { legacyId: legacyApprovalId(this.sessionId, data.callId) }),
        }, time)
        this.approvalById.set(data.id, item.id)
        break
      }
      case 'approval/decided': {
        const id = this.approvalById.get(data?.id)
        const item = id && this.items.get(id)
        if (!item) break
        const state = data.outcome === 'allowed-once' ? 'allowed' : data.outcome === 'rejected' ? 'rejected' : 'cancelled'
        this.#update(changes, item, { state, decidedBy: this.index.answererOf(item.approvalId) ?? (item.legacyId ? this.index.answererOf(item.legacyId) : undefined) ?? (state === 'cancelled' ? { kind: 'system' } : { kind: 'desktop' }) })
        if (state !== 'allowed') {
          const toolId = this.toolByCall.get(item.callId)
          const tool = toolId && this.items.get(toolId)
          if (tool && tool.status === 'running') this.#update(changes, tool, { status: 'denied' })
        }
        break
      }
      case 'turn/end': {
        const kind = data?.reason?.kind
        // 回合结束时还在跑的工具（被停止）标成出错，免得手机上一直转圈。
        for (const id of this.toolByCall.values()) {
          const tool = this.items.get(id)
          if (tool?.status === 'running') this.#update(changes, tool, { status: 'error' })
        }
        if (kind && kind !== 'completed') {
          const level = kind === 'error' || kind === 'failed' ? 'error' : 'info'
          const text = kind === 'cancelled' || kind === 'canceled' || kind === 'user' ? '已停止' : level === 'error' ? '出错了，详情请在电脑上查看' : `回合结束（${kind}）`
          this.#add(changes, event.seq, 'notice', { level, text }, time)
        }
        break
      }
      default:
        if (SILENT.has(type) || event.surfaceOp === undefined) break
        this.#add(changes, event.seq, 'unknown', { label: type }, time)
    }
    return changes
  }

  /**
   * 逐字输出帧（不持久、没有游标）。返回 [{type:'add'|'update'|'delta', ...}]。
   * 第一段文字到来时才建条目（只调工具、不出文字的那一步不产生条目）。提交的事件和结束帧谁先到都可以：
   * 先到的那个把事件编号绑到这个条目上（§6.3、§14 第 4 项）。
   */
  applyStream(frame) {
    const changes = []
    if (frame.type === 'start') {
      this.stream = { attemptId: frame.attemptId, afterSeq: frame.startedAfterSeq ?? this.cursor, turn: frame.turn ?? this.turn, n: 0, id: undefined }
      return changes
    }
    const stream = this.stream
    if (!stream || stream.attemptId !== frame.attemptId) return changes
    if (frame.type === 'chunk' && frame.chunk?.type === 'text-delta' && typeof frame.chunk.text === 'string' && frame.chunk.text) {
      if (!stream.id) {
        const seq = this.index.baseSeq + 2 * stream.afterSeq + 1
        stream.id = `a${seq}`
        const item = { id: stream.id, seq, rev: 1, time: Date.now(), turnId: `t${stream.turn}`, kind: 'assistant-message', text: frame.chunk.text, streaming: true }
        this.items.set(stream.id, item)
        changes.push({ type: 'add', item })
        stream.n = 0
        return changes
      }
      const item = this.items.get(stream.id)
      if (!item?.streaming) return changes
      this.items.set(stream.id, { ...item, text: item.text + frame.chunk.text })
      changes.push({ type: 'delta', id: stream.id, n: stream.n++, append: frame.chunk.text })
    } else if (frame.type === 'end') {
      this.stream = undefined
      const item = stream.id && this.items.get(stream.id)
      if (!item) return changes
      if (frame.outcome?.kind === 'committed' && Number.isSafeInteger(frame.outcome.seq)) {
        if (!this.index.ownerOf(frame.outcome.seq)) this.index.bindEvent(frame.outcome.seq, { id: item.id, seq: item.seq })
      } else if (item.streaming) {
        changes.push({ type: 'update', item: this.#update([], item, { kind: 'notice', level: 'info', text: '这段输出没有完成', streaming: undefined }) })
      }
    }
    return changes
  }

  /** 按 seq 升序的全部条目。 */
  ordered() { return [...this.items.values()].sort((a, b) => a.seq - b.seq) }

  pendingApprovals() { return this.ordered().filter(item => item.kind === 'approval' && item.state === 'pending') }
}

/** 未完结的条目（companion-v1 §4.3）。 */
export function unfinished(item) {
  return (item.kind === 'assistant-message' && item.streaming) || (item.kind === 'tool-call' && item.status === 'running')
    || (item.kind === 'approval' && item.state === 'pending') || (item.kind === 'question' && (item.state === 'open' || item.state === 'late'))
}

/**
 * 把内部条目变成发给某台手机的协议条目：去掉内部字段，`from`、`by` 按收件人改写（MOBILE-BRIDGE.md §7.3）。
 */
export function wireItem(item, recipient) {
  const { fromDevice, decidedBy, rawArguments, questions, reason, ...rest } = item
  void rawArguments
  void questions
  void reason
  if (item.kind === 'user-message') {
    // 协议里的 requestId 是手机生成的 UUID；电脑上发的消息带的 rpcId 不一定是，那时不给。
    if (rest.requestId !== undefined && !UUID.test(rest.requestId)) delete rest.requestId
    rest.from = fromDevice ? (fromDevice === recipient ? 'this-device' : 'other-device') : 'desktop'
  }
  if (item.kind === 'approval') {
    delete rest.toolName
    if (item.state !== 'pending') rest.by = byFor(decidedBy, recipient)
  }
  return rest
}

export function byFor(answerer, recipient) {
  if (!answerer) return 'desktop'
  if (answerer.kind === 'device') return answerer.deviceId === recipient ? 'this-device' : 'other-device'
  // 命令行（tokenworks approvals allow|deny）也是在电脑上答的，手机上看到的一样是「电脑」。
  return answerer.kind === 'system' ? 'system' : 'desktop'
}
