// 向签发方（ai-bootstrap）取配置里的 remote 对象、换 host 票据、申请电脑凭据、取公钥（MOBILE-BRIDGE.md §9.1）。
//
// 生产：经 dsh-oidc 的 authorizedFetch 带学校登录的访问令牌（插件拿不到令牌本身）。
// 开发：只允许本机回环地址上的开发签发方（tokenworks-mobile server/relay 的 dev-issuer），带它固定的开发令牌。
// 不记录任何令牌、票据、凭据或配置里的其他字段。
import { productAgent } from './product-version.js'
import { canonicalRelayUrl, isLoopbackHost } from './util.js'

export const DEVELOPMENT_ACCESS_TOKEN = 'local-debug-oidc-access'

export class IssuerError extends Error {
  constructor(code, message, status) {
    super(message)
    this.code = code
    this.status = status
  }
}

function classify(status, body) {
  const code = typeof body?.error === 'string' ? body.error : undefined
  if (status === 401) return new IssuerError('login-required', 'school sign-in required', status)
  if (status === 409 && code === 'host_limit') return new IssuerError('host-limit', 'too many computers on this account', status)
  if (status === 429) return new IssuerError('rate-limited', 'issuer rate limit', status)
  if (status === 503) return new IssuerError('remote-disabled', 'remote access is disabled by the school', status)
  if (status === 403 || status === 404) return new IssuerError('remote-unavailable', 'remote access is not enabled for this client', status)
  return new IssuerError('issuer-error', `issuer returned ${status}${code ? ` (${code})` : ''}`, status)
}

export class Issuer {
  /**
   * @param {{bootstrapUrl: string, development?: boolean, authorizedFetch?: (url: string, init: RequestInit) => Promise<Response>, fetch?: typeof fetch, userAgent?: string}} options
   */
  constructor(options) {
    const url = new URL(options.bootstrapUrl)
    if (!url.pathname.endsWith('/bootstrap')) throw new Error('bootstrapUrl must end with /bootstrap')
    this.development = options.development === true
    if (this.development && (url.protocol !== 'http:' || !isLoopbackHost(url.hostname))) throw new Error('development issuer must be http on loopback')
    if (!this.development && url.protocol !== 'https:') throw new Error('issuer must use https')
    this.bootstrapUrl = url.toString()
    this.base = this.bootstrapUrl.slice(0, -'bootstrap'.length)
    this.fetch = options.fetch ?? globalThis.fetch
    this.authorizedFetch = options.authorizedFetch
    // 签发方按 User-Agent 里的版本决定下不下发 remote，所以每个请求都带上（见 product-version.js）。
    this.userAgent = 'userAgent' in options ? options.userAgent : productAgent()
  }

  async #call(url, init = {}) {
    const headers = { accept: 'application/json', ...(this.userAgent ? { 'user-agent': this.userAgent } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}) }
    const request = { ...init, headers, cache: 'no-store', signal: init.signal ?? AbortSignal.timeout(15_000) }
    let response
    if (this.development) response = await this.fetch(url, { ...request, headers: { ...headers, authorization: `Bearer ${DEVELOPMENT_ACCESS_TOKEN}` } })
    else {
      if (!this.authorizedFetch) throw new IssuerError('login-required', 'school sign-in unavailable')
      try { response = await this.authorizedFetch(url, request) }
      catch (error) {
        if (error?.code === 'oidc_login_required') throw new IssuerError('login-required', 'school sign-in required')
        throw new IssuerError('network', 'issuer unreachable')
      }
    }
    let body
    try { body = await response.json() } catch { body = undefined }
    if (!response.ok) throw classify(response.status, body)
    return body
  }

  /** 取配置响应里的 remote 对象；没有时返回 undefined（学校还没给这个客户端开远程）。 */
  async remote(signal) {
    const document = await this.#call(this.bootstrapUrl, { method: 'GET', signal })
    const remote = document?.remote
    if (!remote || typeof remote !== 'object') return undefined
    const { relay_url: relayUrl, credential_issuer: issuer, credential_jwks_url: jwksUrl } = remote
    if (!canonicalRelayUrl(relayUrl) || typeof issuer !== 'string' || typeof jwksUrl !== 'string') return undefined
    const jwks = new URL(jwksUrl)
    if (jwks.protocol !== 'https:' && !(this.development && isLoopbackHost(jwks.hostname))) return undefined
    if (!this.development && new URL(relayUrl).protocol !== 'https:') return undefined
    return { relayUrl, issuer, jwksUrl: jwks.toString() }
  }

  /** `role: host` 的票据；不带 hostId 的只用于中继的查看和移除接口（relay.md §3）。 */
  async hostTicket(hostId) {
    const body = await this.#call(`${this.base}relay/tickets`, { method: 'POST', body: JSON.stringify(hostId ? { role: 'host', hostId } : { role: 'host' }) })
    if (typeof body?.ticket !== 'string' || typeof body.account !== 'string') throw new IssuerError('issuer-error', 'malformed ticket response')
    return { ticket: body.ticket, account: body.account }
  }

  async hostCredential(request) {
    const body = await this.#call(`${this.base}relay/hosts`, { method: 'POST', body: JSON.stringify(request) })
    if (typeof body?.credential !== 'string' || typeof body.account !== 'string') throw new IssuerError('issuer-error', 'malformed credential response')
    return { credential: body.credential, account: body.account, expiresAt: body.expiresAt }
  }

  /** 公钥地址不需要登录。 */
  async jwks(jwksUrl) {
    const response = await this.fetch(jwksUrl, { headers: { accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(15_000) })
    if (!response.ok) { await response.body?.cancel?.().catch(() => {}); throw new IssuerError('issuer-error', `jwks returned ${response.status}`, response.status) }
    return response.json()
  }
}
