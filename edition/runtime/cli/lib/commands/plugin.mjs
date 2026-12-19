// plugin <参数>：
// 1. TokenWorks 自己的插件命令（install / add / remove / list / doctor / audit / new / validate / test）在这里实现，
//    装机、卸载全程走隔离的 profile 目录、lockfile 与审计（计划 §11.1–§11.3）。
// 2. 其余只读查询（ls、why、outdated…）照旧转发 `dsh plugin --profile tokenworks`；改依赖的命令一律拒绝。
// 安装里的 pnpm 只有 pnpm.cjs / pnpm.mjs，没有可执行入口：按找到的入口生成一个 pnpm 垫片放进 PATH。
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { withOperationLock } from '../lock.mjs'
import { err } from '../output.mjs'
import { PROFILE_NAME, resolve } from '../paths.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { auditCommand } from '../plugins/audit.mjs'
import { doctorPluginCommand, listPluginsCommand } from '../plugins/doctor.mjs'
import { downloadTarball } from '../plugins/download.mjs'
import { healthCheck, restartHost, verifyOwnerPassphrase } from '../plugins/host-control.mjs'
import { installPlugin, removePlugin } from '../plugins/install.mjs'
import { ensurePnpmShim, findPnpm, runPnpm } from '../plugins/pnpm.mjs'
import { resolveFromRegistry } from '../plugins/registry.mjs'
import { newPluginCommand, testPluginCommand, validatePluginCommand } from '../plugins/sdk.mjs'
import { confirm, readSecret } from '../prompt.mjs'
import { requireInstalled } from '../session.mjs'

export { ensurePnpmShim, findPnpm }

/** 只读的 pnpm / dsh plugin 子命令；其余一律拒绝。 */
export const READ_ONLY_PLUGIN_COMMANDS = Object.freeze(['ls', 'list', 'why', 'outdated', 'audit', 'view', 'info', 'licenses', 'version-exemptions'])

/** TokenWorks 自己实现的子命令：先于只读转发拦截。 */
const MANAGED_PLUGIN_COMMANDS = Object.freeze(['install', 'add', 'remove', 'list', 'doctor', 'audit', 'new', 'validate', 'test'])

/** 第一个不是选项的参数就是子命令；没有就是帮助。 */
export function pluginSubcommand(args) {
  for (const arg of args) {
    if (arg === '--' || arg.startsWith('-')) continue
    return arg
  }
  return null
}

/** 去掉子命令本身，剩下的交给子命令自己的选项解析。 */
function withoutSubcommand(args) {
  const rest = [...args]
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]
    if (arg === '--' || arg.startsWith('-')) continue
    rest.splice(index, 1)
    return rest
  }
  return rest
}

/**
 * 安装流程的接缝：解析、下载、pnpm、owner 口令、重启与健康检查都可以在测试里换掉。
 * @param {object} layout
 * @param {Record<string, Function>} [injected]
 */
function seams(layout, injected = {}) {
  const pnpm = injected.pnpmImpl ?? ((argv, options = {}) => runPnpm(layout, argv, options))
  return {
    pnpm,
    resolveMetadata: injected.resolveImpl ?? (async request => resolveFromRegistry(request, { pnpm, cwd: await ensurePrivateDir(layout.stateHome) })),
    download: injected.downloadImpl ?? downloadTarball,
    readSecret: injected.readSecretImpl ?? readSecret,
    verifyOwner: injected.verifyOwnerImpl ?? (passphrase => verifyOwnerPassphrase(layout, passphrase)),
    confirm: injected.confirmImpl ?? confirm,
    restart: injected.restartImpl ?? restartHost,
    health: injected.healthImpl ?? healthCheck,
    spawn: injected.spawnImpl ?? spawn,
    user: injected.userImpl ?? (() => os.userInfo().username),
    now: injected.nowImpl ?? (() => new Date()),
  }
}

async function runManaged(layout, subcommand, args, injected) {
  const rest = withoutSubcommand(args)
  const deps = seams(layout, injected)
  switch (subcommand) {
    case 'install':
    case 'add':
      return installPlugin(layout, rest, deps)
    case 'remove':
      return removePlugin(layout, rest, deps)
    case 'list':
      return listPluginsCommand(layout, rest)
    case 'doctor':
      return doctorPluginCommand(layout, rest)
    case 'audit':
      return auditCommand(layout, rest)
    case 'new':
      return newPluginCommand(layout, rest)
    case 'validate':
      return validatePluginCommand(rest)
    case 'test':
      return testPluginCommand(rest, { spawn: deps.spawn })
    default:
      throw new Error(`没有实现的插件子命令：${subcommand}`)
  }
}

/**
 * @param {string[]} args
 * @param {Record<string, Function>} [injected] 测试用：替换拉起 dsh / pnpm、registry、下载、owner 口令、重启与健康检查的方式
 */
export async function plugin(args, injected = {}) {
  const layout = resolve()
  await requireInstalled(layout)
  // 与 start / stop / restart / update 共用操作锁：查询也要读 profile 的依赖目录，不和别的命令交叉。
  return withOperationLock(layout, () => pluginUnlocked(layout, args, injected), { command: `plugin ${args.join(' ')}`.trim() })
}

async function pluginUnlocked(layout, args, injected = {}) {
  const { spawnImpl = spawn } = injected
  const subcommand = pluginSubcommand(args)
  if (subcommand !== null && MANAGED_PLUGIN_COMMANDS.includes(subcommand)) {
    return runManaged(layout, subcommand, args, injected)
  }
  if (subcommand !== null && !READ_ONLY_PLUGIN_COMMANDS.includes(subcommand)) {
    err(`Runtime 默认不开放安装第三方插件：\`tokenworks plugin ${subcommand}\` 不会执行。`)
    err(`可以查询：${READ_ONLY_PLUGIN_COMMANDS.join('、')}。`)
    return 1
  }
  const entry = await findPnpm(layout)
  if (entry === undefined) {
    err('安装里没有自带 pnpm；`tokenworks plugin` 需要它来管理 profile 的依赖。')
    return 1
  }
  const shim = await ensurePnpmShim(layout, entry)
  const directories = [path.dirname(shim), path.dirname(layout.node ?? process.execPath)]
  const child = spawnImpl(process.execPath, [layout.dshBin, 'plugin', '--profile', PROFILE_NAME, ...args], {
    stdio: 'inherit',
    env: { ...process.env, DSH_HOME: layout.dataHome, PATH: [...directories, process.env.PATH ?? ''].join(path.delimiter) },
  })
  const code = await new Promise(resolve => {
    child.on('exit', value => resolve(typeof value === 'number' ? value : 1))
    child.on('error', () => resolve(1))
  })
  return code
}
