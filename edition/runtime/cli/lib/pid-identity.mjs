// 进程身份：PID 会被复用，光看「进程还在不在」会把别人的进程当成自己的。
// Linux 上用 /proc/<pid>/stat 的启动时刻（第 22 个字段）加内核 boot_id，再加命令行摘要，三者一致才算同一个进程。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

/** 命令行摘要：状态文件与锁文件里存它，不存命令行本身。 */
export function commandHash(argv) {
  return createHash('sha256').update(argv.join('\0')).digest('hex').slice(0, 32)
}

let cachedBootId
/** 内核 boot_id：机器重启后旧的身份全部失效。读不到就是 null（非 Linux）。 */
export function bootId() {
  if (cachedBootId === undefined) {
    try { cachedBootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() } catch { cachedBootId = null }
  }
  return cachedBootId
}

function fromProc(pid) {
  let stat
  let cmdline
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
  } catch { return null }
  // comm 里可能有空格和括号：从最后一个右括号之后切字段。rest[0] 是状态，rest[1] 是父进程，rest[19] 是启动时刻。
  const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const state = rest[0]
  const startTime = rest[19]
  const argv = cmdline.split('\0').filter(Boolean)
  // 僵尸进程（Z）已经死了：信号发过去没有意义，也不该算「还在运行」。
  if (state === 'Z' || state === 'X' || startTime === undefined || argv.length === 0) return null
  return { pid, startTime, bootId: bootId(), commandHash: commandHash(argv), argv }
}

function fromPs(pid) {
  const result = spawnSync('ps', ['-o', 'lstart=,args=', '-p', String(pid)], { encoding: 'utf8' })
  if (result.status !== 0) return null
  // lstart 是「Wed Dec 20 03:45:00 2026」五个字段，后面跟命令行。
  const match = /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(result.stdout.trim())
  if (match === null || match[2].length === 0) return null
  const argv = match[2].split(/\s+/)
  return { pid, startTime: match[1], bootId: null, commandHash: commandHash(argv), argv }
}

/** 现在读到的进程身份；进程不在了返回 null。 */
export function pidIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  return fromProc(pid) ?? (process.platform === 'linux' ? null : fromPs(pid))
}

export function selfIdentity() {
  return pidIdentity(process.pid)
}

/** 记录里的身份（状态文件、锁文件）与现在读到的身份是不是同一个进程。 */
export function sameIdentity(identity, record) {
  return identity !== null && record !== null && typeof record === 'object'
    && identity.pid === record.pid
    && identity.startTime === record.pidStartTime
    && identity.bootId === (record.bootId ?? null)
    && (record.commandHash === undefined || identity.commandHash === record.commandHash)
}

/** 写进状态文件与锁文件的身份字段。 */
export function identityFields(identity) {
  return { pid: identity.pid, pidStartTime: identity.startTime, bootId: identity.bootId, commandHash: identity.commandHash }
}
