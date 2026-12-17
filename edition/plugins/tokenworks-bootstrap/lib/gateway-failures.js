// 学校网关返回的三类失败，在报给用户和重试之前处理：
//   - 图片超过模型上限：网关措辞为 `carries N image items, above this model's limit of M`（LiteLLM 原版为
//     `supports at most M image inputs; got N`，Responses API 可能写作 `input_image`）。DSH 新底座不知道每个模型的上限，
//     转成 IMAGE_OFFLOAD_REQUIRED 并给出要移出的张数，由内置的 compaction-image-offload 把最旧的图换成文字说明后重试；上限以网关为准。
//   - Responses API 流内 `response.failed` 服务端瞬时错误（`server_error` / `internal_error` / `stream_error`）：
//     pi-ai 流内抛错会被归为 `PI_AI_ERROR`，这里改写为 `SERVER` 以便进入现有 RETRYABLE_CODES 触发重试。
//     `stream_error` 是平台推理引擎出错（`Stream error: engine finished the request with an error (see engine logs)`、
//     `… engine core reported fatal failure`）；Chat Completions 线路上同一错误由 LiteLLM 包成
//     `litellm.APIConnectionError: … OpenAIException - Stream error: engine …`，也认。12-16 现场记录里都是 0 输出、
//     开始后 5–9 秒失败，重发同一请求是安全的。
//   - 模型平台超时：流空闲超时（`stream idle timeout after …ms`）与等不到响应（`Request timed out`）各计一次，
//     交给错误上报，带路由、模型 ID 和不含内容的分档上下文（timeoutDetail）。
// 失败在新底座里多以 finish 消息送达，少数直接抛出，两种都处理。

export const IMAGE_OFFLOAD_REQUIRED = 'IMAGE_OFFLOAD_REQUIRED'

const IMAGE_CARRIES = /carries (\d+) (?:input_)?image items?\W+above this model's limit of (\d+)/i
const IMAGE_AT_MOST = /supports at most (\d+) (?:input_)?image inputs?\W+got (\d+)/i
const RESPONSES_SERVER_ERROR = /^(?:server_error|internal_error|stream_error)\b/i
// 平台推理引擎在流里报错（不分 Responses / Chat Completions 线路）。
const ENGINE_STREAM_ERROR = /\bStream error: engine\b/i
const IDLE_TIMEOUT = /stream idle timeout after \d+ms/

/** 网关报的图片超限 → 需要移出的最旧图片数；不是这类报错返回 0。 */
export function imageOverflow(message) {
  const text = String(message ?? '')
  const carries = IMAGE_CARRIES.exec(text)
  const atMost = carries ? null : IMAGE_AT_MOST.exec(text)
  const [sent, limit] = carries ? [carries[1], carries[2]] : atMost ? [atMost[2], atMost[1]] : [0, 0]
  return Math.max(0, Number(sent) - Number(limit))
}

/** 流内的服务端瞬时错误（Responses `response.failed`、平台推理引擎出错；pi-ai 归入 PI_AI_ERROR）→ 改写为可重试的 SERVER。 */
export function isResponsesServerError(failure) {
  const message = String(failure?.message ?? '')
  return failure?.code === 'PI_AI_ERROR' && (RESPONSES_SERVER_ERROR.test(message) || ENGINE_STREAM_ERROR.test(message))
}

/** TIMEOUT 失败分两种：流开始后长时间没有输出（idle）与一直等不到响应（request）。 */
export function timeoutKind(failure) {
  if (failure?.code !== 'TIMEOUT') return null
  return IDLE_TIMEOUT.test(String(failure.message ?? '')) ? 'idle' : 'request'
}

const bucket = (value, edges) => edges.find(([limit]) => value < limit)?.[1] ?? edges.at(-1)[1]
const WAIT = [[30_000, 'lt30s'], [60_000, '30-60s'], [180_000, '1-3m'], [300_000, '3-5m'], [Infinity, 'gt5m']]
const INPUT = [[16_384, 'lt16k'], [65_536, '16-64k'], [131_072, '64-128k'], [262_144, '128-256k'], [Infinity, 'gt256k']]
const PHASES = { 'reasoning-delta': 'reasoning', 'tool-call-delta': 'tool-args', 'text-delta': 'text' }

/** 请求的字符数（系统提示加消息的 JSON），只用来分档。 */
function inputChars(request) {
  try { return String(request?.system ?? '').length + JSON.stringify(request?.messages ?? []).length } catch { return 0 }
}

/**
 * 超时时的上下文，只有分档和固定词，不含内容：等了多久、卡在哪一步（还没收到第一段输出 / 思考 / 写工具参数 /
 * 输出正文）、推理强度、输入大小、这个会话里连着失败到第几次、有没有带工具。
 * 新底座的请求不设 tool_choice（缺省 auto）、不用限制性解码（工具没有 constrainedSampling），所以不报这两项。
 */
export function timeoutDetail({ startedAt, now, phase, request, attempt }) {
  return {
    wait: bucket(Math.max(0, now - startedAt), WAIT),
    phase,
    effort: typeof request?.reasoningEffort === 'string' && /^[a-z]{1,12}$/.test(request.reasoningEffort) ? request.reasoningEffort : 'default',
    input: bucket(inputChars(request), INPUT),
    attempt: attempt >= 3 ? '3+' : String(attempt),
    tools: request?.tools?.length ? 'yes' : 'no',
  }
}

/**
 * @param {object} adapter dsh-llm 适配器
 * @param {{ LlmError: new (message: string, code: string, fields?: object) => Error, onTimeout?: (kind: 'idle' | 'request', provider: string, model: string, detail: object) => void, now?: () => number }} options
 */
export function withGatewayFailures(adapter, { LlmError, onTimeout = () => {}, now = Date.now }) {
  // 同一会话连着失败的次数（含重试），成功一次清零。
  const failures = new Map()
  const noteTimeout = (failure, request, state) => {
    const kind = timeoutKind(failure)
    if (!kind) return
    const session = request?.sessionId ?? ''
    const attempt = (failures.get(session) ?? 0) + 1
    // 计数不能影响对话：上报出错只丢这一次计数。
    try { onTimeout(kind, request?.provider, request?.model, timeoutDetail({ startedAt: state.startedAt, now: now(), phase: state.phase, request, attempt })) } catch {}
  }
  const settle = (request, failed) => {
    const session = request?.sessionId ?? ''
    if (!failed) { failures.delete(session); return }
    failures.set(session, (failures.get(session) ?? 0) + 1)
    if (failures.size > 200) failures.delete(failures.keys().next().value)
  }
  async function* guard(chunks, request) {
    const state = { startedAt: now(), phase: 'no-output' }
    try {
      for await (const chunk of chunks) {
        if (PHASES[chunk?.type]) state.phase = PHASES[chunk.type]
        const failure = chunk?.type === 'finish' && chunk.reason?.kind === 'error' ? chunk.reason.failure : null
        if (failure) noteTimeout(failure, request, state)
        if (chunk?.type === 'finish') settle(request, failure !== null)
        if (!failure) { yield chunk; continue }
        const offload = failure.code === IMAGE_OFFLOAD_REQUIRED ? 0 : imageOverflow(failure.message)
        if (offload > 0) {
          yield { ...chunk, reason: { ...chunk.reason, failure: { ...failure, code: IMAGE_OFFLOAD_REQUIRED, offloadImages: offload } } }
        } else if (isResponsesServerError(failure)) {
          yield { ...chunk, reason: { ...chunk.reason, failure: { ...failure, code: 'SERVER' } } }
        } else {
          yield chunk
        }
      }
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      noteTimeout(error, request, state)
      settle(request, true)
      const offload = error?.code === IMAGE_OFFLOAD_REQUIRED ? 0 : imageOverflow(error?.message)
      if (offload > 0) throw new LlmError(String(error.message), IMAGE_OFFLOAD_REQUIRED, { cause: error, offloadImages: offload })
      if (isResponsesServerError(error)) throw new LlmError(String(error.message), 'SERVER', { cause: error })
      throw error
    }
  }
  const wrapped = Object.create(adapter)
  wrapped.stream = options => guard(adapter.stream(options), options)
  if (typeof adapter.prepareCall === 'function') {
    wrapped.prepareCall = async (...args) => {
      const prepared = await adapter.prepareCall(...args)
      return { ...prepared, stream: options => guard(prepared.stream(options), options) }
    }
  }
  return wrapped
}
