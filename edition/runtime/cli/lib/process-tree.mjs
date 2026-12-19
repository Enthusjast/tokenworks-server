// 进程树与端口占用（§7.2、§7.4）。
// - Host 退出后清掉它的子进程：进程组里的（Office、Chrome 之类）与逃出进程组的（自己 setsid 的）。
// - 状态文件丢了也能按端口找到孤儿 Runtime：/proc/net/tcp 里 LISTEN 的 socket → inode → /proc/<pid>/fd。
import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { pidIdentity } from './pid-identity.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 监督进程给每次启动的 Host 一个随机标记；Host 的子孙都继承它，自己 setsid 逃出进程组的也跑不掉。 */
export const RUN_MARKER = 'TOKENWORKS_RUNTIME_RUN_ID'

/** 这个进程环境里的启动标记（`TOKENWORKS_RUNTIME_RUN_ID=<uuid>`）；没有返回 null。 */
export function runMarkerOf(pid) {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find(entry => entry.startsWith(`${RUN_MARKER}=`)) ?? null
  } catch { return null }
}

/** 环境里带着这个标记的全部进程。 */
export function findByRunMarker(marker) {
  let names
  try { names = readdirSync('/proc') } catch { return [] }
  const found = []
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    let environ
    try { environ = readFileSync(`/proc/${name}/environ`, 'utf8') } catch { continue }
    if (environ.split('\0').includes(marker)) found.push(Number(name))
  }
  return found
}

function statOf(pid) {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const rest = text.slice(text.lastIndexOf(')') + 2).split(' ')
    return { pid, state: rest[0], ppid: Number(rest[1]) }
  } catch { return null }
}

/** root 的全部子孙进程（不含 root 自己）。没有 /proc 的系统上返回空数组。 */
export function listDescendants(root) {
  let names
  try { names = readdirSync('/proc') } catch { return [] }
  const children = new Map()
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    const info = statOf(Number(name))
    if (info === null) continue
    if (!children.has(info.ppid)) children.set(info.ppid, [])
    children.get(info.ppid).push(info.pid)
  }
  const found = []
  const queue = [...(children.get(root) ?? [])]
  while (queue.length > 0) {
    const pid = queue.shift()
    found.push(pid)
    queue.push(...(children.get(pid) ?? []))
  }
  return found
}

/** 进程组里还有没有活着的进程。 */
export function groupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 1) return false
  try { process.kill(-pgid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

/**
 * 先 SIGTERM 再 SIGKILL：进程组、点名的进程、当前读到的子孙都算。
 * @param {{root: number, group?: number, pids?: number[], graceMs?: number}} options
 * @returns {Promise<number[]>} 需要强杀才结束的进程
 */
export async function terminateTree({ root, group = root, pids = [], graceMs = 3000 }) {
  const targets = () => [...new Set([root, ...pids, ...listDescendants(root)])].filter(pid => pidIdentity(pid) !== null)
  const signal = name => {
    if (groupAlive(group)) { try { process.kill(-group, name) } catch { /* 组里刚没人了。 */ } }
    for (const pid of targets()) { try { process.kill(pid, name) } catch { /* 已经退出。 */ } }
  }
  if (targets().length === 0 && !groupAlive(group)) return []
  signal('SIGTERM')
  const deadline = Date.now() + graceMs
  while (Date.now() < deadline && (targets().length > 0 || groupAlive(group))) await sleep(100)
  const stubborn = targets()
  if (stubborn.length > 0 || groupAlive(group)) {
    signal('SIGKILL')
    await sleep(100)
  }
  return stubborn
}

/**
 * 正在监听这个端口的进程身份（IPv4 与 IPv6）。
 * @returns {Array<{pid: number, argv: string[], startTime: string, bootId: string|null, commandHash: string}>}
 */
export function findPortListeners(port) {
  const inodes = new Set()
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text
    try { text = readFileSync(file, 'utf8') } catch { continue }
    for (const line of text.split('\n').slice(1)) {
      const fields = line.trim().split(/\s+/)
      if (fields.length < 10) continue
      // 字段：sl local rem st tx:rx tr:tm retrnsmt uid timeout inode
      const localPort = Number.parseInt(fields[1].split(':')[1] ?? '', 16)
      if (localPort === port && fields[3] === '0A') inodes.add(fields[9])
    }
  }
  if (inodes.size === 0) return []
  const pids = []
  let names
  try { names = readdirSync('/proc') } catch { return [] }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    let fds
    try { fds = readdirSync(`/proc/${name}/fd`) } catch { continue }
    for (const fd of fds) {
      let link
      try { link = readlinkSync(`/proc/${name}/fd/${fd}`) } catch { continue }
      const match = /^socket:\[(\d+)\]$/.exec(link)
      if (match !== null && inodes.has(match[1])) { pids.push(Number(name)); break }
    }
  }
  return pids.map(pid => pidIdentity(pid)).filter(identity => identity !== null)
}

/** 这个进程是不是本实例的 Runtime（命令行里带着本前缀的 dsh 树或前缀本身）。 */
export function isOurRuntime(identity, layout) {
  if (identity === null) return false
  const line = identity.argv.join(' ')
  return (layout.runtimeTree !== null && line.includes(layout.runtimeTree))
    || (layout.versionRoot !== null && line.includes(layout.versionRoot))
    || line.includes(layout.prefix)
}

/** 正在监听这些端口的本实例 Runtime 进程（按 pid 去重）。 */
export function findOrphans(layout, ports) {
  const found = new Map()
  for (const port of ports) for (const identity of findPortListeners(port)) if (isOurRuntime(identity, layout)) found.set(identity.pid, identity)
  return [...found.values()]
}

/** 找孤儿 Runtime 要看的端口：配置里的，以及状态文件里记的（start --port 可以和配置不同）。 */
export function orphanPorts(config, state) {
  const recorded = typeof state?.baseURL === 'string' ? Number(new URL(state.baseURL).port) : NaN
  return [...new Set([config?.port, recorded].filter(port => Number.isInteger(port) && port > 0))]
}
