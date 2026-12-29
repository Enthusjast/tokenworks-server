// 学校网关对个人平台 Key 报 401（GATEWAY_KEY_INVALID，见 gateway-status.js）时的恢复。
// 与统一身份认证登录无关，401 也不是 RETRYABLE_CODES 里的通用重试码：只有强制拉新配置后确实换到了
// 非空的新 Key，才返回 { kind: 'retry' } 重发这一步（官方 agent-loop 收到后 continue，下一次 stream
// 经 resolveCredential 取到新 Key）。Key 没变、拉取失败或平台说 Key 停用时不再盲重发，并把最终提示
// 改成与结果一致的话——官方在不 retry 时抛的就是 finish.failure（我们自己的对象，可改 message）。

import { GATEWAY_KEY_INVALID } from './gateway-status.js'
import { notReadyMessage } from './gateway-route.js'

export const KEY_STILL_REJECTED_MESSAGE = '学校模型平台仍拒绝当前访问凭据（401），重新获取并重试后仍未通过。请到 llm.ustc.edu.cn 检查 API Key 是否已停用或被重置（刚修改的话平台同步可能需要几分钟），或点左下角账户查看平台提示；无需退出重登统一身份认证。'

/** 没能用新 Key 恢复时的最终说明；只读 issue、lastFailure 等状态字段，不碰响应正文与 Key。 */
export function keyFailureMessage(refresher) {
  if (refresher?.issue === 'llm-key-unusable' || refresher?.issue === 'llm-key-pending' || refresher?.issue === 'llm-enrollment' || refresher?.issue === 'llm-no-models') {
    return notReadyMessage(refresher)
  }
  if (refresher?.lastFailure || refresher?.issue === 'config-unavailable' || refresher?.issue === 'config-rejected') {
    return `学校模型平台拒绝了当前访问凭据（401），重新获取配置未成功（${refresher.lastFailure ?? refresher.issue}）。请检查网络后稍候再试，或到 llm.ustc.edu.cn 查看 API Key 状态；统一身份认证无需退出重登。`
  }
  return '学校模型平台仍拒绝当前访问凭据（401）：已重新获取最新配置，但下发的仍是同一把 Key，可能是平台侧缓存或刚重置尚未同步。请过几分钟再试，或到 llm.ustc.edu.cn 检查 API Key 状态；无需退出重登统一身份认证。'
}

function setMessage(failure, message) {
  try { failure.message = message } catch {}
}

/**
 * agent/request-error 的监听：401 每会话每步最多自动恢复一次。
 * @param {{ recover: () => Promise<{ changed: boolean, refresher?: object } | null> }} options
 */
export function gatewayKeyRetryOnce({ recover }) {
  const seen = new WeakMap()
  return async (payload, next) => {
    if (payload?.failure?.code !== GATEWAY_KEY_INVALID) return next()
    if (payload.signal?.aborted) return undefined
    const session = payload.agent?.session
    if (!session) return next()
    const key = `${payload.turn}:${payload.step}`
    let steps = seen.get(session)
    if (!steps) seen.set(session, steps = new Set())
    if (steps.has(key)) {
      setMessage(payload.failure, KEY_STILL_REJECTED_MESSAGE)
      return undefined
    }
    steps.add(key)
    let outcome = null
    try { outcome = await recover() } catch { outcome = null }
    if (payload.signal?.aborted) return undefined
    if (outcome?.changed) return { kind: 'retry' }
    setMessage(payload.failure, outcome?.refresher ? keyFailureMessage(outcome.refresher) : KEY_STILL_REJECTED_MESSAGE)
    return undefined
  }
}
