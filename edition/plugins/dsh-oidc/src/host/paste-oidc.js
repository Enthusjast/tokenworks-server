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
/** WebUI 粘贴入口（POST /oauth/paste）。 */
export const OIDC_PASTE_PATH = '/oauth/paste'
const MAX_PASTE_BODY_BYTES = 8 * 1024

/**
 * 回调地址必须是回调 origin 上的那一条路径；用户名、口令、hash 一律不接受。
 * 错误分三类，便于 CLI 分别提示：来源不对、路径不对、其余一律无效；提示里只写期望值，绝不回显粘回的地址。
 */
function parseCallback(rawURL, callbackBaseURL, callbackPath) {
  if (typeof rawURL !== 'string' || rawURL === '') throw publicError('oidc_callback_invalid', 'OIDC 回调地址无效')
  let requested
  try { requested = new URL(rawURL) }
  catch { throw publicError('oidc_callback_invalid', 'OIDC 回调地址无效') }
  if (requested.username || requested.password || requested.hash) throw publicError('oidc_callback_invalid', 'OIDC 回调地址无效')
  const expected = new URL(callbackBaseURL)
  if (requested.origin !== expected.origin) throw publicError('oidc_callback_origin_mismatch', `回调地址的来源不是预期的 ${expected.origin}`)
  if (requested.pathname !== callbackPath) throw publicError('oidc_callback_path_mismatch', `回调地址的路径不是预期的 ${callbackPath}`)
  return requested
}

/** state 必须恰好一个：重复的 state 不能消费 attempt。web 回调路由沿用原来的单一错误码。 */
function singleState(requested, code = 'oidc_callback_state_missing') {
  const states = requested.searchParams.getAll('state')
  if (states.length !== 1 || states[0] === '') throw publicError(code, 'OIDC 回调缺少 state 或重复')
  return states[0]
}

/** Same identity implementation as Web; only the way the callback arrives differs. */
export class PasteWebOidcBackend extends WebOidcBackend {
  constructor(ctx, profiles, config = {}, options = {}) {
    super(ctx, profiles, config, options)
    this.attempts = new Map()
    this.pendingLoginID = undefined
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: OIDC_PASTE_PATH,
      // WebUI 与 Runtime 同源：浏览器里没有会话 Cookie 也能调用，真正的凭据只在 Host 里。
      auth: 'anonymous',
      handler: (request, response) => this.paste(request, response),
    }), 'dsh-oidc: paste route')
  }

  /**
   * WebUI 的粘贴入口：只接受同源 POST，body 上限 8 KiB，然后走与 CLI 相同的 completeLogin。
   * 失败一律 4xx，body 是 { ok: false, error: { code, message } }；回调地址不进日志。
   */
  async paste(request, response) {
    const headers = request.headers ?? {}
    const expected = new URL(this.callbackBaseURL)
    const reply = (status, body, extra = {}) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra })
      response.end(JSON.stringify(body))
    }
    const failure = (status, code, message, extra) => reply(status, { ok: false, error: { code, message } }, extra)
    if (request.method !== 'POST') return failure(405, 'oidc_method_not_allowed', '粘贴入口只接受 POST', { allow: 'POST' })
    if ((headers.origin && headers.origin !== expected.origin) || headers.host !== expected.host) {
      return failure(403, 'oidc_callback_origin_mismatch', `粘贴入口只接受来自 ${expected.origin} 的请求`)
    }
    const chunks = []
    let size = 0
    try {
      for await (const chunk of request) {
        const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        size += buffer.byteLength
        if (size > MAX_PASTE_BODY_BYTES) {
          request.destroy?.()
          return failure(413, 'oidc_request_too_large', `粘贴请求体超过 ${MAX_PASTE_BODY_BYTES} 字节上限`)
        }
        chunks.push(buffer)
      }
    } catch {
      return failure(400, 'oidc_callback_invalid', '无法读取粘贴请求')
    }
    let payload
    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { return failure(400, 'oidc_callback_invalid', '粘贴请求不是合法的 JSON') }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return failure(400, 'oidc_callback_invalid', '粘贴请求不是合法的 JSON 对象')
    try {
      return reply(200, { ok: true, status: await this.completeLogin(payload.loginID, payload.callbackURL) })
    } catch (cause) {
      return failure(400, cause?.code ?? 'oidc_login_failed', cause?.message ?? '粘贴登录失败')
    }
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
      const state = singleState(requested, 'oidc_callback_invalid')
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
      throw publicError('oidc_callback_state_unknown', 'OIDC 登录状态不存在或已过期')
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
