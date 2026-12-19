// component（§12.3）：按需组件。核心包之外的浏览器、Office、媒体处理等大资源各自成包，
// 与核心包走同一套信任链：同一把钥匙签名的组件清单、带上限的下载、摘要核对、安全解包、逐文件核对；
// 装好的文件落在版本目录里组件登记的路径上，核心包的清单不管它们（verify-package.mjs 按 share/components.json 核对）。
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, chmod } from 'node:fs/promises'
import path from 'node:path'
import { extractArchive } from '../archive.mjs'
import { freeBytes } from '../disk.mjs'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, err, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { confirm } from '../prompt.mjs'
import { requireInstalled } from '../session.mjs'
import { softwareUpdateSource, verifiedComponentRelease } from '../software-update-protocol.mjs'
import { runningState } from '../state.mjs'
import { componentFileEntries, hashFile, verifyPackageTree } from '../verify-package.mjs'

const MiB = 1024 * 1024
// 下载与取清单的函数在 update.mjs 里；那里也要用这个模块（升级后补装组件），所以按需动态引入，不构成循环依赖。
const updateModule = () => import('./update.mjs')

const USAGE = `用法：
  tokenworks component list [--json]        列出这个版本有哪些组件、装没装
  tokenworks component install <id> [--yes] 下载并安装一个组件（签名清单、摘要核对、逐文件核对）
  tokenworks component remove <id> [--yes]  移除一个组件，腾出磁盘
  tokenworks component verify [--json]      按核心清单和组件清单核对整个安装目录`

const formatBytes = bytes => `${(bytes / MiB).toFixed(1)} MiB`

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return undefined }
}

/** 版本目录里的组件清单；这个版本没有拆分（没有 share/components.json）时返回 null。 */
export async function readComponents(root) {
  const file = path.join(root, 'share', 'components.json')
  let document
  try { document = JSON.parse(await readFile(file, 'utf8')) } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw failure('package-invalid', `读不了组件清单：${file}`)
  }
  try { componentFileEntries(document) } catch (error) { throw failure('package-invalid', error?.message ?? String(error)) }
  return document
}

/** 组件装了几个文件（大小对得上的才算）；全在就是装好了。 */
export async function componentState(root, component) {
  let files = 0
  for (const entry of component.files) {
    if (await stat(path.join(root, entry.path)).then(info => info.isFile() && info.size === entry.bytes, () => false)) files += 1
  }
  return { installed: files === component.files.length, files, expected: component.files.length }
}

/** 更新源（与 update 同一份发行方配置）。 */
async function updateSource(root) {
  const { TARGET } = await updateModule()
  const publisher = await readJson(path.join(root, 'share', 'runtime-updates.json'))
  if (publisher === undefined) throw failure('not-installed', '安装里没有 share/runtime-updates.json。')
  if (typeof publisher.publicKey !== 'string' || publisher.publicKey.length === 0) {
    throw failure('invalid-source', '更新源还没有配置公钥（share/runtime-updates.json 的 publicKey），组件包无法验签。')
  }
  const channel = typeof publisher.channel === 'string' ? publisher.channel : 'stable'
  const baseURL = String(publisher.baseURL).replace(/\/$/, '')
  try {
    return {
      channel,
      source: softwareUpdateSource({
        manifestURL: `${baseURL}/${channel}/latest-${TARGET}.json`,
        publicKey: publisher.publicKey,
        ...(typeof publisher.backupPublicKey === 'string' && publisher.backupPublicKey.length > 0 ? { backupPublicKey: publisher.backupPublicKey } : {}),
        distribution: publisher.distribution,
        target: TARGET,
      }),
    }
  } catch (error) { throw failure(error?.code ?? 'invalid-source', `更新源配置无效：${error?.message ?? error}`) }
}

/** 组件归档里允许出现的顶层名字：组件登记的文件用到的那些。 */
const roots = component => [...new Set(component.files.map(entry => entry.path.split('/')[0]))]

/** 解包后的目录与组件登记的文件表逐文件一致：不多、不少、大小与摘要都对。 */
async function verifyStaged(directory, component) {
  const listed = new Map(component.files.map(entry => [entry.path, entry]))
  const found = []
  const walk = async current => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else found.push(path.relative(directory, full).split(path.sep).join('/'))
    }
  }
  await walk(directory)
  const problems = []
  for (const file of found) if (!listed.has(file)) problems.push(`${file}（组件清单外）`)
  for (const entry of component.files) {
    const full = path.join(directory, entry.path)
    const info = await stat(full).catch(() => null)
    if (info === null || !info.isFile()) { problems.push(`${entry.path}（缺失）`); continue }
    if (info.size !== entry.bytes) { problems.push(`${entry.path}（大小 ${info.size} ≠ ${entry.bytes}）`); continue }
    if (await hashFile(full) !== entry.sha256) problems.push(`${entry.path}（内容不一致）`)
  }
  if (problems.length > 0) {
    throw failure('package-invalid', `组件包与组件清单不一致：${problems.slice(0, 10).join('、')}${problems.length > 10 ? ` 等 ${problems.length} 处` : ''}`)
  }
}

/**
 * 把一个组件装进版本目录。update 在切换到新版本之后、重启之前也用它把上一版装着的组件补上。
 * @param {{root: string, version: string, stateHome: string, fetchImpl?: typeof fetch, say?: (line: string) => void}} input
 * @returns {Promise<{id: string, bytes: number, files: number}>}
 */
export async function installComponent({ root, version, stateHome, component, fetchImpl = fetch, say = () => {} }) {
  const { TARGET, download, fetchBuffer, mismatch } = await updateModule()
  const componentsName = `latest-${TARGET}.components.json`
  const { source, channel } = await updateSource(root)
  let release
  try {
    const documentURL = `${source.baseURL}/${channel}/${componentsName}`
    const [body, signature] = await Promise.all([
      fetchBuffer(fetchImpl, documentURL, 1024 * 1024),
      fetchBuffer(fetchImpl, `${documentURL}.sig`, 1024),
    ])
    release = verifiedComponentRelease(body, signature, { source, selectedChannel: channel, currentVersion: version, now: Date.now() })
  } catch (error) {
    // 清单本身的问题（过期、签名、格式）保留协议里的错误码，入口按它给退出码 11 / 12。
    throw failure(error?.code ?? 'invalid-manifest', `组件清单没有通过校验：${error?.message ?? error}`, { details: { code: error?.code ?? null } })
  }
  const artifact = release.components.find(entry => entry.id === component.id)
  if (artifact === undefined) throw failure('no-such-component', `版本 ${version} 没有发布组件 ${component.id}。`)
  // 清单里登记的摘要必须和核心包里的组件清单一致：两份清单是分别签的，对不上就是有一份不是这个版本的。
  if (artifact.bytes !== component.bytes || artifact.sha256 !== component.sha256 || (component.sha512 !== undefined && artifact.sha512 !== component.sha512)) {
    throw failure('invalid-manifest', `组件 ${component.id} 的签名清单与安装里的组件清单不一致。`)
  }

  const need = artifact.bytes * 3 + 256 * MiB
  const free = await freeBytes(root).catch(() => null)
  if (free !== null && free < need) {
    throw failure('environment', `磁盘空间不够：安装组件 ${component.id} 需要约 ${formatBytes(need)}，${root} 只剩 ${formatBytes(free)}。`)
  }

  await ensurePrivateDir(stateHome)
  const staging = path.join(stateHome, `component-staging-${component.id}-${randomUUID()}`)
  await mkdir(staging, { recursive: true, mode: 0o700 })
  try {
    const archive = path.join(staging, artifact.fileName)
    const received = await download(fetchImpl, artifact, archive, () => {})
    const wrong = mismatch(received, artifact)
    if (wrong !== null) throw failure('download-mismatch', wrong)
    const unpacked = path.join(staging, 'unpacked')
    await mkdir(unpacked, { recursive: true, mode: 0o700 })
    await extractArchive(archive, unpacked, { allowedPrefixes: roots(component) })
    await verifyStaged(unpacked, component)
    // 逐个文件先写临时名字再改名：中途失败时把已经写进去的撤掉，版本目录不会停在半装的状态。
    const written = []
    try {
      for (const entry of component.files) {
        const from = path.join(unpacked, entry.path)
        const to = path.join(root, entry.path)
        await mkdir(path.dirname(to), { recursive: true, mode: 0o755 })
        const temporary = `${to}.component-${randomUUID()}`
        await copyFile(from, temporary)
        await chmod(temporary, (await stat(from)).mode & 0o777)
        await rename(temporary, to)
        written.push(to)
      }
    } catch (error) {
      for (const file of written) await rm(file, { force: true }).catch(() => {})
      throw error
    }
    say(`组件 ${component.id}：${component.files.length} 个文件已装好。`)
    return { id: component.id, bytes: artifact.bytes, files: component.files.length }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** 移除一个组件：删掉它登记的文件（大小对得上的才删），再清掉因此空掉的目录。 */
async function removeComponent(root, component) {
  let removed = 0
  for (const entry of component.files) {
    const file = path.join(root, entry.path)
    const info = await stat(file).catch(() => null)
    if (info === null || !info.isFile() || info.size !== entry.bytes) continue
    await rm(file, { force: true })
    removed += 1
  }
  // 自下而上清空目录；只清组件用到的顶层目录以下，且不删版本目录本身。
  for (const top of roots(component)) {
    const base = path.join(root, top)
    const prune = async directory => {
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        if (entry.isDirectory()) await prune(path.join(directory, entry.name))
      }
      if ((await readdir(directory)).length === 0 && directory !== base) await rm(directory, { recursive: true, force: true }).catch(() => {})
    }
    await prune(base).catch(() => {})
  }
  return removed
}

/**
 * 升级之后把上一版装着的组件在新版本目录里补上；装不上只说明原因，不影响核心升级。
 * @param {{oldRoot: string, target: string, version: string, stateHome: string, fetchImpl?: typeof fetch, say?: (line: string) => void}} input
 */
export async function restoreComponents({ oldRoot, target, version, stateHome, fetchImpl = fetch, say = () => {} }) {
  const previous = await readComponents(oldRoot).catch(() => null)
  if (previous === null) return []
  const next = await readComponents(target).catch(() => null)
  if (next === null) {
    if (previous.components.some(entry => entry.files.length > 0)) say('新版本没有按需组件；上一版装着的组件没有跟过来。')
    return []
  }
  const restored = []
  for (const entry of previous.components) {
    if (!(await componentState(oldRoot, entry)).installed) continue
    const component = next.components.find(item => item.id === entry.id)
    if (component === undefined) { say(`组件 ${entry.id} 在新版本里没有了，没有跟过来。`); continue }
    try { restored.push(await installComponent({ root: target, version, stateHome, component, fetchImpl, say })) }
    catch (error) { say(`组件 ${entry.id} 没有装上：${error?.message ?? error}。升级后运行 tokenworks component install ${entry.id}。`) }
  }
  return restored
}

/**
 * @param {string[]} args
 * @param {{fetchImpl?: typeof fetch}} [injected] 测试用：替换取清单与下载的方式
 */
export async function component(args, injected = {}) {
  const [action = 'list', ...rest] = args
  const layout = resolve()
  await requireInstalled(layout)
  const root = layout.versionRoot
  const build = await readJson(path.join(root, 'share', 'build.json'))
  const version = typeof build?.version === 'string' ? build.version : '0.0.0'
  const document = await readComponents(root)
  const components = document?.components ?? []
  const say = options => (options.json === true ? err : out)

  if (action === 'list') {
    const options = parseMachineOptions(rest)
    const items = []
    for (const entry of components) items.push({ id: entry.id, title: entry.title, description: entry.description ?? '', default: entry.default, bytes: entry.bytes, ...(await componentState(root, entry)) })
    if (options.json === true) { emitJson({ ok: true, version, components: items }); return EXIT.ok }
    if (items.length === 0) { out('这个版本没有按需组件。'); return EXIT.ok }
    for (const item of items) {
      out(`${item.id}  ${item.title}  ${formatBytes(item.bytes)}  ${item.installed ? '已安装' : item.files > 0 ? `只装了 ${item.files}/${item.expected} 个文件` : '未安装'}${item.default ? '（默认安装）' : ''}`)
      if (item.description) out(`  ${item.description}`)
    }
    return EXIT.ok
  }

  if (action === 'verify') {
    const options = parseMachineOptions(rest)
    const verified = await verifyPackageTree(root).catch(error => { throw failure('package-invalid', error?.message ?? String(error)) })
    if (options.json === true) { emitJson({ ok: true, files: verified.files, bytes: verified.bytes, components: verified.components }); return EXIT.ok }
    out(`安装目录与清单一致：${verified.files} 个核心文件，${formatBytes(verified.bytes)}。`)
    for (const [id, state] of Object.entries(verified.components)) {
      out(`  组件 ${id}：${state.files === state.expected ? '完整' : state.files === 0 ? '未安装' : `只装了 ${state.files}/${state.expected} 个文件`}`)
    }
    return EXIT.ok
  }

  if (action !== 'install' && action !== 'remove') throw failure('usage', USAGE)
  const [id, ...flags] = rest
  const entry = components.find(item => item.id === id)
  if (entry === undefined) throw failure('no-such-component', `这个版本没有组件 ${id ?? ''}。${components.length > 0 ? `可用：${components.map(item => item.id).join('、')}。` : ''}`)
  const options = parseMachineOptions(flags, { booleans: ['yes'] })
  const { running } = await runningState(layout)
  const hint = () => { if (running) say(options)(`组件在 Host 重启后生效：tokenworks restart`) }

  if (action === 'remove') {
    const state = await componentState(root, entry)
    if (state.files === 0) { say(options)(`组件 ${id} 本来就没有安装。`); return EXIT.ok }
    if (!(await confirm(`移除组件 ${id}（${entry.title}，${formatBytes(entry.bytes)}）？[y/N] `, { yes: options.yes === true }))) { say(options)('已取消。'); return EXIT.ok }
    const removed = await removeComponent(root, entry)
    if (options.json === true) { emitJson({ ok: true, component: id, removed, restartRequired: running }); return EXIT.ok }
    out(`已移除组件 ${id} 的 ${removed} 个文件。`)
    hint()
    return EXIT.ok
  }

  const state = await componentState(root, entry)
  if (state.installed) { say(options)(`组件 ${id} 已经装好了。`); return EXIT.ok }
  if (!(await confirm(`下载并安装组件 ${id}（${entry.title}，${formatBytes(entry.bytes)}）？[y/N] `, { yes: options.yes === true }))) { say(options)('已取消。'); return EXIT.ok }
  const installed = await installComponent({ root, version, stateHome: layout.stateHome, component: entry, fetchImpl: injected.fetchImpl, say: say(options) })
  if (options.json === true) { emitJson({ ok: true, component: installed, restartRequired: running }); return EXIT.ok }
  hint()
  return EXIT.ok
}
