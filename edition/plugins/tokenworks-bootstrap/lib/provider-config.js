// 把 readBootstrapConfig() 的结果转成 @eduwork/dsh-oidc/provider 接受的 providers 配置。
// 纯函数。Key 不进入这份配置：提供方每次请求时通过 resolveCredential 取当前 Key。

import { withCapabilities } from './bootstrap-config.js'

// resolveCredential 接管取值，此引用只满足配置校验，永远不会被读取。
const UNUSED_CREDENTIAL_REF = 'TOKENWORKS_BOOTSTRAP_KEY'

// 流式空闲超时：连续这么久收不到数据就断开。10-10 曾为网关卡住时早报错改成 180 秒；
// 但平台上的 deepseek-flash 不按流式输出工具参数，写长文件时参数生成完才整体发来，
// 180 秒内写不完就失败（10-29 同学反馈）。回到上游默认的 300 秒；计时含首字等待。
export const STREAM_IDLE_TIMEOUT_MS = 300_000

// 重试用 DSH 的默认次数和退避（2026-11-12 起；0.2.103–0.2.109 为只重试 1 次、先等 5 秒），
// 重试码在默认五种之外加 MALFORMED_RESPONSE 和 INVALID_TOOL_ARGUMENTS：工具参数 JSON 不完整时重试（每步一次，见
// malformed-retry.js）。DSH 0.3 起这类失败报 INVALID_TOOL_ARGUMENTS；MALFORMED_RESPONSE 在 0.3 仍是内置失败码
// （dsh-llm 的 error.ts 标为可重试，提供方流解析失败、协议违规时报），所以两个都保留，不是旧底座兼容。
export const RETRYABLE_CODES = Object.freeze(['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'MALFORMED_RESPONSE', 'INVALID_TOOL_ARGUMENTS'])

export class UnsupportedGatewayError extends Error {
  constructor(reason) {
    super(`bootstrap 配置：${reason}`)
    this.name = 'UnsupportedGatewayError'
  }
}

// Claude Desktop 调网关的 /v1/messages；OpenAI 兼容路径默认共用 <base>/v1
//（Chat Completions 走 /v1/chat/completions，Responses API 走 /v1/responses）。
// 若 bootstrap 文档声明了可选 responsesPath，则仅对 openai-responses 模型设置模型级 baseURL 覆盖路径前缀。
function openAIBase(baseURL, path) {
  if (!path) return baseURL
  return baseURL.endsWith(path) ? baseURL : `${baseURL}${path}`
}

function modelEntry(model, rawModel, responsesBaseURL) {
  const entry = { id: model.id, name: model.badge ? `${model.label} · ${model.badge}` : model.label, reasoning: model.capabilities.reasoning === true, input: model.capabilities.vision ? ['text', 'image'] : ['text'] }
  if (model.api && (model.api !== 'openai-completions' || rawModel?.api != null)) entry.api = model.api
  if (model.api === 'openai-responses' && responsesBaseURL) entry.baseURL = responsesBaseURL
  if (model.contextWindow) entry.contextWindow = model.contextWindow
  if (model.maxOutputTokens) entry.maxTokens = model.maxOutputTokens
  if (model.reasoningEfforts !== null) entry.reasoningEfforts = model.reasoningEfforts
  if (model.defaultReasoningEffort !== null) entry.defaultReasoningEffort = model.defaultReasoningEffort
  if (model.compat && Object.keys(model.compat).length > 0) entry.compat = { ...model.compat }
  return entry
}

/**
 * @param {ReturnType<import('./bootstrap-config.js').readBootstrapConfig>} config
 * @param {{ routeId: string, displayName: string, openaiPath?: string, modelCatalog?: object, allowInsecure?: boolean }} options
 */
export function toProviderConfig(config, { routeId, displayName, openaiPath = '/v1', modelCatalog = {}, allowInsecure = false }) {
  // v1 经 OpenAI 兼容路径以 Authorization: Bearer 发送 Key；其他发送方式未接入，明确拒绝而不是静默失效。
  if (config.gateway.authScheme !== 'bearer') throw new UnsupportedGatewayError('词元工坊 v1 只支持 bearer 认证方式')
  if (Object.keys(config.gateway.headers).length > 0) throw new UnsupportedGatewayError('词元工坊 v1 暂不支持 inferenceCustomHeaders')
  const models = withCapabilities(config.models, modelCatalog)
  const routeBaseURL = openAIBase(config.gateway.baseURL, openaiPath)
  const responsesBaseURL = config.responsesPath ? openAIBase(config.gateway.baseURL, config.responsesPath) : null
  const customResponsesBaseURL = responsesBaseURL && responsesBaseURL !== routeBaseURL ? responsesBaseURL : null
  return {
    providers: {
      [routeId]: {
        // 分组名由发行版决定（如「中国科大 · 大模型公共服务平台」），未配置时才用服务端的部署名。
        displayName: displayName || config.displayName || '大模型公共服务平台',
        apiKeyEnv: UNUSED_CREDENTIAL_REF,
        baseURL: routeBaseURL,
        allowInsecureDevelopment: allowInsecure,
        streamIdleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
        retryPolicy: { mode: 'normal', retryableCodes: [...RETRYABLE_CODES] },
        models: models.map((model, index) => modelEntry(model, config.models[index], customResponsesBaseURL)),
      },
    },
  }
}

export const EMPTY_PROVIDER_CONFIG = Object.freeze({ providers: {} })
