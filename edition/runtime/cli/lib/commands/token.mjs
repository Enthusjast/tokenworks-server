// token rotate（§9.1）：轮换 Host 的进程 token。DSH 的进程 token 随进程生成，所以轮换就是重启 Host：
// 旧的启动地址随即失效，新的用 `tokenworks url --token` 取（token 不进默认输出）。
import { EXIT, failure } from '../errors.mjs'
import { withOperationLock } from '../lock.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { runningState } from '../state.mjs'
import { bringUp, captureRuntime } from './update.mjs'

export async function token(args) {
  const [action, ...rest] = args
  if (action !== 'rotate') throw failure('usage', '用法：tokenworks token rotate')
  const options = parseMachineOptions(rest)
  const layout = resolve()
  return withOperationLock(layout, async () => {
    const { running, state } = await runningState(layout)
    if (!running) throw failure('not-running', '没有在运行；进程 token 随 Host 启动生成，先 tokenworks start。')
    const runtime = await captureRuntime(layout)
    const up = await bringUp(layout.versionRoot, runtime, undefined, { quiet: options.json === true })
    if (!up.ok) throw failure('start-failed', `重启失败：${up.reason}`)
    if (options.json === true) { emitJson({ ok: true, rotated: true, baseURL: state.baseURL }); return EXIT.ok }
    out('已轮换进程 token：旧的启动地址已失效。')
    out('新地址：tokenworks url --token（地址里带一次性登录凭据，所以不在默认输出里）')
    return EXIT.ok
  }, { command: 'token rotate' })
}
