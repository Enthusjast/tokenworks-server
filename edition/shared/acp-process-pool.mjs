// ACP 进程并发池（三通道共享运行时预算，防 20 并发子代理拖死桌面端）。
// 关键不变量：
// 1. 启动子进程前同步原子占位（starting / running / waiting-tool / idle / closing 均计入预算），确认进程退出后才 release。
// 2. 按物理内存自动分档：<12 GiB → 2/1；12–<24 GiB → 3/2；≥24 GiB → 4/3，始终为主会话预留至少 1 个名额。
// 3. 严格淘汰顺序：仅淘汰 idle 会话（先子代理，后最久未使用主会话），绝不强制淘汰正在流式输出或等待工具结果的会话。
// 4. 主会话在等待队列中绝对优先，队列响应 AbortSignal 即时取消并设有界等待超时（避免嵌套委派无限挂起）。
import { totalmem } from 'node:os'

const GIB = 1024 ** 3
export const MAIN_IDLE_MS = 120_000
export const SUBAGENT_IDLE_MS = 10_000
export const QUEUE_TIMEOUT_MS = 30_000

const SHARED_POOL_KEY = Symbol.for('tokenworks.acp.processPool.v1')

export class PoolBusyError extends Error {
  constructor(message = 'acp_pool_busy') {
    super(message)
    this.code = 'pool_busy'
  }
}

export function defaultPoolLimits(bytes = totalmem()) {
  if (bytes < 12 * GIB) return { maxProcesses: 2, maxSubagents: 1 }
  if (bytes < 24 * GIB) return { maxProcesses: 3, maxSubagents: 2 }
  return { maxProcesses: 4, maxSubagents: 3 }
}

export function createProcessPool({
  maxProcesses,
  maxSubagents,
  queueTimeoutMs = QUEUE_TIMEOUT_MS,
  totalMemoryBytes,
} = {}) {
  const defaults = defaultPoolLimits(totalMemoryBytes)
  const totalLimit = Math.max(1, Number.isInteger(maxProcesses) ? maxProcesses : defaults.maxProcesses)
  const subLimit = Math.max(0, Math.min(totalLimit - 1, Number.isInteger(maxSubagents) ? maxSubagents : defaults.maxSubagents))

  const leases = new Set()
  const mainWaiters = []
  const subWaiters = []
  let nextId = 0
  let peakTotal = 0
  let peakSubagents = 0

  const countSubagents = () => {
    let n = 0
    for (const l of leases) if (l.isSubagent) n++
    return n
  }

  const canGrant = isSubagent => {
    if (leases.size >= totalLimit) return false
    if (isSubagent && countSubagents() >= subLimit) return false
    return true
  }

  const pickIdleEvict = needSubagentSlot => {
    // 严格淘汰顺序：1) 空闲子代理（LRU） 2) 空闲主会话（LRU，仅在全局满且不缺子代理名额时）
    let bestSub = null
    let bestMain = null
    for (const lease of leases) {
      if (lease.state !== 'idle' || !lease.closeFn) continue
      if (lease.isSubagent) {
        if (!bestSub || lease.lastActiveAt < bestSub.lastActiveAt) bestSub = lease
      } else if (!needSubagentSlot) {
        if (!bestMain || lease.lastActiveAt < bestMain.lastActiveAt) bestMain = lease
      }
    }
    return bestSub ?? bestMain
  }

  const tryEvictFor = isSubagent => {
    const needSubagentSlot = isSubagent && countSubagents() >= subLimit
    const victim = pickIdleEvict(needSubagentSlot)
    if (!victim) return false
    victim.state = 'closing'
    // 绝不在 closeFn 异常时盲目 release：名额必须由调用方在确认子进程真实退出后归还
    void Promise.resolve().then(() => victim.closeFn?.()).catch(() => {})
    return true
  }

  const makeLease = ({ sessionId, isSubagent }) => {
    let released = false
    const lease = {
      id: ++nextId,
      sessionId,
      isSubagent: Boolean(isSubagent),
      state: 'starting',
      lastActiveAt: Date.now(),
      closeFn: null,
      setState(next) {
        if (released) return
        lease.state = next
        lease.lastActiveAt = Date.now()
        if (next === 'idle') drain()
      },
      bindClose(fn) {
        lease.closeFn = fn
      },
      release() {
        if (released) return
        released = true
        lease.state = 'closing'
        leases.delete(lease)
        drain()
      },
    }
    leases.add(lease)
    if (leases.size > peakTotal) peakTotal = leases.size
    const subs = countSubagents()
    if (subs > peakSubagents) peakSubagents = subs
    return lease
  }

  const grantWaiter = waiter => {
    waiter.cleanup()
    waiter.resolve(makeLease(waiter))
  }

  function drain() {
    // 1. 主会话优先出队
    while (mainWaiters.length > 0) {
      if (canGrant(false)) {
        grantWaiter(mainWaiters.shift())
        continue
      }
      if (!tryEvictFor(false)) break
      return
    }
    // 2. 子代理按 FIFO 出队
    while (subWaiters.length > 0) {
      if (canGrant(true)) {
        grantWaiter(subWaiters.shift())
        continue
      }
      if (!tryEvictFor(true)) break
      return
    }
  }

  function acquire({ sessionId, isSubagent = false, signal, timeoutMs = queueTimeoutMs } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason)
    const sub = Boolean(isSubagent)
    if (canGrant(sub) && (sub ? mainWaiters.length === 0 : true)) {
      return Promise.resolve(makeLease({ sessionId, isSubagent: sub }))
    }
    return new Promise((resolve, reject) => {
      const queue = sub ? subWaiters : mainWaiters
      let timer
      const remove = () => {
        const idx = queue.indexOf(waiter)
        if (idx >= 0) queue.splice(idx, 1)
      }
      const onAbort = () => {
        remove()
        waiter.cleanup()
        reject(signal.reason)
      }
      const waiter = {
        sessionId,
        isSubagent: sub,
        resolve,
        cleanup() {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
        },
      }
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          remove()
          waiter.cleanup()
          reject(new PoolBusyError('acp_pool_busy'))
        }, timeoutMs)
        timer.unref?.()
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      queue.push(waiter)
      drain()
    })
  }

  return {
    limits: Object.freeze({ maxProcesses: totalLimit, maxSubagents: subLimit }),
    acquire,
    stats: () => ({
      active: leases.size,
      subagents: countSubagents(),
      queuedMain: mainWaiters.length,
      queuedSubagents: subWaiters.length,
      peakTotal,
      peakSubagents,
    }),
    resetStats() {
      peakTotal = leases.size
      peakSubagents = countSubagents()
    },
  }
}

export function getSharedProcessPool() {
  if (!globalThis[SHARED_POOL_KEY]) {
    globalThis[SHARED_POOL_KEY] = createProcessPool()
  }
  return globalThis[SHARED_POOL_KEY]
}
