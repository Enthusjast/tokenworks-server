// plugin <参数>：转发 `dsh plugin --profile tokenworks`，PATH 前置自带的 pnpm（事实 7）。
import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { PROFILE_NAME, resolve } from '../paths.mjs'
import { requireInstalled } from '../session.mjs'

const err = line => process.stderr.write(`${line}\n`)

async function findPnpm(layout) {
  const candidates = [
    path.join(layout.primaryRuntime, 'dependencies', 'pnpm', 'bin', 'pnpm'),
    path.join(layout.primaryRuntime, 'dependencies', 'pnpm', 'pnpm'),
    path.join(layout.versionRoot, 'runtime', 'pnpm', 'bin', 'pnpm'),
  ]
  for (const candidate of candidates) {
    if (await access(candidate).then(() => true, () => false)) return candidate
  }
  return undefined
}

export async function plugin(args) {
  const layout = resolve()
  await requireInstalled(layout)
  const pnpm = await findPnpm(layout)
  if (pnpm === undefined) {
    err('安装里没有自带 pnpm；`tokenworks plugin` 需要它来管理 profile 的依赖。')
    return 1
  }
  const directories = [path.dirname(pnpm), path.dirname(layout.node)]
  const child = spawn(process.execPath, [layout.dshBin, 'plugin', '--profile', PROFILE_NAME, ...args], {
    stdio: 'inherit',
    env: { ...process.env, DSH_HOME: layout.dataHome, PATH: [...directories, process.env.PATH ?? ''].join(path.delimiter) },
  })
  const code = await new Promise(resolve => {
    child.on('exit', value => resolve(typeof value === 'number' ? value : 1))
    child.on('error', () => resolve(1))
  })
  return code
}
