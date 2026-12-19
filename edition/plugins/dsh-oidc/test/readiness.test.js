// OIDC 后端就绪、callbackInfo、公开回调基址与 completeLogin 的 CLI-only 守卫。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import test from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import { WebServer } from '@deepseek-ai/dsh-host-webserver'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import OidcAccountService from '../src/host/index.js'
import { normalizeEnterpriseProfile } from '../src/host/profile.js'
import { callbackInfoResult } from '../src/host/typert-schemas.js'

const raw = JSON.parse(await readFile(new URL('../examples/identity-only.example.json', import.meta.url), 'utf8'))
const profile = normalizeEnterpriseProfile(raw)

async function host(t) {
  const records = new Map()
  class Credentials extends Service {
    constructor(ctx) { super(ctx, 'credentials') }
    resolve(ref) { return Promise.resolve(records.has(ref) ? { value: records.get(ref) } : undefined) }
    set(ref, value) { records.set(ref, value); return Promise.resolve() }
    unset(ref) { records.delete(ref); return Promise.resolve() }
  }
  const ctx = new Context()
  const fibers = []
  t.after(async () => { for (const fiber of fibers.reverse()) await fiber.dispose() })
  fibers.push(await ctx.plugin(Credentials), await ctx.plugin(LlmRuntime))
  return { ctx, fibers, records }
}

/** 构造失败用的假 WebServer：register 直接抛错。 */
class BrokenWebServer extends Service {
  constructor(ctx) { super(ctx, 'webServer') }
  get host() { return '127.0.0.1' }
  get port() { return 3080 }
  register() { throw new Error('route table is broken') }
}

/** 绑定到具体地址的假 WebServer：真实组件拒绝通配地址，公开基址的用例只需要这几个字段。 */
class FakeWebServer extends Service {
  constructor(ctx, config = {}) {
    super(ctx, 'webServer')
    this.host = config.host ?? '127.0.0.1'
    this.port = config.port ?? 3080
    this.protocol = config.protocol ?? 'http:'
    this.routes = []
  }
  register(route) { this.routes.push(route); return () => { this.routes = this.routes.filter(candidate => candidate !== route) } }
}

const rejectsWith = async (promise, code) => {
  await assert.rejects(promise, error => { assert.equal(error.code, code); return true })
}

test('WebServer 迟迟不注入时调用方立刻拿到 oidc_backend_unavailable，而不是干等 RPC 超时', async t => {
  const { ctx, fibers } = await host(t)
  fibers.push(await ctx.plugin(OidcAccountService, { backend: 'web', allowEmptyProfiles: true, web: { paste: true }, backendReadyTimeoutMs: 60 }))
  const started = Date.now()
  await rejectsWith(ctx.oidcAccounts.begin(profile.id), 'oidc_backend_unavailable')
  await rejectsWith(ctx.oidcAccounts.status(profile.id), 'oidc_backend_unavailable')
  await rejectsWith(ctx.oidcAccounts.callbackInfo(), 'oidc_backend_unavailable')
  assert.ok(Date.now() - started < 5000, 'readiness must fail fast')
})

test('后端构造失败时拒绝并保留原始错误码；未知错误包成 oidc_backend_unavailable 且保留 cause', async t => {
  const { ctx, fibers } = await host(t)
  const broken = await ctx.plugin(BrokenWebServer)
  fibers.push(await ctx.plugin(OidcAccountService, { backend: 'web', allowEmptyProfiles: true, web: { paste: true }, backendReadyTimeoutMs: 1000 }))
  await assert.rejects(ctx.oidcAccounts.status(profile.id), error => {
    assert.equal(error.code, 'oidc_backend_unavailable')
    assert.equal(error.cause?.message, 'route table is broken')
    return true
  })
  await broken.dispose()

  // 配置错误保留自己的 code，CLI 才能给出对应的提示。
  const invalid = await host(t)
  invalid.fibers.push(await invalid.ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }))
  invalid.fibers.push(await invalid.ctx.plugin(OidcAccountService, { backend: 'web', allowEmptyProfiles: true, backendReadyTimeoutMs: 1000, web: { paste: true, publicBaseURL: 'http://dsh.example.edu' } }))
  await rejectsWith(invalid.ctx.oidcAccounts.status(profile.id), 'oidc_public_base_url_invalid')
})

test('超时之后才注入成功，后续调用照常可用', async t => {
  const { ctx, fibers } = await host(t)
  fibers.push(await ctx.plugin(OidcAccountService, { backend: 'web', profile: raw, web: { paste: true }, backendReadyTimeoutMs: 50 }))
  await rejectsWith(ctx.oidcAccounts.status(profile.id), 'oidc_backend_unavailable')
  fibers.push(await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }))
  const status = await ctx.oidcAccounts.status(profile.id)
  assert.equal(status.profileID, profile.id)
  const info = await ctx.oidcAccounts.callbackInfo()
  assert.equal(info.backend, 'web')
  assert.equal(info.paste, true)
})

test('callbackInfo 报告 Web 粘贴后端与桌面后端的回调入口', async t => {
  const web = await host(t)
  web.fibers.push(await web.ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }))
  web.fibers.push(await web.ctx.plugin(OidcAccountService, { backend: 'web', profile: raw, web: { paste: true } }))
  const info = await web.ctx.oidcAccounts.callbackInfo()
  assert.equal(callbackInfoResult.schema.safeParse(info).success, true)
  assert.equal(info.backend, 'web')
  assert.equal(info.paste, true)
  assert.equal(info.callbackPath, '/oauth/callback')
  assert.equal(info.callbackBaseURL, `http://127.0.0.1:${web.ctx.get('webServer').port}`)
  assert.equal(info.redirectURI, `${info.callbackBaseURL}/oauth/callback`)
  assert.equal(info.webHost, '127.0.0.1')
  assert.equal(info.webPort, web.ctx.get('webServer').port)
  assert.equal(info.protocol, 'http:')
  assert.equal(info.publicBaseURL, null)

  const publicHost = await host(t)
  publicHost.fibers.push(await publicHost.ctx.plugin(FakeWebServer, { host: '0.0.0.0', port: 8443, protocol: 'https:' }))
  publicHost.fibers.push(await publicHost.ctx.plugin(OidcAccountService, { backend: 'web', profile: raw, web: { paste: true, publicBaseURL: 'https://dsh.example.edu' } }))
  const publicInfo = await publicHost.ctx.oidcAccounts.callbackInfo()
  assert.equal(callbackInfoResult.schema.safeParse(publicInfo).success, true)
  assert.equal(publicInfo.callbackBaseURL, 'https://dsh.example.edu')
  assert.equal(publicInfo.redirectURI, 'https://dsh.example.edu/oauth/callback')
  assert.equal(publicInfo.publicBaseURL, 'https://dsh.example.edu')
  assert.equal(publicInfo.webHost, '0.0.0.0')
  assert.equal(publicInfo.webPort, 8443)
  assert.equal(publicInfo.protocol, 'https:')

  const desktop = await host(t)
  desktop.fibers.push(await desktop.ctx.plugin(OidcAccountService, { backend: 'desktop', allowEmptyProfiles: true }))
  const desktopInfo = await desktop.ctx.oidcAccounts.callbackInfo()
  assert.equal(callbackInfoResult.schema.safeParse(desktopInfo).success, true)
  assert.deepEqual(desktopInfo, {
    backend: 'desktop', paste: false, callbackBaseURL: '', callbackPath: '/oauth/callback', redirectURI: '',
    webHost: null, webPort: null, protocol: null, publicBaseURL: null,
  })
})

test('completeLogin 只给 CLI：浏览器请求在 webserver/request 阶段被拦下，不进网关', async t => {
  const { ctx, fibers } = await host(t)
  fibers.push(await ctx.plugin(OidcAccountService, { backend: 'desktop', allowEmptyProfiles: true }))
  let backendCalls = 0
  const original = ctx.oidcAccounts.completeLogin.bind(ctx.oidcAccounts)
  ctx.oidcAccounts.completeLogin = (...args) => { backendCalls++; return original(...args) }
  const dispatch = async request => {
    const response = { status: 0, headers: {}, body: '', writeHead(status, sent) { this.status = status; this.headers = sent }, end(chunk) { this.body = chunk ?? '' } }
    let nextCalled = false
    await ctx.waterfall(ctx, 'webserver/request', request, response, async () => { nextCalled = true })
    return { response, nextCalled }
  }
  const base = { method: 'POST', url: '/api/oidcAccounts/completeLogin', headers: { host: '127.0.0.1:3080', 'content-type': 'application/json' } }

  for (const headers of [{ origin: 'https://dsh.example.edu' }, { 'sec-fetch-mode': 'cors' }, { origin: 'https://dsh.example.edu', 'sec-fetch-site': 'same-origin' }]) {
    const { response, nextCalled } = await dispatch({ ...base, headers: { ...base.headers, ...headers } })
    assert.equal(nextCalled, false)
    assert.equal(response.status, 403)
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.deepEqual(JSON.parse(response.body), { ok: false, error: { code: 'oidc_cli_only', message: 'completeLogin 只能由命令行调用' } })
  }
  assert.equal(backendCalls, 0)

  // CLI 没有 origin 和 sec-fetch-*：原样放行。
  const cli = await dispatch(base)
  assert.equal(cli.nextCalled, true)
  assert.equal(cli.response.status, 0)
  // 其他路径、其他方法不受影响。
  assert.equal((await dispatch({ ...base, url: '/api/oidcAccounts/status', headers: { ...base.headers, origin: 'https://dsh.example.edu' } })).nextCalled, true)
  assert.equal((await dispatch({ ...base, method: 'GET', headers: { ...base.headers, origin: 'https://dsh.example.edu' } })).nextCalled, true)
  assert.equal((await dispatch({ ...base, url: '/api/oidcAccounts/completeLogin?x=1', headers: { ...base.headers, origin: 'https://dsh.example.edu' } })).nextCalled, false)
  assert.equal(backendCalls, 0)
})

test('真实 WebServer 上浏览器请求被拦下，粘贴入口只接受同源 POST', async t => {
  const { ctx, fibers } = await host(t)
  fibers.push(await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }))
  fibers.push(await ctx.plugin(OidcAccountService, { backend: 'web', profile: raw, web: { paste: true } }))
  const port = ctx.get('webServer').port
  const origin = `http://127.0.0.1:${port}`
  const post = (path, headers, body = '{}') => fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
  // CLI 走 node:http（edition/runtime/cli/lib/host-client.mjs）：没有 origin，也没有 sec-fetch-*。
  const cliPost = (path, body = '{}') => new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json' } }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    request.on('error', reject)
    request.end(body)
  })

  const browser = await post('/api/oidcAccounts/completeLogin', { origin })
  assert.equal(browser.status, 403)
  assert.equal(browser.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await browser.json(), { ok: false, error: { code: 'oidc_cli_only', message: 'completeLogin 只能由命令行调用' } })
  // CLI 没有 origin：守卫放行，交给网关（这里没有装网关，所以落到别的状态码）。
  const cli = await cliPost('/api/oidcAccounts/completeLogin')
  assert.notEqual(cli.status, 403)
  assert.equal(cli.body.includes('oidc_cli_only'), false)

  const foreign = await post('/oauth/paste', { origin: 'https://evil.example' }, JSON.stringify({ loginID: 'x', callbackURL: 'y' }))
  assert.equal(foreign.status, 403)
  assert.equal((await foreign.json()).error.code, 'oidc_callback_origin_mismatch')
  const wrongMethod = await fetch(`${origin}/oauth/paste`)
  assert.equal(wrongMethod.status, 405)
  const unknownLogin = await post('/oauth/paste', {}, JSON.stringify({ loginID: 'x'.repeat(32), callbackURL: 'y' }))
  assert.equal(unknownLogin.status, 400)
  assert.equal((await unknownLogin.json()).error.code, 'oidc_login_unknown')
})

test('没有 WebServer 时注册守卫无害，卸载后监听随之消失', async t => {
  const { ctx, fibers } = await host(t)
  const service = await ctx.plugin(OidcAccountService, { backend: 'desktop', allowEmptyProfiles: true })
  const response = { status: 0, headers: {}, body: '', writeHead(status, sent) { this.status = status; this.headers = sent }, end(chunk) { this.body = chunk ?? '' } }
  const request = { method: 'POST', url: '/api/oidcAccounts/completeLogin', headers: { host: '127.0.0.1:3080', origin: 'https://dsh.example.edu' } }
  await ctx.waterfall(ctx, 'webserver/request', request, response, async () => {})
  assert.equal(response.status, 403)
  await service.dispose()
  const after = { status: 0, headers: {}, body: '', writeHead(status, sent) { this.status = status; this.headers = sent }, end(chunk) { this.body = chunk ?? '' } }
  let nextCalled = false
  await ctx.waterfall(ctx, 'webserver/request', request, after, async () => { nextCalled = true })
  assert.equal(nextCalled, true)
  assert.equal(after.status, 0)
})
