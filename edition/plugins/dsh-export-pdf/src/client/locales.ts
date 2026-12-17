/** Composer menu and status copy for the Session print export. */

/** Locale namespace owned by this package. */
export const NS = 'exportPdf'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'command.label': '打印 PDF',
  'command.description': '将完整会话保存为 PDF',
  'busy.loading': '正在加载更早的记录…',
  'busy.building': '正在准备打印…',
  'done.printed': '已交给浏览器打印',
  'done.saved': '会话 PDF 已保存',
  'error.noSession': '无法定位当前会话',
  'error.running': '本轮对话仍在生成，请结束后再导出',
  'error.noView': '当前视图不支持导出，请切回「对话」',
  'error.stalled': '会话历史没有继续加载，导出已停止',
  'error.tooLong': '会话过长，超出单次导出上限',
  'error.frame': '无法创建打印视图',
  'error.print': '打印失败',
} as const

/** English dictionary; every key of {@link zh}. */
export const en: Record<ExportPdfKey, string> = {
  'command.label': 'Print PDF',
  'command.description': 'Save the whole conversation as a PDF',
  'busy.loading': 'Loading earlier records…',
  'busy.building': 'Preparing the print view…',
  'done.printed': 'Sent to the browser print dialog',
  'done.saved': 'Conversation PDF saved',
  'error.noSession': 'The current session could not be located',
  'error.running': 'This turn is still running; export when it settles',
  'error.noView': 'This view cannot be exported; switch back to the conversation',
  'error.stalled': 'Session history stopped loading; export aborted',
  'error.tooLong': 'This session is too long for one export',
  'error.frame': 'The print view could not be created',
  'error.print': 'Printing failed',
}

/** Keys owned by this package. */
export type ExportPdfKey = keyof typeof zh
