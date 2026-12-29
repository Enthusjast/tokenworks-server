// 学校模型平台（ustc-llm 网关）按 HTTP 状态码报错，含义由平台给出（2026-12-07）：
//   400 请求无效 · 401 Key 无效 · 403 Key 无权限 · 404 无可用上游 · 413 请求体过大 · 422 额度不足 · 429 限流 · ≥500 服务器错误
// 原文是 LiteLLM 的英文 JSON，用户看不懂，也不知道该做什么。这里按状态码在原文前补一句中文说明和下一步该怎么做，
// 原文保留在后面便于反馈排查（401 例外，见下）。
//
// 状态码取自 pi-ai 的报错：`ustc-llm API error (422): {…}`（0.2.207 起）或开头的 `422: {…}`（更早的写法）。
// 额度用完另有两种不带状态码也能认出的写法（按时段的 `ExceededBudget: Key over 3h budget …` 和
// `Budget has been exceeded! … Max budget: 30.0`），一并识别。
//
// 401/403 在官方界面里归为 AUTH，消息会被清空、只显示「API 密钥无效」：学校用户没有自己的 Key，这句话既不对也没法照做。
// 所以学校线路上把这两种改成自己的错误码，让说明显示出来；AUTH 在官方只用于界面显示，不参与重试或其他判断。

export const GATEWAY_KEY_INVALID = 'GATEWAY_KEY_INVALID'
export const GATEWAY_FORBIDDEN = 'GATEWAY_FORBIDDEN'

const STATUS = /\bAPI error \((\d{3})\)|^(\d{3})(?::|\s*\{)/m
const BUDGET = /ExceededBudget\b[^.]*?over (\w+) budget|Budget has been exceeded!|"type"\s*:\s*"budget_exceeded"/i
// 额度用完的报错里平台自己给了两个数：这一档已经用了多少、这一档的上限。两种 422 写法的字段名不同
// （`Current cost:` / `Max budget:` 与 `Spend=$` / `Limit=$`），都认；要求前后边界（拒绝科学计数法、
// 连字符/下划线前缀子串误匹配等），任一取不到就退回不带数字的提示。
const COST = /(?<![\w-])(?:Current cost:\s*|Spend=\$?)(\d+(?:\.\d+)?)(?![\w]|\.\d)/i
const MAX_BUDGET = /(?<![\w-])(?:Max budget:\s*|Limit=\$?)(\d+(?:\.\d+)?)(?![\w]|\.\d)/i
const RATE = /Current limit: (\d+)/i
// 对话记着自己当时选的模型。学校下线或改名某个模型后（如 12-10 教职工线路 deepseek-v4-flash → deepseek-flash-1），
// 新配置里没有它，pi-ai 不发请求、直接报这句英文；改成说明原因和该怎么做。
const MODEL_GONE = /has no configured model "([^"]{1,80})"/
// 平台推理引擎在流里报错，不带状态码（Responses：`stream_error: Stream error: engine finished the request with an error
// (see engine logs)`；Chat Completions 经 LiteLLM：`… OpenAIException - Stream error: engine core reported fatal failure`）。
// 这类失败在 gateway-failures 里已改成可重试的 SERVER，到这里说明重试也没成功。
const ENGINE_ERROR = /\bStream error: engine\b/i
const RESETS = /resets at: (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC/i
// 原文里可能带 Key（LiteLLM 有时回显完整或部分 Key），保留原文前先遮掉。
const KEY = /\b(sk-)[0-9A-Za-z_-]{4,}|(\bKey=|\bapi_key: |\bAPI Key = )[^\s,"'\\]+/g

/** 报错里这一档的已用量和上限；两个数都取到才算拿到（缺一个就不写数字，回到纯文字提示）。 */
function budgetNumbers(text) {
  const cost = COST.exec(text)
  const max = MAX_BUDGET.exec(text)
  if (!cost || !max) return null
  const spent = Number(cost[1])
  const limit = Number(max[1])
  return Number.isFinite(spent) && Number.isFinite(limit) && limit > 0 ? { spent, limit } : null
}

/**
 * 额度用完的说明。数字来自平台自己发的报错原文（`numbers` 为 null 时不写数字，与之前一致）：
 * 用户看不到「用了多少、上限多少」就只能拿面板的金额去对，而面板读的是约一分钟前的平台快照，
 * 与网关拒请求用的实时计数本来就可以不一样，所以这里把平台数值和口径一起写出来。
 */
export const budgetHint = (window, numbers = null) => {
  const tier = window ? ` ${window} ` : ''
  const amount = numbers === null
    ? ''
    : `（平台计 ${numbers.spent.toFixed(2)} / 上限 ${numbers.limit.toFixed(2)}，平台数值，面板上是约一分钟前的快照）`
  return `学校模型${tier}额度已用完${amount}，请等额度恢复后再试；点左下角账户可查看剩余用量和恢复时间。`
}

/** 报错里的 HTTP 状态码；没有返回 0。 */
export function gatewayStatus(message) {
  const match = STATUS.exec(String(message ?? ''))
  return match ? Number(match[1] ?? match[2]) : 0
}

/** 平台给的限流恢复时间（UTC）换成本机时间 HH:MM；取不到返回空串。 */
function resetClock(text, now) {
  const match = RESETS.exec(text)
  if (!match) return ''
  const at = new Date(`${match[1]}T${match[2]}Z`)
  if (Number.isNaN(at.getTime()) || at.getTime() < now() - 60_000 || at.getTime() > now() + 86_400_000) return ''
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

const modelName = model => typeof model === 'string' && /^[\w.:/-]{1,80}$/.test(model) ? `「${model}」` : '当前模型'

/**
 * 按状态码给出的中文说明；不是学校平台的状态码报错（或已经补过）返回 null。
 * @param {string} message 原始报错
 * @param {{ model?: string, purpose?: string, now?: () => number }} [context] purpose：官方辅助请求的用途，压缩上下文时是 'compaction'
 * @returns {{ hint: string, status: number, code?: string, keepRaw: boolean } | null}
 */
export function gatewayHint(message, { model, purpose, now = Date.now } = {}) {
  const text = String(message ?? '')
  const gone = MODEL_GONE.exec(text)
  if (gone) {
    const name = modelName(gone[1])
    return { status: 0, keepRaw: true, hint: `这个对话用的${name}已经下线或改了名字，不在你现在可用的模型里。请在输入框下方的模型列表里换一个模型再发送；如果对话较长、换模型后仍然失败，请新开一个对话。` }
  }
  const budget = BUDGET.exec(text)
  if (budget) return { hint: budgetHint(budget[1], budgetNumbers(text)), status: 422, keepRaw: true }
  const status = gatewayStatus(text)
  const name = modelName(model)
  if (status === 0 && ENGINE_ERROR.test(text)) {
    return { status, keepRaw: true, hint: `学校模型平台上${name}的推理服务出错，这次没能生成回复，已经自动重试过。请稍后再试，或先换一个模型；反复出现请点「提交给学校排查」。` }
  }
  switch (true) {
    case status === 400:
      return { status, keepRaw: true, hint: '学校模型平台没能处理这次请求（400）。可以先重试一次；如果反复出现，换一个模型或新开一个对话试试，仍不行请点「提交给学校排查」。' }
    case status === 401:
      // 原文多半回显了 Key 的一部分，不保留。初次提示只说过渡状态；对话里最终显示什么由 key-retry.js
      // 按重取结果改写（拿到新 Key 会直接重发，用户看不到这句），非对话调用看这句也不误导去重登统一身份认证。
      return { status, code: GATEWAY_KEY_INVALID, keepRaw: false, hint: '学校模型的访问凭据已失效（401），正在尝试重新获取配置；若未自动恢复，请到 llm.ustc.edu.cn 检查 API Key 是否已停用或被重置（无需退出重登统一身份认证）。' }
    case status === 403 && purpose === 'compaction':
      // 对话太长时，官方先用对话原来的模型整理（压缩）上下文，切换模型时也是这样（compaction-basic）。
      // 原来的模型已经没有权限的话，留在原模型会 403，换模型又卡在这一步，这个对话就继续不了，只能新开。
      return { status, code: GATEWAY_FORBIDDEN, keepRaw: true, hint: `你的账号目前不能使用${name}（403）。这个对话较长，继续或换模型前要先用${name}整理上下文，所以这个对话无法继续，换模型也不行。请新开一个对话。` }
    case status === 403:
      return { status, code: GATEWAY_FORBIDDEN, keepRaw: true, hint: `你的账号目前不能使用${name}（403）。请在输入框下方的模型列表里换一个模型再试。` }
    case status === 404:
      return { status, keepRaw: true, hint: `${name}暂时没有可用的服务节点（404），通常是平台在维护或这个模型太忙。请先换一个模型，或过几分钟再试。` }
    case status === 413:
      return { status, keepRaw: true, hint: '这次发送的内容太大（413），超出了学校模型平台的上限。通常是对话太长或附件太大：可以去掉部分附件，或新开一个对话再试。' }
    case status === 422:
      return { status, keepRaw: true, hint: budgetHint('', budgetNumbers(text)) }
    case status === 429: {
      const limit = RATE.exec(text)?.[1]
      const at = resetClock(text, now)
      const rule = limit ? `学校模型每个账号每分钟最多 ${limit} 次请求` : '学校模型对每个账号的请求频率有限制'
      return { status, keepRaw: true, hint: `请求太频繁了（429），${rule}。${at ? `大约 ${at} 恢复，` : ''}请等一分钟左右再继续。` }
    }
    case status >= 500 && status < 600:
      return { status, keepRaw: true, hint: `学校模型平台暂时出了点问题（${status}），已经自动重试过。请稍后再试，或先换一个模型。` }
    default:
      return null
  }
}

/** 遮掉原文里可能出现的 Key。 */
export function redactKeys(text) {
  return String(text ?? '').replace(KEY, (_, sk, label) => sk ? `${sk}…` : `${label}…`)
}

/** 判断报错是否已经补过说明（避免重复，例如重试或嵌套包装时）。 */
export function hasGatewayHint(text) {
  return /^(?:这个对话用的|学校模型|你的账号目前|当前模型暂时|「[^」]*」暂时|请求太频繁了|这次发送的内容太大)/.test(String(text ?? ''))
}
