// 在 ctx.llm 上注册学校网关路由。
//
// 与 @eduwork/dsh-oidc/provider 的 apply() 同样组装 PiAiAdapter + TransformingEnterpriseAdapter，
// 但不调用 apply()：apply() 会新建全局唯一的 enterpriseTransforms 服务并安装设置区块，
// dsh-oidc 已经注册过一次，再调用会冲突。这里改用它导出的无副作用部件，
// 并复用 dsh-oidc 已注册的 ctx.enterpriseTransforms。

import { assertUsableApiKey } from './api-key.js'
import { productAgent } from './product-agent.mjs'

const NAME = 'tokenworks-bootstrap'

// 与 dsh-oidc 相同：pi-ai 自带的凭据存储只在内存中，Key 由 resolveApiKey 每次提供。
function isolatedPiAiAuth() {
  const stored = new Map()
  return {
    credentials: {
      read: id => Promise.resolve(stored.get(id)),
      list: () => Promise.resolve([]),
      async modify(id, mutate) {
        const next = await mutate(stored.get(id))
        if (next === undefined) stored.delete(id)
        else stored.set(id, next)
        return next
      },
      delete: id => { stored.delete(id); return Promise.resolve() },
    },
    authContext: {
      env: () => Promise.resolve(undefined),
      fileExists: () => Promise.resolve(false),
    },
  }
}

// 发给学校网关的会话头：值是本机随机生成的会话 ID，不含账号信息，同一会话的请求带同一个值，
// 网关可据此按会话归组（缓存亲和、统计、对照失败上报）。
// 对 openai-completions，pi-ai 自带的 session_id 等头默认只对 OpenRouter 发送；
// 对 openai-responses，dsh-oidc 薄包装层已统一抑制默认 session_id / x-client-request-id 头，
// 仅对外发送这里的 x-tokenworks-session-id 及按配置可选开启的 prompt_cache_key。
export const SESSION_HEADER = 'x-tokenworks-session-id'

/**
 * PiAiAdapter 的 prepareHeaders：有会话 ID 时加上会话头，没有会话 ID 的调用不加。
 * @param {{ sessionId?: string }} request
 * @param {Headers} headers 本次请求的请求头副本
 * @returns {Headers}
 */
export function withSessionHeader(request, headers, env = process.env) {
  if (request.sessionId !== undefined && String(request.sessionId) !== '') headers.set(SESSION_HEADER, String(request.sessionId))
  return withProductAgent(headers, env)
}

// 学校平台按 User-Agent 统计客户端版本。官方底座的模型请求 UA 是
// `deepseek-harness/<版本> (+<网址>) dsh-profile/desktop`，不带产品名和版本；旧底座（0.2.109 及以前）
// 在运行时里把 `TokenWorks/<版本>` 加在前面。新底座的 PiAiAdapter 在 prepareHeaders 之后
// 才用 headers.set('user-agent', …) 写入官方 UA，并覆盖 prepareHeaders 设的值，
// 所以这里返回一个在写入 user-agent 时把桌面壳设置的产品记号加在前面的 Headers，
// 官方 UA 原样保留在后面，与旧底座同一写法。产品记号取自 TOKENWORKS_USER_AGENT_PRODUCT
// （桌面壳设为 `TokenWorks/<版本>`），缺失或格式不对时不加；解析在 edition/shared/product-agent.mjs，与 productHeaders 同一个函数。
export { productAgent }

/**
 * 写入 user-agent 时把产品记号加在前面；已经以它开头的值不重复加。其他请求头不受影响。
 * @param {Headers} headers
 * @param {Record<string, string | undefined>} env
 * @returns {Headers}
 */
export function withProductAgent(headers, env = process.env) {
  const product = productAgent(env)
  if (product === undefined) return headers
  const prefixed = value => (value === product || String(value).startsWith(`${product} `) ? value : `${product} ${value}`)
  class ProductAgentHeaders extends Headers {
    set(name, value) {
      super.set(name, String(name).toLowerCase() === 'user-agent' ? prefixed(value) : value)
    }

    append(name, value) {
      super.append(name, String(name).toLowerCase() === 'user-agent' ? prefixed(value) : value)
    }
  }
  const result = new ProductAgentHeaders(headers)
  if (result.has('user-agent')) result.set('user-agent', result.get('user-agent'))
  return result
}

/**
 * @param {object} ctx Cordis 上下文，需要 llm 与 enterpriseTransforms
 * @param {{ routeId?: string, resolveCredential: (route: string) => Promise<{ value: string } | undefined>, wrapAdapter?: (adapter: object, LlmError: Function, helpers?: { resolveApi: (provider: string, model: string) => string | undefined }) => object }} options
 * @returns {Promise<{ replaceConfig(config: { providers: object }): void }>}
 */
export async function createGatewayRoute(ctx, { routeId, resolveCredential, wrapAdapter = adapter => adapter, notReadyMessage }) {
  const [{ profilesFrom, TransformingEnterpriseAdapter, resolveEnterpriseImageAccess }, { PiAiAdapter }, { LlmError }] = await Promise.all([
    import('@eduwork/dsh-oidc/provider'),
    import('@deepseek-ai/dsh-llm-pi-ai'),
    import('@deepseek-ai/dsh-llm'),
  ])
  let profiles = new Map()
  const base = new PiAiAdapter({
    profiles: () => profiles,
    auth: isolatedPiAiAuth(),
    resolveApiKey: async (provider, profile) => {
      const hit = (await resolveCredential(provider))?.value
      if (typeof hit === 'string' && hit.length > 0) return assertUsableApiKey(hit, NAME, profile.apiKeyEnv, LlmError)
      throw new LlmError(`${NAME}: 学校模型服务尚未就绪，请先登录统一身份认证`, 'MISSING_CREDENTIAL')
    },
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveEnterpriseImageAccess(ctx, attachments, ref),
    prepareHeaders: withSessionHeader,
  })
  const resolveApi = (provider, model) => (
    profiles.get(provider)?.modelPolicies.get(model)?.api
    ?? profiles.get(provider)?.models?.find(entry => entry.id === model)?.api
  )
  const adapter = wrapAdapter(new TransformingEnterpriseAdapter(base, ctx.enterpriseTransforms, (provider, model) => (
    profiles.get(provider)?.modelPolicies.get(model) ?? { reasoning: false, supportsReasoningEffort: false }
  )), LlmError, { resolveApi })
  // 学校路由始终保持注册：配置撤下（未登录、登录失效、不在名单、配置过期）时，
  // 由这里给出可读提示，而不是让 DSH 报内部错误 no adapter registered (NO_ADAPTER)。
  const routed = notReadyGuard(adapter, { ready: provider => profiles.has(provider), LlmError, message: notReadyMessage })
  const keys = next => [...new Set([...(routeId ? [routeId] : []), ...next.keys()])]
  let registration = routeId ? ctx.llm.registerAdapter([routeId], routed) : undefined
  return {
    replaceConfig(config) {
      const next = profilesFrom(config)
      const previous = profiles
      profiles = next
      try {
        if (registration) registration.replace(keys(next))
        else if (next.size) registration = ctx.llm.registerAdapter(keys(next), routed)
      } catch (error) {
        profiles = previous
        registration?.replace(keys(previous))
        throw error
      }
    },
  }
}

export const NOT_READY_MESSAGE = '学校模型配置尚未获取：请点击左下角账户重新登录；已登录仍出现时，请检查网络后稍候重试。'

// 个人模型下没有登录学校：默认模型还停在学校路由时，告诉用户去选自己的模型。
export const PERSONAL_NOT_READY_MESSAGE = '当前使用个人模型，没有登录学校：请在输入框下方的模型菜单里选择你在「设置 → 模型」中添加的模型；要用学校模型，请点击左下角账户登录统一身份认证，你添加的模型和会话都会保留。'

/**
 * 按取配置的当前状态说明为什么还不能用学校模型。错误码仍是 NOT_READY，只换提示文字；认不出的状态用通用提示。
 * @param {{ state: string, issue: string | null, lastFailure: string | null, flight?: Promise<void> | null }} refresher
 */
export function notReadyMessage(refresher, { personal = false } = {}) {
  const { state, issue, lastFailure } = refresher ?? {}
  if (personal && state === 'signed-out') return PERSONAL_NOT_READY_MESSAGE
  if (issue === 'not-admitted' || state === 'not-admitted') return '词元工坊只对在校师生开放，你的账号暂不在开放范围内，无法使用学校模型。'
  // 平台建档缺资料（registration_profile_required）时自动开通补不上，要本人到平台网页登录一次；
  // 这里说不出已等了多久（重启后重新计时），所以一并给出超过半小时该怎么办。
  if (issue === 'llm-enrollment') return '正在为你开通大模型公共服务平台账号，通常几分钟内自动完成，完成后即可使用模型。超过半小时仍未完成，请用同一个统一身份认证账号登录 llm.ustc.edu.cn 一次，之后会自动恢复。'
  if (issue === 'llm-key-unusable') return '你在大模型公共服务平台的 API Key 已停用，暂时无法使用模型。请到 llm.ustc.edu.cn 处理，完成后会自动恢复。'
  if (issue === 'llm-key-pending') return '正在为你创建大模型公共服务平台的 API Key，通常很快完成，完成后即可使用模型，请稍候再发送。'
  if (issue === 'llm-no-models') return '你在大模型公共服务平台的 API Key 目前没有可用模型的授权，暂时无法使用模型。请登录 llm.ustc.edu.cn 查看账号状态，或联系网络信息中心；授权恢复后会自动生效。'
  if (state === 'signed-out') return '尚未登录统一身份认证：请点击左下角账户登录后再试。'
  if ((state === 'retrying' || state === 'expired') && lastFailure) return `学校模型配置暂时取不到（${lastFailure}），正在自动重试；请检查网络后稍候再试。`
  if (state === 'rejected') return '学校下发的模型配置本机无法使用，会在下个周期重新获取；持续出现时请更新词元工坊。'
  if (state === 'idle' || state === 'account-changed' || refresher?.flight) return '正在获取学校模型配置，请稍候几秒再发送。'
  return NOT_READY_MESSAGE
}

/**
 * 配置未就绪时拦下调用，给出可读提示；就绪后原样转交。
 * @param {{ ready: (provider: string) => boolean, LlmError: Function, message?: () => string }} options message 返回当前提示，缺省用通用提示
 */
export function notReadyGuard(adapter, { ready, LlmError, message = () => NOT_READY_MESSAGE }) {
  const fail = () => new LlmError(message() || NOT_READY_MESSAGE, 'NOT_READY')
  const wrapped = Object.create(adapter)
  wrapped.stream = options => {
    if (!ready(options?.provider)) return (async function* () { throw fail() })()
    return adapter.stream(options)
  }
  if (typeof adapter.prepareCall === 'function') {
    wrapped.prepareCall = (provider, ...rest) => ready(provider) ? adapter.prepareCall(provider, ...rest) : Promise.reject(fail())
  }
  if (typeof adapter.listModels === 'function') {
    wrapped.listModels = (provider, ...rest) => ready(provider) ? adapter.listModels(provider, ...rest) : Promise.resolve([])
  }
  return wrapped
}
