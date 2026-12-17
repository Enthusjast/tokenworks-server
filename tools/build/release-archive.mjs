#!/usr/bin/env node
// 正式版在 Runner 上的归档：判断是否已归档、从归档恢复、写入归档。原先在 ci/build-desktop-release.ps1 与
// ci/build-desktop-release.sh 各写一份且行为不同（审计 1215 R6 D1、D2），这里是唯一的一份。
//
//   node tools/build/release-archive.mjs status  --archive <目录> --target <t> --prefix <p> [--prefix <p>...]
//     stdout：done | absent | incomplete
//   node tools/build/release-archive.mjs restore --archive <目录> --target <t> --prefix <p>... --version <v> --output <目录> [--sha512]
//   node tools/build/release-archive.mjs write   --archive <目录> --target <t> --prefix <p>... --version <v> --output <目录> [--sha512]
//     stdout：归档目录
//
// <目录>（--archive）是某个版本的归档目录（<归档根>/<版本>），<t> 是 win-x64、mac-arm64 或 linux-x64。
// 一个文件「属于本次构建」当且仅当文件名以某个 --prefix 开头；更新源 yml 这类没有版本号的文件，把整个文件名当前缀传。
// 安装包指扩展名为 .exe、.dmg、.zip、.AppImage 的文件，每个都要有 .sha256（格式「<hex>  <文件名>」）；--sha512 时
// 另要 base64 的 .sha512（Windows 用：发布脚本把它签进更新清单，Mac/Linux 的 sha512 在官方打包的 yml 里）。
//
// - status：有 <t>.done 即 done（写入最后一步才写它）；没有 .done、却已有属于本次构建的文件即 incomplete
//   （上次写到一半被杀，或切换前的旧 Windows 归档）：调用方必须失败、交给人工核对，不重建也不上传；否则 absent。
// - write：给 <output>/publish 里的安装包写 .sha256（及 .sha512）；publish 里有不属于本次构建的文件就失败（foreign 检查，
//   0.2.201、0.2.202 曾把旧包一起传上云盘）；写 <output>/version.txt；把 publish 拷进归档，替换归档里的 evidence/，
//   最后写 <t>.done。归档里已有 .done 或属于本次构建的文件时拒绝写。
// - restore：只在 done 时进行。清空 <output>/publish、evidence 后只拷属于本次构建的文件（归档里其他文件不带上，打警告），
//   逐个核对安装包的 .sha256（缺了也算失败），--sha512 时再核对 .sha512；拷 evidence（旧归档没有就警告）；写 version.txt。
//
// 「只有标签和 nightly 才允许从归档恢复、演练包已归档就报错」依赖 CI 变量，留在调用方。不读环境变量，路径全由调用方传入。
// 日志走 stderr，stdout 只有一行结果，失败非零退出。
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { EOL } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const TARGETS = ['win-x64', 'mac-arm64', 'linux-x64']
export const PACKAGE = /\.(exe|dmg|zip|AppImage)$/
const EVIDENCE = 'evidence'

const doneName = target => `${target}.done`
const ours = (name, prefixes) => prefixes.some(prefix => name.startsWith(prefix))

function hashFile(file, algorithm, encoding) {
  return createHash(algorithm).update(readFileSync(file)).digest(encoding)
}

function validate({ archive, target, prefixes }) {
  if (!archive) throw new Error('Pass --archive')
  if (!TARGETS.includes(target)) throw new Error(`--target must be one of ${TARGETS.join(', ')}`)
  if (!prefixes?.length || prefixes.some(prefix => !prefix || /[\\/]/.test(prefix))) throw new Error('Pass at least one --prefix (a file name prefix, no directories)')
}

function topLevelFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name).sort()
}

export function archiveStatus({ archive, target, prefixes }) {
  validate({ archive, target, prefixes })
  archive = resolve(archive)
  if (!existsSync(archive)) return 'absent'
  if (!statSync(archive).isDirectory()) throw new Error(`Release archive path is not a directory: ${archive}`)
  if (existsSync(join(archive, doneName(target)))) return 'done'
  return topLevelFiles(archive).some(name => ours(name, prefixes)) ? 'incomplete' : 'absent'
}

// 核对一个安装包的 .sha256（和 --sha512 时的 .sha512）。缺校验文件即失败。
function verifyPackage(dir, name, sha512) {
  const file = join(dir, name)
  const sumFile = `${file}.sha256`
  if (!existsSync(sumFile)) throw new Error(`${name} has no .sha256 in the archive; not uploading`)
  const [expected, listed] = readFileSync(sumFile, 'utf8').trim().split(/\s+/)
  if (listed !== undefined && listed.replace(/^\*/, '') !== name) throw new Error(`${name}.sha256 names ${listed}; not uploading`)
  if (!/^[0-9a-f]{64}$/.test(expected ?? '') || hashFile(file, 'sha256', 'hex') !== expected) throw new Error(`Archived ${name} does not match its checksum; not uploading`)
  if (sha512) {
    const sum512 = `${file}.sha512`
    if (!existsSync(sum512)) throw new Error(`${name} has no .sha512 in the archive; not uploading`)
    if (readFileSync(sum512, 'utf8').trim() !== hashFile(file, 'sha512', 'base64')) throw new Error(`Archived ${name} does not match its SHA-512; not uploading`)
  }
}

function freshDir(dir) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

export function restoreArchive({ archive, target, prefixes, version, output, sha512 = false, log = message => console.error(message) }) {
  validate({ archive, target, prefixes })
  if (!version) throw new Error('Pass --version')
  if (!output) throw new Error('Pass --output')
  const status = archiveStatus({ archive, target, prefixes })
  if (status !== 'done') throw new Error(`Release ${version} for ${target} is not completely archived at ${archive} (${status}); nothing restored`)
  archive = resolve(archive)
  output = resolve(output)
  const publish = join(output, 'publish')
  const evidence = join(output, EVIDENCE)
  freshDir(publish)
  freshDir(evidence)
  const names = topLevelFiles(archive).filter(name => !name.endsWith('.done'))
  const skipped = names.filter(name => !ours(name, prefixes))
  if (skipped.length) log(`Warning: ${archive} also holds files that are not this build; not restoring them: ${skipped.join(', ')}`)
  const restored = names.filter(name => ours(name, prefixes))
  const packages = restored.filter(name => PACKAGE.test(name))
  if (!packages.length) throw new Error(`${archive} has no installer for ${target}; not uploading`)
  for (const name of restored) copyFileSync(join(archive, name), join(publish, name))
  for (const name of packages) verifyPackage(publish, name, sha512)
  if (existsSync(join(archive, EVIDENCE))) cpSync(join(archive, EVIDENCE), evidence, { recursive: true })
  else log(`Warning: ${archive} has no evidence/ (archived before 0.2.205); the job keeps only the checksums`)
  writeFileSync(join(output, 'version.txt'), `${version}\n`)
  log(`Release ${version} for ${target} is already archived at ${archive}; restored it for upload without rebuilding`)
  return archive
}

export function writeArchive({ archive, target, prefixes, version, output, sha512 = false, log = message => console.error(message) }) {
  validate({ archive, target, prefixes })
  if (!version) throw new Error('Pass --version')
  if (!output) throw new Error('Pass --output')
  const status = archiveStatus({ archive, target, prefixes })
  if (status !== 'absent') throw new Error(`Release ${version} for ${target} is already archived at ${archive} (${status}); not overwriting it`)
  archive = resolve(archive)
  output = resolve(output)
  const publish = join(output, 'publish')
  const evidence = join(output, EVIDENCE)
  if (!existsSync(publish)) throw new Error(`${publish} does not exist`)
  if (!existsSync(evidence) || !readdirSync(evidence).length) throw new Error(`${evidence} is missing or empty: archive the source receipt and lock with the build`)
  const entries = readdirSync(publish, { withFileTypes: true })
  const foreign = entries.filter(entry => !entry.isFile() || !ours(entry.name, prefixes)).map(entry => entry.name)
  if (foreign.length) throw new Error(`publish/ holds files that are not this build: ${foreign.sort().join(', ')}`)
  const packages = entries.map(entry => entry.name).filter(name => PACKAGE.test(name)).sort()
  if (!packages.length) throw new Error(`publish/ has no installer for ${target}`)
  for (const name of packages) {
    const file = join(publish, name)
    // 与原先 shasum / Get-FileHash 写出的相同：「<hex>  <文件名>」加本平台换行。
    writeFileSync(`${file}.sha256`, `${hashFile(file, 'sha256', 'hex')}  ${name}${EOL}`)
    // Differential download (0.2.204 on): the release script signs this SHA-512 into the Windows update manifest.
    if (sha512) writeFileSync(`${file}.sha512`, hashFile(file, 'sha512', 'base64'))
  }
  writeFileSync(join(output, 'version.txt'), `${version}\n`)
  mkdirSync(archive, { recursive: true })
  for (const name of topLevelFiles(publish)) copyFileSync(join(publish, name), join(archive, name))
  // 证据也留一份：重试只补上传时，作业产物照样带着它（见 restore）。
  rmSync(join(archive, EVIDENCE), { recursive: true, force: true })
  cpSync(evidence, join(archive, EVIDENCE), { recursive: true })
  // 最后一步：有了它才算归档完成。
  writeFileSync(join(archive, doneName(target)), `${version}\n`)
  log(`Signed ${target} release ${version} archived at ${archive}`)
  return archive
}

export function parseArgs(argv) {
  const [command, ...rest] = argv
  const options = { prefixes: [] }
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    const value = () => {
      const next = rest[++i]
      if (next === undefined) throw new Error(`${arg} needs a value`)
      return next
    }
    if (arg === '--archive') options.archive = value()
    else if (arg === '--target') options.target = value()
    else if (arg === '--prefix') options.prefixes.push(value())
    else if (arg === '--version') options.version = value()
    else if (arg === '--output') options.output = value()
    else if (arg === '--sha512') options.sha512 = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return { command, options }
}

function main(argv) {
  const { command, options } = parseArgs(argv)
  if (command === 'status') process.stdout.write(`${archiveStatus(options)}\n`)
  else if (command === 'restore') process.stdout.write(`${restoreArchive(options)}\n`)
  else if (command === 'write') process.stdout.write(`${writeArchive(options)}\n`)
  else throw new Error('Usage: node tools/build/release-archive.mjs (status|restore|write) --archive <dir> --target <t> --prefix <p>... [--version <v> --output <dir>] [--sha512]')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exit(1) }
}
