// 插件安装流程里对 Host 的三个动作：owner 口令核对、重启、健康检查。
// 三者都做成可以替换的接缝（plugins/install.mjs 的 deps），测试里不碰真 Host。
import { health } from '../commands/health.mjs'
import { restart } from '../commands/lifecycle.mjs'
import { failure } from '../errors.mjs'
import { call } from '../host-client.mjs'
import { setOutput } from '../output.mjs'
import { hostSession } from '../session.mjs'

/** owner 口令由 Host 说了算：CLI 只负责把口令读进来递给它。 */
export async function verifyOwnerPassphrase(layout, passphrase) {
  const { session } = await hostSession(layout)
  const result = await call(session, 'tokenworksRemote/verifyOwnerPassphrase', { passphrase })
  if (result?.verified !== true) throw failure('confirm-rejected', 'owner 口令没有通过核对')
  return result
}

/** 持锁的命令在同进程里拉起子命令：认环境变量，不重复抢操作锁。 */
async function withLockHeld(action) {
  const previous = process.env.TOKENWORKS_OPERATION_LOCK_HELD
  process.env.TOKENWORKS_OPERATION_LOCK_HELD = '1'
  try { return await action() } finally {
    if (previous === undefined) delete process.env.TOKENWORKS_OPERATION_LOCK_HELD
    else process.env.TOKENWORKS_OPERATION_LOCK_HELD = previous
  }
}

/** 子命令的输出走 stderr：插件命令自己的 JSON 文档独占 stdout。 */
async function quiet(action) {
  const sink = { write: chunk => { process.stderr.write(chunk); return true } }
  setOutput({ out: sink, err: process.stderr })
  try { return await action() } finally { setOutput() }
}

/** 重启 Host；起来了返回 true。 */
export async function restartHost() {
  const code = await withLockHeld(() => quiet(() => restart(['--json'])))
  return code === 0
}

/** 健康检查；健康返回 true。 */
export async function healthCheck() {
  const code = await withLockHeld(() => quiet(() => health(['--json'])))
  return code === 0
}
