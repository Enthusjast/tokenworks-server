import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { WebOidcBackend } from '../../edition/plugins/dsh-oidc/src/host/oidc.js'
import { DesktopOidcBackend } from '../../edition/plugins/dsh-oidc/src/host/desktop-oidc.js'
import { GatewayWebBackend } from '../../edition/plugins/dsh-oidc/src/host/gateway-backend.js'

const ROOT = new URL('../../', import.meta.url)

function makeOidcCtx() {
  const secrets = new Map()
  return {
    secrets,
    ctx: {
      credentials: {
        async resolve(ref) { return secrets.has(ref) ? { value: secrets.get(ref) } : undefined },
        async set(ref, value) { secrets.set(ref, value) },
        async unset(ref) { secrets.delete(ref) },
      },
      webServer: { host: '127.0.0.1', port: 3080, register: () => () => {} },
      effect(install) { return install() },
      logger: { warn() {}, error() {}, info() {} },
    },
  }
}

test('TW-39: WebOidcBackend.callback handles malformed URL, non-GET method, and mismatched Host/Origin without hanging', async () => {
  const { ctx } = makeOidcCtx()
  const backend = new WebOidcBackend(ctx, new Map(), {}, { fetch: async () => new Response('', { status: 404 }) })
  const call = async request => {
    const res = { status: 0, headers: {}, ended: false, writeHead(s, h) { this.status = s; this.headers = h }, end() { this.ended = true } }
    await backend.callback(request, res)
    return res
  }
  const badUrl = await call({ method: 'GET', url: 'http://[::1', headers: { host: '127.0.0.1:3080' } })
  assert.equal(badUrl.status, 302)
  assert.equal(badUrl.ended, true)
  assert.match(badUrl.headers.location, /dsh_oidc=oidc_callback_invalid/)

  const badMethod = await call({ method: 'POST', url: '/oauth/callback?state=x', headers: { host: '127.0.0.1:3080' } })
  assert.match(badMethod.headers.location, /dsh_oidc=oidc_callback_invalid/)

  const badHost = await call({ method: 'GET', url: '/oauth/callback?state=x', headers: { host: 'evil.example' } })
  assert.match(badHost.headers.location, /dsh_oidc=oidc_callback_invalid/)

  const badOrigin = await call({ method: 'GET', url: '/oauth/callback?state=x', headers: { host: '127.0.0.1:3080', origin: 'https://evil.example' } })
  assert.match(badOrigin.headers.location, /dsh_oidc=oidc_callback_invalid/)
})

test('TW-38: DesktopOidcBackend.finishAuthorization preserves cancelled state on concurrent logout rollback and revokes abandoned gateway session', async () => {
  const { ctx } = makeOidcCtx()
  const profile = {
    id: 'school',
    auth: { kind: 'gateway', issuer: 'https://gw.example.edu' },
    oidc: { issuer: 'https://gw.example.edu', clientId: 'cid', scopes: ['openid'] },
  }
  const backend = new DesktopOidcBackend(ctx, new Map([[profile.id, profile]]), {}, { openExternal: async () => {} })
  const revoked = []
  let reconcileCount = 0
  const exchanged = { accessToken: 'new-at', refreshToken: 'new-rt', clientId: 'cid' }
  backend.exchangeAuthorization = async () => exchanged
  backend.saveSession = async () => {}
  backend.discover = async () => ({ issuer: 'https://gw.example.edu', protocol: 'oidc-llm-draft-0.1' })
  backend.revokeGateway = async (_p, _d, session) => { revoked.push(session.refreshToken) }
  backend.reconcile = async () => {
    reconcileCount += 1
    // Simulate concurrent logout during reconcile: cancel attempt and bump epoch so rollback throws oidc_login_cancelled
    attempt.state = 'cancelled'
    backend.accountEpochs.set(profile.id, (backend.accountEpochs.get(profile.id) ?? 0) + 1)
    return { state: 'disconnected' }
  }
  const attempt = { loginID: 'l1', profileID: profile.id, state: 'pending', flow: { epoch: 0 } }
  await backend.finishAuthorization(attempt, new URL('http://127.0.0.1/oauth/callback'))
  await backend.revocationsSettled()
  assert.equal(attempt.state, 'cancelled', 'must not be overwritten to failed/oidc_credentials_unavailable')
  assert.equal(attempt.errorCode, undefined)
  assert.deepEqual(revoked, ['new-rt'])
  assert.equal(reconcileCount, 1)

  // Also test cancelled login when previously signed out (same epoch): clears gateway models & invalidates calls without calling reconcile
  let clearedModels = 0
  let invalidatedCalls = 0
  let secondReconcile = 0
  const backend2 = new DesktopOidcBackend(ctx, new Map([[profile.id, profile]]), {}, { openExternal: async () => {} })
  backend2.exchangeAuthorization = async () => exchanged
  backend2.saveSession = async () => {}
  backend2.discover = async () => ({ issuer: 'https://gw.example.edu', protocol: 'oidc-llm-draft-0.1' })
  backend2.revokeGateway = async () => {}
  backend2.invalidateGatewayCalls = () => { invalidatedCalls += 1 }
  backend2.clearGatewayModels = async () => { clearedModels += 1 }
  backend2.reconcile = async () => {
    secondReconcile += 1
    attempt2.state = 'cancelled'
    return { state: 'connected' }
  }
  const attempt2 = { loginID: 'l2', profileID: profile.id, state: 'pending', flow: { epoch: 0 } }
  await backend2.finishAuthorization(attempt2, new URL('http://127.0.0.1/oauth/callback'))
  await backend2.revocationsSettled()
  assert.equal(attempt2.state, 'cancelled')
  assert.equal(invalidatedCalls, 1)
  assert.equal(clearedModels, 1)
  assert.equal(secondReconcile, 1, 'signed-out rollback must not re-run reconcile after clearing models')
})

test('TW-40 & TW-82: gateway-backend rejects encoded path traversal in authorizedFetch and skips expired saved token in performRefresh', async () => {
  const { ctx } = makeOidcCtx()
  const profile = {
    id: 'school',
    auth: { kind: 'gateway', issuer: 'https://gw.example.edu' },
    oidc: { issuer: 'https://gw.example.edu', clientId: 'cid', scopes: ['openid'] },
  }
  let refreshCalls = 0
  const nowSec = 2_000_000
  const backend = new GatewayWebBackend(ctx, new Map([[profile.id, profile]]), {}, {
    now: () => nowSec * 1000,
    fetch: async () => {
      refreshCalls += 1
      return Response.json({ access_token: 'fresh-at', refresh_token: 'fresh-rt', token_type: 'Bearer', expires_in: 3600, user_id: 'u1', team_id: null })
    },
  })
  backend.discover = async () => ({
    protocol: 'litellm',
    issuer: 'https://gw.example.edu',
    baseURL: 'https://gw.example.edu/v1',
    tokenEndpoint: 'https://gw.example.edu/oauth/token',
    userInfoEndpoint: 'https://gw.example.edu/userinfo',
  })
  await assert.rejects(
    backend.authorizedFetch(profile.id, 'https://gw.example.edu/v1/%2e%2e/admin/keys'),
    { code: 'oidc_authorized_origin_denied' },
  )
  await assert.rejects(
    backend.authorizedFetch(profile.id, 'https://gw.example.edu/v1/models%2f..%2fadmin'),
    { code: 'oidc_authorized_origin_denied' },
  )

  // Saved session has a newer accessToken string than caller's captured session, but is already expired -> must NOT return it without refreshing
  const staleSaved = { contextID: 'ctx-1', accessToken: 'other-expired-at', refreshToken: 'rt-1', clientId: 'cid', expiresAt: nowSec - 10, identity: { sub: 'u1' }, teamID: null }
  backend.gatewayCurrent = async () => staleSaved
  backend.writeCredentials = async (_p, _e, fn) => fn()
  const renewed = await backend.performRefresh(profile, { ...staleSaved, accessToken: 'old-at' })
  assert.equal(refreshCalls, 1)
  assert.equal(renewed.accessToken, 'fresh-at')
})

test('TW-41 / TW-79: dsh-tool-browser search-provider resets on disconnected and screenshot checks symlinks before mkdir', async () => {
  const searchSrc = await readFile(new URL('edition/plugins/dsh-tool-browser/lib/search-provider.js', ROOT), 'utf8')
  assert.match(searchSrc, /browser\.once\('disconnected'/)
  assert.match(searchSrc, /if \(browserPromise === current\) browserPromise = undefined/)
  assert.match(searchSrc, /if \(retried\) throw new Error/)

  const indexSrc = await readFile(new URL('edition/plugins/dsh-tool-browser/lib/index.js', ROOT), 'utf8')
  assert.match(indexSrc, /for \(const segment of \['\.chatecnu-work', 'browser'\]\)/)
  assert.match(indexSrc, /mkdirError\?\.code !== 'EEXIST'/)
  assert.match(indexSrc, /info\.isSymbolicLink\(\)/)
})
