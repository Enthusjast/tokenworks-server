// 未获知实际容量时的本地策略预算。它不代表模型或 CLI 的真实上限。
const FALLBACK = 200_000

export function validWindow(value) {
  return Number.isSafeInteger(value) && value > 0
}

// 只读取明确的结构化错误，不根据模型生成的文字或通用 RPC 错误码判断。
export function contextOverflow(error) {
  const code = error?.data?.code ?? error?.code
  return code === 'CONTEXT_WINDOW_EXCEEDED' || code === 'context_length_exceeded'
}

export function createContextBudget(models) {
  // 以模型记录为键，刷新账号或模型列表后不沿用旧窗口。
  const reported = new WeakMap()
  const rowFor = id => models.enabled().find(row => row.id === id)
  const windowFor = id => {
    const row = rowFor(id)
    return reported.get(row) ?? (validWindow(row?.contextWindow) ? row.contextWindow : FALLBACK)
  }
  return {
    windowFor,
    observe(row, update) {
      if (!row || update.sessionUpdate !== 'usage_update') return
      if (update.size === null) reported.delete(row)
      else if (validWindow(update.size)) reported.set(row, update.size)
    },
    // UTF-8 字节数 / 3 是预检估算，并非 tokenizer 或严格上界。
    exceeds(id, text) {
      return Math.ceil(Buffer.byteLength(text, 'utf8') / 3) > windowFor(id)
    },
  }
}
