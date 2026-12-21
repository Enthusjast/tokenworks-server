// approvals list|allow|deny（§10.5）：审批在无头 Runtime 里的出口。
// 2026-12-21 起提权审批（越出沙箱或改设置）不再要 owner 口令，和普通审批一样直接处理。手机和 Web 界面走同一套规则。
import { EXIT, failure } from '../errors.mjs'
import { call } from '../host-client.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { hostSession } from '../session.mjs'

const USAGE = `用法：
  tokenworks approvals list [--json]   列出待处理的审批
  tokenworks approvals allow <id>     允许一次
  tokenworks approvals deny <id>      拒绝`

export async function approvals(args) {
  const [action = 'list', ...rest] = args
  const layout = resolve()
  const { session } = await hostSession(layout)
  if (action === 'list') {
    const options = parseMachineOptions(rest)
    const result = await call(session, 'tokenworksRemote/approvals')
    const items = Array.isArray(result?.items) ? result.items : []
    if (options.json === true) { emitJson({ ok: true, approvals: items }); return EXIT.ok }
    const pending = items.filter(item => item.state === 'pending')
    if (pending.length === 0) { out('没有待处理的审批。'); return EXIT.ok }
    for (const item of pending) {
      out(`${item.id}  ${item.toolName}  ${item.title}${item.privileged === true ? '（提权）' : ''}`)
      if (typeof item.detail === 'string' && item.detail.length > 0) out(`   ${item.detail.split('\n').join('\n   ')}`)
    }
    out('允许：tokenworks approvals allow <id>；拒绝：tokenworks approvals deny <id>。')
    return EXIT.ok
  }
  if (action !== 'allow' && action !== 'deny') throw failure('usage', USAGE)
  const [id, ...flags] = rest
  if (typeof id !== 'string' || id.length === 0) throw failure('usage', USAGE)
  const options = parseMachineOptions(flags)
  const decision = action === 'allow' ? 'allow-once' : 'reject'
  const result = await call(session, 'tokenworksRemote/answerApproval', { id, decision })
  if (options.json === true) { emitJson({ ok: true, ...result }); return EXIT.ok }
  out(action === 'allow' ? `已允许 ${id}。` : `已拒绝 ${id}。`)
  return EXIT.ok
}
