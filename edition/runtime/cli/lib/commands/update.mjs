// update（§13）：拉签名清单、验签、下载并核对、原子切换 current、健康检查失败就切回。
// 数据目录不动；只保留当前版本和升级前的那一版。
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { withOperationLock } from '../lock.mjs'
import { parseOptions } from '../options.mjs'
import { resolve } from '../paths.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { softwareUpdateSource, verifiedSoftwareRelease } from '../software-update-protocol.mjs'
import { verifyPackageTree } from '../verify-package.mjs'
import { versions } from './doctor.mjs'

const out = line => process.stdout.write(`${line}\n`)
const err = line => process.stderr.write(`${line}\n`)
const failure = (code, message) => Object.assign(new Error(message), { code })
const TARGET = 'runtime-linux-x64'
const MANIFEST_NAME = `latest-${TARGET}.json`

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return undefined }
}

async function fetchBuffer(fetchImpl, url, limit) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw failure('update-unavailable', `取 ${url} 失败：HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > limit) throw failure('update-unavailable', `${url} 超过大小上限`)
  return bytes
}

function runCli(entry, args) {
  return new Promise(resolve => {
    // 持锁的 update 拉起的子命令不抢操作锁。
    const child = spawn(process.execPath, [entry, ...args], { stdio: 'inherit', env: { ...process.env, TOKENWORKS_OPERATION_LOCK_HELD: '1' } })
    child.on('exit', code => resolve(typeof code === 'number' ? code : 1))
    child.on('error', () => resolve(1))
  })
}

function extractTarball(archive, directory) {
  return new Promise(resolve => {
    const child = spawn('tar', ['--zstd', '-xf', archive, '-C', directory], { stdio: 'inherit' })
    child.on('exit', code => resolve(code === 0))
    child.on('error', () => resolve(false))
  })
}

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  const answer = await new Promise(resolveQuestion => rl.question(question, resolveQuestion))
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

/** 原子切换 current：先建临时符号链接，再改名覆盖。 */
async function switchCurrent(prefix, target) {
  const temporary = path.join(prefix, `.current-${randomUUID()}`)
  await symlink(target, temporary)
  try { await rename(temporary, path.join(prefix, 'current')) } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

/** 只留当前版本和升级前的那一版（回退用）；其余版本目录删掉。 */
async function pruneVersions(prefix, keep) {
  const root = path.join(prefix, 'versions')
  const kept = new Set(keep.map(directory => path.resolve(directory)))
  for (const name of await readdir(root).catch(() => [])) {
    if (name.startsWith('.')) continue
    const directory = path.join(root, name)
    if (kept.has(path.resolve(directory))) continue
    const info = await stat(directory).catch(() => null)
    if (info?.isDirectory() === true) await rm(directory, { recursive: true, force: true })
  }
}

/**
 * @param {string[]} args
 * @param {{fetchImpl?: typeof fetch, run?: (entry: string, args: string[]) => Promise<number>,
 *   extract?: (archive: string, directory: string) => Promise<boolean>}} [injected] 测试用
 */
export async function update(args, injected = {}) {
  const options = parseOptions(args, { booleans: ['check', 'yes'] })
  const layout = resolve()
  if (layout.versionRoot === null) { err('没有找到安装目录。'); return 1 }
  // --check 只读，不占操作锁；真升级从下载到健康检查都在锁里，期间别的 start/stop/restart 立刻失败。
  if (options.check === true) return updateUnlocked(layout, options, injected)
  return withOperationLock(layout, () => updateUnlocked(layout, options, injected), { command: `update ${args.join(' ')}`.trim() })
}

async function updateUnlocked(layout, options, { fetchImpl = fetch, run = runCli, extract = extractTarball } = {}) {
  const publisher = await readJson(path.join(layout.versionRoot, 'share', 'runtime-updates.json'))
  if (publisher === undefined) { err('安装里没有 share/runtime-updates.json。'); return 1 }
  if (typeof publisher.publicKey !== 'string' || publisher.publicKey.length === 0) {
    err('更新源还没有配置公钥（share/runtime-updates.json 的 publicKey）；按 edition/runtime/README.md「更新源与发行」生成并填入。')
    return 1
  }
  const channel = typeof publisher.channel === 'string' ? publisher.channel : 'stable'
  const baseURL = String(publisher.baseURL).replace(/\/$/, '')
  let source
  try {
    source = softwareUpdateSource({
      manifestURL: `${baseURL}/${channel}/${MANIFEST_NAME}`,
      publicKey: publisher.publicKey,
      ...(typeof publisher.backupPublicKey === 'string' && publisher.backupPublicKey.length > 0 ? { backupPublicKey: publisher.backupPublicKey } : {}),
      distribution: publisher.distribution,
      target: TARGET,
    })
  } catch (error) { err(`更新源配置无效：${error?.message ?? error}`); return 1 }

  const installed = await versions(layout)
  const accepted = await readJson(layout.updateFile)
  let release
  try {
    const manifestURL = `${source.baseURL}/${channel}/${MANIFEST_NAME}`
    const [body, signature] = await Promise.all([
      fetchBuffer(fetchImpl, manifestURL, 1024 * 1024),
      fetchBuffer(fetchImpl, `${manifestURL}.sig`, 1024),
    ])
    release = verifiedSoftwareRelease(body, signature, {
      source, selectedChannel: channel, currentVersion: installed.version,
      highestVersion: typeof accepted?.highestVersion === 'string' ? accepted.highestVersion : null,
      now: Date.now(),
    })
  } catch (error) {
    err(`更新清单没有通过校验：${error?.message ?? error}${error?.code ? `（${error.code}）` : ''}`)
    return 1
  }
  if (release.format !== 'runtime-tarball') { err(`清单里的产物不是 Runtime 包（${release.format}）。`); return 1 }
  if (!release.available) { out(`已是最新版本 ${installed.version}。`); return 0 }
  out(`可升级：${installed.version} → ${release.version}`)
  out(`  ${release.artifact.url}`)
  out(`  ${release.artifact.bytes} 字节，SHA-256 ${release.artifact.sha256}`)
  if (options.check === true) return 0
  if (options.yes !== true && !(await confirm('现在升级？[y/N] '))) { out('已取消。'); return 0 }

  const versionsRoot = path.join(layout.prefix, 'versions')
  const staging = path.join(versionsRoot, `.staging-${release.version}-${randomUUID()}`)
  const target = path.join(versionsRoot, release.version)
  await mkdir(staging, { recursive: true, mode: 0o700 })
  try {
    const archive = path.join(staging, release.artifact.fileName)
    const response = await fetchImpl(release.artifact.url, { signal: AbortSignal.timeout(30 * 60_000) })
    if (!response.ok || response.body === null) throw failure('download-failed', `下载失败：HTTP ${response.status}`)
    const sha256 = createHash('sha256')
    const sha512 = createHash('sha512')
    let bytes = 0
    const sink = createWriteStream(archive, { mode: 0o600 })
    for await (const chunk of response.body) {
      sha256.update(chunk)
      sha512.update(chunk)
      bytes += chunk.length
      if (!sink.write(chunk)) await once(sink, 'drain')
    }
    sink.end()
    await once(sink, 'finish')
    if (bytes !== release.artifact.bytes || sha256.digest('hex') !== release.artifact.sha256) {
      throw failure('download-mismatch', '下载的文件与清单里的长度或 SHA-256 不一致')
    }
    if (release.artifact.sha512 !== undefined && sha512.digest('base64') !== release.artifact.sha512) {
      throw failure('download-mismatch', '下载的文件与清单里的 SHA-512 不一致')
    }

    const unpacked = path.join(staging, 'unpacked')
    await mkdir(unpacked, { recursive: true, mode: 0o700 })
    if (!(await extract(archive, unpacked))) throw failure('extract-failed', '解包失败（需要支持 --zstd 的 tar 和 zstd）')

    // 整棵树按包内清单核对：每个文件的大小与摘要一致，没有清单外的文件、符号链接或别的特殊文件。
    const verified = await verifyPackageTree(unpacked).catch(error => { throw failure('package-invalid', error?.message ?? String(error)) })
    out(`已按包内清单核对 ${verified.files} 个文件。`)

    await rm(target, { recursive: true, force: true })
    await rename(unpacked, target)
    await switchCurrent(layout.prefix, target)
    out(`已切换到 ${release.version}。`)
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    err(`升级失败：${error?.message ?? error}${error?.code ? `（${error.code}）` : ''}`)
    return 1
  }
  await rm(staging, { recursive: true, force: true }).catch(() => {})

  const entry = path.join(target, 'bin', 'tokenworks.mjs')
  const healthy = (await run(entry, ['restart'])) === 0 && (await run(entry, ['status'])) === 0 && (await run(entry, ['doctor'])) === 0
  if (!healthy) {
    err('新版本没有通过健康检查，切回上一版。')
    await switchCurrent(layout.prefix, layout.versionRoot)
    await run(path.join(layout.versionRoot, 'bin', 'tokenworks.mjs'), ['restart'])
    return 1
  }
  await ensurePrivateDir(layout.stateHome)
  await writeFile(layout.updateFile, `${JSON.stringify({ highestVersion: release.version }, null, 2)}\n`, { mode: 0o600 })
  await pruneVersions(layout.prefix, [target, layout.versionRoot])
  out(`已升级到 ${release.version}。`)
  return 0
}
