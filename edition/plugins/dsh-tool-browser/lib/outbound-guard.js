// 读过外部内容之后的外发确认（审计 2026-11-24 A2）。
//
// 邮件、网页、搜索结果和论文里可能夹带指令。模型如果照做，可以把邮件或工作区里的内容拼进网址，
// 用 browser 的 navigate 或 web_fetch 发出去，而这两个动作原本都不询问。
//
// 规则：会话读过外部内容之后，打开网址要先询问，除非
//   - 网址与读到的内容里出现过的某个链接完全一致（照着链接走，网址里带不出本会话的数据），或
//   - 用户在本会话里已经确认过这个主机。
// 读外部内容之前的导航不询问，完全访问模式不询问，自动审查由官方按次决策。
//
// 外发动作：web_fetch、browser 的 navigate，以及给了网址的 literature_fulltext（审计 2026-12-12 M-1：
// 它接受任意网址并直接 GET，原先不在这里，可以绕开询问把数据拼进网址发出去）。
//
// 状态按智能体记在内存里；内存里还没记过时（重启后恢复的会话、新建的智能体实例），按会话事件补判：
// 会话里调用过读外部内容的工具或子智能体，就算读过，此时没有已见链接，除用户确认过的主机外一律询问
// （审计 2026-12-12 L-5）。子智能体的结果也算外部内容：它可能读过网页或邮件再转述回来。
// 只有 pre-execute 真的问过、用户点了允许的那次调用，才把主机记为已确认（审计 2026-12-12 S-1）。

const MAX_TEXT = 4 * 1024 * 1024
const MAX_LINKS = 20_000
const LINK = /https?:\/\/[^\s"'<>\\`]+/gi
const PROMPTED_CALL_LIMIT = 256
const callIdOf = exec => (typeof exec?.callId === 'string' && exec.callId.length > 0 ? exec.callId : undefined)
const TRAILING = /[.,;:!?)\]}，。；：！？）】》」』、]+$/u

/** 带进外部内容的工具：浏览器、网页搜索与抓取、读信、文献。 */
export function readsExternalContent(name) {
  return name === 'browser' || name === 'web_search' || name === 'web_fetch'
    || (typeof name === 'string' && (/^mail_(?!send$)/.test(name) || name.startsWith('literature_')))
}

/** 子智能体：它读到的内容会经结果转述回主会话。 */
const SUBAGENT_TOOLS = new Set(['subagent', 'send_message'])

/** 结果算作外部内容的工具：读外部内容的工具，加上子智能体。 */
export function bringsExternalContent(name) {
  return readsExternalContent(name) || SUBAGENT_TOOLS.has(name)
}

/** 这次调用要打开的网址；不是外发动作时返回 undefined。 */
export function outboundTarget(name, args) {
  if (name === 'web_fetch') return typeof args?.url === 'string' ? args.url : undefined
  if (name === 'browser' && args?.action === 'navigate') return typeof args.url === 'string' ? args.url : undefined
  // 文献全文：query 可以是标题、DOI、arXiv id（发往固定的文献源，不算外发），也可以是任意网址。
  if (name === 'literature_fulltext' && typeof args?.query === 'string' && /^\s*https?:\/\//i.test(args.query)) return args.query.trim()
}

function sessionEvents(session) {
  // 没有会话，或会话对象不提供事件（测试、无界面调用）：无从补判，只靠内存里的记录。
  if (session == null || (typeof session.snapshotEvents !== 'function' && session.events === undefined)) return []
  let events
  try { events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : session.events } catch { return null }
  return Array.isArray(events) ? events : null
}

const callIdOfEvent = event => (typeof event?.data?.callId === 'string' && event.data.callId ? event.data.callId : undefined)

/**
 * 会话事件里是否有已经返回结果的、带进外部内容的工具调用。读不到事件时按读过算（宁可多问）。
 * 只算有结果的调用：DSH 在审批之前就把这次调用的 tool/call 写进了日志，不排除的话，会话里第一次 web_fetch
 * 会因为自己而被当成「读过网页」（2026-12-12 nightly 验收时发现）。事件里的结果不带 callId 时退回旧口径，
 * 只排除当前这次调用。
 * @param {unknown} session
 * @param {string} [currentCallId] 正在判断的这次调用，不算在内。
 * @returns {boolean}
 */
export function sessionBroughtExternalContent(session, currentCallId) {
  const events = sessionEvents(session)
  if (events === null) return true
  const results = new Set()
  let resultsCarryIds = false
  for (const event of events) {
    if (event?.type !== 'tool/result') continue
    const id = callIdOfEvent(event)
    if (id) { results.add(id); resultsCarryIds = true }
  }
  return events.some(event => {
    if (event?.type !== 'tool/call' || !bringsExternalContent(event.data?.name)) return false
    const id = callIdOfEvent(event)
    if (id !== undefined && id === currentCallId) return false
    return resultsCarryIds ? id !== undefined && results.has(id) : true
  })
}

function canonical(raw) {
  if (typeof raw !== 'string') return undefined
  const value = raw.trim()
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined
  } catch { return undefined }
}

export class OutboundGuard {
  #read = false
  #links = new Set()
  #hosts = new Set()
  #prompted = new WeakMap()
  #promptedByCallId = new Map()

  get hasReadExternalContent() { return this.#read }

  /** 内存里没记过时，用会话事件补判一次（见文件头）；currentCallId 是正在判断的这次调用，不算在内。 */
  restore(session, currentCallId) {
    if (!this.#read && sessionBroughtExternalContent(session, currentCallId)) this.#read = true
  }

  /** 记下一次工具结果：会话从此算读过外部内容，结果里出现的链接可以原样打开。 */
  record(result) {
    this.#read = true
    let text
    try { text = typeof result === 'string' ? result : JSON.stringify(result) } catch { return }
    if (typeof text !== 'string') return
    for (const [match] of text.slice(0, MAX_TEXT).matchAll(LINK)) {
      if (this.#links.size >= MAX_LINKS) return
      // 正文里的链接后面常跟着标点：带标点和去掉标点的两种写法都算见过。
      for (const candidate of new Set([match, match.replace(TRAILING, '')])) {
        const url = canonical(candidate)
        if (url) this.#links.add(url.href)
      }
    }
  }

  /** 打开这个网址前要不要先问用户。解析不了的网址交给工具自己报错。 */
  asks(raw) {
    if (!this.#read) return false
    const url = canonical(raw)
    if (!url) return false
    return !this.#links.has(url.href) && !this.#hosts.has(url.host)
  }

  /** 用户确认过：这个主机在本会话里不再询问。 */
  approve(raw) {
    const url = canonical(raw)
    if (url) this.#hosts.add(url.host)
  }

  /** pre-execute 为这次调用问过用户。按调用对象记，另按 callId 记一份（两个阶段拿到的对象不一定是同一个）。 */
  notePrompted(exec, raw) {
    if (!exec || typeof exec !== 'object') return
    this.#prompted.set(exec, raw)
    const callId = callIdOf(exec)
    if (callId) {
      if (this.#promptedByCallId.size >= PROMPTED_CALL_LIMIT) this.#promptedByCallId.clear()
      this.#promptedByCallId.set(callId, raw)
    }
  }

  /** 这次调用被放行：只有确实问过、且网址没变，才记为用户确认过的主机。 */
  approveIfPrompted(exec, raw) {
    if (!exec || typeof exec !== 'object') return false
    const callId = callIdOf(exec)
    const prompted = this.#prompted.get(exec) ?? (callId ? this.#promptedByCallId.get(callId) : undefined)
    this.#prompted.delete(exec)
    if (callId) this.#promptedByCallId.delete(callId)
    if (prompted === undefined || prompted !== raw) return false
    this.approve(raw)
    return true
  }
}

const guards = new WeakMap()
export function outboundGuardFor(owner, exec) {
  let guard = guards.get(owner)
  if (!guard) guards.set(owner, guard = new OutboundGuard())
  guard.restore(owner?.session, callIdOf(exec))
  return guard
}

export const OUTBOUND_REASON = Object.freeze({
  en: 'This session has read mail or web content, and the Agent wants to open an address that did not appear in that content. Check that the address does not carry your mail or file contents before allowing it.',
  zh: '这个会话读过邮件或网页，智能体要打开的网址不是从这些内容里原样得到的。请先看一眼网址，确认里面没有夹带你的邮件或文件内容，再允许。',
})

// DSH 只在自动审查监听器就绪时注册保留的 auto 预设。审查器会调用后续中间件，
// 后续返回 ask 会覆盖审查通过的结果。这里把普通网页操作交还审批链，不授予内网通行权。
export function browserAccess(ctx, session) {
  const presets = ctx.permissionPresets
  const name = presets.current(session)
  // 兼容只提供 current 的旧宿主。缺少预设解析时不假定存在自动审查器。
  if (typeof presets.resolve !== 'function') return name === 'danger-full-access' ? 'full' : 'ask'
  try {
    const spec = presets.resolve(name)
    if (spec.sandbox !== 'danger-full-access') return 'ask'
    if (name === 'auto') return spec.approval === 'ask' ? 'review' : 'ask'
    return spec.approval === 'never' ? 'full' : 'ask'
  } catch {
    // 自定义组合或刚卸载的预设没有可解析的规范。
    return 'ask'
  }
}

/** web_fetch、literature_fulltext 的询问；browser 的询问在 permission.js 里与原有判断合并。 */
export function decideFetchPermission(ctx, exec, next) {
  if (exec.name === 'browser' || !exec.agent) return next()
  const target = outboundTarget(exec.name, exec.arguments)
  if (target === undefined) return next()
  if (browserAccess(ctx, exec.agent.session) !== 'ask') return next()
  const guard = outboundGuardFor(exec.agent, exec)
  if (!guard.asks(target)) return next()
  guard.notePrompted(exec, target)
  return Promise.resolve({ kind: 'ask', reason: OUTBOUND_REASON.en, displayReason: OUTBOUND_REASON })
}

/** 挂到工具管线上：放行后的调用记为已确认，工具结果记为读过的外部内容。 */
export function applyOutboundGuard(ctx) {
  ctx.on('tools/pre-execute', (exec, next) => decideFetchPermission(ctx, exec, next))
  // 只有放行的调用才会走到 tools/execute：pre-execute 问过的这次调用走到这里，说明用户点了允许。
  // 没问过的不记：并行调用里，pre-execute 时还没读过外部内容、execute 时已经读过的，用户并没有确认过。
  ctx.on('tools/execute', (exec, next) => {
    const target = exec.agent ? outboundTarget(exec.name, exec.arguments) : undefined
    if (target !== undefined) outboundGuardFor(exec.agent).approveIfPrompted(exec, target)
    return next()
  })
  ctx.on('tools/result', (exec, result) => {
    // 失败和被拒绝的调用没有读到内容；它们的报错里可能带着被拒绝的网址，不能算作见过的链接。
    if (exec.agent && result?.isError === false && bringsExternalContent(exec.name)) outboundGuardFor(exec.agent).record([result.value, result.content])
  })
}
