// 粘贴回调（无头 Runtime）的测试宿主：假 IdP + 假 WebServer（只记路由，不监听）。
import { createServer } from 'node:http'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { PasteWebOidcBackend } from '../../src/host/paste-oidc.js'
import { normalizeEnterpriseProfile } from '../../src/host/profile.js'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' }
const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const closed = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections() })

export async function fixture(t, options = {}) {
  const records = new Map([['PERSONAL_API_KEY', '<PERSONAL_KEY>']])
  const effects = []
  const events = []
  const warnings = []
  const routes = []
  const codes = new Map()
  let tokenCalls = 0
  let origin
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, origin)
    const json = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (url.pathname === '/.well-known/openid-configuration') return json({ issuer: origin,
      authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`,
      userinfo_endpoint: `${origin}/userinfo`, jwks_uri: `${origin}/jwks`, code_challenge_methods_supported: ['S256'],
    })
    if (url.pathname === '/authorize') {
      const code = String(codes.size + 1)
      codes.set(code, Object.fromEntries(url.searchParams))
      const target = new URL(url.searchParams.get('redirect_uri'))
      target.searchParams.set('state', url.searchParams.get('state'))
      target.searchParams.set('code', code)
      target.searchParams.set('iss', origin)
      res.writeHead(302, { location: target.toString() }); res.end(); return
    }
    if (url.pathname === '/token') {
      tokenCalls++
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = new URLSearchParams(Buffer.concat(chunks).toString())
      const authorize = codes.get(body.get('code'))
      const challenge = createHash('sha256').update(body.get('code_verifier')).digest('base64url')
      if (!authorize || authorize.code_challenge !== challenge || body.get('redirect_uri') !== authorize.redirect_uri) return json({ error: 'invalid_grant' }, 400)
      await options.beforeToken?.()
      const header = encoded({ alg: 'RS256', kid: 'test-key' })
      const payload = encoded({ iss: origin, aud: 'paste-test', sub: 'synthetic-user',
        nonce: options.wrongNonce ? 'wrong-nonce' : authorize.nonce,
        iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
      })
      const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url')
      return json({ access_token: '<ACCESS_TOKEN>', refresh_token: '<REFRESH_TOKEN>', token_type: 'Bearer', expires_in: 3600, id_token: `${header}.${payload}.${signature}` })
    }
    if (url.pathname === '/jwks') return json({ keys: [jwk] })
    if (url.pathname === '/userinfo') return json({ sub: 'synthetic-user', name: 'Synthetic user' })
    res.writeHead(404); res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => closed(server))
  origin = `http://127.0.0.1:${server.address().port}`
  const webPort = options.webPort ?? server.address().port + 1
  const rawProfile = { schemaVersion: 'dsh-oidc/v1alpha1', id: 'paste-test', displayName: 'Example organization', brand: {}, allowInsecureDevelopment: true,
    oidc: { issuer: origin, clientId: 'paste-test', scopes: ['openid', 'profile'] } }
  const profile = normalizeEnterpriseProfile(rawProfile)
  const ctx = {
    credentials: {
      resolve: async ref => records.has(ref) ? { value: records.get(ref) } : undefined,
      set: async (ref, value) => { await options.beforeStore?.(); records.set(ref, value) },
      unset: async ref => { records.delete(ref) },
    },
    effect: install => { const dispose = install(); effects.push(dispose); return dispose },
    logger: { warn: (...args) => warnings.push(args) },
    webServer: { host: '127.0.0.1', port: webPort, register: route => { routes.push(route); return () => {} } },
  }
  const backend = new PasteWebOidcBackend(ctx, new Map([[profile.id, profile]]), options.config ?? {}, { accountChanged: status => events.push(status) })
  t.after(() => backend.dispose())
  return { ctx, backend, profile, records, events, warnings, routes, origin, webPort, effects, tokenCalls: () => tokenCalls,
    callbackPath: '/oauth/callback',
    callbackBaseURL: `http://127.0.0.1:${webPort}`,
    /** begin 之后按桌面流程走一遍 IdP，返回用户要粘回终端的最终回调 URL。 */
    async authorization() {
      const begin = await backend.begin(profile.id)
      const auth = await fetch(begin.authorizationURL, { redirect: 'manual' })
      return { begin, callback: auth.headers.get('location') }
    },
    /** 模拟本机浏览器命中 web 回调路由。 */
    async webCallback(callbackURL, { method = 'GET', headers = {} } = {}) {
      const route = routes.find(candidate => candidate.path === '/oauth/callback')
      const url = new URL(callbackURL)
      const response = { status: 0, headers: {}, writeHead(status, sent) { this.status = status; this.headers = sent }, end() {} }
      await route.handler({ method, url: `${url.pathname}${url.search}`, headers: { host: `127.0.0.1:${webPort}`, ...headers } }, response)
      return response
    },
    /** 模拟 WebUI 的粘贴入口 POST /oauth/paste。 */
    async paste(payload, { method = 'POST', headers = {}, raw } = {}) {
      const route = routes.find(candidate => candidate.path === '/oauth/paste')
      const body = raw ?? JSON.stringify(payload)
      const response = { status: 0, headers: {}, body: '', writeHead(status, sent) { this.status = status; this.headers = sent }, end(chunk) { this.body = chunk ?? '' } }
      await route.handler({
        method,
        headers: { host: `127.0.0.1:${webPort}`, 'content-type': 'application/json', ...headers },
        async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
      }, response)
      return { status: response.status, headers: response.headers, body: response.body ? JSON.parse(response.body) : null }
    },
  }
}
