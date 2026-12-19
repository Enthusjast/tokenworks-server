// 进程管理：拉起监督进程、等就绪、停（§6.2、§7）。
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { pidIdentity, sameIdentity } from './pid-identity.mjs'
import { clearState, isAlive, runningState } from './state.mjs'

/**
 * 启动监督进程。分离模式下 start 立刻返回，Host 的 stdout 由监督进程接走（否则管道会断）。
 * 入口路径取自安装布局而不是模块相对位置：源码树里模块在 `lib/`，安装后挪到 `lib/tokenworks/`。
 * @param {{layout: {supervisorBin: string}, args: string[], env?: NodeJS.ProcessEnv, foreground?: boolean}} options
 */
export function spawnSupervisor({ layout, args, env = {}, foreground = false }) {
  return spawn(process.execPath, [layout.supervisorBin, ...args], {
    detached: !foreground,
    stdio: foreground ? 'inherit' : ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, ...env },
  })
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 等状态文件进入 ready（§7.3）：启动行、连接、健康 RPC、Web 首页、学校登录 backend 都过了才算。
 * 监督进程退出、状态变成 failed 或超时都算失败。
 * @returns {Promise<{ok: true, state: object} | {ok: false, reason: string, state?: object}>}
 */
export async function waitForReady(layout, { timeoutMs = 180_000, pid } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { state, running } = await runningState(layout)
    if (running && state.phase === 'ready') return { ok: true, state }
    if (running && state.phase === 'failed') return { ok: false, reason: 'failed', state }
    // 监督进程已经退出：不必再等。
    if (pid !== undefined && !isAlive(pid)) return { ok: false, reason: 'supervisor-exited', state: state ?? undefined }
    if (Date.now() >= deadline) return { ok: false, reason: 'timeout', state: state ?? undefined }
    await sleep(200)
  }
}

/**
 * 停掉监督进程（它把 SIGTERM 转发给 Host 的整个进程组，Host 首次 SIGTERM 优雅退出，最长 5 秒）。
 * 只向状态文件里那个进程发信号：PID 被复用成别的进程时不动它，只清掉过期状态。
 * @returns {Promise<{stopped: boolean, timedOut?: boolean, alreadyStopped?: boolean, stale?: boolean}>}
 */
export async function stopSupervisor(layout, { timeoutMs = 30_000 } = {}) {
  const { state, running } = await runningState(layout)
  if (!running) {
    if (state !== null) await clearState(layout)
    return { stopped: true, alreadyStopped: true, stale: state !== null }
  }
  try { process.kill(state.pid, 'SIGTERM') } catch (error) {
    if (error?.code === 'ESRCH') { await clearState(layout); return { stopped: true, alreadyStopped: true } }
    throw error
  }
  const deadline = Date.now() + timeoutMs
  while (sameIdentity(pidIdentity(state.pid), state)) {
    if (Date.now() >= deadline) return { stopped: false, timedOut: true }
    await sleep(100)
  }
  return { stopped: true }
}

/** 日志末尾若干行（失败时给用户看）。 */
export async function logTail(layout, lines = 20) {
  try {
    const text = await readFile(layout.logFile, 'utf8')
    return text.split('\n').filter(Boolean).slice(-lines).join('\n')
  } catch { return '' }
}

/** 端口是否空闲。 */
export function portFree(port, host) {
  return new Promise(resolve => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen({ port, host, exclusive: true }, () => { server.close(() => resolve(true)) })
  })
}
