// start / stop / restart / status / url / logs（§6.1、§6.2、§6.3、§7、§9）。
// 会改状态的命令都在操作锁里跑：并发时后来者立刻失败（退出码 3），不做双切换。
import { once } from 'node:events'
import { open, readFile } from 'node:fs/promises'
import { concreteHost, readConfig } from '../config.mjs'
import { EXIT, failure } from '../errors.mjs'
import { readInstanceLock, withOperationLock } from '../lock.mjs'
import { assertDataCompatible, runMigrations } from '../migrations.mjs'
import { parseMachineOptions, parseOptions, seconds } from '../options.mjs'
import { emitJson, err, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { findByRunMarker, findOrphans, orphanPorts, runMarkerOf, terminateTree } from '../process-tree.mjs'
import { ensureProfile } from '../profile.mjs'
import { logTail, portFree, spawnSupervisor, stopSupervisor, waitForReady } from '../process.mjs'
import { withoutToken } from '../redact.mjs'
import { accountStatus, requireInstalled } from '../session.mjs'
import { runningState } from '../state.mjs'

const isLoopback = host => host === '127.0.0.1' || host === '::1'

/** 端口上本实例的孤儿 Runtime（状态文件丢了、进程还在）。 */
const orphansOn = (layout, port) => findOrphans(layout, [port])

async function startUnlocked(layout, options) {
  await requireInstalled(layout)
  // 数据比本版本新（更新的版本迁移过）就拒绝启动，不去改它。
  await assertDataCompatible(layout)
  const config = await readConfig(layout)
  const port = Number(options.port ?? config.port)
  const host = String(options.host ?? config.host)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw failure('usage', '端口必须是 1–65535 的整数')
  try { concreteHost(host) } catch { throw failure('usage', '--host 只能是一个具体的 IP 地址（不接受通配符）') }

  const { running, state } = await runningState(layout)
  if (running) throw failure('already-running', `已经在运行（PID ${state.pid}，${state.baseURL}）。用 tokenworks restart 或 tokenworks stop。`)
  // 监督进程正在启动（拿着实例锁）时不能再起一个。
  const holder = await readInstanceLock(layout)
  if (holder !== null) throw failure('locked', `另一个监督进程正在启动这个实例（PID ${holder.pid}）。`)
  // 非回环监听没有 TLS：登录凭据、Cookie 和对话都走明文。除非明确进入开发模式，否则不启动（§10.3）。
  const insecureAllowed = config.allowInsecureHttp === true || options['allow-insecure-http'] === true
  if (!isLoopback(host) && config.tls === null && !insecureAllowed) {
    throw failure('insecure-listener', `监听地址 ${host} 不是本机回环地址，又没有配置 TLS：明文监听会把登录凭据和对话暴露给网络上的人。给 Host 配 TLS（config set tls '<{"cert":…,"key":…}>'）并设好 publicUrl，或只监听 127.0.0.1 用 SSH 隧道/反向代理访问。开发时明确接受风险：tokenworks start --allow-insecure-http。`, {
      details: { host, port, tls: false },
    })
  }
  if (!isLoopback(host)) err(`注意：监听地址是 ${host}，不是本机回环地址${config.tls === null ? '（开发模式，明文）' : ''}。`)
  const orphans = orphansOn(layout, port)
  if (orphans.length > 0) {
    throw failure('orphan-runtime', `端口 ${port} 被本实例的孤儿 Runtime 占用（PID ${orphans.map(identity => identity.pid).join('、')}）；tokenworks stop 会清理它。`)
  }
  if (!(await portFree(port, host))) throw failure('port-in-use', `端口 ${port} 已被占用。换一个：tokenworks start --port <端口>`)

  // profile 初始化会按默认权限建出数据目录：先把它收紧到 0700。
  await ensurePrivateDir(layout.dataHome)
  const profile = await ensureProfile(layout)
  // 数据迁移：每步有备份和 journal；失败就停在这里，不拉起 Host。JSON 模式下 stdout 只放文档。
  await runMigrations(layout, { log: options.json === true ? err : out })

  const supervisorArgs = ['--port', String(port), '--host', host]
  if (options.safe) supervisorArgs.push('--safe')
  if (options['allow-insecure-http']) supervisorArgs.push('--allow-insecure-http')
  if (options.foreground) supervisorArgs.push('--foreground')
  if (options['remote-passphrase-file'] !== undefined) supervisorArgs.push('--remote-passphrase-file', String(options['remote-passphrase-file']))
  const child = spawnSupervisor({ layout, args: supervisorArgs, foreground: options.foreground === true })
  if (options.foreground === true) {
    // systemd 与容器的 PID 1 跑的就是这条命令：信号转给监督进程，等它退出后带着它的退出码结束。
    const handlers = {
      SIGTERM: () => child.kill('SIGTERM'),
      SIGINT: () => child.kill('SIGINT'),
      SIGQUIT: () => child.kill('SIGTERM'),
    }
    for (const [signal, handler] of Object.entries(handlers)) process.on(signal, handler)
    const [code] = await once(child, 'exit')
    for (const [signal, handler] of Object.entries(handlers)) process.off(signal, handler)
    return typeof code === 'number' ? code : 1
  }
  child.unref()

  const ready = await waitForReady(layout, { pid: child.pid })
  if (!ready.ok) {
    const exitCode = ready.state?.exitCode
    const reason = {
      failed: '就绪检查没有通过。',
      'supervisor-exited': Number.isInteger(exitCode) ? `启动失败：Host 在就绪之前退出（退出码 ${exitCode}）。` : '启动失败，监督进程已退出。',
      timeout: '等待就绪超时。',
    }[ready.reason] ?? '启动失败。'
    const tail = await logTail(layout)
    await stopSupervisor(layout, { timeoutMs: 10_000 }).catch(() => {})
    throw failure('start-failed', `${reason}${tail.length > 0 ? `\n${tail}` : '\n日志是空的：用 tokenworks start --foreground 在前台跑一遍，看监督进程自己的报错。'}`, {
      details: { reason: ready.reason, exitCode: Number.isInteger(exitCode) ? exitCode : null, log: tail },
    })
  }
  if (options.json === true) {
    emitJson({
      ok: true, started: true, baseURL: ready.state.baseURL, pid: ready.state.pid, phase: ready.state.phase,
      checks: ready.state.checks ?? null, configuration: ready.state.checks?.configuration !== false,
    })
    return EXIT.ok
  }
  if (profile.created) out(`已初始化 profile：${layout.profileDir}`)
  else if (profile.added) out(`profile 补齐了 bundle：${profile.added.join('、')}`)
  out(`已启动：${ready.state.baseURL}`)
  // 启动地址带一次性登录凭据：不进默认输出，要用就显式 `tokenworks url --token`。
  out('打开 Web 界面：tokenworks url --token（地址里带一次性登录凭据，所以不在默认输出里）')
  if (ready.state.checks?.configuration === false) out('学校登录配置还没有下发：在 Web 界面里下载，或 tokenworks config import <文件>。')
  out('（tokenworks status 看状态；tokenworks login 登录学校账号。）')
  return EXIT.ok
}

async function stopUnlocked(layout, options) {
  const config = await readConfig(layout).catch(() => null)
  const { state } = await runningState(layout)
  const result = await stopSupervisor(layout, { timeoutMs: seconds(options.timeout, 30) * 1000 })
  if (result.timedOut === true) throw failure('stop-timeout', '超时：监督进程没有退出。可以再试一次，或手动结束它。')
  // 状态文件丢了或已过期、进程还在的情况：按端口找到本实例的孤儿 Runtime 并结束它。
  let cleaned = 0
  if (result.alreadyStopped === true) {
    for (const orphan of findOrphans(layout, orphanPorts(config, state))) {
      // 监督进程已经不在了：除了进程组和还在的子孙，按启动标记把逃出进程组的也找出来。
      const marker = runMarkerOf(orphan.pid)
      await terminateTree({ root: orphan.pid, group: orphan.pid, pids: marker === null ? [] : findByRunMarker(marker), graceMs: 5000 }).catch(() => {})
      cleaned += 1
    }
  }
  if (options.json === true) {
    emitJson({ ok: true, stopped: true, alreadyStopped: result.alreadyStopped === true, stale: result.stale === true, orphansCleaned: cleaned })
    return EXIT.ok
  }
  if (result.alreadyStopped !== true) out('已停止。')
  else if (cleaned === 0) out('没有在运行。')
  if (result.stale === true && cleaned === 0) out('状态文件里的进程已经不在了，已清理过期状态。')
  if (cleaned > 0) out(`清理了 ${cleaned} 个孤儿 Runtime 进程。`)
  return EXIT.ok
}

/** 退出码：0 成功；1 失败；3 已运行或另一个操作正在进行；13 环境不满足（端口、孤儿进程）。 */
export async function start(args) {
  const options = parseMachineOptions(args, { booleans: ['foreground', 'safe', 'allow-insecure-http'], strings: ['port', 'host', 'remote-passphrase-file'] })
  const layout = resolve()
  return withOperationLock(layout, () => startUnlocked(layout, options), { command: `start ${args.join(' ')}`.trim() })
}

export async function stop(args) {
  const options = parseMachineOptions(args, { strings: ['timeout'] })
  const layout = resolve()
  return withOperationLock(layout, () => stopUnlocked(layout, options), { command: `stop ${args.join(' ')}`.trim() })
}

/** restart = stop 之后 start，两步在同一把操作锁里；`--timeout` 归 stop，其余参数归 start。 */
export async function restart(args) {
  const stopArgs = []
  const startArgs = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--timeout') { stopArgs.push(arg, args[++index] ?? ''); continue }
    if (arg.startsWith('--timeout=')) { stopArgs.push(arg); continue }
    startArgs.push(arg)
  }
  const layout = resolve()
  return withOperationLock(layout, async () => {
    const stopped = await stopUnlocked(layout, parseOptions(stopArgs, { strings: ['timeout'] }))
    if (stopped !== EXIT.ok) return stopped
    return startUnlocked(layout, parseMachineOptions(startArgs, { booleans: ['foreground', 'safe', 'allow-insecure-http'], strings: ['port', 'host', 'remote-passphrase-file'] }))
  }, { command: `restart ${args.join(' ')}`.trim() })
}

/** 退出码：0 在运行；2 没在运行。 */
export async function status(args) {
  const options = parseMachineOptions(args)
  const layout = resolve()
  const { state, running } = await runningState(layout)
  const account = running ? await accountStatus(layout) : null
  if (options.json === true) {
    emitJson({
      ok: true,
      running,
      instanceId: layout.instanceId,
      ...(state === null ? {} : {
        pid: state.pid, hostPid: state.hostPid, baseURL: state.baseURL, version: state.version, dshVersion: state.dshVersion,
        phase: state.phase ?? null, checks: state.checks ?? null,
        startedAt: state.startedAt, readyAt: state.readyAt ?? null, exitCode: state.exitCode ?? null,
      }),
      account,
    })
    return running ? EXIT.ok : EXIT.notFound
  }
  if (!running) {
    out('未运行。')
    if (state?.exitCode !== undefined && state.exitCode !== null) out(`上次退出码：${state.exitCode}`)
    if (state?.phase === 'failed') out(`就绪检查没有通过：${Object.entries(state.checks ?? {}).filter(([, passed]) => !passed).map(([name]) => name).join('、')}`)
    return EXIT.notFound
  }
  out('运行中')
  out(`  PID ${state.pid}（Host ${state.hostPid}）`)
  out(`  地址 ${state.baseURL}`)
  out(`  版本 ${state.version}（DSH ${state.dshVersion}）`)
  out(`  阶段 ${state.phase ?? '未知'}${state.phase === 'ready' && state.checks?.configuration === false ? '（学校登录配置未下发）' : ''}`)
  out(`  启动于 ${state.startedAt}`)
  out(`  账号 ${account === null ? '未知' : account.state === 'connected' ? `已登录：${account.userName ?? account.profileId}` : '未登录'}`)
  return EXIT.ok
}

/** 默认只给不带凭据的地址；`--token` 才给带一次性登录凭据的启动地址。 */
export async function url(args = []) {
  const options = parseMachineOptions(args, { booleans: ['token'] })
  const layout = resolve()
  const { state, running } = await runningState(layout)
  if (!running || typeof state?.launchURL !== 'string' || state.launchURL.length === 0) {
    throw failure('not-running', '没有在运行，或状态文件里没有启动地址。')
  }
  const value = options.token === true ? state.launchURL : withoutToken(state.launchURL) ?? state.baseURL
  if (options.json === true) { emitJson({ ok: true, url: value, token: options.token === true }); return EXIT.ok }
  out(value)
  return EXIT.ok
}

export async function logs(args) {
  const options = parseOptions(args, { booleans: ['follow'], strings: ['lines'], shorts: { f: 'follow', n: 'lines' } })
  const layout = resolve()
  const { running } = await runningState(layout)
  if (!running) throw failure('not-running', '没有在运行。')
  const wanted = options.lines === undefined ? 50 : Number(options.lines)
  if (!Number.isInteger(wanted) || wanted < 1) throw failure('usage', '-n 必须是正整数')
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
  if (options.follow !== true) return EXIT.ok
  // 跟随：按文件大小增量读，Ctrl-C 结束。日志轮转后文件变小，从头接着读。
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
