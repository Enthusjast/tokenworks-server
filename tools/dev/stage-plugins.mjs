#!/usr/bin/env node
// 开发树的随包插件摆放：按 tools/build/build-campus.mjs 的规则，把 edition/plugins/<插件> 摆成安装包里的样子。
//
// 开发服务器（tools/dev/runtime-dev.mjs）用它把源码变更同步进开发树。只覆盖 build-campus.mjs 里不依赖
// 独立构建目录、上游 npm 包或网络的分支；其余插件沿用基准树里的构建产物（见 stagingKind 的说明）。
// 摆出来的包应当与完整校园构建的产物逐字节一致（node tools/dev/stage-plugins.mjs --check <版本目录> 核对；
// client bundle 里打包器写的 //#region 路径注释取决于构建根目录，核对时去掉这一类注释再比）。
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundleSharedFiles } from '../build/shared-files.mjs'
import { bundledPlugins, readDistribution } from '../build/plugin-registry.mjs'
import { applyBuildPatchSet, patchSet } from '../build/vendored-patches.mjs'
import { resolveBase } from './base.mjs'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))

/** build-campus.mjs 复制进安装包的静态子项（存在才复制）。 */
const STATIC_CHILDREN = Object.freeze([
  'locale', 'schema', 'guide', 'assets', 'cordis.patch.yml', 'LICENSE', 'LICENSE-MIT', 'LICENSING.md', 'LICENSING.en.md',
  'NOTICE', 'NOTICE.md', 'LOCK.json', 'UPSTREAM.json', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.en.md', 'THIRD_PARTY_LICENSES.txt',
])

/** build-campus.mjs 里走 tsdown 打 lib/client.js 的插件 → 入口（相对插件源目录）。 */
const CLIENT_ENTRIES = Object.freeze({
  'tokenworks-desktop': 'src/client.js',
  'enterprise-oidc': 'src/client/index.ts',
  'tokenworks-mail-guard': 'src/client.ts',
  'eduwork-concurrency': 'src/client.js',
  'skill-manager': 'src/client.js',
  'eduwork-workbench-native': 'src/client.js',
  'activity-insights': 'src/client/index.ts',
  'component-inventory-ui': 'src/client/index.ts',
  'tokenworks-hero-scenes': 'src/client.js',
})

/**
 * 开发树里不从源码重摆的插件：独立构建目录（isolatedBuild）、知识工作室与它的共享服务、邮件助手、文献、
 * 工具浏览器（要复制上游的 playwright-core）、校园包本身（cordis.patch.yml 由 distribution.json 与官方预设生成）。
 */
const UNSUPPORTED = new Set(['dsh-artifact-services', 'dsh-knowledge-studio', 'dsh-mail-assistant', 'literature', 'tool-browser', 'tokenworks-desktop'])

/** build-campus.mjs 在循环之后应用到包上的构建期补丁（edition/plugins/<插件>/patches/）。 */
const PATCHED = Object.freeze({ 'michengai-btw': 'dsh-btw', 'ui-workspace-archive-manager': 'dsh-archive-manager', 'dsh-rewind-plugin': 'dsh-rewind' })

/**
 * 插件在开发树里的摆法：'lib'（复制 lib/ 并内联 edition/shared）、'host'（src/host 复制成 lib/），
 * null 表示开发树不重摆（沿用基准树的构建产物）。
 * @param {{id: string, isolatedBuild?: boolean, vendorPackages?: unknown}} entry
 * @returns {'lib' | 'host' | null}
 */
export function stagingKind(entry) {
  if (entry.isolatedBuild === true || UNSUPPORTED.has(entry.id) || entry.vendorPackages !== undefined) return null
  return entry.id === 'enterprise-oidc' ? 'host' : 'lib'
}

/** 重摆一个插件时由开发树负责的路径（相对包目录）：只有这些会被换掉，其余（node_modules 等）保持基准树的样子。 */
export function ownedPaths(entry) {
  const owned = [...STATIC_CHILDREN, 'lib', 'package.json']
  if (entry.id === 'tokenworks-remote') owned.push('vendor')
  if (entry.id === 'eduwork-desktop-pet') owned.push('skins')
  if (PATCHED[entry.id] !== undefined) owned.push('runtime-patches.json')
  return owned
}

/** build-campus.mjs 的 external：这些依赖不打进 client.js，由 Host 的模块加载器提供。 */
const external = name => name === 'react' || name === 'react-dom' || name.startsWith('react/') || name.startsWith('react-dom/')
  || name === '@deepseek-ai/dsh-client-ui-primitives' || name === '@deepseek-ai/dsh-client-store'

/** 木兰宽松许可证等文件开头有一个空行：build-campus.mjs 去掉打包副本开头的空行，这里对摆出来的包做同样的事。 */
function stripLicenseLeadingNewlines(directory) {
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/^(LICEN[CS]E|COPYING|NOTICE)([.-].*)?$/iu.test(entry.name)) continue
    const file = join(entry.parentPath, entry.name)
    const text = readFileSync(file)
    if (text[0] === 0x0a || text[0] === 0x0d) writeFileSync(file, text.subarray(text.findIndex(byte => byte !== 0x0a && byte !== 0x0d)))
  }
}

async function loadTsdown() {
  try { return (await import('tsdown')).build } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
    return null
  }
}

/** electron-builder 的清单整理（官方 prepare-runtime-manifests.ts 对树里每个 package.json 做的事）；没链接上游依赖时没有。 */
function loadManifestTransformer() {
  try { return createRequire(import.meta.url)('app-builder-lib/out/fileTransformer.js').createTransformer } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') throw error
    return null
  }
}

async function buildClientBundle({ entry, source, destination, manifest, build }) {
  await build({
    config: false, entry: { client: join(source, CLIENT_ENTRIES[entry.id]) }, outDir: join(destination, 'lib'),
    format: 'cjs', platform: 'browser', target: 'es2022', dts: false, sourcemap: false, clean: false,
    alias: { '@chatecnu-work/dsh-component-inventory-native/remote': join(root, 'edition/plugins/dsh-component-inventory/lib/typert.remote-client.js') },
    deps: { neverBundle: external, alwaysBundle: name => !external(name) },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:(require)=>{`,
      footer: 'return module.exports;}});', intro: 'var module={exports:{}};var exports=module.exports;',
    },
  })
}

/**
 * 按源码摆出一个随包插件的包目录，放在 <workDirectory>/tree/node_modules/<包名>（与安装包里的位置一致，
 * electron-builder 的清单整理和构建期补丁都按这个位置工作）。
 * @param {{root?: string, entry: object, distribution: object, workDirectory: string, previousClient?: string | null}} options
 *   previousClient：没有 tsdown 时沿用的上一次 lib/client.js（没有就报错）。
 * @returns {Promise<{tree: string, directory: string, client: boolean, clientSkipped: boolean, manifestTransformed: boolean}>}
 *   client：这次重打了 client bundle；manifestTransformed：包清单经过了 electron-builder 的整理。
 *   调用方负责删掉 tree。
 */
export async function stagePlugin({ root: repo = root, entry, distribution, workDirectory, previousClient = null }) {
  const kind = stagingKind(entry)
  if (kind === null) throw Error(`插件 ${entry.id} 的构建在开发树里不支持（需要完整校园构建）`)
  const source = join(repo, entry.source)
  const tree = mkdtempSync(join(workDirectory, `stage-${entry.id}-`))
  const modules = join(tree, 'node_modules')
  const destination = join(modules, entry.name)
  mkdirSync(destination, { recursive: true })
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
  delete manifest.devDependencies
  delete manifest.scripts
  delete manifest.publishConfig
  manifest.private = true

  for (const child of STATIC_CHILDREN) {
    if (existsSync(join(source, child))) cpSync(join(source, child), join(destination, child), { recursive: true })
  }
  if (entry.id === 'tokenworks-remote') {
    cpSync(join(source, 'vendor'), join(destination, 'vendor'), { recursive: true, filter: path => !/[\\/](vectors|fixtures)([\\/]|$)/.test(path) })
  }
  if (kind === 'host') cpSync(join(source, 'src/host'), join(destination, 'lib'), { recursive: true })
  else {
    cpSync(join(source, 'lib'), join(destination, 'lib'), { recursive: true })
    bundleSharedFiles(destination, join(repo, 'edition/shared'))
  }

  let client = false
  let clientSkipped = false
  if (CLIENT_ENTRIES[entry.id] !== undefined) {
    const build = await loadTsdown()
    if (build === null) {
      if (previousClient === null || !existsSync(previousClient)) throw Error(`插件 ${entry.id} 的 client bundle 需要 tsdown：先链接上游依赖（node tools/build/prepare-desktop-dev.mjs <官方检出>）`)
      cpSync(previousClient, join(destination, 'lib', 'client.js'))
      clientSkipped = true
    } else {
      await buildClientBundle({ entry, source, destination, manifest, build })
      client = true
    }
  }
  if (entry.id === 'eduwork-desktop-pet') {
    const { buildDesktopPet } = await import('../build/build-desktop-pet.mjs')
    await buildDesktopPet(repo, destination, distribution)
    client = true
  }
  if (entry.id === 'tokenworks-bootstrap') manifest.dsh.client.inject.push('@ustc/tokenworks-desktop')
  if (entry.id === 'mermaid' || entry.id === 'export-pdf') {
    writeFileSync(join(destination, 'cordis.patch.yml'), `${JSON.stringify([{ insert: [{ id: entry.id, name: entry.name, config: entry.config }] }])}\n`)
  }
  stripLicenseLeadingNewlines(destination)
  writeFileSync(join(destination, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  if (PATCHED[entry.id] !== undefined) {
    const records = await applyBuildPatchSet(repo, patchSet(PATCHED[entry.id]), modules)
    writeFileSync(join(destination, 'runtime-patches.json'), `${JSON.stringify(records, null, 2)}\n`)
  }

  // 官方打包在封存清单前用 electron-builder 的转换器整理树里每个 package.json（去掉 bugs、keywords 等元数据）。
  let manifestTransformed = false
  const createTransformer = loadManifestTransformer()
  if (createTransformer !== null) {
    writeFileSync(join(tree, 'package.json'), `${JSON.stringify({ name: 'tokenworks-dev-tree', version: '0.0.0', dependencies: { [entry.name]: manifest.version } }, null, 2)}\n`)
    const transformed = await createTransformer(tree, {}, undefined)(join(destination, 'package.json'))
    if (typeof transformed === 'string') { writeFileSync(join(destination, 'package.json'), transformed); manifestTransformed = true }
  }
  return { tree, directory: destination, client, clientSkipped, manifestTransformed }
}

/**
 * 重摆开发树里的一个插件：先在临时目录里摆好，再换进包目录。
 * 换的时候先删后建：源码里删掉的文件在包目录里也要跟着消失。
 * @param {{root?: string, entry: object, packageDirectory: string, distribution: object, workDirectory: string}} options
 * @returns {Promise<{client: boolean, clientSkipped: boolean, manifestTransformed: boolean}>}
 */
export async function restagePlugin({ root: repo = root, entry, packageDirectory, distribution, workDirectory }) {
  const previousClient = join(packageDirectory, 'lib', 'client.js')
  const staged = await stagePlugin({ root: repo, entry, distribution, workDirectory, previousClient: existsSync(previousClient) ? previousClient : null })
  try {
    for (const name of ownedPaths(entry)) {
      const from = join(staged.directory, name)
      const to = join(packageDirectory, name)
      rmSync(to, { recursive: true, force: true })
      if (existsSync(from)) cpSync(from, to, { recursive: true })
    }
    return { client: staged.client, clientSkipped: staged.clientSkipped, manifestTransformed: staged.manifestTransformed }
  } finally {
    rmSync(staged.tree, { recursive: true, force: true })
  }
}

/** 打包器写进 bundle 的模块路径注释：换构建根目录就会变，核对时去掉。 */
const REGION_COMMENT = /^[ \t]*\/\/#(?:region|endregion) .*$/gm

/** 包目录里 ownedPaths 下的全部文件 → sha256（核对用）。 */
function ownedSnapshot(directory, names) {
  const files = new Map()
  const walk = (current, base) => {
    for (const item of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, item.name)
      if (item.isDirectory()) walk(path, base)
      else if (item.isFile()) {
        const shown = relative(base, path).split(sep).join('/')
        let bytes = readFileSync(path)
        if (shown === 'lib/client.js') bytes = Buffer.from(bytes.toString('utf8').replace(REGION_COMMENT, ''))
        files.set(shown, createHash('sha256').update(bytes).digest('hex'))
      }
    }
  }
  for (const name of names) {
    const path = join(directory, name)
    if (!existsSync(path)) continue
    if (statSync(path).isDirectory()) walk(path, directory)
    else files.set(name, createHash('sha256').update(readFileSync(path)).digest('hex'))
  }
  return files
}

/** 两个目录里的同一棵源码树是否逐字节相同（忽略 node_modules）。 */
function sameSourceTree(left, right) {
  if (!existsSync(left) || !existsSync(right)) return false
  const list = directory => {
    const files = new Map()
    const walk = (current, base) => {
      for (const item of readdirSync(current, { withFileTypes: true })) {
        if (item.name === 'node_modules') continue
        const path = join(current, item.name)
        if (item.isDirectory()) walk(path, base)
        else if (item.isFile()) files.set(relative(base, path).split(sep).join('/'), createHash('sha256').update(readFileSync(path)).digest('hex'))
      }
    }
    walk(directory, directory)
    return files
  }
  const a = list(left)
  const b = list(right)
  if (a.size !== b.size) return false
  for (const [path, hash] of a) if (b.get(path) !== hash) return false
  return true
}

/**
 * 核对：按源码摆出来的每个插件，与基准版本目录里的构建产物是否一致。
 * 基准树是某次完整构建的产物，源码自那次构建以来改过的插件不比对（摆出来的就是新源码，结果本来就不该相同）。
 * @param {{root?: string, baseVersionDir: string, workDirectory: string, snapshotRoot?: string | null}} options
 *   snapshotRoot：那次构建导出的源码快照（有 edition/plugins）；没有就不判断源码是否变过。
 * @returns {Promise<{id: string, name: string, status: 'identical' | 'different' | 'missing' | 'source-changed', differences: string[]}[]>}
 */
export async function checkAgainstBase({ root: repo = root, baseVersionDir, workDirectory, snapshotRoot = resolve(baseVersionDir, '../../..') }) {
  const distribution = readDistribution(repo)
  const modules = join(baseVersionDir, 'runtime', 'dsh', 'node_modules')
  const hasSnapshot = existsSync(join(snapshotRoot, 'edition', 'plugins'))
  const results = []
  for (const entry of bundledPlugins(distribution)) {
    if (stagingKind(entry) === null) continue
    const packageDirectory = join(modules, entry.name)
    if (!existsSync(packageDirectory)) { results.push({ id: entry.id, name: entry.name, status: 'missing', differences: [] }); continue }
    if (hasSnapshot && !sameSourceTree(join(snapshotRoot, entry.source), join(repo, entry.source))) {
      results.push({ id: entry.id, name: entry.name, status: 'source-changed', differences: [] })
      continue
    }
    const staged = await stagePlugin({ root: repo, entry, distribution, workDirectory })
    try {
      const names = ownedPaths(entry)
      const fresh = ownedSnapshot(staged.directory, names)
      const built = ownedSnapshot(packageDirectory, names)
      const differences = []
      for (const [path, hash] of fresh) if (built.get(path) !== hash) differences.push(built.has(path) ? `内容不同：${path}` : `基准树里没有：${path}`)
      for (const path of built.keys()) if (!fresh.has(path)) differences.push(`摆出来少了：${path}`)
      results.push({ id: entry.id, name: entry.name, status: differences.length === 0 ? 'identical' : 'different', differences })
    } finally {
      rmSync(staged.tree, { recursive: true, force: true })
    }
  }
  return results
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args[0] !== '--check') {
    process.stderr.write('用法：node tools/dev/stage-plugins.mjs --check [基准版本目录]（不写就取 .local/runtime-build.json）\n')
    process.exit(2)
  }
  let check
  try { check = resolveBase({ base: args[1] }) } catch (error) {
    process.stderr.write(`${error.message}\n用法：node tools/dev/stage-plugins.mjs --check [基准版本目录]\n`)
    process.exit(2)
  }
  const workDirectory = mkdtempSync(join(tmpdir(), 'tokenworks-dev-check-'))
  const label = { identical: '一致', different: '不一致', missing: '基准树缺包', 'source-changed': '源码已变，不比对' }
  try {
    const results = await checkAgainstBase({ baseVersionDir: check, workDirectory })
    for (const result of results) {
      process.stdout.write(`${label[result.status]}  ${result.id} (${result.name})\n`)
      for (const difference of result.differences.slice(0, 8)) process.stdout.write(`    ${difference}\n`)
      if (result.differences.length > 8) process.stdout.write(`    …… 另有 ${result.differences.length - 8} 处\n`)
    }
    const compared = results.filter(result => result.status === 'identical' || result.status === 'different')
    const bad = compared.filter(result => result.status !== 'identical').length
    process.stdout.write(`核对 ${compared.length} 个插件，${compared.length - bad} 个一致，${bad} 个不一致；${results.length - compared.length} 个不比对\n`)
    process.exitCode = bad === 0 ? 0 : 1
  } finally {
    rmSync(workDirectory, { recursive: true, force: true })
  }
}
