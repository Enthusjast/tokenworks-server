// proxy-check（§10.3）：自备反向代理之后，Host 的 HTTP/WebSocket 表面是否还成立。
// 每一项都是对目标地址发一次真实请求：Host 头、Origin、WebSocket upgrade、Cookie、转发头、TLS，
// 外加问一次 Host 学校登录的回调地址（它必须和用户浏览器能到的对外地址一致）。
import { randomBytes, randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { readConfig, trustedCa } from '../config.mjs'
import { EXIT, failure } from '../errors.mjs'
import { call, requestOnce } from '../host-client.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { hostSession } from '../session.mjs'
import { runningState } from '../state.mjs'

const LOOPBACK = host => host === '127.0.0.1' || host === '::1' || host === 'localhost'
const FOREIGN = 'tokenworks-proxy-check.invalid'

/** WebSocket upgrade：返回 101、HTTP 状态码，或 0（连不上）。 */
function upgradeProbe(url, { headers, ca, timeoutMs = 10_000 }) {
  const target = new URL(url)
  const secure = target.protocol === 'https:'
  return new Promise(resolve => {
    const request = (secure ? httpsRequest : httpRequest)(target, {
      method: 'GET',
      headers: {
        connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'), ...headers,
      },
      ...(secure && ca !== undefined ? { ca } : {}),
    })
    request.setTimeout(timeoutMs, () => { request.destroy(); resolve(0) })
    request.on('upgrade', (response, socket) => { socket.destroy(); resolve(response.statusCode ?? 0) })
    request.on('response', response => { response.resume(); resolve(response.statusCode ?? 0) })
    request.on('error', () => resolve(0))
    request.end()
  })
}

/** 取对端证书（不因不受信任而拒绝：信不信任是结果里的一项，不是能不能检查的前提）。 */
function certificate(url, { ca, timeoutMs = 10_000 }) {
  const target = new URL(url)
  return new Promise(resolve => {
    const socket = tls.connect({
      host: target.hostname, port: Number(target.port || 443),
      servername: net.isIP(target.hostname) === 0 ? target.hostname : undefined,
      ca, rejectUnauthorized: false, timeout: timeoutMs,
    }, () => {
      const peer = socket.getPeerCertificate()
      const result = { ok: true, peer, authorized: socket.authorized, authorizationError: socket.authorizationError }
      socket.end()
      resolve(result)
    })
    socket.on('error', error => resolve({ ok: false, error }))
    socket.on('timeout', () => { socket.destroy(); resolve({ ok: false, error: new Error('连接超时') }) })
  })
}

/**
 * @param {{layout: object, config: object, state: object, target: URL, ca?: string, token: string}} input
 * @returns {Promise<{id: string, label: string, ok: boolean, level: 'ok'|'warn'|'fail', detail: string}[]>}
 */
export async function runProxyChecks({ layout, config, state, target, ca, token }) {
  const checks = []
  const check = (id, label, ok, detail, level = 'fail') => {
    checks.push({ id, label, ok, level: ok ? (level === 'warn' ? 'warn' : 'ok') : 'fail', detail })
    return ok
  }
  const request = async (path, headers = {}, extra = {}) => {
    try { return await requestOnce(new URL(path, target).href, { ca, headers, timeoutMs: 15_000, ...extra }) }
    catch (error) { return { status: 0, setCookie: [], text: '', error } }
  }
  const loopback = LOOPBACK(target.hostname)
  const secure = target.protocol === 'https:'

  // 对外地址：连不上就到此为止，后面的项都无从谈起。
  const index = await request('/')
  if (index.status === 0) {
    check('public-url', '对外地址', false, `连不上 ${target.origin}：${index.error?.message ?? '未知错误'}`)
    return checks
  }
  if (secure) check('public-url', '对外地址', true, `${target.origin}（TLS）`)
  else if (loopback) check('public-url', '对外地址', true, `${target.origin}（本机回环，不加密）`)
  else check('public-url', '对外地址', false, `${target.origin} 是明文 HTTP 且不是本机回环：登录凭据和对话会暴露给网络上的人`)

  // Host 头：对外地址要通过，陌生 Host 要被拒。
  check('host-header', 'Host 头', index.status !== 403, index.status === 403
    ? `${target.host} 被拒绝（403）：反代没有把 Host 头改成对外地址，或它不在 trustedHosts 里`
    : `Host: ${target.host} 通过（HTTP ${index.status}）`)
  const foreign = await request('/', { host: FOREIGN })
  check('host-header-foreign', '陌生 Host 头', foreign.status === 403, foreign.status === 403
    ? '被拒绝（403）' : `Host: ${FOREIGN} 得到了 ${foreign.status === 0 ? '连接错误' : `HTTP ${foreign.status}`}，应为 403`)
  const trusted = loopback || config.trustedHosts.some(entry => entry === target.host || entry === target.hostname)
  check('trusted-host', '受信主机', true, trusted
    ? `${target.host} 在 trustedHosts 里（或本机回环）`
    : `${target.host} 不在 trustedHosts 里，只是按监听地址放行；建议把它加进 trustedHosts，免得换监听地址后被拒`, trusted ? 'ok' : 'warn')

  // 连接凭据：Cookie 属性、Origin、WebSocket upgrade 都要它。
  const connect = await request(`/connect?token=${encodeURIComponent(token)}&interactions=none`)
  if (connect.status !== 302) {
    const why = `${connect.status === 0 ? '连接错误' : `HTTP ${connect.status}`}${connect.error ? `（${connect.error.message}）` : ''}`
    check('cookie', 'Cookie', false, `/connect 得到 ${why}，应为 302`)
    check('origin', 'Origin', false, '没有连接凭据，跳过')
    check('websocket', 'WebSocket upgrade', false, '没有连接凭据，跳过')
  } else {
    const cookies = connect.setCookie
    const session = cookies.map(value => value.split(';', 1)[0]).join('; ')
    const attributes = cookies.join('; ').toLowerCase()
    const pathOk = /(^|;\s*)path=\//.test(attributes)
    const httpOnly = attributes.includes('httponly')
    const sameSite = /samesite=strict/.test(attributes)
    const hasSecure = cookies.some(value => /;\s*secure/i.test(value))
    check('cookie', 'Cookie', pathOk && httpOnly && sameSite,
      `Path=${pathOk ? '/' : '不是 /'}，HttpOnly ${httpOnly ? '有' : '无'}，SameSite=Strict ${sameSite ? '有' : '无'}，Secure ${hasSecure ? '有' : '无'}`)
    if (secure && !hasSecure) {
      check('cookie-secure', 'Cookie Secure', true, 'TLS 在反向代理终止：Host 发出的 Cookie 没有 Secure，代理到 Host 这一段是明文；浏览器经 https 仍会带上它，但这一段要限制在本机或可信网络', 'warn')
    }

    const rpc = origin => request('/api/tokenworksUpdates/status', {
      'content-type': 'application/json', cookie: session, ...(origin === null ? {} : { origin }),
    }, {
      method: 'POST',
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: 'tokenworksUpdates/status', payload: { args: {} } }),
    })
    const same = await rpc(target.origin)
    const cross = await rpc(`https://${FOREIGN}`)
    check('origin', 'Origin', same.status >= 200 && same.status < 300 && cross.status === 403,
      `同源 ${target.origin} → ${same.status === 0 ? '连接错误' : `HTTP ${same.status}`}；跨站 → ${cross.status === 0 ? '连接错误' : `HTTP ${cross.status}`}（应为 403）`)

    const upgrade = await upgradeProbe(new URL('/api/remote.mux', target).href, { headers: { cookie: session, origin: target.origin }, ca })
    check('websocket', 'WebSocket upgrade', upgrade === 101, upgrade === 101
      ? '/api/remote.mux 升级成功（101）'
      : `/api/remote.mux 得到 ${upgrade === 0 ? '连接错误' : `HTTP ${upgrade}`}，应为 101：反代要原样转发 Upgrade/Connection 头并放行 WebSocket`)
  }

  // 转发头：Host 不读 X-Forwarded-*；带与不带应当一个样，反代不能指望它据此改 Cookie 或跳转地址。
  const forwarded = await request('/', { 'x-forwarded-proto': 'https', 'x-forwarded-host': FOREIGN, 'x-forwarded-for': '203.0.113.9' })
  check('forwarded-headers', '转发头', forwarded.status === index.status,
    `带 X-Forwarded-Proto/Host/For 得到 ${forwarded.status === 0 ? '连接错误' : `HTTP ${forwarded.status}`}（不带时 ${index.status}）：Host 不读这些头，反代必须自己覆盖 Host 头`)

  // TLS 证书：有效期、名字、受不受信任。
  if (secure) {
    const result = await certificate(target, { ca })
    if (!result.ok) check('tls', 'TLS 证书', false, `握手失败：${result.error?.message ?? result.error}`)
    else {
      const peer = result.peer
      const now = Date.now()
      const from = Date.parse(peer.valid_from)
      const to = Date.parse(peer.valid_to)
      const names = (peer.subjectaltname ?? '').split(',').map(part => part.trim())
      const matched = names.some(entry => entry === `DNS:${target.hostname}` || entry === `IP Address:${target.hostname}`
        || (entry.startsWith('DNS:*.') && target.hostname.endsWith(entry.slice(5))))
      const valid = Number.isFinite(from) && Number.isFinite(to) && from <= now && now < to
      check('tls', 'TLS 证书', valid && matched,
        `${peer.subject?.CN ?? '证书'}，有效期 ${peer.valid_from} – ${peer.valid_to}${matched ? '' : `，名字里没有 ${target.hostname}`}`
        + (result.authorized ? '' : `（${result.authorizationError ?? '不受信任'}：客户端要装它的 CA，或在配置里写 tls.ca）`),
        result.authorized ? 'ok' : 'warn')
    }
  } else check('tls', 'TLS', true, loopback ? '本机回环，没有 TLS' : '明文 HTTP（见「对外地址」）')

  // 学校登录回调地址：走监听地址直接问 Host，不经反代。
  try {
    const { session: direct } = await hostSession(layout)
    const info = await call(direct, 'oidcAccounts/callbackInfo', {}, { timeoutMs: 15_000 })
    const expected = new URL(config.publicUrl ?? state.baseURL).origin
    const actual = new URL(info.redirectURI).origin
    check('oidc-redirect-uri', '学校登录回调地址', actual === expected,
      `${info.redirectURI}${actual === expected ? '' : `，应为 ${expected}/oauth/callback：认证完成后浏览器跳到这里，对不上就登录不了`}`)
  } catch (error) {
    check('oidc-redirect-uri', '学校登录回调地址', false, `问不到 Host：${error?.message ?? error}`)
  }
  return checks
}

/** 退出码：0 全部通过（提示不算）；1 有检查没通过；2 没在运行。 */
export async function proxyCheck(args) {
  const options = parseMachineOptions(args, { strings: ['url'] })
  const layout = resolve()
  const config = await readConfig(layout)
  const { running, state } = await runningState(layout)
  if (!running) throw failure('not-running', '没有在运行；先 tokenworks start。')
  let target
  try { target = new URL(options.url ?? config.publicUrl ?? state.baseURL) }
  catch { throw failure('usage', `--url 不是合法的地址：${options.url}`) }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw failure('usage', '--url 必须是 http(s) 地址')
  const ca = await trustedCa(config)
  const token = new URL(state.launchURL).searchParams.get('token')
  const checks = await runProxyChecks({ layout, config, state, target, ca, token })
  const failed = checks.filter(check => !check.ok)
  if (options.json === true) {
    emitJson({ ok: failed.length === 0, target: target.origin, checks })
    return failed.length === 0 ? EXIT.ok : EXIT.failed
  }
  for (const check of checks) out(`${check.ok ? (check.level === 'warn' ? '!' : '✓') : '✗'} ${check.label}：${check.detail}`)
  return failed.length === 0 ? EXIT.ok : EXIT.failed
}
