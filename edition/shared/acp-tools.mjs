// 三个外部模型共用同一条宿主工具过滤规则。只影响本轮可调用工具，不能删除已有对话中的工具结果。
const excluded = new Set(['send_wechat', 'ask_qoder', 'ask_antigravity', 'ask_codex'])

export function isOffered(tool) {
  const name = tool?.name
  return typeof name === 'string' && name.length > 0 && !name.startsWith('mail_')
    && !name.startsWith('memory_') && !excluded.has(name)
}
