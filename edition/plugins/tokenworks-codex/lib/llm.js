// 将用户在“插件 → Codex”中显式打开的模型接入词元工坊的模型列表。
// 每个对话保留一个 Codex 会话：模型通过 127.0.0.1 本机 MCP 工具桥调用词元工坊工具时暂停，
// 等词元工坊确认并执行后把结果交回去；Codex 自身保持 read-only 沙箱、关闭 web_search、运行期探针 fail-closed。
import { randomBytes, randomUUID } from 'node:crypto'
import { PilotError, TOOL_WAIT_MS, openSession, run } from './acp.js'
import { readModelsFromConfig, readThoughtLevels } from './models.js'
import { createContextBudget } from './acp-context.mjs'
import { MAIN_IDLE_MS, SUBAGENT_IDLE_MS, getSharedProcessPool } from './acp-process-pool.mjs'
import { startToolBridge } from './tool-bridge.js'
import { createWriter, fingerprint, isOffered } from './transcript.js'

export const PROVIDER = 'tokenworks-codex'
const IDLE_MS = MAIN_IDLE_MS
const BATCH_MS = 120

const FAILURES = {
  too_long: ['CONTEXT_WINDOW_EXCEEDED', '对话超过当前上下文预算。若整理后仍超限，请新开对话。 / Context budget exceeded. Start a new chat if compaction cannot reduce it.'],
  summary_too_long: ['INVALID_RESPONSE', '整理请求也超过上下文预算。请新开对话并说明当前任务。 / The summary request also exceeds the context budget. Start a new chat.'],
  not_installed: ['INVALID_CONFIG', '未找到 Codex ACP 适配器，请到“插件 → Codex”按指引安装。 / codex-acp adapter not found. Check Plugins → Codex.'],
  login_required: ['AUTH', 'Codex 登录已过期，请到“插件 → Codex”重新登录，或换回学校模型。 / Your Codex sign-in has expired. Sign in again in Plugins → Codex.'],
  quota_exhausted: ['ACCOUNT_QUOTA', 'Codex 个人额度已达 100% 上限，暂时无法发送消息，请等待重置或换回学校模型。 / Your Codex quota is at 100%. Sending is paused until reset, or switch to a school model.'],
  not_enabled: ['UNKNOWN_MODEL', '这个 Codex 模型没有打开，请到“插件 → Codex”打开，或换一个模型。 / This Codex model is off. Turn it on in Plugins → Codex.'],
  effort_unsupported: ['UNSUPPORTED_REASONING_EFFORT', '这个 Codex 模型不支持该思考强度，请换一个档位或模型。 / This Codex model does not offer that reasoning effort.'],
  tool_activity: ['INVALID_RESPONSE', 'Codex 尝试调用未放行的工具，已停止。 / Codex attempted a disallowed tool call and was stopped.'],
  foreign_session: ['INVALID_RESPONSE', 'Codex 出现了跨会话事件，已停止。 / Codex emitted a foreign session event and was stopped.'],
  mode_changed: ['INVALID_RESPONSE', 'Codex 离开了只读模式，已停止。 / Codex left read-only mode and was stopped.'],
  read_only_required: ['INVALID_RESPONSE', 'Codex 未处于只读模式，已拒绝继续。 / Codex did not start in read-only mode.'],
  unsupported_adapter: ['INVALID_CONFIG', '需要 codex-acp 2.18.0。 / This plugin requires codex-acp 2.18.0.'],
  timeout: ['TIMEOUT', 'Codex 响应超时。 / Codex timed out.'],
  pool_busy: ['TIMEOUT', '当前本机 ACP 会话数已达并发上限，请等待已有任务完成或停止部分子代理后重试。 / Local ACP process limit reached. Wait for active sessions or stop some subagents and try again.'],
  incomplete_answer: ['EMPTY_RESPONSE', 'Codex 未返回完整回答。 / Codex did not return a complete answer.'],
  other: ['SERVER', 'Codex 没能完成回答，请再试一次。 / Codex could not finish the answer. Please try again.'],
}

function llmError(kind) {
  const [code, message] = FAILURES[kind] ?? FAILURES.other
  return Object.assign(new Error(message), { code, failure: { code, message } })
}

export function createCodexModels({
  loadSdk,
  launch,
  executable,
  home,
  models,
  onSignedOut = () => {},
  onTurn = () => {},
  onQuota = () => {},
  isQuotaExhausted = () => false,
  providerName = () => 'Codex',
  providerNote = () => ({ lines: ['OpenAI Codex · 个人额度'] }),
  Base = Object,
  idleMs = IDLE_MS,
  subagentIdleMs = SUBAGENT_IDLE_MS,
  pool = getSharedProcessPool(),
  timeoutMs,
  batchMs = BATCH_MS,
}) {
  const secret = randomBytes(32)
  const live = new Map()
  const running = new Set()
  const inflight = new Set()
  const budget = createContextBudget(models)
  const subagents = new Set()

  async function open(model, effort, tools, sessionId, signal, isSubagent) {
    const execPath = executable()
    if (!execPath) throw llmError('not_installed')
    const modelRow = models.enabled().find(row => row.id === model)
    const spawnedExits = []
    let lease
    let bridge
    let session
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
      const sdk = await loadSdk()
      bridge = tools.length > 0
        ? await startToolBridge({ tools, onCall: call => push({ call }), onBroken: () => { talk.broken = true } })
        : undefined
      session = await openSession({
        sdk,
        launch,
        executable: execPath,
        home,
        mcp: bridge?.config,
        allowedToolNames: bridge?.toolNames ?? [],
        model,
        reasoningEffort: effort,
        signal,
        onSpawn: exited => spawnedExits.push(exited),
        onQuota,
        onUpdate: u => {
          budget.observe(modelRow, u)
          if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && u.content.text) {
            push({ text: u.content.text })
          } else if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text' && u.content.text) {
            push({ thought: u.content.text })
          }
        },
      })
      const thoughts = readThoughtLevels(session.configOptions)
      talk.defaultEffort = thoughts?.defaultLevel
    } catch (error) {
      bridge?.close()
      await session?.close()
      releaseLease()
      throw error
    }

    let timer
    Object.assign(talk, {
      events,
      bridge,
      session,
      send(text) {
        talk.said = ''
        session.prompt(text, { timeoutMs: timeoutMs ?? (bridge ? TOOL_WAIT_MS : 120_000) })
          .then(result => push({ result }), error => push({ error }))
      },
      async next() {
        while (events.length === 0) await new Promise(resolve => { wake = resolve })
        return events.shift()
      },
      rest() {
        clearTimeout(timer)
        const waiting = talk.calls.length > 0
        lease.setState(waiting ? 'waiting-tool' : 'idle')
        timer = setTimeout(() => { void talk.close() }, waiting ? TOOL_WAIT_MS : (talk.isSubagent ? subagentIdleMs : idleMs))
        timer.unref?.()
      },
      close: () => talk.closed ??= (async () => {
        clearTimeout(timer)
        talk.broken = true
        lease.setState('closing')
        if (live.get(sessionId) === talk) live.delete(sessionId)
        try {
          await session.close()
        } finally {
          bridge?.close()
          running.delete(talk)
          releaseLease()
        }
      })(),
    })
    lease.bindClose(() => talk.close())
    running.add(talk)
    return talk
  }

  function continuation(talk, options, tools) {
    if (!talk || talk.broken || talk.busy || talk.session.failed || talk.model !== options.model || talk.tools !== JSON.stringify(tools) || talk.system !== options.system) {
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
    if (text !== talk.said || calls.length !== talk.calls.length || calls.some((id, index) => id !== talk.calls[index])) {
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
    if (isQuotaExhausted()) {
      throw llmError('quota_exhausted')
    }
    const summarizing = purpose === 'compaction'
    const tools = summarizing ? [] : (options.tools ?? []).filter(isOffered).map(({ name, description, parameters }) => ({ name, description, parameters }))
    const keep = purpose === undefined && options.sessionId !== undefined && !live.get(options.sessionId)?.busy
    const sessionId = keep ? options.sessionId : `once-${randomUUID()}`
    const writer = createWriter(secret, sessionId)
    const checked = text => {
      if (budget.exceeds(options.model, text)) throw llmError(summarizing ? 'summary_too_long' : 'too_long')
      return text
    }
    let talk = keep ? live.get(sessionId) : undefined
    const onAbort = () => { void talk?.close() }
    const localAbort = new AbortController()
    const pending = { model: options.model, sessionId: options.sessionId ?? sessionId, controller: localAbort }
    inflight.add(pending)
    const openSignal = signal ? AbortSignal.any([signal, localAbort.signal]) : localAbort.signal

    try {
      const isSubagent = options.origin === 'subagent' || (options.sessionId !== undefined && subagents.has(options.sessionId))
      const added = continuation(talk, options, tools)
      if (added) {
        inflight.delete(pending)
        talk.busy = true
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
        const prompt = checked(writer.whole({ system: options.system, messages: options.messages, tools }))
        if (talk) await talk.close()
        openSignal.throwIfAborted()
        talk = await open(options.model, options.reasoningEffort, tools, sessionId, openSignal, isSubagent)
        inflight.delete(pending)
        talk.busy = true
        talk.lease.setState('running')
        talk.system = options.system
        if (keep) live.set(sessionId, talk)
        signal?.addEventListener('abort', onAbort, { once: true })
        openSignal.throwIfAborted()
        talk.send(prompt)
      }
      talk.calls = []
      talk.consumed = (Array.isArray(options.messages) ? options.messages : []).map(fingerprint)
      yield* read(talk, signal)
      talk.busy = false
      if (keep && !talk.broken) talk.rest()
      else await talk.close()
    } catch (error) {
      await talk?.close()
      signal?.throwIfAborted()
      if (error?.failure) throw error
      const kind = error?.code === 'pool_busy'
        ? 'pool_busy'
        : error instanceof PilotError && FAILURES[error.message]
          ? error.message
          : 'other'
      if (kind === 'login_required') onSignedOut()
      if (kind === 'quota_exhausted') onQuota({ exhausted: true })
      throw llmError(summarizing && kind === 'too_long' ? 'summary_too_long' : kind)
    } finally {
      inflight.delete(pending)
      signal?.removeEventListener('abort', onAbort)
      if (talk?.busy) await talk.close()
    }
  }

  async function* read(talk, signal) {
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
      if (stopReason !== 'end_turn' && stopReason !== 'max_tokens') throw llmError('incomplete_answer')
      if (!any) throw llmError('incomplete_answer')
      onTurn()
      yield* flushBlock()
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

  class CodexAdapter extends Base {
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
    adapter: new CodexAdapter(),
    async discover(signal) {
      const execPath = executable()
      if (!execPath) throw new PilotError('not_installed')
      const sdk = await loadSdk()
      const { configOptions } = await run({
        sdk, launch, executable: execPath, home, signal, timeoutMs: 30_000, discoverOnly: true,
      })
      const list = readModelsFromConfig(configOptions)
      const thoughts = readThoughtLevels(configOptions)
      return list.map(row => ({
        ...row,
        ...(thoughts?.levels?.length
          ? { efforts: thoughts.levels, ...(thoughts.defaultLevel ? { defaultEffort: thoughts.defaultLevel } : {}) }
          : {}),
      }))
    },
    markSubagent(sessionId) { if (sessionId) subagents.add(sessionId) },
    async idle(sessionId) {
      const talk = live.get(sessionId)
      if (talk && !talk.busy && talk.calls.length > 0) await talk.close()
    },
    async forget(sessionId) {
      for (const entry of inflight) if (entry.sessionId === sessionId) entry.controller.abort(new Error('session_forgotten'))
      subagents.delete(sessionId)
      await live.get(sessionId)?.close()
    },
    async stopModel(id) {
      for (const entry of inflight) if (entry.model === id) entry.controller.abort(new Error('model_stopped'))
      await Promise.all([...running].filter(talk => talk.model === id).map(talk => talk.close()))
    },
    async stopAll() {
      for (const entry of inflight) entry.controller.abort(new Error('plugin_closed'))
      subagents.clear()
      await Promise.all([...running].map(talk => talk.close()))
    },
  }
}
