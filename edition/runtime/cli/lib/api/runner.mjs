// 运行执行器（Runtime API）：把一条排队记录变成 Host 会话上的一次完整执行。
//
// 依赖方向固定为 host-api.mjs → runner.mjs → {store, normalize}：
// 存储（runs.mjs）与事件归一化（normalize.mjs）都从外部注入，这里不静态引用它们，
// 测试才能用内存版替身；生产装配在 host-api.mjs。
//
// 不变量：
// 1. 一条运行只在 settle() 里收尾一次（ctx.settled），取消、超时、异常都不会写两遍终态。
// 2. stop() 之后不再碰任何运行记录：留下的「运行中」由下一次 start() 的 markInterrupted 统一处理。
// 3. 落盘前所有对外文本都过 redact()；事件流里的字符串由 normalize 负责涂改。
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { failure } from '../errors.mjs'
import { redact } from '../redact.mjs'

// runs.mjs 里的同名常量：这里不能静态引用存储模块，复制一份并保持一致。
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled'])
/** session/wait 抛这两个码不是失败：接着轮询。 */
const POLL_CODES = new Set(['session/wait-timeout', 'session/observation-ended'])
/** 桥重试过一次还连不上：按 host-unreachable 收尾，调用方可以重试。 */
const UNREACHABLE_CODES = new Set(['rpc-transport', 'connect-refused', 'no-token'])
/** 取消时会话已经没有活的 agent：不是错误，直接按取消收尾。 */
const CANCEL_TOLERATED_CODES = new Set(['session/not-found', 'session/agent-busy'])
/** 事件分页的硬上限：窗口再大也不会无限翻页。 */
const MAX_EVENT_PAGES = 512
const MAX_ERROR_MESSAGE_BYTES = 2048
const TRUNCATION_SUFFIX = '…[truncated]'

function numberOf(value) {
  return Number.isFinite(value) ? value : 0
}

function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

/** 按字节截断（多字节字符不劈开），截断处留标记。 */
function capText(text, maxBytes) {
  const value = String(text)
  if (Buffer.byteLength(value) <= maxBytes) return value
  const budget = maxBytes - Buffer.byteLength(TRUNCATION_SUFFIX)
  let out = ''
  let used = 0
  for (const character of value) {
    const size = Buffer.byteLength(character)
    if (used + size > budget) break
    out += character
    used += size
  }
  return `${out}${TRUNCATION_SUFFIX}`
}

function sameModel(left, right) {
  if (left === null || right === null) return left === right
  return left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}

function defaultSleep(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

/**
 * @param {object} options
 * @param {object} options.layout 路径布局（用 layout.apiRunsDir 之外的部分由 store 自己用）
 * @param {{call: Function}} options.bridge
 * @param {object} options.config `api` 配置段
 * @param {{write: Function}} options.audit
 * @param {object} options.store runs.mjs 的接口
 * @param {object} options.normalize normalize.mjs 的接口
 * @param {(event: object) => void} [options.emit]
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {() => string} [options.randomUUIDImpl]
 */
export function createRunner({ layout, bridge, config, audit, store, normalize, emit = () => {}, now = () => Date.now(), sleep = defaultSleep, randomUUIDImpl = randomUUID }) {
  const maxConcurrentRuns = positiveInteger(config?.maxConcurrentRuns, 4)
  // Host 侧 session/wait 的 timeoutMs 上限是 2147483647；RPC 自己的超时要比它长，否则先被传输层掐掉。
  const waitTimeoutMs = Math.min(positiveInteger(config?.waitTimeoutMs, 20_000), 2_147_483_647)
  const maxRunMs = Number.isInteger(config?.maxRunSeconds) && config.maxRunSeconds > 0 ? config.maxRunSeconds * 1000 : Infinity
  const artifactMaxBytes = Number.isInteger(config?.artifactMaxBytes) && config.artifactMaxBytes >= 0 ? config.artifactMaxBytes : 67_108_864
  const artifactScanMaxFiles = positiveInteger(config?.artifactScanMaxFiles, 20_000)
  const pollIntervalMs = positiveInteger(config?.pollIntervalMs, 250)

  const queue = []          // FIFO：等槽位的运行，按提交顺序
  const active = new Map()  // runId → 执行上下文
  const tasks = new Set()   // 进行中的循环；stop() 等它们全部退出
  const listeners = new Set()
  let stopping = false

  const write = (event, fields) => { audit?.write?.(event, fields) }

  function publish(event) {
    if (event === null || event === undefined) return
    try { emit(event) } catch { /* 注入的 emit 出错不能拖垮运行 */ }
    for (const listener of [...listeners]) {
      try { listener(event) } catch { /* 监听器自己出错不能拖垮运行 */ }
    }
  }

  /** 落一条运行事件；appendEvent 返回 null（事件文件超过上限）时既不发布也不记账。 */
  async function record(run, type, data) {
    const event = await store.appendEvent(layout, run.id, { type, data })
    if (event !== null && event !== undefined) publish(event)
    return event
  }

  /** 可被 stop() 立刻打断的等待：注入的 sleep 不理会 signal 也没关系，这里统一赛一个 abort。 */
  function pauseMs(ctx, ms) {
    return new Promise(resolve => {
      const signal = ctx.controller.signal
      let done = false
      const finish = () => {
        if (done) return
        done = true
        signal.removeEventListener('abort', finish)
        resolve()
      }
      signal.addEventListener('abort', finish, { once: true })
      Promise.resolve().then(() => sleep(ms)).then(finish, finish)
    })
  }

  function createContext(run) {
    const controller = new AbortController()
    let wake
    const woken = new Promise(resolve => { wake = resolve })
    return {
      run,
      controller,
      woken,
      wake: () => wake('woken'),
      sessionId: typeof run.sessionId === 'string' && run.sessionId.length > 0 ? run.sessionId : null,
      cancelRequested: run.cancelRequested === true,
      cancelSent: false,
      settled: false,
      snapshot: { files: new Map(), truncated: false },
    }
  }

  // ---- 工作区快照与产物 -------------------------------------------------

  /**
   * 递归列普通文件：Map<相对路径, size:mtimeMs>。符号链接一律不跟（既不当目录进，也不当文件收）。
   * 超过 artifactScanMaxFiles 就放弃并标记 truncated——产物清单宁可不全，也不能把工作区扫爆。
   */
  async function scanWorkspace(workspace) {
    const files = new Map()
    let truncated = false
    if (typeof workspace !== 'string' || workspace.length === 0) return { files, truncated }
    const pending = ['']
    while (pending.length > 0) {
      const relative = pending.pop()
      let entries
      try { entries = await readdir(path.join(workspace, relative), { withFileTypes: true }) } catch { continue }
      entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      for (const entry of entries) {
        const child = relative === '' ? entry.name : `${relative}/${entry.name}`
        if (entry.isDirectory()) { pending.push(child); continue }
        if (!entry.isFile()) continue
        if (files.size >= artifactScanMaxFiles) return { files, truncated: true }
        let info
        try { info = await lstat(path.join(workspace, child)) } catch { continue }
        files.set(child, `${info.size}:${info.mtimeMs}`)
      }
    }
    return { files, truncated }
  }

  /**
   * 产物 = 呈现过的文件 ∪ 快照之后新增或变过的文件。
   * 只收普通文件、realpath 落在工作区之内、大小不超限；按 realpath 去重，呈现过的优先。
   */
  async function collectArtifacts(workspace, snapshot, presented) {
    const artifacts = []
    const seen = new Set()
    let truncated = snapshot?.truncated === true
    let root
    try { root = await realpath(workspace) } catch { return { artifacts, truncated } }

    const push = async (candidate, source, description) => {
      let info
      try { info = await lstat(candidate) } catch { return }
      if (!info.isFile()) return
      if (info.size > artifactMaxBytes) { truncated = true; return }
      let real
      try { real = await realpath(candidate) } catch { return }
      // 越出工作区（软链、../、绝对路径）的文件一律不收：产物不能让调用方读到工作区之外。
      if (real !== root && !real.startsWith(root + path.sep)) return
      if (seen.has(real)) return
      seen.add(real)
      const relative = path.relative(root, real)
      const artifact = {
        id: `art_${createHash('sha256').update(relative).digest('hex').slice(0, 16)}`,
        path: relative,
        name: path.basename(real),
        bytes: info.size,
        source,
      }
      if (typeof description === 'string' && description.length > 0) artifact.description = description
      artifacts.push(artifact)
    }

    for (const item of presented) {
      if (typeof item?.path !== 'string' || item.path.length === 0) continue
      await push(path.resolve(root, item.path), 'presented', item.description)
    }

    const after = await scanWorkspace(workspace)
    if (after.truncated) truncated = true
    const changed = []
    for (const [relative, stamp] of after.files) {
      if (snapshot?.files?.get(relative) === stamp) continue
      changed.push(relative)
    }
    changed.sort()
    for (const relative of changed) await push(path.join(root, relative), 'workspace', undefined)

    return { artifacts, truncated }
  }

  // ---- 用量与终态 -------------------------------------------------------

  async function readUsage(state) {
    if (state.sessionId !== null) {
      try {
        const projections = await bridge.call('session/projections', { request: { sessionId: state.sessionId } })
        const tokenUsage = projections?.values?.tokenUsage
        if (tokenUsage !== null && typeof tokenUsage === 'object') {
          return {
            uncachedInputTokens: numberOf(tokenUsage.uncachedInputTokens),
            outputTokens: numberOf(tokenUsage.outputTokens),
            cacheReadTokens: numberOf(tokenUsage.cacheReadTokens),
            cacheWriteTokens: numberOf(tokenUsage.cacheWriteTokens),
          }
        }
      } catch { /* 投影取不到（会话已销毁等）就退回按消息累加 */ }
    }
    return summedUsage(state.messages)
  }

  function summedUsage(messages) {
    let seen = false
    const total = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    for (const message of messages) {
      const usage = message.usage
      if (usage === null || usage === undefined) continue
      seen = true
      total.uncachedInputTokens += numberOf(usage.inputTokens)
      total.outputTokens += numberOf(usage.outputTokens)
      total.cacheReadTokens += numberOf(usage.cacheReadTokens)
      total.cacheWriteTokens += numberOf(usage.cacheWriteTokens)
    }
    return seen ? total : null
  }

  /** 最后一个 turn.ended 的结局 → 运行终态。 */
  function classify(state, cancelRequested) {
    const outcome = state.outcome?.outcome
    if (typeof outcome !== 'string') {
      return { status: 'failed', error: { code: 'no-turn', message: '这次运行没有产生任何一轮对话' } }
    }
    switch (outcome) {
      case 'completed':
        return { status: 'succeeded', error: null }
      case 'aborted':
        return cancelRequested
          ? { status: 'cancelled', error: null }
          : { status: 'failed', error: { code: 'turn-aborted', message: '这一轮被中止' } }
      case 'blocked':
        return { status: 'failed', error: { code: 'turn-blocked', message: '这一轮被拦下' } }
      case 'error':
        return {
          status: 'failed',
          error: { code: 'turn-error', message: capText(redact(state.outcome?.error?.message ?? '这一轮出错'), MAX_ERROR_MESSAGE_BYTES) },
        }
      case 'max-tokens':
        return { status: 'failed', error: { code: 'max-tokens', message: '这一轮用完了输出上限' } }
      case 'interrupted':
        return { status: 'failed', error: { code: 'interrupted', message: '这一轮被打断' } }
      case 'forked':
        return { status: 'failed', error: { code: 'forked', message: '这一轮被分叉' } }
      default:
        return { status: 'failed', error: { code: 'turn-unknown', message: `这一轮的结局无法识别（${outcome}）` } }
    }
  }

  /** 桥或 Host 抛错 → 运行终态。 */
  function failureOf(error) {
    const code = typeof error?.code === 'string' ? error.code : null
    if (code !== null && UNREACHABLE_CODES.has(code)) {
      return { status: 'failed', error: { code: 'host-unreachable', message: '连不上 Host', retryable: true } }
    }
    return {
      status: 'failed',
      error: {
        code: code ?? 'failed',
        message: capText(redact(error?.message ?? String(error)), MAX_ERROR_MESSAGE_BYTES),
      },
    }
  }

  /** 唯一收尾点：写终态、产物、run.finished 事件与审计。 */
  async function settle(ctx, state, outcome) {
    if (ctx.settled) return
    ctx.settled = true
    const { run } = ctx
    const usage = await readUsage(state)
    const result = state.messages.length > 0
      ? { text: state.messages[state.messages.length - 1].text, messages: state.messages }
      : null
    const { artifacts, truncated } = await collectArtifacts(run.workspace, ctx.snapshot, state.presented)
    for (const artifact of artifacts) await record(run, 'artifact.added', { artifact })
    await store.updateRun(layout, run.id, {
      status: outcome.status,
      result,
      error: outcome.error ?? null,
      usage,
      artifacts,
      artifactsTruncated: truncated,
      finishedAt: new Date(now()).toISOString(),
    })
    await record(run, 'run.finished', {
      status: outcome.status,
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(usage ? { usage } : {}),
    })
    // 审计里写 errorCode 而不是 error.code：审计会把名叫 code 的字段当授权码涂掉，错误码就看不见了。
    write('run.finished', { runId: run.id, status: outcome.status, ...(outcome.error ? { errorCode: outcome.error.code } : {}) })
  }

  // ---- Host 交互 --------------------------------------------------------

  /**
   * 读窗口 (afterSeq, throughSeq]。
   *
   * 事件按序号从 0 连续排列；Host 的分页是「从新往旧切」：
   * 一页的结尾是 min(throughSeq + 1, beforeSeq)（beforeSeq 是开区间上界，见 DSH history.ts 的 paginate），
   * 所以第一页不带 beforeSeq、只钉 throughSeq，没顶到窗口起点才用 beforeSeq = 本页首条序号继续往旧翻。
   * 反过来（第一页就带 beforeSeq = afterSeq + 1）拿到的全是已经读过的旧事件，窗口永远是空的。
   */
  async function drainEvents(sessionId, afterSeq, throughSeq) {
    const collected = []
    const seen = new Set()
    let limit = Number.isInteger(throughSeq) ? throughSeq : null
    // 窗口为空（游标没前进）时不发请求：省一次往返，也免得把旧页当成新事件。
    if (limit !== null && afterSeq >= limit) return { events: collected, complete: true }
    let beforeSeq = null
    let complete = false
    let previousFirst = Infinity
    for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
      const request = { address: { kind: 'session', sessionId } }
      if (limit !== null) request.throughSeq = limit
      if (beforeSeq !== null) request.beforeSeq = beforeSeq
      const result = await bridge.call('session/events', { request })
      const records = Array.isArray(result?.records) ? result.records : []
      const events = records
        .map(entry => entry?.event ?? entry)
        .filter(event => Number.isInteger(event?.seq))
        .sort((left, right) => left.seq - right.seq)
      if (events.length === 0) { complete = true; break }
      const firstSeq = events[0].seq
      // 只收窗口 (afterSeq, throughSeq] 里的事件：翻页时 Host 可能把窗口外的一段一起带回来。
      for (const event of events) {
        if (event.seq <= afterSeq || seen.has(event.seq)) continue
        seen.add(event.seq)
        collected.push(event)
      }
      if (firstSeq <= afterSeq + 1) { complete = true; break }
      if (firstSeq >= previousFirst) break
      previousFirst = firstSeq
      // 这一页没顶到窗口起点：接着读更早的一段（beforeSeq 是开区间上界）。
      beforeSeq = firstSeq
      limit = firstSeq - 1
    }
    collected.sort((left, right) => left.seq - right.seq)
    return { events: collected, complete }
  }

  async function waitOnce(ctx, state) {
    const pending = bridge.call(
      'session/wait',
      { request: { sessionId: state.sessionId, timeoutMs: waitTimeoutMs, afterSeq: state.lastSeq } },
      { timeoutMs: waitTimeoutMs + 30_000 },
    )
    const step = await Promise.race([
      pending.then(value => ({ value }), error => ({ error })),
      ctx.woken.then(() => ({ woken: true })),
    ])
    if (step.woken === true) return { kind: 'woken' }
    if (step.error !== undefined) {
      // 超时与观察结束都只是「这一轮没等到」，不是失败：接着轮询。
      if (POLL_CODES.has(step.error?.code)) return { kind: 'poll' }
      throw step.error
    }
    return { kind: 'waited', value: step.value }
  }

  /** 取消会话；会话里已经没有活的 agent 时叫醒循环，让它直接按取消收尾。 */
  async function requestCancel(ctx) {
    if (ctx.cancelSent) return
    ctx.cancelSent = true
    if (ctx.sessionId === null) return
    try {
      await bridge.call('session/cancel', { request: { sessionId: ctx.sessionId } })
    } catch (error) {
      if (!CANCEL_TOLERATED_CODES.has(error?.code)) throw error
      ctx.wake()
    }
  }

  async function cancelSessionQuietly(sessionId) {
    if (sessionId === null) return
    try { await bridge.call('session/cancel', { request: { sessionId } }) } catch { /* 取消失败不影响判定 */ }
  }

  async function syncApprovals(ctx, state) {
    const listed = await bridge.call('tokenworksRemote/approvals', {})
    const items = Array.isArray(listed?.items) ? listed.items : []
    let pending = false
    for (const item of items) {
      if (item?.sessionId !== state.sessionId) continue
      const id = item.id
      if (typeof id !== 'string' || id.length === 0) continue
      if (item.state === 'pending') {
        pending = true
        if (state.requested.has(id)) continue
        state.requested.add(id)
        await record(ctx.run, 'approval.requested', {
          approvalId: id,
          toolName: item.toolName ?? null,
          title: item.title ?? null,
          detail: item.detail ?? null,
          privileged: item.privileged === true,
        })
      } else if (state.requested.has(id) && !state.resolved.has(id)) {
        state.resolved.add(id)
        await record(ctx.run, 'approval.resolved', { approvalId: id, state: item.state ?? 'unknown' })
      }
    }
    return pending
  }

  /** 归一化后的宿主事件记账：这一轮的结局与助手消息（结果文本、用量）。 */
  function trackNormalized(state, raw, normalized, event) {
    const data = normalized.data ?? {}
    if (normalized.type === 'turn.ended') {
      state.outcome = { outcome: data.outcome, cause: data.cause, error: data.error }
      return
    }
    if (normalized.type !== 'message.assistant') return
    const usage = normalize.usageOf?.(raw) ?? data.usage ?? null
    const message = {
      seq: Number.isInteger(event?.seq) ? event.seq : raw.seq,
      text: typeof data.text === 'string' ? data.text : '',
    }
    if (usage !== null && usage !== undefined) message.usage = usage
    state.messages.push(message)
  }

  /**
   * 原始宿主事件记账：呈现的文件与实际用上的模型。
   * 这两类事件归一化后是 null，所以必须在归一化之前看原始事件。
   */
  async function trackRaw(ctx, state, raw) {
    if (raw?.type === 'deliverables/presented') {
      const files = Array.isArray(raw.data?.files) ? raw.data.files : []
      const descriptions = new Map()
      for (const file of files) {
        if (typeof file?.path === 'string') descriptions.set(file.path, file.description)
      }
      for (const presented of normalize.presentedPaths?.(raw) ?? []) {
        const description = descriptions.get(presented)
        state.presented.push({ path: presented, description: typeof description === 'string' ? description : undefined })
      }
    }
    const model = normalize.modelOf?.(raw) ?? null
    if (model !== null && !sameModel(state.model, model)) {
      state.model = model
      await record(ctx.run, 'model.selected', { model })
    }
  }

  async function begin(ctx, state) {
    const { run } = ctx
    await store.updateRun(layout, run.id, { status: 'running', startedAt: new Date(now()).toISOString() })
    state.status = 'running'
    write('run.started', { runId: run.id, workspace: run.workspace })
    await record(run, 'run.status', { status: 'running' })
    ctx.snapshot = await scanWorkspace(run.workspace)
    if (stopping) return

    const created = await bridge.call('session/create', {
      request: {
        cwd: run.workspace,
        ...(typeof run.preset === 'string' && run.preset.length > 0 ? { agentPreset: run.preset } : {}),
      },
    })
    const sessionId = created?.sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw failure('no-session', 'Host 没有返回会话编号')
    ctx.sessionId = sessionId
    state.sessionId = sessionId
    await store.updateRun(layout, run.id, { sessionId })
    await record(run, 'run.started', { sessionId })
    if (stopping) return

    if (run.model !== null && run.model !== undefined) {
      await bridge.call('session/selectModel', { request: { sessionId, ...run.model } })
    }
    if (typeof run.permissionMode === 'string' && run.permissionMode.length > 0) {
      await bridge.call('permissionPresets/set', { request: { sessionId, preset: run.permissionMode } })
    }
    await bridge.call('session/prompt', {
      request: {
        requestId: randomUUIDImpl(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: typeof run.input?.text === 'string' ? run.input.text : '' }],
      },
    })
  }

  async function drive(ctx, state, startedAtMs) {
    for (;;) {
      if (stopping) return null
      if (ctx.cancelRequested && !ctx.cancelSent) await requestCancel(ctx)
      if (stopping) return null
      if (now() - startedAtMs > maxRunMs) {
        await cancelSessionQuietly(ctx.sessionId)
        return { status: 'failed', error: { code: 'run-timeout', message: `运行超过 ${Math.round(maxRunMs / 1000)} 秒的时限` } }
      }

      const step = await waitOnce(ctx, state)
      if (stopping) return null
      if (step.kind === 'woken') return { status: 'cancelled', error: null }
      if (step.kind === 'poll') {
        await pauseMs(ctx, pollIntervalMs)
        continue
      }

      const value = step.value ?? {}
      const sessionState = value.state ?? {}
      const cursor = Number.isInteger(sessionState.cursor) ? sessionState.cursor : null
      const drained = await drainEvents(state.sessionId, state.lastSeq, cursor)
      if (stopping) return null
      for (const raw of drained.events) {
        state.lastSeq = Math.max(state.lastSeq, raw.seq)
        const normalized = normalize.normalizeHostEvent(raw)
        if (normalized !== null && normalized !== undefined) {
          const event = await record(ctx.run, normalized.type, normalized.data)
          trackNormalized(state, raw, normalized, event)
        }
        await trackRaw(ctx, state, raw)
      }
      // 窗口起点已经读到：游标可以直接推到位，免得下一轮重复翻同一段。
      if (drained.complete && cursor !== null) state.lastSeq = Math.max(state.lastSeq, cursor)

      const pendingInput = Array.isArray(sessionState.pendingInput) ? sessionState.pendingInput : []
      let approvalPending = false
      if (pendingInput.includes('approval')) {
        approvalPending = await syncApprovals(ctx, state)
        if (stopping) return null
      }
      const next = approvalPending ? 'waiting-approval' : pendingInput.includes('question') ? 'waiting-input' : 'running'
      if (next !== state.status) {
        state.status = next
        await store.updateRun(layout, ctx.run.id, { status: next })
        await record(ctx.run, 'run.status', { status: next })
      }

      if (value.reason === 'idle' && sessionState.running === false) return classify(state, ctx.cancelRequested)
      await pauseMs(ctx, pollIntervalMs)
    }
  }

  async function execute(ctx) {
    const { run } = ctx
    const state = {
      sessionId: ctx.sessionId,
      lastSeq: -1,
      outcome: null,
      messages: [],
      presented: [],
      model: null,
      status: 'queued',
      requested: new Set(),
      resolved: new Set(),
    }
    const startedAtMs = now()
    let outcome = null
    try {
      await begin(ctx, state)
      if (!stopping) outcome = await drive(ctx, state, startedAtMs)
    } catch (error) {
      if (stopping) return
      outcome = failureOf(error)
    }
    if (stopping || outcome === null) return
    try {
      await settle(ctx, state, outcome)
    } catch (error) {
      // 收尾写不进去（存储出错等）：留一笔审计，不能让循环带着未处理的拒绝退出。
      write('run.settle-failed', { runId: run.id, errorCode: error?.code ?? 'failed', errorMessage: String(error?.message ?? error) })
    }
  }

  function pump() {
    if (stopping) return
    while (active.size < maxConcurrentRuns && queue.length > 0) {
      const run = queue.shift()
      const ctx = createContext(run)
      active.set(run.id, ctx)
      const task = execute(ctx)
      ctx.task = task
      tasks.add(task)
      task.then(() => {
        tasks.delete(task)
        active.delete(run.id)
        pump()
      })
    }
  }

  async function cancelImmediately(run, by, { orphan = false } = {}) {
    if (orphan && typeof run.sessionId === 'string' && run.sessionId.length > 0) {
      // 没人认领的运行：会话可能还活着，尽力停掉，失败就算了。
      try { await bridge.call('session/cancel', { request: { sessionId: run.sessionId } }) } catch { /* 会话可能早没了 */ }
    }
    write('run.cancelRequested', { runId: run.id, by })
    const updated = await store.updateRun(layout, run.id, {
      status: 'cancelled',
      cancelRequested: true,
      error: null,
      finishedAt: new Date(now()).toISOString(),
    })
    await record(run, 'run.finished', { status: 'cancelled' })
    write('run.finished', { runId: run.id, status: 'cancelled' })
    return updated ?? run
  }

  return {
    async start() {
      // 上次进程被杀掉留下的运行中记录：先统一标成中断，再放行队列。
      const interrupted = await store.markInterrupted(layout)
      stopping = false
      pump()
      return interrupted
    },

    async submit(run) {
      if (run === null || typeof run !== 'object' || typeof run.id !== 'string' || run.id.length === 0) {
        throw failure('invalid-run', '提交的不是一条运行记录')
      }
      queue.push(run)
      pump()
      return run
    },

    async cancel(runId, { by } = {}) {
      const ctx = active.get(runId)
      if (ctx !== undefined) {
        ctx.cancelRequested = true
        if (ctx.settled) return (await store.readRun(layout, runId)) ?? ctx.run
        write('run.cancelRequested', { runId, by })
        await store.updateRun(layout, runId, { cancelRequested: true })
        if (ctx.sessionId !== null) await requestCancel(ctx)
        return (await store.readRun(layout, runId)) ?? ctx.run
      }
      const index = queue.findIndex(item => item.id === runId)
      if (index >= 0) return cancelImmediately(queue.splice(index, 1)[0], by)
      const stored = await store.readRun(layout, runId)
      if (stored === null) throw failure('no-such-run', `没有这个运行：${runId}`)
      if (TERMINAL_STATUSES.has(stored.status)) return stored
      return cancelImmediately(stored, by, { orphan: true })
    },

    async stop() {
      stopping = true
      for (const ctx of [...active.values()]) ctx.controller.abort()
      // 在飞的桥调用不打断：它们各自落定后，循环看到 stopping 就直接退出。
      await Promise.all([...tasks])
    },

    active() {
      return [...active.keys()]
    },

    queued() {
      return queue.map(run => run.id)
    },

    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
