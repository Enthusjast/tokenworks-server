// 发信前的确认（0.2.105 审计两项中危）：
// 1. 邮件助手的确认框只列收件人、主题和附件，看不到正文；被邮件里的提示注入
//    诱导时，正文可能夹带工作区内容。这里把正文前 2000 字放进确认说明。
// 2. 完全访问下 mail_send 不再确认；读不可信邮件与发信同时打开时会无确认外发。
//    这里对每次发信都要求逐次确认，与权限模式无关。
// 监听器以 prepend 注册，先于邮件助手自己的判断运行：先取它的结果，
// 拒绝或取消照旧，其余一律改为确认。之后的 sendEnabled 守卫仍然生效。
// 10-28 插件审计补充：
// 3. 上游只查地址里有没有 @，"a@x, b@y" 会被 nodemailer 拆成两个收件人，
//    确认框里却只是一行。含分隔符、尖括号或引号的地址直接拒绝，让模型拆成数组。
// 4. reason 会原样写进会话日志 approval/asked；正文只放在界面显示的
//    displayReason 里，reason 只留字段和正文字数。
// 5. 上游的提示词和工具描述说「完全访问不再弹窗」，与本插件的行为相反，追加一段更正。
// 6. 附件存进工作区 .dsh-mail-assistant/attachments；在该目录放一个只含 * 的
//    .gitignore，避免 git add -A 把邮件附件一起提交。
// 7. 邮件助手的 sendEnabled 守卫在确认之后才判断；开关关着时用户会先看到确认框，
//    批准后才被拒。这里先读开关，关着就直接拒绝，不弹确认。读不到设置时照旧确认，
//    之后的守卫仍会拦下。
// 8. 内置邮件助手只用于学校邮箱：邮箱不是 @ustc.edu.cn / @mail.ustc.edu.cn，
//    或 IMAP/SMTP 服务器不是 mail.ustc.edu.cn 时，所有邮件工具直接拒绝。
//    读不到设置时同样拒绝，不放行未知配置。服务器还空着（升级前的设置，见 defaults.js）
//    时另行说明，不再误报成「不是学校邮箱」。
// 9. 审计 2026-12-12 L-16：A 退出登录后，B 不登录直接「使用个人模型」时，A 的邮箱授权码还在、读信默认开启。
//    没有登录学校账号（dsh-oidc 的 oidcAccounts.status 不是 connected，或服务不在、查询出错）时，
//    所有邮件工具一律拒绝，提示先用统一身份认证登录。
// 10. 12-13 邮件助手并入上游「新邮件提醒」（默认关闭）：定时只读检查不走工具，8、9 两条拦不到它。
//    邮件助手每次检查前触发 dsh-mail/reminder-check，这里用同样的判断回一个原因即暂停：不连邮箱、不弹提醒。
import { lstat, mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { PROFILE_ID } from './campus.mjs'
import { MAIL_NS, SCHOOL_HOST, SCHOOL_MAIL } from './school-mail.js'

export const SEND_TOOL = 'mail_send'
export const ATTACHMENT_TOOL = 'mail_get_attachment'
export const ATTACHMENT_ROOT = '.dsh-mail-assistant'
export const PREVIEW_CHARS = 2000
// 超长正文显示开头和结尾：只看开头时，夹在后面的内容用户批准时看不到。
export const PREVIEW_TAIL = 500

const list = value => Array.isArray(value) && value.length ? value.map(String).join(', ') : ''

export function sendPreview(args = {}, chars = PREVIEW_CHARS) {
  const body = typeof args.text === 'string' ? args.text : ''
  const long = body.length > chars
  const tail = Math.min(PREVIEW_TAIL, Math.floor(chars / 2))
  const omitted = body.length - chars
  const shownOf = marker => long ? `${body.slice(0, chars - tail)}\n${marker}\n${body.slice(-tail)}` : body
  const rows = (labels) => [
    [labels.to, list(args.to)], [labels.cc, list(args.cc)], [labels.bcc, list(args.bcc)],
    [labels.subject, typeof args.subject === 'string' ? args.subject : ''], [labels.attachments, list(args.attachments)],
  ].filter(([, value]) => value !== '').map(([label, value]) => `${label}: ${value}`)
  const zh = [
    '允许通过已配置的邮箱发送这封邮件？请逐项核对，正文里不应出现你没让它写的内容。',
    ...rows({ to: '收件人', cc: '抄送', bcc: '密送', subject: '主题', attachments: '附件' }),
    long ? `正文（共 ${body.length} 字，以下为开头 ${chars - tail} 字和结尾 ${tail} 字）:` : `正文（共 ${body.length} 字）:`,
    shownOf(`……（中间 ${omitted} 字未显示）……`),
  ].join('\n')
  const head = 'Send this email through the configured account? Check every field; the body should contain nothing you did not ask for.'
  const enRows = rows({ to: 'To', cc: 'Cc', bcc: 'Bcc', subject: 'Subject', attachments: 'Attachments' })
  const en = [
    head, ...enRows,
    long ? `Body (${body.length} characters, first ${chars - tail} and last ${tail} shown):` : `Body (${body.length} characters):`,
    shownOf(`... (${omitted} characters in the middle not shown) ...`),
  ].join('\n')
  // reason goes to the session log; keep the body out of it.
  const reason = [head, ...enRows, `Body: ${body.length} characters (shown in the approval prompt only)`].join('\n')
  return { reason, displayReason: { en, zh } }
}

// One address per array entry: no list separators, angle brackets, quotes, or RFC 5322 comments and groups
// (parentheses, colon, backslash), which a mail parser reads as something other than the address shown.
export function unsafeAddress(args = {}) {
  for (const field of ['to', 'cc', 'bcc']) {
    const value = args[field]
    if (!Array.isArray(value)) continue
    const bad = value.find(item => typeof item !== 'string' || /[,;<>"'()\\:\s]/.test(item.trim()))
    if (bad !== undefined) return `${field}: ${String(bad)}`
  }
  return null
}

function argumentsOf(exec) {
  const value = exec.arguments
  if (typeof value !== 'string') return value && typeof value === 'object' ? value : {}
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : {} } catch { return {} }
}

export { MAIL_NS, SCHOOL_HOST, SCHOOL_MAIL }
export const SEND_DISABLED = 'Mail sending is disabled. The user can enable it separately in Settings -> Mail assistant.'

/** 邮件助手的「允许 Agent 发信」：true/false，读不到时 undefined。 */
export function sendEnabledOf(settings) {
  try {
    const row = settings?.describe?.().find(candidate => String(candidate.ns) === MAIL_NS)
    if (!row) return undefined
    const value = { ...row.value, ...row.user }.sendEnabled
    return typeof value === 'boolean' ? value : false
  } catch { return undefined }
}

export const MAIL_TOOLS = ['mail_list_folders', 'mail_find', 'mail_read', 'mail_get_attachment', SEND_TOOL]
export const NOT_SCHOOL = 'The built-in mail assistant only works with USTC school mail (@ustc.edu.cn or @mail.ustc.edu.cn on mail.ustc.edu.cn). Ask the user to set their school address in Settings -> Mail assistant.'
export const SIGN_IN_REQUIRED = 'No USTC school account is signed in. The mail assistant only works after signing in with USTC unified identity authentication (请先用统一身份认证登录). Ask the user to sign in, then try again.'
export const SERVER_MISSING = 'The school mail server is not filled in yet. Ask the user to open Settings -> Mail assistant once (it fills mail.ustc.edu.cn) or restart TokenWorks, then try again.'

/** 学校邮箱配置的问题，没有问题时返回 null。 */
export function schoolMailProblem(settings) {
  let value
  try {
    const row = settings?.describe?.().find(candidate => String(candidate.ns) === MAIL_NS)
    if (!row) return 'settings'
    value = { ...row.value, ...row.user }
  } catch { return 'settings' }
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
export async function schoolSignedIn(oidcAccounts, profileId) {
  if (typeof oidcAccounts?.status !== 'function') return false
  try { return (await oidcAccounts.status(profileId))?.state === 'connected' } catch { return false }
}

/** 不能用学校邮箱的原因，可以用时 undefined。signedIn 不传时按没登录处理（失败即拒绝）。 */
export async function schoolMailBlocked(problem = () => null, signedIn = async () => false) {
  if (await signedIn() !== true) return SIGN_IN_REQUIRED
  const found = problem()
  if (found) return `${found.endsWith('Host-missing') ? SERVER_MISSING : NOT_SCHOOL} (${found})`
  return undefined
}

export async function decideSchoolMail(exec, next, problem = () => null, signedIn = async () => false) {
  if (!MAIL_TOOLS.includes(exec.name)) return next()
  const reason = await schoolMailBlocked(problem, signedIn)
  return reason ? { kind: 'deny', reason } : next()
}

/** 邮件助手「新邮件提醒」每次定时检查前的询问；返回字符串即暂停这一轮。 */
export const REMINDER_CHECK = 'dsh-mail/reminder-check'

export async function decideSend(exec, next, sendEnabled = () => undefined) {
  if (exec.name !== SEND_TOOL) return next()
  const decision = await next()
  if (decision?.kind === 'deny' || decision?.kind === 'cancel') return decision
  if (exec.agent === undefined) return { kind: 'deny', reason: 'Mail sending requires an Agent-backed session' }
  if (sendEnabled() === false) return { kind: 'deny', reason: SEND_DISABLED }
  const args = argumentsOf(exec)
  const bad = unsafeAddress(args)
  if (bad) return { kind: 'deny', reason: `Each recipient must be one plain address such as name@example.edu, one per array entry, without commas, semicolons, angle brackets, quotes or spaces (${bad}). Split them and try again.` }
  return { kind: 'ask', ...sendPreview(args) }
}

// Best effort: never blocks the download. A symlinked or non-directory
// .dsh-mail-assistant is left alone; the mail assistant refuses it anyway.
export async function ignoreAttachments(cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return
  const root = join(cwd, ATTACHMENT_ROOT)
  try {
    const info = await lstat(root).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    if (info && !info.isDirectory()) return
    if (!info) await mkdir(root, { mode: 0o700 })
    await writeFile(join(root, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 })
  } catch {}
}

export async function decideAttachment(exec, next) {
  if (exec.name !== ATTACHMENT_TOOL) return next()
  const decision = await next()
  if (decision?.kind !== 'deny' && decision?.kind !== 'cancel') await ignoreAttachments(exec.agent?.session?.header?.cwd)
  return decision
}

export const PROMPT = 'In this edition every mail_send asks the user for approval, including under Full Access; the approval shows recipients, subject, attachments and the body. This replaces the earlier statement that Full Access sends without a prompt. Put exactly one plain address in each to/cc/bcc array entry.'

// 只用可选注入：settings、oidcAccounts 不在时监听器照样注册，读不到设置或登录状态一律按拦下处理。
export function applyGuard(ctx, config = {}) {
  const profileId = typeof config?.profileId === 'string' && config.profileId ? config.profileId : PROFILE_ID
  let settings = null
  ctx.inject(['settings'], (child) => {
    settings = child.settings
    child.effect(() => () => { settings = null })
  })
  let oidcAccounts = null
  ctx.inject(['oidcAccounts'], (child) => {
    oidcAccounts = child.oidcAccounts
    child.effect(() => () => { oidcAccounts = null })
  })
  ctx.on('tools/pre-execute', (exec, next) => decideSend(exec, next, () => sendEnabledOf(settings)), true)
  // 与发信确认的先后无关：decideSend 先取 next() 的结果，拒绝会原样返回。
  ctx.on('tools/pre-execute', (exec, next) => decideSchoolMail(exec, next, () => schoolMailProblem(settings), () => schoolSignedIn(oidcAccounts, profileId)), true)
  ctx.on('tools/pre-execute', decideAttachment)
  ctx.on(REMINDER_CHECK, () => schoolMailBlocked(() => schoolMailProblem(settings), () => schoolSignedIn(oidcAccounts, profileId)))
  ctx.inject(['systemPrompt'], (child) => {
    child.systemPrompt.section({ name: 'tokenworks-mail-guard:send', order: 176, text: PROMPT })
  })
}
