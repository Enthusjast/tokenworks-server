#!/usr/bin/env node
// 组装无头 Runtime 的发行目录（docs/planning/TOKENWORKS-RUNTIME.md §12）。
//
//   node tools/build/build-runtime.mjs assemble --desktop-runtime <dsh 树> --primary-runtime <目录> --node <目录>
//        --media-browser <目录> --out <版本目录> --version <版本>
//   node tools/build/build-runtime.mjs manifest <版本目录>
//   node tools/build/build-runtime.mjs verify <版本目录>
//   node tools/build/build-runtime.mjs package <版本目录> --out <tokenworks-runtime-<版本>-linux-x64.tar.zst>
//
// 12.2 的 A 路线：dsh 树由官方的 prepare:dsh 产出，再由补丁里的 apps/desktop/scripts/tokenworks-runtime.ts 并入校园包；
// 这里只负责把树、primary runtime、Node、媒体浏览器和 tokenworks 命令摆成 §4 的布局，写清单并打包。
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { constants, copyFileSync, createReadStream, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { verifyPackageTree } from '../../edition/runtime/cli/lib/verify-package.mjs'
import { bundleSharedFiles } from './shared-files.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const shared = join(root, 'edition/shared')
const cli = join(root, 'edition/runtime/cli')
const TARGET = 'linux-x64'
/** edition/shared 里 CLI 用到、但源码树里没有转一手文件的（由 software-update-protocol.mjs 间接依赖）。 */
const EXTRA_SHARED = ['content-update-protocol.mjs', 'authenticode.mjs']

const fail = message => { console.error(`build-runtime: ${message}`); process.exit(1) }

function parse(args, names) {
  const options = { positional: [] }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg.startsWith('--')) {
      const name = arg.slice(2)
      if (!names.includes(name)) fail(`不认识的选项 ${arg}`)
      options[name] = args[++index]
      if (options[name] === undefined) fail(`${arg} 需要一个值`)
    } else options.positional.push(arg)
  }
  return options
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

function hashFile(file) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolveHash(hash.digest('hex'))).on('error', reject)
  })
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
    for (const name of readdirSync(source)) copyTree(join(source, name), join(target, name), seen)
    seen.delete(real)
    return
  }
  if (!info.isFile()) fail(`源目录里有不支持的文件类型：${source}`)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target, constants.COPYFILE_FICLONE)
  chmodSync(target, info.mode & 0o777)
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

async function assemble(options) {
  const out = resolve(options.out ?? '')
  const version = options.version
  for (const name of ['desktop-runtime', 'primary-runtime', 'node', 'media-browser', 'out', 'version']) {
    if (options[name] === undefined) fail(`assemble 需要 --${name}`)
  }
  if (existsSync(out)) fail(`${out} 已存在；换一个空的输出目录`)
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

  cpSync(join(root, 'edition/runtime/runtime.patch.yml'), join(out, 'share', 'runtime.patch.yml'))
  // 更新源配置默认取仓库里的发行方配置；TOKENWORKS_RUNTIME_UPDATES_CONFIG 让分叉或演练换一份
  // （与 tools/release/runtime-update-manifest.mjs 用的是同一个变量）。
  const publisher = readJson(process.env.TOKENWORKS_RUNTIME_UPDATES_CONFIG ?? join(root, 'edition/publisher/runtime-updates.json'))
  writeFileSync(join(out, 'share', 'runtime-updates.json'), `${JSON.stringify(publisher, null, 2)}\n`)
  writeFileSync(join(out, 'share', 'build.json'), `${JSON.stringify({
    schemaVersion: 1, version, dshVersion: campus.dshVersion ?? lock.version, node: lock.node, target: TARGET,
    upstreamCommit: lock.commit, builtAt: new Date().toISOString(),
  }, null, 2)}\n`)
  for (const [from, to] of [
    [join(root, 'LICENSE'), 'LICENSE'],
    [join(root, 'NOTICE'), 'NOTICE'],
    [join(root, 'THIRD_PARTY_NOTICES.md'), 'THIRD_PARTY_NOTICES.md'],
  ]) {
    if (existsSync(from)) cpSync(from, join(out, 'share', to))
  }
  await manifest(out)
  console.log(`build-runtime: 已组装 ${out}`)
}

async function manifest(directory) {
  const out = resolve(directory)
  const build = readJson(join(out, 'share/build.json'))
  const files = []
  for (const path of walk(out)) {
    if (path === 'share/manifest.json') continue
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

async function packageArchive(directory, target) {
  const out = resolve(directory)
  const build = readJson(join(out, 'share/build.json'))
  const file = resolve(target ?? join(root, '.local', `tokenworks-runtime-${build.version}-${TARGET}.tar.zst`))
  mkdirSync(dirname(file), { recursive: true })
  const tar = spawnSync('tar', ['--zstd', '-cf', file, '-C', out, '.'], { stdio: 'inherit' })
  if (tar.status !== 0) fail('打包失败（需要支持 --zstd 的 tar 和 zstd）')
  const sha256 = await hashFile(file)
  const sha512 = await new Promise((resolveHash, reject) => {
    const hash = createHash('sha512')
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolveHash(hash.digest('base64'))).on('error', reject)
  })
  writeFileSync(`${file}.sha256`, `${sha256}  ${file.split(sep).at(-1)}\n`)
  console.log(JSON.stringify({ file, bytes: statSync(file).size, sha256, sha512 }, null, 2))
}

// 只有直接运行时才解析参数；探针（tools/probes/probe-runtime-cli.mjs）导入 stageCli。
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, ...rest] = process.argv.slice(2)
  const names = ['desktop-runtime', 'primary-runtime', 'node', 'media-browser', 'out', 'version']
  const options = parse(rest, names)
  try {
    if (action === 'assemble') await assemble(options)
    else if (action === 'manifest') await manifest(options.positional[0] ?? fail('manifest 需要版本目录'))
    else if (action === 'verify') await verify(options.positional[0] ?? fail('verify 需要版本目录'))
    else if (action === 'package') await packageArchive(options.positional[0] ?? fail('package 需要版本目录'), options.out)
    else fail('用法：node tools/build/build-runtime.mjs <assemble|manifest|verify|package> …')
  } catch (error) {
    fail(error?.message ?? String(error))
  }
}
