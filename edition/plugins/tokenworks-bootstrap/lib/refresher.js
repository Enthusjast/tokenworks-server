// bootstrap 拉取循环：与 Claude Desktop 的托管配置语义一致。
// - 成功：应用新配置，按 expiresAt 与重检间隔中较早者再拉取。
// - 401/403 或未登录：撤下模型服务，等待账户变化再拉取。401 表示服务端已不认本机令牌，
//   另行通知 onUnauthorized 退出登录，否则界面仍显示已登录却用不了模型。
// - 网络或服务端错误、已过期或无法应用的文档：保留现有配置直到 expiresAt，按退避重试；过期后撤下。
// - 账户变化：立即撤下旧账户的配置，作废进行中的请求，再为新账户拉取。
// - 用户自己能解决的失败（未在大模型平台注册、平台 Key 停用）记入 issue，供界面提示；重试照常。
//   不在开放范围（403）同样记入 issue，说明原因，但不重试。
// - 手里没有任何可用配置时（新用户首次登录最常见），其余失败也记入 issue：这时模型列表是空的，
//   不说明原因用户只看到「暂无可用模型」。已有配置在用时的临时故障仍不打扰用户。
// - 服务端给了 Retry-After 时前几次按它重试（正在建 Key 是 10 秒），之后不快于退避。
// 日志只记录状态与键名，不记录响应正文（其中有网关 Key）。

import { readBootstrapConfig, nextFetchAt } from './bootstrap-config.js'

export const RETRY_DELAYS_MS = Object.freeze([60_000, 120_000, 300_000, 600_000])
// 界面轮询时，用户能自己处理的失败至多每分钟重取一次（bootstrap 对未建档的答复也缓存 60 秒）。
export const NUDGE_INTERVAL_MS = 60_000

// bootstrap 错误码 → 界面提示。只收用户自己能处理的；其余失败不打扰用户。
export const USER_ISSUES = Object.freeze({
  llm_enrollment_required: 'llm-enrollment',
  llm_key_unusable: 'llm-key-unusable',
  // 平台正在给新账号建 Key（503）：等一会儿就好，但要告诉用户在等什么。
  llm_key_pending: 'llm-key-pending',
  // 这把 Key 调不了下发清单里的任何模型（409）：授权要在平台侧处理。
  llm_no_authorized_models: 'llm-no-models',
})
// 没有可用配置时的兜底原因：取不到（网络、服务端故障、限流等，会自动重试），或取到了但本机用不了。
export const CONFIG_UNAVAILABLE = 'config-unavailable'
export const CONFIG_REJECTED = 'config-rejected'
// 会自己好转、值得界面在看时提前重取的原因。
const NUDGEABLE = new Set([...Object.values(USER_ISSUES), CONFIG_UNAVAILABLE])

// Retry-After 只认整数秒，收在 5 秒到 10 分钟之间；没有或写坏了返回 null。
const RETRY_AFTER_MIN_MS = 5_000
export function retryAfterMs(response) {
  let raw
  try { raw = response?.headers?.get?.('retry-after') } catch { return null }
  if (typeof raw !== 'string' || !/^\d{1,6}$/.test(raw.trim())) return null
  return Math.min(Math.max(Number(raw.trim()) * 1000, RETRY_AFTER_MIN_MS), RETRY_DELAYS_MS.at(-1))
}

/**
 * 取配置请求本身失败时的简短原因。Node 的 fetch 把网络错误包成不带 code 的 `TypeError: fetch failed`，
 * 真正的原因（ECONNRESET、ENOTFOUND、UND_ERR_CONNECT_TIMEOUT、证书错误码等）在 cause 里；只写 TypeError 用户和排查都看不出是哪种。
 * @param {any} error
 */
export function fetchErrorCode(error) {
  const cause = error?.cause
  // 请求超时（AbortSignal.timeout）抛的是 DOMException TimeoutError，它的 code 是旧式数字 23，
  // 照搬出来用户看到的是「请求失败：23」。按名字认出超时；其他 DOMException 的数字 code 也不用。
  if (error?.name === 'TimeoutError' || cause?.name === 'TimeoutError') return 'timeout'
  const code = [error?.code, cause?.code, cause?.cause?.code].find(value => typeof value === 'string' && value)
  return code ?? (cause?.name && cause.name !== 'Error' ? cause.name : null) ?? error?.name ?? 'network'
}

/** 取配置请求失败时给用户看的那一段（接在「学校模型配置暂时取不到」后面）。 */
export function fetchFailure(error) {
  const code = fetchErrorCode(error)
  return code === 'timeout' ? '请求超时' : `请求失败：${code}`
}

export class BootstrapRefresher {
  /**
   * @param {{
   *   fetchDocument: () => Promise<Response>,
   *   onConfig: (config: object) => void | Promise<void>,
   *   onClear: (reason: string) => void | Promise<void>,
   *   onIssue?: (issue: string | null) => void,
   *   allowInsecure?: boolean, hostSuffixes?: string[],
   *   now?: () => number,
   *   setTimer?: (fn: () => void, ms: number) => unknown,
   *   clearTimer?: (handle: unknown) => void,
   *   log?: { info?: (msg: string) => void, warn?: (msg: string) => void },
   * }} options
   */
  constructor({ fetchDocument, onConfig, onClear, onIssue = () => {}, onUnauthorized = () => {}, allowInsecure = false, hostSuffixes = [], now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = {} }) {
    this.fetchDocument = fetchDocument
    this.onConfig = onConfig
    this.onClear = onClear
    this.onIssue = onIssue
    this.onUnauthorized = onUnauthorized
    this.allowInsecure = allowInsecure
    this.hostSuffixes = hostSuffixes
    this.now = now
    this.setTimer = setTimer
    this.clearTimer = clearTimer
    this.log = log
    this.current = null
    this.failures = 0
    this.timer = null
    this.flight = null
    this.freshFlight = null
    this.abortController = null
    this.activeRuns = new Set()
    this.accountQueue = Promise.resolve()
    this.pendingAccountChanges = 0
    this.stopped = false
    this.state = 'idle'
    this.issue = null
    // 最近一次取配置失败的简短原因（状态码、错误码或键名，不含响应正文），成功后清空；供「配置尚未获取」的提示说明原因。
    this.lastFailure = null
    this.lastAttemptAt = null
    // 账户变化时递增；旧请求在每个等待点之后核对，过时则不再生效。
    this.generation = 0
  }

  /** 立即拉取；并发调用合并为一次。账户切换收尾期间复用切换后的那次拉取。 */
  refresh() {
    if (this.stopped) return Promise.resolve()
    if (this.pendingAccountChanges > 0) return this.accountQueue
    if (!this.flight) {
      const flight = this.run(this.generation).finally(() => {
        this.activeRuns.delete(flight)
        if (this.flight === flight) this.flight = null
      })
      this.activeRuns.add(flight)
      this.flight = flight
    }
    return this.flight
  }

  /**
   * 网关报平台 Key 无效（401）后的重取：先等在飞的拉取与账户切换收尾，再新起一次拉取，不复用旧请求的结果。
   * 并发调用合并成同一次；返回后由调用方比较 Key 是否变化。
   */
  refreshFresh() {
    if (this.stopped) return Promise.resolve()
    if (!this.freshFlight) {
      const flight = this.refreshAfterInflight().finally(() => {
        if (this.freshFlight === flight) this.freshFlight = null
      })
      this.freshFlight = flight
    }
    return this.freshFlight
  }

  async refreshAfterInflight() {
    while (!this.stopped) {
      if (this.pendingAccountChanges > 0) { await this.accountQueue; continue }
      if (this.flight) { await this.flight.catch(() => {}); continue }
      await this.refresh()
      if (this.pendingAccountChanges === 0) return
    }
  }

  /**
   * 界面在看：平台通常几分钟内自动开通账号（或用户刚重新启用了 Key），不必等退避（最长 10 分钟）。
   * 对会自己好转的失败生效（含没有配置时的取不到）；不在开放范围（403）、本机用不了的配置不会自己变化，不重取。
   */
  nudge() {
    if (this.stopped || this.flight || this.pendingAccountChanges > 0 || this.activeRuns.size > 0 || !NUDGEABLE.has(this.issue)) return
    if (this.lastAttemptAt !== null && this.now() - this.lastAttemptAt < NUDGE_INTERVAL_MS) return
    void this.refresh()
  }

  /** 登录账户变化：串行撤下旧配置、中止并等旧请求彻底收尾，再为最新账户拉取。 */
  accountChanged() {
    if (this.stopped) return Promise.resolve()
    this.generation += 1
    const targetGeneration = this.generation
    this.pendingAccountChanges += 1
    this.cancelTimer()
    this.setIssue(null)
    this.abortController?.abort()
    this.abortController = null
    this.flight = null
    const task = this.accountQueue.then(async () => {
      try {
        if (this.stopped) return
        await this.drop('account-changed')
        while (this.activeRuns.size > 0) {
          await Promise.allSettled([...this.activeRuns])
        }
        if (this.stopped || targetGeneration !== this.generation) return
        this.failures = 0
      } finally {
        this.pendingAccountChanges = Math.max(0, this.pendingAccountChanges - 1)
      }
      if (this.stopped || targetGeneration !== this.generation || this.pendingAccountChanges > 0) return
      return this.refresh()
    })
    this.accountQueue = task.catch(() => {})
    return task
  }

  stop() {
    this.stopped = true
    this.generation += 1
    this.cancelTimer()
    this.abortController?.abort()
    this.abortController = null
  }

  cancelTimer() {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
  }

  schedule(delay) {
    this.cancelTimer()
    if (this.stopped) return
    this.timer = this.setTimer(() => { this.timer = null; void this.refresh() }, Math.max(0, delay))
  }

  setIssue(issue) {
    if (issue === this.issue) return
    this.issue = issue
    this.onIssue(issue)
  }

  async drop(reason) {
    this.cancelTimer()
    this.setIssue(null)
    const had = this.current !== null
    this.current = null
    this.state = reason
    if (had) await this.onClear(reason)
    this.log.info?.(`tokenworks-bootstrap: 模型服务已撤下（${reason}）`)
  }

  async run(generation) {
    this.cancelTimer()
    const stale = () => this.stopped || generation !== this.generation
    this.lastAttemptAt = this.now()
    const controller = new AbortController()
    this.abortController = controller
    try {
      let response
      try {
        response = await this.fetchDocument({ signal: controller.signal })
      } catch (error) {
        if (stale()) return
        if (error?.code === 'oidc_login_required') return this.drop('signed-out')
        return this.fail(fetchFailure(error), {}, generation)
      }
      if (stale()) { await response.body?.cancel?.().catch(() => {}); return }
      if (response.status === 401) {
        await response.body?.cancel?.().catch(() => {})
        this.log.warn?.('tokenworks-bootstrap: 服务端拒绝本机登录令牌（HTTP 401），退出登录')
        await this.drop('signed-out')
        if (stale()) return
        try { await this.onUnauthorized() } catch (error) { this.log.warn?.(`tokenworks-bootstrap: 退出失效登录失败：${error?.message ?? 'unknown'}`) }
        return
      }
      if (response.status === 403) {
        await response.body?.cancel?.().catch(() => {})
        // 不在开放范围：不再重试，但要告诉用户原因，否则只看到没有模型可用（10-15 起新用户 34 人因此放弃）
        await this.drop('not-admitted')
        if (!stale()) this.setIssue('not-admitted')
        return
      }
      if (!response.ok) {
        // 错误体只取 error 码（bootstrap 的错误体不含凭据），读不出来按无码处理。
        const code = await response.json().then(body => (typeof body?.error === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(body.error) ? body.error : ''), () => '')
        if (stale()) return
        return this.fail(code ? `HTTP ${response.status} ${code}` : `HTTP ${response.status}`, { issue: USER_ISSUES[code] ?? null, retryAfter: retryAfterMs(response) }, generation)
      }
      let config
      try {
        config = readBootstrapConfig(await response.json(), { allowInsecure: this.allowInsecure, hostSuffixes: this.hostSuffixes })
      } catch (error) {
        if (stale()) return
        // 文档读得出但内容本机不认（多半是版本太旧）：与网络类失败分开说明。
        // JSON 解析器的报错会带出出错位置附近的原文（可能正好是 Key 的一段），不进日志和提示。
        return this.fail(error?.name === 'BootstrapConfigError' ? error.message : error?.name === 'SyntaxError' ? '响应不是有效 JSON' : '无法解析配置',
          { issue: error?.name === 'BootstrapConfigError' && this.current === null ? CONFIG_REJECTED : null }, generation)
      }
      if (stale()) return
      // 已过期的文档不应用，否则下一次拉取间隔为 0，会连续请求。
      if (config.refreshAt !== null && config.refreshAt <= this.now()) return this.fail('服务端返回的配置已过期', {}, generation)
      try {
        await this.onConfig(config)
      } catch (error) {
        // 配置能解析但无法应用（例如 v1 不支持的认证方式）：不重试同一份文档，等下一个周期；旧配置照常按期撤下。
        this.log.warn?.(`tokenworks-bootstrap: 配置未应用：${error?.message ?? 'unknown'}`)
        if (stale()) return
        if (this.expired()) await this.drop('expired')
        if (stale()) return
        this.state = 'rejected'
        this.setIssue(this.current === null ? CONFIG_REJECTED : null)
        const next = nextFetchAt(config, this.now())
        this.schedule((this.current?.refreshAt != null ? Math.min(next, this.current.refreshAt) : next) - this.now())
        return
      }
      if (stale()) {
        // 应用期间账户已变化：撤下刚注册的旧账户配置。
        await this.onClear('account-changed')
        return
      }
      // 只在变为可用时记一次，定期刷新不重复写日志。
      const recovered = this.state !== 'ready'
      this.current = config
      this.failures = 0
      this.lastFailure = null
      this.state = 'ready'
      this.setIssue(null)
      if (recovered) this.log.info?.(`tokenworks-bootstrap: 配置已应用（${config.models.length} 个模型）`)
      if (recovered && config.ignoredKeys.length) this.log.info?.(`tokenworks-bootstrap: 已忽略 ${config.ignoredKeys.length} 个 Claude 专属键`)
      this.schedule(nextFetchAt(config, this.now()) - this.now())
    } finally {
      if (this.abortController === controller) this.abortController = null
    }
  }

  expired() {
    return this.current?.refreshAt != null && this.now() >= this.current.refreshAt
  }

  /**
   * @param {string} reason 简短原因（状态码、错误码或键名）
   * @param {{ issue?: string | null, retryAfter?: number | null }} [hints] issue：要向用户说明的原因；retryAfter：服务端建议的重试间隔（毫秒）
   * @param {number} [generation]
   */
  async fail(reason, { issue = null, retryAfter = null } = {}, generation = this.generation) {
    if (this.stopped || generation !== this.generation) return
    this.lastFailure = String(reason).slice(0, 80)
    const backoff = RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)]
    // 服务端的建议只在前几次照办；一直不好就回到退避，不对服务端持续快速重试。
    const delay = retryAfter === null ? backoff : this.failures < RETRY_DELAYS_MS.length ? retryAfter : Math.max(retryAfter, backoff)
    this.failures += 1
    this.log.warn?.(`tokenworks-bootstrap: 拉取配置失败（${reason}），${Math.round(delay / 1000)} 秒后重试`)
    // 平台明确说 Key 停用/不可用：手里的旧 Key 调网关只会继续 401，撤下后由 notReadyMessage 按 issue 说明原因；
    // 用户到平台重新启用后，界面查看时的 nudge 或退避重试会重新拉回配置。
    if (issue === 'llm-key-unusable' && this.current !== null) {
      await this.drop('llm-key-unusable')
      if (this.stopped || generation !== this.generation) return
    }
    if (this.expired()) {
      await this.drop('expired')
      if (this.stopped || generation !== this.generation) return
    } else if (this.current === null) {
      this.state = 'retrying'
    }
    // 放在撤下之后：撤下会清掉原因。没有可用配置时总要有一个原因给界面。
    this.setIssue(issue ?? (this.current === null ? CONFIG_UNAVAILABLE : null))
    this.schedule(delay)
  }
}
