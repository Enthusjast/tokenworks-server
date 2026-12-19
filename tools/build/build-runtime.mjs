#!/usr/bin/env node
// 组装无头 Runtime 的发行目录（docs/planning/TOKENWORKS-RUNTIME.md §12）。
//
//   node tools/build/build-runtime.mjs assemble --desktop-runtime <dsh 树> --primary-runtime <目录> --node <目录>
//        --media-browser <目录> --out <版本目录> --version <版本>
//   node tools/build/build-runtime.mjs manifest <版本目录>
//   node tools/build/build-runtime.mjs verify <版本目录>
//   node tools/build/build-runtime.mjs package <版本目录> --out <tokenworks-runtime-<版本>-linux-x64.tar.zst> [--check-deterministic]
//
// 12.2 的 A 路线：dsh 树由官方的 prepare:dsh 产出，再由补丁里的 apps/desktop/scripts/tokenworks-runtime.ts 并入校园包；
// 这里只负责把树、primary runtime、Node、媒体浏览器和 tokenworks 命令摆成 §4 的布局，写清单并打包。
//
// 12.1 可复现构建：包里的字节只取决于输入——时间戳一律取 SOURCE_DATE_EPOCH（锁定提交的提交时间），
// 权限按规则归一（目录 0755；有执行位的文件 0755，其余 0644），归档用 gnu 格式、按名字排序、固定 mtime、
// 属主与组归零、单线程固定级别的 zstd。12.3 按需组件：核心包不含组件路径，每个组件一个归档，
// share/components.json 随核心包发出并登记组件的归档与逐文件哈希。
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { constants, copyFileSync, createReadStream, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { verifyPackageTree } from '../../edition/runtime/cli/lib/verify-package.mjs'
import { bundleSharedFiles } from './shared-files.mjs'
import { buildComponentsDigests, buildComponentsDocument, componentArchiveName, componentOf, componentPresence, loadComponentPlan, partitionEntries } from './runtime-components.mjs'
import { collectSupplyChainInputs, writeSupplyChainFiles } from './runtime-sbom.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const shared = join(root, 'edition/shared')
const cli = join(root, 'edition/runtime/cli')
const TARGET = 'linux-x64'
/** edition/shared 里 CLI 用到、但源码树里没有转一手文件的（由 software-update-protocol.mjs 间接依赖）。 */
const EXTRA_SHARED = ['content-update-protocol.mjs', 'authenticode.mjs']
/** 归档的压缩参数：单线程、固定级别，两次构建才可能逐字节相同。 */
const TAR_ENV = Object.freeze({ LC_ALL: 'C', ZSTD_NBTHREADS: '1', ZSTD_CLEVEL: '3' })

const fail = message => { console.error(`build-runtime: ${message}`); process.exit(1) }

function parse(args, names, flags = []) {
  const options = { positional: [] }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg.startsWith('--')) {
      const name = arg.slice(2)
      if (flags.includes(name)) { options[name] = true; continue }
      if (!names.includes(name)) fail(`不认识的选项 ${arg}`)
      options[name] = args[++index]
      if (options[name] === undefined) fail(`${arg} 需要一个值`)
    } else options.positional.push(arg)
  }
  return options
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

function hashFile(file, algorithm = 'sha256', encoding = 'hex') {
  return new Promise((resolveHash, reject) => {
    const hash = createHash(algorithm)
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolveHash(hash.digest(encoding))).on('error', reject)
  })
}

/**
 * 可复现构建的时间戳（秒）：锁定提交的提交时间，由 tools/Build-Runtime.sh 导出。
 * 缺失或不是非负整数就让构建失败——包里的字节不能带构建机上的当前时间。
 */
export function sourceDateEpoch(env = process.env) {
  const value = env.SOURCE_DATE_EPOCH
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw Error('需要 SOURCE_DATE_EPOCH（锁定提交的提交时间，秒）：tools/Build-Runtime.sh 会导出它')
  }
  return Number(value)
}

/**
 * 打包用的时间戳（秒）：优先 SOURCE_DATE_EPOCH（tools/Build-Runtime.sh 导出），其次树里 share/build.json 的 builtAt
 * （assemble 就是按 SOURCE_DATE_EPOCH 写的）；两者都没有时用 0。时间戳必须是定值，不能取构建机上的当前时间。
 */
function packageEpoch(out, env = process.env) {
  if (env.SOURCE_DATE_EPOCH !== undefined) return sourceDateEpoch(env)
  const builtAt = readJson(join(out, 'share/build.json')).builtAt
  const parsed = typeof builtAt === 'string' ? Date.parse(builtAt) : Number.NaN
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0
}

/** 权限归一：目录一律 0755；文件只要源文件带任意执行位就是 0755，否则 0644。 */
export function normaliseMode(mode) {
  return (mode & 0o111) !== 0 ? 0o755 : 0o644
}

/** 把整棵版本目录的权限归一（assemble 之后的文件来自 writeFileSync / cpSync，权限取决于构建机）。 */
export function normaliseTreeModes(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    const info = lstatSync(path)
    if (info.isDirectory()) { chmodSync(path, 0o755); normaliseTreeModes(path) } else if (info.isFile()) chmodSync(path, normaliseMode(info.mode))
  }
}

function walk(directory, base = directory) {
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...walk(path, base))
    else if (entry.isFile()) files.push(relative(base, path).split(sep).join('/'))
    // 版本目录里只允许普通文件：符号链接（cpSync 的 dereference 对嵌套链接不生效，见 copyTree）与别的特殊文件都算错。
    else fail(`版本目录里有不允许的条目：${relative(base, path)}`)
  }
  return files.sort()
}

/** 版本目录里的全部条目（目录与文件，相对路径，排序）：打包时按这份清单逐条写进归档。 */
function walkEntries(directory, base = directory, found = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    const shown = relative(base, path).split(sep).join('/')
    if (entry.isDirectory()) { found.push(shown); walkEntries(path, base, found) } else if (entry.isFile()) found.push(shown)
    else fail(`版本目录里有不允许的条目：${shown}`)
  }
  return found.sort()
}

/**
 * 逐项复制并解引用符号链接。fs.cpSync 的 dereference 只管顶层：嵌套的符号链接会按「解析成绝对路径的链接」复制，
 * 包里就会带上指向构建机路径的死链接（npm/npx/corepack、python/python3），到别的机器上 Office 的 Python 直接不可用。
 * 版本目录里不留任何符号链接：悬空链接、链接环、套接字之类的特殊文件一律让构建失败。
 */
function copyTree(source, target, seen = new Set()) {
  let info
  try { info = statSync(source) } catch (error) { fail(`源目录里有读不到的文件（悬空链接？）：${source}（${error?.code ?? error}）`) }
  if (info.isDirectory()) {
    const real = realpathSync(source)
    if (seen.has(real)) fail(`符号链接成环：${source} -> ${real}`)
    seen.add(real)
    mkdirSync(target, { recursive: true })
    chmodSync(target, 0o755)
    for (const name of readdirSync(source)) copyTree(join(source, name), join(target, name), seen)
    seen.delete(real)
    return
  }
  if (!info.isFile()) fail(`源目录里有不支持的文件类型：${source}`)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target, constants.COPYFILE_FICLONE)
  chmodSync(target, normaliseMode(info.mode))
}

const launcher = () => `#!/bin/sh
# 词元工坊 Runtime 启动器：定位自带的 Node，再执行命令实现。
set -eu
self=$(readlink -f -- "$0")
root=$(CDPATH= cd -- "$(dirname -- "$self")/.." && pwd)
# 命令实现按 TOKENWORKS_PREFIX 解析布局：自定义前缀安装时启动器自己带上，免得跑到默认前缀去。
case "$root" in
  */versions/*) prefix=\${root%/versions/*} ;;
  */current) prefix=$(dirname -- "$root") ;;
  *) prefix=$root ;;
esac
TOKENWORKS_PREFIX=\${TOKENWORKS_PREFIX:-$prefix}
export TOKENWORKS_PREFIX
node="$root/runtime/node/bin/node"
[ -x "$node" ] || node=node
exec "$node" "$root/bin/tokenworks.mjs" "$@"
`

/**
 * 把 edition/runtime/cli 摆成安装布局：bin/ 放入口，lib/tokenworks/ 放模块。
 * 入口在源码树里按 `../lib/` 引用模块，安装布局里模块在 lib/tokenworks/ 下，复制时改写这一段；
 * edition/shared 的文件按插件同样的规则换成共享文件本身（bundleSharedFiles，并检查自包含）。
 * @param {string} out 目标目录（写 bin/、lib/tokenworks/ 与 install.sh）
 * @returns {string[]} 换成自带副本的共享文件
 */
export function stageCli(out) {
  mkdirSync(join(out, 'bin'), { recursive: true })
  for (const name of ['tokenworks.mjs', 'supervisor.mjs']) {
    const target = join(out, 'bin', name)
    cpSync(join(cli, 'bin', name), target)
    writeFileSync(target, readFileSync(target, 'utf8').replaceAll("from '../lib/", "from '../lib/tokenworks/"))
  }
  cpSync(join(cli, 'install.sh'), join(out, 'install.sh'))
  const staging = mkdtempSync(join(tmpdir(), 'tokenworks-cli-'))
  try {
    cpSync(join(cli, 'lib'), join(staging, 'lib'), { recursive: true })
    for (const name of EXTRA_SHARED) cpSync(join(shared, name), join(staging, 'lib', name))
    const replaced = bundleSharedFiles(staging, shared)
    cpSync(join(staging, 'lib'), join(out, 'lib', 'tokenworks'), { recursive: true })
    return replaced
  } finally { rmSync(staging, { recursive: true, force: true }) }
}

/**
 * 确定性归档的 tar 参数：gnu 格式（不写 atime/ctime 的 pax 头）、按名字排序、固定 mtime、属主与组归零、数字属主。
 * 条目从清单文件里读（--no-recursion --verbatim-files-from），顺序由我们自己排好；-C 必须排在 --files-from 前面。
 * @param {{file: string, directory: string, list: string, sourceDateEpoch: number}} options
 */
export function tarArguments({ file, directory, list, sourceDateEpoch: epoch }) {
  return [
    '--format=gnu', '--sort=name', `--mtime=@${epoch}`, '--owner=0', '--group=0', '--numeric-owner', '--zstd',
    '-cf', file, '-C', directory, '--no-recursion', '--verbatim-files-from', `--files-from=${list}`,
  ]
}

/** 把条目写成 tar 的清单文件（放在临时目录里，不进版本目录）。 */
function tarList(entries) {
  const directory = mkdtempSync(join(tmpdir(), 'tokenworks-tar-'))
  const list = join(directory, 'entries.txt')
  writeFileSync(list, `${entries.map(path => (path === '.' ? '.' : `./${path}`)).join('\n')}\n`)
  return { list, cleanup: () => rmSync(directory, { recursive: true, force: true }) }
}

/** 打一个归档并写旁边的 .sha256；返回字节数与两个摘要。 */
async function buildArchive(entries, stagedRoot, file, epoch) {
  const { list, cleanup } = tarList(entries)
  try {
    const tar = spawnSync('tar', tarArguments({ file, directory: stagedRoot, list, sourceDateEpoch: epoch }),
      { stdio: 'inherit', env: { ...process.env, ...TAR_ENV } })
    if (tar.status !== 0) fail('打包失败（需要支持 --zstd 与 --files-from 的 tar 和 zstd）')
  } finally { cleanup() }
  const sha256 = await hashFile(file)
  const sha512 = await hashFile(file, 'sha512', 'base64')
  const bytes = statSync(file).size
  writeFileSync(`${file}.sha256`, `${sha256}  ${basename(file)}\n`)
  return { bytes, sha256, sha512 }
}

async function assemble(options) {
  const out = resolve(options.out ?? '')
  const version = options.version
  for (const name of ['desktop-runtime', 'primary-runtime', 'node', 'media-browser', 'out', 'version']) {
    if (options[name] === undefined) fail(`assemble 需要 --${name}`)
  }
  if (existsSync(out)) fail(`${out} 已存在；换一个空的输出目录`)
  const epoch = sourceDateEpoch()
  const builtAt = new Date(epoch * 1000).toISOString()
  const dsh = resolve(options['desktop-runtime'])
  const harness = readJson(join(dsh, 'node_modules/@deepseek-ai/dsh/package.json'))
  if (!harness.dependencies?.['@ustc/tokenworks-desktop']) fail('dsh 树里 @deepseek-ai/dsh 没有依赖校园包；先跑补丁里的 tokenworks-runtime.ts')
  if (!existsSync(join(dsh, 'node_modules/@ustc/tokenworks-desktop/distribution-policy.json'))) fail('dsh 树里没有校园包的停用清单')
  const lock = readJson(join(root, 'desktop.lock.json'))
  const campus = readJson(join(dsh, 'node_modules/@ustc/tokenworks-desktop/build.json'))

  mkdirSync(join(out, 'bin'), { recursive: true })
  mkdirSync(join(out, 'lib', 'tokenworks'), { recursive: true })
  mkdirSync(join(out, 'share'), { recursive: true })
  copyTree(dsh, join(out, 'runtime', 'dsh'))
  copyTree(resolve(options['primary-runtime']), join(out, 'runtime', 'primary-runtime'))
  copyTree(resolve(options.node), join(out, 'runtime', 'node'))
  copyTree(resolve(options['media-browser']), join(out, 'media-browser'))

  // 命令：bin/ 放入口，lib/tokenworks/ 放模块（入口里的 ../lib/ 引用在复制时改写）。
  console.log(`build-runtime: 共享文件已换成自带副本：${stageCli(out).join('、')}`)
  writeFileSync(join(out, 'bin', 'tokenworks'), launcher())
  chmodSync(join(out, 'bin', 'tokenworks'), 0o755)
  chmodSync(join(out, 'install.sh'), 0o755)
  // 无依赖的 Runtime API 客户端随包发出（share/sdk），调用方不依赖 CLI 的模块布局。
  cpSync(join(root, 'edition/runtime/sdk'), join(out, 'share', 'sdk'), { recursive: true })

  cpSync(join(root, 'edition/runtime/runtime.patch.yml'), join(out, 'share', 'runtime.patch.yml'))
  // 更新源配置默认取仓库里的发行方配置；TOKENWORKS_RUNTIME_UPDATES_CONFIG 让分叉或演练换一份
  // （与 tools/release/runtime-update-manifest.mjs 用的是同一个变量）。
  const publisher = readJson(process.env.TOKENWORKS_RUNTIME_UPDATES_CONFIG ?? join(root, 'edition/publisher/runtime-updates.json'))
  writeFileSync(join(out, 'share', 'runtime-updates.json'), `${JSON.stringify(publisher, null, 2)}\n`)
  writeFileSync(join(out, 'share', 'build.json'), `${JSON.stringify({
    schemaVersion: 1, version, dshVersion: campus.dshVersion ?? lock.version, node: lock.node, target: TARGET,
    upstreamCommit: lock.commit, builtAt,
  }, null, 2)}\n`)
  // 包里的第三方声明是生成的（share/THIRD_PARTY_NOTICES.md），仓库里那一份不再原样复制。
  for (const [from, to] of [[join(root, 'LICENSE'), 'LICENSE'], [join(root, 'NOTICE'), 'NOTICE']]) {
    if (existsSync(from)) cpSync(from, join(out, 'share', to))
  }
  // SBOM、构建出处与第三方声明（§12.2）：必须在核心清单算出之前写好，清单会把它们一并登记。
  writeSupplyChainFiles(out, collectSupplyChainInputs({ stagedRoot: out, repoRoot: root, version, target: TARGET, sourceDateEpoch: epoch, builtAt }))
  await manifest(out)
  console.log(`build-runtime: 已组装 ${out}`)
}

async function manifest(directory) {
  const out = resolve(directory)
  const build = readJson(join(out, 'share/build.json'))
  const plan = loadComponentPlan(join(root, 'edition/runtime/components.json'))
  // 树里已经有组件清单（package 写的）时，核心清单不再登记组件文件；assemble 之后、package 之前还没有，就先登记整棵树。
  const split = existsSync(join(out, 'share/components.json'))
  const files = []
  for (const path of walk(out)) {
    if (path === 'share/manifest.json') continue
    if (split && componentOf(plan, path) !== null) continue
    const file = join(out, path)
    files.push({ path, bytes: statSync(file).size, sha256: await hashFile(file) })
  }
  writeFileSync(join(out, 'share', 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, version: build.version, target: build.target, files }, null, 2)}\n`)
  console.log(`build-runtime: 清单 ${files.length} 个文件`)
}

async function verify(directory) {
  const out = resolve(directory)
  // 与安装脚本、update、doctor --verify 同一个核对：大小、摘要、清单外文件、符号链接。
  const verified = await verifyPackageTree(out).catch(error => fail(`清单核对不一致：${error?.message ?? error}`))
  console.log(`build-runtime: 清单核对通过（${verified.files} 个文件）`)
}

/**
 * 打包（§12.1 与 §12.3）。树里有组件时顺序不能乱：组件归档 → share/components.json（带组件归档的摘要）→
 * 核心清单 → 整棵树核对 → 核心归档。核心归档不含组件路径，组件归档恰好只含自己的路径。
 * 没有组件的树（组件路径一条都不在）沿用 assemble / manifest 写好的清单，打包不去动它。
 * @param {string} directory 版本目录
 * @param {string} [target] 核心归档路径
 * @param {{checkDeterministic?: boolean}} [options] checkDeterministic：同一棵树再打一遍，摘要不同就让构建失败
 */
async function packageArchive(directory, target, options = {}) {
  const out = resolve(directory)
  const build = readJson(join(out, 'share/build.json'))
  const version = build.version
  const archiveTarget = build.target ?? TARGET
  const file = resolve(target ?? join(root, '.local', `tokenworks-runtime-${version}-${TARGET}.tar.zst`))
  const epoch = packageEpoch(out)
  // 这棵树里实际带着的组件：一条路径都不在的组件不打包（树本来就不带它），只缺一部分就让构建失败。
  const plan = { schemaVersion: 1, components: componentPresence(loadComponentPlan(join(root, 'edition/runtime/components.json')), out) }
  normaliseTreeModes(out)
  mkdirSync(dirname(file), { recursive: true })

  const split = partitionEntries(plan, walkEntries(out))
  const archives = {}
  const componentFiles = {}
  const digests = []
  for (const component of plan.components) {
    const entries = split.components[component.id]
    const archiveFile = join(dirname(file), componentArchiveName(version, archiveTarget, component.id))
    archives[component.id] = await buildArchive(entries, out, archiveFile, epoch)
    digests.push({ id: component.id, fileName: basename(archiveFile), ...archives[component.id] })
    componentFiles[component.id] = []
    for (const path of entries) {
      const full = join(out, path)
      const info = statSync(full)
      if (!info.isFile()) continue
      componentFiles[component.id].push({ path, bytes: info.size, sha256: await hashFile(full) })
    }
  }

  // 树里有组件时才重写清单：组件清单要带上组件归档的摘要，核心清单不能登记组件文件，两者必须一起定下来。
  // 没有组件的树沿用 assemble / manifest 写好的那份清单，打包不去动它。
  if (plan.components.length > 0) {
    const document = buildComponentsDocument({ version, target: archiveTarget, plan, files: componentFiles, archives })
    writeFileSync(join(out, 'share', 'components.json'), `${JSON.stringify(document, null, 2)}\n`)
    await manifest(out)
    // 组件清单与核心清单是刚写进树里的新文件，权限取决于构建机的 umask：归档前再归一一次，
    // 否则同一棵树第一次打包与第二次打包的字节会不同。
    normaliseTreeModes(out)
    const verified = await verifyPackageTree(out).catch(error => fail(`清单核对不一致：${error?.message ?? error}`))
    // 进度走 stderr：package 的 stdout 只有最后那份 JSON，脚本（Build-Runtime.sh、流水线）按它取摘要。
    console.error(`build-runtime: 清单核对通过（核心 ${verified.files} 个文件）`)
    writeFileSync(join(dirname(file), 'components-digests.json'), `${JSON.stringify(buildComponentsDigests(digests), null, 2)}\n`)
  } else {
    // 没有组件的树沿用 assemble / manifest 写好的那份清单，但照样逐文件核对：清单与树对不上就不出包。
    const verified = await verifyPackageTree(out).catch(error => fail(`清单核对不一致：${error?.message ?? error}`))
    console.error(`build-runtime: 清单核对通过（${verified.files} 个文件）`)
  }

  const core = ['.', ...partitionEntries(plan, walkEntries(out)).core]
  const result = await buildArchive(core, out, file, epoch)

  if (options.checkDeterministic === true) {
    const temporary = mkdtempSync(join(tmpdir(), 'tokenworks-deterministic-'))
    try {
      for (const component of plan.components) {
        const archiveFile = join(temporary, componentArchiveName(version, archiveTarget, component.id))
        const again = await buildArchive(split.components[component.id], out, archiveFile, epoch)
        if (again.sha256 !== archives[component.id].sha256) fail(`组件 ${component.id} 两次打包的摘要不同：${archives[component.id].sha256} ≠ ${again.sha256}`)
      }
      const coreAgain = await buildArchive(core, out, join(temporary, basename(file)), epoch)
      if (coreAgain.sha256 !== result.sha256) fail(`核心包两次打包的摘要不同：${result.sha256} ≠ ${coreAgain.sha256}`)
      console.log(`build-runtime: 两次打包逐字节相同（${plan.components.length + 1} 个归档）`)
    } finally { rmSync(temporary, { recursive: true, force: true }) }
  }

  console.log(JSON.stringify({ file, bytes: result.bytes, sha256: result.sha256, sha512: result.sha512, components: digests }, null, 2))
}

// 只有直接运行时才解析参数；探针（tools/probes/probe-runtime-cli.mjs）导入 stageCli。
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, ...rest] = process.argv.slice(2)
  const names = ['desktop-runtime', 'primary-runtime', 'node', 'media-browser', 'out', 'version']
  const options = parse(rest, names, ['check-deterministic'])
  try {
    if (action === 'assemble') await assemble(options)
    else if (action === 'manifest') await manifest(options.positional[0] ?? fail('manifest 需要版本目录'))
    else if (action === 'verify') await verify(options.positional[0] ?? fail('verify 需要版本目录'))
    else if (action === 'package') await packageArchive(options.positional[0] ?? fail('package 需要版本目录'), options.out, { checkDeterministic: options['check-deterministic'] === true })
    else fail('用法：node tools/build/build-runtime.mjs <assemble|manifest|verify|package> …')
  } catch (error) {
    fail(error?.message ?? String(error))
  }
}
