// 读取 Claude Desktop 的 bootstrap-config-v1 文档，取出词元工坊 v1 需要的子集。
// 纯函数，不发网络请求，不写日志。错误信息只含键名，绝不含取值（文档里有网关 Key）。
// 支持范围见 ai-bootstrap/docs/POLICY-MODEL-v0.md §6。

export const SUPPORTED_KEYS = Object.freeze([
  'inferenceProvider',
  'inferenceCredentialKind',
  'inferenceGatewayBaseUrl',
  'inferenceGatewayApiKey',
  'inferenceGatewayAuthScheme',
  'inferenceCustomHeaders',
  'inferenceModels',
  'responsesPath',
  'expiresAt',
  'configRecheckIntervalMinutes',
  'disableNonessentialTelemetry',
  'disableEssentialTelemetry',
  'deploymentDisplayName',
  'organizationInstructions',
  'banner',
  'imageModels',
])

export const DEFAULT_API = 'openai-completions'
export const SUPPORTED_APIS = Object.freeze(['openai-completions', 'openai-responses'])
const supportedApis = new Set(SUPPORTED_APIS)

const ALLOWED_MAX_TOKENS_FIELDS = new Set(['max_completion_tokens', 'max_tokens'])
const ALLOWED_THINKING_FORMATS = new Set([
  'openai', 'deepseek', 'openrouter', 'together', 'baseten', 'zai', 'qwen',
  'chat-template', 'qwen-chat-template', 'string-thinking', 'ant-ling',
])

export const COMPLETIONS_COMPAT_KEYS = Object.freeze([
  'supportsDeveloperRole',
  'supportsStore',
  'supportsReasoningEffort',
  'supportsUsageInStreaming',
  'maxTokensField',
  'supportsStrictMode',
  'supportsLongCacheRetention',
  'thinkingFormat',
  'requiresReasoningContentOnAssistantMessages',
])

// Responses API 兼容开关白名单（严禁包含 supportsMidConvoEffort）。
export const RESPONSES_COMPAT_KEYS = Object.freeze([
  'supportsDeveloperRole',
  'supportsMaxOutputTokens',
  'supportsStrictMode',
  'supportsLongCacheRetention',
  'supportsMidConvoSystemMessages',
  'supportsToolSearch',
  'supportsAdditionalTools',
  'omitReasoningWhenOff',
  'supportsReasoningSummary',
  'supportsEncryptedReasoning',
  'sendPromptCacheKey',
  'supportsImagesInToolOutput',
])

const completionsCompatKeys = new Set(COMPLETIONS_COMPAT_KEYS)
const responsesCompatKeys = new Set(RESPONSES_COMPAT_KEYS)

const supported = new Set(SUPPORTED_KEYS)
const reservedHeaders = new Set(['authorization', 'x-api-key', 'host', 'content-length', 'cookie'])
const DEFAULT_RECHECK_MINUTES = 10

export class BootstrapConfigError extends Error {
  constructor(key, reason) {
    super(key ? `bootstrap 配置 ${key}：${reason}` : `bootstrap 配置：${reason}`)
    this.name = 'BootstrapConfigError'
    this.key = key
  }
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = value => typeof value === 'string' && value.trim() !== ''

function gatewayURL(value, allowInsecure, hostSuffixes = []) {
  if (!nonEmpty(value)) throw new BootstrapConfigError('inferenceGatewayBaseUrl', '缺失')
  let url
  try { url = new URL(value) } catch { throw new BootstrapConfigError('inferenceGatewayBaseUrl', '不是有效 URL') }
  if (url.username || url.password || url.hash) throw new BootstrapConfigError('inferenceGatewayBaseUrl', '不得包含凭据或片段')
  if (url.protocol !== 'https:' && !(allowInsecure && url.protocol === 'http:')) throw new BootstrapConfigError('inferenceGatewayBaseUrl', '必须使用 HTTPS')
  // 部署限定了网关域名时（学校版只认 .ustc.edu.cn）：下发服务即使被改动，对话也不会被引到别的主机。开发模式不限。
  const host = url.hostname.toLowerCase()
  if (!allowInsecure && hostSuffixes.length > 0 && !hostSuffixes.some(suffix => host === suffix.replace(/^\./, '') || host.endsWith(suffix.startsWith('.') ? suffix : `.${suffix}`))) {
    throw new BootstrapConfigError('inferenceGatewayBaseUrl', '不在允许的域名内')
  }
  return url.href.replace(/\/+$/, '')
}

function customHeaders(value) {
  if (value === undefined) return {}
  if (!isObject(value)) throw new BootstrapConfigError('inferenceCustomHeaders', '必须是对象')
  const headers = {}
  for (const [name, content] of Object.entries(value)) {
    if (!/^[A-Za-z0-9-]+$/.test(name)) throw new BootstrapConfigError('inferenceCustomHeaders', '含无效请求头名')
    if (reservedHeaders.has(name.toLowerCase())) throw new BootstrapConfigError('inferenceCustomHeaders', `不得覆盖 ${name.toLowerCase()}`)
    if (typeof content !== 'string') throw new BootstrapConfigError('inferenceCustomHeaders', '请求头取值必须是字符串')
    headers[name] = content
  }
  return headers
}

// 扩展字段（Claude 的 bootstrap 没有）：每个模型可带 contextWindow / maxOutputTokens；
// supports1m: true 视为 100 万上下文。下发值优先于发行版模型目录。
function tokenLimit(value, key) {
  if (value === undefined || value === null) return null
  if (!Number.isSafeInteger(value) || value < 1024 || value > 10_000_000) throw new BootstrapConfigError('inferenceModels', `${key} 必须是 1024–10000000 的整数`)
  return value
}

// 词元工坊扩展字段（ai-bootstrap 的 CLIENT_MODELS_JSON）：模型能力与思考强度。取值与 DSH pi-ai 一致。
const CAPABILITY_KEYS = ['tools', 'reasoning', 'vision']
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function capabilities(value) {
  if (value === undefined) return null
  if (!isObject(value) || Object.keys(value).some(key => !CAPABILITY_KEYS.includes(key)) || Object.values(value).some(v => typeof v !== 'boolean')) {
    throw new BootstrapConfigError('inferenceModels', 'capabilities 只能含 tools/reasoning/vision 布尔值')
  }
  return { ...value }
}

function reasoningEfforts(value) {
  if (value === undefined) return null
  if (!isObject(value) || Object.keys(value).length === 0 || Object.keys(value).some(level => !THINKING_LEVELS.includes(level))) {
    throw new BootstrapConfigError('inferenceModels', `reasoningEfforts 的键只能是 ${THINKING_LEVELS.join('/')}`)
  }
  for (const [level, wire] of Object.entries(value)) {
    if (wire === null && level === 'off') continue
    if (typeof wire !== 'string' || wire.length === 0 || wire.length > 32) throw new BootstrapConfigError('inferenceModels', `reasoningEfforts.${level} 必须是字符串（仅 off 可为 null）`)
  }
  return { ...value }
}

function modelText(value, key, limit) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > limit) throw new BootstrapConfigError('inferenceModels', `${key} 必须是长度不超过 ${limit} 的字符串`)
  return value.trim() || null
}

const SAFE_PATH = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?\/?$/

function safePath(value, key) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !SAFE_PATH.test(value)) {
    throw new BootstrapConfigError(key, '必须是安全的相对路径（以 / 开头且不含 ..）')
  }
  const normalized = value.length > 1 ? value.replace(/\/+$/, '') : value
  if (normalized.split('/').some(part => part === '.' || part === '..')) {
    throw new BootstrapConfigError(key, '必须是安全的相对路径（以 / 开头且不含 ..）')
  }
  return normalized
}

function sanitizeCompat(value, api, modelName, warnings) {
  if (value === undefined || value === null) return null
  if (!isObject(value)) {
    warnings.push(`inferenceModels.${modelName}.compat: 必须是对象，已忽略`)
    return null
  }
  const isResponses = api === 'openai-responses'
  const allowed = isResponses ? responsesCompatKeys : completionsCompatKeys
  const result = {}
  for (const [key, entry] of Object.entries(value)) {
    if (!allowed.has(key)) {
      warnings.push(`inferenceModels.${modelName}.compat: 忽略不支持的字段 ${key}`)
      continue
    }
    if (!isResponses && key === 'maxTokensField') {
      if (typeof entry !== 'string' || !ALLOWED_MAX_TOKENS_FIELDS.has(entry)) {
        warnings.push(`inferenceModels.${modelName}.compat.${key}: 取值无效，已忽略`)
        continue
      }
      result[key] = entry
    } else if (!isResponses && key === 'thinkingFormat') {
      if (typeof entry !== 'string' || !ALLOWED_THINKING_FORMATS.has(entry)) {
        warnings.push(`inferenceModels.${modelName}.compat.${key}: 取值无效，已忽略`)
        continue
      }
      result[key] = entry
    } else if (typeof entry !== 'boolean') {
      warnings.push(`inferenceModels.${modelName}.compat.${key}: 类型必须是布尔值，已忽略`)
      continue
    } else {
      result[key] = entry
    }
  }
  if (isResponses && result.supportsMidConvoSystemMessages !== true) {
    for (const dependent of ['supportsToolSearch', 'supportsAdditionalTools']) {
      if (result[dependent] === true) {
        delete result[dependent]
        warnings.push(`inferenceModels.${modelName}.compat: 未启用 supportsMidConvoSystemMessages，已忽略 ${dependent}`)
      }
    }
  }
  return Object.keys(result).length > 0 ? result : null
}

function models(value, warnings) {
  if (!Array.isArray(value) || value.length === 0) throw new BootstrapConfigError('inferenceModels', '必须是非空数组')
  const seen = new Set()
  const result = []
  let familyDefault = null
  for (const entry of value) {
    const model = typeof entry === 'string' ? { name: entry } : entry
    if (!isObject(model) || !nonEmpty(model.name)) throw new BootstrapConfigError('inferenceModels', '每项需要 name')
    if (seen.has(model.name)) throw new BootstrapConfigError('inferenceModels', '模型重复')
    seen.add(model.name)
    let api = null
    if (model.api !== undefined && model.api !== null) {
      if (typeof model.api !== 'string' || !supportedApis.has(model.api)) {
        warnings.push(`inferenceModels.${model.name}: 跳过不支持的 api`)
        continue
      }
      api = model.api
    }
    const compat = sanitizeCompat(model.compat, api ?? DEFAULT_API, model.name, warnings)
    result.push({
      id: model.name,
      label: nonEmpty(model.labelOverride) ? model.labelOverride : model.name,
      description: modelText(model.description, 'description', 200),
      details: modelText(model.details, 'details', 4000),
      badge: modelText(model.badge, 'badge', 12),
      contextWindow: tokenLimit(model.contextWindow, 'contextWindow') ?? (model.supports1m === true ? 1_000_000 : null),
      maxOutputTokens: tokenLimit(model.maxOutputTokens, 'maxOutputTokens'),
      api,
      compat,
      ...extensions(model),
    })
    if (model.isFamilyDefault === true && familyDefault === null) familyDefault = model.name
  }
  if (result.length === 0) throw new BootstrapConfigError('inferenceModels', '没有可用的模型')
  return { list: result, defaultModel: familyDefault ?? result[0].id }
}

function extensions(model) {
  const efforts = reasoningEfforts(model.reasoningEfforts)
  if (model.defaultReasoningEffort !== undefined && !(efforts && Object.hasOwn(efforts, model.defaultReasoningEffort))) {
    throw new BootstrapConfigError('inferenceModels', 'defaultReasoningEffort 必须是该模型 reasoningEfforts 的键')
  }
  return {
    capabilities: capabilities(model.capabilities),
    reasoningEfforts: efforts,
    defaultReasoningEffort: model.defaultReasoningEffort ?? null,
  }
}

// Claude 的 expiresAt 允许秒或毫秒；小于 1e12 视为秒。
function expiry(value) {
  if (value === undefined) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new BootstrapConfigError('expiresAt', '必须是正数时间戳')
  return value < 1e12 ? value * 1000 : value
}

function recheckMinutes(value) {
  if (value === undefined) return DEFAULT_RECHECK_MINUTES
  if (!Number.isInteger(value) || value < 2 || value > 30) throw new BootstrapConfigError('configRecheckIntervalMinutes', '必须是 2–30 的整数')
  return value
}

/**
 * @param {unknown} document 已解析的 bootstrap-config-v1 JSON
 * @param {{ allowInsecure?: boolean, hostSuffixes?: string[] }} [options] hostSuffixes 非空时网关主机必须是其中某个域名或其子域名
 */
export function readBootstrapConfig(document, { allowInsecure = false, hostSuffixes = [] } = {}) {
  if (!isObject(document)) throw new BootstrapConfigError(null, '文档必须是 JSON 对象')
  if (document.inferenceProvider !== 'gateway') throw new BootstrapConfigError('inferenceProvider', 'v1 只支持 gateway')
  const kind = document.inferenceCredentialKind ?? 'static'
  if (kind !== 'static') throw new BootstrapConfigError('inferenceCredentialKind', 'v1 只支持 static')
  if (!nonEmpty(document.inferenceGatewayApiKey)) throw new BootstrapConfigError('inferenceGatewayApiKey', '缺失')
  const scheme = document.inferenceGatewayAuthScheme ?? 'bearer'
  if (scheme !== 'bearer' && scheme !== 'x-api-key') throw new BootstrapConfigError('inferenceGatewayAuthScheme', '只支持 bearer 或 x-api-key')

  const warnings = []
  const { list, defaultModel } = models(document.inferenceModels, warnings)
  const responsesPath = safePath(document.responsesPath, 'responsesPath')
  return {
    gateway: {
      baseURL: gatewayURL(document.inferenceGatewayBaseUrl, allowInsecure, hostSuffixes),
      apiKey: document.inferenceGatewayApiKey,
      authScheme: scheme,
      headers: customHeaders(document.inferenceCustomHeaders),
    },
    models: list,
    // 与 Claude 一致：有效模型中 isFamilyDefault 标记的模型优先，否则回退到剩余有效模型的第一项。
    defaultModel,
    responsesPath,
    refreshAt: expiry(document.expiresAt),
    recheckMinutes: recheckMinutes(document.configRecheckIntervalMinutes),
    telemetryDisabled: document.disableNonessentialTelemetry === true && document.disableEssentialTelemetry === true,
    displayName: nonEmpty(document.deploymentDisplayName) ? document.deploymentDisplayName : null,
    instructions: nonEmpty(document.organizationInstructions) ? document.organizationInstructions : null,
    banner: banner(document.banner),
    imageModels: imageModels(document.imageModels),
    ignoredKeys: Object.keys(document).filter(key => !supported.has(key)).sort(),
    warnings,
  }
}

// 生图模型：个人 Key 授权了生图时服务端才下发。写坏的条目只丢该条，不影响对话模型；
// 只认 OpenAI 兼容的 /images/generations 端点，其他端点跳过。不认识的子字段忽略。
// 可选的 editEndpoint（改图）须与生成端点同一前缀、以 /images/edits 结尾，editMaxImages 为 1–16 的整数（默认 1）；
// 媒体插件按同一个基地址发编辑请求。这两项写坏时只丢编辑，照常生图。
const IMAGE_ENDPOINT = /^(\/[A-Za-z0-9._~-]+)*\/images\/generations$/
const IMAGE_SIZE = /^([1-9]\d{1,3})x([1-9]\d{1,3})$/
const MAX_IMAGE_MODELS = 16
function imageModels(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const result = []
  for (const entry of value) {
    if (!isObject(entry) || !nonEmpty(entry.name) || seen.has(entry.name) || typeof entry.endpoint !== 'string' || !IMAGE_ENDPOINT.test(entry.endpoint)) continue
    if (entry.endpoint.split('/').some(part => part === '.' || part === '..')) continue
    seen.add(entry.name)
    const sizes = Array.isArray(entry.sizes) ? [...new Set(entry.sizes.filter(size => {
      const match = typeof size === 'string' && IMAGE_SIZE.exec(size)
      return match && [match[1], match[2]].every(n => +n >= 64 && +n <= 4096)
    }))] : []
    const base = entry.endpoint.slice(0, -'/images/generations'.length)
    const edit = entry.editEndpoint === `${base}/images/edits`
    const maxImages = Number.isInteger(entry.editMaxImages) && entry.editMaxImages >= 1 && entry.editMaxImages <= 16 ? entry.editMaxImages : 1
    result.push({ name: entry.name, endpoint: entry.endpoint, label: nonEmpty(entry.labelOverride) ? entry.labelOverride : entry.name, sizes,
      ...(edit ? { editEndpoint: entry.editEndpoint, editMaxImages: maxImages } : {}) })
    if (result.length === MAX_IMAGE_MODELS) break
  }
  return result
}

// 组织公告横幅：取文字、https 链接和 #RGB/#RRGGBB 颜色。写坏了不影响模型配置：整条坏按没有横幅处理，单项坏只丢该项。
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
const color = value => typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim() : null
function banner(value) {
  if (!isObject(value) || value.enabled === false || !nonEmpty(value.text)) return null
  let url = null
  if (nonEmpty(value.linkUrl)) {
    try { const parsed = new URL(value.linkUrl); if (parsed.protocol === 'https:') url = parsed.href } catch {}
  }
  return { text: value.text.trim().slice(0, 200), url, background: color(value.backgroundColor), color: color(value.textColor) }
}

// 能力按字段取：bootstrap 下发的扩展字段（CLIENT_MODELS_JSON）优先，其次发行版配置中的模型目录；
// 都没有的按纯文本处理，不根据名称猜测。
const TEXT_ONLY = Object.freeze({ tools: false, reasoning: false, vision: false })

export function withCapabilities(modelList, catalog = {}) {
  return modelList.map(model => {
    const entry = isObject(catalog[model.id]) ? catalog[model.id] : null
    const catalogApi = typeof entry?.api === 'string' && supportedApis.has(entry.api) ? entry.api : null
    const resolvedApi = model.api ?? catalogApi ?? DEFAULT_API
    const entryApi = catalogApi ?? DEFAULT_API
    // 防跨协议污染：仅当 modelCatalog 条目的协议与最终协议一致时才继承 catalog.compat，再以服务端下发字段覆盖。
    const catalogCompat = entryApi === resolvedApi && isObject(entry?.compat)
      ? sanitizeCompat(entry.compat, resolvedApi, model.id, [])
      : null
    const serverCompat = isObject(model.compat)
      ? sanitizeCompat(model.compat, resolvedApi, model.id, [])
      : null
    let compat = catalogCompat || serverCompat ? { ...catalogCompat, ...serverCompat } : null
    if (compat && resolvedApi === 'openai-responses' && compat.supportsMidConvoSystemMessages !== true) {
      if (compat.supportsToolSearch === true) delete compat.supportsToolSearch
      if (compat.supportsAdditionalTools === true) delete compat.supportsAdditionalTools
      if (Object.keys(compat).length === 0) compat = null
    }
    return {
      ...model,
      api: resolvedApi,
      compat,
      description: model.description ?? entry?.description ?? null,
      details: model.details ?? entry?.details ?? null,
      badge: model.badge ?? entry?.badge ?? null,
      capabilities: { ...TEXT_ONLY, ...entry?.capabilities, ...model.capabilities },
      reasoningEfforts: model.reasoningEfforts ?? entry?.reasoningEfforts ?? null,
      defaultReasoningEffort: model.reasoningEfforts ? model.defaultReasoningEffort : entry?.defaultReasoningEffort ?? null,
      contextWindow: model.contextWindow ?? entry?.contextWindow ?? null,
      maxOutputTokens: model.maxOutputTokens ?? entry?.maxOutputTokens ?? null,
      catalogued: entry !== null || model.capabilities !== null,
    }
  })
}

/** 下一次重拉时间：expiresAt 与重检间隔取较早者。 */
export function nextFetchAt(config, now = Date.now()) {
  const recheck = now + config.recheckMinutes * 60_000
  return config.refreshAt === null ? recheck : Math.min(config.refreshAt, recheck)
}
