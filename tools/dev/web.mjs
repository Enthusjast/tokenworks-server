#!/usr/bin/env node
// 只做工作区选择和进程编排。TS、tsdown、Vite watch 都交给锁定提交的 scripts/dev-web.ts。
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { acquireLock } from '../../edition/runtime/cli/lib/lock.mjs'
import { mediaEnvironment } from '../../edition/runtime/cli/lib/paths.mjs'
import { readLock } from '../build/lock.mjs'
import { installedPnpmIntegrity, installPnpm } from '../build/pinned-toolchain.mjs'
import { repoRoot } from './base.mjs'
import { buildCampus, campusInstallAnchor, campusReady, watchCampus } from './web-campus.mjs'

const usage = `pnpm setup:web [--upstream <官方检出>] [--upstream-only]
pnpm dev:web [--skip-build] [--no-serve] [--poll[=毫秒]] [--upstream-only] [--port N] [--no-open]
pnpm start:web [--upstream-only] [--port N] [--no-open]
pnpm dsh <官方 CLI 参数> | build:artifacts | build:web | typecheck | lint | vitest [参数…]
默认用独立的开发 Home；Web 服务只监听回环地址，终端输出带 token 的访问链接。`

export function webOptions(command, argv) {
  const options = { command, args: [], upstreamOnly: false, skipBuild: false, noServe: false, pollMs: 500 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--upstream' || arg.startsWith('--upstream=')) {
      const value = arg === '--upstream' ? argv[++i] : arg.slice('--upstream='.length)
      if (!value || value.startsWith('-')) throw Error('--upstream 需要目录')
      options.upstream = value
    } else if (arg === '--upstream-only') options.upstreamOnly = true
    else if (command === 'dev' && arg === '--no-serve') options.noServe = true
    else if (command === 'dev' && arg === '--skip-build') options.skipBuild = true
    else if (command === 'dev' && (arg === '--poll' || arg.startsWith('--poll='))) {
      options.pollMs = arg === '--poll' ? 500 : Number(arg.slice(7))
      if (!Number.isSafeInteger(options.pollMs) || options.pollMs < 1) throw Error('--poll 要求正整数毫秒')
    } else if (['dev', 'start'].includes(command) && (arg === '--no-open' || arg === '--')) continue
    else options.args.push(arg)
  }
  if (options.noServe && options.args.length) throw Error('--no-serve 不接受 Host 参数')
  if (['setup', 'build:artifacts'].includes(command) && options.args.length && !options.args.includes('--help')) throw Error(`不认识的参数：${options.args[0]}`)
  if (['dev', 'start'].includes(command)) {
    for (const [i, arg] of options.args.entries()) {
      if (arg === '--host' || arg.startsWith('--host=')) {
        const host = arg === '--host' ? options.args[i + 1] : arg.slice(7)
        if (!['127.0.0.1', '::1'].includes(host)) throw Error('开发服务器只允许回环地址，请用 SSH 隧道访问')
      }
    }
  }
  return options
}

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const dir = join(repoRoot, '.local/dev-web')
const stateFile = join(dir, 'build.json')
const patch = join(repoRoot, 'edition/desktop/deepseek.patch')
const pnpmRoot = join(repoRoot, '.local/pnpm')
const pnpm = join(pnpmRoot, 'node_modules/pnpm/bin/pnpm.cjs')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

export function selectUpstream(explicit, previous, lock, root = repoRoot) {
  if (explicit !== undefined) return resolve(explicit)
  const record = join(root, '.local/runtime-build.json')
  for (const candidate of [previous, existsSync(record) && read(record).upstream, join(root, '.local/dsh-p0')]) {
    if (candidate && existsSync(join(candidate, '.git')) && git(candidate, 'rev-parse', 'HEAD') === lock.commit) return candidate
  }
  return join(root, '.local/dev-web', `dsh-${lock.commit.slice(0, 12)}`)
}

function checkout(upstream, lock, explicit) {
  if (!existsSync(upstream)) {
    if (explicit) throw Error(`指定的官方检出不存在：${upstream}`)
    const tmp = mkdtempSync(join(dir, 'checkout-'))
    try {
      git(tmp, 'init', '-q')
      git(tmp, 'remote', 'add', 'origin', lock.repository)
      git(tmp, 'fetch', '--depth=1', 'origin', lock.commit)
      git(tmp, 'switch', '--detach', lock.commit)
      renameSync(tmp, upstream)
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }
  if (git(upstream, 'rev-parse', 'HEAD') !== lock.commit) throw Error(`官方检出必须停在 ${lock.commit}：${upstream}`)
  if (spawnSync('git', ['apply', '--reverse', '--check', patch], { cwd: upstream, stdio: 'ignore' }).status === 0) return false
  if (git(upstream, 'status', '--porcelain')) throw Error('官方检出已有改动且无法确认补丁，未覆盖。请用干净的独立检出。')
  git(upstream, 'apply', patch)
  return true
}

// Linux 下每个阶段单独成组，停止时包含 pnpm、Vite 以及 tsdown 拉起的后代。
function processes(upstream, env) {
  const active = new Set()
  let stopped = false
  function run(args, cwd = upstream, extra = {}, onLine) {
    if (stopped) throw Error('开发环境已停止')
    const stdio = onLine ? ['ignore', 'pipe', 'inherit'] : 'inherit'
    const child = spawn(process.execPath, args, { cwd, env: { ...env, ...extra }, stdio, detached: true })
    if (onLine) {
      const lines = createInterface({ input: child.stdout })
      lines.on('line', line => { console.log(line); onLine(line) })
    }
    const done = new Promise((ok, fail) => {
      child.once('error', fail)
      child.once('exit', (code, signal) => {
        if (stopped || code === 0) ok()
        else fail(Error(`${args.slice(0, 3).join(' ')} 退出：${signal ?? code}`))
      })
    })
    const stage = { child, done }
    active.add(stage)
    return done.finally(() => active.delete(stage))
  }
  let stopping
  function stop() {
    stopping ??= shutdown()
    return stopping
  }
  async function shutdown() {
    stopped = true
    const stages = [...active]
    function signal(name) {
      for (const { child } of stages) {
        if (!child.pid) continue
        try { process.kill(-child.pid, name) } catch (error) { if (error.code !== 'ESRCH') throw error }
      }
    }
    signal('SIGTERM')
    const deadline = setTimeout(() => signal('SIGKILL'), 8000)
    await Promise.allSettled(stages.map(s => s.done))
    clearTimeout(deadline)
  }
  return { run, stop, stopped: () => stopped }
}

async function main(options) {
  const { command, args, upstreamOnly } = options
  if (['setup', 'dev', 'start', 'build:artifacts'].includes(command) && args.includes('--help')) return console.log(usage)
  const lock = readLock(repoRoot)
  if (process.versions.node !== lock.node) {
    const bin = join(repoRoot, '.local/toolchain', `node-v${lock.node}-${process.platform}-${process.arch}`, 'bin')
    const node = join(bin, 'node')
    if (!existsSync(node) || node === process.execPath || !process.execve) {
      throw Error(`请切换到 Node ${lock.node}（.nvmrc），或运行 bash tools/dev/toolchain.sh node tools/dev/web.mjs setup`)
    }
    process.execve(node, [node, ...process.argv.slice(1)], { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` })
  }
  const previous = existsSync(stateFile) ? read(stateFile) : {}
  const explicit = options.upstream ?? process.env.TOKENWORKS_UPSTREAM
  const upstream = selectUpstream(explicit, previous.upstream, lock)
  const prepare = command === 'setup' || command === 'build:artifacts' || (command === 'dev' && !options.skipBuild)
  const missing = '开发产物缺失或与锁定底座不符，请先运行 pnpm setup:web'
  const fingerprint = createHash('sha256').update(lock.commit).update(readFileSync(patch))
    .update(readFileSync(join(repoRoot, 'edition/distribution.json'))).update(lock.productVersion).digest('hex')
  const current = previous.upstream === upstream && previous.fingerprint === fingerprint
  const built = ['apps/web/dist/index.html', 'packages/client/web/lib/index.js', 'packages/boot/app-boot/lib/index.js', 'packages/typert/registry/lib/index.js', 'packages/client/store/lib/index.js']
    .every(file => existsSync(join(upstream, file)))
  const primary = join(dir, 'runtime', lock.commit, 'primary-runtime')
  const home = join(dir, upstreamOnly || command === 'dsh' ? 'upstream-home' : 'home')
  const env = { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', TOKENWORKS_IDENTITY: 'development',
    TMPDIR: '/tmp', NODE_USE_SYSTEM_CA: '1',
    TOKENWORKS_USER_AGENT_PRODUCT: `TokenWorks/${lock.productVersion}`, TOKENWORKS_APP_ID: lock.appId,
    DSH_GATE_CONCURRENCY: process.env.DSH_GATE_CONCURRENCY || '2', npm_execpath: pnpm,
    PATH: [dirname(process.execPath), join(pnpmRoot, 'node_modules/.bin'), process.env.PATH].join(delimiter) }
  for (const key of ['TOKENWORKS_RELEASE', 'TOKENWORKS_DESKTOP_BRIDGE_FD', 'ELECTRON_RUN_AS_NODE', 'TOKENWORKS_SAFE_MODE',
    'TOKENWORKS_OIDC_PUBLIC_BASE_URL', 'TOKENWORKS_REMOTE_PASSPHRASE', 'TOKENWORKS_REMOTE_PASSPHRASE_FILE']) delete env[key]
  const { run, stop, stopped } = processes(upstream, env)
  const locks = []
  async function claim(role) {
    const entry = await acquireLock(join(dir, 'locks', role), { role, instanceId: 'web', command })
    if (!entry.acquired) throw Error(`${role} 正在使用开发目录（PID ${entry.holder?.pid}），请先停止对应进程`)
    locks.push(entry)
  }
  let closeWatch
  const interrupt = () => { void stop() }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    if (prepare || ['dev', 'build:web', 'typecheck', 'lint'].includes(command)) await claim('build')
    if (prepare || (['dev', 'start'].includes(command) && !options.noServe)) await claim('host')
    const patched = prepare && !current && checkout(upstream, lock, explicit !== undefined)
    if (!existsSync(join(upstream, '.git')) || git(upstream, 'rev-parse', 'HEAD') !== lock.commit) throw Error(missing)
    if (installedPnpmIntegrity(pnpmRoot) !== lock.pnpmIntegrity) installPnpm({ prefix: pnpmRoot, lock })
    mkdirSync(home, { recursive: true, mode: 0o700 })
    console.error(`[web] DSH ${lock.version}：${upstream}`)
    const task = (...argv) => run([pnpm, ...argv])
    if (prepare && (!current || command === 'setup' || !existsSync(join(upstream, 'node_modules/tsx')))) {
      await run([pnpm, 'install', '--frozen-lockfile'], upstream, { ELECTRON_SKIP_BINARY_DOWNLOAD: '1' })
    }
    if (!existsSync(join(upstream, 'node_modules/tsx'))) throw Error(missing)
    if (command === 'vitest') return await task('exec', 'vitest', ...args)
    if (command === 'build:web') return await task('--dir', 'apps/web', 'run', 'build', ...args)
    if (command === 'lint' && args.length) return await run(['--import', 'tsx', 'scripts/run-oxlint.ts', ...args])
    if (['lint', 'typecheck'].includes(command)) return await task('run', command, ...args)
    if (command === 'dsh') return await run(['--import', 'tsx/esm', 'apps/cli/src/bin.ts', ...args])
    if (prepare && (!built || patched || command === 'build:artifacts')) {
      await task('run', 'build:artifacts')
    } else if (!built) throw Error(missing)
    if (stopped()) return
    let project = current ? previous.project : undefined
    if (!upstreamOnly) {
      if (!existsSync(join(primary, 'runtime.json'))) {
        if (!prepare) throw Error(missing)
        await task('run', 'prepare:primary-runtime', '--target', 'linux-x64', '--output', dirname(primary), '--cache', join(repoRoot, '.local/downloads/primary'))
      }
      if (prepare && (command !== 'dev' || !campusReady(project))) project = await buildCampus({ dir, upstream, primary, run })
      if (!campusReady(project)) throw Error(missing)
    }
    if (prepare && (!upstreamOnly || !previous.project)) {
      if (stopped()) return
      writeFileSync(`${stateFile}.tmp`, JSON.stringify({ upstream, fingerprint, project }, null, 2) + '\n')
      renameSync(`${stateFile}.tmp`, stateFile)
      if (project && previous.project !== project && previous.project && dirname(previous.project) === dir && previous.project.startsWith(join(dir, 'project-'))) {
        rmSync(previous.project, { recursive: true, force: true })
      }
    }
    if (prepare && command !== 'dev') return console.log('[web] 开发环境就绪')
    if (prepare && options.noServe) locks.pop().releaseSync()
    const stages = []
    if (command === 'dev') {
      if (!upstreamOnly) closeWatch = await watchCampus(project, options.pollMs)
      if (stopped()) return
      // 官方在 tsdown 首轮构建完成后才打印这一行。提前启动会让浏览器在 HMR 本身重编时订阅旧模块。
      const ready = Promise.withResolvers()
      const watch = run(['--import', 'tsx', 'scripts/dev-web.ts', '--skip-build', '--no-serve', `--poll=${options.pollMs}`], upstream, {}, line => {
        if (line.startsWith('dev-web: watching ')) ready.resolve(true)
      })
      const timeout = setTimeout(() => ready.reject(Error('等待 DSH 首轮客户端编译超时')), 180_000)
      try {
        if (!await Promise.race([ready.promise, watch])) return
      } finally { clearTimeout(timeout) }
      stages.push(watch)
    }
    if (!options.noServe) {
      const host = upstreamOnly
        ? ['apps/cli/src/bin.ts', 'web', '--no-open']
        : [join(repoRoot, 'tools/dev/web-host.mjs'), campusInstallAnchor(project, upstream)]
      const paths = upstreamOnly ? {} : { DSH_PRIMARY_RUNTIME: primary,
        DSH_OFFICE_PYTHON: join(primary, 'dependencies/python/bin/python3'), DSH_OFFICE_NODE: join(primary, 'dependencies/node/bin/node'),
        ...mediaEnvironment(join(project, 'campus')) }
      stages.push(run(['--import', 'tsx/esm', ...host, ...args], upstream, paths))
    }
    await Promise.race(stages)
  } finally {
    await Promise.all([stop(), closeWatch?.()])
    for (const lock of locks) lock.releaseSync()
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
  }
}

if (import.meta.main) {
  try { await main(webOptions(process.argv[2], process.argv.slice(3))) }
  catch (error) { console.error(`[web] ${error.message}`); process.exitCode = 1 }
}
