// remote（§10）：手机远程在无头 Runtime 里的确认中心——列出待处理的事项，按序号确认或取消。
// 2026-12-21 起不再有私钥包装口令和 owner 口令：启用手机远程、信任手机都在 WebUI 里直接做。
import { EXIT, failure } from '../errors.mjs'
import { call } from '../host-client.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { hostSession } from '../session.mjs'

const USAGE = `用法：
  tokenworks remote status [--json]      远程通道与密钥盒状态
  tokenworks remote pending [--json]     列出待处理的事项（设备接入、审批），带序号
  tokenworks remote confirm <序号>       确认一项（信任手机、允许审批）
  tokenworks remote cancel <序号>        取消/拒绝一项`

/** 确认中心里两类事项的说法（§10.4）。 */
const TYPE_LABEL = Object.freeze({ enrollment: '设备接入', approval: '审批' })

/** 序号：pending 列表里从 1 开始的整数，不用长编号。 */
function pendingIndex(rest) {
  const index = Number(rest[0])
  if (!Number.isInteger(index) || index < 1) throw failure('usage', '用法：tokenworks remote confirm|cancel <序号>（用 tokenworks remote pending 看序号）')
  return index
}

export async function remote(args) {
  const [action, ...rest] = args
  const layout = resolve()
  const { session } = await hostSession(layout)
  if (action === 'status') {
    const options = parseMachineOptions(rest)
    const state = await call(session, 'tokenworksRemote/status')
    if (options.json === true) { emitJson({ ok: true, remote: state }); return EXIT.ok }
    out(`远程：${state?.enabled === true ? '已开启' : '未开启'}；通道：${state?.channel ?? 'off'}`)
    out(`密钥盒：${state?.secretStore?.available === true ? `可用（${state.secretStore.backend}）` : `不可用（${state?.secretStore?.reason ?? '未知'}）`}`)
    const devices = Array.isArray(state?.devices) ? state.devices : []
    out(`已信任的手机：${devices.length} 台`)
    return EXIT.ok
  }
  if (action === 'pending') {
    const options = parseMachineOptions(rest)
    const result = await call(session, 'tokenworksRemote/pending')
    const items = Array.isArray(result?.items) ? result.items : []
    if (options.json === true) { emitJson({ ok: true, pending: items }); return EXIT.ok }
    if (items.length === 0) { out('没有待处理的事项。'); return EXIT.ok }
    for (const item of items) {
      out(`${item.index}. [${TYPE_LABEL[item.type] ?? item.type}] ${item.title}`)
      if (typeof item.detail === 'string' && item.detail.length > 0) out(`   ${item.detail}`)
      out(`   ${typeof item.expiresAt === 'string' ? `到期 ${item.expiresAt}  ` : ''}编号 ${item.id}`)
    }
    out('确认：tokenworks remote confirm <序号>；取消：tokenworks remote cancel <序号>。')
    return EXIT.ok
  }
  if (action === 'confirm') {
    const index = pendingIndex(rest)
    const options = parseMachineOptions(rest.slice(1))
    const result = await call(session, 'tokenworksRemote/confirmPending', { index })
    if (options.json === true) { emitJson({ ok: true, ...result }); return EXIT.ok }
    out(`已确认：${result?.kind ?? result?.id ?? index}`)
    return EXIT.ok
  }
  if (action === 'cancel') {
    const index = pendingIndex(rest)
    const options = parseMachineOptions(rest.slice(1))
    const result = await call(session, 'tokenworksRemote/cancelPending', { index })
    if (options.json === true) { emitJson({ ok: true, ...result }); return EXIT.ok }
    out(`已取消 ${result?.id ?? index}。`)
    return EXIT.ok
  }
  throw failure('usage', USAGE)
}
