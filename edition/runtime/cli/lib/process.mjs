// 进程管理：拉起监督进程、等就绪、停（§6.2）。
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { isAlive, runningState } from './state.mjs'

const SUPERVISOR = fileURLToPath(new URL('../bin/supervisor.mjs', import.meta.url))

/**
 * 启动监督进程。分离模式下 start 立刻返回，Host 的 stdout 由监督进程接走（否则管道会断）。
 * @param {{args: string[], env?: NodeJS.ProcessEnv, foreground?: boolean}} options
 */
export function spawnSupervisor({ args, env = {}, foreground = false }) {
  return spawn(process.execPath, [SUPERVISOR, ...args], {
    detached: !foreground,
    stdio: foreground ? 'inherit' : ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, ...env },
  })
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 等状态文件里出现启动地址。
 * @returns {Promise<{ok: true, state: object} | {ok: false, reason: string}>}
 */
export async function waitForReady(layout, { timeoutMs = 180_000, pid } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { state, running } = await runningState(layout)
    if (running && typeof state.launchURL === 'string' && state.launchURL.length > 0) return { ok: true, state }
    // 监督进程已经退出：不必再等。
    if (pid !== undefined && !isAlive(pid)) return { ok: false, reason: 'supervisor-exited' }
    if (Date.now() >= deadline) return { ok: false, reason: 'timeout' }
    await sleep(200)
  }
}

/**
 * 停掉监督进程（它把 SIGTERM 转发给 Host，Host 首次 SIGTERM 优雅退出，最长 5 秒）。
 * @returns {Promise<{stopped: boolean, timedOut?: boolean, alreadyStopped?: boolean}>}
 */
export async function stopSupervisor(layout, { timeoutMs = 30_000 } = {}) {
  const { state, running } = await runningState(layout)
  if (!running) return { stopped: true, alreadyStopped: true }
  try { process.kill(state.pid, 'SIGTERM') } catch (error) {
    if (error?.code === 'ESRCH') return { stopped: true, alreadyStopped: true }
    throw error
  }
  const deadline = Date.now() + timeoutMs
  while (isAlive(state.pid)) {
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
