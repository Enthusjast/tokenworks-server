// 宿主端的纯逻辑：常量、配置读取、会话筛选和指令文案。
// 不依赖 schemastery，单测直接引用本文件。

/** 系统提示词段落名与排序（排在官方段落之后）。 */
export const SECTION_NAME = 'tokenworks:next-turn-ghost'
export const SECTION_ORDER = 9950
/** 隐藏引用定义的标签与标记；客户端按这两个常量解析。 */
export const LABEL = 'tokenworks-next-turn'
export const MARKER = 'TOKENWORKS_NEXT_TURN'
/** 客户端兵底硬截断的默认上限（Unicode 码点）。 */
export const DEFAULT_MAX_LENGTH = 160
export const MIN_MAX_LENGTH = 40
export const MAX_MAX_LENGTH = 400

/** 读 volatile 字段的当前值；读取失败回落到默认值。 */
function readValue(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      const current = value.get()
      return current === undefined || current === null ? fallback : current
    } catch {
      return fallback
    }
  }
  return value === undefined || value === null ? fallback : value
}

/** 把任意形状的配置读成 { enabled, maxLength }。 */
export function normalizeConfig(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const enabled = readValue(source.enabled, true) !== false
  const raw = Number(readValue(source.maxLength, DEFAULT_MAX_LENGTH))
  const maxLength = Number.isFinite(raw)
    ? Math.min(MAX_MAX_LENGTH, Math.max(MIN_MAX_LENGTH, Math.trunc(raw)))
    : DEFAULT_MAX_LENGTH
  return Object.freeze({ enabled, maxLength })
}

/**
 * 只给普通用户会话注入：子代理、侧问、被委派的会话一律不注入。
 * 拿不到会话（仅注册表展示）时同样不注入，宁可少注入也不污染别的提示词。
 */
export function isEligibleSession(context) {
  const session = context?.session
  if (session === undefined || session === null) return false
  const header = session.header
  if (header === undefined || header === null) return false
  if (header.origin === 'subagent' || header.origin === 'side') return false
  if (Number(header.delegationDepth ?? 0) > 0) return false
  return true
}

/** 指令文案（自己写的，不照抄社区插件）。 */
export function buildInstruction(maxLength = DEFAULT_MAX_LENGTH) {
  return [
    '[下一句建议 — 必做的最后一步，不要在正文里提到它]',
    '除下面列出的例外情况，本轮回复必须以一条 CommonMark 链接引用定义收尾；客户端会把它显示成输入框里的灰字建议。',
    '不额外调用模型，也不改变本轮任务；漏写这一行，本轮回复就视为格式不完整。',
    '',
    '格式（必须是本轮的最后一行，前面空一行，单独成行）：',
    `[${LABEL}]: # "${MARKER}: <一句话>"`,
    '',
    '要求：',
    '- 只写 1 条建议：用户下一句最可能说的话。',
    `- 用用户本轮的语言和语气；中文不超过 60 字，英文不超过 120 个字符（客户端最多显示 ${maxLength} 个字符，超出会被截断）。`,
    `- 建议里不要出现换行、双引号、反引号，也不要出现 ${MARKER} 这个词。`,
    `- 整行必须以 \`[${LABEL}]: # "\` 开头、以 \`"\` 结尾，引号必须成对。`,
    '- 只能写在正常可见回答全部写完之后；不要放进代码块、行内代码或工具参数里，也不要写在调用工具的中间消息里。',
    '',
    '例外：以下情况不要写这一行，直接结束本轮',
    '- 本轮在等用户回答问题或批准操作；',
    '- 本轮被中断，或因输出长度上限被截断；',
    '- 本轮输出是 JSON、XML、代码或其他机器可读的结构化内容；',
    '- 你是子代理、侧问或被委派的会话。',
    '',
    '结束前自查：这是面向用户的普通回答时，最后一行必须是上面那条定义；工具很多时，也要等最终答复写完再写。',
    '不要为了写这一行而缩短、推迟或改变正常回答；它不覆盖任务、安全规则或输出格式要求。',
  ].join('\n')
}

/** 关掉开关后，用 retirement 文案撤回约定。 */
export const RETIREMENT = `[下一句建议 — 已停用] 之后的回复不要再追加 [${LABEL}] 引用定义。`
