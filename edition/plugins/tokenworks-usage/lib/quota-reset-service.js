// 「重置今日额度」：宿主经 bootstrap 的 fetchQuotaResetStatus() / requestQuotaReset() 请求 ai-bootstrap。
// 资格、次数、是否用满全由服务端判断（学工号取自登录令牌），这里只转述结果、换成界面语言。
// 服务端未部署（404）或活动未开时按钮不显示。

import { randomUUID } from 'node:crypto'

import { backoffMs, upstreamError } from './upstream-error.js'

/** 状态缓存时间；重置后立即失效。 */
const FRESH_MS = 20_000
const FAIL_BACKOFF_MS = 5_000
const REQUEST_TIMEOUT_MS = 15_000
/** 平台调用可能较慢：重置请求多等一会儿。 */
const RESET_TIMEOUT_MS = 30_000
const MAX_BODY_CHARS = 64 * 1024

const REASONS = {
  zh: {
    disabled: '活动未开启',
    in_progress: '上一次重置正在处理',
    daily_limit: '今天的重置次数已用完',
    weekly_limit: '本周的重置次数已用完',
    pool_exhausted: '本期活动名额已用完',
    not_exhausted: '今日额度用满后才能重置',
    usage_unknown: '用量同步中，稍后再试',
  },
  en: {
    disabled: 'Not available right now',
    in_progress: 'The previous reset is still being processed',
    daily_limit: 'No resets left today',
    weekly_limit: 'No resets left this week',
    pool_exhausted: 'This promotion has run out',
    not_exhausted: 'Available once today\'s quota is used up',
    usage_unknown: 'Usage is syncing. Try again shortly.',
  },
}

const RESULTS = {
  zh: {
    succeeded: '今日额度已重置',
    unknown: '已提交，结果待确认，稍后刷新查看',
    failed: '平台未能重置，本次不计次数，请稍后再试',
    error: '暂时无法重置，请稍后重试',
  },
  en: {
    succeeded: 'Today\'s quota has been reset',
    unknown: 'Submitted; the result is pending. Check again shortly.',
    failed: 'The platform could not reset your quota. This attempt was not counted.',
    error: 'Could not reset right now. Please try again later.',
  },
}

const HIDDEN = Object.freeze({
  visible: false, available: false, reason: null, message: null,
  remainingToday: null, remainingWeek: null, weeklyLimit: null, nextAvailableAt: null, windowResetAt: null,
})

function requestLanguage(request) {
  try {
    return JSON.parse(request)?.language === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
}

const count = value => (Number.isInteger(value) && value >= 0 ? value : null)
const isoOrNull = value => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null)

/** 服务端 status 对象 → 界面视图。未开启（或服务端不认识）时不显示。 */
export function parseStatus(body, language) {
  if (body === null || typeof body !== 'object' || body.enabled !== true) return HIDDEN
  const reason = typeof body.reason === 'string' ? body.reason : null
  const available = body.available === true && reason === null
  const window = body.window !== null && typeof body.window === 'object' ? body.window : null
  return {
    visible: true,
    available,
    reason,
    message: available ? null : (REASONS[language][reason] ?? REASONS[language].disabled),
    remainingToday: count(body.remaining_today),
    remainingWeek: count(body.remaining_week),
    weeklyLimit: count(body.weekly_limit),
    nextAvailableAt: isoOrNull(body.next_available_at),
    windowResetAt: isoOrNull(window?.reset_at),
  }
}

async function readJSON(response) {
  const text = await response.text()
  if (text.length > MAX_BODY_CHARS) throw new Error('响应超过大小上限')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('返回的不是 JSON（可能被网关拦截）')
  }
}

const sameIdentity = (a, b) => a?.site === b?.site && a?.routeId === b?.routeId && a?.key === b?.key

/**
 * @param {{ getBootstrap: () => any, onReset?: () => void, log?: { warn?: (message: string) => void } }} deps
 *   onReset 在重置成功（或结果待确认）后调用，用来让用量缓存失效。
 */
export function createQuotaResetService({ getBootstrap, onReset = () => {}, log = {}, uuid = randomUUID }) {
  let cache = null // { at, body }
  let failedAt = 0
  let failedFor = FAIL_BACKOFF_MS
  let resetting = null
  let identity = null
  let generation = 0

  const invalidate = () => {
    cache = null
    failedAt = 0
    resetting = null
    generation += 1
  }

  function bootstrap() {
    const runtime = getBootstrap()
    if (runtime === null || runtime === undefined || typeof runtime.fetchQuotaResetStatus !== 'function') return null
    return runtime.gatewayInfo?.() ? runtime : null
  }

  async function currentIdentity(runtime) {
    if (runtime === null) return null
    const info = runtime.gatewayInfo?.()
    if (!info) return null
    const site = String(info.baseURL ?? '')
    const routeId = String(info.routeId ?? '')
    if (typeof runtime.resolveCredential !== 'function') return { site, routeId, key: null }
    const resolved = await runtime.resolveCredential(info.routeId)
    const value = typeof resolved?.value === 'string' ? resolved.value.trim() : ''
    return value === '' ? null : { site, routeId, key: value }
  }

  async function syncIdentity(runtime, currentReset = null) {
    const current = await currentIdentity(runtime)
    if (!sameIdentity(current, identity)) {
      cache = null
      failedAt = 0
      if (resetting !== null && resetting !== currentReset && resetting.identity !== undefined && !sameIdentity(resetting.identity, current)) {
        resetting = null
      }
      generation += 1
      identity = current
    }
    return current
  }

  /** 查询期间状态已经更新过：用更新后的那份，不用迟到的结果。换了账号就不显示。 */
  const newerStatus = (now, language) => cache !== null && sameIdentity(now, identity) ? parseStatus(cache.body, language) : HIDDEN

  async function status(request) {
    const language = requestLanguage(request)
    const runtime = bootstrap()
    const current = await syncIdentity(runtime)
    if (runtime === null || current === null) return HIDDEN
    const now = Date.now()
    if (cache !== null && now - cache.at < FRESH_MS) return parseStatus(cache.body, language)
    if (now - failedAt < failedFor) return cache === null ? HIDDEN : parseStatus(cache.body, language)
    const startedGeneration = generation
    let response
    let nextBody = null
    try {
      response = await runtime.fetchQuotaResetStatus({ signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      if (response.status === 404) {
        await response.body?.cancel?.().catch(() => {})
      } else {
        if (!response.ok) throw await upstreamError(response)
        nextBody = await readJSON(response)
      }
    } catch (error) {
      const after = await currentIdentity(bootstrap())
      if (generation !== startedGeneration || !sameIdentity(after, current)) return newerStatus(after, language)
      // 平台暂时不通或限流（503）时按 Retry-After 退避，沿用上次状态或隐藏按钮，不弹窗
      failedAt = Date.now()
      failedFor = backoffMs(error, FAIL_BACKOFF_MS)
      const code = typeof error?.code === 'string' ? ` (${error.code})` : ''
      log.warn?.(`tokenworks-usage: 额度重置状态查询失败：${error instanceof Error ? error.message : String(error)}${code}`)
      return cache === null ? HIDDEN : parseStatus(cache.body, language)
    }
    const after = await currentIdentity(bootstrap())
    if (generation !== startedGeneration || !sameIdentity(after, current)) return newerStatus(after, language)
    if (response.status === 404) {
      cache = { at: Date.now(), body: null }
      return HIDDEN
    }
    cache = { at: Date.now(), body: nextBody }
    return parseStatus(cache.body, language)
  }

  async function resetOnce(language, entry) {
    const runtime = bootstrap()
    const current = await syncIdentity(runtime, entry)
    if (resetting !== entry || runtime === null || current === null || typeof runtime.requestQuotaReset !== 'function') {
      return { result: 'error', message: RESULTS[language].error, status: HIDDEN }
    }
    entry.identity = current
    const startedGeneration = generation
    let response
    let body = null
    try {
      response = await runtime.requestQuotaReset({ signal: AbortSignal.timeout(RESET_TIMEOUT_MS), idempotencyKey: uuid() })
      body = await readJSON(response)
    } catch (error) {
      log.warn?.(`tokenworks-usage: 额度重置请求失败：${error instanceof Error ? error.message : String(error)}`)
      // 请求可能已经到达服务端：丢掉状态缓存，下次以服务端为准（仅在仍属于同账号代次与身份时失效）
      const after = await currentIdentity(bootstrap())
      if (generation === startedGeneration && sameIdentity(after, current)) invalidate()
      return { result: 'error', message: RESULTS[language].error, status: HIDDEN }
    }
    const after = await currentIdentity(bootstrap())
    const stale = generation !== startedGeneration || !sameIdentity(after, current)
    if (stale) {
      return { result: 'error', message: RESULTS[language].error, status: HIDDEN }
    }
    const statusBody = body?.status
    if (statusBody !== null && typeof statusBody === 'object') {
      cache = { at: Date.now(), body: statusBody }
      failedAt = 0
      generation += 1 // 重置前发出、现在才回来的查询不能盖掉这份状态（议题 68）
    } else invalidate()
    const view = cache !== null ? parseStatus(cache.body, language) : HIDDEN
    const result = typeof body?.result === 'string' ? body.result : 'error'
    if (result === 'succeeded' || result === 'unknown') onReset()
    if (result in RESULTS[language]) return { result, message: RESULTS[language][result], status: view }
    if (response.status === 409) return { result, message: REASONS[language][result] ?? RESULTS[language].error, status: view }
    if (response.status !== 200) log.warn?.(`tokenworks-usage: 额度重置返回 HTTP ${response.status}`)
    return { result: 'error', message: RESULTS[language].error, status: view }
  }

  return {
    status,
    /** 同时只发一个重置请求；重复点击拿到同一个结果。 */
    reset(request) {
      if (resetting === null) {
        const entry = { promise: null, identity: undefined }
        resetting = entry
        entry.promise = resetOnce(requestLanguage(request), entry).finally(() => {
          if (resetting === entry) resetting = null
        })
      }
      return resetting.promise
    },
    invalidate,
  }
}
