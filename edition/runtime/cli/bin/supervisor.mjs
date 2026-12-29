#!/usr/bin/env node
// 监督进程（§6.2、§7）：
// 拿实例锁 → 拉起 Host（独立进程组）→ 读启动行拿 token → readiness handshake → 写状态文件 → 涂改日志 → 转发信号。
// Host 退出后清掉它的子进程；意外退出时记下退出码后退出，不自动重启。
// 作为容器 PID 1 时也是它：SIGTERM / SIGINT / SIGQUIT 都转发给 Host。
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { createRuntimeApi } from '../lib/api/host-api.mjs'
import { readConfig, trustedCa } from '../lib/config.mjs'
import { call, openSession, probeIndex } from '../lib/host-client.mjs'
import { createLogWriter } from '../lib/log-file.mjs'
import { acquireInstanceLock } from '../lib/lock.mjs'
import { identityFields, pidIdentity } from '../lib/pid-identity.mjs'
import { mediaEnvironment, PROFILE_NAME, requiredFiles, resolve } from '../lib/paths.mjs'
import { ensurePrivateDir } from '../lib/private-dir.mjs'
import { RUN_MARKER, findByRunMarker, terminateTree } from '../lib/process-tree.mjs'
import { runReadiness } from '../lib/readiness.mjs'
import { findLaunchURL, redact, tokenOf } from '../lib/redact.mjs'
import { clearState, runningState, writeState } from '../lib/state.mjs'

/** 转发 SIGTERM 之后等 Host 自己退出；超过这个时间才强杀。DSH 首次 SIGTERM 优雅退出最长 5 秒。
 * 容器或 systemd 的停止超时比这个短时，用 TOKENWORKS_KILL_GRACE_MS（非负整数毫秒）调小。 */
const KILL_GRACE_MS = (() => {
  const raw = process.env.TOKENWORKS_KILL_GRACE_MS
  if (raw === undefined || raw === '') return 20_000
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : 20_000
})()
const READINESS_TIMEOUT_MS = 60_000

function parseArgs(argv) {
  const options = { safe: false, foreground: false, allowInsecureHttp: false }
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index]
    if (value === '--safe') options.safe = true
    else if (value === '--foreground') options.foreground = true
    else if (value === '--allow-insecure-http') options.allowInsecureHttp = true
    else if (value === '--port' || value === '--host' || value === '--remote-passphrase-file') {
      const next = argv[++index]
      if (next === undefined) throw new Error(`${value} 需要一个值`)
      options[value.slice(2)] = next
    } else throw new Error(`监督进程不认识参数 ${value}`)
  }
  return options
}

const isLoopback = host => host === '127.0.0.1' || host === '::1'
const layout = resolve()

/**
 * 启动前的失败：分离模式下 stderr 没人接（process.mjs 用 stdio: ignore 拉起监督进程），
 * 所以除了 stderr 也写进日志，`tokenworks start` 失败时才能把原因打给用户。
 */
async function fatal(message, code = 1) {
  process.stderr.write(`tokenworks: ${message}\n`)
  try {
    await ensurePrivateDir(layout.stateHome)
    const writer = await createLogWriter(layout.logFile)
    await writer.append(`${new Date().toISOString()} 监督进程启动失败：${message}\n`)
  } catch { /* 日志写不进去就算了，stderr 已经说过。 */ }
  process.exit(code)
}
process.on('uncaughtException', error => { void fatal(`监督进程异常：${error?.stack ?? error}`) })

const options = await (async () => {
  try { return parseArgs(process.argv.slice(2)) } catch (error) { await fatal(error?.message ?? String(error)) }
})()
const config = await readConfig(layout).catch(error => fatal(error?.message ?? String(error)))
const host = options.host ?? config.host
const port = Number(options.port ?? config.port)
const foreground = options.foreground

if (layout.versionRoot === null) await fatal('没有找到安装目录（current 符号链接）。先运行安装脚本。')
for (const [label, file] of requiredFiles(layout)) {
  if (file === null) continue
  try { await stat(file) } catch { await fatal(`安装不完整，缺少${label}：${file}`) }
}

// 实例锁：拿到锁才读状态和端口，两个监督进程不能同时管一个实例（§7.1）。
const lock = await acquireInstanceLock(layout, { command: `supervisor ${process.argv.slice(2).join(' ')}`.trim() })
if (!lock.acquired) await fatal(`另一个监督进程已经在运行（PID ${lock.holder?.pid}，始于 ${lock.holder?.acquiredAt}）。`, 3)
process.on('exit', () => lock.releaseSync())
const { running } = await runningState(layout)
if (running) {
  await lock.release()
  await fatal('已经在运行。', 3)
}

// 非回环监听没有 TLS 一律不启动（§10.3）；start 已经拦过一遍，监督进程自己也要拦（它可以被直接拉起）。
if (!isLoopback(host) && config.tls === null && config.allowInsecureHttp !== true && !options.allowInsecureHttp) {
  await fatal(`监听地址 ${host} 不是本机回环地址，又没有配置 TLS；明文监听会把登录凭据和对话暴露给网络上的人。配 TLS 并设 publicUrl，或只监听 127.0.0.1。开发时：tokenworks start --allow-insecure-http。`, 13)
}

await ensurePrivateDir(layout.dataHome)
await ensurePrivateDir(layout.stateHome)

const build = await readFile(layout.buildFile, 'utf8').then(text => JSON.parse(text)).catch(() => ({}))
const version = typeof build.version === 'string' ? build.version : '0.0.0'
const dshVersion = typeof build.dshVersion === 'string' ? build.dshVersion : 'unknown'

let queue = Promise.resolve()
const writer = await createLogWriter(layout.logFile)
const log = line => {
  const text = `${redact(line)}\n`
  queue = queue.then(() => writer.append(text)).catch(() => {})
  if (foreground) process.stdout.write(text)
  return queue
}

// TLS 模式用 https；IPv6 监听地址要加方括号。CLI 按状态文件里的这个地址连回来，两边必须一致。
const scheme = config.tls === null ? 'http' : 'https'
const localBase = `${scheme}://${host.includes(':') ? `[${host}]` : host}:${port}/`
const ca = await trustedCa(config).catch(error => fatal(error?.message ?? String(error)))
const advertisedOrigin = config.publicUrl === null ? undefined : new URL(config.publicUrl).origin

await log(`=== ${new Date().toISOString()} tokenworks ${version} start (${localBase}${options.safe ? '，安全模式' : ''}${!isLoopback(host) ? `，监听 ${host}${config.tls === null ? '（开发模式，明文）' : ''}` : ''}) ===`)

// dsh 的命令行是 `dsh [--profile] <name> [启动器选项] [应用参数]`：启动器选项（--patch）必须排在
// Web 应用的参数（--no-open/--host/--port）之前，否则后面的参数都当成应用参数，--patch 会报 unknown option。
const args = [layout.dshBin, '--profile', PROFILE_NAME]
for (const patch of [layout.policyFile, layout.runtimePatch, ...config.extraPatches]) args.push('--patch', patch)
args.push('--no-open', '--host', host, '--port', String(port))
if (config.publicUrl !== null) args.push('--public-url', config.publicUrl)
for (const trusted of config.trustedHosts) args.push('--trusted-host', trusted)
if (config.tls !== null) args.push('--tls-cert', config.tls.cert, '--tls-key', config.tls.key)

const passphraseFile = options['remote-passphrase-file'] ?? config.remotePassphraseFile
const env = {
  ...process.env,
  ...config.env,
  DSH_HOME: layout.dataHome,
  DSH_TELEMETRY_DISABLED: '1',
  NODE_USE_SYSTEM_CA: '1',
  TOKENWORKS_APP_ID: 'cn.edu.ustc.tokenworks',
  TOKENWORKS_USER_AGENT_PRODUCT: `TokenWorks/${version}`,
  DSH_PRIMARY_RUNTIME: layout.primaryRuntime,
  DSH_OFFICE_PYTHON: path.join(layout.primaryRuntime, 'dependencies', 'python', 'bin', 'python3'),
  DSH_OFFICE_NODE: path.join(layout.primaryRuntime, 'dependencies', 'node', 'bin', 'node'),
  ...mediaEnvironment(layout.runtimeTree, layout.mediaBrowser),
}
// 学校登录的回调地址跟着对外地址走（反代终止 TLS、非回环监听时，redirect_uri 必须是用户浏览器能到的那个 origin）。
if (config.publicUrl !== null) env.TOKENWORKS_OIDC_PUBLIC_BASE_URL = new URL(config.publicUrl).origin
else delete env.TOKENWORKS_OIDC_PUBLIC_BASE_URL
// Runtime 没有桌面外壳：桥接管道一律不继承，否则校园插件会以为自己在 Electron 里。
delete env.TOKENWORKS_DESKTOP_BRIDGE_FD
delete env.ELECTRON_RUN_AS_NODE
if (options.safe) env.TOKENWORKS_SAFE_MODE = '1'
else delete env.TOKENWORKS_SAFE_MODE
// 口令只经文件路径传：直接给口令的环境变量一律不继承，免得它留在 Host 及其子进程的环境里。
delete env.TOKENWORKS_REMOTE_PASSPHRASE
if (typeof passphraseFile === 'string' && passphraseFile.length > 0) env.TOKENWORKS_REMOTE_PASSPHRASE_FILE = passphraseFile
else delete env.TOKENWORKS_REMOTE_PASSPHRASE_FILE
// 这次启动的标记：Host 退出后按它找出全部子孙（进程组里的、逃出进程组的），一个不漏。
const runId = randomUUID()
env[RUN_MARKER] = runId

// detached：Host 自成一个进程组，停止时能把 Office、Chrome 之类一并收掉（§7.4）。
const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
const self = identityFields(pidIdentity(process.pid))
const hostIdentity = pidIdentity(child.pid)
let state = {
  ...self,
  hostPid: child.pid,
  ...(hostIdentity === null ? {} : { hostPidStartTime: hostIdentity.startTime }),
  instanceId: layout.instanceId,
  phase: 'starting',
  // 升级后照着它恢复：safe 模式与口令文件不在配置里。
  options: { safe: options.safe, remotePassphraseFile: passphraseFile ?? null, allowInsecureHttp: options.allowInsecureHttp },
  baseURL: localBase,
  version,
  dshVersion,
  startedAt: new Date().toISOString(),
  exitCode: null,
}
await writeState(layout, state)

let launching = false
let stopping = false
let finished = false
let killTimer
const readiness = new AbortController()

const onLine = line => {
  void log(line)
  const url = findLaunchURL(line)
  if (url === undefined || launching || state.phase !== 'starting') return
  if (url.origin !== new URL(localBase).origin && url.origin !== advertisedOrigin) {
    void log(`警告：启动行里的地址 ${url.origin} 既不是监听地址也不是 publicUrl，不当作启动地址。`)
    return
  }
  launching = true
  void becomeReady(url)
}

/** Runtime API 的句柄：只有一份，Host 退出或就绪失败时都要先收掉。 */
let apiHandle = null

async function closeApi() {
  const handle = apiHandle
  apiHandle = null
  if (handle === null) return
  try { await handle.close() } catch (error) { await log(`关闭 Runtime API 失败：${error?.message ?? error}`) }
}

/** 就绪之后才起 API：它要拿启动行里的进程 token 连 Host。起不来只记日志，不能拦住 Host。 */
async function startApi(ready) {
  try {
    apiHandle = await createRuntimeApi({
      layout,
      config,
      host: { baseURL: ready.baseURL, token: tokenOf(ready.launchURL), ca },
      log,
    })
    await log(`Runtime API 已启动（${apiHandle.server?.socketPath ?? '未监听'}）。`)
  } catch (error) {
    apiHandle = null
    await log(`Runtime API 没有启动：${error?.message ?? error}`)
  }
}

async function becomeReady(url) {
  const result = await runReadiness({ baseURL: localBase, launchURL: url.href, advertisedOrigin, ca, timeoutMs: READINESS_TIMEOUT_MS, signal: readiness.signal, log: line => log(line) })
  // 检查期间 Host 已经退出或正在停止：状态由退出流程收尾，这里不再写。
  if (finished || stopping) return
  if (!result.ok) {
    await log(`就绪检查没有通过：${result.failures.join('；')}`)
    state = { ...state, phase: 'failed', launchURL: url.href, checks: result.checks, failedAt: new Date().toISOString() }
    await writeState(layout, state)
    // Host 要被结束：先把接口收掉，别让还在跑的请求挂在半路。
    await closeApi()
    // Host 起来了但不能用：结束它，状态文件留着失败原因。
    signalHost('SIGTERM')
    killTimer = setTimeout(() => { void log('Host 没有按时退出，强制结束。'); signalHost('SIGKILL') }, KILL_GRACE_MS)
    killTimer.unref?.()
    return
  }
  if (finished || stopping) return
  state = { ...state, phase: 'ready', readyAt: new Date().toISOString(), launchURL: url.href, checks: result.checks }
  await writeState(layout, state)
  await log('已就绪，状态文件已写。')
  await startApi(state)
  void confirmConfiguration(state)
}

function pipe(stream) {
  let buffer = ''
  stream.setEncoding('utf8')
  stream.on('data', chunk => {
    buffer += chunk
    for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      onLine(line)
    }
  })
  stream.on('end', () => { if (buffer.length > 0) onLine(buffer) })
}
pipe(child.stdout)
pipe(child.stderr)

/**
 * 无浏览器时由监督进程按健康检查确认校园配置（§17 第 3 项）。
 * 只有 Host 自己报告「等待确认」、且带 token 取首页成功，才提交；否则保持原样，下次启动再回退。
 */
async function confirmConfiguration(ready) {
  if (!config.confirmConfiguration) return
  try {
    const token = new URL(ready.launchURL).searchParams.get('token')
    const session = await openSession({ baseURL: ready.baseURL, token, ca })
    const status = await call(session, 'tokenworksUpdates/status')
    if (status?.awaitingConfirmation !== true) return
    if (!(await probeIndex({ baseURL: ready.baseURL, token, ca }))) {
      await log('校园配置在等确认，但 Web 界面自检没过，不提交。')
      return
    }
    await call(session, 'tokenworksUpdates/confirmStartup')
    await log('已按健康检查确认校园配置。')
  } catch (error) {
    await log(`确认校园配置失败：${error?.message ?? error}`)
  }
}

/** 给 Host 的整个进程组发信号；它不在了就算。 */
function signalHost(signal) {
  try { process.kill(-child.pid, signal) } catch { try { child.kill(signal) } catch { /* 已经退出。 */ } }
}

const forward = signal => {
  if (stopping) return
  stopping = true
  void log(`收到 ${signal}，转发给 Host。`)
  signalHost(signal === 'SIGQUIT' ? 'SIGTERM' : signal)
  killTimer = setTimeout(() => { void log('Host 没有按时退出，强制结束。'); signalHost('SIGKILL') }, KILL_GRACE_MS)
  killTimer.unref?.()
}
process.on('SIGTERM', () => forward('SIGTERM'))
process.on('SIGINT', () => forward('SIGINT'))
// 容器与 systemd 的优雅停止信号：按 SIGTERM 处理。
process.on('SIGQUIT', () => forward('SIGQUIT'))

child.on('error', error => {
  void log(`拉起 Host 失败：${error?.message ?? error}`).finally(() => process.exit(1))
})

child.on('exit', (code, signal) => {
  finished = true
  readiness.abort()
  clearTimeout(killTimer)
  // 主动停止时一律算成功（systemd 的 Restart=on-failure 不该因为强杀而重启）；意外退出才记退出码。
  const exitCode = stopping ? 0 : (code === null ? 1 : code)
  const finish = async () => {
    await log(`Host 退出（code=${code ?? 'null'} signal=${signal ?? 'null'}）。`)
    // Host 没了，接口再留着只会对着一个死掉的 Host 报错：先收掉。
    await closeApi()
    const stubborn = await terminateTree({ root: child.pid, group: child.pid, pids: findByRunMarker(`${RUN_MARKER}=${runId}`), graceMs: stopping ? 3000 : 1000 }).catch(() => [])
    if (stubborn.length > 0) await log(`强制结束了 ${stubborn.length} 个残留进程：${stubborn.join('、')}`)
    await queue
    if (stopping) {
      // 正常停止：清理状态文件（§6.2）。
      await clearState(layout)
    } else {
      // 意外退出或就绪检查失败：留下退出码与失败原因，status 会显示；不自动重启。
      await writeState(layout, { ...state, pid: null, hostPid: null, exitCode, stoppedAt: new Date().toISOString() })
    }
    await lock.release()
  }
  finish().catch(error => { process.stderr.write(`tokenworks: ${error?.stack ?? error}\n`) }).finally(() => process.exit(exitCode))
})
