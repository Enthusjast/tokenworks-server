// 控制面的令牌校验（Phase 9 / D）：OIDC 的 ID/access token（紧凑 JWS）→ 主体。
//
// 不变量：
// 1. 只认 RS256 与 ES256——`alg` 是令牌自己说的，认 `none` 或对称算法等于把签名校验关掉；
// 2. 签名先过密码学校验，再看声明；声明里的 iss/aud/exp/nbf/sub 缺一不可；
// 3. 找不到 kid 时最多按 minRefreshMs 的节奏刷新一次 JWKS——密钥轮换要能跟上，但不能让坏令牌把
//    身份提供方打爆；
// 4. 不把令牌内容写进任何日志；错误里只带错误码与原因。
import { createPublicKey, verify as verifySignature } from 'node:crypto'

/** 校验失败时抛的错误：code ∈ unauthorized | token-expired | invalid-token。 */
export class AuthError extends Error {
  /**
   * @param {'unauthorized'|'token-expired'|'invalid-token'} code
   * @param {string} message
   * @param {object} [details]
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'AuthError'
    this.code = code
    this.details = details
  }
}

const BASE64URL = /^[A-Za-z0-9_-]+$/
const SUPPORTED_ALGORITHMS = new Set(['RS256', 'ES256'])

function invalid(message, details) {
  return new AuthError('invalid-token', message, details)
}

/** base64url 段 → Buffer；只认规范的 base64url（同一段不能有两种写法）。 */
function decodeSegment(segment, what) {
  if (typeof segment !== 'string' || !BASE64URL.test(segment)) throw invalid(`令牌的${what}段不是 base64url`)
  const bytes = Buffer.from(segment, 'base64url')
  if (bytes.toString('base64url') !== segment) throw invalid(`令牌的${what}段不是规范的 base64url`)
  return bytes
}

function decodeJson(segment, what) {
  let document
  try { document = JSON.parse(decodeSegment(segment, what).toString('utf8')) } catch (error) {
    if (error instanceof AuthError) throw error
    throw invalid(`令牌的${what}段不是 JSON`)
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) throw invalid(`令牌的${what}段不是对象`)
  return document
}

function firstString(...values) {
  for (const value of values) if (typeof value === 'string' && value.length > 0) return value
  return null
}

/**
 * @param {object} options
 * @param {string} options.issuer 期望的 iss
 * @param {string} options.audience 期望的 aud（令牌里是数组时只要包含它）
 * @param {string} [options.jwksUrl] JWKS 地址；与 jwks 至少给一个
 * @param {{keys: object[]}} [options.jwks] 静态 JWKS
 * @param {(url: string) => Promise<any>} [options.fetchImpl]
 * @param {number} [options.clockSkewSec]
 * @param {() => number} [options.now] 毫秒
 * @param {string} [options.adminClaim] 管理员声明名
 * @param {string[]} [options.adminValues] 该声明取这些值时算管理员
 * @param {number} [options.minRefreshMs] 两次「因为 kid 找不到而刷新」的最小间隔
 * @returns {{verify: (token: string) => Promise<{subject: string, userName: string, email?: string, admin: boolean, claims: object}>}}
 */
export function createTokenVerifier({
  issuer,
  audience,
  jwksUrl,
  jwks,
  fetchImpl = fetch,
  clockSkewSec = 60,
  now = () => Date.now(),
  adminClaim = 'tokenworks_control',
  adminValues = ['admin'],
  minRefreshMs = 60_000,
} = {}) {
  if (typeof issuer !== 'string' || issuer.length === 0) throw new TypeError('createTokenVerifier 需要 issuer')
  if (typeof audience !== 'string' || audience.length === 0) throw new TypeError('createTokenVerifier 需要 audience')
  if (jwks === undefined && (typeof jwksUrl !== 'string' || jwksUrl.length === 0)) {
    throw new TypeError('createTokenVerifier 需要 jwks 或 jwksUrl')
  }

  const skewMs = Number.isFinite(clockSkewSec) ? Math.max(0, clockSkewSec) * 1000 : 0
  let cache = null
  let lastRefreshAt = null

  async function loadKeys() {
    let document = jwks
    if (document === undefined || document === null) {
      let response
      try { response = await fetchImpl(jwksUrl) } catch (error) {
        throw invalid(`取不到 JWKS：${error?.message ?? error}`, { jwksUrl })
      }
      if (response === null || typeof response !== 'object') throw invalid('JWKS 响应不是对象', { jwksUrl })
      if (response.ok === false) throw invalid(`取不到 JWKS（HTTP ${response.status ?? '未知'}）`, { jwksUrl })
      try { document = typeof response.json === 'function' ? await response.json() : response } catch (error) {
        throw invalid(`JWKS 读不了：${error?.message ?? error}`, { jwksUrl })
      }
    }
    if (document === null || typeof document !== 'object' || !Array.isArray(document.keys)) throw invalid('JWKS 的格式不对（应为 {keys:[…]}）')
    const keys = new Map()
    for (const jwk of document.keys) {
      if (jwk === null || typeof jwk !== 'object' || typeof jwk.kid !== 'string' || jwk.kid.length === 0) continue
      let key
      try { key = createPublicKey({ key: jwk, format: 'jwk' }) } catch { continue }
      keys.set(jwk.kid, { jwk, key })
    }
    return keys
  }

  /** 初次加载不算「因为 kid 找不到而刷新」的额度：刚启动就遇到轮换的密钥也得能跟上。 */
  function mayRefresh() {
    if (typeof jwksUrl !== 'string' || jwksUrl.length === 0) return false
    return lastRefreshAt === null || now() - lastRefreshAt >= minRefreshMs
  }

  async function keyFor(kid) {
    if (cache === null) cache = await loadKeys()
    let entry = cache.get(kid)
    if (entry === undefined && mayRefresh()) {
      cache = await loadKeys()
      lastRefreshAt = now()
      entry = cache.get(kid)
    }
    return entry
  }

  async function verify(token) {
    if (typeof token !== 'string' || token.length === 0) throw new AuthError('unauthorized', '没有令牌')
    const parts = token.split('.')
    if (parts.length !== 3) throw invalid('令牌不是紧凑 JWS（三段）')
    const [headerPart, payloadPart, signaturePart] = parts
    const header = decodeJson(headerPart, '头部')
    const claims = decodeJson(payloadPart, '载荷')

    const algorithm = header.alg
    if (typeof algorithm !== 'string' || !SUPPORTED_ALGORITHMS.has(algorithm)) {
      throw invalid(`不支持的签名算法：${JSON.stringify(algorithm ?? null)}`, { alg: typeof algorithm === 'string' ? algorithm : null })
    }
    if (typeof header.kid !== 'string' || header.kid.length === 0) throw invalid('令牌头部没有 kid')

    const entry = await keyFor(header.kid)
    if (entry === undefined) throw invalid(`JWKS 里没有 kid=${header.kid}`, { kid: header.kid })
    const { jwk, key } = entry
    // 密钥必须配得上算法：RSA 只签 RS256，P-256 只签 ES256；用途与算法声明不一致的密钥不用。
    if (jwk.kty === 'RSA' && algorithm !== 'RS256') throw invalid('RSA 密钥不能用来验 ES256')
    if (jwk.kty === 'EC' && (algorithm !== 'ES256' || jwk.crv !== 'P-256')) throw invalid('EC 密钥只用来验 P-256 的 ES256')
    if (jwk.kty !== 'RSA' && jwk.kty !== 'EC') throw invalid(`不支持的密钥类型：${JSON.stringify(jwk.kty ?? null)}`)
    if (typeof jwk.use === 'string' && jwk.use !== 'sig') throw invalid('这把密钥的用途不是签名')
    if (typeof jwk.alg === 'string' && jwk.alg !== algorithm) throw invalid('这把密钥声明的算法与令牌不符')

    const signature = decodeSegment(signaturePart, '签名')
    const signed = Buffer.from(`${headerPart}.${payloadPart}`, 'ascii')
    const verified = algorithm === 'RS256'
      ? verifySignature('sha256', signed, key, signature)
      : verifySignature('sha256', signed, { key, dsaEncoding: 'ieee-p1363' }, signature)
    if (!verified) throw invalid('签名对不上')

    if (claims.iss !== issuer) throw invalid('签发者不对', { iss: typeof claims.iss === 'string' ? claims.iss : null })
    const audienceOk = typeof claims.aud === 'string'
      ? claims.aud === audience
      : Array.isArray(claims.aud) && claims.aud.includes(audience)
    if (!audienceOk) throw invalid('受众不对')
    if (typeof claims.sub !== 'string' || claims.sub.length === 0) throw invalid('令牌没有 sub')

    const at = now()
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) throw invalid('令牌没有 exp')
    if (claims.exp * 1000 <= at - skewMs) {
      throw new AuthError('token-expired', '令牌已过期', { exp: claims.exp, now: at })
    }
    if (claims.nbf !== undefined && claims.nbf !== null) {
      if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf)) throw invalid('nbf 不是数字')
      if (claims.nbf * 1000 > at + skewMs) throw invalid('令牌还没到生效时间', { nbf: claims.nbf, now: at })
    }

    const userName = firstString(claims.name, claims.preferred_username, claims.sub)
    return {
      subject: claims.sub,
      userName,
      ...(typeof claims.email === 'string' ? { email: claims.email } : {}),
      admin: typeof claims[adminClaim] === 'string' && adminValues.includes(claims[adminClaim]),
      claims,
    }
  }

  return { verify }
}
