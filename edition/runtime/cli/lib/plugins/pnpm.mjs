// 插件命令共用的 pnpm（安装里的 pnpm 只有 pnpm.cjs / pnpm.mjs，没有可执行入口）：
// 找到入口 → 在状态目录里生成垫片 → 把垫片目录放在 PATH 最前面再跑。
// 只读转发（commands/plugin.mjs）与安装流程（plugins/install.mjs）用的是同一份。
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, chmod, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { failure } from '../errors.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'

/** 安装里可能出现的 pnpm 入口，按优先顺序。 */
const PNPM_ENTRIES = ['bin/pnpm.cjs', 'bin/pnpm.mjs', 'dist/pnpm.mjs', 'bin/pnpm', 'pnpm.cjs', 'pnpm.mjs', 'pnpm']

const shellQuote = value => `'${String(value).replaceAll("'", `'\\''`)}'`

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

/** 跑 pnpm 时的环境：DSH_HOME 指向数据目录，垫片与自带 Node 在 PATH 最前面。 */
export function pnpmEnvironment(layout, shim) {
  const directories = [path.dirname(shim), path.dirname(layout.node ?? process.execPath)]
  return { ...process.env, DSH_HOME: layout.dataHome, PATH: [...directories, process.env.PATH ?? ''].join(path.delimiter) }
}

/**
 * 在指定目录里跑一次 pnpm，输出收进内存（调用方决定往哪里写，JSON 模式下不能污染 stdout）。
 * @param {{versionRoot: string|null, stateHome: string, dataHome: string, node: string|null, primaryRuntime: string|null}} layout
 * @param {string[]} argv
 * @param {{cwd?: string, spawnImpl?: typeof spawn}} [options]
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
export async function runPnpm(layout, argv, { cwd, spawnImpl = spawn } = {}) {
  const entry = await findPnpm(layout)
  if (entry === undefined) throw failure('no-pnpm', '安装里没有自带 pnpm；`tokenworks plugin` 需要它来管理 profile 的依赖。')
  const shim = await ensurePnpmShim(layout, entry)
  const child = spawnImpl(shim, argv, { cwd, env: pnpmEnvironment(layout, shim), stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding?.('utf8')
  child.stdout?.on?.('data', chunk => { stdout += chunk })
  child.stderr?.setEncoding?.('utf8')
  child.stderr?.on?.('data', chunk => { stderr += chunk })
  const code = await new Promise(resolve => {
    child.on('exit', value => resolve(typeof value === 'number' ? value : 1))
    child.on('error', () => resolve(1))
  })
  return { code, stdout, stderr }
}
