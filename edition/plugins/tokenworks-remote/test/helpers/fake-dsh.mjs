// 测试用的假 DSH：实现 lib/dsh/adapter.js 的接口，事件形状照 §14 在 rc.5 Host 里录下来的写。
// 回合按脚本一步步追加事件；cancel 被调用就记下来（断线不停回合的测试要求它一次都没被调用）。
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'

const call = args => JSON.stringify(args)

export class FakeDsh extends EventEmitter {
  constructor({ stepMs = 50 } = {}) {
    super()
    this.stepMs = stepMs
    this.sessions = new Map()
    this.cancelCalls = []
    this.prompts = []
    this.approvalListeners = []
    this.questionListeners = []
    this.policy = new Map()
    this.presets = new Map()
    this.sandbox = new Map()
    this.workspace = { id: 'w1', title: '论文', path: '/workspace/thesis', sessionIds: [] }
  }

  session(sessionId) {
    let session = this.sessions.get(sessionId)
    if (!session) {
      session = { sessionId, events: [], running: false, updatedAt: Date.now(), title: '', followers: new Set(), turn: 0 }
      this.sessions.set(sessionId, session)
      this.workspace.sessionIds.push(sessionId)
      this.#append(session, 'permission/preset', { preset: 'workspace-write' })
      this.#append(session, 'approval/policy', { policy: this.policy.get(sessionId) ?? 'ask' })
    }
    return session
  }

  #append(session, type, data, extra = {}) {
    const event = { seq: session.events.length, type, time: Date.now(), data, ...extra }
    session.events.push(event)
    session.updatedAt = event.time
    for (const follower of session.followers) follower.push({ type: 'event', event })
    return event
  }

  #stream(session, frame) { for (const follower of session.followers) follower.push({ type: 'assistant-stream', frame }) }

  // ---- adapter ----

  async list() {
    return [...this.sessions.values()].map(session => ({
      sessionId: session.sessionId, updatedAt: session.updatedAt, running: session.running, blank: false, agentAvailable: true, cwd: '/workspace/thesis',
      projections: { kind: 'sequenced', asOfSeq: session.events.length - 1, values: { title: session.title, modelSelection: { lastUsed: { provider: 'ustc', model: 'smart' } }, permissions: { currentValue: this.presets.get(session.sessionId) ?? 'workspace-write' }, userQuestions: { active: [], settled: [] } } },
    }))
  }

  async search() { return [] }
  async modelCatalog() { return { default: { provider: 'ustc', model: 'smart' }, groups: [{ id: 'ustc', name: '学校', models: [{ id: 'smart', name: 'DeepSeek V4' }] }] } }
  async selectModel() {}
  workspaces() { return [this.workspace] }
  async approvalPolicy(sessionId) { return this.policy.get(sessionId) ?? 'ask' }
  async sandboxMode(sessionId) { return this.sandbox.get(sessionId) ?? 'workspace-write' }
  async setPreset(sessionId, name) { this.presets.set(sessionId, name) }
  async answerLate() {}
  onSessionEvents(handler) { this.on('session', handler); return () => this.off('session', handler) }
  onApproval(listener) { this.approvalListeners.unshift(listener); return () => { this.approvalListeners = this.approvalListeners.filter(entry => entry !== listener) } }
  onQuestion(listener) { this.questionListeners.unshift(listener); return () => { this.questionListeners = this.questionListeners.filter(entry => entry !== listener) } }

  async readLog(sessionId, { throughSeq } = {}) {
    const session = this.sessions.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not-found' })
    return session.events.filter(event => throughSeq === undefined || event.seq <= throughSeq)
  }

  follow(sessionId, signal) {
    const session = this.sessions.get(sessionId)
    const queue = []
    let wake
    const follower = { push: frame => { queue.push(frame); wake?.() } }
    return {
      [Symbol.asyncIterator]: () => {
        if (!session) return { next: () => Promise.reject(Object.assign(new Error('session not found'), { code: 'not-found' })) }
        queue.push({ type: 'snapshot', cursor: session.events.length - 1, records: [] })
        session.followers.add(follower)
        signal.addEventListener('abort', () => { session.followers.delete(follower); wake?.() }, { once: true })
        return {
          next: async () => {
            for (;;) {
              if (signal.aborted) return { done: true }
              if (queue.length) return { value: queue.shift(), done: false }
              await new Promise(resolve => { wake = resolve })
            }
          },
        }
      },
    }
  }

  async create() {
    const sessionId = `session-${randomUUID()}`
    this.session(sessionId)
    this.emit('session', 'added', sessionId)
    return sessionId
  }

  async cancel(sessionId) {
    this.cancelCalls.push(sessionId)
    const session = this.sessions.get(sessionId)
    if (session) session.cancelled = true
  }

  /** 脚本：text 里的 STEPS:n 跑 n 个工具步骤；APPROVAL 加一个要审批的步骤；QUESTION 加一个提问。 */
  async prompt({ requestId, sessionId, content }) {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('session not found')
    this.prompts.push({ requestId, sessionId })
    if (session.events.some(event => event.type === 'user/message' && event.data.source?.rpcId === requestId)) return { accepted: true }
    void this.#run(session, requestId, content)
    return { accepted: true }
  }

  async #run(session, requestId, content) {
    const text = content.map(part => part.text ?? '').join('')
    const steps = Number(/STEPS:(\d+)/.exec(text)?.[1] ?? 1)
    const wait = () => new Promise(resolve => setTimeout(resolve, this.stepMs))
    session.running = true
    this.emit('session', 'status', session.sessionId, true)
    session.turn += 1
    this.#append(session, 'turn/start', { turn: session.turn })
    this.#append(session, 'user/message', { content, source: { kind: 'user', rpcId: requestId }, role: 'user' }, { surfaceOp: 'append' })
    if (!session.title) { session.title = text.slice(0, 20); this.#append(session, 'session/title', { title: session.title }) }
    const plan = [...Array.from({ length: steps }, (_, index) => ({ kind: 'tool', index })), ...(/APPROVAL/.test(text) ? [{ kind: 'approval' }] : []), ...(/QUESTION/.test(text) ? [{ kind: 'question' }] : [])]
    let callNumber = 0
    for (const step of plan) {
      if (session.cancelled) break
      await wait()
      const callId = `call_${session.turn}_${++callNumber}`
      if (step.kind === 'question') {
        const args = { questions: [{ id: 'q1', question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] }] }
        this.#append(session, 'tool/call', { turn: session.turn, callId, name: 'ask_user_question', arguments: call(args) })
        const answer = await this.#waterfall(this.questionListeners, { questions: args.questions, agent: { session: { header: { id: session.sessionId } } }, signal: new AbortController().signal }, () => new Promise(() => {}))
        this.#append(session, 'tool/result', { turn: session.turn, message: { role: 'tool', toolCallId: callId, content: [{ type: 'text', text: call(answer) }], isError: false } }, { surfaceOp: 'append' })
        continue
      }
      const command = step.kind === 'approval' ? 'rm -rf build/' : `sleep 1; echo ${step.index}`
      this.#append(session, 'tool/call', { turn: session.turn, callId, name: 'bash', arguments: call({ description: `Step ${callNumber}`, command }) })
      let denied = false
      if (step.kind === 'approval') {
        const id = randomUUID()
        this.#append(session, 'approval/asked', { id, toolName: 'bash', callId, reason: 'escalate' })
        const desktop = new Promise(resolve => { this.desktopAnswer = resolve })
        const outcome = await this.#waterfall(this.approvalListeners, { agent: { session: { header: { id: session.sessionId } } }, toolName: 'bash', callId, reason: 'escalate', signal: new AbortController().signal }, () => desktop)
        this.#append(session, 'approval/decided', { id, outcome })
        denied = outcome !== 'allowed-once'
      }
      await wait()
      this.#append(session, 'tool/result', { turn: session.turn, message: { role: 'tool', toolCallId: callId, content: [{ type: 'text', text: denied ? 'denied' : 'done' }], isError: denied } }, { surfaceOp: 'append' })
    }
    const attemptId = `${session.sessionId}:${session.turn}`
    this.#stream(session, { type: 'start', attemptId, startedAfterSeq: session.events.length - 1, turn: session.turn })
    for (const piece of ['完成', '了。']) { await wait(); this.#stream(session, { type: 'chunk', attemptId, chunk: { type: 'text-delta', text: piece } }) }
    const committed = this.#append(session, 'assistant/message', { turn: session.turn, message: { role: 'assistant', content: [{ type: 'text', text: '完成了。' }] } }, { surfaceOp: 'append' })
    this.#stream(session, { type: 'end', attemptId, outcome: { kind: 'committed', eventType: 'assistant/message', seq: committed.seq } })
    this.#append(session, 'turn/end', { turn: session.turn, reason: { kind: session.cancelled ? 'cancelled' : 'completed' } })
    session.cancelled = false
    session.running = false
    this.emit('session', 'status', session.sessionId, false)
  }

  async #waterfall(listeners, req, last) {
    const chain = index => (index < listeners.length ? listeners[index](req, () => chain(index + 1)) : last())
    return chain(0)
  }
}
