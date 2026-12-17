// 校园网检测：学校模型网关只对校园网（含 iWAN 校园网隧道）开放。
//
// 检测地址由 id.ustc.edu.cn 的 nginx 按请求来源 IP 判断，返回 {"campus":1} 或 {"campus":0}；
// 地址段只保存在服务器上。检测地址本身校外也能访问，取不到时视为未知，不下结论。
// 浏览器端（src/client.ts，打包成 lib/client.js）用同一地址显示侧栏状态；这里供模型请求出错时补充提示。

import { IWAN_URL } from './campus.mjs'
import { gatewayHint, hasGatewayHint, redactKeys } from './gateway-status.js'

// iWAN 说明页在 edition/shared/campus.mjs，浏览器端也从那里引用（test/campus-constants.test.mjs 核对）。
export { IWAN_URL }
export const CAMPUS_HINT = {
  zh: `当前不在校园网，请连接 iWAN 校园网隧道后重试：${IWAN_URL}`,
  en: `You are off the campus network. Connect the iWAN campus tunnel and try again: ${IWAN_URL}`,
}
// 流式空闲超时：连续一段时间收不到任何数据。不按流式输出工具参数的模型（如平台上的
// deepseek-flash）一次写很长的文件或改动时，参数生成完才整体发来，超过时限就会断开。
export const IDLE_TIMEOUT_HINT = {
  zh: '模型长时间没有输出，通常是一次写入或修改的内容太长。可以让它分几次、每次改一小部分；也可以换用 qwen flash 等支持流式工具调用的模型。',
  en: 'The model sent nothing for too long, usually because one write or edit was too large. Ask it to make the change in several smaller steps, or switch to a model that streams tool calls, such as qwen flash.',
}
const IDLE_TIMEOUT = /stream idle timeout/i
// 学校平台按状态码报的错（额度、限流、权限等）补中文说明，见 gateway-status.js。
export { budgetHint } from './gateway-status.js'
// 连不上或超时才可能是校外造成的；鉴权、限流、模型报错等与网络位置无关。
const NETWORK_CODES = new Set(['TIMEOUT', 'TRANSPORT'])

/**
 * @param {{ url: string, fetch?: typeof fetch, timeoutMs?: number }} options
 * @returns {{ check(): Promise<'campus' | 'off-campus' | 'unknown'> }}
 */
export function createCampusProbe({ url, fetch = globalThis.fetch, timeoutMs = 5000 }) {
  return {
    async check() {
      if (!url) return 'unknown'
      try {
        const response = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) })
        if (!response.ok) { await response.body?.cancel?.().catch(() => {}); return 'unknown' }
        const { campus } = await response.json()
        return campus === 1 ? 'campus' : campus === 0 ? 'off-campus' : 'unknown'
      } catch {
        return 'unknown'
      }
    },
  }
}

function withHint(message, hint) {
  const text = String(message ?? '')
  return text.includes(hint) ? text : text ? `${text}\n${hint}` : hint
}

/**
 * 包装模型适配器：
 *   - 学校平台按状态码报的错（400/401/403/404/413/422/429/5xx）在原文前补一句中文说明和下一步做法；
 *     401/403 改用自己的错误码，免得官方界面把说明换成「API 密钥无效」。401 时通知重新获取配置（onKeyInvalid）。
 *   - 流式空闲超时补「分块修改」的提示。
 *   - 网络类失败时检测一次校园网，确认在校外才补一句 iWAN 提示。
 * 其余方法原样转发。
 * @param {object} adapter dsh-llm 适配器
 * @param {{ probe: { check(): Promise<string> }, hint?: () => string, idleHint?: () => string, onKeyInvalid?: () => void, now?: () => number, LlmError: new (message: string, code: string, options?: object) => Error }} options
 */
export function withCampusHint(adapter, { probe, hint = () => CAMPUS_HINT.zh, idleHint = () => IDLE_TIMEOUT_HINT.zh, onKeyInvalid = () => {}, now = Date.now, LlmError }) {
  const offCampus = async code => NETWORK_CODES.has(code) && await probe.check() === 'off-campus'
  const annotate = async (message, code, request) => {
    let text = String(message ?? '')
    const gateway = hasGatewayHint(text) ? null : gatewayHint(text, { model: request?.model, purpose: request?.purpose, now })
    if (gateway) {
      text = gateway.keepRaw ? `${gateway.hint}\n${redactKeys(text)}` : gateway.hint
      if (gateway.code) code = gateway.code
      // 提醒失败不能影响对话。
      if (gateway.status === 401) try { onKeyInvalid() } catch {}
    }
    if (IDLE_TIMEOUT.test(text)) text = withHint(text, idleHint())
    if (await offCampus(code)) text = withHint(text, hint())
    return { message: text, code }
  }
  async function* guard(chunks, request) {
    try {
      for await (const chunk of chunks) {
        const failure = chunk?.type === 'finish' && chunk.reason?.kind === 'error' ? chunk.reason.failure : null
        const next = failure ? await annotate(failure.message, failure.code, request) : null
        if (failure && (next.message !== String(failure.message ?? '') || next.code !== failure.code)) {
          yield { ...chunk, reason: { ...chunk.reason, failure: { ...failure, message: next.message, code: next.code } } }
        } else yield chunk
      }
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      const next = await annotate(error?.message, error?.code, request)
      if (next.message === String(error?.message ?? '') && next.code === error?.code) throw error
      throw new LlmError(next.message, next.code, { cause: error })
    }
  }
  const wrapped = Object.create(adapter)
  wrapped.stream = options => guard(adapter.stream(options), options)
  if (typeof adapter.prepareCall === 'function') {
    wrapped.prepareCall = async (...args) => {
      let prepared
      try {
        prepared = await adapter.prepareCall(...args)
      } catch (error) {
        // 模型已不在配置里（UNKNOWN_MODEL）等在准备阶段就失败的，同样补说明。
        if (error?.name === 'AbortError') throw error
        const next = await annotate(error?.message, error?.code, { model: args[1] })
        if (next.message === String(error?.message ?? '') && next.code === error?.code) throw error
        throw new LlmError(next.message, next.code, { cause: error })
      }
      // 预先准备的调用里，模型名在 prepareCall 的参数或返回值上。
      return { ...prepared, stream: options => guard(prepared.stream(options), { ...options, model: options?.model ?? prepared.model ?? args[1] }) }
    }
  }
  return wrapped
}
