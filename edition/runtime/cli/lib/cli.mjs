// 命令分发、退出码与统一的错误输出（§6.1、§9.2、§9.3、§9.4）。
import { login, logout, whoami } from './commands/account.mjs'
import { api } from './commands/api.mjs'
import { approvals } from './commands/approvals.mjs'
import { component } from './commands/component.mjs'
import { connector } from './commands/connector.mjs'
import { COMMAND_NAMES, completion } from './commands/completion.mjs'
import { configCommand } from './commands/config.mjs'
import { doctor, version } from './commands/doctor.mjs'
import { health } from './commands/health.mjs'
import { logs, restart, start, status, stop, url } from './commands/lifecycle.mjs'
import { plugin } from './commands/plugin.mjs'
import { proxyCheck } from './commands/proxy.mjs'
import { remote } from './commands/remote.mjs'
import { rollback } from './commands/rollback.mjs'
import { service } from './commands/service.mjs'
import { supportBundle } from './commands/support.mjs'
import { token } from './commands/token.mjs'
import { uninstall } from './commands/uninstall.mjs'
import { update } from './commands/update.mjs'
import { watch } from './commands/watch.mjs'
import { EXIT, errorDocument, exitCodeOf, failure } from './errors.mjs'
import { emitJson, err, out } from './output.mjs'
import { instanceIdOf } from './paths.mjs'
import { setInputPolicy } from './prompt.mjs'

const COMMANDS = {
  start, stop, restart, status, url, logs, health,
  login, logout, whoami,
  doctor, version, update, rollback, token,
  plugin, service,
  config: configCommand,
  remote, approvals, api, watch, 'proxy-check': proxyCheck, component, connector,
  'support-bundle': supportBundle,
  uninstall,
  completion,
}
// 补全脚本里的命令表与这里必须一致：少一个实现就是 bug。
for (const name of COMMAND_NAMES) {
  if (name !== 'help' && typeof COMMANDS[name] !== 'function') throw new Error(`命令表里有 ${name}，但没有实现`)
}

const USAGE = `tokenworks — 词元工坊 Runtime（无头）

  start [--foreground] [--safe] [--port N] [--host IP] [--remote-passphrase-file <路径>] [--allow-insecure-http]
  stop [--timeout 30]
  restart [--safe]
  status [--json]
  url [--token]
  logs [-f] [-n N]
  health [--json]
  login [--profile ID] [--callback-url <地址>|-]
  logout
  whoami [--json]
  doctor [--verify] [--json]
  version [--json]
  update [--check] [--yes] [--allow-blocked]
  rollback [--to VERSION] [--yes]
  token rotate
  plugin list|install <名字>[@版本]|remove <名字>|doctor <包>|audit|new <名字>|validate <目录>|test <目录>
  plugin ls|why|outdated|view|info|licenses|version-exemptions <参数>
  service install|uninstall|status
  config get [KEY] | set KEY VALUE | unset KEY | import <文件>
  remote init|status|pending|confirm <序号>|cancel <序号>|passphrase set|rotate
  approvals list|allow <id>|deny <id>
  api status [--json]
  api token create --name <名字> --scope <a,b> [--ttl <秒|1h|30m|7d>] [--workspace-root <目录>]… [--json]
  api token list [--json]
  api token revoke <id> [--json]
  connector status|pending|confirm <序号> [--allow a,b]|cancel <序号>|devices|revoke <deviceId>|grant <deviceId> <a,b>
  watch [--json] [--since N] [--timeout 秒] [--once]
  proxy-check [--url <地址>] [--json]
  component list | install <id> | remove <id> | verify
  support-bundle [--output <文件>]
  uninstall [--purge] [--yes]
  completion bash|zsh|fish

通用选项：--json（或 --output json）输出 JSON 文档；--yes 代替确认；--no-input 不提问；
--passphrase-stdin 让口令从标准输入读。口令不要放进命令行参数。
--instance <编号> 选定实例（多实例；不写就是 default）。
退出码：0 成功；1 失败；2 未运行或资源不存在；3 已运行或状态冲突；10 update --check 发现新版本；
11 更新源过期；12 更新签名无效；13 环境不满足；14 需要交互确认。`

/** 与具体命令无关的全局开关：入口统一摘掉，命令各自的选项解析不必都认得。 */
const GLOBAL_FLAGS = new Set(['--no-input', '--passphrase-stdin'])

/** 这次调用有没有要 JSON（决定错误怎么输出）。 */
const wantsJson = args => args.includes('--json')
  || args.some((arg, index) => arg === '--output=json' || (arg === '--output' && args[index + 1] === 'json'))

/**
 * 全局开关 --instance <编号>（§4.1）：摘出来写进环境，命令与它拉起的监督进程都按这个编号解析布局。
 * 编号在这里就校验：写错的编号不能落到命令里才发现。
 */
function takeInstance(args) {
  const rest = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--instance') {
      const value = args[++index]
      if (value === undefined) throw failure('usage', '--instance 需要一个实例编号')
      process.env.TOKENWORKS_INSTANCE = value
    } else if (arg.startsWith('--instance=')) {
      process.env.TOKENWORKS_INSTANCE = arg.slice('--instance='.length)
    } else {
      rest.push(arg)
    }
  }
  instanceIdOf(process.env)
  return rest
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>} 退出码
 */
export async function run(argv) {
  const [command, ...rest] = argv
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    out(USAGE)
    return EXIT.ok
  }
  setInputPolicy({ noInput: rest.includes('--no-input'), stdinSecrets: rest.includes('--passphrase-stdin') })
  const json = wantsJson(rest)
  try {
    const args = takeInstance(rest.filter(arg => !GLOBAL_FLAGS.has(arg)))
    const handler = COMMANDS[command]
    if (handler === undefined) throw failure('unknown-command', `不认识的命令：${command}`)
    const code = await handler(args)
    return Number.isInteger(code) ? code : EXIT.ok
  } catch (error) {
    if (json) {
      emitJson(errorDocument(error))
    } else {
      err(`tokenworks: ${error?.message ?? error}`)
      if (error?.code === 'usage' || error?.code === 'unknown-command') err(USAGE)
    }
    return exitCodeOf(error)
  }
}
