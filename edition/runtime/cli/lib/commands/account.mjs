// login / logout / whoami（§7、§10.2）：学校统一身份认证的粘贴回调。
import { call } from '../host-client.mjs'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, err, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { readLineFromStdin, readSecret } from '../prompt.mjs'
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

/** 粘错的地址不结束这次登录（Host 那边保持 pending，可以重粘）；这些错误码都属于「地址不对」，不是「登录失败」。 */
const RETRYABLE = new Set([
  'oidc_callback_origin_mismatch', 'oidc_callback_path_mismatch', 'oidc_callback_state_missing', 'oidc_callback_state_unknown', 'oidc_callback_invalid',
])

/** 按错误码给一句人话（§10.2）：不说「无效」，说哪里不对、怎么办。 */
const HINTS = Object.freeze({
  oidc_callback_origin_mismatch: '粘的不是这次登录的回调地址；地址栏里的地址要从 http(s):// 开始完整复制。',
  oidc_callback_path_mismatch: '粘的地址不是回调地址（路径应为 /oauth/callback）；可能复制了别的页面。',
  oidc_callback_state_missing: '粘的地址里没有 state 参数；可能没复制全，或者认证还没走完。',
  oidc_callback_state_unknown: '这个地址对应的登录已经失效，或属于另一次登录；重新运行 tokenworks login。',
  oidc_callback_invalid: '粘的内容不是合法的回调地址；复制地址栏里的完整地址。',
  oidc_login_expired: '这次登录已过期；重新运行 tokenworks login。',
  oidc_authorization_rejected: '学校认证被拒绝或取消；重新运行 tokenworks login 再试。',
  oidc_backend_unavailable: 'Host 里的学校登录 backend 没有就绪；看 tokenworks doctor。',
  oidc_cli_only: 'Host 拒绝了这个调用：它只接受本机命令发来的粘贴回调。',
})

/** 回调地址：命令行给了就用（`-` 表示从标准输入读一行，不进 shell 历史）；否则在终端里不回显地读。 */
async function readCallbackURL(option) {
  if (option === '-') return readLineFromStdin('回调地址：')
  if (option !== undefined) return option
  return readSecret('回调地址：')
}

function formatExpiry(iso) {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const minutes = Math.max(0, Math.round((at.getTime() - Date.now()) / 60_000))
  return `${at.toLocaleString('zh-CN', { hour12: false })}（约 ${minutes} 分钟后）`
}

export async function login(args) {
  const options = parseMachineOptions(args, { strings: ['profile', 'callback-url'] })
  const layout = resolve()
  // 登录需要 Host 在运行；没在跑就先启动（§7.5）。
  if (!(await runningState(layout)).running) {
    const code = await start([])
    if (code !== EXIT.ok) return code
  }
  const { session } = await hostSession(layout)
  const id = await profileId(session, options.profile)
  const done = (account, already = false) => {
    if (options.json === true) { emitJson({ ok: true, account: accountDocument(account, id) }); return EXIT.ok }
    out(`${already ? '已经登录' : '已登录'}：${account?.userName ?? id}`)
    return EXIT.ok
  }
  const current = await call(session, 'oidcAccounts/status', { profileID: id })
  if (current?.state === 'connected') return done(current, true)
  const begun = await call(session, 'oidcAccounts/begin', { profileID: id })
  if (begun?.mode === 'completed') return done(begun.status)
  if (typeof begun?.loginID !== 'string' || typeof begun.authorizationURL !== 'string') {
    throw failure('paste-mode-unavailable', 'Host 没有给出粘贴模式的登录编号；检查 share/runtime.patch.yml 里 enterprise-oidc 的 web.paste。')
  }
  // 授权链接和提示是给人和浏览器看的：JSON 模式下写到 stderr，stdout 只放结果文档。回调地址本身从不打印。
  const say = options.json === true ? err : out
  say('在任意设备的浏览器里打开下面的链接，完成学校认证：')
  say(begun.authorizationURL)
  if (typeof begun.expiresAt === 'string') say(`这次登录的有效期到 ${formatExpiry(begun.expiresAt)}；过期后重新运行 tokenworks login。`)
  say('认证后浏览器会跳到一个打不开的地址；把地址栏里的完整地址粘回这里。')
  const given = options['callback-url']
  if (given !== undefined && given !== '-') err('注意：回调地址写在命令行里，会留在 shell 历史和进程列表里；自动化请用 --callback-url - 从标准输入读。')
  for (let attempt = 0; ; attempt++) {
    const callbackURL = await readCallbackURL(given)
    try {
      return done(await call(session, 'oidcAccounts/completeLogin', { loginID: begun.loginID, callbackURL }))
    } catch (error) {
      // 本机浏览器可能已经走 web 回调把这次登录做完了（两条路径共用同一份 flows）。
      const latest = await call(session, 'oidcAccounts/loginStatus', { loginID: begun.loginID }).catch(() => null)
      if (latest?.state === 'completed') return done(latest.status)
      const hint = HINTS[error?.code]
      // 地址不对、登录还在：让人重粘（最多三次）。命令行给了地址、登录已结束或已过期：直接失败。
      if (RETRYABLE.has(error?.code) && latest?.state === 'pending' && given === undefined && attempt < 2) {
        say(`这个地址不能用：${hint ?? error?.message ?? error}`)
        say('这次登录还在有效期内，重新粘贴：')
        continue
      }
      if (latest?.state === 'pending') await call(session, 'oidcAccounts/cancelLogin', { loginID: begun.loginID }).catch(() => {})
      throw failure('login-failed', `登录没有完成：${hint ?? error?.message ?? error}${error?.code ? `（${error.code}）` : ''}`, {
        details: { code: error?.code ?? null, hint: hint ?? null },
      })
    }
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
