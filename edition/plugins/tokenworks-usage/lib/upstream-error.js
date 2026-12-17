// ai-bootstrap 非 2xx 应答 → 带状态码、错误码与重试间隔的 Error。
// 错误码取 JSON 响应体的 error 字段；读不到或不是 JSON 时为 null，调用方按状态码处理。

/** 错误响应体只为读错误码，不必读太多。 */
const MAX_ERROR_BODY_CHARS = 16 * 1024
/** Retry-After 上限：防止异常值让面板长时间不再查询。 */
const MAX_RETRY_AFTER_MS = 10 * 60_000

/**
 * Retry-After 只认秒数或 HTTP 日期；缺失或无法解析时为 null。
 * @param {string | null} value
 * @param {number} now
 */
export function parseRetryAfter(value, now = Date.now()) {
  if (typeof value !== 'string' || value.trim() === '') return null
  const text = value.trim()
  let ms
  if (/^\d+$/.test(text)) ms = Number(text) * 1000
  else {
    const at = Date.parse(text)
    if (!Number.isFinite(at)) return null
    ms = at - now
  }
  if (!Number.isFinite(ms) || ms <= 0) return null
  return Math.min(ms, MAX_RETRY_AFTER_MS)
}

/**
 * @param {Response} response 非 2xx 应答
 * @returns {Promise<Error & { status: number, code: string | null, retryAfterMs: number | null }>}
 */
export async function upstreamError(response) {
  let code = null
  try {
    const text = await response.text()
    if (text.length <= MAX_ERROR_BODY_CHARS) {
      const body = JSON.parse(text)
      if (body !== null && typeof body === 'object' && typeof body.error === 'string' && /^[a-z0-9_]{1,64}$/.test(body.error)) code = body.error
    }
  } catch {}
  const error = new Error(`HTTP ${response.status}`)
  return Object.assign(error, {
    status: response.status,
    code,
    retryAfterMs: parseRetryAfter(response.headers?.get?.('retry-after') ?? null),
  })
}

/** 失败后的等待时间：按 Retry-After，但不短于本地退避间隔。 */
export function backoffMs(error, fallbackMs) {
  const hinted = error?.retryAfterMs
  return typeof hinted === 'number' && hinted > fallbackMs ? hinted : fallbackMs
}

/** 平台暂时不可用（新服务端 503 llm_usage_unavailable，旧服务端 502 downstream_unavailable）。 */
export function isUsageUnavailable(error) {
  return error?.code === 'llm_usage_unavailable' || (error?.status === 502 && error?.code === 'downstream_unavailable')
}

/** 平台对用量查询限流。 */
export function isUsageBusy(error) {
  return error?.code === 'llm_usage_busy'
}
