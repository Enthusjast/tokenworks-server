// Pinned rc.2 compaction defaults: 65536 headroom, .16 retained tail, threshold
// = min(.8 × window, window − max output − headroom). A lower limit must still
// leave real conversation room before compaction, or every turn compacts a few
// thousand tokens (a 512K limit with 384K output left ~75K). Output reservation
// is never reduced.
export class ModelPreferenceError extends Error { constructor(message) { super(message); this.name = 'ModelPreferenceError' } }
export const COMPACTION_HEADROOM = 65_536
export const MIN_COMPACTION_THRESHOLD = 131_072
export function minimumContext(maxOutputTokens) {
  return Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0
    ? Math.max(maxOutputTokens + COMPACTION_HEADROOM + MIN_COMPACTION_THRESHOLD, Math.ceil(MIN_COMPACTION_THRESHOLD / .8)) : null
}
export function modelInformation(models, overrides = {}) {
  return models.map(model => {
    const minimum = minimumContext(model.maxOutputTokens)
    const adjustable = Number.isSafeInteger(model.contextWindow) && minimum !== null && minimum < model.contextWindow
    const saved = Object.hasOwn(overrides, model.id) ? overrides[model.id] : null
    const applied = adjustable && Number.isSafeInteger(saved) && saved >= minimum && saved <= model.contextWindow
    return {
      id: model.id, name: model.label, description: model.description ?? null, details: model.details ?? null, badge: model.badge ?? null,
      capabilities: { ...model.capabilities }, reasoningEfforts: model.reasoningEfforts ? Object.keys(model.reasoningEfforts) : [],
      defaultReasoningEffort: model.defaultReasoningEffort ?? null,
      contextWindow: model.contextWindow, maxOutputTokens: model.maxOutputTokens,
      minimumContext: minimum, adjustable, savedContext: saved,
      effectiveContext: applied ? saved : model.contextWindow, overrideApplied: applied,
    }
  })
}
export function validateContext(row, value) {
  if (value === null) return
  if (!row) throw new ModelPreferenceError('模型当前不可用，请刷新后重试 / Model unavailable; refresh and retry')
  if (!row.adjustable) throw new ModelPreferenceError('缺少有效的上下文或输出上限，暂不能下调 / Context or output limits are unavailable')
  if (!Number.isSafeInteger(value) || value < row.minimumContext || value > row.contextWindow) {
    throw new ModelPreferenceError(`上下文须为 ${row.minimumContext}–${row.contextWindow} 的整数 / Enter an integer in this range`)
  }
}
export function validateOverrides(value) {
  if (!value || value.schemaVersion !== 1 || !value.contextOverrides || typeof value.contextOverrides !== 'object' || Array.isArray(value.contextOverrides)
    || Object.keys(value).some(key => !['schemaVersion', 'contextOverrides'].includes(key))
    || Object.entries(value.contextOverrides).some(([id, limit]) => !id || id.length > 256 || !Number.isSafeInteger(limit) || limit < 1024 || limit > 10_000_000)) {
    throw new ModelPreferenceError('本机模型配置格式无效 / Invalid local model preferences')
  }
  return Object.fromEntries(Object.entries(value.contextOverrides))
}
