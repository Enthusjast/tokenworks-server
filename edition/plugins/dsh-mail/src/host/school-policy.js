import { SCHOOL_HOST, SCHOOL_MAIL } from './school-mail.js'
import { PROFILE_ID } from './campus.mjs'
import { TOOL_NAMES } from './constants.js'

export const MAIL_TOOLS = Object.values(TOOL_NAMES)
export const NOT_SCHOOL = 'The built-in mail assistant only works with USTC school mail (@ustc.edu.cn or @mail.ustc.edu.cn on mail.ustc.edu.cn). Ask the user to set their school address in Settings -> Mail assistant.'
export const SIGN_IN_REQUIRED = 'No USTC school account is signed in. The mail assistant only works after signing in with USTC unified identity authentication (请先用统一身份认证登录). Ask the user to sign in, then try again.'
export const SERVER_MISSING = 'The school mail server is not filled in yet. Ask the user to open Settings -> Mail assistant once (it fills mail.ustc.edu.cn) or restart TokenWorks, then try again.'

// 工具和后台提醒使用同一份已解析的配置。授权期间登录状态变化时执行前再检查。
export function schoolMailProblem(value) {
  if (!value) return 'settings'
  const email = String(value.email ?? '').trim().toLowerCase()
  if (!email) return 'email-missing'
  if (!SCHOOL_MAIL.test(email)) return 'email-domain'
  for (const key of ['imapHost', 'smtpHost']) {
    const host = String(value[key] ?? '').trim().toLowerCase()
    if (!host) return `${key}-missing`
    if (host !== SCHOOL_HOST) return key
  }
  return null
}

/** 学校账号是否已登录：只认 dsh-oidc 报的 connected；服务不在或查询出错都算没登录。 */
export async function schoolSignedIn(oidcAccounts, profileId = PROFILE_ID) {
  if (typeof oidcAccounts?.status !== 'function') return false
  try { return (await oidcAccounts.status(profileId))?.state === 'connected' } catch { return false }
}

/** 不能用学校邮箱的原因，可以用时 undefined。服务缺席时按没登录处理（失败即拒绝）。 */
export async function schoolMailBlocked(value, accounts) {
  if (await schoolSignedIn(accounts) !== true) return SIGN_IN_REQUIRED
  const found = schoolMailProblem(value)
  if (found) return `${found.endsWith('Host-missing') ? SERVER_MISSING : NOT_SCHOOL} (${found})`
  return undefined
}
