// 状态文件（`${XDG_STATE_HOME}/tokenworks-runtime/runtime.json`，0600）。
// launchURL 是凭据：不进日志、不进 status 的默认输出、不进对话。
import { randomUUID } from 'node:crypto'
import { chmod, open, readFile, rename, rm } from 'node:fs/promises'
import { pidIdentity, sameIdentity } from './pid-identity.mjs'
import { ensurePrivateDir } from './private-dir.mjs'

export const STATE_SCHEMA_VERSION = 1

export async function readState(layout) {
  try {
    const raw = JSON.parse(await readFile(layout.stateFile, 'utf8'))
    return raw?.schemaVersion === STATE_SCHEMA_VERSION ? raw : null
  } catch { return null }
}

/** 原子写，权限 0600。 */
export async function writeState(layout, state) {
  await ensurePrivateDir(layout.stateHome)
  const temporary = `${layout.stateFile}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify({ ...state, schemaVersion: STATE_SCHEMA_VERSION }, null, 2)}\n`)
    await handle.sync()
  } finally { await handle.close() }
  await rename(temporary, layout.stateFile)
  await chmod(layout.stateFile, 0o600)
}

export async function clearState(layout) {
  await rm(layout.stateFile, { force: true })
}

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

/**
 * 读状态并判断是否在运行。
 *
 * 「在运行」= 状态文件里的 PID 现在还是写状态时的那个进程（启动时刻、boot_id、命令行摘要都对得上）。
 * PID 被复用成别的进程时返回 false，stop 也就不会向无关进程发信号。
 * 旧版本写的状态文件没有身份字段：只能按「进程还在、命令行是监督进程」判断，verified 标成 heuristic。
 * @returns {Promise<{state: object|null, running: boolean, verified: 'identity'|'heuristic'|null}>}
 */
export async function runningState(layout) {
  const state = await readState(layout)
  if (state === null || !Number.isInteger(state.pid)) return { state, running: false, verified: null }
  const identity = pidIdentity(state.pid)
  if (state.pidStartTime === undefined) {
    const looksLikeSupervisor = identity !== null && identity.argv.some(argument => argument.endsWith('supervisor.mjs'))
    return { state, running: looksLikeSupervisor, verified: 'heuristic' }
  }
  return { state, running: sameIdentity(identity, state), verified: 'identity' }
}
