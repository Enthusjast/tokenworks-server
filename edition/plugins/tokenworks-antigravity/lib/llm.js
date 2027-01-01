// 将用户在“插件 → Antigravity”中显式打开的模型接入词元工坊的模型列表。
// 每个对话保留一个 Antigravity 会话：模型通过 127.0.0.1 本机 MCP 工具桥调用词元工坊工具时暂停，
// 等词元工坊确认并执行后把结果交回去；内置文件/命令规则 deny、内置联网/子代理运行期探针 fail-closed 拦截。
import { randomBytes, randomUUID } from 'node:crypto'
import { AcpError, TOOL_WAIT_MS, discardResume, openAcp } from './acp.js'
import { readModelsFromConfig, readThoughtLevels } from './models.js'
import { createContextBudget } from './acp-context.mjs'
import { MAIN_IDLE_MS, SUBAGENT_IDLE_MS, getSharedProcessPool } from './acp-process-pool.mjs'
import { startToolBridge } from './tool-bridge.js'
import { INCOMPLETE_CONTEXT, createWriter, fingerprint, isOffered } from './transcript.js'

export const PROVIDER = 'tokenworks-antigravity'
const IDLE_MS = MAIN_IDLE_MS
const BATCH_MS = 120

// agy 1.6.5 Neon 的单条文本约在 192000 字节后丢失尾部，和模型窗口无关。
const MAX_PROMPT_BYTES = 180_000

// ACP 两处可能上报同一份回合用量。只接受一份，不能拿累计 used 代替。
function turnUsage(raw) {
  if (!raw) return
  const { inputTokens, outputTokens, totalTokens, thoughtTokens, cachedReadTokens = 0, cachedWriteTokens = 0 } = raw
  const valid = n => Number.isSafeInteger(n) && n >= 0
  if (![inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens].every(valid)) return
  const cached = cachedReadTokens + cachedWriteTokens
  const sum = inputTokens + outputTokens
  if (!valid(sum + cached) || (!sum && !cached)) return
  // 底座的 inputTokens 不含缓存。计数口径不明时避免把缓存重复计入。
  let uncached = inputTokens
  if (cached) {
    if (totalTokens === sum && inputTokens >= cached) uncached -= cached
    else if (totalTokens !== sum + cached) return
  }
  return {
    inputTokens: uncached, outputTokens,
    totalTokens: uncached + outputTokens + cached,
    ...(cachedReadTokens ? { cacheReadTokens: cachedReadTokens } : {}),
    ...(cachedWriteTokens ? { cacheWriteTokens: cachedWriteTokens } : {}),
    ...(valid(thoughtTokens) && thoughtTokens <= outputTokens ? { reasoningTokens: thoughtTokens } : {}),
  }
}

const FAILURES = {
  too_long: ['CONTEXT_WINDOW_EXCEEDED', 'Antigravity 的单条消息或上下文超限。请缩短输入，若历史无法整理，请新开对话。 / Antigravity message or context limit exceeded. Shorten your input or start a new chat.'],
  summary_too_long: ['INVALID_RESPONSE', '整理请求也超过上下文预算。请新开对话并说明当前任务。 / The summary request also exceeds the context budget. Start a new chat.'],
  not_installed: ['INVALID_CONFIG', 'Antigravity CLI（agy）没有找到，请到“插件 → Antigravity”检查。 / Antigravity CLI (agy) was not found. Check Plugins → Antigravity.'],
  not_signed_in: ['AUTH', 'Antigravity 登录已过期，请到“插件 → Antigravity”重新登录，或换回学校模型。 / Your Antigravity sign-in has expired. Sign in again in Plugins → Antigravity.'],
  quota_exhausted: ['ACCOUNT_QUOTA', '当前 Antigravity 模型额度已达 100% 上限（剩余 0%），请等待重置或换用其他模型。 / Quota for this Antigravity model is at 100% (0% remaining). Wait for reset or switch models.'],
  not_enabled: ['UNKNOWN_MODEL', '这个 Antigravity 模型没有打开，请到“插件 → Antigravity”打开，或换一个模型。 / This Antigravity model is off. Turn it on in Plugins → Antigravity.'],
  effort: ['UNSUPPORTED_REASONING_EFFORT', '这个 Antigravity 模型不支持该思考强度，请换一个档位或模型。 / This Antigravity model does not offer that thinking level.'],
  not_isolated: ['INVALID_RESPONSE', 'Antigravity 尝试使用未放行的工具或外部会话，已停止。 / Antigravity attempted disallowed tool or foreign session activity and was stopped.'],
  mode_not_default: ['INVALID_RESPONSE', 'Antigravity 未能锁定到 default 权限模式，已停止。 / Antigravity could not be locked to default permission mode.'],
  refused: ['CONTENT_REFUSED', 'Antigravity 拒绝了这次请求。 / Antigravity refused this request.'],
  start_timeout: ['TIMEOUT', 'Antigravity CLI 启动超时。 / Antigravity CLI took too long to start.'],
  prompt_timeout: ['TIMEOUT', 'Antigravity 响应超时。 / Antigravity timed out.'],
  tool_interrupted: ['INVALID_RESPONSE', 'Antigravity 工具会话已中断，已停止自动重试。请先核对已执行的操作，再决定是否继续。 / The Antigravity tool session was interrupted. Check completed actions before continuing. Automatic retry stopped.'],
  incomplete_summary: ['INVALID_RESPONSE', 'Antigravity 没有生成完整的文字摘要。请保留原对话，新开对话并说明当前任务和已完成的操作。 / Antigravity returned no complete text summary. Keep this chat and start a new one with the current task and completed actions.'],
  pool_busy: ['TIMEOUT', '当前本机 ACP 会话数已达并发上限，请等待已有任务完成或停止部分子代理后重试。 / Local ACP process limit reached. Wait for active sessions or stop some subagents and try again.'],
  empty: ['EMPTY_RESPONSE', 'Antigravity 没有返回内容。 / Antigravity returned nothing.'],
  other: ['SERVER', 'Antigravity 没能完成回答，请再试一次。 / Antigravity could not finish the answer. Please try again.'],
}

function llmError(kind) {
  const [code, message] = FAILURES[kind] ?? FAILURES.other
  return Object.assign(new Error(message), { code, failure: { code, message } })
}

function classifyError(error) {
  if (error?.code === 'pool_busy') return 'pool_busy'
  if (!(error instanceof AcpError)) return 'other'
  if (FAILURES[error.code]) return error.code
  return 'other'
}

export function createAntigravityModels({
  subprocess,
  cliPath,
  root,
  models,
  onSignedOut = () => {},
  onTurn = () => {},
  isQuotaExhausted = () => false,
  providerName = () => 'Antigravity',
  providerNote = () => ({ lines: ['Google Antigravity · 个人额度'] }),
  Base = Object,
  idleMs = IDLE_MS,
  subagentIdleMs = SUBAGENT_IDLE_MS,
  resumeMs = 30 * 60_000,
  pool = getSharedProcessPool(),
  startMs,
  promptMs,
  batchMs = BATCH_MS,
}) {
  const secret = randomBytes(32)
  const live = new Map() // 对话编号 → 会话
  const running = new Set() // 所有还没关掉的会话
  const inflight = new Set() // 排队中或启动中的请求，供 stopModel / stopAll 同步取消
  const budget = createContextBudget(models)
  const subagents = new Set() // 已登记的子代理会话编号

  // 空闲回收仅保留已结束的主会话。先同步转移所有权，允许下一轮在旧进程退出期间到达。
  const parked = new Map()
  const signature = (tools, system, said) => fingerprint({ role: 'assistant', content: [tools, system, said] })
  function take(sessionId) {
    const entry = parked.get(sessionId)
    parked.delete(sessionId)
    clearTimeout(entry?.timer)
    return entry
  }

  async function forgetParked(sessionId) {
    const entry = take(sessionId)
    if (entry) await discardResume(await entry.ready)
  }

  function evict(talk) {
    const { sessionId, model, effort, defaultEffort, tools, system, consumed, said } = talk
    if (talk.busy || talk.closed) return
    if (live.get(sessionId) !== talk || talk.isSubagent || talk.broken || talk.acp.failed ||
        !talk.complete || talk.calls.length || !talk.acp.agentCapabilities.sessionCapabilities?.resume) return talk.close()
    if (parked.size >= 8) void forgetParked(parked.keys().next().value)
    const timer = setTimeout(() => { void forgetParked(sessionId) }, resumeMs)
    timer.unref?.()
    const ready = talk.close(true)
    parked.set(sessionId, { model, effort, defaultEffort, signature: signature(tools, system, said), consumed, calls: [], timer, ready })
    return ready
  }

  async function open(model, effort, tools, sessionId, signal, isSubagent, resume) {
    const bin = cliPath()
    if (!bin) throw llmError('not_installed')
    const modelRow = models.enabled().find(row => row.id === model)
    const spawnedExits = []
    let lease
    let bridge
    let acp
    const releaseLease = () => {
      if (!lease) return
      const target = lease
      if (spawnedExits.length === 0) { target.release(); return }
      void Promise.allSettled(spawnedExits).then(() => target.release())
    }
    const events = []
    let wake
    const push = event => { events.push(event); wake?.(); wake = undefined }
    let talk
    try {
      lease = await pool.acquire({ sessionId, isSubagent, signal })
      signal?.throwIfAborted()
      if (!models.agreed() || !models.enabled().some(row => row.id === model)) {
        throw llmError('not_enabled')
      }
      talk = {
        model,
        effort,
        tools: JSON.stringify(tools),
        sessionId,
        isSubagent,
        lease,
        consumed: [],
        calls: [],
        said: '',
        broken: false,
        busy: false,
      }
      bridge = tools.length > 0
        ? await startToolBridge({ tools, onCall: call => push({ call }), onBroken: () => { talk.broken = true } })
        : undefined
      acp = await openAcp({
        subprocess,
        cliPath: bin,
        resume,
        root,
        mcp: bridge?.config,
        allowedToolNames: bridge?.toolNames ?? [],
        startMs,
        promptMs: promptMs ?? (bridge ? TOOL_WAIT_MS : undefined),
        signal,
        onSpawn: exited => spawnedExits.push(exited),
        onUpdate: update => {
          budget.observe(modelRow, update)
          if (update.sessionUpdate === 'usage_update') {
            talk.usage = turnUsage(update._meta?.antigravity?.turnUsage) ?? talk.usage
          }
          if (update.content?.type !== 'text' || !update.content.text) return
          if (update.sessionUpdate === 'agent_message_chunk') push({ text: update.content.text })
          if (update.sessionUpdate === 'agent_thought_chunk') push({ thought: update.content.text })
        },
      })
      const updated = await acp.setConfigOption('model', model)
      const currentModel = updated.find(c => c?.id === 'model' || c?.category === 'model')?.currentValue
      if (currentModel !== model) throw new AcpError('other', 'model_mismatch')

      const thoughts = readThoughtLevels(acp.configOptions)
      talk.defaultEffort = thoughts?.defaultLevel
      if (effort !== undefined) {
        if (!(thoughts?.levels ?? []).some(row => row.id === effort)) {
          throw llmError('effort')
        }
        await acp.setConfigOption('thought_level', effort)
      }
    } catch (error) {
      bridge?.close()
      await acp?.close()
      releaseLease()
      throw error
    }

    let timer
    Object.assign(talk, {
      events,
      bridge,
      acp,
      send(text) {
        talk.said = ''
        talk.usage = undefined
        acp.prompt(text).then(result => push({ result }), error => push({ error }))
      },
      async next() {
        while (events.length === 0) await new Promise(resolve => { wake = resolve })
        return events.shift()
      },
      activate() { clearTimeout(timer); talk.busy = true },
      rest() {
        clearTimeout(timer)
        const waiting = talk.calls.length > 0
        lease.setState(waiting ? 'waiting-tool' : 'idle')
        timer = setTimeout(() => { void evict(talk) }, waiting ? TOOL_WAIT_MS : (talk.isSubagent ? subagentIdleMs : idleMs))
        timer.unref?.()
      },
      close: (retain = false) => talk.closed ??= (async () => {
        clearTimeout(timer)
        talk.broken = true
        lease.setState('closing')
        if (live.get(sessionId) === talk) live.delete(sessionId)
        try {
          bridge?.close()
          return await (retain ? acp.suspend() : acp.close())
        } finally {
          running.delete(talk)
          releaseLease()
        }
      })(),
    })
    lease.bindClose(() => evict(talk))
    running.add(talk)
    return talk
  }

  /** 已有会话正好停在这次请求的前面时，返回新增消息（或工具结果）；否则返回 undefined 重新开始。 */
  function continuation(talk, options, tools) {
    if (!talk || talk.broken || talk.busy || talk.acp?.failed || talk.model !== options.model) {
      return undefined
    }
    const changed = (options.reasoningEffort ?? talk.defaultEffort) !== (talk.effort ?? talk.defaultEffort)
    if (talk.calls.length === 0 && changed) return undefined
    const messages = Array.isArray(options.messages) ? options.messages : []
    const at = talk.consumed.length
    if (messages.length <= at + 1 || talk.consumed.some((mark, index) => fingerprint(messages[index]) !== mark)) {
      return undefined
    }
    const answer = messages[at]
    if (answer.role !== 'assistant') return undefined
    const content = Array.isArray(answer.content) ? answer.content : []
    const text = content.filter(block => block.type === 'text').map(block => block.text).join('')
    const calls = content.filter(block => block.type === 'tool-call').map(block => block.id)
    const schema = JSON.stringify(tools)
    if (talk.signature) {
      if (talk.signature !== signature(schema, options.system, text)) return undefined
    } else if (text !== talk.said || talk.tools !== schema || talk.system !== options.system) return undefined
    if (calls.length !== talk.calls.length || calls.some((id, index) => id !== talk.calls[index])) {
      return undefined
    }
    const added = messages.slice(at + 1)
    const results = added.filter(message => message.role === 'tool').map(message => message.toolCallId)
    return calls.every(id => results.includes(id)) && results.every(id => calls.includes(id)) ? added : undefined
  }

  async function* stream(options) {
    const { signal, purpose } = options
    signal?.throwIfAborted()
    if (!models.agreed() || !models.enabled().some(row => row.id === options.model)) {
      throw llmError('not_enabled')
    }
    if (isQuotaExhausted(options.model)) {
      throw llmError('quota_exhausted')
    }
    const summarizing = purpose === 'compaction'
    const tools = summarizing ? [] : (options.tools ?? []).filter(isOffered).map(({ name, description, parameters }) => ({ name, description, parameters }))
    const keep = purpose === undefined && options.sessionId !== undefined && !live.get(options.sessionId)?.busy &&
      ![...inflight].some(entry => entry.sessionId === options.sessionId)
    const sessionId = keep ? options.sessionId : `once-${randomUUID()}`
    const writer = createWriter(secret, sessionId)
    const checked = text => {
      if (Buffer.byteLength(text, 'utf8') > MAX_PROMPT_BYTES || budget.exceeds(options.model, text)) {
        throw llmError(summarizing ? 'summary_too_long' : 'too_long')
      }
      return text
    }
    let talk = keep ? live.get(sessionId) : undefined
    const saved = keep && !talk ? take(sessionId) : undefined
    let handle
    const onAbort = () => { void talk?.close() }
    const localAbort = new AbortController()
    const pending = { model: options.model, sessionId: options.sessionId ?? sessionId, controller: localAbort }
    inflight.add(pending)
    const openSignal = signal ? AbortSignal.any([signal, localAbort.signal]) : localAbort.signal

    try {
      const isSubagent = options.origin === 'subagent' || (options.sessionId !== undefined && subagents.has(options.sessionId))
      if (saved) {
        handle = await saved.ready
        openSignal.throwIfAborted()
      }
      const added = talk?.isSubagent === isSubagent && continuation(talk, options, tools)
      if (added) {
        inflight.delete(pending)
        talk.activate()
        talk.lease.setState('running')
        signal?.addEventListener('abort', onAbort, { once: true })
        const answered = added.filter(message => message.role === 'tool')
        const extra = added.filter(message => message.role !== 'tool')
        if (answered.length > 0) {
          talk.said = ''
          for (const [index, message] of answered.entries()) {
            const text = (Array.isArray(message.content) ? message.content : [])
              .filter(block => block.type === 'text')
              .map(block => block.text)
              .join('\n')
            const more = index === answered.length - 1 ? writer.entries(extra) : ''
            talk.bridge.answer(message.toolCallId, more ? `${text}\n\nNew in the conversation:\n${more}` : text, message.isError === true)
          }
        } else {
          talk.send(checked(writer.added(extra)))
        }
      } else {
        // 宿主已经返回工具结果，但原 ACP 请求无法续接。自动重放可能再次执行同一操作。
        const last = options.messages?.at(-1)
        if (keep && last?.role === 'tool' && last.toolCallId?.startsWith('agy_')) {
          throw llmError('tool_interrupted')
        }
        const delta = handle && !isSubagent && continuation(saved, options, tools)
        const whole = () => checked(writer.whole({ system: options.system, messages: options.messages, tools, summarizing }))
        let prompt = delta ? checked(writer.added(delta)) : whole()
        if (talk) await talk.close()
        openSignal.throwIfAborted()
        const start = resume => open(options.model, options.reasoningEffort, tools, sessionId, openSignal, isSubagent, resume)
        try {
          talk = await start(delta ? handle : undefined)
        } catch (error) {
          // 仅在发送前明确不支持恢复或会话已丢失时重建，绝不重试已发出的 prompt。
          if (!delta || error.code !== 'resume_unavailable') throw error
          openSignal.throwIfAborted()
          prompt = whole()
          talk = await start()
        }
        inflight.delete(pending)
        talk.activate()
        talk.lease.setState('running')
        talk.system = options.system
        if (keep) live.set(sessionId, talk)
        signal?.addEventListener('abort', onAbort, { once: true })
        openSignal.throwIfAborted()
        talk.send(prompt)
      }
      talk.calls = []
      talk.consumed = (Array.isArray(options.messages) ? options.messages : []).map(fingerprint)
      yield* read(talk, signal, summarizing)
      talk.busy = false
      if (keep && !talk.broken) talk.rest()
      else await talk.close()
    } catch (error) {
      await talk?.close()
      signal?.throwIfAborted()
      if (error?.failure) throw error
      const kind = classifyError(error)
      if (kind === 'not_signed_in') onSignedOut()
      throw llmError(summarizing && kind === 'too_long' ? 'summary_too_long' : kind)
    } finally {
      inflight.delete(pending)
      signal?.removeEventListener('abort', onAbort)
      if (handle) await discardResume(handle)
      if (talk?.busy) await talk.close()
    }
  }

  async function* read(talk, signal, summarizing) {
    let index = -1
    let activeType
    let activeText = ''
    let any = false

    const flushBlock = function* () {
      if (activeType) {
        yield { type: 'block-end', index, block: { type: activeType, text: activeText } }
        activeType = undefined
        activeText = ''
      }
    }
    const emitDelta = function* (kind, value) {
      any = true
      if (activeType !== kind) {
        yield* flushBlock()
        activeType = kind
        index++
        yield { type: 'block-start', index, blockType: kind }
      }
      activeText += value
      yield { type: kind === 'text' ? 'text-delta' : 'reasoning-delta', index, text: value }
    }

    for (;;) {
      const event = await talk.next()
      signal?.throwIfAborted()
      if (event.text !== undefined) { talk.said += event.text; yield* emitDelta('text', event.text); continue }
      if (event.thought !== undefined) { yield* emitDelta('reasoning', event.thought); continue }
      if (event.error?.code === 'prompt_timeout' && talk.bridge) throw llmError('tool_interrupted')
      if (event.error) throw event.error
      if (event.call) {
        yield* flushBlock()
        const calls = [event.call]
        await new Promise(resolve => setTimeout(resolve, batchMs))
        while (talk.events[0]?.call) calls.push(talk.events.shift().call)
        for (const call of calls) {
          index++
          yield { type: 'block-start', index, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index, id: call.id, name: call.name, argumentsDelta: call.arguments }
          yield { type: 'block-end', index, block: { type: 'tool-call', ...call } }
        }
        talk.calls = calls.map(call => call.id)
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      const { stopReason } = event.result ?? {}
      if (stopReason === 'refusal') throw llmError('refused')
      if (stopReason === 'cancelled') { signal?.throwIfAborted(); throw llmError('other') }
      if (stopReason !== 'end_turn' && stopReason !== 'max_tokens') throw llmError('other')
      if (summarizing && (stopReason !== 'end_turn' || !talk.said.trim() || talk.said.trim() === INCOMPLETE_CONTEXT)) {
        throw llmError('incomplete_summary')
      }
      if (!any) throw llmError('empty')
      talk.complete = stopReason === 'end_turn'
      onTurn()
      yield* flushBlock()
      const usage = turnUsage(event.result?.usage) ?? talk.usage
      if (usage) yield { type: 'usage', usage }
      yield { type: 'finish', reason: { kind: stopReason === 'max_tokens' ? 'max-tokens' : 'stop' } }
      return
    }
  }

  const describe = row => ({
    provider: PROVIDER,
    id: row.id,
    name: row.name,
    inputModalities: ['text'],
    ...(row.efforts?.length
      ? { reasoning: { efforts: row.efforts, ...(row.defaultEffort ? { defaultEffort: row.defaultEffort } : {}) } }
      : {}),
  })

  class AntigravityAdapter extends Base {
    providerInfo(provider) {
      const note = providerNote()
      return { id: provider, name: providerName(), ...(note === undefined ? {} : { note }) }
    }
    providerRetryPolicy() { return undefined }
    async listModels() {
      if (!models.agreed()) return []
      return models.enabled().map(row => describe(row))
    }
    async resolveModel(provider, model) {
      const row = models.enabled().find(item => item.id === model) ?? { id: model, name: model }
      return { ...describe(row), provider, context: { contextWindow: budget.windowFor(model) } }
    }
    stream(options) { return stream(options) }
  }

  return {
    adapter: new AntigravityAdapter(),
    /** 0 model turn 动态读取账号可用模型及思考强度档位。 */
    async discover(signal) {
      const bin = cliPath()
      if (!bin) throw new AcpError('not_installed')
      const acp = await openAcp({ subprocess, cliPath: bin, root, startMs, signal })
      try {
        const list = readModelsFromConfig(acp.configOptions)
        const thoughts = readThoughtLevels(acp.configOptions)
        return list.map(row => ({
          ...row,
          ...(thoughts?.levels?.length
            ? { efforts: thoughts.levels, ...(thoughts.defaultLevel ? { defaultEffort: thoughts.defaultLevel } : {}) }
            : {}),
        }))
      } finally {
        await acp.close()
      }
    },
    markSubagent(sessionId) { if (sessionId) subagents.add(sessionId) },
    async idle(sessionId) {
      const talk = live.get(sessionId)
      if (talk && !talk.busy && talk.calls.length > 0) await talk.close()
    },
    async forget(sessionId) {
      for (const entry of inflight) if (entry.sessionId === sessionId) entry.controller.abort(new Error('session_forgotten'))
      subagents.delete(sessionId)
      await Promise.all([forgetParked(sessionId), live.get(sessionId)?.close()])
    },
    async stopModel(id) {
      for (const entry of inflight) if (entry.model === id) entry.controller.abort(new Error('model_stopped'))
      await Promise.all([
        ...[...parked].filter(([, entry]) => entry.model === id).map(([sid]) => forgetParked(sid)),
        ...[...running].filter(talk => talk.model === id).map(talk => talk.close()),
      ])
    },
    async stopAll() {
      for (const entry of inflight) entry.controller.abort(new Error('plugin_closed'))
      subagents.clear()
      await Promise.all([...Array.from(parked.keys(), forgetParked), ...[...running].map(talk => talk.close())])
    },
  }
}
