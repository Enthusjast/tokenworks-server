// 令牌桶限流：每个 key 一只桶，容量 burst，每分钟补 perMinute 个。
// 桶在内存里（进程重启即清零）；key 超过 maxKeys 时淘汰最久没碰过的那个，防止被随机 key 撑爆。
import { failure } from '../errors.mjs'

/**
 * @param {{perMinute: number, burst: number, now?: () => number, maxKeys?: number}} options
 * @returns {{take: (key: string, cost?: number) => {allowed: boolean, remaining: number, retryAfterMs: number}, reset: (key: string) => void}}
 */
export function createRateLimiter({ perMinute, burst, now = () => Date.now(), maxKeys = 10000 } = {}) {
  if (!Number.isFinite(perMinute) || perMinute <= 0) throw failure('invalid-config', 'perMinute 必须是正数')
  if (!Number.isInteger(burst) || burst <= 0) throw failure('invalid-config', 'burst 必须是正整数')
  if (!Number.isInteger(maxKeys) || maxKeys <= 0) throw failure('invalid-config', 'maxKeys 必须是正整数')

  const refillPerMs = perMinute / 60_000
  /** Map 的插入顺序就是「最近碰过」的顺序：take 时把 key 挪到队尾。 */
  const buckets = new Map()

  const take = (key, cost = 1) => {
    const wanted = Number.isFinite(cost) && cost > 0 ? cost : 1
    const stamp = now()
    const bucket = buckets.get(key) ?? { tokens: burst, updatedAt: stamp }
    const elapsed = Math.max(0, stamp - bucket.updatedAt)
    bucket.tokens = Math.min(burst, bucket.tokens + elapsed * refillPerMs)
    bucket.updatedAt = stamp
    // 重新插到队尾：淘汰时从队首拿最久没碰过的 key。
    buckets.delete(key)
    buckets.set(key, bucket)
    while (buckets.size > maxKeys) {
      const oldest = buckets.keys().next()
      if (oldest.done === true) break
      buckets.delete(oldest.value)
    }
    if (bucket.tokens >= wanted) {
      bucket.tokens -= wanted
      return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterMs: 0 }
    }
    const missing = wanted - bucket.tokens
    // 至少 1ms：调用方拿它做 Retry-After，0 会让客户端立刻重试。
    return { allowed: false, remaining: Math.floor(bucket.tokens), retryAfterMs: Math.max(1, Math.ceil(missing / refillPerMs)) }
  }

  const reset = key => { buckets.delete(key) }

  return { take, reset }
}
