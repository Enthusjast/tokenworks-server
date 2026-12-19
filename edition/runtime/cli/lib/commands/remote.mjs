// remote（§10）：手机远程在无头 Runtime 里的两件事——私钥包装口令、扩大权限动作的 owner 口令确认。
import { access, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { EXIT, failure } from '../errors.mjs'
import { call } from '../host-client.mjs'
import { MIN_PASSPHRASE_LENGTH, writeOwnerPassphrase } from '../owner-passphrase.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { readSecret, readSecretTwice } from '../prompt.mjs'
import { hostSession } from '../session.mjs'

const USAGE = `用法：
  tokenworks remote init                 设置手机远程的私钥包装口令（写 0600 文件，start 时传给 Host）
  tokenworks remote status [--json]      远程通道与密钥盒状态
  tokenworks remote pending [--json]     列出等待 owner 口令确认的动作
  tokenworks remote confirm <编号>       带口令确认一个动作
  tokenworks remote cancel <编号>        取消一个待确认的动作
  tokenworks remote passphrase set       第一次设置 owner 确认口令（在本机写摘要文件，不需要 Host 在跑）
  tokenworks remote passphrase rotate    带旧口令换 owner 确认口令`

export async function remote(args) {
  const [action, ...rest] = args
  if (action === 'init') return init()
  const layout = resolve()
  // 首次设置不经 Host RPC：只有网关凭据的人若也能设口令，owner 确认就挡不住任何人了。
  if (action === 'passphrase' && rest[0] === 'set') {
    const passphrase = await readSecretTwice(`设置 owner 确认口令（至少 ${MIN_PASSPHRASE_LENGTH} 位）：`)
    const { file } = await writeOwnerPassphrase(layout.dataHome, passphrase)
    out(`已写入 ${file}（0600，只存摘要）。`)
    return EXIT.ok
  }
  const { session } = await hostSession(layout)
  if (action === 'status') {
    const options = parseMachineOptions(rest)
    const state = await call(session, 'tokenworksRemote/status')
    if (options.json === true) { emitJson({ ok: true, remote: state }); return EXIT.ok }
    out(`远程：${state?.enabled === true ? '已开启' : '未开启'}；通道：${state?.channel ?? 'off'}`)
    out(`密钥盒：${state?.secretStore?.available === true ? `可用（${state.secretStore.backend}）` : `不可用（${state?.secretStore?.reason ?? '未知'}）`}`)
    out(`owner 确认：${state?.ownerConfirm?.available === true ? '已配置' : `未配置（${state?.ownerConfirm?.reason ?? '未知'}）`}`)
    const devices = Array.isArray(state?.devices) ? state.devices : []
    out(`已信任的手机：${devices.length} 台`)
    return EXIT.ok
  }
  if (action === 'pending') {
    const options = parseMachineOptions(rest)
    const list = await call(session, 'tokenworksRemote/ownerConfirmations')
    const pending = Array.isArray(list) ? list : []
    if (options.json === true) { emitJson({ ok: true, pending }); return EXIT.ok }
    if (pending.length === 0) { out('没有待确认的动作。'); return EXIT.ok }
    for (const entry of pending) {
      out(`${entry.id}  ${entry.kind}  ${entry.state}  到期 ${entry.expiresAt}`)
      if (entry.data !== undefined) out(`  ${JSON.stringify(entry.data)}`)
    }
    return EXIT.ok
  }
  if (action === 'confirm') {
    const [id] = rest
    if (id === undefined) throw failure('usage', '用法：tokenworks remote confirm <编号>')
    const passphrase = await readSecret('owner 口令：')
    const result = await call(session, 'tokenworksRemote/confirmOwnerAction', { id, passphrase })
    out(`已确认：${result?.kind ?? id}`)
    return EXIT.ok
  }
  if (action === 'cancel') {
    const [id] = rest
    if (id === undefined) throw failure('usage', '用法：tokenworks remote cancel <编号>')
    await call(session, 'tokenworksRemote/cancelOwnerAction', { id })
    out(`已取消 ${id}。`)
    return EXIT.ok
  }
  if (action === 'passphrase') {
    const [mode] = rest
    if (mode === 'rotate') {
      const current = await readSecret('当前 owner 口令：')
      const next = await readSecretTwice('新 owner 口令（至少 8 位）：')
      const status = await call(session, 'tokenworksRemote/rotateOwnerPassphrase', { current, next })
      out(status?.available === true ? '已更换 owner 确认口令。' : '更换没有成功。')
      return status?.available === true ? EXIT.ok : EXIT.failed
    }
    throw failure('usage', '用法：tokenworks remote passphrase set|rotate')
  }
  throw failure('usage', USAGE)
}

/**
 * 私钥包装口令（§10.1 方案 A）：写一个 0600 文件，start 时经环境变量交给 Host。
 * 无人值守重启靠它；文档写明这等于把密钥交给同一系统用户的进程。
 */
async function init() {
  const layout = resolve()
  const file = path.join(layout.stateHome, 'remote-passphrase')
  if (await access(file).then(() => true, () => false)) {
    throw failure('confirm-already-configured', `已经初始化过：${file}。要换口令，删掉这个文件再运行一次。`)
  }
  const passphrase = await readSecretTwice('设置手机远程的私钥包装口令：')
  await ensurePrivateDir(layout.stateHome)
  await writeFile(file, `${passphrase}\n`, { mode: 0o600 })
  out(`已写入 ${file}（0600）。`)
  out(`启用：tokenworks start --remote-passphrase-file ${file}`)
  out(`或在 ${layout.configFile} 里写 "remotePassphraseFile": "${file}"。`)
  out('注意：这等于把密钥交给同一系统用户的进程（§10.1）。')
  return EXIT.ok
}
