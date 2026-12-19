// plugin <参数>：转发 `dsh plugin --profile tokenworks`。与桌面端有两处不同：
// 1. Runtime 默认不开放安装第三方插件（服务器安全基线，见 share/runtime.patch.yml）：只有只读查询会转给 pnpm，
//    改依赖的命令（add/install/update/remove/link/import/exec…）一律不执行。
// 2. 安装里的 pnpm 只有 pnpm.cjs / pnpm.mjs，没有可执行入口：按找到的入口生成一个 pnpm 垫片放进 PATH。
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, chmod, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { withOperationLock } from '../lock.mjs'
import { PROFILE_NAME, resolve } from '../paths.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { requireInstalled } from '../session.mjs'

const err = line => process.stderr.write(`${line}\n`)

/** 只读的 pnpm / dsh plugin 子命令；其余一律拒绝。 */
export const READ_ONLY_PLUGIN_COMMANDS = Object.freeze(['ls', 'list', 'why', 'outdated', 'audit', 'view', 'info', 'licenses', 'version-exemptions'])
/** 安装里可能出现的 pnpm 入口，按优先顺序。 */
const PNPM_ENTRIES = ['bin/pnpm.cjs', 'bin/pnpm.mjs', 'dist/pnpm.mjs', 'bin/pnpm', 'pnpm.cjs', 'pnpm.mjs', 'pnpm']

const shellQuote = value => `'${String(value).replaceAll("'", `'\\''`)}'`

/** 第一个不是选项的参数就是子命令；没有就是帮助。 */
export function pluginSubcommand(args) {
  for (const arg of args) {
    if (arg === '--' || arg.startsWith('-')) continue
    return arg
  }
  return null
}

/** 安装里的 pnpm 入口（给自带 Node 跑的脚本或可执行文件）；找不到返回 undefined。 */
export async function findPnpm(layout) {
  if (layout.versionRoot === null) return undefined
  for (const root of [path.join(layout.primaryRuntime, 'dependencies', 'pnpm'), path.join(layout.versionRoot, 'runtime', 'pnpm')]) {
    for (const candidate of PNPM_ENTRIES) {
      const file = path.join(root, candidate)
      if (await access(file).then(() => true, () => false)) return file
    }
  }
  return undefined
}

/**
 * 在状态目录里放一个 pnpm 垫片（0700 目录、0755 文件），内容随入口与 Node 变化重写。
 * @returns {Promise<string>} 垫片路径
 */
export async function ensurePnpmShim(layout, entry) {
  const directory = path.join(layout.stateHome, 'bin')
  const shim = path.join(directory, 'pnpm')
  const node = layout.node ?? process.execPath
  const text = `#!/bin/sh\n# 由 tokenworks plugin 生成：安装里的 pnpm 没有可执行入口。\nexec ${shellQuote(node)} ${shellQuote(entry)} "$@"\n`
  const current = await readFile(shim, 'utf8').catch(() => null)
  if (current !== text) {
    await ensurePrivateDir(directory)
    const temporary = `${shim}.${randomUUID()}.tmp`
    await writeFile(temporary, text, { mode: 0o755 })
    await rename(temporary, shim)
  }
  await chmod(shim, 0o755)
  return shim
}

/**
 * @param {string[]} args
 * @param {{spawnImpl?: typeof spawn}} [injected] 测试用：替换拉起 dsh 的方式
 */
export async function plugin(args, injected = {}) {
  const layout = resolve()
  await requireInstalled(layout)
  // 与 start / stop / restart / update 共用操作锁：查询也要读 profile 的依赖目录，不和别的命令交叉。
  return withOperationLock(layout, () => pluginUnlocked(layout, args, injected), { command: `plugin ${args.join(' ')}`.trim() })
}

async function pluginUnlocked(layout, args, { spawnImpl = spawn } = {}) {
  const subcommand = pluginSubcommand(args)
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
