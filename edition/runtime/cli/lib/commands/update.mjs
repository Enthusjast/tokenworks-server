// update（§8）：拉签名清单、验签、下载并核对、安全解包、按包内清单核对整棵树、原子切换 current，
// 然后把新版本拉起来做健康检查；新版本在同样的环境里跑不起来就切回上一版。
// 数据目录不动；只保留当前版本和升级前的那一版。
//
// 整个升级是一个事务，每一步都记在 update-journal.json 里（阶段见 lib/update-journal.mjs）。
// 失败时保留 journal 和旧版本，把坏版本记进屏蔽表、清掉失败的 target；
// 回退本身失败就停手（rollback-failed），不再自动清理，doctor 会说明怎么手工恢复。
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream, openSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { extractArchive } from '../archive.mjs'
import { readConfig } from '../config.mjs'
import { freeBytes } from '../disk.mjs'
import { EXIT, failure } from '../errors.mjs'
import { withOperationLock } from '../lock.mjs'
import { restoreMigrations } from '../migrations.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { confirm } from '../prompt.mjs'
import { runningState } from '../state.mjs'
import { softwareUpdateSource, verifiedSoftwareRelease } from '../software-update-protocol.mjs'
import { SWITCHED_PHASES, TERMINAL_PHASES, readUpdateJournal, writeUpdateJournal } from '../update-journal.mjs'
import { verifyPackageTree } from '../verify-package.mjs'
import { restoreComponents } from './component.mjs'
import { versions } from './doctor.mjs'
import { serviceActive } from './service.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
export const TARGET = 'runtime-linux-x64'
export const MANIFEST_NAME = `latest-${TARGET}.json`
const MiB = 1024 * 1024
/** 下载前要留出的空间：压缩包 + 解压后的大约三倍 + 256 MiB 余量。 */
const SPACE_FACTOR = 3
const SPACE_SLACK = 256 * MiB

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return undefined }
}

const formatBytes = bytes => `${(bytes / MiB).toFixed(1)} MiB`

/** 下载进度：只在 stderr 是终端时逐段刷新，管道与日志里不留。 */
function progressReporter(total) {
  if (process.stderr.isTTY !== true) return () => {}
  let shown = -5
  return bytes => {
    const percent = Math.floor(bytes / total * 100)
    if (percent < shown + 5) return
    shown = percent
    process.stderr.write(`\r下载 ${percent}%（${formatBytes(bytes)} / ${formatBytes(total)}）`)
  }
}

async function readUpdateState(layout) {
  const raw = await readJson(layout.updateFile)
  return {
    highestVersion: typeof raw?.highestVersion === 'string' ? raw.highestVersion : null,
    blocked: Array.isArray(raw?.blocked) ? raw.blocked.filter(entry => typeof entry?.version === 'string' && typeof entry?.reason === 'string') : [],
  }
}

async function writeUpdateState(layout, state) {
  await ensurePrivateDir(layout.stateHome)
  await writeFile(layout.updateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
}

async function blockVersion(layout, version, reason) {
  const state = await readUpdateState(layout)
  if (state.blocked.some(entry => entry.version === version)) return
  await writeUpdateState(layout, { ...state, blocked: [...state.blocked, { version, reason, at: new Date().toISOString() }] })
}

/** @param {{quiet?: boolean}} [options] quiet：子命令的话写到 stderr（JSON 模式下 stdout 只留文档） */
export function runCli(entry, args, { quiet = false } = {}) {
  return new Promise(resolve => {
    // 持锁的 update 拉起的子命令不抢操作锁。
    const stdio = quiet ? ['inherit', process.stderr, 'inherit'] : 'inherit'
    const child = spawn(process.execPath, [entry, ...args], { stdio, env: { ...process.env, TOKENWORKS_OPERATION_LOCK_HELD: '1' } })
    child.on('exit', code => resolve(typeof code === 'number' ? code : 1))
    child.on('error', () => resolve(1))
  })
}

/** 原子切换 current：先建临时符号链接，再改名覆盖。 */
export async function switchCurrent(prefix, target) {
  const temporary = path.join(prefix, `.current-${randomUUID()}`)
  await symlink(target, temporary)
  try { await rename(temporary, path.join(prefix, 'current')) } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

/** 只留当前版本和升级前的那一版（回退用）；其余版本目录删掉。 */
export async function pruneVersions(prefix, keep) {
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

/** 上次升级没走完留下的临时目录：操作锁保证此刻没有别的升级在跑，留下的都是垃圾。 */
async function cleanStaging(layout) {
  const root = path.join(layout.prefix, 'versions')
  for (const name of await readdir(root).catch(() => [])) {
    if (name.startsWith('.staging-')) await rm(path.join(root, name), { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * 流式下载：服务器声明的长度、实际收到的字节数都不能超过清单里的字节数，超过立即中止。
 * @returns {Promise<{bytes: number, sha256: string, sha512: string}>} 收到的长度与摘要，由调用方对照清单
 */
export async function download(fetchImpl, artifact, archive, onProgress) {
  const response = await fetchImpl(artifact.url, { signal: AbortSignal.timeout(30 * 60_000) })
  if (!response.ok || response.body === null) throw failure('download-failed', `下载失败：HTTP ${response.status}`)
  const declared = Number(response.headers?.get?.('content-length') ?? NaN)
  if (Number.isFinite(declared) && declared > artifact.bytes) {
    throw failure('download-too-large', `服务器声明的长度 ${declared} 字节超过清单里的 ${artifact.bytes} 字节`)
  }
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  let bytes = 0
  // 先同步建好文件再交给流：让流自己异步 open 的话，中途超限、临时目录被删掉之后 open 才报 ENOENT，
  // 那时没有人接这个错误。写失败的错误也接住，等 finish 之后统一报。
  const sink = createWriteStream(archive, { fd: openSync(archive, 'wx', 0o600) })
  let sinkError = null
  sink.on('error', error => { sinkError = error })
  try {
    for await (const chunk of response.body) {
      bytes += chunk.length
      if (bytes > artifact.bytes) throw failure('download-too-large', `下载的内容超过清单里的 ${artifact.bytes} 字节`)
      sha256.update(chunk)
      sha512.update(chunk)
      if (!sink.write(chunk)) await once(sink, 'drain')
      onProgress(bytes, artifact.bytes)
    }
    sink.end()
    await once(sink, 'finish')
  } catch (error) {
    sink.destroy()
    throw error
  }
  if (sinkError !== null) throw failure('download-failed', `写入 ${archive} 失败：${sinkError.message}`)
  return { bytes, sha256: sha256.digest('hex'), sha512: sha512.digest('base64') }
}

/** 下载到的文件与清单里的长度、摘要是否一致；不一致说明原因。 */
export function mismatch(received, artifact) {
  if (received.bytes !== artifact.bytes || received.sha256 !== artifact.sha256) return '下载的文件与清单里的长度或 SHA-256 不一致'
  if (artifact.sha512 !== undefined && received.sha512 !== artifact.sha512) return '下载的文件与清单里的 SHA-512 不一致'
  return null
}

/**
 * 升级前的运行状态：更新后照着它恢复（更新前在跑就恢复跑，更新前停着就保持停着）。
 * 端口、host、safe 模式、口令文件取自状态文件与配置——`start --port` 可以和配置不同。
 */
export async function captureRuntime(layout) {
  const config = await readConfig(layout).catch(() => null)
  const { running, state } = await runningState(layout)
  const url = typeof state?.baseURL === 'string' ? new URL(state.baseURL) : null
  const options = state?.options ?? {}
  return {
    running,
    instanceId: layout.instanceId,
    port: url === null ? (config?.port ?? null) : Number(url.port),
    host: url === null ? (config?.host ?? null) : url.hostname.replace(/^\[|\]$/g, ''),
    tls: config?.tls != null,
    safe: options.safe === true,
    allowInsecureHttp: options.allowInsecureHttp === true || config?.allowInsecureHttp === true,
    remotePassphraseFile: options.remotePassphraseFile ?? config?.remotePassphraseFile ?? null,
    publicUrl: config?.publicUrl ?? null,
    trustedHosts: config?.trustedHosts ?? [],
    systemd: serviceActive(),
  }
}

/** 恢复运行时沿用升级前的启动参数；实例本来没在跑时端口与地址就是配置里的那一份，不必再指定。 */
export function startArgs(runtime) {
  const args = []
  if (runtime.running === true && Number.isInteger(runtime.port)) args.push('--port', String(runtime.port))
  if (runtime.running === true && typeof runtime.host === 'string' && runtime.host.length > 0) args.push('--host', runtime.host)
  if (runtime.safe === true) args.push('--safe')
  if (runtime.allowInsecureHttp === true) args.push('--allow-insecure-http')
  if (typeof runtime.remotePassphraseFile === 'string' && runtime.remotePassphraseFile.length > 0) args.push('--remote-passphrase-file', runtime.remotePassphraseFile)
  return args
}

/**
 * 让某个版本跑起来并确认它在跑。systemd 托管时由 systemd 重启，不和它抢。
 * @param {(entry: string, args: string[], options?: {quiet?: boolean}) => Promise<number>} [run]
 * @param {{quiet?: boolean}} [options]
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export async function bringUp(versionRoot, runtime, run = runCli, { quiet = false } = {}) {
  const entry = path.join(versionRoot, 'bin', 'tokenworks.mjs')
  if (runtime.systemd === true && runtime.running === true) {
    const restarted = spawnSync('systemctl', ['--user', 'restart', 'tokenworks.service'], { encoding: 'utf8' })
    if (restarted.error !== undefined || restarted.status !== 0) return { ok: false, reason: restarted.stderr?.trim() || 'systemd 重启失败' }
    for (let attempt = 0; attempt < 50 && !serviceActive(); attempt++) await sleep(200)
    if (!serviceActive()) return { ok: false, reason: 'systemd 重启之后服务没有变成 active' }
  } else {
    const code = await run(entry, [runtime.running === true ? 'restart' : 'start', ...startArgs(runtime)], { quiet })
    if (code !== 0) return { ok: false, reason: `${runtime.running === true ? 'restart' : 'start'} 退出码 ${code}` }
  }
  const status = await run(entry, ['status'], { quiet })
  if (status !== 0) return { ok: false, reason: `status 退出码 ${status}` }
  return { ok: true }
}

/** 上次升级中断在切换之后：current 指着没确认过的新版本，先切回上一版。 */
async function recoverInterrupted(layout, journal, run, quiet) {
  const oldRoot = path.join(layout.prefix, 'versions', journal.oldVersion)
  const oldExists = await stat(oldRoot).then(() => true, () => false)
  if (!oldExists) {
    journal.failure = { phase: journal.phase, code: 'interrupted', message: `升级在 ${journal.phase} 阶段中断`, at: new Date().toISOString() }
    journal.phase = 'rollback-failed'
    journal.rollback = { at: new Date().toISOString(), restoredVersion: null, reason: '上一版的目录已经不在了' }
    await writeUpdateJournal(layout, journal)
    return { ok: false, message: `上次升级到 ${journal.newVersion} 在 ${journal.failure.phase} 阶段中断，上一版 ${journal.oldVersion} 的目录已经不在了：请手工把 ${layout.current} 指向可用的版本。` }
  }
  if (path.resolve(layout.versionRoot ?? '') !== path.resolve(oldRoot)) await switchCurrent(layout.prefix, oldRoot)
  await restoreMigrations(layout).catch(() => {})
  const runtime = journal.runtime ?? { running: false }
  const up = await bringUp(oldRoot, runtime, run, quiet)
  journal.phase = 'rolled-back'
  journal.rollback = { at: new Date().toISOString(), restoredVersion: journal.oldVersion, reason: '上次升级中断' }
  await writeUpdateJournal(layout, journal)
  if (!up.ok) return { ok: false, message: `上次升级到 ${journal.newVersion} 中断，已把 current 切回 ${journal.oldVersion}，但它没有起来：${up.reason}` }
  if (runtime.running !== true) await run(path.join(oldRoot, 'bin', 'tokenworks.mjs'), ['stop'], quiet)
  return { ok: true, message: `上次升级到 ${journal.newVersion} 中断，已切回 ${journal.oldVersion}。` }
}

/**
 * @param {string[]} args
 * @param {{fetchImpl?: typeof fetch, run?: (entry: string, args: string[]) => Promise<number>,
 *   freeImpl?: (directory: string) => Promise<number>, onProgress?: (bytes: number, total: number) => void}} [injected] 测试用
 */
export async function update(args, injected = {}) {
  const options = parseMachineOptions(args, { booleans: ['check', 'yes', 'allow-blocked'] })
  const layout = resolve()
  if (layout.versionRoot === null) throw failure('not-installed', '没有找到安装目录。')
  // --check 只读，不占操作锁；真升级从下载到健康检查都在锁里，期间别的 start/stop/restart 立刻失败。
  if (options.check === true) return updateUnlocked(layout, options, injected)
  return withOperationLock(layout, () => updateUnlocked(layout, options, injected), { command: `update ${args.join(' ')}`.trim() })
}

async function updateUnlocked(layout, options, { fetchImpl = fetch, run = runCli, freeImpl = freeBytes, onProgress } = {}) {
  // 过程里的话只在人类模式打印；JSON 模式下 stdout 只放文档，拉起的子命令也把话写到 stderr。
  const say = options.json === true ? () => {} : out
  const quiet = { quiet: options.json === true }
  // 上次升级中断在半路：先把它收尾，再开始新的（只读检查不动任何东西）。
  // 环境问题留下的 journal 已经是定论（保留新版本、不屏蔽），不算中断。
  if (options.check !== true) {
    const interrupted = await readUpdateJournal(layout)
    if (interrupted !== null && !TERMINAL_PHASES.has(interrupted.phase) && interrupted.failure?.classification !== 'environment') {
      const recovered = SWITCHED_PHASES.has(interrupted.phase)
        ? await recoverInterrupted(layout, interrupted, run, quiet)
        : { ok: true, message: `上次升级 ${interrupted.oldVersion} → ${interrupted.newVersion} 在 ${interrupted.phase} 阶段中断，没有切换过版本；重新开始。` }
      if (!recovered.ok) throw failure('update-interrupted', recovered.message)
      say(recovered.message)
      layout = resolve() // 收尾可能切过 current
    }
    await cleanStaging(layout)
  }

  const publisher = await readJson(path.join(layout.versionRoot, 'share', 'runtime-updates.json'))
  if (publisher === undefined) throw failure('not-installed', '安装里没有 share/runtime-updates.json。')
  if (typeof publisher.publicKey !== 'string' || publisher.publicKey.length === 0) {
    throw failure('invalid-source', '更新源还没有配置公钥（share/runtime-updates.json 的 publicKey）；按 edition/runtime/README.md「更新源与发行」生成并填入。')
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
  } catch (error) { throw failure(error?.code ?? 'invalid-source', `更新源配置无效：${error?.message ?? error}`) }

  const installed = await versions(layout)
  const accepted = await readUpdateState(layout)
  let release
  try {
    const manifestURL = `${source.baseURL}/${channel}/${MANIFEST_NAME}`
    const [body, signature] = await Promise.all([
      fetchBuffer(fetchImpl, manifestURL, 1024 * 1024),
      fetchBuffer(fetchImpl, `${manifestURL}.sig`, 1024),
    ])
    release = verifiedSoftwareRelease(body, signature, {
      source, selectedChannel: channel, currentVersion: installed.version,
      highestVersion: accepted.highestVersion,
      now: Date.now(),
    })
  } catch (error) {
    // 清单本身的问题（过期、签名、格式）保留协议里的错误码，入口按它给退出码 11 / 12。
    throw failure(error?.code ?? 'invalid-manifest', `更新清单没有通过校验：${error?.message ?? error}`, { details: { code: error?.code ?? null } })
  }
  if (release.format !== 'runtime-tarball') throw failure('invalid-manifest', `清单里的产物不是 Runtime 包（${release.format}）。`)
  const blocked = accepted.blocked.find(entry => entry.version === release.version)
  const document = {
    ok: true, available: release.available, current: installed.version, latest: release.version,
    artifact: { url: release.artifact.url, bytes: release.artifact.bytes, sha256: release.artifact.sha256 },
    blocked: blocked?.reason ?? null,
  }
  if (options.json === true) emitJson(document)
  else if (!release.available) out(`已是最新版本 ${installed.version}。`)
  else {
    out(`可升级：${installed.version} → ${release.version}`)
    out(`  ${release.artifact.url}`)
    out(`  ${release.artifact.bytes} 字节，SHA-256 ${release.artifact.sha256}`)
  }
  if (!release.available) return EXIT.ok
  if (options.check === true) return EXIT.updateAvailable
  if (blocked !== undefined && options['allow-blocked'] !== true) {
    throw failure('version-blocked', `版本 ${release.version} 上次升级失败，已被屏蔽（${blocked.reason}）。等更新的版本，或加 --allow-blocked 再试一次。`, { details: { version: release.version } })
  }
  if (!(await confirm('现在升级？[y/N] ', { yes: options.yes === true }))) { say('已取消。'); return EXIT.ok }

  const versionsRoot = path.join(layout.prefix, 'versions')
  const need = release.artifact.bytes * SPACE_FACTOR + SPACE_SLACK
  const free = await freeImpl(versionsRoot).catch(() => null)
  if (free !== null && free < need) {
    throw failure('environment', `磁盘空间不够：升级到 ${release.version} 需要约 ${formatBytes(need)}，${versionsRoot} 只剩 ${formatBytes(free)}。`, { details: { need, free } })
  }

  const runtime = await captureRuntime(layout)
  const staging = path.join(versionsRoot, `.staging-${release.version}-${randomUUID()}`)
  const target = path.join(versionsRoot, release.version)
  const oldRoot = layout.versionRoot
  const journal = {
    schemaVersion: 1, oldVersion: installed.version, newVersion: release.version, phase: 'downloading',
    previousRunning: runtime.running, runtime, startedAt: new Date().toISOString(), failure: null, rollback: null,
  }
  const mark = async phase => {
    journal.phase = phase
    await writeUpdateJournal(layout, journal)
  }
  // 正在做、还没完成的阶段：失败时 journal 停在这里。
  let attempting = 'downloading'
  await mkdir(staging, { recursive: true, mode: 0o700 })
  try {
    const archive = path.join(staging, release.artifact.fileName)
    const progress = onProgress ?? progressReporter(release.artifact.bytes)
    const received = await download(fetchImpl, release.artifact, archive, progress)
    attempting = 'downloaded'
    await mark('downloaded')
    const wrong = mismatch(received, release.artifact)
    if (wrong !== null) throw failure('download-mismatch', wrong)
    attempting = 'verified'
    await mark('verified')
    const unpacked = path.join(staging, 'unpacked')
    await mkdir(unpacked, { recursive: true, mode: 0o700 })
    attempting = 'extracted'
    await extractArchive(archive, unpacked)
    await mark('extracted')
    // 整棵树按包内清单核对：每个文件的大小与摘要一致，没有清单外的文件、符号链接或别的特殊文件。
    attempting = 'manifest-verified'
    const verified = await verifyPackageTree(unpacked).catch(error => { throw failure('package-invalid', error?.message ?? String(error)) })
    await mark('manifest-verified')
    say(`已按包内清单核对 ${verified.files} 个文件。`)
    attempting = 'switched'
    await rm(target, { recursive: true, force: true })
    await rename(unpacked, target)
    await switchCurrent(layout.prefix, target)
    await mark('switched')
    say(`已切换到 ${release.version}。`)
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    journal.phase = attempting
    journal.failure = { phase: attempting, code: error?.code ?? null, message: error?.message ?? String(error), at: new Date().toISOString() }
    await writeUpdateJournal(layout, journal)
    if (error?.code === 'package-invalid') await blockVersion(layout, release.version, journal.failure.message)
    throw failure(error?.code ?? 'update-failed', `升级失败：${journal.failure.message}${error?.code ? `（${error.code}）` : ''}`, { details: { phase: attempting, code: error?.code ?? null } })
  }
  await rm(staging, { recursive: true, force: true }).catch(() => {})

  // 上一版装着的组件按版本目录算：重启之前在新版本目录里补上，装不上只提示，不影响核心升级。
  await restoreComponents({ oldRoot, target, version: release.version, stateHome: layout.stateHome, fetchImpl, say })

  await mark('restarting')
  const up = await bringUp(target, runtime, run, quiet)
  await mark('health-check')
  if (up.ok) {
    // 更新前是停着的：健康检查起过一遍，再停回去。
    if (runtime.running !== true) await run(path.join(target, 'bin', 'tokenworks.mjs'), ['stop'], quiet)
    await mark('committed')
    await writeUpdateState(layout, { highestVersion: release.version, blocked: accepted.blocked.filter(entry => entry.version !== release.version) })
    await pruneVersions(layout.prefix, [target, oldRoot])
    if (options.json === true) emitJson({ ...document, phase: 'committed', restarted: runtime.running })
    else out(`已升级到 ${release.version}。`)
    return EXIT.ok
  }

  // 新版本没跑起来：先看包本身坏没坏，再让上一版在同样的环境里跑一次。
  // 上一版能跑 → 是新版本的问题，切回并屏蔽它；上一版也跑不起来 → 是环境的问题，不切回也不屏蔽。
  const reason = `${release.version} 没有通过健康检查：${up.reason}`
  journal.failure = { phase: 'health-check', code: 'health-check', message: reason, classification: null, at: new Date().toISOString() }
  const oldExists = await stat(oldRoot).then(() => true, () => false)
  if (!oldExists) {
    journal.phase = 'rollback-failed'
    journal.rollback = { at: new Date().toISOString(), restoredVersion: null, reason: '上一版的目录已经不在了' }
    await writeUpdateJournal(layout, journal)
    throw failure('rollback-failed', `${reason}；上一版的目录 ${oldRoot} 已经不在了，没有切回，也没有清理。`, { details: { phase: 'rollback-failed' } })
  }
  let verdict
  let intact = true
  let oldUp = { ok: false, reason: '没有试过' }
  try {
    intact = await verifyPackageTree(target).then(() => true, () => false)
    await switchCurrent(layout.prefix, oldRoot)
    oldUp = await bringUp(oldRoot, runtime, run, quiet)
    if (!intact || oldUp.ok) {
      // 包坏了，或者上一版在这个环境里跑得好好的：切回上一版。
      verdict = 'package'
      journal.failure.classification = 'package'
      await restoreMigrations(layout).catch(() => {})
      journal.phase = 'rolled-back'
      journal.rollback = { at: new Date().toISOString(), restoredVersion: installed.version, reason }
      await writeUpdateJournal(layout, journal)
      await blockVersion(layout, release.version, reason)
      if (oldUp.ok && runtime.running !== true) await run(path.join(oldRoot, 'bin', 'tokenworks.mjs'), ['stop'], quiet)
      await rm(target, { recursive: true, force: true }).catch(() => {})
    } else {
      // 两版都起不来：保留新版本（文件是完整的），不屏蔽，交给用户修环境。
      verdict = 'environment'
      journal.failure.classification = 'environment'
      await run(path.join(oldRoot, 'bin', 'tokenworks.mjs'), ['stop'], quiet)
      await switchCurrent(layout.prefix, target)
      await writeUpdateJournal(layout, journal)
    }
  } catch (error) {
    journal.phase = 'rollback-failed'
    journal.rollback = { at: new Date().toISOString(), restoredVersion: null, reason: error?.message ?? String(error) }
    await writeUpdateJournal(layout, journal).catch(() => {})
    throw failure('rollback-failed', `${reason}；回退时又出错：${error?.message ?? error}。没有再动任何东西，tokenworks doctor 看怎么恢复。`, { details: { phase: 'rollback-failed' } })
  }
  if (verdict === 'package') {
    throw failure('health-check', `${reason}。已切回 ${installed.version}${intact ? '' : '（新版本的包与清单不一致）'}，并屏蔽了 ${release.version}。${oldUp.ok ? '' : `上一版也没有起来：${oldUp.reason}。`}`, {
      details: { phase: 'rolled-back', classification: 'package', restoredVersion: installed.version, blocked: release.version },
    })
  }
  throw failure('environment', `${reason}；上一版 ${installed.version} 在同样的环境里也起不来（${oldUp.reason}）。新版本的文件是完整的：已保留 ${release.version}，没有屏蔽它；修好环境后 tokenworks start。`, {
    details: { phase: 'health-check', classification: 'environment', version: release.version },
  })
}

export async function fetchBuffer(fetchImpl, url, limit) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw failure('update-unavailable', `取 ${url} 失败：HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > limit) throw failure('update-unavailable', `${url} 超过大小上限`)
  return bytes
}
