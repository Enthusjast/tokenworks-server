// 任务文字的检查和确认框内容。确认框必须显示全文，所以超长直接拒绝，不截断。

// 微信权限卡最多 1800 字，留出标题和说明。
export const MAX_SHOWN = 1_200

/** 返回要发送的文字；不合要求时抛错。只统一换行符，其余一字不改。 */
export function checkTask(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('ask_qoder needs a non-empty task.')
  const task = value.replace(/\r\n?/g, '\n')
  // 看不见的字符或改变显示顺序的字符，会让确认框和实际发送的内容看起来不同。
  if (/(?![\n\t\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(task)) {
    throw new Error('The task contains invisible or text-direction characters. Remove them and try again.')
  }
  if (shown(task).length > MAX_SHOWN) {
    throw new Error(`The task is too long to show in full for confirmation (limit: ${MAX_SHOWN} characters, line breaks count twice). Shorten it.`)
  }
  return task
}

/** 界面会把换行显示成空格，所以加一个看得见的标记。 */
export function shown(task) { return task.replaceAll('\n', '⏎\n') }

export function confirmation(task) {
  const text = shown(task)
  const mark = task.includes('\n')
  // 桌面版确认框会把空行也合并掉，所以用标签标出发送内容从哪里开始。
  const zh = `把下面的内容发给 Qoder（外部云端 AI）？会用你自己的 Qoder 额度。Qoder 还会附上它自己的说明和基本系统信息。${mark ? '⏎ 表示换行。' : ''}\n\n【发送内容】\n${text}`
  const en = `Send this to Qoder, an external cloud AI? It uses your own Qoder credits. Qoder also adds its own instructions and basic system information.${mark ? ' ⏎ marks a line break.' : ''}\n\n[TEXT TO SEND]\n${text}`
  // 微信只显示 reason，所以这里也放全文。
  return { reason: zh, displayReason: { en, zh } }
}
