// 实例锁与操作锁（§7.1）。
//
// - 实例锁：监督进程从拉起 Host 到 Host 退出一直持有，保证一个实例只有一个监督进程。
// - 操作锁：start / stop / restart / update / plugin 这些会改状态的命令各拿一次，串行执行；
//   并发时后来者立刻失败（退出码 3），不做双切换。
//
// 锁文件用 O_EXCL 原子创建，内容是持有者的进程身份（pid-identity.mjs）。持有者崩溃留下的死锁
// 靠身份校验清理：PID 被复用也不会被误认成持有者。
//
// 锁文件本身全程用同步的 fd 操作（openSync / writeSync / fsyncSync / closeSync），不用 FileHandle：
// 监督进程在 `exit` 事件里同步释放，FileHandle 的异步关闭在那里来不及。
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import { identityFields, pidIdentity, sameIdentity, selfIdentity } from './pid-identity.mjs'

export const LOCK_SCHEMA_VERSION = 1
const READ_RETRIES = 10
const READ_RETRY_MS = 20

const failure = (code, message) => Object.assign(new Error(message), { code })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function lockFiles(layout) {
  const directory = path.join(layout.prefix, 'locks')
  return {
    directory,
    instance: path.join(directory, `${layout.instanceId}.lock`),
    operation: path.join(directory, `${layout.instanceId}.operation.lock`),
  }
}

function readHolderSync(file) {
  try {
    const record = JSON.parse(readFileSync(file, 'utf8'))
    return record?.schemaVersion === LOCK_SCHEMA_VERSION && Number.isInteger(record.pid) ? record : null
  } catch { return null }
}

/**
 * 读锁文件里的持有者。文件刚建出来、内容还没写完时会读不到：稍等再读几次，仍读不到才算无效。
 * @returns {Promise<object|null>}
 */
async function readHolder(file) {
  for (let attempt = 0; attempt <= READ_RETRIES; attempt++) {
    const record = readHolderSync(file)
    if (record !== null) return record
    if (attempt < READ_RETRIES) await sleep(READ_RETRY_MS)
  }
  return null
}

/** 锁的持有者是不是还活着（同一个进程）。 */
export function holderAlive(record) {
  return record !== null && sameIdentity(pidIdentity(record.pid), record)
}

function ensureLockDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  try { chmodSync(directory, 0o700) } catch (error) { if (error?.code !== 'ENOENT') throw error }
}

/**
 * @param {string} file
 * @param {{role: string, instanceId: string, command?: string}} options
 * @returns {Promise<{acquired: true, file: string, record: object, release: () => Promise<void>, releaseSync: () => void}
 *   | {acquired: false, holder: object|null}>}
 */
export async function acquireLock(file, { role, instanceId, command = '' }) {
  ensureLockDirectory(path.dirname(file))
  for (let attempt = 0; attempt < 5; attempt++) {
    let fd
    try {
      fd = openSync(file, 'wx', 0o600)
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const holder = await readHolder(file)
      if (holderAlive(holder)) return { acquired: false, holder }
      // 持有者已经不在了（崩溃留下的死锁，或内容始终没写出来）：清掉重来。
      rmSync(file, { force: true })
      continue
    }
    const identity = selfIdentity()
    if (identity === null) {
      closeSync(fd)
      throw failure('lock-failed', '读不到自己的进程身份，拿不了锁')
    }
    const record = { schemaVersion: LOCK_SCHEMA_VERSION, role, instanceId, ...identityFields(identity), command, acquiredAt: new Date().toISOString() }
    try {
      writeSync(fd, `${JSON.stringify(record, null, 2)}\n`)
      fsyncSync(fd)
    } catch (error) {
      closeSync(fd)
      rmSync(file, { force: true })
      throw error
    }
    const mine = current => current !== null && current.pid === record.pid && current.pidStartTime === record.pidStartTime && current.acquiredAt === record.acquiredAt
    let released = false
    const releaseSync = () => {
      if (released) return
      released = true
      try { closeSync(fd) } catch { /* 已经关了。 */ }
      // 只删自己的锁：文件已经被别人换过就不动。
      try { if (mine(readHolderSync(file))) unlinkSync(file) } catch { /* 没了或读不了。 */ }
    }
    return { acquired: true, file, record, release: async () => releaseSync(), releaseSync }
  }
  throw failure('lock-busy', `拿不到锁：${file}`)
}

export function acquireInstanceLock(layout, { command = '' } = {}) {
  return acquireLock(lockFiles(layout).instance, { role: 'supervisor', instanceId: layout.instanceId, command })
}

export function acquireOperationLock(layout, { command = '' } = {}) {
  return acquireLock(lockFiles(layout).operation, { role: 'operation', instanceId: layout.instanceId, command })
}

/** 实例锁的持有者（还活着的）；没有或已经死了返回 null。 */
export async function readInstanceLock(layout) {
  const holder = await readHolder(lockFiles(layout).instance)
  return holderAlive(holder) ? holder : null
}

/**
 * 在操作锁里跑一段；拿不到锁就抛 code 为 `locked` 的错误（cli.mjs 转成退出码 3）。
 * 持锁的命令拉起的子命令（update 的 restart / status / doctor）由它显式带上 TOKENWORKS_OPERATION_LOCK_HELD=1，不再抢锁；
 * 这里只认这个环境变量，不改它——同进程里并发的另一个命令必须照样被挡住。
 */
export async function withOperationLock(layout, action, { command = '' } = {}) {
  if (process.env.TOKENWORKS_OPERATION_LOCK_HELD === '1') return action()
  const lock = await acquireOperationLock(layout, { command })
  if (!lock.acquired) {
    const holder = lock.holder
    throw failure('locked', `另一个操作正在进行（PID ${holder?.pid}，${holder?.command || '未知命令'}，始于 ${holder?.acquiredAt}）；等它结束再试。`)
  }
  try { return await action() } finally { await lock.release() }
}
