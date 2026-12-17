// 命令共用的前置：安装是否完整、Host 是否在跑、怎么连上去。
import { stat } from 'node:fs/promises'
import { call, openSession } from './host-client.mjs'
import { requiredFiles } from './paths.mjs'
import { tokenOf } from './redact.mjs'
import { runningState } from './state.mjs'

export const failure = (code, message) => Object.assign(new Error(message), { code })

/** 安装目录必须完整，否则给出缺什么。 */
export async function requireInstalled(layout) {
  if (layout.versionRoot === null) throw failure('not-installed', `没有找到安装目录（${layout.current}）。先运行安装脚本。`)
  const missing = []
  for (const [label, file] of requiredFiles(layout)) {
    if (file === null) continue
    try { await stat(file) } catch { missing.push(`${label}（${file}）`) }
  }
  if (missing.length > 0) throw failure('not-installed', `安装不完整，缺少：${missing.join('、')}`)
}

/** 读状态；没在跑就抛 not-running。 */
export async function requireRunning(layout) {
  const { state, running } = await runningState(layout)
  if (!running) throw failure('not-running', '没有在运行；先执行 tokenworks start。')
  if (typeof state.baseURL !== 'string' || typeof state.launchURL !== 'string') {
    throw failure('not-ready', '状态文件里没有启动地址；用 tokenworks restart 重新启动。')
  }
  return state
}

/** 连上正在运行的 Host。 */
export async function hostSession(layout) {
  const state = await requireRunning(layout)
  const session = await openSession({ baseURL: state.baseURL, token: tokenOf(state.launchURL) })
  return { state, session }
}

/** 学校统一身份认证的 profile 编号：没指定就用配置里的第一个。 */
export async function profileId(session, requested) {
  if (typeof requested === 'string' && requested.length > 0) return requested
  const configuration = await call(session, 'oidcAccounts/configuration')
  const profiles = Array.isArray(configuration?.profiles) ? configuration.profiles : []
  if (profiles.length === 0) throw failure('no-profile', 'Host 里没有学校登录配置；检查签名配置是否已下发。')
  return profiles[0].id
}
