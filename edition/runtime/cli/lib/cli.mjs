// 命令分发与退出码（§6.1）。
import { login, logout, whoami } from './commands/account.mjs'
import { configCommand } from './commands/config.mjs'
import { doctor, version } from './commands/doctor.mjs'
import { logs, restart, start, status, stop, url } from './commands/lifecycle.mjs'
import { plugin } from './commands/plugin.mjs'
import { remote } from './commands/remote.mjs'
import { rollback } from './commands/rollback.mjs'
import { service } from './commands/service.mjs'
import { update } from './commands/update.mjs'

const COMMANDS = {
  start, stop, restart, status, url, logs,
  login, logout, whoami,
  doctor, version, update, rollback,
  plugin, service,
  config: configCommand,
  remote,
}

const USAGE = `tokenworks — 词元工坊 Runtime（无头）

  start [--foreground] [--safe] [--port N] [--host IP] [--remote-passphrase-file <路径>]
  stop [--timeout 30]
  restart [--safe]
  status [--json]
  url [--token]
  logs [-f] [-n N]
  login [--profile ID]
  logout
  whoami
  doctor [--verify]
  version
  update [--check] [--yes] [--allow-blocked]
  rollback [--yes]
  plugin <参数>
  service install|uninstall|status
  config import <文件>
  remote init|status|pending|confirm <编号>|cancel <编号>|passphrase set|rotate

退出码：0 成功；1 失败；2 未运行（status/url/logs/whoami）；3 已运行或另一个操作正在进行（start/stop/restart/update/rollback/plugin）。`

/**
 * @param {string[]} argv
 * @returns {Promise<number>} 退出码
 */
export async function run(argv) {
  const [command, ...args] = argv
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(`${USAGE}\n`)
    return 0
  }
  const handler = COMMANDS[command]
  if (handler === undefined) {
    process.stderr.write(`不认识的命令：${command}\n${USAGE}\n`)
    return 1
  }
  try {
    return await handler(args)
  } catch (error) {
    process.stderr.write(`tokenworks: ${error?.message ?? error}\n`)
    if (error?.code === 'not-running') return 2
    if (error?.code === 'locked') return 3
    return 1
  }
}
