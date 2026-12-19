// Host 的会话事件 → Runtime API 的公开事件。
//
// 这一层是纯函数：不读盘、不抛错。Host 事件来自网络，形状不可信，
// 任何对不上的事件一律返回 null（调用方丢弃），绝不能让一个畸形事件打挂 run。
// 事件里的字符串一律过 redact()：工具参数与工具输出经常带着凭据。
import { redact } from '../redact.mjs'

const ARGUMENT_LIMIT = 16 * 1024
const MESSAGE_LIMIT = 256 * 1024
const TRUNCATION = '\n…[truncated]'

/** 按字节截断，且不会把一个多字节字符切成两半。 */
function cap(text, limit) {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= limit) return text
  let end = limit - Buffer.byteLength(TRUNCATION, 'utf8')
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1
  return `${bytes.subarray(0, end).toString('utf8')}${TRUNCATION}`
}

function clean(text, limit) {
  // 先涂改再截断：截断不会把已经涂掉的凭据露出来。
  return cap(redact(String(text)), limit)
}

/** turn / step / callId 这类标量字段：只认有限数字与非空字符串，其余给 null。 */
function scalar(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.length > 0) return value
  return null
}

function stringOrNull(value) {
  return typeof value === 'string' && value.length > 0 ? redact(value) : null
}

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 把消息里的文本块按顺序拼起来；没有文本块就是空串。 */
export function textOf(message) {
  if (typeof message === 'string') return message
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/** assistant/message 的用量 → 公开形状；缺 inputTokens/outputTokens 就不认。 */
export function usageOf(event) {
  if (event?.type !== 'assistant/message') return null
  const usage = event.data?.usage
  if (usage === null || typeof usage !== 'object') return null
  const inputTokens = numberOrNull(usage.inputTokens)
  const outputTokens = numberOrNull(usage.outputTokens)
  if (inputTokens === null || outputTokens === null) return null
  const mapped = { inputTokens, outputTokens }
  for (const key of ['totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
    const value = numberOrNull(usage[key])
    if (value !== null) mapped[key] = value
  }
  return mapped
}

/** request/header 与 request/context → {provider, model, reasoningEffort?}；缺 provider 或 model 就是 null。 */
export function modelOf(event) {
  const type = event?.type
  if (type !== 'request/header' && type !== 'request/context') return null
  const source = type === 'request/header' ? event.data?.header?.config : event.data
  const provider = stringOrNull(source?.provider)
  const model = stringOrNull(source?.model)
  if (provider === null || model === null) return null
  const effort = stringOrNull(source?.reasoningEffort)
  return effort === null ? { provider, model } : { provider, model, reasoningEffort: effort }
}

/** deliverables/presented → 交付物路径列表（相对工作区或绝对路径，原样给出去）。 */
export function presentedPaths(event) {
  if (event?.type !== 'deliverables/presented') return []
  const files = event.data?.files
  if (!Array.isArray(files)) return []
  const paths = []
  for (const file of files) {
    if (typeof file?.path === 'string' && file.path.length > 0) paths.push(redact(file.path))
  }
  return paths
}

function errorOf(value) {
  if (typeof value === 'string' && value.length > 0) return { code: null, message: clean(value, ARGUMENT_LIMIT) }
  if (value === null || typeof value !== 'object') return null
  const code = stringOrNull(value.code)
  const message = typeof value.message === 'string' && value.message.length > 0 ? clean(value.message, ARGUMENT_LIMIT) : null
  if (code === null && message === null) return null
  return { code, message }
}

function toolErrorOf(value) {
  if (value === null || typeof value !== 'object') return null
  const mapped = { name: stringOrNull(value.name), code: stringOrNull(value.code) }
  const reason = stringOrNull(value.reason)
  if (reason !== null) mapped.reason = reason
  return mapped
}

function argumentsOf(value) {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try { return JSON.stringify(value) ?? '' } catch { return '' }
}

/**
 * SessionWireEvent {type, seq, time, data} → {type, data}；不认识或畸形的返回 null。
 */
export function normalizeHostEvent(event) {
  if (event === null || typeof event !== 'object') return null
  const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
  const turn = scalar(data.turn)
  const step = scalar(data.step)

  switch (event.type) {
    case 'turn/start':
      return { type: 'turn.started', data: { turn } }

    case 'turn/end': {
      const reason = data.reason !== null && typeof data.reason === 'object' ? data.reason : {}
      const mapped = {
        turn,
        outcome: typeof reason.kind === 'string' && reason.kind.length > 0 ? reason.kind : 'unknown',
      }
      const cause = stringOrNull(reason.reason?.kind)
      if (cause !== null) mapped.cause = cause
      const error = errorOf(reason.error)
      if (error !== null) mapped.error = error
      return { type: 'turn.ended', data: mapped }
    }

    case 'assistant/message': {
      const mapped = { turn, step, text: clean(textOf(data.message), MESSAGE_LIMIT) }
      const usage = usageOf(event)
      if (usage !== null) mapped.usage = usage
      if (data.interrupted === true) mapped.interrupted = true
      return { type: 'message.assistant', data: mapped }
    }

    case 'tool/call':
      return {
        type: 'tool.called',
        data: {
          turn,
          step,
          callId: scalar(data.callId),
          name: stringOrNull(data.name),
          arguments: clean(argumentsOf(data.arguments), ARGUMENT_LIMIT),
        },
      }

    case 'tool/result': {
      const message = data.message !== null && typeof data.message === 'object' ? data.message : {}
      const mapped = {
        turn,
        step,
        callId: scalar(message.toolCallId),
        isError: message.isError === true,
        text: clean(textOf(message), ARGUMENT_LIMIT),
      }
      const error = toolErrorOf(data.error)
      if (error !== null) mapped.error = error
      return { type: 'tool.result', data: mapped }
    }

    default:
      return null
  }
}
