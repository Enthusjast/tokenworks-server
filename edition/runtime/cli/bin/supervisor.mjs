#!/usr/bin/env node
// 监督进程（docs/planning/TOKENWORKS-RUNTIME.md §6.2）：
// 拉起 Host、读启动行拿 token、写状态文件、涂改日志、转发信号。Host 意外退出时记下退出码后退出，不自动重启。
import { spawn } from 'node:child_process'
import { appendFile, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { readConfig } from '../lib/config.mjs'
import { call, openSession, probeIndex } from '../lib/host-client.mjs'
import { PROFILE_NAME, requiredFiles, resolve } from '../lib/paths.mjs'
import { ensurePrivateDir } from '../lib/private-dir.mjs'
import { findLaunchURL, redact } from '../lib/redact.mjs'
import { clearState, runningState, writeState } from '../lib/state.mjs'

/** 转发 SIGTERM 之后等 Host 自己退出；超过这个时间才强杀。DSH 首次 SIGTERM 优雅退出最长 5 秒。 */
const KILL_GRACE_MS = 20_000

function parseArgs(argv) {
  const options = { safe: false, foreground: false }
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index]
    if (value === '--safe') options.safe = true
    else if (value === '--foreground') options.foreground = true
    else if (value === '--port' || value === '--host' || value === '--remote-passphrase-file') {
      const next = argv[++index]
      if (next === undefined) throw new Error(`${value} 需要一个值`)
      options[value.slice(2)] = next
    } else throw new Error(`监督进程不认识参数 ${value}`)
  }
  return options
}

const layout = resolve()

/**
 * 启动前的失败：分离模式下 stderr 没人接（process.mjs 用 stdio: ignore 拉起监督进程），
 * 所以除了 stderr 也写进日志，`tokenworks start` 失败时才能把原因打给用户。
 */
async function fatal(message, code = 1) {
  process.stderr.write(`tokenworks: ${message}\n`)
  try {
    await ensurePrivateDir(layout.stateHome)
    await appendFile(layout.logFile, `${new Date().toISOString()} 监督进程启动失败：${message}\n`)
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
const { running } = await runningState(layout)
if (running) await fatal('已经在运行。', 3)

await ensurePrivateDir(layout.dataHome)
await ensurePrivateDir(layout.stateHome)

const build = await readFile(layout.buildFile, 'utf8').then(text => JSON.parse(text)).catch(() => ({}))
const version = typeof build.version === 'string' ? build.version : '0.0.0'
const dshVersion = typeof build.dshVersion === 'string' ? build.dshVersion : 'unknown'

let queue = Promise.resolve()
const log = line => {
  const text = `${redact(line)}\n`
  queue = queue.then(() => appendFile(layout.logFile, text)).catch(() => {})
  if (foreground) process.stdout.write(text)
  return queue
}

await log(`=== ${new Date().toISOString()} tokenworks ${version} start (${host}:${port}${options.safe ? '，安全模式' : ''}) ===`)
if (host !== '127.0.0.1') await log(`警告：监听地址是 ${host}，不是 127.0.0.1；请确认这是你要的（§8.1）。`)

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
  DSH_MEDIA_BROWSER: layout.mediaBrowser,
}
// Runtime 没有桌面外壳：桥接管道一律不继承，否则校园插件会以为自己在 Electron 里。
delete env.TOKENWORKS_DESKTOP_BRIDGE_FD
delete env.ELECTRON_RUN_AS_NODE
if (options.safe) env.TOKENWORKS_SAFE_MODE = '1'
else delete env.TOKENWORKS_SAFE_MODE
// 口令只经文件路径传：直接给口令的环境变量一律不继承，免得它留在 Host 及其子进程的环境里。
delete env.TOKENWORKS_REMOTE_PASSPHRASE
if (typeof passphraseFile === 'string' && passphraseFile.length > 0) env.TOKENWORKS_REMOTE_PASSPHRASE_FILE = passphraseFile
else delete env.TOKENWORKS_REMOTE_PASSPHRASE_FILE

const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
const localBase = `http://${host}:${port}/`
const advertisedOrigin = config.publicUrl === null ? undefined : new URL(config.publicUrl).origin
let state = null
let stopping = false
let killTimer

const onLine = line => {
  void log(line)
  const url = findLaunchURL(line)
  if (url === undefined || state !== null) return
  if (url.origin !== new URL(localBase).origin && url.origin !== advertisedOrigin) {
    void log(`警告：启动行里的地址 ${url.origin} 既不是监听地址也不是 publicUrl，不当作启动地址。`)
    return
  }
  state = {
    pid: process.pid, hostPid: child.pid, baseURL: localBase, launchURL: url.href,
    version, dshVersion, startedAt: new Date().toISOString(), exitCode: null,
  }
  void writeState(layout, state)
    .then(() => log('已就绪，状态文件已写。'))
    .then(() => confirmConfiguration(state))
    .catch(error => log(`写状态文件失败：${error?.message ?? error}`))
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
    const session = await openSession({ baseURL: ready.baseURL, token })
    const status = await call(session, 'tokenworksUpdates/status')
    if (status?.awaitingConfirmation !== true) return
    if (!(await probeIndex({ baseURL: ready.baseURL, token }))) {
      await log('校园配置在等确认，但 Web 界面自检没过，不提交。')
      return
    }
    await call(session, 'tokenworksUpdates/confirmStartup')
    await log('已按健康检查确认校园配置。')
  } catch (error) {
    await log(`确认校园配置失败：${error?.message ?? error}`)
  }
}

const forward = signal => {
  if (stopping) return
  stopping = true
  void log(`收到 ${signal}，转发给 Host。`)
  child.kill(signal)
  killTimer = setTimeout(() => { void log('Host 没有按时退出，强制结束。'); child.kill('SIGKILL') }, KILL_GRACE_MS)
  killTimer.unref?.()
}
process.on('SIGTERM', () => forward('SIGTERM'))
process.on('SIGINT', () => forward('SIGINT'))

child.on('error', error => {
  void log(`拉起 Host 失败：${error?.message ?? error}`).finally(() => process.exit(1))
})

child.on('exit', (code, signal) => {
  clearTimeout(killTimer)
  const exitCode = code === null ? 1 : code
  const finish = async () => {
    await log(`Host 退出（code=${code ?? 'null'} signal=${signal ?? 'null'}）。`)
    await queue
    if (stopping) {
      // 正常停止：清理状态文件（§6.2）。
      await clearState(layout)
    } else if (state !== null) {
      // 意外退出：留下退出码，status 会显示；不自动重启。
      await writeState(layout, { ...state, pid: null, hostPid: null, exitCode, stoppedAt: new Date().toISOString() })
    }
  }
  finish().catch(() => {}).finally(() => process.exit(exitCode))
})
