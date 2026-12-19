// CLI 调 Host 远程方法的协议（P0 核定，§7.6）：
// 1. `GET /connect?token=<进程 token>&interactions=none` → 302 + 签名 cookie（host-authentication-token）；
// 2. `POST /api/<namespace>/<method>`，正文 `{type:'client-request', rpcId, method, payload:{args}}`，
//    响应 `{type:'server-response', rpcId, result:{ok, value|error}}`（client-connection 的 /api 通道 + typert gateway）。
//
// 走 node:http / node:https 而不是 fetch：TLS 模式下要按配置信任证书（ca），IPv6 监听地址也要能连。
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import net from 'node:net'

const failure = (code, message) => Object.assign(new Error(message), { code })

/**
 * 发一个请求并读完响应体（不跟随重定向）。
 * @param {string} url
 * @param {{method?: string, headers?: Record<string, string>, body?: string, ca?: string|string[], timeoutMs?: number}} [options]
 * @returns {Promise<{status: number, setCookie: string[], text: string}>}
 */
export function requestOnce(url, options = {}) {
  const target = new URL(url)
  const secure = target.protocol === 'https:'
  const { method = 'GET', headers = {}, body, ca, timeoutMs = 20_000 } = options
  return new Promise((resolve, reject) => {
    const requestOptions = { method, headers: { ...headers } }
    if (body !== undefined) requestOptions.headers['content-length'] = String(Buffer.byteLength(body))
    if (secure && ca !== undefined) requestOptions.ca = ca
    // SNI 只给域名；IP 地址（IPv4、IPv6）不能放进 servername。URL 的 hostname 对 IPv6 带方括号，先去掉再判断。
    const hostname = target.hostname.startsWith('[') && target.hostname.endsWith(']') ? target.hostname.slice(1, -1) : target.hostname
    if (secure && !net.isIP(hostname)) requestOptions.servername = hostname
    const request = (secure ? httpsRequest : httpRequest)(target, requestOptions, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, setCookie: response.headers['set-cookie'] ?? [], text: Buffer.concat(chunks).toString('utf8') }))
      response.on('error', reject)
    })
    request.setTimeout(timeoutMs, () => { request.destroy(failure('rpc-timeout', `${method} ${target.origin}${target.pathname} 超时`)) })
    request.on('error', reject)
    if (body !== undefined) request.write(body)
    request.end()
  })
}

/**
 * 用进程 token 换一张 API cookie。
 * @param {{baseURL: string, token: string, ca?: string|string[], requestImpl?: typeof requestOnce}} options
 */
export async function openSession({ baseURL, token, ca, requestImpl = requestOnce }) {
  if (typeof token !== 'string' || token.length === 0) throw failure('no-token', '状态文件里没有启动 token；用 tokenworks restart 重新启动')
  const url = new URL('/connect', baseURL)
  url.searchParams.set('token', token)
  url.searchParams.set('interactions', 'none')
  const response = await requestImpl(url.href, { ca, timeoutMs: 20_000 })
  if (response.status !== 302) throw failure('connect-refused', `Host 拒绝了连接（HTTP ${response.status}）`)
  const cookie = response.setCookie.map(value => value.split(';', 1)[0]).filter(Boolean).join('; ')
  if (cookie.length === 0) throw failure('connect-refused', 'Host 没有签发连接凭据')
  return { baseURL: new URL(baseURL).origin, cookie, ca, requestImpl }
}

/**
 * 调一个远程方法。
 * @param {{baseURL: string, cookie: string, ca?: string|string[], requestImpl?: typeof requestOnce}} session
 * @param {string} endpoint `<namespace>/<method>`
 * @param {Record<string, unknown>} [args] 具名参数，名字与插件的 typert 描述一致
 * @param {{timeoutMs?: number}} [options]
 */
export async function call(session, endpoint, args = {}, { timeoutMs = 120_000 } = {}) {
  const rpcId = randomUUID()
  const response = await session.requestImpl(new URL(`/api/${endpoint}`, session.baseURL).href, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: session.cookie },
    body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
    ca: session.ca,
    timeoutMs,
  })
  if (response.status < 200 || response.status >= 300) throw failure('rpc-transport', `${endpoint} 失败：HTTP ${response.status}`)
  let body
  try { body = JSON.parse(response.text) } catch { throw failure('rpc-transport', `${endpoint} 的响应不是 JSON`) }
  if (body?.type !== 'server-response' || body.rpcId !== rpcId) throw failure('rpc-transport', `${endpoint} 的响应无法对应到这次调用`)
  if (body.result?.ok !== true) {
    throw failure(body.result?.error?.code ?? 'rpc-failed', body.result?.error?.message ?? `${endpoint} 失败`)
  }
  return body.result.value
}

/**
 * 健康检查：带 token 换 cookie，再取一次首页；两步都成功才算 Web 界面可用。
 * @returns {Promise<boolean>}
 */
export async function probeIndex({ baseURL, token, ca, requestImpl = requestOnce }) {
  try {
    const exchange = await requestImpl(new URL(`/?token=${encodeURIComponent(token)}`, baseURL).href, { ca, timeoutMs: 20_000 })
    if (exchange.status !== 303) return false
    const cookie = exchange.setCookie.map(value => value.split(';', 1)[0]).filter(Boolean).join('; ')
    if (cookie.length === 0) return false
    const index = await requestImpl(new URL('/', baseURL).href, { headers: { cookie }, ca, timeoutMs: 20_000 })
    return index.status === 200
  } catch { return false }
}
