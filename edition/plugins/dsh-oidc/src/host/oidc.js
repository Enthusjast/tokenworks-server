import { serviceProtocolAllowed } from './transport.js'
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature } from 'node:crypto'
import { emptyResources } from './resources.js'
import { accessTokenNeedsRefresh, accessTokenTiming } from './token-lifetime.js'

const FLOW_TTL_MS = 10 * 60 * 1000
const MAX_PENDING_FLOWS = 32
const CLOCK_SKEW_SECONDS = 60
const JWKS_TTL_MS = 60 * 60 * 1000
const MAX_RESPONSE_BYTES = 1024 * 1024
export const OIDC_CALLBACK_PATH = '/oauth/callback'

function base64url(bytes) {
  return Buffer.from(bytes).toString('base64url')
}

function decodePart(value, label) {
  try { return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) }
  catch { throw publicError('oidc_id_token_invalid', `${label} is not valid JSON`) }
}

function publicError(code, message, cause) {
  const error = new Error(message, cause === undefined ? undefined : { cause })
  error.code = code
  return error
}

async function responseJSON(response, stage) {
  const declared = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel?.()?.catch?.(() => {})
    throw publicError(stage, `${stage}: response exceeds ${MAX_RESPONSE_BYTES} bytes`)
  }
  let bytes
  try { bytes = Buffer.from(await response.arrayBuffer()) }
  catch (cause) { throw publicError(stage, `${stage}: unable to read response`, cause) }
  if (bytes.byteLength > MAX_RESPONSE_BYTES) throw publicError(stage, `${stage}: response exceeds ${MAX_RESPONSE_BYTES} bytes`)
  let value
  try { value = JSON.parse(bytes.toString('utf8')) }
  catch (cause) { throw publicError(stage, `${stage}: response is not JSON`, cause) }
  if (!response.ok) {
    // TokenWorks: only a well-formed OAuth error code reaches the message shown to the user.
    const detail = typeof value?.error === 'string' && /^[a-z0-9_]{1,48}$/.test(value.error) ? value.error : `HTTP ${response.status}`
    const error = publicError(stage, `${stage}: ${detail}`)
    error.status = response.status
    error.oauthError = value?.error
    throw error
  }
  return value
}

/** OIDC metadata endpoints may use origins distinct from the issuer over HTTPS. */
function discoveredEndpoint(value, profile, label, optional = false) {
  if (optional && (value === undefined || value === '')) return ''
  if (typeof value !== 'string' || value === '') throw publicError('oidc_discovery_invalid', `OIDC discovery is missing ${label}`)
  let endpoint
  try { endpoint = new URL(value) }
  catch (cause) { throw publicError('oidc_discovery_invalid', `OIDC ${label} is not an absolute URL`, cause) }
  if (!serviceProtocolAllowed(endpoint, profile.allowInsecureDevelopment) || endpoint.username || endpoint.password || endpoint.hash) {
    throw publicError('oidc_discovery_invalid', `OIDC ${label} must be HTTPS; set allowInsecureDevelopment=true to allow HTTP`)
  }
  return endpoint.toString()
}

function sessionRef(profile) {
  return `DSH_OIDC_${profile.id.toUpperCase().replace(/-/g, '_')}_SESSION`
}

// RFC 6749 sections 3.3 and 5.1: an explicit scope is authoritative.
// Missing scope can inherit only a known grant (or this fresh login's request).
// TokenWorks: a malformed scope never fails login or refresh (upstream throws);
// the grant is recorded as unknown instead, so Host callers see no scopes.
function tokenScopes(value, fallback) {
  if (value === undefined) return fallback === undefined ? undefined : [...fallback]
  if (typeof value !== 'string') return undefined
  const scopes = value.split(' ')
  if (scopes.some(scope => !scope || /[^\x21\x23-\x5b\x5d-\x7e]/u.test(scope))) return undefined
  return [...new Set(scopes)]
}

function nowSeconds(now) {
  return Math.floor(now() / 1000)
}

function presentationText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function account(profile, session, credentialReady, credentialState = '') {
  return {
    profileID: profile.id,
    displayName: profile.displayName,
    organization: profile.organization,
    state: session ? 'connected' : 'signed_out',
    ...(session?.identity?.name ? { userName: session.identity.name } : {}),
    ...(session?.identity?.affiliation ? { affiliation: session.identity.affiliation } : {}),
    ...(session?.expiresAt ? { accessExpiresAt: new Date(session.expiresAt * 1000).toISOString() } : {}),
    credentialRef: '',
    credentialReady,
    ...(credentialState ? { credentialState } : {}),
    capabilities: Array.isArray(session?.capabilities) ? session.capabilities : [],
  }
}

function runtimeModel(model) {
  return {
    id: String(model?.id ?? ''),
    ...(model?.name ? { name: String(model.name) } : {}),
    ...(model?.upstreamModelID ? { upstreamModelID: String(model.upstreamModelID) } : {}),
    ...(model?.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(model?.maxTokens ? { maxTokens: model.maxTokens } : {}),
    ...(Array.isArray(model?.input) ? { input: [...model.input] } : {}),
    ...(typeof model?.reasoning === 'boolean' ? { reasoning: model.reasoning } : {}),
    ...(model?.defaultReasoningEffort ? { defaultReasoningEffort: String(model.defaultReasoningEffort) } : {}),
    ...(model?.reasoningEfforts === false ? { reasoningEfforts: false } : {}),
    ...(model?.reasoningEfforts && typeof model.reasoningEfforts === 'object' ? { reasoningEfforts: { ...model.reasoningEfforts } } : {}),
    ...(model?.compat && typeof model.compat === 'object' ? { compat: { ...model.compat } } : {}),
  }
}

function runtimeProjection(runtime = {}, fallback = {}) {
  return {
    displayName: String(runtime.displayName ?? fallback.displayName ?? ''),
    ...(runtime.modelSource ? { modelSource: String(runtime.modelSource) } : {}),
    ...(runtime.reasoning ? { reasoning: String(runtime.reasoning) } : {}),
    ...(runtime.defaultContextWindow ? { defaultContextWindow: runtime.defaultContextWindow } : {}),
    ...(runtime.defaultMaxTokens ? { defaultMaxTokens: runtime.defaultMaxTokens } : {}),
    ...(runtime.compat && typeof runtime.compat === 'object' ? { compat: { ...runtime.compat } } : {}),
    models: Array.isArray(runtime.models) ? runtime.models.map(runtimeModel) : [],
  }
}

function profileManagement(profiles) {
  const rows = [...profiles.values()].map(profile => ({
    id: profile.id, displayName: profile.displayName, organization: profile.organization,
    baseURL: profile.provider?.baseURL || profile.auth?.discoveryUrl || profile.oidc.issuer, builtIn: true, configured: true, enabled: true,
    providerID: profile.provider?.id ?? '',
    runtime: runtimeProjection({ ...profile.provider, modelSource: profile.provider?.modelSource ?? 'none' }, profile.provider),
  }))
  return {
    schemaVersion: 'dsh-oidc/management/v1alpha1', mode: 'profile',
    activeProfileID: rows[0]?.id ?? '', restartRequired: false,
    capabilities: { manageProfiles: false, manageModels: false, restart: false }, profiles: rows,
  }
}

function unsupportedManagement() {
  throw publicError('oidc_management_unsupported', 'this dsh-oidc backend does not support mutable enterprise configuration')
}

/** 回环主机名：明文 http 只对它们放行，其余一律要求 https。 */
function isLoopbackHostname(hostname) {
  const host = String(hostname).toLowerCase()
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true
  const octets = host.split('.')
  return octets.length === 4 && octets[0] === '127' && octets.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/**
 * 回调基址：显式公开地址（web.publicBaseURL）优先，其次环境变量；两者都没有时保持只接受 127.0.0.1 的旧规则。
 * 公开地址归一化到 origin：回调路径固定拼在后面，带子路径的写法一律拒绝，免得被悄悄丢掉。
 * @returns {{ baseURL: string, publicBaseURL: string | null }}
 */
function callbackBaseURL(config, webServer) {
  // 配置里写了 publicBaseURL 就以它为准（空串也是配置错误，不静默回退）；否则看环境变量，环境变量为空视为没配。
  const fromConfig = typeof config.publicBaseURL === 'string'
  const fromEnvironment = typeof process.env.TOKENWORKS_OIDC_PUBLIC_BASE_URL === 'string' ? process.env.TOKENWORKS_OIDC_PUBLIC_BASE_URL : ''
  const configured = fromConfig ? config.publicBaseURL : fromEnvironment
  if (fromConfig || configured !== '') {
    let url
    try { url = new URL(configured) }
    catch { throw publicError('oidc_public_base_url_invalid', 'OIDC 公开回调地址不是合法的绝对 URL') }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw publicError('oidc_public_base_url_invalid', 'OIDC 公开回调地址必须是不带用户信息、查询串、片段和子路径的 http(s) 地址')
    }
    if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) {
      throw publicError('oidc_public_base_url_invalid', 'OIDC 公开回调地址不是回环主机时必须使用 https')
    }
    return { baseURL: url.origin, publicBaseURL: url.origin }
  }
  if (webServer?.host !== '127.0.0.1') {
    throw publicError('oidc_web_host_unsupported', 'dsh-oidc Web backend requires the DSH WebServer host to be exactly 127.0.0.1 unless publicBaseURL is configured')
  }
  const port = Number(webServer.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw publicError('oidc_web_host_unsupported', 'dsh-oidc Web backend requires a valid DSH WebServer port')
  }
  return { baseURL: `http://127.0.0.1:${port}`, publicBaseURL: null }
}

function normalizeReturnPath(raw, callbackBaseURL) {
  if (raw === undefined || raw === '') return '/'
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) throw new Error('dsh-oidc returnPath must be a same-origin absolute path')
  const target = new URL(raw, callbackBaseURL)
  if (target.origin !== new URL(callbackBaseURL).origin || target.username || target.password || target.hash) {
    throw new Error('dsh-oidc returnPath must stay on the callback origin')
  }
  return `${target.pathname}${target.search}`
}

function singleQueryParameter(url, name, required = false) {
  const values = url.searchParams.getAll(name)
  if (values.length > 1) throw publicError('oidc_callback_invalid', `OIDC callback repeats ${name}`)
  const value = values[0] ?? ''
  if (required && value === '') throw publicError('oidc_callback_invalid', `OIDC callback has no ${name}`)
  return value
}

function discoveryURL(issuer) {
  return `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
}

function equalText(left, right) {
  const a = Buffer.from(String(left))
  const b = Buffer.from(String(right))
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
}

function verifyAccessTokenHash(accessToken, claim) {
  const expected = base64url(createHash('sha256').update(accessToken).digest().subarray(0, 16))
  return equalText(expected, claim)
}

export class WebOidcBackend {
  constructor(ctx, profiles, config = {}, options = {}) {
    this.ctx = ctx
    this.profiles = profiles
    this.config = config
    this.fetch = options.fetch ?? fetch
    this.updateProvider = options.updateProvider ?? (() => {})
    this.accountChanged = options.accountChanged ?? (() => {})
    if (options.authorizedOrigins !== undefined && (!Array.isArray(options.authorizedOrigins) || options.authorizedOrigins.length > 64)) throw new Error('authorizedOrigins must be a bounded origin array')
    this.authorizedOrigins = (options.authorizedOrigins ?? []).map(value => {
      const url = new URL(value)
      if (url.origin !== value || url.protocol !== 'https:') throw new Error('authorizedOrigins must contain exact HTTPS origins')
      return value
    })
    this.resourceStates = new Map()
    this.resourceFlights = new Map()
    this.refreshFlights = new Map()
    this.accountEpochs = new Map()
    this.credentialWrites = new Map()
    this.reviewedProfiles = new Map(profiles)
    this.now = options.now ?? Date.now
    this.flows = new Map()
    this.discovery = new Map()
    this.signingKeys = new Map()
    if (options.transport === 'desktop') return
    const base = callbackBaseURL(config, ctx.webServer)
    this.callbackBaseURL = base.baseURL
    this.publicBaseURL = base.publicBaseURL
    this.returnPath = normalizeReturnPath(config.returnPath, this.callbackBaseURL)
    this.callbackPath = OIDC_CALLBACK_PATH
    this.redirectURI = `${this.callbackBaseURL}${this.callbackPath}`
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: this.callbackPath,
      // DSH 0.3 routes default to auth 'required'; the identity provider's redirect carries no
      // session cookie. The callback admits only a pending state with its PKCE verifier.
      auth: 'anonymous',
      handler: (request, response) => this.callback(request, response),
    }), 'dsh-oidc: web callback')
  }

  profile(id) {
    const profile = this.profiles.get(id)
    if (!profile) throw publicError('oidc_profile_unknown', `unknown OIDC profile ${id}`)
    return profile
  }

  // Warm discovery metadata and signing keys so a login only needs the token and UserInfo round trips.
  prefetch() {
    return Promise.allSettled([...this.profiles.values()].filter(profile => profile.oidc && !profile.auth).map(async profile => {
      const discovery = await this.discover(profile)
      await this.jwks(discovery)
    }))
  }

  async jwks(discovery, { kid, force = false } = {}) {
    const cached = this.signingKeys.get(discovery.jwksURI)
    const fresh = cached && this.now() - cached.fetchedAt < JWKS_TTL_MS
    if (!force && fresh && (kid === undefined || cached.keys.some(key => key.kid === kid))) return cached.keys
    const response = await this.fetch(discovery.jwksURI, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000) })
    const jwks = await responseJSON(response, 'oidc_jwks_failed')
    const keys = Array.isArray(jwks.keys) ? jwks.keys : []
    this.signingKeys.set(discovery.jwksURI, { keys, fetchedAt: this.now() })
    return keys
  }

  async discover(profile) {
    const cached = this.discovery.get(profile.id)
    if (cached) return cached
    let response
    try {
      response = await this.fetch(discoveryURL(profile.oidc.issuer), {
        headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000),
      })
    } catch (cause) {
      throw publicError('oidc_discovery_failed', 'unable to read OIDC discovery metadata', cause)
    }
    const raw = await responseJSON(response, 'oidc_discovery_failed')
    if (raw.issuer !== profile.oidc.issuer) throw publicError('oidc_discovery_invalid', 'OIDC issuer does not exactly match the configured profile')
    if (!Array.isArray(raw.code_challenge_methods_supported) || !raw.code_challenge_methods_supported.includes('S256')) {
      throw publicError('oidc_discovery_invalid', 'OIDC provider does not advertise PKCE S256')
    }
    if (Array.isArray(raw.id_token_signing_alg_values_supported) && !raw.id_token_signing_alg_values_supported.includes('RS256')) {
      throw publicError('oidc_discovery_invalid', 'OIDC provider does not advertise RS256 ID Tokens')
    }
    const result = Object.freeze({
      issuer: raw.issuer,
      requireResponseIssuer: raw.authorization_response_iss_parameter_supported === true,
      authorizationEndpoint: discoveredEndpoint(raw.authorization_endpoint, profile, 'authorization_endpoint'),
      tokenEndpoint: discoveredEndpoint(raw.token_endpoint, profile, 'token_endpoint'),
      userInfoEndpoint: discoveredEndpoint(raw.userinfo_endpoint, profile, 'userinfo_endpoint'),
      jwksURI: discoveredEndpoint(raw.jwks_uri, profile, 'jwks_uri'),
      revocationEndpoint: discoveredEndpoint(raw.revocation_endpoint, profile, 'revocation_endpoint', true),
    })
    this.discovery.set(profile.id, result)
    return result
  }

  async begin(profileID) {
    const profile = this.profile(profileID)
    const discovery = await this.discover(profile)
    this.pruneFlows()
    if (this.flows.size >= MAX_PENDING_FLOWS) throw publicError('oidc_flow_limit', 'too many pending OIDC login attempts')
    const { authorizationURL } = await this.createAuthorization(profile, discovery, this.redirectURI)
    return { mode: 'redirect', authorizationURL }
  }

  createAuthorization(profile, discovery, redirectURI) {
    const state = base64url(randomBytes(32))
    const nonce = base64url(randomBytes(32))
    const verifier = base64url(randomBytes(48))
    const challenge = base64url(createHash('sha256').update(verifier).digest())
    const scopes = [...profile.oidc.scopes]
    const flow = { profileID: profile.id, nonce, verifier, redirectURI, scopes, createdAt: this.now(), epoch: this.accountEpoch(profile) }
    this.flows.set(state, flow)
    const target = new URL(discovery.authorizationEndpoint)
    for (const [key, value] of Object.entries({
      response_type: 'code', client_id: profile.oidc.clientId, redirect_uri: redirectURI,
      scope: scopes.join(' '), state, nonce, code_challenge: challenge,
      code_challenge_method: 'S256',
    })) target.searchParams.set(key, value)
    return { state, flow, authorizationURL: target.toString() }
  }

  pruneFlows() {
    const threshold = this.now() - FLOW_TTL_MS
    for (const [state, flow] of this.flows) if (flow.createdAt < threshold) this.flows.delete(state)
  }

  async callback(request, response) {
    let outcome = 'error'
    let profileID = ''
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
      const state = singleQueryParameter(requested, 'state', true)
      const flow = this.flows.get(state)
      this.flows.delete(state)
      if (!flow || flow.createdAt < this.now() - FLOW_TTL_MS) throw publicError('oidc_callback_invalid', 'OIDC login state is missing or expired')
      profileID = flow.profileID
      const profile = this.profile(flow.profileID)
      const session = await this.exchangeAuthorization(requested, flow)
      await this.saveSession(profile, session, flow.epoch)
      const status = await this.reconcile(profile.id)
      this.accountChanged(status)
      outcome = 'connected'
    } catch (cause) {
      this.ctx.logger.warn('OIDC callback failed', { code: cause?.code ?? 'oidc_callback_failed' })
      outcome = cause?.code ?? 'oidc_callback_failed'
    }
    const target = new URL(this.returnPath, this.callbackBaseURL)
    target.searchParams.set('dsh_oidc', outcome)
    if (profileID) target.searchParams.set('profile', profileID)
    response.writeHead(302, { location: target.toString(), 'cache-control': 'no-store' })
    response.end()
  }

  async exchangeAuthorization(requested, flow) {
    const profile = this.profile(flow.profileID)
    const discovery = await this.discover(profile)
    const issuers = requested.searchParams.getAll('iss')
    if ((!issuers.length && discovery.requireResponseIssuer) || issuers.length > 1
      || (issuers.length === 1 && !equalText(issuers[0], discovery.issuer))) {
      throw publicError('oidc_callback_invalid', 'OIDC authorization response issuer is missing or invalid')
    }
    if (singleQueryParameter(requested, 'error')) throw publicError('oidc_authorization_rejected', 'OIDC authorization was rejected')
    return this.exchangeCode(profile, discovery, singleQueryParameter(requested, 'code', true), flow.verifier, flow.nonce, flow.redirectURI, flow.scopes)
  }

  async exchangeCode(profile, discovery, code, verifier, nonce, redirectURI = this.redirectURI, requestedScopes) {
    const body = new URLSearchParams({
      grant_type: 'authorization_code', client_id: profile.oidc.clientId,
      code, redirect_uri: redirectURI, code_verifier: verifier,
    })
    const started = Date.now()
    const response = await this.fetch(discovery.tokenEndpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body, redirect: 'error', signal: AbortSignal.timeout(20_000),
    })
    const token = await responseJSON(response, 'oidc_token_request_failed')
    const tokenMs = Date.now() - started
    if (typeof token.access_token !== 'string' || typeof token.id_token !== 'string' || token.token_type?.toLowerCase() !== 'bearer') {
      throw publicError('oidc_token_invalid', 'OIDC token response is incomplete')
    }
    const expiresIn = token.expires_in === undefined ? 3600 : Number(token.expires_in)
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) throw publicError('oidc_token_invalid', 'OIDC token expiry is invalid')
    const scopes = tokenScopes(token.scope, requestedScopes)
    const timing = accessTokenTiming(expiresIn, this.now)
    // Signature checks and UserInfo are independent; neither result is used until both succeed.
    const [claims, userInfo] = await Promise.all([
      this.verifyIDToken(profile, discovery, token.id_token, nonce, token.access_token),
      this.userInfo(discovery.userInfoEndpoint, token.access_token),
    ])
    // Durations only (no identifiers), to tell slow networks from slow identity services.
    this.ctx?.logger?.info?.('OIDC sign-in timing', { tokenMs, identityMs: Date.now() - started - tokenMs })
    if (!equalText(userInfo.sub, claims.sub)) throw publicError('oidc_userinfo_invalid', 'OIDC UserInfo subject does not match ID Token')
    const userName = presentationText(userInfo.name) || presentationText(userInfo.sub)
    const affiliation = presentationText(userInfo.affiliation)
    return {
      issuer: profile.oidc.issuer,
      clientId: profile.oidc.clientId,
      accessToken: token.access_token,
      refreshToken: typeof token.refresh_token === 'string' ? token.refresh_token : '',
      scopes,
      ...timing,
      identity: {
        sub: claims.sub,
        name: userName,
        ...(affiliation ? { affiliation } : {}),
      },
      capabilities: [],
    }
  }

  async verifyIDToken(profile, discovery, raw, expectedNonce, accessToken, { refresh = false } = {}) {
    if (typeof raw !== 'string') throw publicError('oidc_id_token_invalid', 'OIDC ID Token is missing')
    const parts = raw.split('.')
    if (parts.length !== 3) throw publicError('oidc_id_token_invalid', 'OIDC ID Token is malformed')
    const header = decodePart(parts[0], 'ID Token header')
    const claims = decodePart(parts[1], 'ID Token claims')
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid === '') throw publicError('oidc_id_token_invalid', 'OIDC ID Token must use RS256 with kid')
    // Cached keys; an unknown kid (key rotation) refetches once.
    const keys = await this.jwks(discovery, { kid: header.kid })
    const candidates = keys.filter(key => (
      key.kid === header.kid && key.kty === 'RSA' && (key.use === undefined || key.use === 'sig')
      && (key.alg === undefined || key.alg === 'RS256')
    ))
    if (candidates.length !== 1) throw publicError('oidc_id_token_invalid', 'OIDC signing key was not uniquely identified')
    let key
    try { key = createPublicKey({ key: candidates[0], format: 'jwk' }) }
    catch (cause) { throw publicError('oidc_id_token_invalid', 'OIDC signing key is invalid', cause) }
    const valid = verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'))
    if (!valid) throw publicError('oidc_id_token_invalid', 'OIDC ID Token signature is invalid')
    const now = nowSeconds(this.now)
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    const audienceValid = audience.includes(profile.oidc.clientId)
      && audience.every(value => typeof value === 'string' && value !== '')
      && new Set(audience).size === audience.length
      && (audience.length === 1 || claims.azp === profile.oidc.clientId)
      && (claims.azp === undefined || claims.azp === profile.oidc.clientId)
    const nonceValid = refresh && claims.nonce === undefined || equalText(claims.nonce, expectedNonce)
    if (claims.iss !== profile.oidc.issuer || !audienceValid || typeof claims.sub !== 'string' || claims.sub === '' || !nonceValid) {
      throw publicError('oidc_id_token_invalid', 'OIDC ID Token identity claims are invalid')
    }
    if (!Number.isFinite(claims.exp) || !Number.isFinite(claims.iat)
      || (claims.nbf !== undefined && !Number.isFinite(claims.nbf))) {
      throw publicError('oidc_id_token_invalid', 'OIDC ID Token time claims are malformed')
    }
    if (claims.exp < now - CLOCK_SKEW_SECONDS || claims.iat > now + CLOCK_SKEW_SECONDS
      || (claims.nbf !== undefined && claims.nbf > now + CLOCK_SKEW_SECONDS)) {
      throw publicError('oidc_id_token_time_invalid', 'OIDC ID Token time claims are invalid')
    }
    if (claims.at_hash !== undefined && (typeof claims.at_hash !== 'string' || !verifyAccessTokenHash(accessToken, claims.at_hash))) {
      throw publicError('oidc_id_token_invalid', 'OIDC ID Token access-token hash is invalid')
    }
    return claims
  }

  async userInfo(endpoint, accessToken) {
    const response = await this.fetch(endpoint, {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000),
    })
    const result = await responseJSON(response, 'oidc_userinfo_failed')
    if (typeof result.sub !== 'string' || result.sub === '') throw publicError('oidc_userinfo_invalid', 'OIDC UserInfo has no subject')
    return result
  }

  async loadSession(profile) {
    const epoch = this.accountEpoch(profile)
    return this.writeCredentials(profile, epoch, async () => {
      const record = await this.ctx.credentials.resolve(sessionRef(profile))
      if (typeof record?.value !== 'string') return undefined
      let session
      try { session = JSON.parse(record.value) } catch { await this.ctx.credentials.unset(sessionRef(profile)); return undefined }
      if (session?.issuer !== profile.oidc.issuer || session?.clientId !== profile.oidc.clientId
        || typeof session?.accessToken !== 'string' || !Number.isFinite(session?.expiresAt)
        || typeof session?.identity?.sub !== 'string' || session.resourceBinding !== undefined
        || session.runtimeCredentialHash !== undefined) {
        await this.ctx.credentials.unset(sessionRef(profile))
        return undefined
      }
      return session
    })
  }

  accountEpoch(profile) { return this.accountEpochs.get(profile.id) ?? 0 }

  writeCredentials(profile, epoch, operation) {
    // Serialize vault writes so logout clears even a write already in progress.
    // Network requests do not hold this queue; late replies cannot restore keys.
    const queue = sessionRef(profile)
    const write = (this.credentialWrites.get(queue) ?? Promise.resolve()).catch(() => {}).then(() => {
      if (epoch !== this.accountEpoch(profile)) throw publicError('oidc_login_cancelled', '账户状态已改变，请重新登录。')
      return operation()
    })
    this.credentialWrites.set(queue, write)
    void write.finally(() => { if (this.credentialWrites.get(queue) === write) this.credentialWrites.delete(queue) }).catch(() => {})
    return write
  }

  clearCredentials(profile, epoch) {
    return this.writeCredentials(profile, epoch, () => this.ctx.credentials.unset(sessionRef(profile)))
  }

  saveSession(profile, session, epoch = this.accountEpoch(profile)) {
    return this.writeCredentials(profile, epoch, () => this.ctx.credentials.set(sessionRef(profile), JSON.stringify(session)))
  }

  refresh(profile, session) {
    if (!this.refreshFlights.has(profile.id)) {
      const flight = this.performRefresh(profile, session).finally(() => { if (this.refreshFlights.get(profile.id) === flight) this.refreshFlights.delete(profile.id) })
      this.refreshFlights.set(profile.id, flight)
    }
    return this.refreshFlights.get(profile.id)
  }

  async performRefresh(profile, session) {
    const epoch = this.accountEpoch(profile)
    const saved = await this.loadSession(profile)
    if (!saved) throw publicError('oidc_login_required', 'OIDC session is no longer available')
    if (saved.accessToken !== session.accessToken && saved.expiresAt > nowSeconds(this.now)) return saved
    session = saved
    if (!session.refreshToken) throw publicError('oidc_login_required', 'OIDC session cannot be refreshed')
    const discovery = await this.discover(profile)
    // Log only outcomes. "response: false" means the provider may have rotated
    // the refresh token without this client receiving the new one.
    let response
    try {
      response = await this.fetch(discovery.tokenEndpoint, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'refresh_token', client_id: profile.oidc.clientId, refresh_token: session.refreshToken }),
        redirect: 'error', signal: AbortSignal.timeout(20_000),
      })
    } catch (cause) {
      this.ctx.logger.warn('OIDC refresh failed', { response: false, reason: cause?.name ?? 'fetch_failed' })
      throw cause
    }
    let token
    try { token = await responseJSON(response, 'oidc_refresh_failed') }
    catch (cause) {
      this.ctx.logger.warn('OIDC refresh failed', { response: true, status: response.status, error: cause.oauthError ?? cause.code })
      if (cause.oauthError === 'invalid_grant') {
        await this.clearCredentials(profile, epoch)
        this.accountChanged(account(profile, undefined, false))
        throw publicError('oidc_login_required', 'OIDC refresh token is no longer valid', cause)
      }
      throw cause
    }
    if (typeof token.access_token !== 'string' || token.token_type?.toLowerCase() !== 'bearer') {
      throw publicError('oidc_refresh_failed', 'OIDC refresh response has no Bearer access token')
    }
    const expiresIn = token.expires_in === undefined ? 3600 : Number(token.expires_in)
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) throw publicError('oidc_refresh_failed', 'OIDC refresh expiry is invalid')
    const next = {
      ...session,
      accessToken: token.access_token,
      refreshToken: typeof token.refresh_token === 'string' ? token.refresh_token : session.refreshToken,
      // Old records have no known grant; never fill it from current config.
      scopes: tokenScopes(token.scope, session.scopes),
      ...accessTokenTiming(expiresIn, this.now),
    }
    await this.saveSession(profile, next, epoch)
    return next
  }

  async activeSession(profile) {
    const epoch = this.accountEpoch(profile)
    let session = await this.loadSession(profile)
    if (!session) return undefined
    if (accessTokenNeedsRefresh(session, this.now)) {
      if (!session.refreshToken) {
        if (session.expiresAt > nowSeconds(this.now)) return session
        await this.clearCredentials(profile, epoch)
        this.accountChanged(account(profile, undefined, false))
        return undefined
      }
      session = await this.refresh(profile, session)
    }
    return session
  }

  /** 导出当前会话供本机连接器迁移；未登录时沿用现有的公开错误，不泄露任何凭据。 */
  async exportSession(profileID) {
    const session = await this.activeSession(this.profile(profileID))
    if (!session) throw publicError('oidc_login_required', 'organization sign-in is required')
    return session
  }

  /** 导入连接器迁移来的会话。只校验令牌字段的形状，保存后由既有加载路径继续校验其余内容。 */
  async importSession(profileID, session) {
    const profile = this.profile(profileID)
    if (session === null || typeof session !== 'object' || Array.isArray(session)
      || typeof session.accessToken !== 'string' || session.accessToken === ''
      || (session.refreshToken !== undefined && typeof session.refreshToken !== 'string')
      || !Number.isFinite(session.expiresAt)
      || (session.refreshAt !== undefined && !Number.isFinite(session.refreshAt))) {
      throw publicError('oidc_session_invalid', 'OIDC session is malformed')
    }
    await this.saveSession(profile, session)
    return { ok: true }
  }

  async status(profileID) {
    const profile = this.profile(profileID)
    const epoch = this.accountEpoch(profile)
    const session = await this.loadSession(profile)
    if (epoch !== this.accountEpoch(profile)) return account(profile, undefined, false)
    return account(profile, session, false, 'not_required')
  }

  async authorized(profile, session, endpoint, init = {}) {
    const request = current => this.fetch(endpoint, {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init.headers).entries()), authorization: `Bearer ${current.accessToken}`, accept: 'application/json' },
      redirect: 'error',
      signal: init.signal ?? AbortSignal.timeout(20_000),
    })
    let current = session
    let response = await request(current)
    if (response.status === 401 && current.refreshToken) {
      await response.body?.cancel?.()?.catch?.(() => {})
      current = await this.refresh(profile, current)
      response = await request(current)
    }
    return { response, session: current }
  }

  async authorizedFetch(profileID, endpoint, init = {}) {
    const profile = this.profile(profileID)
    const target = new URL(endpoint)
    const allowed = new Set([
      new URL(profile.oidc.issuer).origin,
      ...this.authorizedOrigins,
    ])
    if (!allowed.has(target.origin) || target.username || target.password || target.hash) {
      throw publicError('oidc_authorized_origin_denied', 'authorized request must use a configured organization origin')
    }
    const session = await this.activeSession(profile)
    if (!session) throw publicError('oidc_login_required', 'organization sign-in is required')
    return (await this.authorized(profile, session, target.toString(), init)).response
  }

  // Host-only identity reads (EduWork #248/#379). OidcAccountService exposes them to Host code that injects
  // oidcAccounts, never through Remote/Typert, so renderers and the web client cannot call them. They return
  // no tokens and no raw claims: a hashed account ID, the subject, the granted scopes and one checked username.

  /** Host-only stable identity for account-scoped data; never returns credentials. */
  async accountIdentity(profileID) {
    const identity = await this.accountAuthorization(profileID)
    return identity && { profileID: identity.profileID, accountID: identity.accountID }
  }

  /** Verified subject/scopes for trusted Host integrations, never a renderer RPC. */
  async accountAuthorization(profileID) {
    const profile = this.profile(profileID), epoch = this.accountEpoch(profile)
    const session = await this.activeSession(profile)
    if (epoch !== this.accountEpoch(profile) || !session?.identity?.sub) return null
    const issuer = session.issuer ?? profile.oidc?.issuer ?? profile.auth?.expectedIssuer ?? profile.auth?.discoveryUrl
    const accountID = createHash('sha256').update(JSON.stringify([profileID, issuer, session.identity.sub])).digest('base64url')
    return { profileID, accountID, subject: session.identity.sub, scopes: [...(session.scopes ?? [])] }
  }

  /** Fresh, verified standard UserInfo attributes for trusted Host adapters.
   * A pairwise OIDC subject is not an application username. Fetch lazily when
   * needed so saved logins can supply the claim without reauthorization.
   */
  async accountUserInfo(profileID) {
    const profile = this.profile(profileID), epoch = this.accountEpoch(profile)
    const identity = await this.accountAuthorization(profileID)
    if (!identity) return null
    const discovery = await this.discover(profile)
    // TokenWorks: the token goes only to the discovered UserInfo endpoint of the configured issuer, as at sign-in.
    // Upstream grants this through a generic exact-URL read capability (#248), which is not ported.
    let response
    if (profile.auth) response = await this.authorizedFetch(profileID, discovery.userInfoEndpoint, { method: 'GET' })
    else {
      const session = await this.activeSession(profile)
      if (!session) return null
      response = (await this.authorized(profile, session, discovery.userInfoEndpoint, { method: 'GET' })).response
    }
    if (!response.ok) { await response.body?.cancel(); throw publicError('oidc_userinfo_unavailable', 'UserInfo is temporarily unavailable') }
    const info = await responseJSON(response, 'oidc_userinfo_invalid')
    const current = await this.accountIdentity(profileID)
    if (epoch !== this.accountEpoch(profile) || current?.accountID !== identity.accountID) return null
    if (info.sub !== identity.subject) throw publicError('oidc_userinfo_invalid', 'UserInfo subject does not match the signed-in account')
    if (info.preferred_username !== undefined && (typeof info.preferred_username !== 'string' || !info.preferred_username || info.preferred_username.length > 256 || /[\u0000-\u001f\u007f]/u.test(info.preferred_username))) throw publicError('oidc_userinfo_invalid', 'UserInfo username is invalid')
    return { ...current, subject: identity.subject, ...(info.preferred_username === undefined ? {} : { preferredUsername: info.preferred_username }) }
  }

  async modelResourceFetch(profileID) {
    this.profile(profileID)
    throw publicError('oidc_resource_not_configured', 'Identity-only sign-in has no model resources; configure gateway authorization')
  }

  async identityToken(profileID) {
    this.profile(profileID)
    throw publicError('oidc_identity_token_unavailable', 'Identity tokens are offered for gateway sign-in only')
  }

  async reconcile(profileID) {
    const profile = this.profile(profileID)
    const session = await this.activeSession(profile)
    return account(profile, session, false, 'not_required')
  }

  resources(profileID) {
    if (!this.resourceFlights.has(profileID)) {
      const flight = this.readResources(profileID).finally(() => { if (this.resourceFlights.get(profileID) === flight) this.resourceFlights.delete(profileID) })
      this.resourceFlights.set(profileID, flight)
    }
    return this.resourceFlights.get(profileID)
  }

  async readResources(profileID) {
    return emptyResources(this.profile(profileID))
  }

  management() { return Promise.resolve(profileManagement(this.profiles)) }
  activate() { return unsupportedManagement() }
  configure() { return unsupportedManagement() }
  addCustom() { return unsupportedManagement() }
  updateCustom() { return unsupportedManagement() }
  removeProfile() { return unsupportedManagement() }
  configureModels() { return unsupportedManagement() }
  restart() { return unsupportedManagement() }

  trackRevocation(promise) {
    this.revocations ??= new Set()
    this.revocations.add(promise)
    promise.finally(() => this.revocations.delete(promise))
  }

  /** Wait for background revocations started by logout (tests and orderly shutdown). */
  async revocationsSettled() {
    await Promise.allSettled([...(this.revocations ?? [])])
  }

  async logout(profileID) {
    const profile = this.profile(profileID)
    const epoch = this.accountEpoch(profile) + 1
    this.accountEpochs.set(profileID, epoch)
    this.refreshFlights.delete(profileID)
    this.resourceFlights.delete(profileID)
    const session = await this.loadSession(profile)
    await this.clearCredentials(profile, epoch)
    this.resourceStates.delete(profileID)
    for (const [state, flow] of this.flows) if (flow.profileID === profileID) this.flows.delete(state)
    // Best-effort remote revocation runs after local logout has returned.
    if (session) this.trackRevocation((async () => {
      try {
        const discovery = await this.discover(profile)
        if (discovery.revocationEndpoint) {
          const token = session.refreshToken || session.accessToken
          const revocation = await this.fetch(discovery.revocationEndpoint, {
            method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token, client_id: profile.oidc.clientId }), redirect: 'error', signal: AbortSignal.timeout(10_000),
          })
          await revocation?.body?.cancel?.()?.catch?.(() => {})
        }
      // TokenWorks: log the code only; the Error object can carry the request it failed on.
      } catch (cause) { this.ctx.logger.warn(`OIDC token revocation failed: ${cause?.code ?? cause?.name ?? 'error'}`) }
    })())
    return account(profile, undefined, false)
  }
}

export { account, publicError, sessionRef }
