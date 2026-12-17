// 会话：列表、跟随、续传、分页（MOBILE-BRIDGE.md §5.1、§6.3）。
//
// 每个被手机打开的会话有一个 SessionView：开一条 DSH follow（被动，不唤醒 Agent），翻译成条目，推给订阅它的连接。
// 最后一个订阅者离开时立即中止 follow——DSH 的监听缓冲区没有上限（§14 第 5 项）。
// SessionView 不持有回合：它关闭不影响会话里正在跑的任何东西（§6）。
import { readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { CompanionError } from '../util.js'
import { ItemIndex } from './item-index.js'
import { SessionTranslator, unfinished, wireItem } from './translate.js'

const MAX_REFRESH = 50
const PAGE_LIMIT_MAX = 200

export class SessionView {
  #dsh
  #indexDirectory
  #controller
  #ready
  #subscribers = new Set()
  #closed = false
  #onClose

  constructor({ sessionId, dsh, indexDirectory, onSummaryChange, onClose, claimApproval, log }) {
    this.sessionId = sessionId
    this.#dsh = dsh
    this.#indexDirectory = indexDirectory
    this.#onClose = onClose
    this.onSummaryChange = onSummaryChange
    this.log = log
    this.index = ItemIndex.forSession(indexDirectory, sessionId)
    this.translator = new SessionTranslator({ sessionId, index: this.index, claimApproval })
  }

  get subscriberCount() { return this.#subscribers.size }

  /** 先开 follow 拿到游标 C 和之后的实时事件，再读完整日志到 C 为止，最后接上实时事件（不丢、不重）。 */
  start() {
    this.#ready ??= (async () => {
      this.#controller = new AbortController()
      const iterator = this.#dsh.follow(this.sessionId, this.#controller.signal)[Symbol.asyncIterator]()
      const first = await iterator.next()
      if (first.done || first.value?.type !== 'snapshot') throw new Error('follow did not start with a snapshot')
      const cursor = first.value.cursor
      for (const event of await this.#dsh.readLog(this.sessionId, { throughSeq: cursor })) this.translator.apply(event)
      void this.#pump(iterator)
    })()
    return this.#ready
  }

  async #pump(iterator) {
    try {
      for (;;) {
        const next = await iterator.next()
        if (next.done || this.#closed) break
        const frame = next.value
        let changes = []
        if (frame.type === 'event') changes = this.translator.apply(frame.event)
        else if (frame.type === 'assistant-stream') changes = this.translator.applyStream(frame.frame)
        if (changes.length) this.#broadcast(changes)
        if (frame.type === 'event' && (frame.event.type === 'turn/end' || frame.event.type === 'turn/start' || frame.event.type === 'session/title')) this.onSummaryChange?.(this.sessionId)
      }
    } catch (error) {
      if (!this.#closed) this.log?.('warn', `follow ended: ${error?.message ?? error}`)
    } finally {
      if (!this.#closed) this.#endSubscribers('removed')
    }
  }

  #broadcast(changes) {
    for (const subscriber of this.#subscribers) {
      for (const change of changes) {
        if (change.type === 'delta') subscriber.publish('item.delta', { id: change.id, n: change.n, append: change.append })
        else subscriber.publish(change.type === 'add' ? 'item.add' : 'item.update', wireItem(change.item, subscriber.deviceId))
      }
    }
  }

  publishSummary(summary) {
    for (const subscriber of this.#subscribers) subscriber.publish('session.summary', summary)
  }

  #endSubscribers(reason) {
    for (const subscriber of [...this.#subscribers]) subscriber.publish('sub.end', { reason })
    this.#subscribers.clear()
    this.close()
  }

  attach(subscriber) { this.#subscribers.add(subscriber) }

  detach(subscriber) {
    this.#subscribers.delete(subscriber)
    if (this.#subscribers.size === 0) this.close()
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    this.#subscribers.clear()
    this.#controller?.abort(new Error('no subscribers'))
    this.#onClose?.()
  }

  get closed() { return this.#closed }

  /**
   * sessions.open 的结果（companion-v1 §5.3）。
   * 能给增量就给 delta：sinceSeq 落在这份索引的范围内。否则给 snapshot。
   */
  openResult({ limit = 50, sinceSeq, refresh = [] }, recipient) {
    const ordered = this.translator.ordered()
    const maxSeq = ordered.length ? ordered[ordered.length - 1].seq : this.index.baseSeq
    if (sinceSeq !== undefined && sinceSeq >= this.index.baseSeq && sinceSeq <= Math.max(maxSeq, this.index.baseSeq)) {
      const wanted = new Set(refresh.slice(0, MAX_REFRESH))
      const items = ordered.filter(item => item.seq > sinceSeq || wanted.has(item.id))
      return { mode: 'delta', items: items.map(item => wireItem(item, recipient)) }
    }
    const count = Math.max(1, Math.min(PAGE_LIMIT_MAX, limit))
    const items = ordered.slice(-count)
    return { mode: 'snapshot', items: items.map(item => wireItem(item, recipient)), hasMore: ordered.length > items.length }
  }

  page({ beforeSeq, limit = 50 }, recipient) {
    const candidates = this.translator.ordered().filter(item => item.seq < beforeSeq)
    const items = candidates.slice(-Math.max(1, Math.min(PAGE_LIMIT_MAX, limit)))
    return { items: items.map(item => wireItem(item, recipient)), hasMore: candidates.length > items.length }
  }

  pendingCount() {
    const items = this.translator.ordered()
    return {
      approvals: items.filter(item => item.kind === 'approval' && item.state === 'pending').length,
      questions: items.filter(item => item.kind === 'question' && (item.state === 'open' || item.state === 'late')).length,
    }
  }

  findToolCall(callId) {
    for (const item of this.translator.items.values()) if (item.kind === 'tool-call' && item.callId === callId) return item
    return undefined
  }

  unfinishedIds() { return this.translator.ordered().filter(unfinished).map(item => item.id) }
}

/** 管理所有 SessionView，并把会话摘要、列表做成协议的样子。 */
export class SessionHub {
  #dsh
  #views = new Map()
  #indexDirectory
  #log
  #claim = claim => this.claimApproval?.(claim)

  constructor({ dsh, indexDirectory, log }) {
    this.#dsh = dsh
    this.#indexDirectory = indexDirectory
    this.#log = log
    this.summaryListeners = new Set()
    /** ApprovalBroker 装上：翻译器看到 approval/asked 时认领那次请求的协议 id（translate.js approvalIdFor）。 */
    this.claimApproval = undefined
  }

  /** 打开（或复用）一个会话的实时视图。 */
  async view(sessionId) {
    let view = this.#views.get(sessionId)
    if (!view || view.closed) {
      let created
      created = new SessionView({
        sessionId, dsh: this.#dsh, indexDirectory: this.#indexDirectory, log: this.#log,
        onSummaryChange: id => this.emitSummary(id),
        onClose: () => { if (this.#views.get(sessionId) === created) this.#views.delete(sessionId) },
        claimApproval: this.#claim,
      })
      view = created
      this.#views.set(sessionId, view)
    }
    try { await view.start() } catch (error) {
      view.close()
      if (error?.code === 'not-found' || /not found/i.test(error?.message ?? '')) throw new CompanionError('not-found', 'Session not found')
      throw error
    }
    return view
  }

  /** 一次性读日志并翻译（不开 follow），给不需要实时的地方用，例如审批详情、摘要的 preview。 */
  async translateOnce(sessionId) {
    const open = this.#views.get(sessionId)
    if (open && !open.closed) return open.translator
    const index = ItemIndex.forSession(this.#indexDirectory, sessionId)
    const translator = new SessionTranslator({ sessionId, index, claimApproval: this.#claim })
    for (const event of await this.#dsh.readLog(sessionId, {})) translator.apply(event)
    return translator
  }

  /** 直接读日志翻译，不用已开的视图（视图的实时事件可能还没处理到最新）。 */
  async translateFresh(sessionId) {
    const index = this.index(sessionId)
    const translator = new SessionTranslator({ sessionId, index, claimApproval: this.#claim })
    for (const event of await this.#dsh.readLog(sessionId, {})) translator.apply(event)
    return translator
  }

  existingView(sessionId) {
    const view = this.#views.get(sessionId)
    return view && !view.closed ? view : undefined
  }

  index(sessionId) {
    return this.existingView(sessionId)?.index ?? ItemIndex.forSession(this.#indexDirectory, sessionId)
  }

  async emitSummary(sessionId) {
    for (const listener of this.summaryListeners) {
      try { await listener(sessionId) } catch (error) { this.#log?.('warn', `summary listener failed: ${error?.message ?? error}`) }
    }
  }

  /** 会话在电脑上被删掉了：关掉视图，删掉它的条目编号索引。 */
  forget(sessionId) {
    this.existingView(sessionId)?.close()
    this.#views.delete(sessionId)
    ItemIndex.remove(this.#indexDirectory, sessionId)
  }

  /**
   * 启动时清理已不存在的会话留下的索引（插件没运行时删掉的会话收不到 removed）。
   * 只在会话列表读成功时做；误删一个索引的后果只是那个会话的手机下次拿全量快照，不会丢内容。
   * @returns 删掉的文件数
   */
  async pruneIndexes() {
    if (!this.#indexDirectory) return 0
    let names
    try { names = readdirSync(this.#indexDirectory) } catch { return 0 }
    const sessions = await this.#dsh.list()
    if (!Array.isArray(sessions)) return 0
    const keep = new Set([...sessions.map(item => item.sessionId), ...this.#views.keys()].map(id => ItemIndex.fileName(id)))
    let removed = 0
    for (const name of names) {
      if (!name.endsWith('.jsonl') || keep.has(name)) continue
      rmSync(path.join(this.#indexDirectory, name), { force: true })
      removed += 1
    }
    return removed
  }

  closeAll() {
    for (const view of this.#views.values()) view.close()
    this.#views.clear()
  }
}
