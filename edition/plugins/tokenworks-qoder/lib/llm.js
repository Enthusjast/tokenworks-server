// 把用户打开的 Qoder 模型接进词元工坊的模型列表。
// 每个对话保留一个 Qoder 会话：模型要用工具时暂停，等词元工坊确认并执行后把结果交回去；下一条消息只发新增内容，少花额度。
import { randomBytes, randomUUID } from 'node:crypto'
import { AcpError, TOOL_WAIT_MS, openAcp } from './acp.js'
import { isShown, readEfforts } from './models.js'
import { MAIN_IDLE_MS, SUBAGENT_IDLE_MS, getSharedProcessPool } from './acp-process-pool.mjs'
import { startToolBridge } from './tool-bridge.js'
import { createWriter, fingerprint, isOffered, leadingSystem, omittedImageText, systemPrompt } from './transcript.js'

export const PROVIDER = 'tokenworks-qoder'
const IDLE_MS = MAIN_IDLE_MS
const BATCH_MS = 120

// 失败原因 → 底座的错误码和给用户看的说明。Qoder 的原始报错可能含敏感内容，不放进来。
const FAILURES = {
  not_installed: ['INVALID_CONFIG', 'Qoder CLI 没有找到，请到“插件 → Qoder”检查。 / The Qoder CLI was not found. Check Plugins → Qoder.'],
  not_signed_in: ['AUTH', 'Qoder 登录已过期，请到“插件 → Qoder”重新登录，或换回学校模型。 / Your Qoder sign-in has expired. Sign in again in Plugins → Qoder, or switch to a school model.'],
  no_credits: ['ACCOUNT_QUOTA', 'Qoder 额度已用完。可以到 tokenworks.ustc.edu.cn/qoder 领取学校共享额度，或换回学校模型继续。 / Your Qoder credits are used up. Claim shared USTC credits at tokenworks.ustc.edu.cn/qoder, or switch to a school model.'],
  compaction_not_signed_in: ['AUTH', 'Qoder 登录已过期，无法生成切换模型所需的上下文摘要；当前长对话换模型也会卡在这一步。请到“插件 → Qoder”重新登录后再试，或新开一个对话再用其他模型。 / Your Qoder sign-in has expired, so Qoder cannot create the summary needed to switch models; switching in this long conversation is blocked too. Sign in again in Plugins → Qoder, or start a new conversation with another model.'],
  compaction_no_credits: ['ACCOUNT_QUOTA', 'Qoder 额度已用完，无法生成切换模型所需的上下文摘要；当前长对话换模型也会卡在这一步。请到 tokenworks.ustc.edu.cn/qoder 领取额度后重试，或新开一个对话再用其他模型。如果其他模型也没有额度，请先领取或等额度重置。 / Your Qoder credits are used up, so Qoder cannot create the summary needed to switch models; switching in this long conversation is blocked too. Claim credits at tokenworks.ustc.edu.cn/qoder and try again, or start a new conversation with another model. If other models also have no credits, claim more or wait for the reset.'],
  not_enabled: ['UNKNOWN_MODEL', '这个 Qoder 模型没有打开，请到“插件 → Qoder”打开，或换一个模型。 / This Qoder model is off. Turn it on in Plugins → Qoder, or pick another model.'],
  effort: ['UNSUPPORTED_REASONING_EFFORT', '这个 Qoder 模型现在没有这个思考强度，请换一个档位或换一个模型。 / This Qoder model does not offer that reasoning effort right now. Pick another level or another model.'],
  not_isolated: ['INVALID_RESPONSE', (name, old) => `Qoder 用了不该有的工具（${name ?? '名称未知'}），已停止。${old ? `你的 Qoder CLI 是 ${old.version}，比较旧，请到“插件 → Qoder”更新到 ${old.tested} 再试。` : ''} / Qoder used a tool that should be off (${name ?? 'name unknown'}), so it was stopped.${old ? ` Your Qoder CLI ${old.version} is old. Update to ${old.tested} in Plugins → Qoder and try again.` : ''}`],
  refused: ['CONTENT_REFUSED', 'Qoder 拒绝了这次请求。 / Qoder refused this request.'],
  start_timeout: ['TIMEOUT', 'Qoder 启动超时。 / Qoder took too long to start.'],
  empty: ['EMPTY_RESPONSE', 'Qoder 没有返回内容。 / Qoder returned nothing.'],
  too_long: ['CONTEXT_WINDOW_EXCEEDED', 'Qoder 的上下文放不下这次请求。请把 Qoder 的上下文大小调到更大的档位，或新开一个对话后再试。 / Qoder could not fit this request in its context window. Raise the Qoder context size or start a new conversation and try again.'],
  too_many_media: ['INVALID_REQUEST', 'Qoder 这次收到的图片或文档太多，没能完成。请减少附件后再试，或新开一个对话。 / Qoder received too many images or documents. Remove some and try again, or start a new conversation.'],
  max_turns: ['SERVER', 'Qoder 这次用的步骤太多，没能完成回答。请把任务拆小一点再试，或换一个模型。 / Qoder used too many steps to finish. Split the task into smaller parts or try another model.'],
  timed_out: ['TIMEOUT', 'Qoder 这次等得太久，没能完成回答。请稍后再试。 / Qoder timed out while answering. Please try again later.'],
  pool_busy: ['TIMEOUT', '当前本机 ACP 会话数已达并发上限，请等待已有任务完成或停止部分子代理后重试。 / Local ACP process limit reached. Wait for active sessions or stop some subagents and try again.'],
  image: ['UNSUPPORTED_CONTENT', '有一张图片读不到了，请重新添加后再发，或换一个模型。 / One of the images could not be read. Add it again or try another model.'],
  other: ['SERVER', 'Qoder 没能完成回答，请再试一次。 / Qoder could not finish the answer. Please try again.'],
}
function llmError(kind, detail, old) {
  const [code, text] = FAILURES[kind] ?? FAILURES.other
  // 工具名来自 Qoder，只显示像工具名的。
  const message = typeof text === 'function' ? text(typeof detail === 'string' && /^[\w.:-]{1,80}$/.test(detail) ? detail : undefined, old) : text
  return Object.assign(new Error(message), { code, failure: { code, message } })
}
// Qoder 的错误码见 https://docs.qoder.cn/cli/sdk/errors ，与 runner.js 相同；ACP 把它放在 data 里。
function reason(error) {
  if (error?.code === 'pool_busy') return 'pool_busy'
  if (!(error instanceof AcpError)) return 'other'
  if (error.code !== 'rpc') return FAILURES[error.code] ? error.code : 'other'
  const n = Number(error.detail?.data?.error_code ?? error.detail?.data?.errorCode ?? error.detail?.data?.code ?? error.detail?.code)
  if (n === 105) return 'not_signed_in'
  if ([110, 113, 114, 115, 116, 117, 118, 119, 122].includes(n)) return 'no_credits'
  if (n === 80411) return 'too_long'
  if (n === 80412) return 'too_many_media'
  if (n === 47902) return 'max_turns'
  if (n === 10408) return 'timed_out'
  return n === 406 ? 'refused' : 'other'
}

export function createQoderModels({ subprocess, cliPath, configDir, models, readImage, onSignedOut = () => {}, onTurn = () => {}, outdated = () => undefined, providerName = () => 'Qoder', providerNote = () => undefined, Base = Object, idleMs = IDLE_MS, subagentIdleMs = SUBAGENT_IDLE_MS, pool = getSharedProcessPool(), startMs, batchMs = BATCH_MS }) {
  const secret = randomBytes(32)
  const live = new Map() // 对话编号 → 会话
  const running = new Set() // 所有还没关掉的会话
  const inflight = new Set() // 排队中或启动中的请求，供 stopModel / close 同步取消
  const subagents = new Set() // 已登记的子代理会话编号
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

  async function loadImage(ref, signal) {
    let stored
    try {
      stored = await readImage?.(ref, signal)
    } catch (error) {
      if (signal?.aborted) throw error
      throw llmError('image')
    }
    if (stored === undefined) throw llmError('image')
    return { data: stored.data, mimeType: stored.ref?.mediaType ?? ref.mediaType }
  }

  async function open(model, effort, tools, sessionId, signal, systemText, isSubagent) {
    const spawnedExits = []
    let lastExitSettled = true
    let lastExitPromise = null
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
    const push = event => { events.push(event); wake?.() }
    const context = models.context(model) // 启动时传给 CLI，和报给词元工坊的是同一个数
    let talk
    try {
      lease = await pool.acquire({ sessionId, isSubagent, signal })
      signal?.throwIfAborted()
      if (!models.agreed() || !models.enabled().some(row => row.id === model)) {
        throw llmError('not_enabled')
      }
      talk = { model, effort, context, spent: 0, tools: JSON.stringify(tools), sessionId, isSubagent, lease, consumed: [], calls: [], said: '', broken: false, busy: false }
      bridge = tools.length > 0 ? await startToolBridge({ tools, onCall: call => push({ call }), onBroken: () => { talk.broken = true } }) : undefined
      const start = () => openAcp({ subprocess, cliPath: cliPath(), configDir, mcp: bridge?.config, contextWindow: context, systemPrompt: systemText, startMs, signal, onSpawn: exited => {
        lastExitSettled = false
        lastExitPromise = exited.finally(() => { lastExitSettled = true })
        spawnedExits.push(lastExitPromise)
      }, onUpdate: update => {
        if (update.content?.type !== 'text' || !update.content.text) return
        if (update.sessionUpdate === 'agent_message_chunk') push({ text: update.content.text })
        if (update.sessionUpdate === 'agent_thought_chunk') push({ thought: update.content.text })
      } })
      // 实测偶尔有一次启动没有反应，再启动就正常；但必须确认上一进程已真实退出，否则放弃重试防止突破硬上限。
      acp = await start().catch(async error => {
        if (error.code !== 'start_timeout' || signal?.aborted) throw error
        if (lastExitPromise && !lastExitSettled) {
          await Promise.race([lastExitPromise, new Promise(resolve => setTimeout(resolve, 1_000))])
          if (!lastExitSettled) throw error
        }
        signal?.throwIfAborted()
        return start()
      })
      await acp.setModel(model)
      talk.defaultEffort = readEfforts(acp.configOptions)?.defaultEffort
      // 档位以这次会话里 Qoder 给出的为准：模型列表可能已经变了。没选档位就用 Qoder 自己的默认值。
      if (effort !== undefined) {
        if (!(readEfforts(acp.configOptions)?.efforts ?? []).some(row => row.id === effort)) throw llmError('effort')
        await acp.setConfigOption('reasoning_effort', effort)
      }
    } catch (error) { bridge?.close(); await acp?.close(); releaseLease(); throw error }
    let timer
    Object.assign(talk, {
      events, bridge, acp, inMessage: acp.inMessage,
      send(text) {
        talk.said = ''
        acp.prompt(text).then(result => push({ result }), error => push({ error }))
      },
      async next() { while (events.length === 0) await new Promise(resolve => { wake = resolve }); return events.shift() },
      /**
       * 用户停止这一轮：只取消这次回答，保留会话和已经输出的内容，下一句接着用（实测取消后同一会话可继续）。
       * 等工具结果、进程已坏或没有在途回答时没法只取消，仍按原样关掉。
       */
      async cancel() {
        if (talk.broken || talk.acp.failed || talk.calls.length > 0 || !talk.acp.prompting) return talk.close()
        talk.cancelled = true
        talk.acp.cancel()
      },
      /** 没人用时过一会儿关掉；等工具结果时等得久一些，因为用户可能还没确认。子代理普通空闲走短兜底。 */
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
          await acp.close()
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

  /** 已有会话正好停在这次请求的前面时，返回新增的消息；否则返回 undefined，重新开始。 */
  function continuation(talk, options, tools, systemText) {
    if (!talk || talk.broken || talk.busy || talk.acp.failed || talk.model !== options.model || talk.tools !== JSON.stringify(tools) || talk.system !== systemText) return undefined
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
    // 压缩会用原对话的模型做一次独立摘要；Qoder 每次都是新会话，重放工具说明只会占用上下文，
    // 还可能让 Qoder 把摘要当成普通任务去调用工具。所以压缩请求不提供工具。
    const summarizing = purpose === 'compaction'
    const tools = summarizing ? [] : (options.tools ?? []).filter(isOffered).map(({ name, description, parameters }) => ({ name, description, parameters }))
    // 标题、压缩等后台请求和没有对话编号的请求用完即关，不影响正在进行的对话。
    const keep = purpose === undefined && options.sessionId !== undefined && !live.get(options.sessionId)?.busy
    const sessionId = keep ? options.sessionId : `once-${randomUUID()}`
    // 系统提示和工具说明放进 Qoder 的系统提示：新对话也能命中缓存，不占命令行长度。
    const systemText = systemPrompt({ system: [options.system, leadingSystem(options.messages)].filter(Boolean).join('\n\n'), tools })
    const writer = createWriter(secret, sessionId, loadImage)
    let talk = keep ? live.get(sessionId) : undefined
    const onAbort = () => { void talk?.cancel() }
    // 在首次 await 之前同步登记 inflight，避免刚发起请求或等待旧会话关闭期间被 forget/stopModel 漏掉
    const localAbort = new AbortController()
    const pending = { model: options.model, sessionId: options.sessionId ?? sessionId, controller: localAbort }
    inflight.add(pending)
    const openSignal = signal ? AbortSignal.any([signal, localAbort.signal]) : localAbort.signal
    try {
      const isSubagent = options.origin === 'subagent' || (options.sessionId !== undefined && subagents.has(options.sessionId))
      const added = continuation(talk, options, tools, systemText)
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
            // 执行工具期间用户又说了话：附在最后一个结果后面，模型马上能看到。
            const more = index === answered.length - 1 ? extra : []
            const content = await writer.toolContent(message, more, signal)
            talk.bridge.answer(message.toolCallId, content, message.isError === true)
          }
        } else talk.send(await writer.added(extra, signal))
      } else {
        if (talk) await talk.close()
        openSignal.throwIfAborted()
        talk = await open(options.model, options.reasoningEffort, tools, sessionId, openSignal, systemText, isSubagent)
        inflight.delete(pending)
        talk.busy = true
        talk.lease.setState('running')
        talk.system = systemText
        if (keep) live.set(sessionId, talk)
        signal?.addEventListener('abort', onAbort, { once: true })
        openSignal.throwIfAborted()
        talk.send(await writer.whole({ messages: options.messages, inline: talk.inMessage ? { system: options.system, tools } : undefined }, signal))
      }
      talk.calls = []
      talk.consumed = options.messages.map(fingerprint)
      yield* read(talk, keep ? options.sessionId : undefined, signal)
      talk.busy = false
      if (keep && !talk.broken) talk.rest()
      else await talk.close()
    } catch (error) {
      // 用户停止这一轮：只取消，保留会话和已经输出的内容，下一句按本地记录核对后接着用；其它情况照旧关掉。
      const kept = talk && talk.cancelled && !talk.broken && !talk.acp.failed && talk.calls.length === 0 && signal?.aborted
      if (kept) {
        talk.cancelled = false
        talk.busy = false
        if (keep) talk.rest(); else await talk.close()
      } else await talk?.close()
      signal?.throwIfAborted()
      if (error.failure) throw error
      const why = reason(error)
      if (why === 'not_signed_in') onSignedOut()
      const kind = summarizing && (why === 'no_credits' || why === 'not_signed_in') ? `compaction_${why}` : why
      throw llmError(kind, why === 'not_isolated' ? error.detail : undefined, outdated())
    } finally {
      inflight.delete(pending)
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
      if (stopReason === 'max_turn_requests') throw llmError('max_turns')
      if (stopReason !== 'end_turn' && stopReason !== 'max_tokens') throw llmError('other')
      if (!any) throw llmError('empty')
      yield* end()
      yield { type: 'finish', reason: { kind: stopReason === 'max_tokens' ? 'max-tokens' : 'stop' } }
      return
    }
  }

  const modalities = row => row.vision === true ? ['text', 'image'] : ['text']
  const describe = row => ({
    provider: PROVIDER, id: row.id, name: row.name, inputModalities: modalities(row),
    ...(row.efforts?.length ? { reasoning: { efforts: row.efforts, ...(row.defaultEffort ? { defaultEffort: row.defaultEffort } : {}) } } : {}),
  })
  const imageTokens = ref => {
    const pixels = Number(ref?.width) * Number(ref?.height)
    return Number.isFinite(pixels) && pixels > 0 ? Math.min(8192, Math.max(1, Math.ceil(pixels / 750))) : 1024
  }
  class QoderAdapter extends Base {
    providerInfo(provider) {
      const note = providerNote()
      return { id: provider, name: providerName(), ...(note === undefined ? {} : { note }) }
    }
    providerRetryPolicy() { return undefined }
    imageRequestPricing(provider, model) {
      const row = models.enabled().find(item => item.id === model)
      if (row?.vision !== true) return undefined
      return {
        priceImages: images => images.map(({ attachment: ref, offloaded }) => offloaded === true
          ? { visualTokens: 0, text: omittedImageText(ref) }
          : { visualTokens: imageTokens(ref), text: '' }),
      }
    }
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
    markSubagent(sessionId) { if (sessionId) subagents.add(sessionId) },
    /** 用户停止了这一轮，但 Qoder 还在等工具结果。 */
    async idle(sessionId) { const talk = live.get(sessionId); if (talk && !talk.busy && talk.calls.length > 0) await talk.close() },
    async forget(sessionId) {
      for (const entry of inflight) if (entry.sessionId === sessionId) entry.controller.abort(new Error('session_forgotten'))
      subagents.delete(sessionId)
      await live.get(sessionId)?.close()
    },
    async stopModel(id) {
      for (const entry of inflight) if (entry.model === id) entry.controller.abort(new Error('model_stopped'))
      await Promise.all([...running].filter(talk => talk.model === id).map(talk => talk.close()))
    },
    async close() {
      for (const entry of inflight) entry.controller.abort(new Error('plugin_closed'))
      subagents.clear()
      await Promise.all([...running].map(talk => talk.close()))
    },
  }
}
