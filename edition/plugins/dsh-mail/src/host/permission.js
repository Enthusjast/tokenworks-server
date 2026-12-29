import { TOOL_NAMES } from './constants.js'
import { validateAddressList } from './sanitize.js'

export const SEND_POLICY = 'Every mail_send requires explicit human confirmation, including in Full Access. Put one plain address in each to/cc/bcc entry.'
export const SEND_DISABLED = 'Mail sending is disabled. The user can enable it separately in Settings -> Mail assistant.'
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

// 只接受完整的桌面预览。超出本机确认桥上限、无法交互或已取消时拒绝。
async function confirmNative(ctx, exec, args, settings) {
  const unavailable = { kind: 'deny', reason: 'Mail needs confirmation in the desktop app. Use an interactive session with approval enabled.' }
  try {
    const desktop = ctx.get?.('desktopServices')
    const current = () => ctx.get?.('agents')?.get(exec.agent.id) === exec.agent
    if (!desktop?.canConfirm?.() || !current() || exec.agent.session.header?.origin === 'subagent') return unavailable
    const request = {
      kind: 'mail-send', from: settings.email.trim(), fromName: settings.fromName.trim(),
      to: validateAddressList(args.to, 'to', true), cc: validateAddressList(args.cc, 'cc'),
      bcc: validateAddressList(args.bcc, 'bcc'), subject: args.subject.trim(), body: args.text,
      attachments: args.attachments ?? [], reply: args.replyTo !== undefined,
    }
    if (Buffer.byteLength(JSON.stringify(request)) > 8192) {
      return { kind: 'deny', reason: 'Email exceeds the native confirmation limit. Shorten the email or use an interactive approval mode.' }
    }
    if (exec.signal?.aborted) return { kind: 'cancel' }
    const confirmed = await desktop.confirmAction(request)
    return confirmed === true && current() && !exec.signal?.aborted ? { kind: 'allow' } : { kind: 'cancel' }
  } catch { return unavailable }
}

export async function decideMailPermission(ctx, exec, next, settings) {
  if (exec.name === TOOL_NAMES.attachment) return decideAttachmentWrite(ctx, exec, next)
  if (exec.name !== TOOL_NAMES.send) return next()
  const agent = exec.agent
  if (!agent) return { kind: 'deny', reason: 'Mail sending requires an Agent-backed session' }
  if (settings?.sendEnabled !== true) return { kind: 'deny', reason: SEND_DISABLED }
  const decision = await next()
  if (decision.kind === 'deny' || decision.kind === 'cancel') return decision
  const args = exec.arguments ?? {}
  const bad = unsafeAddress(args)
  if (bad) return { kind: 'deny', reason: 'Use one plain email address per entry in each to/cc/bcc list.' }
  // 完全访问的 never 会直接拒绝 ask。保留下游额外的审批要求，只在没有其他询问时走桌面确认。
  if (decision.kind === 'allow' && ctx.permissionPresets.current(agent.session) === 'danger-full-access') {
    return confirmNative(ctx, exec, args, settings)
  }
  return { kind: 'ask', ...sendPreview(args) }
}

async function decideAttachmentWrite(ctx, exec, next) {
  if (!exec.agent) return { kind: 'deny', reason: 'Attachment downloads require an Agent-backed session' }
  if (!exec.agent.session.header?.cwd) return { kind: 'deny', reason: 'Attachment downloads require a session workspace' }
  const resolver = ctx.get?.('sandboxPolicy')
  const policy = resolver ? resolver.resolve({ session: exec.agent.session })
    : { mode: ctx.permissionPresets.current(exec.agent.session) }
  if (policy?.mode === 'danger-full-access') return next()
  if (policy?.mode === 'workspace-write') {
    if (policy.workspaceRoot !== undefined) {
      const options = { cwd: exec.agent.session.header.cwd, signal: exec.signal }
      const root = await ctx.fs.resolve('.', options)
      const allowed = await ctx.fs.resolve(policy.workspaceRoot, options)
      if (!ctx.fs.contains(allowed, root)) return { kind: 'deny', reason: 'Attachment workspace is outside the allowed write root' }
    }
    return next()
  }
  const reason = 'Save this mail attachment in the current workspace'
  return { kind: 'ask', reason, displayReason: {
    en: reason,
    zh: '允许将这封邮件的附件保存到当前工作区',
  } }
}
