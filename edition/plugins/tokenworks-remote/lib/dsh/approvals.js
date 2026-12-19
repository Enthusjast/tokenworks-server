// 审批和提问的竞答（MOBILE-BRIDGE.md §7）。
//
// 挂在 DSH 的 approval/request、user-questions/request 瀑布最前面（prepend），做法和 dsh-wechat 相同：
// 同时交给桌面窗口（next()）和手机，先答的生效；手机先答时中止交给 next() 的那份信号，桌面卡片随之收起（§14 第 2 项）。
//
// 硬性要求（§6.2）：这里的一切和手机连接无关。只要「允许手机远程」开着，每一项一出现就登记；
// 手机断开只是不再收到推送，**绝不替手机回答 cancelled、rejected 或 unavailable**。
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { CompanionError, truncateBytes } from '../util.js'
import { approvalCategory, byFor, describeTool } from './translate.js'

const DETAIL_BYTES = 8 * 1024
const KEEP_RESOLVED_MS = 10 * 60_000
/** approval/asked 总在请求之后落盘；留一点余量给时钟取整。早于这个的 approval/asked 不是这次请求的。 */
const CLAIM_SLACK_MS = 1000

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function sessionIdOf(req) {
  return req?.agent?.session?.header?.id ?? req?.agent?.session?.id ?? req?.agent?.id
}

/**
 * 双向控制字符和看不见的格式字符（Unicode Cf 类，含 U+200B–U+200F、U+202A–U+202E、U+2066–U+2069、U+FEFF、U+00AD、U+061C、U+180E）
 * 换成看得见的 ⟦U+202E⟧，免得命令在手机上显示得和实际执行的不一样。换行和制表符不是 Cf，原样保留。
 */
export function revealInvisible(text) {
  return text.replace(/[\p{Cf}\u180e]/gu, char => `⟦U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟧`)
}

/**
 * 越出沙箱的申请（DSH 的 bash、run_code、write、edit 都带 sandbox_permissions 和 justification）：放在详情最前面，
 * 手机上一眼能看到这不是普通的沙箱内操作。旧版手机只显示文字，不需要改协议。
 */
function escalationLines(args) {
  const lines = []
  const permissions = args.sandbox_permissions
  if (permissions !== undefined && permissions !== null && permissions !== '') {
    lines.push(`⚠ 申请越出沙箱执行（sandbox_permissions: ${typeof permissions === 'string' ? permissions : JSON.stringify(permissions)}）`)
  }
  if (typeof args.justification === 'string' && args.justification.trim()) lines.push(`理由：${args.justification}`)
  return lines
}

function parseArguments(rawArguments) {
  if (rawArguments === undefined) return undefined
  try { return typeof rawArguments === 'string' ? JSON.parse(rawArguments) : rawArguments } catch { return undefined }
}

/**
 * 这条审批是不是只能在电脑上允许；是的话给出原因（companion-v1 §4.4 desktopOnly、desktopOnlyReason，
 * remote-trust.md §4.4，评审高 1）。负责人 2026-12-10 放宽：越出沙箱的申请不再算，见 isEscalation。按顺序取第一条：
 * - full-access：会话实际生效的沙箱是完全权限，或者读不出来（命令本来就不受沙箱限制）；
 *   以及插件管理（DSH 的 plugin_manager 工具：安装、启用、停用、移除插件，负责人 2026-12-12 定）。它申请的也是越出沙箱，
 *   但装上的宿主插件在沙箱外的宿主进程里常驻、对所有会话生效，比放行一条命令重得多，只能在电脑上允许；
 * - settings：操作碰到 DSH 的数据目录（审批、权限、预设、插件配置和凭据都在这里）：文件路径、工作目录、命令、程序或文本
 *   参数里出现这个目录（见 touchesSettings）。比较前展开 ~、$HOME、%APPDATA%、$env:APPDATA、$DSH_HOME 等常见写法，
 *   去掉引号和转义空格，macOS 和 Windows 上不分大小写，另外按数据目录的目录名（打包版是 tokenworks-desktop-harness）认。
 *   这一条仍然只是按文本判断：变量拼接、通配符、编码过的路径、脚本运行时算出来的路径都挡不住，只能拦下常见的直接写法；
 * - hidden-characters：参数里有手机上会被显示成 ⟦U+…⟧ 的字符（负责人 11-30 定，docs/notes/2026-11-30-approval-hidden-characters.md）：
 *   命令和联网类出现任何一个；任何类别出现强制方向或隔离符（U+202A–U+202E、U+2066–U+2069）。
 *   写文件里常见的零宽连接符（组合表情）、方向标记、软连字符只在手机上标出来，不拦。
 * @param {{ toolName?: string, rawArguments?: unknown, reason?: unknown, sandbox?: string | null, settingsRoots?: string[],
 *   pathEnvironment?: PathEnvironment }} input
 *   sandbox 为 null 表示读不出来；undefined 表示调用方不提供（测试、无界面）。pathEnvironment 不给时取本机的（defaultPathEnvironment）。
 * @returns {'full-access' | 'settings' | 'hidden-characters' | null}
 */
/** 管理宿主插件的工具：审批只能在电脑上允许（见 desktopOnlyReason）。 */
const PLUGIN_MANAGEMENT_TOOLS = new Set(['plugin_manager'])

export function desktopOnlyReason({ toolName, rawArguments, sandbox, settingsRoots = [], pathEnvironment }) {
  if (sandbox === null || sandbox === 'danger-full-access') return 'full-access'
  if (PLUGIN_MANAGEMENT_TOOLS.has(toolName)) return 'full-access'
  if (touchesSettings(rawArguments, settingsRoots, pathEnvironment ?? defaultPathEnvironment())) return 'settings'
  if (hasHiddenCharacters(approvalCategory(toolName, rawArguments), rawArguments)) return 'hidden-characters'
  return null
}

/**
 * @typedef {{ platform: string, home?: string, appData?: string, localAppData?: string, dshHome?: string }} PathEnvironment
 * 展开路径写法用的本机值。appData 与 Electron 的 app.getPath('appData') 一致：Windows 是 %APPDATA%，
 * macOS 是 ~/Library/Application Support，Linux 是 $XDG_CONFIG_HOME 或 ~/.config。
 */
export function defaultPathEnvironment({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const appData = platform === 'win32' ? env.APPDATA || path.win32.join(home, 'AppData', 'Roaming')
    : platform === 'darwin' ? path.posix.join(home, 'Library', 'Application Support')
      : env.XDG_CONFIG_HOME || path.posix.join(home, '.config')
  const localAppData = platform === 'win32' ? env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local') : undefined
  return { platform, home, appData, localAppData, dshHome: env.DSH_HOME || undefined }
}

/** 会写到路径的参数字段。args 是数组时拼成一行（各工具的 argv 写法）。 */
const PATH_FIELDS = ['file_path', 'path', 'workdir', 'command', 'code', 'text', 'cmd', 'script', 'args']

function pathTexts(args) {
  const out = []
  for (const key of PATH_FIELDS) {
    const value = args[key]
    if (typeof value === 'string') out.push(value)
    else if (Array.isArray(value)) out.push(value.filter(item => typeof item === 'string').join(' '))
  }
  return out
}

/**
 * 把命令或路径文本展开成可以和数据目录比较的样子（审计 L-3）：去掉反斜杠转义的空格和引号，展开 ~、$HOME、${HOME}、
 * %APPDATA%、%LOCALAPPDATA%、$env:APPDATA、$env:LOCALAPPDATA、$DSH_HOME（以及 USERPROFILE），反斜杠统一成 /、合并重复的 /，
 * macOS 和 Windows 上转成小写。展开不了的变量原样留下。
 */
export function normalizePathText(text, environment) {
  const { home, appData, localAppData, dshHome } = environment
  const variables = { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, DSH_HOME: dshHome }
  const lookup = (match, name) => variables[name] ?? match
  let out = String(text)
    .replace(/\\(?=[ '"])/gu, '')
    .replace(/["'`]/gu, '')
    .replace(/%([A-Za-z_]+)%/gu, (match, name) => lookup(match, name.toUpperCase()))
    .replace(/\$env:([A-Za-z_]+)/giu, (match, name) => lookup(match, name.toUpperCase()))
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu, (match, braced, bare) => lookup(match, braced ?? bare))
  if (home) out = out.replace(/(^|[\s=:;,|&(<>])~(?=[/\\]|$|[\s;|&)<>])/gu, (match, before) => before + home)
  out = out.replaceAll('\\', '/').replace(/\/{2,}/gu, '/')
  return foldsCase(environment.platform) ? out.toLowerCase() : out
}

function foldsCase(platform) { return platform === 'darwin' || platform === 'win32' }

function escapeRegExp(text) { return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') }

/**
 * 参数里出现 DSH 数据目录（desktopOnlyReason 的 settings 一条）：展开后的文本包含数据目录，或者出现数据目录的目录名
 * 作为一段路径（打包版的 tokenworks-desktop-harness，从 settingsRoots 推出，不写死）。解析不了的参数按原文整体比较。
 */
export function touchesSettings(rawArguments, settingsRoots, environment = defaultPathEnvironment()) {
  const roots = settingsRoots.filter(root => typeof root === 'string' && root)
  if (!roots.length) return false
  const args = parseArguments(rawArguments)
  const texts = args && typeof args === 'object' ? pathTexts(args) : typeof rawArguments === 'string' ? [rawArguments] : []
  if (!texts.length) return false
  const normalized = texts.map(text => normalizePathText(text, environment))
  for (const root of roots) {
    const target = normalizePathText(root, environment).replace(/\/+$/u, '')
    if (!target) continue
    if (normalized.some(text => text.includes(target))) return true
    const name = target.split('/').at(-1)
    if (!name || name === '.' || name === '..' || name.endsWith(':')) continue
    const segment = new RegExp(`(?:^|[/\\s=:;,|&(<>])${escapeRegExp(name)}(?=$|[/\\s;,|&)<>])`, 'u')
    if (normalized.some(text => segment.test(text))) return true
  }
  return false
}

export function isDesktopOnly(input) { return desktopOnlyReason(input) !== null }

/**
 * 提权审批（计划 §10.5）：越出沙箱的申请，或只能在电脑上允许的申请，放行前必须经过 owner 口令。
 * 手机、桌面窗口和命令行三条路都一样，区别只是谁带口令来。
 */
export function isPrivileged(record) { return record?.escalation === true || record?.desktopOnly === true }

/**
 * 工具申请越出沙箱执行（companion-v1 §4.4 escalation，负责人 2026-12-10）：参数带 sandbox_permissions
 * （DSH 的 bash、run_code、write、edit 都用这个字段），或审批理由是 DSH 沙箱升级的固定写法
 * （`escalate sandbox to <mode>: …`，取不到参数时靠它）。手机可以允许，但要明确提示。
 */
export function isEscalation({ rawArguments, reason }) {
  if (typeof reason === 'string' && /^escalate sandbox to /u.test(reason)) return true
  const args = parseArguments(rawArguments)
  const permissions = args && typeof args === 'object' ? args.sandbox_permissions : undefined
  return permissions !== undefined && permissions !== null && permissions !== ''
}

const ANY_HIDDEN = /[\p{Cf}\u180e]/u
const DIRECTION_OVERRIDE = /[\u202a-\u202e\u2066-\u2069]/u

/** 参数里的全部字符串（JSON 里这些字符可能写成 \u202e，所以先解析再看）；解析不了时就是原文。 */
function argumentStrings(rawArguments) {
  const args = parseArguments(rawArguments)
  if (args === undefined) return typeof rawArguments === 'string' ? [rawArguments] : []
  const out = []
  const walk = value => {
    if (typeof value === 'string') out.push(value)
    else if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => { out.push(key); walk(item) })
  }
  walk(args)
  return out
}

/** isDesktopOnly 的看不见字符一条：命令和联网类有任何一个，或任何类别有强制方向和隔离符。 */
export function hasHiddenCharacters(category, rawArguments) {
  const pattern = category === 'command' || category === 'network' ? ANY_HIDDEN : DIRECTION_OVERRIDE
  return argumentStrings(rawArguments).some(text => pattern.test(text))
}

/** 把手机上看到的内容（命令、文件路径……）取出来，截到 8 KiB。 */
export function approvalDetail(toolName, rawArguments) {
  if (rawArguments === undefined) return undefined
  let args
  try { args = typeof rawArguments === 'string' ? JSON.parse(rawArguments) : rawArguments } catch { args = undefined }
  let text
  if (args && typeof args === 'object') {
    const header = escalationLines(args)
    let body
    if (typeof args.command === 'string') {
      const extra = []
      if (typeof args.workdir === 'string' && args.workdir) extra.push(`工作目录：${args.workdir}`)
      if (args.run_in_background === true) extra.push('在后台运行')
      body = [...extra, ...(extra.length ? [''] : []), args.command].join('\n')
    } else if (typeof args.file_path === 'string' && typeof args.content === 'string') body = `${args.file_path}\n\n${args.content}`
    else body = JSON.stringify(args, null, 2)
    text = header.length ? `${header.join('\n')}\n\n${body}` : body
  } else text = String(rawArguments)
  // 先替换看不见的字符再截断：截断按替换后的字节数算，truncated 如实反映手机拿到的是不是全文。
  return truncateBytes(revealInvisible(text), DETAIL_BYTES)
}

export class ApprovalBroker {
  #hub
  #log
  #records = new Map()
  #questions = new Map()

  #sandboxMode
  #settingsRoots
  #pathEnvironment

  /**
   * @param {{hub: import('./sessions.js').SessionHub, enabled: () => boolean, onChange: (event: object) => void,
   *   answerLate: (record: object, answers: object) => Promise<void>, log?: Function,
   *   sandboxMode?: (sessionId: string) => Promise<string | undefined>, settingsRoots?: () => string[],
   *   pathEnvironment?: () => import('./approvals.js').PathEnvironment}} options
   *   sandboxMode：会话实际生效的沙箱（DshAdapter.sandboxMode），判断 desktopOnly 用；不提供时不按沙箱判断（只在测试里）。
   *   pathEnvironment：展开 ~、$HOME、%APPDATA% 用的本机值，不提供时取本机的（测试里注入）。
   */
  constructor({ hub, enabled, onChange, answerLate, log, sandboxMode, settingsRoots, pathEnvironment, requireOwnerApproval }) {
    this.#hub = hub
    this.enabled = enabled
    this.onChange = onChange
    this.answerLate = answerLate
    this.#log = log
    this.#sandboxMode = sandboxMode
    this.#settingsRoots = settingsRoots ?? (() => [])
    this.#pathEnvironment = pathEnvironment ?? (() => defaultPathEnvironment())
    // 桌面窗口答了「允许」的提权审批：先要 owner 口令（计划 §10.5）。由插件注入；不提供时桌面照旧直接放行。
    this.requireOwnerApproval = requireOwnerApproval
    hub.claimApproval = claim => this.#claim(claim)
  }

  pendingApprovals() { return [...this.#records.values()].filter(record => record.state === 'pending' && !record.phoneDetached) }
  /** 还在等答复的全部审批（手机那一侧撤掉的不算；确认中心和 CLI 看的是电脑上还在等的）。 */
  pendingRecords() { return [...this.#records.values()].filter(record => record.state === 'pending') }
  /** 全部审批记录：还在等的和最近刚结束的。 */
  approvalRecords() { return [...this.#records.values()] }
  approvalRecord(id) { return this.#records.get(id) }
  pendingQuestions() { return [...this.#questions.values()].filter(record => (record.state === 'open' || record.state === 'late') && !record.phoneDetached) }

  /** 审计里记下审批属于哪个会话，设置页的「最近操作」显示会话名。 */
  approvalSession(id) { return this.#records.get(id)?.sessionId }

  /** 审计和电脑上的通知要的几项（审计 M-2(a)）：工具名、类别、是不是越出沙箱的申请。没有这条审批时返回 undefined。 */
  approvalFacts(id) {
    const record = this.#records.get(id)
    if (!record) return undefined
    return { sessionId: record.sessionId, toolName: record.toolName || 'tool', category: record.category, escalation: record.escalation === true }
  }

  /** questions.answer 先要知道提问属于哪个会话，才能核对这个会话的审批设置（companion-host #requireApproval）。 */
  questionSession(id) { return this.#questions.get(id)?.sessionId }

  /**
   * 翻译器看到一条 approval/asked：找出它对应的那次请求，返回请求的协议 id（translate.js approvalIdFor）。
   * 已经认领过的 DSH 审批 id 返回同一个；否则按先后取同一会话、同一 callId、还没被认领的最早一次请求。
   */
  #claim({ sessionId, dshId, callId, toolName, time }) {
    if (typeof dshId !== 'string') return undefined
    for (const record of this.#records.values()) if (record.dshId === dshId && record.sessionId === sessionId) return record.id
    if (!callId) return undefined
    for (const record of this.#records.values()) {
      if (record.dshId || record.sessionId !== sessionId || record.callId !== callId) continue
      if (toolName && record.toolName && record.toolName !== String(toolName)) continue
      if (Number.isFinite(time) && time < record.createdAt - CLAIM_SLACK_MS) continue
      record.dshId = dshId
      return record.id
    }
    return undefined
  }

  #prune() {
    const cutoff = Date.now() - KEEP_RESOLVED_MS
    for (const [id, record] of this.#records) if (record.resolvedAt && record.resolvedAt < cutoff) this.#records.delete(id)
    for (const [id, record] of this.#questions) if (record.resolvedAt && record.resolvedAt < cutoff) this.#questions.delete(id)
  }

  /** approval/request 瀑布的监听器。 */
  async onApproval(req, next) {
    if (!this.enabled()) return next()
    const sessionId = sessionIdOf(req)
    if (!sessionId) return next()
    this.#prune()
    // 每次请求一个新的随机 id（§7.2），不由 callId 推出：同一个 callId 第二次请求审批（先沙箱内、再越出沙箱）时，
    // 手机对第一次的迟到回答只会得到 already-resolved，落不到第二次上。
    // 在任何 await 之前登记：翻译器看到这次的 approval/asked 时要能认领到它（#claim）。
    const record = {
      id: `ap_${randomUUID()}`,
      sessionId,
      sessionTitle: '',
      callId: req.callId ?? '',
      toolName: String(req.toolName ?? ''),
      createdAt: Date.now(),
      state: 'preparing',
      phone: deferred(),
    }
    this.#records.set(record.id, record)
    let translator
    try { translator = await this.#hub.translateOnce(sessionId) } catch (error) {
      this.#log?.('warn', `approval context unavailable: ${error?.message ?? error}`)
    }
    // 工具调用的参数在审批之前已经落盘（§14 第 7 项）。
    const findTool = source => req.callId ? [...(source?.items.values() ?? [])].find(item => item.kind === 'tool-call' && item.callId === req.callId) : undefined
    let tool = findTool(translator)
    // 已开的视图可能还没处理到这次工具调用：直接读一次日志（参数在审批之前已落盘，§14 第 7 项）。
    if (!tool && req.callId) tool = findTool(await this.#hub.translateFresh(sessionId).catch(() => undefined))
    const { title } = describeTool(req.toolName, tool?.rawArguments)
    let sandbox
    if (this.#sandboxMode) {
      try { sandbox = await this.#sandboxMode(sessionId) } catch { sandbox = null }
    }
    const onlyOnDesktop = desktopOnlyReason({ toolName: req.toolName, rawArguments: tool?.rawArguments, sandbox, settingsRoots: this.#settingsRoots(), pathEnvironment: this.#pathEnvironment() })
    Object.assign(record, {
      desktopOnly: onlyOnDesktop !== null,
      desktopOnlyReason: onlyOnDesktop ?? undefined,
      escalation: isEscalation({ rawArguments: tool?.rawArguments, reason: req.reason }),
      category: approvalCategory(req.toolName, tool?.rawArguments),
      title,
      detail: approvalDetail(req.toolName, tool?.rawArguments),
      reason: typeof req.displayReason?.zh === 'string' ? req.displayReason.zh : typeof req.reason === 'string' ? req.reason : undefined,
      state: 'pending',
    })

    const guiAbort = new AbortController()
    const original = req.signal
    if (original) {
      if (original.aborted) guiAbort.abort(original.reason)
      else original.addEventListener('abort', () => guiAbort.abort(original.reason), { once: true })
    }
    req.signal = guiAbort.signal
    this.onChange({ type: 'approval.add', record })

    const gui = Promise.resolve().then(() => next()).then(outcome => ({ source: 'desktop', outcome }), () => ({ source: 'desktop', outcome: 'unavailable' }))
    const winner = await Promise.race([gui, record.phone.promise.then(answer => ({ source: 'remote', ...answer }))])
    void gui.catch(() => undefined)
    if (winner.source === 'remote') guiAbort.abort(new Error('tokenworks-remote: answered on a phone'))
    let outcome = winner.outcome
    let by
    if (winner.source === 'remote') by = winner.answerer ?? { kind: 'device', deviceId: winner.deviceId }
    else if (original?.aborted || outcome === 'cancelled') { by = { kind: 'system' }; outcome = 'cancelled' }
    else by = { kind: 'desktop' }
    if (by.kind === 'desktop' && outcome === 'allowed-once' && isPrivileged(record) && this.requireOwnerApproval) {
      // 提权审批：桌面窗口答了允许还不算，先要 owner 口令（计划 §10.5）。取消、过期、口令连错都按取消收场。
      // 记下「这条确认是桌面窗口在等」：同一条确认被手机那一侧抢先登记过时，确认后由这里收场，不让手机那一侧再代答一次。
      record.ownerSource = 'desktop'
      try { await this.requireOwnerApproval(record, { kind: 'desktop' }) }
      catch (error) {
        this.#log?.('info', `owner confirmation for approval ${record.id} was not granted: ${error?.code ?? error?.message ?? error}`)
        by = { kind: 'system' }
        outcome = 'cancelled'
      }
    }
    // 等 owner 口令的时候，别处（手机那一侧确认后的代答）可能已经定了。
    if (record.state !== 'pending') return record.state === 'allowed' ? 'allowed-once' : record.state === 'rejected' ? 'rejected' : 'cancelled'
    this.#settle(record, outcome, by)
    return outcome
  }

  #settle(record, outcome, by) {
    if (record.state !== 'pending') return
    record.state = outcome === 'allowed-once' ? 'allowed' : outcome === 'rejected' ? 'rejected' : 'cancelled'
    record.by = by
    record.resolvedAt = Date.now()
    if (by.kind === 'device') this.#hub.index(record.sessionId).recordAnswer(record.id, by)
    this.onChange({ type: 'approval.resolved', record })
  }

  /**
   * approvals.answer（companion-v1 §5.5）。同步地检查并改状态，没有 await，所以两台手机同时答时谁先被处理谁赢（§7.3）。
   * @param {string} id 审批 id
   * @param {'allow-once' | 'reject'} decision
   * @param {string} [deviceId] 回答的手机；命令行回答时不传
   * @param {{by?: {kind: string, deviceId?: string}, ownerConfirmed?: boolean}} [options] by 换成命令行；ownerConfirmed 表示 owner 口令已经核对过
   */
  answerApproval(id, decision, deviceId, { by, ownerConfirmed = false } = {}) {
    const record = this.#records.get(id)
    if (!record || record.state === 'preparing') throw new CompanionError('not-found', 'Approval not found')
    if (record.state !== 'pending') {
      throw new CompanionError('already-resolved', 'Approval was already resolved', { details: { outcome: record.state, by: byFor(record.by, deviceId) } })
    }
    const answerer = by ?? { kind: 'device', deviceId }
    if (answerer.kind === 'device' && record.phoneDetached) throw new CompanionError('not-found', 'Approval not found')
    if (decision === 'allow-once' && isPrivileged(record) && !ownerConfirmed) {
      // 提权审批必须经过 owner 口令（计划 §10.5）。调用方（插件）随后登记一条 approval-escalation 确认，owner 确认后才代答。
      throw new CompanionError('forbidden', 'This approval needs the owner passphrase', { details: { reason: 'owner-passphrase-required', approvalId: id } })
    }
    if (answerer.kind === 'device' && decision === 'allow-once' && (!record.detail || record.detail.truncated)) {
      // 详情不完整时手机不能批准（验收 E 节）；手机端本来也会禁用按钮，这里再挡一次。
      throw new CompanionError('forbidden', 'Approval details are incomplete; allow it on the computer')
    }
    const outcome = decision === 'allow-once' ? 'allowed-once' : 'rejected'
    record.phone.resolve({ outcome, deviceId, answerer })
    // 当场定下结果；onApproval 随后看到的已不是 pending，不会再改。第二个回答看到的也不是 pending。
    this.#settle(record, outcome, answerer)
    return { outcome: record.state }
  }

  /** user-questions/request 瀑布的监听器。v1 不认领限时提问（§7.4）。 */
  async onQuestion(req, next) {
    if (!this.enabled()) return next()
    const sessionId = sessionIdOf(req)
    if (!sessionId || !Array.isArray(req.questions)) return next()
    this.#prune()
    let translator
    try { translator = await this.#hub.translateFresh(sessionId) } catch { translator = undefined }
    // 提问请求里没有 callId（§14 第 6 项）：取这个会话最近一个还没回答的提问工具调用。
    const item = translator?.ordered().filter(entry => entry.kind === 'question' && entry.state === 'open').at(-1)
    const record = {
      id: item?.questionId ?? `q_${randomUUID()}`,
      callId: item?.questionId,
      sessionId,
      sessionTitle: '',
      agent: req.agent,
      questions: req.questions.map(question => ({
        id: String(question.id),
        question: String(question.question ?? ''),
        detail: typeof question.detail === 'string' ? question.detail : typeof question.header === 'string' ? question.header : '',
        options: (Array.isArray(question.options) ? question.options : []).map((option, index) => ({
          id: `o${index + 1}`, label: String(option?.label ?? ''), ...(typeof option?.description === 'string' ? { description: option.description } : {}),
        })),
        multiSelect: question.multiSelect === true || question.multi_select === true,
        allowCustom: true,
      })),
      late: false,
      createdAt: Date.now(),
      state: 'open',
      phone: deferred(),
    }
    this.#questions.set(record.id, record)
    const guiAbort = new AbortController()
    const original = req.signal
    if (original) {
      if (original.aborted) guiAbort.abort(original.reason)
      else original.addEventListener('abort', () => guiAbort.abort(original.reason), { once: true })
    }
    req.signal = guiAbort.signal
    this.onChange({ type: 'question.add', record })
    const gui = Promise.resolve().then(() => next()).then(value => ({ source: 'desktop', value }), error => ({ source: 'desktop', error }))
    const winner = await Promise.race([gui, record.phone.promise.then(answer => ({ source: 'device', ...answer }))])
    void gui.catch(() => undefined)
    if (winner.source === 'device') {
      guiAbort.abort(new Error('tokenworks-remote: answered on a phone'))
      this.#resolveQuestion(record, { kind: 'device', deviceId: winner.deviceId })
      return winner.value
    }
    if (winner.error) {
      // 桌面关掉了卡片、回合被停或限时到了：问题不再等待。是不是变成迟答，看日志（§7.4）。
      record.state = 'closing'
      void this.#afterQuestionEnded(record)
      throw winner.error
    }
    this.#resolveQuestion(record, { kind: 'desktop' })
    return winner.value
  }

  async #afterQuestionEnded(record) {
    try {
      const translator = await this.#hub.translateOnce(record.sessionId)
      const item = [...translator.items.values()].find(entry => entry.kind === 'question' && entry.questionId === record.callId)
      if (item?.state === 'late') {
        record.state = 'late'
        record.late = true
        this.onChange({ type: 'question.update', record })
        return
      }
    } catch { /* 读不到就按关闭处理 */ }
    this.#resolveQuestion(record, { kind: 'system' })
  }

  #resolveQuestion(record, by) {
    if (record.state === 'answered' || record.state === 'closed') return
    record.state = by.kind === 'system' ? 'closed' : 'answered'
    record.by = by
    record.resolvedAt = Date.now()
    record.agent = undefined
    this.onChange({ type: 'question.resolved', record })
  }

  /** questions.answer：把协议的选项编号换回 DSH 的选项文字。 */
  async answerQuestion(id, answers, deviceId) {
    const record = this.#questions.get(id)
    if (!record || record.phoneDetached) throw new CompanionError('not-found', 'Question not found')
    if (record.state !== 'open' && record.state !== 'late') {
      if (record.state === 'answering') throw new CompanionError('rate-limited', 'An answer is being delivered', { retryable: true, details: { retryAfterMs: 1000 } })
      throw new CompanionError('already-resolved', 'Question was already answered', { details: { by: byFor(record.by, deviceId) } })
    }
    const converted = []
    for (const answer of answers) {
      const question = record.questions.find(entry => entry.id === answer.questionId)
      if (!question) throw new CompanionError('bad-request', 'Unknown question entry')
      if (!question.multiSelect && answer.selected.length > 1) throw new CompanionError('bad-request', 'Multiple selections are not allowed')
      const labels = answer.selected.map(optionId => question.options.find(option => option.id === optionId)?.label)
      if (labels.some(label => label === undefined)) throw new CompanionError('bad-request', 'Unknown question option')
      converted.push({ id: question.id, selected: labels, ...(answer.custom !== undefined ? { custom: answer.custom } : {}) })
    }
    const value = { answers: converted }
    if (record.state === 'late') {
      record.state = 'answering'
      try { await this.answerLate(record, value) } catch {
        record.state = 'late'
        throw new CompanionError('agent-unavailable', 'The agent cannot take this answer now', { retryable: true })
      }
      this.#resolveQuestion(record, { kind: 'device', deviceId })
      return {}
    }
    record.phone.resolve({ value, deviceId })
    this.#resolveQuestion(record, { kind: 'device', deviceId })
    return {}
  }

  /**
   * 关掉「允许手机远程」（或远程被停掉）：手机那一侧的等待撤掉，只剩桌面（§7.1）。挂着的 phone promise 不再会被 resolve，
   * 之后手机（重新打开远程后）也看不到、答不了这些项；新出现的照常。
   */
  detachPhones() {
    for (const record of this.#records.values()) if (record.state === 'pending' || record.state === 'preparing') record.phoneDetached = true
    for (const record of this.#questions.values()) if (record.state === 'open' || record.state === 'late') record.phoneDetached = true
  }
}
