// 把用户打开的 Qoder 模型接进词元工坊的模型列表。
// 每个对话保留一个 Qoder 会话：模型要用工具时暂停，等词元工坊确认并执行后把结果交回去；下一条消息只发新增内容，少花额度。
import { randomBytes, randomUUID } from 'node:crypto'
import { AcpError, TOOL_WAIT_MS, openAcp } from './acp.js'
import { isShown, readEfforts } from './models.js'
import { startToolBridge } from './tool-bridge.js'
import { createWriter, fingerprint, isOffered } from './transcript.js'

export const PROVIDER = 'tokenworks-qoder'
const IDLE_MS = 5 * 60_000
const MAX_LIVE = 4
const BATCH_MS = 120

// 失败原因 → 底座的错误码和给用户看的说明。Qoder 的原始报错可能含敏感内容，不放进来。
const FAILURES = {
  not_installed: ['INVALID_CONFIG', 'Qoder CLI 没有找到，请到“插件 → Qoder”检查。 / The Qoder CLI was not found. Check Plugins → Qoder.'],
  not_signed_in: ['AUTH', 'Qoder 登录已过期，请到“插件 → Qoder”重新登录，或换回学校模型。 / Your Qoder sign-in has expired. Sign in again in Plugins → Qoder, or switch to a school model.'],
  no_credits: ['ACCOUNT_QUOTA', 'Qoder 额度已用完。可以到 tokenworks.ustc.edu.cn/qoder 领取学校共享额度，或换回学校模型继续。 / Your Qoder credits are used up. Claim shared USTC credits at tokenworks.ustc.edu.cn/qoder, or switch to a school model.'],
  not_enabled: ['UNKNOWN_MODEL', '这个 Qoder 模型没有打开，请到“插件 → Qoder”打开，或换一个模型。 / This Qoder model is off. Turn it on in Plugins → Qoder, or pick another model.'],
  effort: ['UNSUPPORTED_REASONING_EFFORT', '这个 Qoder 模型现在没有这个思考强度，请换一个档位或换一个模型。 / This Qoder model does not offer that reasoning effort right now. Pick another level or another model.'],
  not_isolated: ['INVALID_RESPONSE', 'Qoder 用了不该有的工具，已停止。 / Qoder used a tool that should be off, so it was stopped.'],
  refused: ['CONTENT_REFUSED', 'Qoder 拒绝了这次请求。 / Qoder refused this request.'],
  start_timeout: ['TIMEOUT', 'Qoder 启动超时。 / Qoder took too long to start.'],
  empty: ['EMPTY_RESPONSE', 'Qoder 没有返回内容。 / Qoder returned nothing.'],
  other: ['SERVER', 'Qoder 没能完成回答，请再试一次。 / Qoder could not finish the answer. Please try again.'],
}
function llmError(kind) {
  const [code, message] = FAILURES[kind] ?? FAILURES.other
  return Object.assign(new Error(message), { code, failure: { code, message } })
}
// Qoder 的错误码见 https://docs.qoder.cn/cli/sdk/errors ，与 runner.js 相同；ACP 把它放在 data 里。
function reason(error) {
  if (!(error instanceof AcpError)) return 'other'
  if (error.code !== 'rpc') return FAILURES[error.code] ? error.code : 'other'
  const n = Number(error.detail?.data?.error_code ?? error.detail?.data?.errorCode ?? error.detail?.data?.code ?? error.detail?.code)
  if (n === 105) return 'not_signed_in'
  if ([110, 113, 114, 115, 116, 117, 118, 119, 122].includes(n)) return 'no_credits'
  return n === 406 ? 'refused' : 'other'
}

export function createQoderModels({ subprocess, cliPath, configDir, models, onSignedOut = () => {}, onTurn = () => {}, providerName = () => 'Qoder', providerNote = () => undefined, Base = Object, idleMs = IDLE_MS, startMs, batchMs = BATCH_MS }) {
  const secret = randomBytes(32)
  const live = new Map() // 对话编号 → 会话
  const running = new Set() // 所有还没关掉的会话
  const usage = { total: 0, sessions: new Map() }

  function record(sessionId, credits) {
    if (!Number.isFinite(credits) || credits < 0) return
    usage.total += credits
    onTurn() // 账号额度变了，插件据此重读剩余额度
    if (!sessionId) return
    const before = usage.sessions.get(sessionId)
    usage.sessions.delete(sessionId)
    usage.sessions.set(sessionId, { total: (before?.total ?? 0) + credits, last: credits })
    if (usage.sessions.size > 500) usage.sessions.delete(usage.sessions.keys().next().value)
  }

  async function open(model, effort, tools, sessionId, signal) {
    const events = []
    let wake
    const push = event => { events.push(event); wake?.() }
    const context = models.context(model) // 启动时传给 CLI，和报给词元工坊的是同一个数
    const talk = { model, effort, context, spent: 0, tools: JSON.stringify(tools), sessionId, consumed: [], calls: [], said: '', broken: false, busy: false }
    const bridge = tools.length > 0 ? await startToolBridge({ tools, onCall: call => push({ call }), onBroken: () => { talk.broken = true } }) : undefined
    const start = () => openAcp({ subprocess, cliPath: cliPath(), configDir, mcp: bridge?.config, contextWindow: context, startMs, signal, onUpdate: update => {
      if (update.content?.type !== 'text' || !update.content.text) return
      if (update.sessionUpdate === 'agent_message_chunk') push({ text: update.content.text })
      if (update.sessionUpdate === 'agent_thought_chunk') push({ thought: update.content.text })
    } })
    let acp
    try {
      // 实测偶尔有一次启动没有反应，再启动就正常。这时还没有发送任何内容，自动重试一次。
      acp = await start().catch(error => { if (error.code === 'start_timeout' && !signal?.aborted) return start(); throw error })
      await acp.setModel(model)
      talk.defaultEffort = readEfforts(acp.configOptions)?.defaultEffort
      // 档位以这次会话里 Qoder 给出的为准：模型列表可能已经变了。没选档位就用 Qoder 自己的默认值。
      if (effort !== undefined) {
        if (!(readEfforts(acp.configOptions)?.efforts ?? []).some(row => row.id === effort)) throw llmError('effort')
        await acp.setConfigOption('reasoning_effort', effort)
      }
    } catch (error) { bridge?.close(); await acp?.close(); throw error }
    let timer
    Object.assign(talk, {
      events, bridge, acp,
      send(text) {
        talk.said = ''
        acp.prompt(text).then(result => push({ result }), error => push({ error }))
      },
      async next() { while (events.length === 0) await new Promise(resolve => { wake = resolve }); return events.shift() },
      /** 没人用时过一会儿关掉；等工具结果时等得久一些，因为用户可能还没确认。 */
      rest() { clearTimeout(timer); timer = setTimeout(() => { void talk.close() }, talk.calls.length > 0 ? TOOL_WAIT_MS : idleMs); timer.unref?.() },
      close: () => talk.closed ??= (async () => {
        clearTimeout(timer)
        talk.broken = true
        if (live.get(sessionId) === talk) live.delete(sessionId)
        await acp.close()
        bridge?.close()
        running.delete(talk)
      })(),
    })
    running.add(talk)
    return talk
  }

  /** 已有会话正好停在这次请求的前面时，返回新增的消息；否则返回 undefined，重新开始。 */
  function continuation(talk, options, tools) {
    if (!talk || talk.broken || talk.busy || talk.acp.failed || talk.model !== options.model || talk.tools !== JSON.stringify(tools) || talk.system !== options.system) return undefined
    // 换了思考强度或上下文大小要重开会话；正在等工具结果时先做完这一轮，免得工具重做一遍。
    // 没选档位和选了 Qoder 的默认档位是一回事：刷新模型后词元工坊才知道默认档位，不算换档。
    const changed = (options.reasoningEffort ?? talk.defaultEffort) !== (talk.effort ?? talk.defaultEffort) || talk.context !== models.context(options.model)
    if (talk.calls.length === 0 && changed) return undefined
    const { messages } = options
    const at = talk.consumed.length
    if (messages.length <= at + 1 || talk.consumed.some((mark, index) => fingerprint(messages[index]) !== mark)) return undefined
    const answer = messages[at]
    if (answer.role !== 'assistant') return undefined
    const text = answer.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const calls = answer.content.filter(block => block.type === 'tool-call').map(block => block.id)
    if (text !== talk.said || calls.length !== talk.calls.length || calls.some((id, index) => id !== talk.calls[index])) return undefined
    const added = messages.slice(at + 1)
    const results = added.filter(message => message.role === 'tool').map(message => message.toolCallId)
    return calls.every(id => results.includes(id)) && results.every(id => calls.includes(id)) ? added : undefined
  }

  async function* stream(options) {
    const { signal, purpose } = options
    signal?.throwIfAborted()
    if (!models.agreed() || !models.enabled().some(row => row.id === options.model)) throw llmError('not_enabled')
    const tools = (options.tools ?? []).filter(isOffered).map(({ name, description, parameters }) => ({ name, description, parameters }))
    // 标题、压缩等后台请求和没有对话编号的请求用完即关，不影响正在进行的对话。
    const keep = purpose === undefined && options.sessionId !== undefined && !live.get(options.sessionId)?.busy
    const sessionId = keep ? options.sessionId : `once-${randomUUID()}`
    const writer = createWriter(secret, sessionId)
    let talk = keep ? live.get(sessionId) : undefined
    const onAbort = () => { void talk?.close() }
    try {
      const added = continuation(talk, options, tools)
      if (added) {
        talk.busy = true
        signal?.addEventListener('abort', onAbort, { once: true })
        const answered = added.filter(message => message.role === 'tool')
        const extra = added.filter(message => message.role !== 'tool')
        if (answered.length > 0) {
          talk.said = ''
          for (const [index, message] of answered.entries()) {
            const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
            // 执行工具期间用户又说了话：附在最后一个结果后面，模型马上能看到。
            const more = index === answered.length - 1 ? writer.entries(extra) : ''
            talk.bridge.answer(message.toolCallId, more ? `${text}\n\nNew in the conversation:\n${more}` : text, message.isError === true)
          }
        } else talk.send(writer.added(extra))
      } else {
        await talk?.close()
        talk = await open(options.model, options.reasoningEffort, tools, sessionId, signal)
        talk.busy = true
        talk.system = options.system
        if (keep) {
          for (const old of live.values()) if (live.size >= MAX_LIVE && !old.busy && old.calls.length === 0) await old.close()
          live.set(sessionId, talk)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        signal?.throwIfAborted()
        talk.send(writer.whole({ system: options.system, messages: options.messages, tools }))
      }
      talk.calls = []
      talk.consumed = options.messages.map(fingerprint)
      yield* read(talk, keep ? options.sessionId : undefined, signal)
      talk.busy = false
      if (keep && !talk.broken) talk.rest()
      else await talk.close()
    } catch (error) {
      await talk?.close()
      signal?.throwIfAborted()
      if (error.failure) throw error
      const why = reason(error)
      if (why === 'not_signed_in') onSignedOut()
      throw llmError(why)
    } finally {
      signal?.removeEventListener('abort', onAbort)
      if (talk?.busy) await talk.close() // 调用方提前停止读取
    }
  }

  async function* read(talk, sessionId, signal) {
    let index = -1, type, text = '', any = false
    const end = function* () {
      if (type) yield { type: 'block-end', index, block: { type, text } }
      type = undefined; text = ''
    }
    const piece = function* (kind, value) {
      any = true
      if (type !== kind) { yield* end(); type = kind; index++; yield { type: 'block-start', index, blockType: kind } }
      text += value
      yield { type: kind === 'text' ? 'text-delta' : 'reasoning-delta', index, text: value }
    }
    for (;;) {
      const event = await talk.next()
      signal?.throwIfAborted()
      if (event.text !== undefined) { talk.said += event.text; yield* piece('text', event.text); continue }
      if (event.thought !== undefined) { yield* piece('reasoning', event.thought); continue }
      if (event.error) throw event.error
      if (event.call) {
        yield* end()
        const calls = [event.call]
        // 模型可能一次要用几个工具，几乎同时到达，合成一批交给词元工坊。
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
      const { stopReason, _meta } = event.result ?? {}
      // 实测 total_credits 是这段 Qoder 会话的累计值，只记新增的部分。
      const spent = _meta?.quota?.total_credits
      if (Number.isFinite(spent)) { record(sessionId, spent - talk.spent); talk.spent = Math.max(talk.spent, spent) }
      if (stopReason === 'refusal') throw llmError('refused')
      if (stopReason !== 'end_turn' && stopReason !== 'max_tokens') throw llmError('other')
      if (!any) throw llmError('empty')
      yield* end()
      yield { type: 'finish', reason: { kind: stopReason === 'max_tokens' ? 'max-tokens' : 'stop' } }
      return
    }
  }

  const describe = row => ({
    provider: PROVIDER, id: row.id, name: row.name, inputModalities: ['text'],
    ...(row.efforts?.length ? { reasoning: { efforts: row.efforts, ...(row.defaultEffort ? { defaultEffort: row.defaultEffort } : {}) } } : {}),
  })
  class QoderAdapter extends Base {
    providerInfo(provider) {
      const note = providerNote()
      return { id: provider, name: providerName(), ...(note === undefined ? {} : { note }) }
    }
    providerRetryPolicy() { return undefined }
    async listModels() {
      return models.enabled().map(row => ({ ...describe(row), ...(row.rate === null ? {} : { badge: { text: `${row.rate}x`, tone: 'neutral' } }) }))
    }
    async resolveModel(provider, model) {
      const row = models.enabled().find(item => item.id === model) ?? { id: model, name: model }
      return { ...describe(row), provider, context: { contextWindow: models.context(model) } }
    }
    stream(options) { return stream(options) }
  }

  return {
    adapter: new QoderAdapter(),
    /** 读取账号可用的模型，不发送消息，不用额度。 */
    async discover(signal) {
      const acp = await openAcp({ subprocess, cliPath: cliPath(), configDir, startMs, signal })
      try {
        const rows = []
        for (const row of acp.models.filter(item => isShown(item.modelId))) {
          // 思考强度按模型给出，逐个切过去读；读不到就当作这个模型不支持。
          signal?.throwIfAborted()
          rows.push({ ...row, ...await acp.setModel(row.modelId).then(readEfforts, () => undefined) })
        }
        return rows
      } finally { await acp.close() }
    },
    usage: sessionId => sessionId === undefined ? usage.total : usage.sessions.get(sessionId),
    /** 用户停止了这一轮，但 Qoder 还在等工具结果。 */
    async idle(sessionId) { const talk = live.get(sessionId); if (talk && !talk.busy && talk.calls.length > 0) await talk.close() },
    async forget(sessionId) { await live.get(sessionId)?.close() },
    async stopModel(id) { await Promise.all([...running].filter(talk => talk.model === id).map(talk => talk.close())) },
    async close() { await Promise.all([...running].map(talk => talk.close())) },
  }
}
