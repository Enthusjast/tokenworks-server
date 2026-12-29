// 用 Qoder 官方 SDK 的 getUsageInfo() 查剩余额度：不发送消息，不用额度。对话仍走 ACP，不经过 SDK。
// https://docs.qoder.cn/cli/sdk/cost-usage
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { WORK_BASE, childEnvironment, workPrefix } from './one-shot.js'
import { removeTraces } from './traces.js'

const GRACE_MS = 2_000
const amount = value => Number.isFinite(value) && value >= 0 ? value : undefined

/** 只留要显示的数字，账号编号等一律不要。总用量百分比会把已用完的套餐算成 100%，有共享额度时会误导，也不用。 */
export function readUsage(info) {
  if (!info || typeof info !== 'object') return null
  const bucket = (row, totalKey = 'total') => {
    const total = amount(row?.[totalKey]), used = amount(row?.used)
    if (total === undefined || total === 0) return null
    const left = amount(row.remaining) ?? (used === undefined ? undefined : Math.max(0, total - used))
    return left === undefined ? null : { total, left: Math.min(left, total) }
  }
  const shared = info.orgResourcePackage?.available === false ? null : bucket(info.orgResourcePackage, 'cap')
  const usage = { plan: bucket(info.userQuota), extra: bucket(info.addOnQuota), shared, expiresAt: amount(info.expiresAt) ?? null, exceeded: info.isQuotaExceeded === true }
  return usage.plan || usage.extra || usage.shared || usage.exceeded ? usage : null
}

/** SDK 需要的进程接口，实际由底座启动和结束。 */
function spawnWith(subprocess, spec, env) {
  const events = new EventEmitter()
  events.on('error', () => {}) // 没人监听时也不能让宿主崩溃
  const stop = new AbortController()
  const child = subprocess.spawn({
    argv: [spec.command, ...spec.args], cwd: spec.cwd, graceMs: GRACE_MS, signal: stop.signal,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 1024 } }, env,
  })
  child.stdin.on('error', () => {})
  const state = { stdin: child.stdin, stdout: child.stdout, killed: false, exitCode: null,
    kill() { state.killed = true; stop.abort(); return true },
    on: (name, run) => { events.on(name, run) }, once: (name, run) => { events.once(name, run) }, off: (name, run) => { events.off(name, run) } }
  if (spec.signal?.aborted) state.kill()
  spec.signal?.addEventListener('abort', () => state.kill(), { once: true })
  child.done.then(({ exitCode, signal }) => { state.exitCode = exitCode ?? 1; events.emit('exit', exitCode, signal ?? null) },
    error => { state.exitCode = 1; events.emit('error', error) })
  return { process: state, async end() { state.kill(); child.terminate(); await child.waitForExit(AbortSignal.timeout(GRACE_MS * 3)).catch(() => false) } }
}

export async function readQuota({ subprocess, cliPath, configDir, timeoutMs = 20_000, signal, loadSdk = () => import('@qodercn-ai/qodercn-agent-sdk') }) {
  const work = await mkdtemp(join(WORK_BASE, workPrefix(configDir)))
  const children = []
  let query, release = () => {}, timer, onAbort
  const idle = new Promise(resolve => { release = resolve })
  try {
    const sdk = await loadSdk()
    signal?.throwIfAborted()
    query = sdk.query({
      prompt: (async function* () { await idle })(), // 从不发送消息
      options: {
        auth: sdk.qodercliAuth(), cwd: work, pathToQoderCLIExecutable: cliPath, tools: [], strictMcpConfig: true, settingSources: [], persistSession: false,
        env: { QODERCN_CONFIG_DIR: configDir, TMPDIR: work, TMP: work, TEMP: work },
        // SDK 默认用一个自己管理的共享守护进程，会绕过底座。每次单独起一个进程，用完就结束。
        transport: { create: options => sdk.ProcessTransport.default.create(options) },
        spawnQoderCLIProcess(spec) {
          const child = spawnWith(subprocess, spec, { ...childEnvironment(configDir), ...spec.env, QODERCN_CONFIG_DIR: configDir })
          children.push(child)
          return child.process
        },
      },
    })
    const stopped = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), timeoutMs)
      onAbort = () => reject(new Error('cancelled'))
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    // 要先等初始化完成，否则 SDK 还没启动 CLI 就返回空值。
    return readUsage(await Promise.race([query.initializationResult().then(() => query.getUsageInfo()), stopped]))
  } catch { return null } finally { // SDK 的原始报错可能含账号信息，不记录也不外传
    clearTimeout(timer)
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    release()
    // 放进 then 里调用：关闭时直接抛错也不能跳过下面的清理。
    let grace
    await Promise.race([Promise.resolve().then(() => query?.close?.()).catch(() => {}), new Promise(resolve => { grace = setTimeout(resolve, 1_000) })])
    clearTimeout(grace)
    await Promise.all(children.map(child => child.end()))
    await removeTraces(configDir, work)
    await rm(work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})
  }
}
