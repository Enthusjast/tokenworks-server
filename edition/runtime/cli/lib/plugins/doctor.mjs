// `tokenworks plugin list` 与 `tokenworks plugin doctor <包名>`（计划 §11.2）。
// 随包插件 = 安装目录里带 dsh.bundle 的包；第三方插件 = TokenWorks lockfile 里的条目。
import { readFile, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { readAudit } from './audit.mjs'
import { readLock } from './lock.mjs'
import { installedRoot, readBundles } from './profile.mjs'
import { isValidPackageName } from './registry.mjs'
import { describeDeclared, describeDetected, inspectTree } from './static-check.mjs'

const readJson = async file => {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch { return null }
}

const licenseOf = manifest => (typeof manifest?.license === 'string' ? manifest.license : null)

/** 安装目录里 node_modules 下的包名（顶层与一层 scope）。 */
async function bundledNames(layout) {
  const root = path.join(layout.runtimeTree, 'node_modules')
  const names = []
  for (const entry of (await readdir(root).catch(() => [])).sort()) {
    if (entry.startsWith('.')) continue
    if (!entry.startsWith('@')) { names.push(entry); continue }
    for (const inner of (await readdir(path.join(root, entry)).catch(() => [])).sort()) {
      if (!inner.startsWith('.')) names.push(`${entry}/${inner}`)
    }
  }
  return names
}

/** 已装插件清单：随包的在前，第三方在后，各自按名字排序。 */
export async function collectPlugins(layout) {
  const bundles = await readBundles(layout)
  const plugins = []
  for (const name of await bundledNames(layout)) {
    const manifest = await readJson(path.join(layout.runtimeTree, 'node_modules', ...name.split('/'), 'package.json'))
    if (manifest?.dsh?.bundle === undefined) continue
    plugins.push({
      name,
      version: typeof manifest.version === 'string' ? manifest.version : null,
      source: 'bundled',
      license: licenseOf(manifest),
      enabled: bundles.includes(name),
    })
  }
  const lock = await readLock(layout)
  for (const [name, entry] of Object.entries(lock.plugins)) {
    const manifest = await readJson(path.join(installedRoot(layout, name), 'package.json'))
    plugins.push({
      name,
      version: typeof entry?.version === 'string' ? entry.version : null,
      source: 'third-party',
      license: licenseOf(manifest),
      enabled: bundles.includes(name),
    })
  }
  plugins.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  return plugins
}

/** `tokenworks plugin list [--json]` */
export async function listPluginsCommand(layout, args) {
  const options = parseMachineOptions(args)
  const plugins = await collectPlugins(layout)
  if (options.json === true) {
    emitJson({ ok: true, plugins })
    return EXIT.ok
  }
  if (plugins.length === 0) {
    out('没有已安装的插件。')
    return EXIT.ok
  }
  for (const plugin of plugins) {
    out(`${plugin.name}  ${plugin.version ?? '?'}  ${plugin.source === 'bundled' ? '随包' : '第三方'}  ${plugin.license ?? '未知许可'}  ${plugin.enabled ? '已启用' : '未启用'}`)
  }
  return EXIT.ok
}

/** profile 的 pnpm-lock.yaml 里有没有这个包。 */
async function hasPnpmLockEntry(layout, name) {
  const text = await readFile(path.join(layout.profileDir, 'pnpm-lock.yaml'), 'utf8').catch(() => null)
  return text !== null && text.includes(name)
}

/** 随包插件与 share/manifest.json 对照：清单里的路径是相对版本目录的。 */
async function compareWithManifest(layout, name, files) {
  if (layout.manifestFile === null) return null
  const document = await readJson(layout.manifestFile)
  if (document?.schemaVersion !== 1 || !Array.isArray(document.files)) return null
  const prefix = `runtime/dsh/node_modules/${name}/`
  const listed = new Map()
  for (const entry of document.files) {
    if (typeof entry?.path === 'string' && entry.path.startsWith(prefix)) listed.set(entry.path.slice(prefix.length), entry)
  }
  const mismatched = []
  const unlisted = []
  let matched = 0
  for (const file of files) {
    const expected = listed.get(file.path)
    if (expected === undefined) { unlisted.push(file.path); continue }
    if (expected.sha256 === file.sha256) matched += 1
    else mismatched.push(file.path)
  }
  return { compared: true, matched, mismatched, unlisted }
}

/** `tokenworks plugin doctor <包名> [--json]` */
export async function doctorPluginCommand(layout, args) {
  const options = parseMachineOptions(args)
  if (options.positional.length !== 1) throw failure('usage', '用法：tokenworks plugin doctor <包名> [--json]')
  const name = options.positional[0]
  if (!isValidPackageName(name)) throw failure('invalid-name', `不是合法的 npm 包名：${name}`)

  const bundledRoot = path.join(layout.runtimeTree, 'node_modules', ...name.split('/'))
  const bundledManifest = await readJson(path.join(bundledRoot, 'package.json'))
  const thirdPartyRoot = installedRoot(layout, name)
  const thirdPartyManifest = await readJson(path.join(thirdPartyRoot, 'package.json'))
  const source = bundledManifest?.dsh?.bundle !== undefined ? 'bundled' : thirdPartyManifest === null ? null : 'third-party'
  if (source === null) throw failure('not-installed', `没有安装 ${name}；用 tokenworks plugin list 看已装的插件。`, { exit: 1 })

  const manifest = source === 'bundled' ? bundledManifest : thirdPartyManifest
  const root = await realpath(source === 'bundled' ? bundledRoot : thirdPartyRoot)
  const report = await inspectTree(root, { expectedName: name })
  const entry = (await readLock(layout)).plugins[name] ?? null
  const lockStatus = {
    present: entry !== null,
    matches: entry !== null && entry.version === manifest.version,
    pnpmLock: await hasPnpmLockEntry(layout, name),
  }
  const manifestCheck = source === 'bundled' ? await compareWithManifest(layout, name, report.files) : null
  const records = (await readAudit(layout)).filter(record => record.name === name)
  const last = records.at(-1) ?? null
  const document = {
    ok: true,
    plugin: {
      name,
      version: typeof manifest.version === 'string' ? manifest.version : null,
      source,
      resolved: entry?.resolved ?? null,
      integrity: entry?.integrity ?? null,
      lock: lockStatus,
      files: { count: report.fileCount, bytes: report.totalBytes, sha256: report.treeSha256 },
      manifest: manifestCheck,
      permissions: report.permissions,
      native: report.native,
      credentials: report.credentials,
      network: report.network,
      childProcess: report.childProcess,
      filesystem: report.filesystem,
      lastInstall: last === null ? null : { user: last.user ?? null, time: last.time ?? null, action: last.action ?? null, outcome: last.outcome ?? null },
      problems: report.problems,
    },
  }
  if (options.json === true) {
    emitJson(document)
    return EXIT.ok
  }
  const plugin = document.plugin
  out(`${plugin.name}@${plugin.version ?? '?'}（${source === 'bundled' ? '随包' : '第三方'}）`)
  out(`来源：${plugin.resolved ?? '未登记'}`)
  out(`完整性：${plugin.integrity ?? '未登记'}`)
  out(`lockfile：${lockStatus.present ? '有' : '无'}；与已装版本${lockStatus.matches ? '一致' : '不一致'}；pnpm-lock 条目${lockStatus.pnpmLock ? '有' : '无'}`)
  out(`文件：${plugin.files.count} 个，${plugin.files.bytes} 字节，sha256 ${plugin.files.sha256}`)
  if (manifestCheck !== null) {
    out(`安装清单：一致 ${manifestCheck.matched} 个，不一致 ${manifestCheck.mismatched.length} 个，清单外 ${manifestCheck.unlisted.length} 个`)
  }
  out(`权限（声明）：${describeDeclared(report.permissions.declared)}`)
  out(`权限（检测）：${describeDetected(report.permissions.detected)}`)
  out(`native 模块：${report.native.detected ? `有（${report.native.files.join('、')}）` : '无'}`)
  out(`访问凭据：${report.credentials.detected ? `有（${report.credentials.hits.map(item => `${item.file}:${item.line}`).join('、')}）` : '无'}`)
  out(`访问网络：${report.network.detected ? `有（${report.network.hits.map(item => `${item.file}:${item.line}`).join('、')}）` : '无'}`)
  out(`最近安装：${plugin.lastInstall === null ? '没有记录' : `${plugin.lastInstall.user ?? '?'} 于 ${plugin.lastInstall.time ?? '?'}（${plugin.lastInstall.action ?? '?'}）`}`)
  for (const problem of report.problems) out(`问题：${problem.message}`)
  return EXIT.ok
}
