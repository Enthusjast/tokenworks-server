// 只补充桌面读数。不要把估算写回 tokenUsage、压缩阈值或计费统计。
const providers = new Set(['tokenworks-qoder', 'tokenworks-antigravity', 'tokenworks-codex'])
export const parts = ['system', 'tools', 'message']

export function estimateContext(selection, pressure, breakdown) {
  const last = selection?.lastUsed
  const next = selection?.next
  if (!providers.has(last?.provider)) return null
  // 切换后，新请求发出前，窗口上限还属于上一个模型。
  if (next && (next.provider !== last.provider || next.model !== last.model)) return null
  const capacity = pressure?.contextWindow
  if (!Number.isSafeInteger(capacity) || capacity <= 0) return null
  // 底座已有读数时保留原生圆环，包括实际用量为 0 的情况。
  if (pressure.projectedTokens !== undefined || pressure.pressureTokens !== undefined) return null
  const counts = parts.map(key => breakdown?.[key + 'Tokens'])
  if (counts.some(n => !Number.isSafeInteger(n) || n < 0)) return null
  const used = counts.reduce((sum, n) => sum + n, 0)
  if (!used || !Number.isSafeInteger(used)) return null
  const ratio = Math.min(1, used / capacity)
  const percent = ratio < 0.01 ? '<1%' : Math.round(ratio * 100) + '%'
  return { capacity, used, counts, ratio, percent }
}

export function formatTokens(n) {
  const [scale, suffix] = n >= 1_000_000 ? [1_000_000, 'M'] : n >= 1000 ? [1000, 'K'] : [1, '']
  const value = n / scale
  return (value >= 100 ? Math.round(value) : Math.round(value * 10) / 10) + suffix
}
