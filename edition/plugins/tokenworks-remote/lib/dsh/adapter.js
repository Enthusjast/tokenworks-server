// 对 DSH 的全部调用都在这里（MOBILE-BRIDGE.md §3、§5.1）。最初按 0.2.2-rc.5 写、形状在 §14 的临时 Host 里实测过；现只支持 DSH 0.3（模型目录走 modelController）。
//
// 硬性要求（§6）：发消息只用进程内的 ctx.sessionController.prompt，信号用模块级、永不中止的 NEVER；
// 不挂 ACP、不经本地 HTTP。这里不出现 agent.cancel；sessionController.cancel 只在 cancel() 里用。
import path from 'node:path'
import { sha256 } from '../util.js'

/** 永不中止的信号：回合不能借用任何会随手机断开而关闭的东西。 */
export const NEVER = new AbortController().signal

const ADDRESS = sessionId => ({ kind: 'session', sessionId })

export class DshAdapter {
  #ctx

  constructor(ctx) { this.#ctx = ctx }

  get #sc() { return this.#ctx.sessionController }

  async list() {
    const { items } = await this.#sc.list({}, NEVER)
    return items
  }

  async search(query) {
    const { items } = await this.#sc.search({ query }, NEVER)
    return items
  }

  async projections(sessionId) {
    const value = await this.#sc.projections({ sessionId }, NEVER)
    return value?.values
  }

  /** 读日志：从头读到 throughSeq（含），按 seq 升序返回事件。用 session/events 往前翻页。 */
  async readLog(sessionId, { throughSeq } = {}) {
    const events = []
    let beforeSeq
    let ordered = true
    for (let guard = 0; guard < 10_000; guard += 1) {
      const page = await this.#sc.events({ address: ADDRESS(sessionId), ...(throughSeq !== undefined ? { throughSeq } : {}), ...(beforeSeq !== undefined ? { beforeSeq } : {}) }, NEVER)
      // 从新到旧追加，避免每读一页都把此前所有事件向后搬一次。
      const start = events.length
      for (let i = page.records.length - 1; i >= 0; i--) {
        const record = page.records[i]
        if (record.type !== 'event') continue
        if (events.length && !(record.event.seq < events.at(-1).seq)) ordered = false
        events.push(record.event)
      }
      if (!page.hasMore || events.length === start) break
      beforeSeq = events.at(-1).seq
    }
    events.reverse()
    if (ordered) return events
    // 页间重叠或乱序时仍按原顺序保留每个编号首个事件，再升序排列。
    const seen = new Set()
    return events.filter(event => !seen.has(event.seq) && seen.add(event.seq)).sort((a, b) => a.seq - b.seq)
  }

  /** 被动跟随（不唤醒 Agent）。中止 signal 就结束，DSH 的缓冲区随之释放。 */
  follow(sessionId, signal) {
    return this.#sc.follow({ address: ADDRESS(sessionId), assistantStream: true }, signal)
  }

  async create({ cwd, workspaceId }) {
    const value = await this.#sc.create(workspaceId ? { workspaceId } : { cwd }, NEVER)
    return value.sessionId
  }

  /** §6.1 最后一行：消息进 Agent 收件箱即返回；回合由 Agent 自己跑，不绑定调用方。 */
  async prompt({ requestId, sessionId, mode, content }) {
    return this.#sc.prompt({ requestId, sessionId, mode, content }, NEVER)
  }

  async cancel(sessionId) {
    return this.#sc.cancel({ sessionId }, NEVER)
  }

  /**
   * 模型目录：设置控制器的 modelController（远程命名空间 models）。它依赖 llm 和
   * agentDefaultModel，没装上时说清楚，不再退回 0.2.2 的 sessionController.modelCatalog（0.3 已删）。
   */
  async modelCatalog() {
    const models = this.#ctx.get('modelController')
    if (typeof models?.catalog !== 'function') throw new Error('DSH modelController 不可用，拿不到模型目录')
    return models.catalog()
  }

  async selectModel(sessionId, provider, model, reasoningEffort) {
    return this.#sc.selectModel({ sessionId, provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }, NEVER)
  }

  async attachment(sessionId, attachment) { return this.#sc.attachment({ sessionId, attachment }, NEVER) }

  /** 工作区：登记过的工作区加上「没有工作区、只有目录」的会话按目录归组（伴侣协议要求每个会话都有 workspaceId）。 */
  workspaces() {
    const registry = this.#ctx.get('workspaceRegistry')
    const list = registry?.list?.() ?? []
    return list.map(workspace => ({
      id: String(workspace.id ?? workspace.workspaceId),
      title: String(workspace.title ?? path.basename(String(workspace.path ?? ''))),
      path: String(workspace.path ?? ''),
      sessionIds: [...(workspace.sessionIds ?? [])],
    }))
  }

  static cwdWorkspace(cwd) {
    const value = String(cwd ?? '')
    return { id: `cwd_${sha256(value).toString('base64url').slice(0, 16)}`, title: path.basename(value) || value || '未分组', path: value }
  }

  /**
   * 会话实际生效的审批设置（§8.2，§14 第 8 项）：
   * `approval.overrideOf(session) ?? approval.config.policy ?? 'ask'`；会话没加载时读日志里最后一条 approval/policy。
   */
  async approvalPolicy(sessionId) {
    const approval = this.#ctx.get('approval')
    const session = this.#ctx.get('agents')?.get?.(sessionId)?.session
    if (session && approval?.overrideOf) return approval.overrideOf(session) ?? approval.config?.policy ?? 'ask'
    const events = await this.readLog(sessionId)
    const last = events.filter(event => event.type === 'approval/policy').at(-1)
    return last?.data?.policy ?? approval?.config?.policy ?? 'ask'
  }

  /**
   * 会话实际生效的沙箱模式（§8.2）：`sandboxPolicy.overrideOf(session) ?? sandboxPolicy.defaultMode`，
   * 和官方 permission-presets 推导预设时用的一样；会话没加载时读日志里最后一条 sandbox/mode。
   * 不看 permission/preset：切换失败时官方也会留下预设标签，标签和实际沙箱可能对不上（2026-11-27 真机联调）。
   */
  async sandboxMode(sessionId) {
    const policy = this.#ctx.get('sandboxPolicy')
    const session = this.#ctx.get('agents')?.get?.(sessionId)?.session
    if (session && policy?.overrideOf) return policy.overrideOf(session) ?? policy.defaultMode ?? this.#ctx.get('shell')?.sandboxMode
    const events = await this.readLog(sessionId)
    const last = events.filter(event => event.type === 'sandbox/mode').at(-1)
    return last?.data?.mode ?? policy?.defaultMode ?? this.#ctx.get('shell')?.sandboxMode
  }

  /**
   * §8.2：这个会话在电脑上是不是跳过了审批。任一条成立就算：
   * 审批设置不是 ask；预设是 auto（交给模型审查）；沙箱是完全权限（命令不受沙箱限制，也就不会因沙箱触发审批）。
   */
  static skipsApprovals({ policy, preset, sandbox }) {
    return policy !== 'ask' || preset === 'auto' || sandbox === 'danger-full-access'
  }

  /** 新建的会话设成需要审批的预设（§8.2）。会话还没有 Agent 时先唤醒。 */
  async setPreset(sessionId, name) {
    const presets = this.#ctx.get('permissionPresets')
    const agents = this.#ctx.get('agents')
    let agent = agents?.get?.(sessionId)
    if (!agent && typeof this.#sc.resolveAgent === 'function') agent = await this.#sc.resolveAgent(sessionId)
    if (!agent?.session || !presets?.set) throw new Error('cannot set the permission preset')
    await presets.set(agent.session, name)
  }

  /** 迟答（§7.4）：问题已不再等待时，回答作为一条新消息送给 agent。 */
  async answerLate(agent, callId, answer) {
    const questions = this.#ctx.get('userQuestions')
    const accepted = await questions.answer(agent, callId, answer)
    if (accepted === false) throw new Error('late answer refused')
  }

  onSessionEvents(handler) {
    const ctx = this.#ctx
    const offs = [
      ctx.on('api-session/added', summary => handler('added', summary?.sessionId, summary)),
      ctx.on('api-session/removed', sessionId => handler('removed', sessionId)),
      ctx.on('api-session/status', (sessionId, running) => handler('status', sessionId, running)),
      ctx.on('api-session/activity', sessionId => handler('activity', sessionId)),
    ]
    return () => { for (const off of offs) off?.() }
  }

  onApproval(listener) { return this.#ctx.on('approval/request', listener, { prepend: true }) }
  onQuestion(listener) { return this.#ctx.on('user-questions/request', listener, { prepend: true }) }
}
