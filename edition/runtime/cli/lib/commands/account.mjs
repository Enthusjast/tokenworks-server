// login / logout / whoami（§7）：学校统一身份认证的粘贴回调。
import { call } from '../host-client.mjs'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { readSecret } from '../prompt.mjs'
import { hostSession, profileId } from '../session.mjs'
import { runningState } from '../state.mjs'
import { start } from './lifecycle.mjs'

/** 账号状态文档（§9.2）：只取身份，不取令牌。 */
const accountDocument = (account, fallbackId) => ({
  state: typeof account?.state === 'string' ? account.state : 'unknown',
  profileId: account?.profileID ?? fallbackId,
  userName: account?.userName ?? null,
  credentialReady: account?.credentialReady === true,
})

export async function login(args) {
  const options = parseMachineOptions(args, { strings: ['profile'] })
  const layout = resolve()
  // 登录需要 Host 在运行；没在跑就先启动（§7.5）。
  if (!(await runningState(layout)).running) {
    const code = await start([])
    if (code !== EXIT.ok) return code
  }
  const { session } = await hostSession(layout)
  const id = await profileId(session, options.profile)
  const current = await call(session, 'oidcAccounts/status', { profileID: id })
  if (current?.state === 'connected') {
    if (options.json === true) { emitJson({ ok: true, account: accountDocument(current, id) }); return EXIT.ok }
    out(`已经登录：${current.userName ?? id}`)
    return EXIT.ok
  }
  const begun = await call(session, 'oidcAccounts/begin', { profileID: id })
  if (begun?.mode === 'completed') {
    if (options.json === true) { emitJson({ ok: true, account: accountDocument(begun.status, id) }); return EXIT.ok }
    out(`已登录：${begun.status?.userName ?? id}`)
    return EXIT.ok
  }
  if (typeof begun?.loginID !== 'string' || typeof begun.authorizationURL !== 'string') {
    throw failure('paste-mode-unavailable', 'Host 没有给出粘贴模式的登录编号；检查 share/runtime.patch.yml 里 enterprise-oidc 的 web.paste。')
  }
  // 授权链接是给人和浏览器看的：JSON 模式下写到 stderr，stdout 只放结果文档。
  const say = options.json === true ? line => process.stderr.write(`${line}\n`) : out
  say('在任意设备的浏览器里打开下面的链接，完成学校认证：')
  say(begun.authorizationURL)
  say('认证后浏览器会跳到一个打不开的 127.0.0.1 地址；把地址栏里的完整地址粘回这里。')
  const callbackURL = await readSecret('回调地址：')
  try {
    const account = await call(session, 'oidcAccounts/completeLogin', { loginID: begun.loginID, callbackURL })
    if (options.json === true) { emitJson({ ok: true, account: accountDocument(account, id) }); return EXIT.ok }
    out(`已登录：${account?.userName ?? id}`)
    return EXIT.ok
  } catch (error) {
    // 本机浏览器可能已经走 web 回调把这次登录做完了（两条路径共用同一份 flows）。
    const latest = await call(session, 'oidcAccounts/loginStatus', { loginID: begun.loginID }).catch(() => null)
    if (latest?.state === 'completed') {
      if (options.json === true) { emitJson({ ok: true, account: accountDocument(latest.status, id) }); return EXIT.ok }
      out(`已登录：${latest.status?.userName ?? id}`)
      return EXIT.ok
    }
    await call(session, 'oidcAccounts/cancelLogin', { loginID: begun.loginID }).catch(() => {})
    throw failure('login-failed', `登录没有完成：${error?.message ?? error}${error?.code ? `（${error.code}）` : ''}`, { details: { code: error?.code ?? null } })
  }
}

export async function logout(args) {
  const options = parseMachineOptions(args, { strings: ['profile'] })
  const layout = resolve()
  const { session } = await hostSession(layout)
  const id = await profileId(session, options.profile)
  await call(session, 'oidcAccounts/logout', { profileID: id })
  if (options.json === true) { emitJson({ ok: true, loggedOut: true, profileId: id }); return EXIT.ok }
  out('已退出学校账号；进程照常运行。')
  return EXIT.ok
}

/** 退出码：0 已登录；2 未登录。 */
export async function whoami(args) {
  const options = parseMachineOptions(args, { strings: ['profile'] })
  const layout = resolve()
  const { session } = await hostSession(layout)
  const id = await profileId(session, options.profile)
  const account = await call(session, 'oidcAccounts/status', { profileID: id })
  const document = accountDocument(account, id)
  if (options.json === true) {
    emitJson({ ok: true, account: document })
    return document.state === 'connected' ? EXIT.ok : EXIT.notFound
  }
  if (document.state !== 'connected') {
    out('未登录。')
    return EXIT.notFound
  }
  // 只给身份信息，不给令牌（§8.4）。
  out(account.userName ?? account.profileID)
  if (account.organization) out(`  组织：${account.organization}`)
  out(`  profile：${account.profileID}`)
  out(`  模型凭据：${account.credentialReady === true ? '就绪' : '未就绪'}`)
  if (account.accessExpiresAt) out(`  访问令牌到期：${account.accessExpiresAt}`)
  return EXIT.ok
}
