// CLI 调 Host 远程方法的协议（P0 核定，§7.6）：
// 1. `GET /connect?token=<进程 token>&interactions=none` → 302 + 签名 cookie（host-authentication-token）；
// 2. `POST /api/<namespace>/<method>`，正文 `{type:'client-request', rpcId, method, payload:{args}}`，
//    响应 `{type:'server-response', rpcId, result:{ok, value|error}}`（client-connection 的 /api 通道 + typert gateway）。
// 全部走 loopback，不经过任何代理。
import { randomUUID } from 'node:crypto'

const failure = (code, message) => Object.assign(new Error(message), { code })

/**
 * 用进程 token 换一张 API cookie。
 * @param {{baseURL: string, token: string, fetchImpl?: typeof fetch}} options
 */
export async function openSession({ baseURL, token, fetchImpl = fetch }) {
  if (typeof token !== 'string' || token.length === 0) throw failure('no-token', '状态文件里没有启动 token；用 tokenworks restart 重新启动')
  const url = new URL('/connect', baseURL)
  url.searchParams.set('token', token)
  url.searchParams.set('interactions', 'none')
  const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) })
  if (response.status !== 302) throw failure('connect-refused', `Host 拒绝了连接（HTTP ${response.status}）`)
  const cookies = response.headers.getSetCookie?.() ?? []
  const cookie = cookies.map(value => value.split(';', 1)[0]).filter(Boolean).join('; ')
  if (cookie.length === 0) throw failure('connect-refused', 'Host 没有签发连接凭据')
  await response.body?.cancel().catch(() => {})
  return { baseURL: new URL(baseURL).origin, cookie, fetchImpl }
}

/**
 * 调一个远程方法。
 * @param {{baseURL: string, cookie: string, fetchImpl?: typeof fetch}} session
 * @param {string} endpoint `<namespace>/<method>`
 * @param {Record<string, unknown>} [args] 具名参数，名字与插件的 typert 描述一致
 */
export async function call(session, endpoint, args = {}) {
  const rpcId = randomUUID()
  const url = new URL(`/api/${endpoint}`, session.baseURL)
  const response = await session.fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: session.cookie },
    body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw failure('rpc-transport', `${endpoint} 失败：HTTP ${response.status}`)
  }
  const body = await response.json()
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
export async function probeIndex({ baseURL, token, fetchImpl = fetch }) {
  try {
    const exchange = await fetchImpl(new URL(`/?token=${encodeURIComponent(token)}`, baseURL), { redirect: 'manual', signal: AbortSignal.timeout(20_000) })
    if (exchange.status !== 303) { await exchange.body?.cancel().catch(() => {}); return false }
    const cookie = (exchange.headers.getSetCookie?.() ?? []).map(value => value.split(';', 1)[0]).filter(Boolean).join('; ')
    await exchange.body?.cancel().catch(() => {})
    if (cookie.length === 0) return false
    const index = await fetchImpl(new URL('/', baseURL), { headers: { cookie }, redirect: 'manual', signal: AbortSignal.timeout(20_000) })
    await index.body?.cancel().catch(() => {})
    return index.status === 200
  } catch { return false }
}
