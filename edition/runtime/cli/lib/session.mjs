// 命令共用的前置：安装是否完整、Host 是否在跑、怎么连上去。
import { stat } from 'node:fs/promises'
import { readConfig, trustedCa } from './config.mjs'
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

/** 读状态；没在跑就抛 not-running，还没就绪就抛 not-ready。 */
export async function requireRunning(layout) {
  const { state, running } = await runningState(layout)
  if (!running) throw failure('not-running', '没有在运行；先执行 tokenworks start。')
  // 旧版本写的状态文件没有 phase：有启动地址就当它就绪。
  const phase = state.phase ?? 'ready'
  if (phase !== 'ready' || typeof state.baseURL !== 'string' || typeof state.launchURL !== 'string') {
    throw failure('not-ready', `Host 还没有就绪（阶段：${phase}）；用 tokenworks status 看详情。`)
  }
  return state
}

/** 连上正在运行的 Host。TLS 模式下按配置信任证书（默认就是 tls.cert 本身）。 */
export async function hostSession(layout) {
  const state = await requireRunning(layout)
  const config = await readConfig(layout)
  const ca = await trustedCa(config)
  const session = await openSession({ baseURL: state.baseURL, token: tokenOf(state.launchURL), ca })
  return { state, session }
}

/**
 * 学校账号的状态（只取身份，不取令牌）；连不上 Host 或还没有就绪时返回 null。
 * @returns {Promise<{state: string, profileId: string, userName: string|null, credentialReady: boolean}|null>}
 */
export async function accountStatus(layout) {
  try {
    const { session } = await hostSession(layout)
    const id = await profileId(session)
    const account = await call(session, 'oidcAccounts/status', { profileID: id })
    return {
      state: typeof account?.state === 'string' ? account.state : 'unknown',
      profileId: account?.profileID ?? id,
      userName: account?.userName ?? null,
      credentialReady: account?.credentialReady === true,
    }
  } catch { return null }
}

/** 学校统一身份认证的 profile 编号：没指定就用配置里的第一个。 */
export async function profileId(session, requested) {
  if (typeof requested === 'string' && requested.length > 0) return requested
  const configuration = await call(session, 'oidcAccounts/configuration')
  const profiles = Array.isArray(configuration?.profiles) ? configuration.profiles : []
  if (profiles.length === 0) throw failure('no-profile', 'Host 里没有学校登录配置；检查签名配置是否已下发。')
  return profiles[0].id
}
