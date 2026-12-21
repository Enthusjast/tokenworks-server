#!/usr/bin/env node
// 开发服务器：从仓库源码跑无头 Runtime，源码变更后自动重启；插件的 client bundle 变更不重启
// （Host 会轮询 bundle 并向浏览器发 rebuilt 帧，页面自己热替换）。
//
//   node tools/dev/runtime-dev.mjs [serve] [--base <版本目录>] [--port N] [--host IP] [--upstream <官方检出>]
//                                [--skip-prepare] [--no-watch] [--no-stage-plugins] [--poll[=毫秒]]
//   node tools/dev/runtime-dev.mjs prepare | status | logs | stop | url [命令自己的参数…]
//   node tools/dev/runtime-dev.mjs clean [--build]
//
// 基准树：一次完整构建（pnpm build）产出的版本目录，默认取 .local/runtime-build.json 里的 runtime 所在的版本目录，
//         也可以用 --base 或 TOKENWORKS_DEV_BASE 指定。基准树只读。
// 开发树：.local/dev —— 基准树的真实复制（约 2.7 GB、十几秒；不共享 inode，开发树里的任何就地写都改不到基准树），
//         命令实现、监督进程、覆盖层和更新源指向仓库源码；数据、状态与配置都在 .local/dev 下，与本机已装的实例无关。
// 随包插件：按源码重摆 build-campus.mjs 里不依赖独立构建目录、上游 npm 包或网络的那些（tools/dev/stage-plugins.mjs），
//         其余沿用基准树的构建产物，改到它们时只提示、不重摆。
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync,
  rmSync, statSync, symlinkSync, unlinkSync, watch, writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundledPlugins, readDistribution } from '../build/plugin-registry.mjs'
import { resolveBase } from './base.mjs'
import { restagePlugin, stagingKind } from './stage-plugins.mjs'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DEFAULT_PORT = 3088
const IGNORED_DIRECTORIES = new Set(['node_modules', '.git', 'coverage', 'artifacts', '.tmp'])
const CLI_ENTRY = join(root, 'edition/runtime/cli/bin/tokenworks.mjs')
const USAGE = `tokenworks-server 开发服务器

  pnpm dev [--base <版本目录>] [--port N] [--host IP] [--upstream <官方检出>]
           [--skip-prepare] [--no-watch] [--no-stage-plugins] [--poll[=毫秒]]
  pnpm start                      同 pnpm dev --skip-prepare（沿用已有的开发树）
  pnpm dev:prepare                只准备开发树
  pnpm dev:status | dev:logs | dev:url | dev:stop [参数…]
  pnpm dev:clean                  删掉开发树；加 --build 连同旧的构建快照与暂存目录

基准树默认取 .local/runtime-build.json（pnpm build 写的）；没有就先 pnpm build。`

const log = message => console.log(`[dev] ${message}`)

/** 开发树的全部路径（都在 .local/dev 下）。 */
export function devPaths(repo = root) {
  const dev = join(repo, '.local', 'dev')
  const version = join(dev, 'version')
  const prefix = join(dev, 'prefix')
  return {
    dev, version, prefix, current: join(prefix, 'current'),
    data: join(dev, 'data'), state: join(dev, 'state'), config: join(dev, 'config'),
    work: join(dev, 'work'), baseFile: join(dev, 'base'),
  }
}

/** 开发实例跑命令实现时的环境：前缀与 XDG 目录都指向开发树。 */
export function devEnvironment(paths, env = process.env) {
  return {
    ...env,
    TOKENWORKS_PREFIX: paths.prefix,
    XDG_DATA_HOME: paths.data,
    XDG_STATE_HOME: paths.state,
    XDG_CONFIG_HOME: paths.config,
  }
}

/**
 * @param {string[]} argv
 * @returns {{command: string, rest: string[], base?: string, upstream?: string, port: number, host: string,
 *   skipPrepare: boolean, watch: boolean, stagePlugins: boolean, pollMs?: number, build: boolean, help: boolean}}
 */
export function parseArgs(argv) {
  const options = {
    command: 'serve', rest: [], port: DEFAULT_PORT, host: '127.0.0.1',
    skipPrepare: false, watch: true, stagePlugins: true, build: false, help: false,
  }
  const commands = new Set(['serve', 'prepare', 'status', 'logs', 'stop', 'url', 'clean'])
  // status / logs / stop / url 后面的参数属于命令自己（--json、-n 50…），原样转给命令实现。
  const forwards = new Set(['status', 'logs', 'stop', 'url'])
  let index = 0
  if (argv[0] !== undefined && commands.has(argv[0])) { options.command = argv[0]; index = 1 }
  for (; index < argv.length; index++) {
    const arg = argv[index]
    if (forwards.has(options.command)) {
      if (arg === '--help' || arg === '-h') options.help = true
      else options.rest.push(arg)
      continue
    }
    if (options.command === 'clean') {
      if (arg === '--build') options.build = true
      else if (arg === '--help' || arg === '-h') options.help = true
      else throw Error(`不认识的选项 ${arg}`)
      continue
    }
    const value = name => {
      const next = argv[++index]
      if (next === undefined) throw Error(`${name} 需要一个值`)
      return next
    }
    if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--base') options.base = value(arg)
    else if (arg === '--upstream') options.upstream = value(arg)
    else if (arg === '--port') options.port = Number(value(arg))
    else if (arg === '--host') options.host = value(arg)
    else if (arg === '--skip-prepare') options.skipPrepare = true
    else if (arg === '--no-watch') options.watch = false
    else if (arg === '--no-stage-plugins') options.stagePlugins = false
    else if (arg === '--poll' || arg.startsWith('--poll=')) options.pollMs = arg === '--poll' ? 500 : Number(arg.slice('--poll='.length))
    else if (arg === '--build') options.build = true
    else if (arg.startsWith('--')) throw Error(`不认识的选项 ${arg}`)
    else options.rest.push(arg)
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) throw Error('--port 要是 1 到 65535 的整数')
  if (options.pollMs !== undefined && (!Number.isInteger(options.pollMs) || options.pollMs <= 0)) throw Error('--poll 的间隔要是正整数毫秒')
  return options
}

function assertBase(base) {
  for (const [label, file] of [
    ['DSH 树', join(base, 'runtime/dsh/node_modules/@deepseek-ai/dsh/package.json')],
    ['自带的 Node', join(base, 'runtime/node/bin/node')],
    ['构建信息', join(base, 'share/build.json')],
  ]) {
    if (!existsSync(file)) throw Error(`基准版本目录不完整，缺${label}：${file}`)
  }
}

function copyTree(source, target) {
  const info = lstatSync(source)
  if (info.isSymbolicLink()) { symlinkSync(readlinkSync(source), target); return }
  if (info.isDirectory()) {
    mkdirSync(target, { recursive: true })
    for (const name of readdirSync(source)) copyTree(join(source, name), join(target, name))
    return
  }
  copyFileSync(source, target)
}

/**
 * 整棵树的真实复制。不用硬链接：开发树与基准树共享 inode 时，Host、自带的 Python 或浏览器在开发树里就地写
 * （缓存、日志、数据库）会穿透改到基准树，而基准树是插件核对的对象和下次准备的来源。
 */
export function cloneTree(source, target) {
  // 目标目录不能先建：cp -a <源> <已存在的目录> 会把源放进目标里的同名子目录。
  rmSync(target, { recursive: true, force: true })
  mkdirSync(dirname(target), { recursive: true })
  const copied = spawnSync('cp', ['-a', source, target], { stdio: ['ignore', 'ignore', 'inherit'] })
  if (copied.status === 0) return
  rmSync(target, { recursive: true, force: true })
  copyTree(source, target)
}

/** 开发树里 bin/tokenworks 的启动器：用开发树自带的 Node 跑仓库源码里的命令实现。 */
function launcher({ paths }) {
  return `#!/bin/sh
# 开发树启动器（tools/dev/runtime-dev.mjs 生成）：用开发树自带的 Node 跑仓库源码里的命令实现。
set -eu
node=${JSON.stringify(join(paths.version, 'runtime/node/bin/node'))}
[ -x "$node" ] || node=node
TOKENWORKS_PREFIX=${JSON.stringify(paths.prefix)}
export TOKENWORKS_PREFIX
exec "$node" ${JSON.stringify(CLI_ENTRY)} "$@"
`
}

/**
 * 按基准树准备开发树：复制四棵大目录，命令实现与覆盖层指向仓库源码，写开发版的构建信息。
 * @param {{root?: string, base: string, paths?: ReturnType<typeof devPaths>}} options
 */
export function prepareLayout({ repo = root, base, paths = devPaths(repo) }) {
  assertBase(base)
  rmSync(paths.version, { recursive: true, force: true })
  mkdirSync(paths.version, { recursive: true })
  for (const name of ['runtime/dsh', 'runtime/node', 'runtime/primary-runtime', 'media-browser']) {
    if (existsSync(join(base, name))) cloneTree(join(base, name), join(paths.version, name))
  }
  mkdirSync(join(paths.version, 'bin'), { recursive: true })
  mkdirSync(join(paths.version, 'share'), { recursive: true })
  for (const name of ['tokenworks.mjs', 'supervisor.mjs']) {
    symlinkSync(join(repo, 'edition/runtime/cli/bin', name), join(paths.version, 'bin', name))
  }
  writeFileSync(join(paths.version, 'bin', 'tokenworks'), launcher({ paths }), { mode: 0o755 })
  symlinkSync(join(repo, 'edition/runtime/runtime.patch.yml'), join(paths.version, 'share', 'runtime.patch.yml'))
  symlinkSync(join(repo, 'edition/publisher/runtime-updates.json'), join(paths.version, 'share', 'runtime-updates.json'))
  symlinkSync(join(repo, 'edition/runtime/sdk'), join(paths.version, 'share', 'sdk'))
  const lock = JSON.parse(readFileSync(join(repo, 'desktop.lock.json'), 'utf8'))
  writeFileSync(join(paths.version, 'share', 'build.json'), `${JSON.stringify({
    schemaVersion: 1, version: `${lock.productVersion}-dev`, dshVersion: lock.version, node: lock.node, target: 'linux-x64',
    upstreamCommit: lock.commit, builtAt: new Date(0).toISOString(),
  }, null, 2)}\n`)
  mkdirSync(paths.prefix, { recursive: true })
  if (lstatSync(paths.current, { throwIfNoEntry: false }) !== undefined) unlinkSync(paths.current)
  symlinkSync(paths.version, paths.current)
  mkdirSync(paths.work, { recursive: true })
  writeFileSync(paths.baseFile, `${base}\n`)
  return paths
}

/** 要盯的目录：edition/runtime（含命令实现、覆盖层）、edition/shared、edition/plugins，以及 edition 根下的 distribution.json。 */
export function watchRoots(repo = root) {
  return [
    { dir: join(repo, 'edition/runtime'), recursive: true },
    { dir: join(repo, 'edition/shared'), recursive: true },
    { dir: join(repo, 'edition/plugins'), recursive: true },
    { dir: join(repo, 'edition'), recursive: false },
  ]
}

/** 就绪后打印的地址：带上启动行里的进程 token，浏览器直接打开就能连上（只打印在开发终端里；命令实现自己的输出仍然涂掉 token）。地址放在行尾，复制时不会带上后面的字。 */
export function readyMessage(state) {
  const url = typeof state.launchURL === 'string' && state.launchURL.length > 0 ? state.launchURL : state.baseURL
  return `已就绪（版本 ${state.version}）：${url}`
}

const isClientSource = file => file === 'src/client.js' || file === 'src/client.ts' || file.startsWith('src/client/')

/**
 * 一批变更（相对仓库根的路径）该怎么处理。
 * @param {{paths: string[], distribution: object}} options
 * @returns {{restart: string[], plugins: {entry: object, files: string[], clientOnly: boolean}[], notes: string[]}}
 *   restart：重启的理由；plugins：要重摆的随包插件（clientOnly：只有 client bundle 的源码变了，不重启）；
 *   notes：开发树做不到的事（提示，不动）。
 */
export function classifyChanges({ paths, distribution }) {
  const entries = bundledPlugins(distribution)
  const restart = new Set()
  const notes = new Set()
  const plugins = new Map()
  for (const path of paths) {
    if (path === 'edition/runtime/runtime.patch.yml' || path === 'edition/runtime/components.json') { restart.add(path); continue }
    if (path.startsWith('edition/runtime/cli/')) { restart.add('edition/runtime/cli'); continue }
    if (path.startsWith('edition/shared/')) { restart.add('edition/shared'); continue }
    if (path === 'edition/distribution.json') {
      notes.add('edition/distribution.json 变了：随包插件的配置与预设由完整校园构建生成（cordis.patch.yml），开发树不重摆；改用 pnpm build 重新出基准树再重启。')
      continue
    }
    if (!path.startsWith('edition/plugins/')) continue
    const entry = entries.find(item => path === item.source || path.startsWith(`${item.source}/`))
    if (entry === undefined) continue
    if (stagingKind(entry) === null) {
      notes.add(`插件 ${entry.id} 的构建在开发树里不支持（独立构建目录、上游依赖或校园包本身）：改用 pnpm build 重新出基准树再重启。`)
      continue
    }
    const file = path.slice(entry.source.length + 1)
    const current = plugins.get(entry.id) ?? { entry, files: [], clientOnly: true }
    current.files.push(file)
    if (!isClientSource(file)) current.clientOnly = false
    plugins.set(entry.id, current)
  }
  return { restart: [...restart], plugins: [...plugins.values()], notes: [...notes] }
}

/**
 * 源码监听：每个目录一个 fs.watch（自己遍历，避开 node_modules）；--poll 时改成定时比对 mtime 与大小。
 * @param {{root?: string, pollMs?: number, onChange: (paths: string[]) => void}} options
 * @returns {{close: () => void}}
 */
export function createWatcher({ repo = root, pollMs, onChange }) {
  const roots = watchRoots(repo)
  const queue = new Set()
  let timer = null
  const flush = () => {
    timer = null
    const batch = [...queue]
    queue.clear()
    if (batch.length > 0) onChange(batch)
  }
  const enqueue = path => {
    queue.add(relative(repo, path).split(sep).join('/'))
    if (timer === null) timer = setTimeout(flush, 250)
  }
  const walk = function* (directory, recursive) {
    yield directory
    if (!recursive) return
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (item.isDirectory() && !IGNORED_DIRECTORIES.has(item.name)) yield* walk(join(directory, item.name), true)
    }
  }

  if (pollMs !== undefined) {
    let seen = new Map()
    let first = true
    const scan = () => {
      const next = new Map()
      for (const item of roots) {
        if (!existsSync(item.dir)) continue
        for (const directory of walk(item.dir, item.recursive)) {
          for (const child of readdirSync(directory, { withFileTypes: true })) {
            if (!child.isFile()) continue
            const file = join(directory, child.name)
            let key
            try { const info = statSync(file); key = `${info.mtimeMs}:${info.size}` } catch { continue }
            next.set(file, key)
            if (!first && seen.get(file) !== key) enqueue(file)
          }
        }
      }
      if (!first) for (const file of seen.keys()) if (!next.has(file)) enqueue(file)
      seen = next
      first = false
    }
    scan()
    const interval = setInterval(scan, pollMs)
    return { close: () => { clearInterval(interval); clearTimeout(timer) } }
  }

  const watchers = new Map()
  const sync = () => {
    const wanted = new Set()
    for (const item of roots) {
      if (!existsSync(item.dir)) continue
      for (const directory of walk(item.dir, item.recursive)) {
        wanted.add(directory)
        if (watchers.has(directory)) continue
        const watcher = watch(directory, (_event, name) => {
          if (name === null) { for (const child of readdirSync(directory)) enqueue(join(directory, child)); return }
          enqueue(join(directory, String(name)))
        })
        watcher.on('error', () => {})
        watchers.set(directory, watcher)
      }
    }
    for (const [directory, watcher] of watchers) {
      if (wanted.has(directory)) continue
      watcher.close()
      watchers.delete(directory)
    }
  }
  sync()
  const rescan = setInterval(sync, 5_000)
  return { close: () => { clearInterval(rescan); clearTimeout(timer); for (const watcher of watchers.values()) watcher.close() } }
}

function readRecord(repo) {
  try { return JSON.parse(readFileSync(join(repo, '.local', 'runtime-build.json'), 'utf8')) } catch { return {} }
}

/** 没有链接上游依赖时补上（tsdown、sharp、app-builder-lib 都从官方检出解析）。 */
function ensureNodeModules(options) {
  if (existsSync(join(root, 'node_modules', 'tsdown'))) return true
  const upstream = resolve(options.upstream ?? process.env.TOKENWORKS_UPSTREAM ?? readRecord(root).upstream ?? join(root, '.local', 'dsh-p0'))
  if (!existsSync(join(upstream, 'node_modules'))) {
    log('没有链接上游依赖（找不到官方检出）：client bundle 沿用基准树的构建产物，宿主侧改动照常重摆。')
    return false
  }
  log(`链接上游依赖：${upstream}`)
  const linked = spawnSync(process.execPath, [join(root, 'tools/build/prepare-desktop-dev.mjs'), upstream], { stdio: 'inherit' })
  return linked.status === 0
}

async function restage(entries, paths, distribution) {
  const modules = join(paths.version, 'runtime', 'dsh', 'node_modules')
  const results = []
  for (const entry of entries) {
    const packageDirectory = join(modules, entry.name)
    if (!existsSync(packageDirectory)) { log(`开发树里没有 ${entry.name}（基准树没带它）：新增随包插件要完整构建。`); continue }
    try {
      results.push({ entry, ...(await restagePlugin({ entry, packageDirectory, distribution, workDirectory: paths.work })) })
    } catch (error) {
      log(`重摆 ${entry.id} 失败：${error?.message ?? error}`)
      results.push({ entry, failed: true })
    }
  }
  return results
}

async function serve(options) {
  const paths = devPaths(root)
  const base = resolveBase({ base: options.base })
  if (!options.skipPrepare || !existsSync(paths.current)) {
    log(`准备开发树：${paths.dev}（基准 ${base}）`)
    prepareLayout({ base, paths })
  } else if (readFileSync(paths.baseFile, 'utf8').trim() !== base) {
    log(`注意：开发树是按 ${readFileSync(paths.baseFile, 'utf8').trim()} 准备的，与现在的基准树不同；要换基准树请去掉 --skip-prepare。`)
  }
  const distribution = readDistribution(root)
  const node = existsSync(join(paths.version, 'runtime/node/bin/node')) ? join(paths.version, 'runtime/node/bin/node') : process.execPath
  mkdirSync(paths.work, { recursive: true })
  if (options.stagePlugins) {
    ensureNodeModules(options)
    const entries = bundledPlugins(distribution).filter(entry => stagingKind(entry) !== null)
    const results = await restage(entries, paths, distribution)
    log(`已按源码重摆 ${results.filter(result => !result.failed).length} 个随包插件` +
      `${results.some(result => result.clientSkipped) ? '（其中 client bundle 沿用基准树：没有 tsdown）' : ''}。`)
  }

  let child = null
  let stopping = false
  let spawnedAt = 0
  let stateTimer = null
  const start = () => {
    spawnedAt = Date.now()
    child = spawn(node, [CLI_ENTRY, 'start', '--foreground', '--port', String(options.port), '--host', options.host],
      { env: devEnvironment(paths), stdio: 'inherit' })
    const started = child
    started.on('exit', (code, signal) => {
      if (child === started) child = null
      if (stopping) return
      log(`Runtime 退出（${signal ?? `退出码 ${code}`}）。${options.watch ? '等源码变更后自动重启。' : ''}`)
      if (code === 3) log('提示：另一个操作占着开发实例（多半是上一次没退干净的 pnpm dev）；先运行 pnpm dev:stop。')
    })
    let announced = false
    clearInterval(stateTimer)
    stateTimer = setInterval(() => {
      if (announced || child !== started) return
      try {
        const state = JSON.parse(readFileSync(join(paths.state, 'tokenworks-runtime', 'runtime.json'), 'utf8'))
        if (Date.parse(state.startedAt) < spawnedAt - 1_000) return
        if (state.phase === 'ready') { announced = true; log(readyMessage(state)) }
      } catch { /* 状态文件还没写或正在重写。 */ }
    }, 300)
  }
  const stop = async () => {
    const current = child
    if (current === null) return
    stopping = true
    const exited = once(current, 'exit')
    current.kill('SIGTERM')
    await exited
    stopping = false
  }

  log(`启动 Runtime（端口 ${options.port}，监听 ${options.host}）`)
  start()

  let chain = Promise.resolve()
  let restarting = false
  let again = null
  let finishing = false
  const restart = async reason => {
    if (finishing) return
    if (restarting) { again = reason; return }
    restarting = true
    try {
      log(`重启 Runtime：${reason}`)
      await stop()
      // 正在退出时不再拉起新的 Runtime：否则它会变成没人管的孤儿，占着操作锁。
      if (!finishing) start()
    } finally {
      restarting = false
      if (again !== null) { const reason = again; again = null; await restart(reason) }
    }
  }
  const handle = async batch => {
    const plan = classifyChanges({ paths: batch, distribution })
    for (const note of plan.notes) log(note)
    const reasons = [...plan.restart]
    const hot = []
    for (const item of plan.plugins) {
      const [result] = await restage([item.entry], paths, distribution)
      if (result === undefined || result.failed) continue
      if (item.clientOnly && result.client) { hot.push(item.entry.id); continue }
      if (item.clientOnly && result.clientSkipped) { log(`插件 ${item.entry.id} 的 client bundle 没有重打（没有 tsdown）：这次改动不生效。`); continue }
      reasons.push(`插件 ${item.entry.id}`)
    }
    if (hot.length > 0) log(`已重打 client bundle：${hot.join('、')}。Host 会向浏览器发 rebuilt 帧，页面自动热替换，不需要重启。`)
    if (reasons.length > 0) await restart(reasons.join('、'))
  }
  const watcher = options.watch
    ? createWatcher({ pollMs: options.pollMs, onChange: batch => { chain = chain.then(() => handle(batch)).catch(error => log(`处理变更时出错：${error?.message ?? error}`)) } })
    : { close: () => {} }
  if (options.watch) log('正在监听 edition/ 下的源码变更（Ctrl+C 退出）。')

  const finish = async code => {
    if (finishing) return
    finishing = true
    watcher.close()
    clearInterval(stateTimer)
    // 等正在处理的那一批变更做完（它不会再拉起新的 Runtime），再停掉当前的。
    await chain
    await stop()
    process.exit(code)
  }
  process.on('SIGINT', () => { void finish(130) })
  process.on('SIGTERM', () => { void finish(0) })
  // 前台命令一直等到被信号打断；子进程意外退出时留在监听里等下一次变更。
  await new Promise(() => {})
}

function runCli(options) {
  const paths = devPaths(root)
  if (!existsSync(paths.current)) { log('还没有开发树：先运行 pnpm dev 或 pnpm dev:prepare。'); return 1 }
  const node = existsSync(join(paths.version, 'runtime/node/bin/node')) ? join(paths.version, 'runtime/node/bin/node') : process.execPath
  const result = spawnSync(node, [CLI_ENTRY, options.command, ...options.rest], { env: devEnvironment(paths), stdio: 'inherit' })
  return result.status ?? 1
}

function clean(options) {
  const paths = devPaths(root)
  rmSync(paths.dev, { recursive: true, force: true })
  log(`已删掉开发树：${paths.dev}`)
  if (!options.build) return 0
  const local = join(root, '.local')
  for (const name of readdirSync(local)) {
    if (!/^(src|runtime-build)-/.test(name)) continue
    rmSync(join(local, name), { recursive: true, force: true })
    log(`已删掉 ${name}`)
  }
  return 0
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options
  try { options = parseArgs(process.argv.slice(2)) } catch (error) {
    process.stderr.write(`tokenworks dev: ${error?.message ?? error}\n${USAGE}`)
    process.exit(2)
  }
  if (options.help) { console.log(USAGE); process.exit(0) }
  const run = async () => {
    if (options.command === 'serve') await serve(options)
    else if (options.command === 'prepare') {
      const paths = devPaths(root)
      prepareLayout({ base: resolveBase({ base: options.base }), paths })
      log(`开发树已准备：${paths.dev}`)
    } else if (options.command === 'clean') process.exitCode = clean(options)
    else process.exitCode = runCli(options)
  }
  run().catch(error => {
    process.stderr.write(`tokenworks dev: ${error?.message ?? error}\n`)
    process.exit(1)
  })
}
