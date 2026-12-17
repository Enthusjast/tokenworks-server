// 粘贴回调（无头 Runtime，docs/planning/TOKENWORKS-RUNTIME.md §7）。
// 浏览器不在 Runtime 所在机器上：`tokenworks login` 打印授权链接，用户在任意设备上完成认证，
// 把最终回调 URL 粘回终端，命令再经 Host RPC 调 completeLogin。
// 与本机浏览器命中的 web 回调路由共用同一份按 state 存的 PKCE flows，谁先到谁消费；attempt 记下这次登录的结局，
// 供命令轮询、重试和取消。
import { randomBytes } from 'node:crypto'
import { OIDC_CALLBACK_PATH, WebOidcBackend, publicError } from './oidc.js'

const ATTEMPT_TTL_MS = 10 * 60 * 1000
const MAX_ATTEMPTS = 32
const MAX_HISTORY = 128

/** 回调地址必须是本机回调 origin 上的那一条路径；用户名、口令、hash 一律不接受。 */
function parseCallback(rawURL, callbackBaseURL, callbackPath) {
  if (typeof rawURL !== 'string' || rawURL === '') throw publicError('oidc_callback_invalid', 'OIDC 回调地址无效')
  let requested
  try { requested = new URL(rawURL) }
  catch { throw publicError('oidc_callback_invalid', 'OIDC 回调地址无效') }
  const expected = new URL(callbackBaseURL)
  if (requested.origin !== expected.origin || requested.username || requested.password || requested.hash || requested.pathname !== callbackPath) {
    throw publicError('oidc_callback_invalid', 'OIDC 回调地址无效')
  }
  return requested
}

/** state 必须恰好一个：重复的 state 不能消费 attempt。 */
function singleState(requested) {
  const states = requested.searchParams.getAll('state')
  if (states.length !== 1 || states[0] === '') throw publicError('oidc_callback_invalid', 'OIDC 回调缺少 state 或重复')
  return states[0]
}

/** Same identity implementation as Web; only the way the callback arrives differs. */
export class PasteWebOidcBackend extends WebOidcBackend {
  constructor(ctx, profiles, config = {}, options = {}) {
    super(ctx, profiles, config, options)
    this.attempts = new Map()
    this.pendingLoginID = undefined
  }

  async begin(profileID) {
    const profile = this.profile(profileID)
    this.pruneAttempts()
    // 同一 profile 重新开始登录会取消上一次：终端里旧的授权链接随即失效。
    for (const attempt of this.attempts.values()) {
      if (attempt.profileID === profile.id && attempt.state === 'pending') this.settle(attempt, 'cancelled')
    }
    if ([...this.attempts.values()].filter(attempt => attempt.state === 'pending').length >= MAX_ATTEMPTS) {
      throw publicError('oidc_flow_limit', '同时进行的登录太多')
    }
    const loginID = randomBytes(24).toString('base64url')
    const attempt = { loginID, profileID, state: 'pending', expiresAt: new Date(this.now() + ATTEMPT_TTL_MS).toISOString() }
    this.attempts.set(loginID, attempt)
    this.pendingLoginID = loginID
    try {
      const authorization = await super.begin(profileID)
      return { ...authorization, loginID, expiresAt: attempt.expiresAt }
    } catch (cause) {
      this.settle(attempt, 'failed', { errorCode: cause?.code ?? 'oidc_login_failed' })
      throw cause
    } finally {
      this.pendingLoginID = undefined
      this.pruneAttempts()
    }
  }

  /** 基类的 begin 用它建 flow；把 loginID 记在 flow 上，web 回调路由和粘贴回调才知道结算哪一次登录。 */
  createAuthorization(profile, discovery, redirectURI) {
    const created = super.createAuthorization(profile, discovery, redirectURI)
    if (this.pendingLoginID !== undefined) created.flow.loginID = this.pendingLoginID
    return created
  }

  /** 本机浏览器命中的 web 回调路由：结算 attempt 后照旧 302 回前端。 */
  async callback(request, response) {
    let outcome = 'error'
    let profileID = ''
    let attempt
    try {
      const expectedBase = new URL(this.callbackBaseURL)
      if (request.method && request.method !== 'GET') throw publicError('oidc_callback_invalid', 'OIDC callback requires GET')
      const headers = request.headers ?? {}
      if ((headers.host && headers.host !== expectedBase.host) || (headers.origin && headers.origin !== expectedBase.origin)) {
        throw publicError('oidc_callback_invalid', 'OIDC callback host or origin is invalid')
      }
      let requested
      try { requested = new URL(request.url ?? this.callbackPath, this.callbackBaseURL) }
      catch { throw publicError('oidc_callback_invalid', 'OIDC callback URL is invalid') }
      if (requested.origin !== expectedBase.origin || requested.username || requested.password || requested.hash || requested.pathname !== this.callbackPath) {
        throw publicError('oidc_callback_invalid', 'OIDC callback URL is invalid')
      }
      const state = singleState(requested)
      const flow = this.flows.get(state)
      this.flows.delete(state)
      if (!flow || flow.createdAt < this.now() - ATTEMPT_TTL_MS) throw publicError('oidc_callback_invalid', 'OIDC login state is missing or expired')
      attempt = this.attempts.get(flow.loginID)
      profileID = flow.profileID
      if (attempt?.state === 'pending' && Date.parse(attempt.expiresAt) <= this.now()) {
        this.settle(attempt, 'expired')
        throw publicError('oidc_login_expired', '这次登录已过期，请重新开始')
      }
      const profile = this.profile(flow.profileID)
      const session = await this.exchangeAuthorization(requested, flow)
      await this.saveSession(profile, session, flow.epoch)
      const status = await this.reconcile(profile.id)
      this.accountChanged(status)
      if (attempt) this.settle(attempt, 'completed', { status })
      outcome = 'connected'
    } catch (cause) {
      this.ctx.logger.warn('OIDC callback failed', { code: cause?.code ?? 'oidc_callback_failed' })
      if (attempt?.state === 'pending') this.settle(attempt, 'failed', { errorCode: cause?.code ?? 'oidc_callback_failed' })
      outcome = cause?.code ?? 'oidc_callback_failed'
    }
    const target = new URL(this.returnPath, this.callbackBaseURL)
    target.searchParams.set('dsh_oidc', outcome)
    if (profileID) target.searchParams.set('profile', profileID)
    response.writeHead(302, { location: target.toString(), 'cache-control': 'no-store' })
    response.end()
  }

  /**
   * 用户粘回终端的最终回调 URL。地址、state 不对时不消费 attempt（用户可以重粘）；消费之后失败才结算为 failed。
   * @param {string} loginID begin 返回的编号
   * @param {string} rawURL 浏览器地址栏里的完整地址
   * @returns {Promise<object>} 账户状态（不含令牌）
   */
  async completeLogin(loginID, rawURL) {
    const attempt = this.attempts.get(loginID)
    if (!attempt) throw publicError('oidc_login_unknown', '这个登录编号已不存在')
    if (attempt.state === 'pending' && Date.parse(attempt.expiresAt) <= this.now()) this.settle(attempt, 'expired')
    if (attempt.state === 'expired') throw publicError('oidc_login_expired', '这次登录已过期，请重新开始')
    if (attempt.state !== 'pending') throw publicError('oidc_login_cancelled', '这次登录已结束')
    const requested = parseCallback(rawURL, this.callbackBaseURL, this.callbackPath)
    const state = singleState(requested)
    const flow = this.flows.get(state)
    if (!flow || flow.loginID !== loginID || flow.createdAt < this.now() - ATTEMPT_TTL_MS) {
      throw publicError('oidc_callback_invalid', 'OIDC 登录状态不存在或已过期')
    }
    this.flows.delete(state)
    try {
      const profile = this.profile(flow.profileID)
      const session = await this.exchangeAuthorization(requested, flow)
      await this.saveSession(profile, session, flow.epoch)
      const status = await this.reconcile(profile.id)
      this.accountChanged(status)
      this.settle(attempt, 'completed', { status })
      return status
    } catch (cause) {
      this.settle(attempt, 'failed', { errorCode: cause?.code ?? 'oidc_login_failed' })
      this.ctx.logger.warn('OIDC pasted callback failed', { code: cause?.code ?? 'oidc_login_failed' })
      throw cause
    }
  }

  loginStatus(loginID) {
    const attempt = this.attempts.get(loginID)
    if (!attempt) throw publicError('oidc_login_unknown', '这个登录编号已不存在')
    if (attempt.state === 'pending' && Date.parse(attempt.expiresAt) <= this.now()) this.settle(attempt, 'expired')
    return {
      loginID, profileID: attempt.profileID, state: attempt.state, expiresAt: attempt.expiresAt,
      ...(attempt.status ? { status: attempt.status } : {}),
      ...(attempt.errorCode ? { errorCode: attempt.errorCode } : {}),
    }
  }

  async cancelLogin(loginID, state = 'cancelled') {
    const attempt = this.attempts.get(loginID)
    if (!attempt) throw publicError('oidc_login_unknown', '这个登录编号已不存在')
    this.settle(attempt, state)
    return this.loginStatus(loginID)
  }

  async logout(profileID) {
    for (const attempt of this.attempts.values()) {
      if (attempt.profileID === profileID && attempt.state === 'pending') this.settle(attempt, 'cancelled')
    }
    return super.logout(profileID)
  }

  /** 结算一次登录：只改 pending 的 attempt，并删掉它还没消费的 flow。 */
  settle(attempt, state, { status, errorCode } = {}) {
    if (attempt.state !== 'pending') return attempt
    attempt.state = state
    if (status !== undefined) attempt.status = status
    if (errorCode !== undefined) attempt.errorCode = errorCode
    if (state !== 'completed' && state !== 'failed') {
      for (const [key, flow] of this.flows) if (flow.loginID === attempt.loginID) this.flows.delete(key)
    }
    return attempt
  }

  pruneAttempts() {
    for (const [loginID, attempt] of this.attempts) {
      const stale = attempt.state !== 'pending' && (this.attempts.size > MAX_HISTORY || Date.parse(attempt.expiresAt) + ATTEMPT_TTL_MS < this.now())
      if (stale) this.attempts.delete(loginID)
    }
  }

  async dispose() {
    for (const attempt of this.attempts.values()) if (attempt.state === 'pending') this.settle(attempt, 'cancelled')
    this.flows.clear()
  }
}

export { OIDC_CALLBACK_PATH }
