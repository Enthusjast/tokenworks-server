// 学校模型的「正常 / 拥塞」：取 ai-bootstrap 的 /model-status（不用登录），缓存后供界面显示。
//
// 服务端每分钟向大模型公共服务平台取一次首页状态并精简，这里也最多每分钟取一次。
// 状态只是提示：取不到、太旧或模型不在其中时一律不给，界面什么都不显示，不影响选模型。
// 模型名按字符串精确匹配学校模型 id（就是平台的调用名），不做别名。

export const FRESH_MS = 60_000
// 平台检查时间超过这么久就不再显示（当作不知道）
export const MAX_AGE_MS = 15 * 60_000
export const FAIL_BACKOFF_MS = Object.freeze([60_000, 120_000, 300_000, 600_000])
const RETRY_AFTER_MIN_MS = 30_000
const DISABLED_RETRY_MS = 60 * 60_000
const REQUEST_TIMEOUT_MS = 10_000
// 界面读状态时，最多为一次进行中的拉取等这么久
const READ_WAIT_MS = 1_500
const MAX_MODELS = 500
const STATES = new Set(['healthy', 'unhealthy', 'unknown'])

function parseTime(value) {
  if (typeof value !== 'string' || value.length > 64) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/** 服务端返回 → Map<模型名, { state, checkedAt }>。格式不对抛错。 */
export function parseModelStatus(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object')
  const { models } = body
  if (models === null || typeof models !== 'object' || Array.isArray(models)) throw new Error('models is not an object')
  const result = new Map()
  for (const [name, entry] of Object.entries(models).slice(0, MAX_MODELS)) {
    if (!name || name.length > 256 || entry === null || typeof entry !== 'object') continue
    if (!STATES.has(entry.status)) continue
    const checkedAt = parseTime(entry.checkedAt)
    result.set(name, { state: entry.status, checkedAt })
  }
  return { models: result, fetchedAt: parseTime(body.fetchedAt) }
}

function retryAfterMs(response) {
  const raw = response.headers?.get?.('retry-after')
  const seconds = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null
  return seconds === null ? null : Math.min(Math.max(seconds * 1000, RETRY_AFTER_MIN_MS), FAIL_BACKOFF_MS.at(-1))
}

export function createModelStatus({ url, fetch: fetchImpl = globalThis.fetch, headers = {}, enabled = () => true, now = Date.now, log = {} }) {
  let snapshot = null // { models: Map, fetchedAt }
  let nextAt = 0
  let failures = 0
  let inflight = null

  const fail = (delay, reason) => {
    failures += 1
    nextAt = now() + (delay ?? FAIL_BACKOFF_MS[Math.min(failures - 1, FAIL_BACKOFF_MS.length - 1)])
    log.debug?.(`tokenworks-bootstrap: 模型状态暂不可用（${reason}）`)
  }

  async function refresh() {
    try {
      const response = await fetchImpl(url, { headers: { accept: 'application/json', ...headers }, cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      if (response.status === 404) {
        await response.body?.cancel?.().catch(() => {})
        // 服务端没开这个功能：不显示，一小时后再看
        snapshot = null
        failures = 0
        nextAt = now() + DISABLED_RETRY_MS
        return
      }
      if (!response.ok) { await response.body?.cancel?.().catch(() => {}); return fail(retryAfterMs(response), `HTTP ${response.status}`) }
      snapshot = parseModelStatus(await response.json())
      failures = 0
      nextAt = now() + FRESH_MS
    } catch (error) {
      fail(null, error?.name ?? 'error')
    }
  }

  function start() {
    if (inflight === null && now() >= nextAt) {
      inflight = refresh().finally(() => { inflight = null })
    }
    return inflight
  }

  function view() {
    if (snapshot === null) return {}
    const cutoff = now() - MAX_AGE_MS
    const result = {}
    for (const [name, { state, checkedAt }] of snapshot.models) {
      const at = checkedAt ?? snapshot.fetchedAt
      if (at === null || at < cutoff) continue
      result[name] = { state, checkedAt: new Date(at).toISOString() }
    }
    return result
  }

  return {
    /** 当前可显示的状态 { 模型名: { state, checkedAt } }；需要时顺带拉取，最多等 1.5 秒。 */
    async read() {
      if (!enabled()) return {}
      const pending = start()
      if (pending) {
        let timer
        await Promise.race([pending, new Promise(resolve => { timer = setTimeout(resolve, READ_WAIT_MS) })])
        clearTimeout(timer)
      }
      return view()
    },
    /** 换账号或退出时清掉。 */
    reset() { snapshot = null; nextAt = 0; failures = 0 },
  }
}
