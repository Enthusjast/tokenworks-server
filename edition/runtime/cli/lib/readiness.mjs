// readiness handshake（§7.3）。
//
// 启动行只说明 Host 打印了地址；这里确认它真的能完成认证请求与基本 RPC，然后监督进程才写「就绪」：
// 1. 启动地址的协议、主机、端口与监听地址（或反代对外的 publicUrl）一致，带进程 token；
// 2. 用 token 连得上（/connect 换到 cookie）；
// 3. 轻量健康 RPC（tokenworksUpdates/status）成功——它顺带说明学校签名配置是否已加载；
// 4. 带 token 取 Web 首页成功；
// 5. oidcAccounts 的 backend 已经 ready（有 profile，status 调得通——它会等 backend 就绪）。
//
// 之后的请求一律打到监听地址：反代对外的 origin 只用来认启动行，健康检查不走代理。
//
// 学校配置没下发（configuration 为 false）时仍然算就绪：没有它 Web 界面起不来，用户没法在界面里下载或导入配置。
// 认证能不能完成由 configuration 这一项如实报告，start 会提示。
import { call, openSession, probeIndex } from './host-client.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 这些错误说明配置或环境本身不对（没有 WebServer、回调 origin 不被支持），再等也不会变好：
 * 直接判失败，不在超时前空转。
 */
const TERMINAL_OIDC_CODES = new Set(['oidc_backend_unavailable', 'oidc_web_host_unsupported', 'oidc_public_base_url_invalid'])

/**
 * @param {{baseURL: string, launchURL: string, advertisedOrigin?: string, token?: string, ca?: string|string[], timeoutMs?: number, intervalMs?: number,
 *   requestImpl?: Function, sleepImpl?: (ms: number) => Promise<void>, signal?: AbortSignal, log?: (line: string) => void}} options
 * @returns {Promise<{ok: boolean, checks: {http: boolean, rpc: boolean, oidc: boolean, configuration: boolean}, failures: string[]}>}
 */
export async function runReadiness({ baseURL, launchURL, advertisedOrigin, token, ca, timeoutMs = 60_000, intervalMs = 500, requestImpl, sleepImpl = sleep, signal, log = () => {} }) {
  const checks = { http: false, rpc: false, oidc: false, configuration: false }
  const failures = []

  let url
  try { url = new URL(launchURL) } catch { return { ok: false, checks, failures: ['启动行里的地址不是合法 URL'] } }
  const base = new URL(baseURL)
  if (base.protocol !== 'http:' && base.protocol !== 'https:') failures.push(`监听地址 ${base.origin} 不是 http(s)`)
  if (url.origin !== base.origin && url.origin !== advertisedOrigin) failures.push(`启动地址 ${url.origin} 既不是监听地址 ${base.origin} 也不是对外地址`)
  const secret = token ?? url.searchParams.get('token') ?? undefined
  if (typeof secret !== 'string' || secret.length === 0) failures.push('启动地址里没有进程 token')
  if (failures.length > 0) return { ok: false, checks, failures }

  const deadline = Date.now() + timeoutMs
  // Host 退出时监督进程会中止（signal）：再等下去没有意义。
  const giveUp = () => Date.now() >= deadline || signal?.aborted === true
  const pause = () => (signal === undefined
    ? sleepImpl(intervalMs)
    : Promise.race([sleepImpl(intervalMs), new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }) })]))
  let last = '还没有连上'
  for (;;) {
    // 上一轮等待期间 Host 退出了：不必再试。
    if (signal?.aborted === true) break
    let session
    try {
      session = await openSession({ baseURL, token: secret, ca, requestImpl })
    } catch (error) {
      last = `连接：${error?.message ?? error}`
      if (giveUp()) break
      log(`等待就绪（${last}）`)
      await pause()
      continue
    }
    try {
      const status = await call(session, 'tokenworksUpdates/status', {}, { timeoutMs: 15_000 })
      checks.rpc = true
      checks.configuration = status?.active === true
    } catch (error) {
      last = `健康 RPC：${error?.message ?? error}`
      if (giveUp()) break
      log(`等待就绪（${last}）`)
      await pause()
      continue
    }
    checks.http = await probeIndex({ baseURL, token: secret, ca, requestImpl })
    if (!checks.http) last = 'Web 首页：带 token 取不到'
    try {
      // configuration 只读已加载的 profile；status 才会等 backend 就绪（callBackend 先 await backendReady）。
      const configuration = await call(session, 'oidcAccounts/configuration', {}, { timeoutMs: 15_000 })
      const profiles = Array.isArray(configuration?.profiles) ? configuration.profiles : []
      if (profiles.length === 0) throw new Error('没有学校登录 profile')
      await call(session, 'oidcAccounts/status', { profileID: profiles[0].id }, { timeoutMs: 15_000 })
      checks.oidc = true
    } catch (error) {
      checks.oidc = false
      last = `学校登录 backend：${error?.message ?? error}`
      if (TERMINAL_OIDC_CODES.has(error?.code)) {
        failures.push(last)
        return { ok: false, checks, failures }
      }
    }
    if (checks.http && checks.rpc && checks.oidc) return { ok: true, checks, failures: [] }
    if (giveUp()) break
    log(`等待就绪（${last}）`)
    await pause()
  }
  if (signal?.aborted === true) failures.push('Host 在就绪之前退出了')
  for (const [name, passed] of Object.entries(checks)) if (!passed) failures.push(`${name} 未通过（${last}）`)
  return { ok: false, checks, failures }
}
