#!/usr/bin/env node
// 读 desktop.lock.json 并核对构建用到的字段格式。构建脚本的公共模块（tools/build/）都经这里读锁，
// 格式不对就在拉源码、装工具之前失败，而不是拿一个空值或半截哈希往下走。
//
//   node tools/build/lock.mjs get <字段> [--root <仓库根>]   打印一个字段（字符串原样，其他按 JSON）
//
// 锁定的 Node 就位之前不要用本脚本：那一步由 tools/Build-Desktop.ps1 的 Use-PinnedNode 和 sh 脚本里的 python3 完成，
// 不执行 PATH 上未经核对的 node。
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const HEX = n => new RegExp(`^[0-9a-f]{${n}}$`)
const RULES = {
  repository: value => typeof value === 'string' && /^(https:\/\/|file:\/\/)\S+$/.test(value),
  commit: value => typeof value === 'string' && HEX(40).test(value),
  node: value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value),
  pnpm: value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value),
  pnpmIntegrity: value => typeof value === 'string' && /^sha512-[A-Za-z0-9+/]+={0,2}$/.test(value),
  nodeWindowsSHA256: value => typeof value === 'string' && HEX(64).test(value),
  nodeLinuxSHA256: value => typeof value === 'string' && HEX(64).test(value),
  nodeMacArm64SHA256: value => typeof value === 'string' && HEX(64).test(value),
  nodeMacArm64BinarySHA256: value => typeof value === 'string' && HEX(64).test(value),
  productVersion: value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value),
}

export function readLock(root = defaultRoot) {
  const file = join(root, 'desktop.lock.json')
  const lock = JSON.parse(readFileSync(file, 'utf8'))
  for (const [field, valid] of Object.entries(RULES)) {
    if (!valid(lock[field])) throw new Error(`${file}: ${field} is missing or malformed`)
  }
  return lock
}

function main(argv) {
  const [command, field, ...rest] = argv
  let root = defaultRoot
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--root') root = resolve(rest[++i] ?? '')
    else throw new Error(`Unknown argument: ${rest[i]}`)
  }
  if (command !== 'get' || !field) throw new Error('Usage: node tools/build/lock.mjs get <field> [--root <dir>]')
  const lock = readLock(root)
  if (!(field in lock)) throw new Error(`desktop.lock.json has no ${field}`)
  const value = lock[field]
  process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exit(1) }
}
