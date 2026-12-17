#!/usr/bin/env node
// 装锁定版本的 pnpm 并核对 integrity。原先在 tools/Build-Desktop.ps1、ci/build-official-test.sh、
// ci/build-desktop-release.sh 各写一份（审计 1215 R6），这里是唯一的一份。
//
//   node tools/build/pinned-toolchain.mjs pnpm --prefix <目录> [--fresh] [--root <仓库根>]
//     成功时 stdout 只输出一行：<目录>/node_modules/.bin，调用方把它加到 PATH 最前面。npm 的输出走 stderr。
//     --fresh：先删掉 <目录> 下上次留下的 node_modules、package.json、package-lock.json 再装，不沿用之前作业装的 pnpm。
//
// 用的是运行本脚本的那个 node 自带的 npm（与 process.execPath 同一发行包），不走 PATH 上的 npm / npm.cmd：
// 调用方先让锁定的 Node 就位，再用它运行本脚本。npm 按源站的 integrity 校验压缩包，这里再把那个 integrity 钉到
// desktop.lock.json 的 pnpmIntegrity。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultRoot, readLock } from './lock.mjs'

// 官方 Node 发行包里 npm 的位置：Windows 在 node.exe 旁边，Linux / macOS 在 <前缀>/lib/node_modules。
export function npmCli(execPath = process.execPath, platform = process.platform) {
  const bin = dirname(realpathSync(execPath))
  const candidate = platform === 'win32'
    ? join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    : join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (!existsSync(candidate)) throw new Error(`npm is not where the Node distribution keeps it: ${candidate}`)
  return candidate
}

export function installedPnpmIntegrity(prefix) {
  const file = join(prefix, 'node_modules', '.package-lock.json')
  if (!existsSync(file)) return undefined
  return JSON.parse(readFileSync(file, 'utf8')).packages?.['node_modules/pnpm']?.integrity
}

const runNpm = args => spawnSync(process.execPath, [npmCli(), ...args], { stdio: ['ignore', 2, 2] })

export function installPnpm({ prefix, lock, fresh = false, run = runNpm }) {
  mkdirSync(resolve(prefix), { recursive: true })
  // 用真实路径：macOS 的临时目录在 /var 下，而 /var 是指向 /private/var 的链接。npm 按真实路径记包的位置，
  // 前缀若是链接路径，.package-lock.json 里的键就成了一长串 ../../private/var/…，不是 node_modules/pnpm，
  // integrity 核对找不到它（12-16 签名演练 12283 的 Mac 作业 49119）。
  prefix = realpathSync(resolve(prefix))
  if (fresh) {
    for (const stale of ['node_modules', 'package.json', 'package-lock.json']) rmSync(join(prefix, stale), { recursive: true, force: true })
  }
  const result = run(['install', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', `pnpm@${lock.pnpm}`])
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Pinned pnpm installation failed')
  // npm verifies the tarball against the registry's integrity; this pins that integrity to the lock.
  if (installedPnpmIntegrity(prefix) !== lock.pnpmIntegrity) throw new Error('pnpm integrity mismatch')
  return join(prefix, 'node_modules', '.bin')
}

function main(argv) {
  const [command, ...rest] = argv
  let prefix, fresh = false, root = defaultRoot
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--prefix') prefix = rest[++i]
    else if (rest[i] === '--fresh') fresh = true
    else if (rest[i] === '--root') root = resolve(rest[++i] ?? '')
    else throw new Error(`Unknown argument: ${rest[i]}`)
  }
  if (command !== 'pnpm' || !prefix) throw new Error('Usage: node tools/build/pinned-toolchain.mjs pnpm --prefix <dir> [--fresh] [--root <dir>]')
  process.stdout.write(`${installPnpm({ prefix, lock: readLock(root), fresh })}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exit(1) }
}
