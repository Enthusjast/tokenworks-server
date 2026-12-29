import { resolvesToPrivateTarget } from './core.js'
import { guardFor } from './private-guard.js'
import { browserAccess, OUTBOUND_REASON, outboundGuardFor } from './outbound-guard.js'

export const sensitiveActions = new Set(['click', 'type', 'visible', 'screenshot', 'close_tab'])

export async function decideBrowserPermission(ctx, exec, next) {
  if (exec.name !== 'browser') return next()
  if (!exec.agent) return Promise.resolve({ kind: 'deny', reason: 'Browser requires an Agent-backed session' })
  const args = exec.arguments ?? {}
  const guard = guardFor(exec.agent)
  const initial = browserAccess(ctx, exec.agent.session)
  let privateNavigate = false
  if (args.action === 'navigate' && typeof args.url === 'string' && !guard.isApproved(args.url)) {
    // A private origin the user already confirmed in this session is not asked about again.
    // Malformed / non-HTTP(S) URLs fall through so execute() returns a structured validation error.
    try { privateNavigate = await resolvesToPrivateTarget(args.url) } catch { privateNavigate = false }
  }
  const sensitive = args.mode === 'visible' || sensitiveActions.has(args.action) || privateNavigate
  // 解析域名时可能切换权限。新进入自动审查不能追认本次调用。
  const access = browserAccess(ctx, exec.agent.session)
  const fullAccess = access === 'full'
  guard.unrestricted = fullAccess
  if (args.action === 'navigate' && typeof args.url === 'string') {
    if (privateNavigate && !fullAccess) guard.notePrompted(exec, args.url)
    else guard.clearPrompted(exec)
  }
  if (fullAccess || (!privateNavigate && initial === 'review' && access === 'review')) return next()
  if (!sensitive && args.action === 'navigate' && outboundGuardFor(exec.agent, exec).asks(args.url)) {
    outboundGuardFor(exec.agent, exec).notePrompted(exec, args.url)
    return Promise.resolve({ kind: 'ask', reason: OUTBOUND_REASON.en, displayReason: OUTBOUND_REASON })
  }
  if (!sensitive) return next()
  const reason = 'Allow the Agent to interact with a web page or open a visible managed browser'
  return Promise.resolve({ kind: 'ask', reason, displayReason: {
    en: reason,
    zh: '允许智能体操作网页，或打开可见的托管浏览器窗口',
  } })
}
