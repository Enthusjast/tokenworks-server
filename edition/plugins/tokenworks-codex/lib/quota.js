// 解析 codex-acp 2.18.0 返回的 ACP quota/status 与 quota/status_update 结构。
// 遵循红线：读取失败时返回 unavailable（绝不回显旧值）；当主额度池已达 100%（exhausted / exceeded）且无可用额外 credits 时标记 exhausted=true。

function normalizeMeter(raw) {
  if (!raw || typeof raw !== 'object') return null
  const meterId = typeof raw.meterId === 'string' ? raw.meterId : 'usage'
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : undefined
  const window = typeof raw.window === 'string' && raw.window.trim() ? raw.window.trim() : undefined
  const unit = typeof raw.unit === 'string' ? raw.unit : undefined
  const usedPercent = typeof raw.usedPercent === 'number' && Number.isFinite(raw.usedPercent)
    ? Math.max(0, Math.min(100, raw.usedPercent))
    : undefined
  const remaining = typeof raw.remaining === 'number' && Number.isFinite(raw.remaining) ? raw.remaining : undefined
  const used = typeof raw.used === 'number' && Number.isFinite(raw.used) ? raw.used : undefined
  const limit = typeof raw.limit === 'number' && Number.isFinite(raw.limit) ? raw.limit : undefined
  const resetsAt = typeof raw.resetsAt === 'string' && raw.resetsAt.trim() ? raw.resetsAt.trim() : undefined
  const exceeded = raw.status === 'exceeded'
    || (usedPercent !== undefined && usedPercent >= 100)
    || (remaining !== undefined && remaining <= 0)
    || (used !== undefined && limit !== undefined && limit > 0 && used >= limit)
  return {
    meterId,
    ...(label ? { label } : {}),
    ...(window ? { window } : {}),
    ...(unit ? { unit } : {}),
    ...(usedPercent !== undefined ? { usedPercent } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(used !== undefined ? { used } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(resetsAt ? { resetsAt } : {}),
    exceeded,
  }
}

export function parseQuotaSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.pools)) {
    return { status: 'unavailable', exhausted: false, pools: [] }
  }
  const pools = []
  for (const pool of raw.pools) {
    if (!pool || typeof pool !== 'object') continue
    const poolId = typeof pool.poolId === 'string' ? pool.poolId : 'codex'
    const label = typeof pool.label === 'string' && pool.label.trim() ? pool.label.trim() : poolId
    const meters = Array.isArray(pool.meters) ? pool.meters.map(normalizeMeter).filter(Boolean) : []
    const exhausted = pool.state === 'exhausted' || meters.some(m => m.exceeded)
    pools.push({
      poolId,
      label,
      state: pool.state ?? (exhausted ? 'exhausted' : 'available'),
      exhausted,
      meters,
    })
  }
  const creditsPool = pools.find(p => p.poolId === 'credits')
  const creditsAvailable = creditsPool?.state === 'available' && !creditsPool.exhausted
  const primaryPool = pools.find(p => p.poolId === 'codex')
  const planPools = pools.filter(p => p.poolId !== 'credits')

  const planExhausted = primaryPool
    ? primaryPool.exhausted
    : (planPools.length > 0 && planPools.every(p => p.exhausted))
  const exhausted = planExhausted && !creditsAvailable

  const exceededResets = pools
    .flatMap(p => p.meters)
    .filter(m => m.exceeded && m.resetsAt)
    .map(m => m.resetsAt)
    .sort()
  const nextResetAt = exceededResets[0]

  return {
    status: 'ok',
    exhausted,
    ...(nextResetAt ? { nextResetAt } : {}),
    pools,
  }
}

function formatResetShort(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const min = String(date.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${min}`
}

function friendlyMeterLabel(meter) {
  const raw = (meter.label ?? meter.window ?? meter.meterId ?? '').trim()
  if (/^5h\b|PT5H/i.test(raw)) return '5h 额度'
  if (/^weekly\b|P7D|P1W/i.test(raw)) return '每周额度'
  if (/^monthly\b|P1M/i.test(raw)) return '月度额度'
  if (meter.meterId === 'balance') return 'Credits'
  return raw || '额度'
}

function formatMeterLine(meter) {
  const name = friendlyMeterLabel(meter)
  const reset = formatResetShort(meter.resetsAt)
  const tail = reset ? ` · ${reset} 重置` : ''
  if (meter.usedPercent !== undefined) {
    const used = Math.round(meter.usedPercent)
    const left = Math.max(0, 100 - used)
    return `${name} · 已用 ${used}% · 剩余 ${left}%${tail}`
  }
  if (meter.remaining !== undefined) {
    return `${name} · 剩余 ${meter.remaining}${meter.unit ? ` ${meter.unit}` : ''}${tail}`
  }
  if (meter.used !== undefined && meter.limit !== undefined) {
    return `${name} · ${meter.used} / ${meter.limit}${meter.unit ? ` ${meter.unit}` : ''}${tail}`
  }
  return null
}

/** 参考 Qoder 在模型选择器中的分行展示：不带工程术语，动态展示各周期用量比例与重置时间。 */
export function formatQuotaNoteLines(quota) {
  if (!quota || quota.status !== 'ok' || quota.pools.length === 0) {
    return ['OpenAI Codex · 个人额度']
  }
  const lines = []
  for (const pool of quota.pools) {
    for (const meter of pool.meters) {
      // Credits 余额为 0 且不是唯一项时省略，避免喧宾夺主
      if (pool.poolId === 'credits' && meter.remaining === 0 && quota.pools.length > 1) continue
      const line = formatMeterLine(meter)
      if (line) lines.push(line)
    }
  }
  if (quota.exhausted) {
    lines.push('当前额度已达 100%，暂时无法发送消息')
  }
  return lines.length > 0 ? lines : ['OpenAI Codex · 个人额度']
}
