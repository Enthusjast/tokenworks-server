// config import <文件>（P3）：没有原生文件选择框时，离线导入签名配置（§9）。
import path from 'node:path'
import { call } from '../host-client.mjs'
import { resolve } from '../paths.mjs'
import { hostSession } from '../session.mjs'

const out = line => process.stdout.write(`${line}\n`)
const err = line => process.stderr.write(`${line}\n`)

export async function configCommand(args) {
  const [action, file] = args
  if (action !== 'import' || file === undefined) {
    err('用法：tokenworks config import <文件>')
    return 1
  }
  const layout = resolve()
  const { session } = await hostSession(layout)
  const status = await call(session, 'tokenworksUpdates/importPath', { path: path.resolve(file), retryFailed: false })
  out(JSON.stringify(status, null, 2))
  // 导入被拒绝（签名、版本、文件类型）时 Host 会在状态里给 issue。
  return typeof status?.issue === 'string' && status.issue.length > 0 ? 1 : 0
}
