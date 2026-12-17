// 宿主经 bootstrap 的 fetchUsage() 向 ai-bootstrap 查询平台额度快照，缓存用量结果。
// 平台接口要用应用令牌，只能由学校服务器代查；本机带登录令牌请求，不经手平台凭据。
// 网关地址与 Key 只用来判断登录配置是否就绪、是否已更换。

import { parseUsage } from './upstream.js'
import { backoffMs, isUsageBusy, isUsageUnavailable, upstreamError } from './upstream-error.js'

/** 成功结果的缓存时间：平台快照约每 60 秒才更新，查得更勤也拿不到新数据。 */
const FRESH_MS = 60_000
/** 失败后的重试间隔；服务端给了更长的 Retry-After 时按它来。 */
const FAIL_BACKOFF_MS = 5_000
const REQUEST_TIMEOUT_MS = 15_000
const MAX_BODY_CHARS = 256 * 1024

const UNKNOWN_LIMITS = Object.freeze({
  rpm: { known: false, unlimited: false, value: null },
  parallel: { known: false, unlimited: false, value: null },
  tpm: { known: false, unlimited: false, value: null },
})

/** 将请求错误转换为界面语言。 */
function describeError(error, language) {
  const en = language === 'en'
  if (!(error instanceof Error)) return en ? 'Could not retrieve quota. Please try again.' : '暂时无法获取用量，请稍后重试'
  // 平台暂时不通或限流：都是「稍后再试」，不是登录失效，文案不带状态码
  if (isUsageUnavailable(error)) return en ? 'Quota is temporarily unavailable. Please try again later.' : '用量查询暂不可用，稍后再试'
  if (isUsageBusy(error)) return en ? 'Quota queries are busy. Please try again later.' : '用量查询繁忙，稍后再试'
  if (error.name === 'TimeoutError' || error.name === 'AbortError') {
    return en ? `The campus service did not respond within ${REQUEST_TIMEOUT_MS / 1000} seconds` : `学校服务 ${REQUEST_TIMEOUT_MS / 1000} 秒内没有响应`
  }
  const status = /^HTTP (\d+)$/.exec(error.message)?.[1]
  if (status !== undefined) {
    if (status === '401' || status === '403') return en ? `The campus service rejected this sign-in (HTTP ${status}). Please sign in again.` : `学校服务拒绝了本次登录（HTTP ${status}），请重新登录`
    if (status === '404') return en ? 'The campus service does not offer quota queries yet' : '学校服务暂未开放用量查询'
    if (status === '429' || status === '503') return en ? `Quota queries are busy. Please try again later (HTTP ${status}).` : `用量查询繁忙，稍后再试（HTTP ${status}）`
    return en ? `The campus service returned HTTP ${status}` : `学校服务返回 HTTP ${status}`
  }
  if (error.message === 'fetch failed') {
    return en ? 'Could not connect to the campus service' : '无法连接学校服务'
  }
  if (error.message === '响应超过大小上限') return en ? 'The response exceeded the size limit' : error.message
  if (error.message === '返回的不是 JSON（可能被网关拦截）') return en ? 'The campus service returned an invalid JSON response' : '学校服务返回的不是 JSON'
  if (error.message.startsWith('usage:')) return en ? 'Could not read quota from the response' : '无法读取用量数据'
  return en ? 'Could not retrieve quota. Please try again.' : '暂时无法获取用量，请稍后重试'
}

function requestLanguage(request) {
  try {
    return JSON.parse(request)?.language === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
}

const sameCredential = (a, b) => a?.site === b?.site && a?.key === b?.key

/** 数据状态提示：平台快照未就绪、过旧或同步失败时金额为 null，不能显示成 0。 */
function describeSync(sync, anyKnown, language) {
  if (sync === null) return null
  const en = language === 'en'
  const text = {
    pending: en ? ['Usage is syncing. Check back shortly.', 'Some usage is still syncing; unknown amounts are not shown.'] : ['用量同步中，稍后再看', '部分用量同步中，未知金额不显示'],
    stale: en ? ['Usage is awaiting an update. Check back shortly.', 'Some usage is awaiting an update; unknown amounts are not shown.'] : ['用量待更新，稍后再看', '部分用量待更新，未知金额不显示'],
    error: en ? ['The platform could not sync usage. Check back later.', 'Some usage failed to sync; unknown amounts are not shown.'] : ['平台用量同步异常，稍后再看', '部分用量同步异常，未知金额不显示'],
  }[sync]
  return text[anyKnown ? 1 : 0]
}

/**
 * @param {{ getBootstrap: () => any, log?: { warn?: (message: string) => void } }} deps
 *   getBootstrap 从声明了注入的 Cordis 上下文读取当前运行时。
 */
export function createUsageService({ getBootstrap, log = {} }) {
  let cache = null // { probedAt, usage }
  let failure = null // { failedAt, error }
  let identity = null // { site, key }
  let generation = 0
  let inflight = null // { site, key, promise }
  let lastWarnings = ''

  const invalidate = () => {
    cache = null
    failure = null
    inflight = null
    generation += 1
  }

  /** 登录配置就绪后返回网关地址与 Key，用于判断配置是否更换。 */
  async function credential() {
    const bootstrap = getBootstrap()
    if (bootstrap === null || bootstrap === undefined || typeof bootstrap.fetchUsage !== 'function') return null
    const info = bootstrap.gatewayInfo()
    if (info === null || info === undefined) return null
    const site = String(info.baseURL)
    const resolved = await bootstrap.resolveCredential(info.routeId)
    const value = typeof resolved?.value === 'string' ? resolved.value.trim() : ''
    return value === '' ? null : { site, key: value }
  }

  async function fetchJSON() {
    const response = await getBootstrap().fetchUsage({ signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    if (!response.ok) throw await upstreamError(response)
    const text = await response.text()
    if (text.length > MAX_BODY_CHARS) throw new Error('响应超过大小上限')
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('返回的不是 JSON（可能被网关拦截）')
    }
  }

  async function probe() {
    return parseUsage(await fetchJSON())
  }

  /** 合并同一站点、Key 与配置代次的并发请求。 */
  function probeOnce(credential_) {
    const current = inflight
    if (current !== null && current.site === credential_.site && current.key === credential_.key) return current.promise
    const promise = probe().finally(() => {
      if (inflight?.promise === promise) inflight = null
    })
    inflight = { site: credential_.site, key: credential_.key, promise }
    return promise
  }

  function reportWarnings(usage) {
    const joined = (usage.warnings ?? []).join('\n')
    if (joined === lastWarnings) return
    lastWarnings = joined
    if (joined !== '') log.warn?.(`tokenworks-usage: 上游用量口径异常：\n${joined}`)
  }

  function reportFailure(error, key) {
    const cause = error?.cause
    const detail = [
      error instanceof Error ? error.stack ?? error.message : String(error),
      typeof error?.code === 'string' ? `error: ${error.code}` : null,
      cause?.code,
      cause instanceof Error ? cause.stack ?? cause.message : null,
    ].filter(Boolean).join('\n')
    log.warn?.(`tokenworks-usage: 用量查询失败：\n${detail.replaceAll(key, '[redacted]')}`)
  }

  function emptySnapshot(ready) {
    return {
      ready,
      state: 'idle',
      error: null,
      fetchedAt: null,
      notice: null,
      alias: null,
      blocked: false,
      windows: [],
      limits: UNKNOWN_LIMITS,
    }
  }

  function errorSnapshot(message) {
    return { ...emptySnapshot(true), state: 'error', error: message }
  }

  function viewOf(usage, error, language) {
    return {
      ready: true,
      state: error !== null ? 'error' : 'ok',
      error,
      // 显示平台快照的更新时间，而不是本机查询时间。
      fetchedAt: usage.updatedAt,
      notice: describeSync(usage.sync, usage.windows.some(window => window.usedKnown), language),
      alias: usage.alias,
      blocked: usage.blocked,
      windows: usage.windows,
      limits: usage.limits,
    }
  }

  async function snapshotOnce(request, retried) {
    const language = requestLanguage(request)
    const current = await credential()
    if (!sameCredential(current, identity)) {
      invalidate()
      identity = current
    }
    if (current === null) return emptySnapshot(false)

    const now = Date.now()
    const fresh = cache !== null && now - cache.probedAt < FRESH_MS
    const backingOff = failure !== null && now - failure.failedAt < backoffMs(failure.error, FAIL_BACKOFF_MS)
    if (backingOff || (fresh && failure === null)) {
      const message = failure === null ? null : describeError(failure.error, language)
      if (cache !== null) return viewOf(cache.usage, message, language)
      return errorSnapshot(message)
    }

    const startedGeneration = generation
    let outcome
    try {
      outcome = { ok: true, usage: await probeOnce(current) }
    } catch (error) {
      outcome = { ok: false, error }
    }
    // 成功与失败都须属于当前登录配置，才可写入缓存。
    const after = await credential()
    if (after === null) {
      invalidate()
      identity = null
      return emptySnapshot(false)
    }
    if (generation !== startedGeneration || !sameCredential(after, current)) {
      if (retried) return errorSnapshot(language === 'en' ? 'Sign-in configuration changed. Please try again.' : '登录配置刚刚更新，请重试')
      return snapshotOnce(request, true)
    }
    if (!outcome.ok) {
      const message = describeError(outcome.error, language)
      if (failure?.error !== outcome.error) reportFailure(outcome.error, current.key)
      failure = { failedAt: Date.now(), error: outcome.error }
      if (cache !== null) return viewOf(cache.usage, message, language)
      return errorSnapshot(message)
    }
    cache = { probedAt: Date.now(), usage: outcome.usage }
    failure = null
    reportWarnings(outcome.usage)
    return viewOf(outcome.usage, null, language)
  }

  return {
    /** 当前额度快照；ready 表示登录配置是否就绪。 */
    snapshot: request => snapshotOnce(request, false),
    /** bootstrap 配置变化时清除缓存和在途请求引用。 */
    invalidate,
  }
}
