// health（§9.1）：对正在运行的 Host 做一遍就绪探测——连接、健康 RPC、Web 首页、学校登录 backend——外加账号状态。
// 只探一遍，不重试；要等它起来用 tokenworks start。
import { readConfig, trustedCa } from '../config.mjs'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { runReadiness } from '../readiness.mjs'
import { accountStatus } from '../session.mjs'
import { runningState } from '../state.mjs'

/** 退出码：0 健康；1 有检查没过；2 没在运行或还没就绪。 */
export async function health(args) {
  const options = parseMachineOptions(args)
  const layout = resolve()
  const { state, running } = await runningState(layout)
  if (!running) throw failure('not-running', '没有在运行；先执行 tokenworks start。')
  if ((state.phase ?? 'ready') !== 'ready' || typeof state.baseURL !== 'string' || typeof state.launchURL !== 'string') {
    throw failure('not-ready', `Host 还没有就绪（阶段：${state.phase ?? '未知'}）；用 tokenworks status 看详情。`)
  }
  const config = await readConfig(layout)
  const ca = await trustedCa(config)
  // 超时设成 0：一遍不过就算不过。
  const probe = await runReadiness({ baseURL: state.baseURL, launchURL: state.launchURL, ca, timeoutMs: 0, intervalMs: 0 })
  const account = await accountStatus(layout)
  if (options.json === true) {
    emitJson({
      ok: true,
      healthy: probe.ok,
      checks: probe.checks,
      failures: probe.failures,
      instance: {
        pid: state.pid, hostPid: state.hostPid, baseURL: state.baseURL, version: state.version,
        phase: state.phase ?? 'ready', startedAt: state.startedAt, readyAt: state.readyAt ?? null,
      },
      account,
    })
    return probe.ok ? EXIT.ok : EXIT.failed
  }
  out(probe.ok ? `健康：${state.baseURL}` : `不健康：${probe.failures.join('；')}`)
  for (const [name, passed] of Object.entries(probe.checks)) out(`  ${passed ? '✓' : '✗'} ${name}`)
  out(`  账号 ${account === null ? '未知' : account.state === 'connected' ? `已登录：${account.userName ?? account.profileId}` : '未登录'}`)
  return probe.ok ? EXIT.ok : EXIT.failed
}
