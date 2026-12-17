// login / logout / whoami（§7）：学校统一身份认证的粘贴回调。
import { call } from '../host-client.mjs'
import { parseOptions } from '../options.mjs'
import { resolve } from '../paths.mjs'
import { readSecret } from '../prompt.mjs'
import { hostSession, profileId } from '../session.mjs'
import { runningState } from '../state.mjs'
import { start } from './lifecycle.mjs'

const out = line => process.stdout.write(`${line}\n`)
const err = line => process.stderr.write(`${line}\n`)

export async function login(args) {
  const options = parseOptions(args, { strings: ['profile'] })
  const layout = resolve()
  // 登录需要 Host 在运行；没在跑就先启动（§7.5）。
  if (!(await runningState(layout)).running) {
    const code = await start([])
    if (code !== 0) return code
  }
  const { session } = await hostSession(layout)
  const id = await profileId(session, options.profile)
  const current = await call(session, 'oidcAccounts/status', { profileID: id })
  if (current?.state === 'connected') {
    out(`已经登录：${current.userName ?? id}`)
    return 0
  }
  const begun = await call(session, 'oidcAccounts/begin', { profileID: id })
  if (begun?.mode === 'completed') {
    out(`已登录：${begun.status?.userName ?? id}`)
    return 0
  }
  if (typeof begun?.loginID !== 'string' || typeof begun.authorizationURL !== 'string') {
    err('Host 没有给出粘贴模式的登录编号；检查 share/runtime.patch.yml 里 enterprise-oidc 的 web.paste。')
    return 1
  }
  out('在任意设备的浏览器里打开下面的链接，完成学校认证：')
  out(begun.authorizationURL)
  out('认证后浏览器会跳到一个打不开的 127.0.0.1 地址；把地址栏里的完整地址粘回这里。')
  const callbackURL = await readSecret('回调地址：')
  try {
    const account = await call(session, 'oidcAccounts/completeLogin', { loginID: begun.loginID, callbackURL })
    out(`已登录：${account?.userName ?? id}`)
    return 0
  } catch (error) {
    // 本机浏览器可能已经走 web 回调把这次登录做完了（两条路径共用同一份 flows）。
    const latest = await call(session, 'oidcAccounts/loginStatus', { loginID: begun.loginID }).catch(() => null)
    if (latest?.state === 'completed') {
      out(`已登录：${latest.status?.userName ?? id}`)
      return 0
    }
    err(`登录没有完成：${error?.message ?? error}${error?.code ? `（${error.code}）` : ''}`)
    await call(session, 'oidcAccounts/cancelLogin', { loginID: begun.loginID }).catch(() => {})
    return 1
  }
}

export async function logout(args) {
  const options = parseOptions(args, { strings: ['profile'] })
  const layout = resolve()
  const { session } = await hostSession(layout)
  const id = await profileId(session, options.profile)
  await call(session, 'oidcAccounts/logout', { profileID: id })
  out('已退出学校账号；进程照常运行。')
  return 0
}

export async function whoami(args) {
  const options = parseOptions(args, { strings: ['profile'] })
  const layout = resolve()
  const { session } = await hostSession(layout)
  const id = await profileId(session, options.profile)
  const account = await call(session, 'oidcAccounts/status', { profileID: id })
  if (account?.state !== 'connected') {
    out('未登录。')
    return 2
  }
  // 只给身份信息，不给令牌（§8.4）。
  out(account.userName ?? account.profileID)
  if (account.organization) out(`  组织：${account.organization}`)
  out(`  profile：${account.profileID}`)
  out(`  模型凭据：${account.credentialReady === true ? '就绪' : '未就绪'}`)
  if (account.accessExpiresAt) out(`  访问令牌到期：${account.accessExpiresAt}`)
  return 0
}
