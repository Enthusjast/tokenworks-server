// 从会话日志里取出失败的一轮，整理成提交给 ai-bootstrap /failure 的正文。
// 只取这一轮（turn/start 到 turn/end）；工具输出截到约 2000 字、其他长文本截到约 8000 字，
// 工具定义只留名字；整轮超过 256KB 就继续缩短文本，仍超就只留开头和结尾的事件，并标明 truncated。
// 不在确认弹窗里列出的内容不上报原文：系统提示词、注入的上下文（AGENTS.md、技能、记忆等）
// 和模型的思考过程只报字数。

/** 不是平台问题、不显示提交按钮的错误码：用户取消、登录失效、额度用完、上下文超长，以及学校线路上 Key 无效（401）、无权使用该模型（403）。 */
export const SKIP_CODES = new Set(['ABORTED', 'AUTH', 'QUOTA', 'ACCOUNT_QUOTA', 'CONTEXT_WINDOW_EXCEEDED', 'GATEWAY_KEY_INVALID', 'GATEWAY_FORBIDDEN'])
// 学校平台按状态码报的错里，这几种原因已经明确、界面上有中文说明告诉用户怎么办，提交给学校也查不出别的：
// 401 Key 无效、403 无权限、413 请求体过大、422 额度不足、429 限流。400、404、5xx 仍可提交。
// 状态码取自原文 `ustc-llm API error (429): …` 或某一行开头的 `429: …`（补了中文说明后原文在第二行）。
// 额度用完还有不带状态码的写法（`ExceededBudget: Key over 3h budget …`、`Budget has been exceeded! … Max budget: 30.0`）。
// 不把它们改成 QUOTA 等官方码，因为官方界面会把 QUOTA 的提示换成通用的「当前请求的额度已用尽」，丢掉具体说明。
const SKIP_STATUSES = new Set([401, 403, 413, 422, 429])
const GATEWAY_STATUS = /\bAPI error \((\d{3})\)|^(\d{3}):/m
const BUDGET_EXCEEDED = /\bExceededBudget\b|Budget has been exceeded!|"type"\s*:\s*"budget_exceeded"/
export const MAX_BYTES = 256 * 1024
const MAX_MESSAGE = 4000
const TEXT_LIMITS = [8192, 2048, 512, 128]
const TOOL_LIMIT = 2048
const KEEP_HEAD = 20
const KEEP_TAIL = 60
const TEXT_TYPES = new Set(['user/message', 'assistant/message', 'assistant/attempt'])

/** 这一轮的结束原因是可以提交的错误时，返回 { code, message }；否则 null。 */
export function reportableFailure(reason) {
  if (reason?.kind !== 'error') return null
  const code = typeof reason.error?.code === 'string' && reason.error.code ? reason.error.code : 'UNKNOWN'
  if (SKIP_CODES.has(code)) return null
  const message = typeof reason.error?.message === 'string' ? reason.error.message : ''
  if (BUDGET_EXCEEDED.test(message)) return null
  const status = GATEWAY_STATUS.exec(message)
  if (status && SKIP_STATUSES.has(Number(status[1] ?? status[2]))) return null
  return { code, message: message.slice(0, MAX_MESSAGE) }
}

/** turn/start 到 turn/end（含）之间的事件；这一轮还没结束就取到日志末尾。 */
export function turnEvents(events, turn) {
  const start = events.findIndex(event => event.type === 'turn/start' && event.data?.turn === turn)
  if (start < 0) return []
  const end = events.findIndex((event, index) => index > start && event.type === 'turn/end' && event.data?.turn === turn)
  return events.slice(start, end < 0 ? events.length : end + 1)
}

function clip(value, limit, state) {
  if (typeof value === 'string') {
    if (value.length <= limit) return value
    state.cut = true
    return `${value.slice(0, limit)}…[截断，原长 ${value.length}]`
  }
  if (Array.isArray(value)) return value.map(item => clip(item, limit, state))
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item, limit, state)]))
  return value
}

/** 字符串总长（不算 type 标签），用于「只报字数」。 */
function chars(value) {
  if (typeof value === 'string') return value.length
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + chars(item), 0)
  if (value !== null && typeof value === 'object') return Object.entries(value).reduce((sum, [key, item]) => key === 'type' ? sum : sum + chars(item), 0)
  return 0
}

const omitted = content => [{ type: 'omitted', chars: chars(content) }]

/** 思考过程：回复里的 reasoning 块、流记录里的 reasoning-chunks，只留类型和字数。 */
function dropReasoning(value) {
  if (Array.isArray(value)) return value.map(dropReasoning)
  if (value === null || typeof value !== 'object') return value
  if (value.type === 'reasoning') return { type: 'reasoning', omitted: true, chars: chars(value.text) }
  if (value.type === 'reasoning-chunks') return { type: 'reasoning-chunks', omitted: true, chars: chars(value.texts) }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, dropReasoning(item)]))
}

/** 系统提示词、developer 消息，以及不是用户亲手发的 user/message（注入的上下文）。 */
function hidden(type, data) {
  if (type === 'system/message' || type === 'developer/message') return true
  return type === 'user/message' && typeof data?.source?.kind === 'string' && data.source.kind !== 'user'
}

function project(event, textLimit, state) {
  const { type, seq, time } = event
  let data = event.data
  if (hidden(type, data)) {
    data = type === 'user/message' ? { ...data, content: omitted(data.content) }
      : { ...data, message: { ...data?.message, content: omitted(data?.message?.content) } }
  }
  data = dropReasoning(data)
  // 工具定义很长且和失败无关：只留名字。
  if (type === 'request/header' && Array.isArray(data?.header?.tools)) {
    data = { ...data, header: { ...data.header, tools: data.header.tools.map(tool => tool?.name ?? '?') } }
  }
  const limit = type === 'tool/result' ? Math.min(TOOL_LIMIT, textLimit) : TEXT_TYPES.has(type) ? textLimit : Math.min(TOOL_LIMIT, textLimit)
  return { type, seq, time, data: clip(data, limit, state) }
}

function collect(value, key, out) {
  if (Array.isArray(value)) for (const item of value) collect(item, key, out)
  else if (value !== null && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      if (name === key && typeof item === 'string') out.add(item)
      else collect(item, key, out)
    }
  }
  return out
}

const RESPONSE_ID = /^[A-Za-z0-9_.:/=+-]{1,200}$/

/**
 * 这一轮里平台给的响应编号，平台运维按它查日志。成功的步骤记在 assistant/* 的 responseId 上；
 * 失败的那次在 DSH 0.3 里只出现在失败原因的 requestId 上（网关的 x-request-id，如 Responses 线路的 `resp-…`），
 * 一并带上，放在最后。
 */
function failureResponseIds(slice, end) {
  const ids = collect(slice.filter(event => event.type.startsWith('assistant/')), 'responseId', new Set())
  const failed = end?.data?.reason?.error?.requestId
  if (typeof failed === 'string') { ids.delete(failed); ids.add(failed) }
  return [...ids].filter(id => RESPONSE_ID.test(id)).slice(-20)
}
const MODEL = /^[A-Za-z0-9_.:/@+-]{1,128}$/
const encoder = new TextEncoder()
const size = value => encoder.encode(JSON.stringify(value)).length

// 只裁剪已投影的普通 JSON 数组。保留第一项和末尾，每少一项也少一个逗号。
// 先按 UTF-8 字节计数，最后一次移除，避免每删一项都重新编码整份记录。
function trimMiddle(items, bytes, limit, keepTail) {
  let next = 1
  while (bytes > limit && next < items.length - keepTail) {
    bytes -= size(items[next]) + 1
    next++
  }
  if (next > 1) items.splice(1, next - 1)
  return bytes
}

/**
 * @param {{ events: object[], sessionId: string, turn: number, version: string, os: string, arch: string }} input
 * @returns {{ body: object, bytes: number, eventCount: number } | null} 这一轮不是可提交的失败时为 null。
 */
export function buildFailureRecord({ events, sessionId, turn, version, os, arch, plugins }) {
  const slice = turnEvents(events, turn)
  const end = slice.at(-1)
  const failure = end?.type === 'turn/end' ? reportableFailure(end.data?.reason) : null
  if (failure === null) return null
  const responseIds = failureResponseIds(slice, end)
  const model = [...collect(slice.filter(event => event.type === 'request/header'), 'model', new Set())].filter(id => MODEL.test(id)).at(-1)
  const envelope = {
    schemaVersion: 1, version, os, arch, sessionId: String(sessionId), turn, failure,
    ...model === undefined ? {} : { model }, responseIds,
    time: new Date(end.time ?? Date.now()).toISOString(), truncated: false,
    ...Array.isArray(plugins) && plugins.length ? { plugins } : {},
  }
  let body
  for (const limit of TEXT_LIMITS) {
    const state = { cut: false }
    const projected = slice.map(event => project(event, limit, state))
    body = { ...envelope, truncated: state.cut, events: projected }
    const bytes = size(body)
    if (bytes <= MAX_BYTES) return { body, bytes, eventCount: slice.length }
  }
  // 文本已缩到最短仍超：只留开头和结尾。
  body.truncated = true
  if (slice.length > KEEP_HEAD + KEEP_TAIL) body.events = [...body.events.slice(0, KEEP_HEAD), ...body.events.slice(-KEEP_TAIL)]
  const bytes = trimMiddle(body.events, size(body), MAX_BYTES, 1)
  return { body, bytes, eventCount: slice.length }
}

// 出问题的那次请求（bootstrap 的 failedRequest() 记下的）：API 无状态，一次请求已带全部上下文。
// 正文上限低于服务端 1MB（nginx 默认）。超了先缩较早消息里的长文本（最后两条不动），仍超就去掉中间的消息。
export const MAX_REQUEST_BYTES = 960 * 1024
const REQUEST_TEXT_LIMITS = [16384, 4096, 1024, 256]
const KEEP_RECENT = 2

function clipMessage(message, limit, state) {
  return { ...message, content: Array.isArray(message.content) ? message.content.map(block => clip(block, limit, state)) : clip(message.content, limit, state) }
}

/**
 * @param {{ events: object[], request: object, capturedAt: number, sessionId: string, turn: number, version: string, os: string, arch: string }} input
 *   capturedAt 是请求失败时记下的时间（毫秒）：早于这一轮开始的，是上一轮留下的，不用。
 * @returns {{ body: object, bytes: number, eventCount: number } | null} 这一轮不是可提交的失败、或请求不是这一轮的时为 null。
 */
export function buildRequestRecord({ events, request, capturedAt, sessionId, turn, version, os, arch, plugins }) {
  const slice = turnEvents(events, turn)
  const end = slice.at(-1)
  const failure = end?.type === 'turn/end' ? reportableFailure(end.data?.reason) : null
  if (failure === null || !request || !Array.isArray(request.messages)) return null
  // 只认会话里最后一轮：之后又发过请求，记下的就不是这一轮的了。
  if (events.some(event => event.type === 'turn/start' && event.data?.turn > turn)) return null
  // 这一轮在发请求之前就失败时（例如配置尚未获取），内存里还是上一轮的请求。
  const started = slice.find(event => event.type === 'turn/start')?.time
  if (!Number.isFinite(capturedAt) || !Number.isFinite(started) || capturedAt < started) return null
  const responseIds = failureResponseIds(slice, end)
  const model = typeof request.model === 'string' && MODEL.test(request.model) ? request.model : undefined
  const envelope = {
    schemaVersion: 1, version, os, arch, sessionId: String(sessionId), turn, failure,
    ...model === undefined ? {} : { model }, responseIds,
    time: new Date(end.time ?? Date.now()).toISOString(), truncated: false,
    ...Array.isArray(plugins) && plugins.length ? { plugins } : {},
  }
  const count = request.messages.length
  let body = { ...envelope, request }
  let bytes = size(body)
  if (bytes <= MAX_REQUEST_BYTES) return { body, bytes, eventCount: count }
  const head = request.messages.slice(0, -KEEP_RECENT), recent = request.messages.slice(-KEEP_RECENT)
  for (const limit of REQUEST_TEXT_LIMITS) {
    const state = { cut: false }
    body = { ...envelope, truncated: true, request: { ...request, messages: [...head.map(message => clipMessage(message, limit, state)), ...recent] } }
    bytes = size(body)
    if (bytes <= MAX_REQUEST_BYTES) return { body, bytes, eventCount: count }
  }
  bytes = trimMiddle(body.request.messages, bytes, MAX_REQUEST_BYTES, KEEP_RECENT)
  return bytes <= MAX_REQUEST_BYTES ? { body, bytes, eventCount: count } : null
}
