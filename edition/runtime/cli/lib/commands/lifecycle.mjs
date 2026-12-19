// start / stop / restart / status / url / logs（§6.1、§6.2、§6.3）。
import { once } from 'node:events'
import { open, readFile, stat } from 'node:fs/promises'
import { concreteHost, readConfig } from '../config.mjs'
import { call } from '../host-client.mjs'
import { parseOptions, seconds } from '../options.mjs'
import { resolve } from '../paths.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { ensureProfile } from '../profile.mjs'
import { logTail, portFree, spawnSupervisor, stopSupervisor, waitForReady } from '../process.mjs'
import { withoutToken } from '../redact.mjs'
import { runningState } from '../state.mjs'
import { hostSession, profileId, requireInstalled } from '../session.mjs'

const out = line => process.stdout.write(`${line}\n`)
const err = line => process.stderr.write(`${line}\n`)

/** 退出码：0 成功；1 失败；3 已运行；2 未运行。 */
export async function start(args) {
  const options = parseOptions(args, { booleans: ['foreground', 'safe'], strings: ['port', 'host', 'remote-passphrase-file'] })
  const layout = resolve()
  await requireInstalled(layout)
  const config = await readConfig(layout)
  const port = Number(options.port ?? config.port)
  const host = String(options.host ?? config.host)
  if (!Number.isInteger(port) || port < 1 || port > 65535) { err('端口必须是 1–65535 的整数。'); return 1 }
  try { concreteHost(host) } catch { err('--host 只能是一个具体的 IP 地址（不接受通配符）。'); return 1 }

  const { running, state } = await runningState(layout)
  if (running) {
    err(`已经在运行（PID ${state.pid}，${state.baseURL}）。用 tokenworks restart 或 tokenworks stop。`)
    return 3
  }
  if (host !== '127.0.0.1') err(`警告：监听地址是 ${host}，不是 127.0.0.1；Runtime 默认只对本机开放（§8.1）。`)
  if (!(await portFree(port, host))) {
    err(`端口 ${port} 已被占用。换一个：tokenworks start --port <端口>`)
    return 1
  }

  // profile 初始化会按默认权限建出数据目录：先把它收紧到 0700。
  await ensurePrivateDir(layout.dataHome)
  const profile = await ensureProfile(layout)
  if (profile.created) out(`已初始化 profile：${layout.profileDir}`)
  else if (profile.added) out(`profile 补齐了 bundle：${profile.added.join('、')}`)

  const supervisorArgs = ['--port', String(port), '--host', host]
  if (options.safe) supervisorArgs.push('--safe')
  if (options.foreground) supervisorArgs.push('--foreground')
  if (options['remote-passphrase-file'] !== undefined) supervisorArgs.push('--remote-passphrase-file', String(options['remote-passphrase-file']))
  const child = spawnSupervisor({ layout, args: supervisorArgs, foreground: options.foreground === true })
  if (options.foreground === true) {
    const [code] = await once(child, 'exit')
    return typeof code === 'number' ? code : 1
  }
  child.unref()

  const ready = await waitForReady(layout, { pid: child.pid })
  if (!ready.ok) {
    err(ready.reason === 'supervisor-exited' ? '启动失败，监督进程已退出。日志末尾：' : '等待就绪超时。日志末尾：')
    const tail = await logTail(layout)
    if (tail.length > 0) err(tail)
    else err('日志是空的：用 tokenworks start --foreground 在前台跑一遍，看监督进程自己的报错。')
    await stopSupervisor(layout, { timeoutMs: 10_000 }).catch(() => {})
    return 1
  }
  out(`已启动：${ready.state.baseURL}`)
  // 启动地址带一次性登录凭据：不进默认输出，要用就显式 `tokenworks url --token`。
  out('打开 Web 界面：tokenworks url --token（地址里带一次性登录凭据，所以不在默认输出里）')
  out('（tokenworks status 看状态；tokenworks login 登录学校账号。）')
  return 0
}

export async function stop(args) {
  const options = parseOptions(args, { strings: ['timeout'] })
  const layout = resolve()
  const result = await stopSupervisor(layout, { timeoutMs: seconds(options.timeout, 30) * 1000 })
  if (result.alreadyStopped === true) { out('没有在运行。'); return 0 }
  if (result.timedOut === true) { err('超时：监督进程没有退出。可以再试一次，或手动结束它。'); return 1 }
  out('已停止。')
  return 0
}

/** restart = stop 之后 start；`--timeout` 归 stop，其余参数归 start。 */
export async function restart(args) {
  const stopArgs = []
  const startArgs = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--timeout') { stopArgs.push(arg, args[++index] ?? ''); continue }
    if (arg.startsWith('--timeout=')) { stopArgs.push(arg); continue }
    startArgs.push(arg)
  }
  const stopped = await stop(stopArgs)
  if (stopped !== 0) return stopped
  return start(startArgs)
}

export async function status(args) {
  const options = parseOptions(args, { booleans: ['json'] })
  const layout = resolve()
  const { state, running } = await runningState(layout)
  const account = running ? await accountSummary(layout) : null
  if (options.json === true) {
    out(JSON.stringify({
      running,
      ...(state === null ? {} : {
        pid: state.pid, hostPid: state.hostPid, baseURL: state.baseURL, version: state.version, dshVersion: state.dshVersion,
        startedAt: state.startedAt, exitCode: state.exitCode ?? null,
      }),
      account,
    }, null, 2))
    return running ? 0 : 2
  }
  if (!running) {
    out('未运行。')
    if (state?.exitCode !== undefined && state.exitCode !== null) out(`上次退出码：${state.exitCode}`)
    return 2
  }
  out('运行中')
  out(`  PID ${state.pid}（Host ${state.hostPid}）`)
  out(`  地址 ${state.baseURL}`)
  out(`  版本 ${state.version}（DSH ${state.dshVersion}）`)
  out(`  启动于 ${state.startedAt}`)
  out(`  账号 ${account ?? '未知'}`)
  return 0
}

/** 账号状态只取名字，不取令牌（§8.4）。 */
async function accountSummary(layout) {
  try {
    const { session } = await hostSession(layout)
    const id = await profileId(session)
    const account = await call(session, 'oidcAccounts/status', { profileID: id })
    if (account?.state !== 'connected') return '未登录'
    return `已登录：${account.userName ?? account.profileID}${account.organization ? `（${account.organization}）` : ''}`
  } catch { return '未知' }
}

/** 默认只给不带凭据的地址；`--token` 才给带一次性登录凭据的启动地址。 */
export async function url(args = []) {
  const options = parseOptions(args, { booleans: ['token'] })
  const layout = resolve()
  const { state, running } = await runningState(layout)
  if (!running || typeof state?.launchURL !== 'string' || state.launchURL.length === 0) {
    err('没有在运行，或状态文件里没有启动地址。')
    return 2
  }
  if (options.token === true) { out(state.launchURL); return 0 }
  out(withoutToken(state.launchURL) ?? state.baseURL)
  return 0
}

export async function logs(args) {
  const options = parseOptions(args, { booleans: ['follow'], strings: ['lines'], shorts: { f: 'follow', n: 'lines' } })
  const layout = resolve()
  const { running } = await runningState(layout)
  if (!running) { err('没有在运行。'); return 2 }
  const wanted = options.lines === undefined ? 50 : Number(options.lines)
  if (!Number.isInteger(wanted) || wanted < 1) { err('-n 必须是正整数。'); return 1 }
  let size = 0
  try {
    const text = await readFile(layout.logFile, 'utf8')
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    out(lines.slice(-wanted).join('\n'))
    size = Buffer.byteLength(text)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (options.follow !== true) return 0
  // 跟随：按文件大小增量读，Ctrl-C 结束。
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 250))
    const handle = await open(layout.logFile, 'r').catch(() => null)
    if (handle === null) continue
    try {
      const info = await handle.stat()
      if (info.size < size) size = 0
      if (info.size > size) {
        const buffer = Buffer.alloc(info.size - size)
        await handle.read(buffer, 0, buffer.length, size)
        size = info.size
        process.stdout.write(buffer.toString('utf8'))
      }
    } finally { await handle.close() }
  }
}

/** doctor 用：文件是否存在。 */
export async function exists(file) {
  try { await stat(file); return true } catch { return false }
}
