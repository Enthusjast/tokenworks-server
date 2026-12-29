// 词元工坊 bootstrap 客户端。
//
// 认证与分发沿用 Claude Desktop 托管配置，接口与其完全兼容：
//   1. 用户在账户入口完成 dsh-oidc 纯身份登录（与 bootstrapOidc 同一 issuer、clientId）；
//   2. 经 ctx.oidcAccounts.authorizedFetch() 带 Bearer 令牌请求 bootstrapUrl
//      （令牌由 dsh-oidc 持有并自动刷新，本插件拿不到令牌本身）；
//   3. readBootstrapConfig() 取出 v1 子集，toProviderConfig() 生成模型服务配置，
//      由 createGatewayRoute() 用 dsh-oidc 的公共部件注册到 ctx.llm；
//   4. 网关 Key 只保存在内存，每次请求经 resolveCredential 取当前值，重拉后即时生效，无需重启。

import { BootstrapRefresher } from './refresher.js'
import { createImageProviderSync } from './image-providers.js'
import { withCapabilities } from './bootstrap-config.js'
import { modelInformation, validateContext, ModelPreferenceError } from './model-preferences.js'
import { modelPreferenceStore } from './model-store.js'
import { toProviderConfig, EMPTY_PROVIDER_CONFIG } from './provider-config.js'
import { createGatewayRoute, notReadyMessage } from './gateway-route.js'
import { createCampusProbe, withCampusHint } from './campus-network.js'
import { createModelStatus } from './model-status.js'
import { withGatewayFailures } from './gateway-failures.js'
import { malformedRetryOnce } from './malformed-retry.js'
import { gatewayKeyRetryOnce } from './key-retry.js'
import { createAccountEventFilter } from './account-events.js'
import { createFailedRequestStore, withRequestCapture } from './failed-request.js'
import { ErrorReporter } from './error-report.js'
import { bundledPackageNames, userEntryIds } from './user-plugins.js'
import { repairSystemCertificates } from './system-ca.js'
import { readFileSync } from 'node:fs'
import { writeFileAtomicSync } from './atomic-write.mjs'
import { productAgent, productVersion } from './product-agent.mjs'
import { AI_API_URL, CAMPUS_CHECK_URL, GATEWAY_HOST_SUFFIX, PROFILE_ID } from './campus.mjs'
import { homedir } from 'node:os'

// 发往 bootstrap 的请求带上「产品/版本」(桌面壳设置,与模型请求 UA 同一来源),服务端审计据此记客户端版本。
// 只含公开的产品名和版本;格式不对就不带。解析在 edition/shared/product-agent.mjs：
// 只认桌面壳设置的 TOKENWORKS_USER_AGENT_PRODUCT（取 app.getVersion()），旧底座的 EDUWORK_USER_AGENT_PRODUCT 不读。
export function productHeaders(env = process.env) {
  const product = productAgent(env)
  return product === undefined ? {} : { 'user-agent': product }
}
import { dirname, join, resolve } from 'node:path'
import { accountSubject, accountSwitchStore, createAccountSwitch, notifyAccountSwitch } from './account-switch.js'
import { DEPLOYMENT_MODES, adoptPersonalDefault, createPersonalMode, personalDefaultModel, personalModeStore } from './personal-mode.js'

export const name = 'tokenworks-bootstrap'

// 加载模块时就整理，赶在登录和拉取配置之前。
const removedCertificates = repairSystemCertificates({ log: console })
// enterpriseTransforms 由 dsh-oidc 注册；本插件复用它，不另建。
export const inject = ['llm', 'oidcAccounts', 'enterpriseTransforms']
export { readBootstrapConfig, withCapabilities, nextFetchAt, SUPPORTED_KEYS, SUPPORTED_APIS, COMPLETIONS_COMPAT_KEYS, RESPONSES_COMPAT_KEYS, BootstrapConfigError } from './bootstrap-config.js'
export { toProviderConfig } from './provider-config.js'
export { BootstrapRefresher, USER_ISSUES } from './refresher.js'
export { createCampusProbe, withCampusHint } from './campus-network.js'
export { ErrorReporter } from './error-report.js'
export { adoptPersonalDefault, createPersonalMode, personalDefaultModel, personalModeStore } from './personal-mode.js'

function validate(options) {
  if (!/^https:\/\//.test(options.bootstrapUrl) && !(options.allowInsecureDevelopment && /^http:\/\//.test(options.bootstrapUrl))) {
    throw new Error('tokenworks-bootstrap: bootstrapUrl 必须是 HTTPS 地址')
  }
  // 登录本身由 eduwork.jsonc 中 profileId 对应的纯身份条目完成；这里的 issuer 只用于与 Claude 托管键对照。
  // clientId 属部署数据，随签名配置下发到该条目，不写入发行清单。
  if (!options.bootstrapOidc.issuer) throw new Error('tokenworks-bootstrap: bootstrapOidc 需要 issuer')
  if (options.usageUrl && !/^https:\/\//.test(options.usageUrl) && !(options.allowInsecureDevelopment && /^http:\/\//.test(options.usageUrl))) {
    throw new Error('tokenworks-bootstrap: usageUrl 必须是 HTTPS 地址')
  }
  if (options.modelStatusUrl && !/^https:\/\//.test(options.modelStatusUrl) && !(options.allowInsecureDevelopment && /^http:\/\//.test(options.modelStatusUrl))) {
    throw new Error('tokenworks-bootstrap: modelStatusUrl 必须是 HTTPS 地址')
  }
  if (options.quotaResetUrl && !/^https:\/\//.test(options.quotaResetUrl) && !(options.allowInsecureDevelopment && /^http:\/\//.test(options.quotaResetUrl))) {
    throw new Error('tokenworks-bootstrap: quotaResetUrl 必须是 HTTPS 地址')
  }
  if (options.reportUrl && !/^https:\/\//.test(options.reportUrl) && !(options.allowInsecureDevelopment && /^http:\/\//.test(options.reportUrl))) {
    throw new Error('tokenworks-bootstrap: reportUrl 必须是 HTTPS 地址')
  }
  if (options.failureUrl && !/^https:\/\//.test(options.failureUrl) && !(options.allowInsecureDevelopment && /^http:\/\//.test(options.failureUrl))) {
    throw new Error('tokenworks-bootstrap: failureUrl 必须是 HTTPS 地址')
  }
  if (!options.profileId) throw new Error('tokenworks-bootstrap: profileId 需要指向 eduwork.jsonc 中的机构登录条目')
}

/**
 * 把拉取循环与模型服务接起来。独立导出，便于用替身测试。
 * @param {{ provider: { replaceConfig(config: object): void }, fetchDocument: () => Promise<Response>, options: object, log?: object, timers?: object }} deps
 */
/**
 * 默认模型由服务端（isFamilyDefault）指定。用户在学校路由上自己选了仍存在的模型时不改动；
 * 若仍停在上一次下发的默认模型上，服务端改了默认就跟着改。
 * @param {{ currentSelection(): { provider: string, model: string }, saveSelection(next: object): Promise<void> } | undefined} defaults
 */
export function ensureDefaultModel(defaults, routeId, config, previousDefault = null) {
  if (!defaults) return null
  const current = defaults.currentSelection()
  const onRoute = current.provider === routeId
  if (onRoute && current.model === config.defaultModel) return null
  const followsServer = onRoute && previousDefault !== null && current.model === previousDefault
  if (onRoute && !followsServer && config.models.some(model => model.id === current.model)) return null
  const next = { provider: routeId, model: config.defaultModel }
  return defaults.saveSelection(next).then(() => next)
}

/**
 * 新数据目录里还没有默认模型时，先把默认指到学校路由上。配置没取到之前发消息，学校路由会说明原因
 * （未登录、正在获取、正在开通平台账号、不在校园网等）；没有默认模型时，底座只报内部错误
 * 「agent … has no provider/model」。配置到达后 ensureDefaultModel 再换成服务端指定的模型。
 * @param {{ currentSelection(): { provider: string, model: string }, saveSelection(next: object): Promise<void> } | undefined} defaults
 * @param {string | null} lastDefault 上一次服务端下发的默认模型，没有时用占位名。
 */
/** 默认模型的服务商和模型都有值。读不出来按没有算。 */
export function hasDefault(defaults) {
  try { const current = defaults?.currentSelection(); return Boolean(current?.provider && current?.model) } catch { return false }
}

export function presetDefaultRoute(defaults, routeId, lastDefault = null) {
  if (!defaults || !routeId) return null
  let current
  try { current = defaults.currentSelection() } catch { current = null }
  if (current?.provider && current?.model) return null
  const next = { provider: routeId, model: lastDefault || 'auto' }
  return defaults.saveSelection(next).then(() => next)
}

export function createRuntime({ provider, fetchDocument, options, log = {}, timers = {}, defaults, store = {}, preferences = {}, onUnauthorized }) {
  let currentConfig = null
  let overrides = {}
  let preferencesError = null
  try { overrides = preferences.load?.() ?? {} }
  catch { preferencesError = '本机模型配置读取失败，请检查 tokenworks-models.json 后重启 / Check local model preferences and restart'; log.warn?.(preferencesError) }
  const listeners = new Set()
  const rows = () => currentConfig ? modelInformation(withCapabilities(currentConfig.models, options.modelCatalog), overrides) : []
  // issue：用户自己能处理的取配置失败（如未在大模型平台注册），界面据此提示；无则为 null。
  // banner：bootstrap 下发的组织公告（文字 + 可选 https 链接），撤下配置时一并消失。
  const snapshot = () => ({ provider: options.routeId, ready: currentConfig !== null, issue: refresher.issue, preferencesError,
    banner: currentConfig?.banner ?? null, models: rows(),
    // 生图模型只作展示（设置页与模型菜单底部），不进对话模型列表。
    imageModels: (currentConfig?.imageModels ?? []).map(model => ({ id: model.name, name: model.label, sizes: model.sizes })) })
  const notify = () => { for (const listener of listeners) listener() }
  const providerConfig = config => {
    const next = toProviderConfig(config, {
      routeId: options.routeId, displayName: options.displayName, openaiPath: options.openaiPath,
      modelCatalog: options.modelCatalog, allowInsecure: options.allowInsecureDevelopment,
    })
    const information = modelInformation(withCapabilities(config.models, options.modelCatalog), overrides)
    next.providers[options.routeId].models.forEach((model, index) => {
      if (information[index].effectiveContext !== null) model.contextWindow = information[index].effectiveContext
    })
    return next
  }
  let apiKey = null
  // 上一次下发的默认模型要跨重启保留，否则重启后无法判断用户是否仍停在旧默认上。
  let lastDefault = store.load?.() ?? null
  let lastWarningsKey = ''
  const preset = () => {
    try {
      const service = defaults?.()
      presetDefaultRoute(service, options.routeId, lastDefault)
        // 底座的 saveSelection 在配置编辑器还没起来时什么也不做、也不报错：核对一遍，没保存上就记下来，
        // 等配置编辑器就绪时 syncDefault 会再补（见 apply 里的 inject）。
        ?.then(next => { if (next && !hasDefault(service)) log.warn?.('tokenworks-bootstrap: 默认模型没有保存上（配置编辑器未就绪），稍后再补') })
        .catch(error => log.warn?.(`tokenworks-bootstrap: 预设默认模型失败：${error?.message ?? error}`))
    } catch (error) { log.warn?.(`tokenworks-bootstrap: 预设默认模型失败：${error?.message ?? error}`) }
  }
  const refresher = new BootstrapRefresher({
    fetchDocument,
    onUnauthorized,
    allowInsecure: options.allowInsecureDevelopment,
    hostSuffixes: options.gatewayHostSuffixes ?? [],
    log,
    ...timers,
    onConfig(config) {
      const next = providerConfig(config)
      // 先换 Key 再换路由：新路由上线时就能取到对应的 Key。
      const previous = apiKey
      apiKey = config.gateway.apiKey
      try { provider.replaceConfig(next) }
      catch (error) { apiKey = previous; throw error }
      currentConfig = config
      const warningsKey = (config.warnings ?? []).join('\n')
      if (warningsKey && warningsKey !== lastWarningsKey) {
        for (const warning of config.warnings) log.warn?.(`tokenworks-bootstrap: ${warning}`)
      }
      lastWarningsKey = warningsKey
      // Key 和路由已经换上：后面这些出错不能让这次应用算失败，否则刷新器以为没有配置，退出登录时就不会撤下 Key。
      try {
        notify()
        const previousDefault = lastDefault
        lastDefault = config.defaultModel
        if (lastDefault !== previousDefault) store.save?.(lastDefault)
        ensureDefaultModel(defaults?.(), options.routeId, config, previousDefault)?.catch(error => log.warn?.(`tokenworks-bootstrap: 设置默认模型失败：${error?.message ?? error}`))
      } catch (error) { log.warn?.(`tokenworks-bootstrap: 配置已应用，后续处理出错：${error?.message ?? error}`) }
    },
    // 取不到配置（校外、未开通、Key 停用）时也要有默认模型，发消息才会得到上面这些原因的说明。
    onIssue() { preset(); notify() },
    onClear() {
      provider.replaceConfig(EMPTY_PROVIDER_CONFIG)
      apiKey = null
      currentConfig = null
      lastWarningsKey = ''
      notify()
    },
  })
  return {
    refresher, snapshot,
    // 界面读快照时顺带调用：未注册、Key 停用的用户处理完回来，不必等退避重试。
    // 默认模型的服务可能晚于本插件就绪，这里也补一次预设；已有默认时什么都不做。
    nudge: () => { preset(); return refresher.nudge() },
    // 默认模型服务就绪时调用：此前到达的配置或预设可能因服务还没起来而落空（202 上仍有一例 has no provider）。
    syncDefault() {
      if (!currentConfig) { preset(); return }
      try { ensureDefaultModel(defaults?.(), options.routeId, currentConfig, lastDefault)?.catch(error => log.warn?.(`tokenworks-bootstrap: 设置默认模型失败：${error?.message ?? error}`)) }
      catch (error) { log.warn?.(`tokenworks-bootstrap: 设置默认模型失败：${error?.message ?? error}`) }
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    setContext(modelID, value) {
      if (preferencesError) throw new ModelPreferenceError(preferencesError)
      if (!currentConfig || !rows().some(row => row.id === modelID)) throw new ModelPreferenceError('模型当前不可用 / Model unavailable')
      validateContext(rows().find(row => row.id === modelID), value)
      const previous = overrides
      overrides = Object.fromEntries(Object.entries(overrides).filter(([id]) => id !== modelID))
      if (value !== null) Object.defineProperty(overrides, modelID, { value, enumerable: true, configurable: true, writable: true })
      try {
        provider.replaceConfig(providerConfig(currentConfig))
        preferences.save?.(overrides)
      } catch (error) {
        overrides = previous
        provider.replaceConfig(providerConfig(currentConfig))
        throw error
      }
      notify()
      return snapshot()
    },
    resolveCredential: route => Promise.resolve(route === options.routeId && apiKey ? { value: apiKey } : undefined),
    // 网关报 Key 无效（401）后的恢复：强制新拉一次配置，只返回 Key 是否换掉了（不返回 Key 本身）与刷新器状态供写提示。
    recoverGatewayKey: async () => {
      const before = apiKey
      await refresher.refreshFresh()
      return { changed: Boolean(apiKey && apiKey !== before), refresher }
    },
    // 当前生效的配置（含 imageModels）；撤下时为 null。
    currentConfig: () => currentConfig,
    // 随包插件据此派生网关查询地址；独立方法保留 snapshot 的 wire 格式。
    gatewayInfo: () => currentConfig ? { routeId: options.routeId, baseURL: currentConfig.gateway.baseURL } : null,
  }
}

function defaultModelStore(file, logger) {
  return {
    load() {
      try { const value = JSON.parse(readFileSync(file, 'utf8')).lastDefaultModel; return typeof value === 'string' ? value : null }
      catch { return null }
    },
    save(model) {
      try { writeFileAtomicSync(file, JSON.stringify({ lastDefaultModel: model }) + '\n') }
      catch (error) { logger.warn(`tokenworks-bootstrap: 无法记录默认模型：${error?.message ?? error}`) }
    },
  }
}

// 平台上的 deepseek-flash 不按流式输出工具参数：一次写入的内容太长，参数生成完之前
// 收不到任何数据，超过流式空闲超时就失败。让模型把大文件和大改动拆成几次小的调用。
export const CHUNKED_EDITS_PROMPT = 'Keep each tool call small. Some models on this platform do not stream tool-call arguments, so a call whose arguments take minutes to generate times out and the work is lost. When creating a large file, write a short skeleton first and then add the rest in several append or edit calls of at most about 200 lines each; split large edits the same way, one section per call.'

export async function apply(ctx, config = {}) {
  ctx.inject(['systemPrompt'], (child) => {
    child.systemPrompt.section({ name: 'tokenworks-bootstrap:chunked-edits', order: 175, text: CHUNKED_EDITS_PROMPT })
  })
  const { default: z } = await import('@deepseek-ai/schemastery')
  const schema = z.object({
    enabled: z.boolean().default(false),
    // 与 Claude Desktop 托管键同名同义。
    bootstrapUrl: z.string().default(''),
    bootstrapOidc: z.object({
      issuer: z.string().default(''),
      clientId: z.string().default(''),
      scopes: z.array(String).default(['openid', 'profile', 'email', 'offline_access']),
    }).default({}),
    // eduwork.jsonc 中对应的纯身份登录条目 id；其 oidc 配置必须与 bootstrapOidc 一致。
    profileId: z.string().default(PROFILE_ID),
    routeId: z.string().default('ustc-llm'),
    displayName: z.string().default(''),
    openaiPath: z.string().default('/v1'),
    // 模型 ID → { api?, capabilities: { tools, reasoning, vision }, contextWindow, maxOutputTokens, reasoningEfforts?, compat? }
    modelCatalog: z.dict(z.any()).default({}),
    allowInsecureDevelopment: z.boolean().default(false),
    // 学校下发的网关地址必须落在这些域名（或其子域名）内；空数组不限。
    gatewayHostSuffixes: z.array(String).default([GATEWAY_HOST_SUFFIX]),
    // 校园网检测地址（nginx 按来源 IP 返回 {"campus":0|1}）；空字符串关闭。学校地址都在 edition/shared/campus.mjs，
    // 界面 src/client.ts 也从那里引用（打包时内联）。
    campusCheckUrl: z.string().default(CAMPUS_CHECK_URL),
    // 错误上报地址（ai-bootstrap 的 /report）；空字符串关闭整个功能，界面也不显示开关。
    reportUrl: z.string().default(`${AI_API_URL}/report`),
    // 额度用量地址（ai-bootstrap 的 /usage，代查平台快照）；tokenworks-usage 经 fetchUsage() 使用。
    usageUrl: z.string().default(`${AI_API_URL}/usage`),
    // 学校模型「正常 / 拥塞」（ai-bootstrap 的 /model-status，转发平台首页状态，不用登录）；
    // tokenworks-models 在模型菜单与「设置 → 模型」里显示。空字符串关闭。
    modelStatusUrl: z.string().default(`${AI_API_URL}/model-status`),
    // 额度重置地址（ai-bootstrap 的 /quota-reset，GET {url}/status 查按钮状态，POST {url} 重置）；
    // tokenworks-usage 经 fetchQuotaResetStatus()、requestQuotaReset() 使用。空字符串关闭。
    quotaResetUrl: z.string().default(`${AI_API_URL}/quota-reset`),
    // 失败排查地址（ai-bootstrap 的 /failure）：用户确认后提交一轮失败的运行；tokenworks-failure-report 经 submitFailure() 使用。空字符串关闭。
    failureUrl: z.string().default(`${AI_API_URL}/failure`),
    // 与 Claude Desktop 的 deploymentMode 同义：any 时登录页可选「使用个人模型」（不登录，用自己配置的模型服务）；
    // school 时只能登录学校（Claude 的 1p）。
    deploymentMode: z.union(DEPLOYMENT_MODES).default('any'),
  })
  const options = schema(config)
  if (!options.enabled) return
  validate(options)

  let runtime
  const home = process.env.DSH_HOME || homedir()
  const personal = createPersonalMode({
    mode: options.deploymentMode,
    store: personalModeStore(join(home, 'tokenworks-personal.json'), ctx.logger),
    adopt: () => adoptPersonalDefault(ctx.get('agentDefaultModel'), ctx.get('llm'), options.routeId),
    current: () => personalDefaultModel(ctx.get('agentDefaultModel'), options.routeId),
    log: ctx.logger,
  })
  const probe = createCampusProbe({ url: options.campusCheckUrl })
  // 每个会话最近一次失败的请求，「提交给学校排查」用（failedRequest）。
  const failedRequests = createFailedRequestStore()
  let keyRefreshAt = 0
  const provider = await createGatewayRoute(ctx, {
    routeId: options.routeId,
    resolveCredential: route => runtime.resolveCredential(route),
    // 「配置尚未获取」时按取配置的状态说明原因（未登录、正在获取、取不到及其错误码等）。
    notReadyMessage: () => notReadyMessage(runtime?.refresher, { personal: personal.active() }),
    // 内层：失败请求捕获（带当前模型协议 api）、图片超限转成移出旧图重试、Responses 瞬时错误归类与平台超时上报。外层：平台状态码报错补中文说明，网络类失败且确认在校外时提示连接 iWAN。
    wrapAdapter: (adapter, LlmError, { resolveApi } = {}) => withCampusHint(withGatewayFailures(withRequestCapture(adapter, failedRequests, { resolveApi }), {
      LlmError,
      // 网络状况取失败这一刻的（探测一次校园网），不是请求开始时的。
      onTimeout: (kind, provider, model, detail) => void probe.check().catch(() => 'unknown').then(network => runtime?.reporting?.note({
        type: kind === 'idle' ? 'llm-timeout' : 'llm-request-timeout', reason: `${provider}/${model}`, detail: { ...detail, network },
      })).catch(() => {}),
    }), {
      probe,
      LlmError,
      // 非对话直连（不经 agent/request-error 的辅助请求）收到网关 401 时后台拉一次配置，一分钟内至多一次。
      // 对话请求的重试由 key-retry.js 走 refreshFresh（不受这里的 60 秒冷却限制，且不复用这里的在飞请求）。
      onKeyInvalid: () => {
        if (Date.now() - keyRefreshAt < 60_000) return
        keyRefreshAt = Date.now()
        void Promise.resolve(runtime?.refresher?.refresh()).catch(() => {})
      },
    }),
  })
  // 同时写到标准输出，进入外壳的 tokenworks-host.log：登录与配置是最常出问题的环节，用户反馈时要能看到。
  // 这些消息只含状态、HTTP 状态码与错误码，不含响应正文与 Key。
  const log = { info: msg => { ctx.logger.info(msg); console.log(msg) }, warn: msg => { ctx.logger.warn(msg); console.warn(msg) } }
  if (removedCertificates > 0) log.info(`tokenworks-bootstrap: 忽略了 ${removedCertificates} 张找不到上级的系统中间证书`)
  runtime = createRuntime({
    provider,
    options,
    log,
    defaults: () => ctx.get('agentDefaultModel'),
    preferences: modelPreferenceStore(join(home, 'tokenworks-models.json')),
    store: defaultModelStore(join(home, 'tokenworks-bootstrap.json'), ctx.logger),
    fetchDocument: ({ signal } = {}) => ctx.oidcAccounts.authorizedFetch(options.profileId, options.bootstrapUrl, {
      headers: { accept: 'application/json', ...productHeaders() },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
    }),
    // 服务端拒绝本机令牌：退出登录，界面随账户状态回到登录页。
    onUnauthorized: () => ctx.oidcAccounts.logout(options.profileId),
  })

  if (options.reportUrl) runtime.reporting = createReporter(ctx, options)
  // 带登录令牌请求额度快照；令牌由 dsh-oidc 持有，调用方拿不到令牌本身。
  if (options.usageUrl) {
    runtime.fetchUsage = ({ signal } = {}) => ctx.oidcAccounts.authorizedFetch(options.profileId, options.usageUrl,
      { headers: { accept: 'application/json', ...productHeaders() }, cache: 'no-store', signal })
  }
  // 只在用学校模型时拉取：未登录、配置没到或用个人模型时不发请求。
  if (options.modelStatusUrl) {
    runtime.modelStatus = createModelStatus({ url: options.modelStatusUrl, headers: productHeaders(), log,
      enabled: () => runtime.currentConfig() !== null && !personal.status().active })
  }
  if (options.quotaResetUrl) {
    runtime.fetchQuotaResetStatus = ({ signal } = {}) => ctx.oidcAccounts.authorizedFetch(options.profileId, `${options.quotaResetUrl}/status`,
      { headers: { accept: 'application/json', ...productHeaders() }, cache: 'no-store', signal })
    // 学工号由服务端从令牌取，请求不带正文；Idempotency-Key 让重发同一次点击时不重复扣券。
    runtime.requestQuotaReset = ({ signal, idempotencyKey } = {}) => ctx.oidcAccounts.authorizedFetch(options.profileId, options.quotaResetUrl,
      { method: 'POST', headers: { accept: 'application/json', 'idempotency-key': idempotencyKey, ...productHeaders() }, cache: 'no-store', signal })
  }

  // 只带登录令牌发送，不匿名回退：服务端只收已登录用户的失败记录。
  if (options.failureUrl) {
    runtime.failedRequest = sessionId => failedRequests.get(sessionId)
    runtime.submitFailure = (body, { signal } = {}) => ctx.oidcAccounts.authorizedFetch(options.profileId, options.failureUrl,
      { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', ...productHeaders() }, cache: 'no-store', body, signal })
  }

  runtime.personal = personal
  // 换账号：本机数据不按账号分开，换了人就提示一次，并让微信、邮件插件清掉原账号的绑定（见 account-switch.js）。
  runtime.accountSwitch = createAccountSwitch({
    store: accountSwitchStore(join(home, 'tokenworks-account.json'), ctx.logger),
    identify: () => accountSubject(ctx.oidcAccounts, options.profileId, `${options.bootstrapOidc.issuer.replace(/\/+$/, '')}/userinfo`),
    onSwitch: () => notifyAccountSwitch(ctx, options.profileId),
    log,
  })
  leavePersonalOnSchoolConfig(runtime, personal, log)

  ctx.provide('tokenworksBootstrap', runtime)
  await registerAccountRemote(ctx, log)

  // 生图模型：核心 media-openai 提供运行时生图服务时注册，每次拉取配置后按新结果同步，撤下配置时一并撤下。
  ctx.inject(['mediaImageProviders'], child => {
    const sync = createImageProviderSync(child.mediaImageProviders, {
      resolveApiKey: async () => (await runtime.resolveCredential(options.routeId))?.value, log })
    const update = () => sync.update(runtime.currentConfig())
    const unsubscribe = runtime.subscribe(update)
    update()
    child.effect(() => () => { unsubscribe(); sync.dispose() }, 'tokenworks-bootstrap: image models')
  })

  // 不等配置：启动后马上有默认模型，配置还在路上时发的消息也能得到学校路由的说明。
  // 保存默认模型要经配置编辑器，它比默认模型服务晚起来时保存会悄悄落空（11-15 线上 9 次 has no provider，
  // 全是新会话的头一两轮），所以两个都在时才补，任一个重新加载后也再补一次。
  ctx.inject(['agentDefaultModel', 'configEditor'], () => runtime.syncDefault())

  // 排在重试插件之前：工具参数 JSON 不完整的失败每步只重试一次；网关 401 换到新 Key 才重发一次。
  ctx.on('agent/request-error', malformedRetryOnce(), { prepend: true })
  ctx.on('agent/request-error', gatewayKeyRetryOnce({ recover: () => runtime.recoverGatewayKey() }), { prepend: true })

  // 登录后核对账号是否换了人；UserInfo 一时取不到就隔半分钟再试，最多三次，期间退出登录则作罢。
  let accountRetry
  const verifyAccount = (connected, attempt = 0) => {
    clearTimeout(accountRetry)
    if (!connected) return
    void runtime.accountSwitch.check().then(known => {
      if (!known && attempt < 3) accountRetry = setTimeout(() => verifyAccount(true, attempt + 1), 30_000)
    })
  }
  const shouldReset = createAccountEventFilter()
  ctx.on('oidc/accounts-changed', event => {
    if (event?.profileID !== options.profileId) return
    // 启动后第一次读到“已登录”不是换号：配置已用当前登录拉好时不撤下重拉。
    if (shouldReset(event, runtime.refresher)) {
      // 登录、退出、换账号：上一个人失败的请求不留给下一个人提交。
      failedRequests.clear()
      void runtime.refresher.accountChanged()
    }
    verifyAccount(event.state === 'connected')
  })
  ctx.effect(() => () => clearTimeout(accountRetry), 'tokenworks-bootstrap: account check')
  ctx.effect(() => () => runtime.refresher.stop(), 'tokenworks-bootstrap: refresh loop')
  if (runtime.reporting) {
    runtime.reporting.start()
    ctx.effect(() => () => runtime.reporting.stop(), 'tokenworks-bootstrap: error reports')
  }
  void runtime.refresher.refresh()
}

/**
 * 界面用的远程服务 tokenworksAccount（错误上报开关、换账号提示、个人模型，见 account-remote.js）。
 * 加载失败只记警告，登录、取配置照常：界面读不到这几项时不显示开关和换账号提示，登录页照常出现（client.js 的 apply）。
 */
export async function registerAccountRemote(ctx, log = {}, load = () => import('./account-remote.js')) {
  try { ctx.plugin((await load()).default) }
  catch (error) { log.warn?.(`tokenworks-bootstrap: 账号远程服务没有挂上：${error?.code ?? error?.name ?? 'error'}`) }
}

/** 取到学校配置就是已登录学校：退出个人模型，下次退出登录回到登录页。默认模型由 ensureDefaultModel 换回学校。 */
export function leavePersonalOnSchoolConfig(runtime, personal, log = {}) {
  return runtime.subscribe(() => {
    if (!runtime.currentConfig() || !personal.active()) return
    try { personal.set(false) } catch (error) { log.warn?.(`tokenworks-bootstrap: 无法退出个人模型：${error?.message ?? error}`) }
  })
}

// 数据目录布局见 EduWork desktop-paths.mjs：日志在 DSH_HOME 旁的 logs；更新器记录在程序数据目录的 state/updates
// （Windows 为 <安装目录>/data/state，macOS、Linux 为 <数据目录>/data/state）。两处都看，不存在就跳过。
// DSH 新底座（0.2.201 起）由外壳传入 Electron 日志目录：崩溃报告和外壳写的 campus-diagnostics、campus-updates 都在这里，
// 应用版本取外壳设的产品标识（TokenWorks/<版本>）。
export function updaterCacheDirName(env = process.env) {
  if (env.TOKENWORKS_APP_ID === 'cn.edu.ustc.tokenworks.nightly') return 'tokenworks-desktop-nightly-updater'
  if (env.TOKENWORKS_APP_ID === 'cn.edu.ustc.tokenworks.dev') return 'tokenworks-desktop-dev-updater'
  return 'tokenworks-desktop-updater'
}

function createReporter(ctx, options) {
  const home = process.env.DSH_HOME || homedir()
  const desktopLogs = process.env.TOKENWORKS_DESKTOP_LOG_DIR
  const logsDir = desktopLogs
    || (process.env.DSH_DESKTOP_DIAGNOSTIC_FILE ? dirname(process.env.DSH_DESKTOP_DIAGNOSTIC_FILE) : resolve(home, '..', 'logs'))
  const traceFiles = [resolve(home, '../../state/updates'), resolve(home, '../data/state/updates')]
    .flatMap(directory => [join(directory, 'update-trace.jsonl.1'), join(directory, 'update-trace.jsonl')])
  const journal = name => desktopLogs ? [join(desktopLogs, name, 'operations.previous.jsonl'), join(desktopLogs, name, 'operations.jsonl')] : []
  const appVersion = productVersion()
  const request = () => ({ method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000) })
  return new ErrorReporter({
    stateFile: join(home, 'tokenworks-report.json'), logsDir, traceFiles,
    diagnosticFiles: journal('campus-diagnostics'), updateFiles: journal('campus-updates'), appVersion,
    // Windows 安装程序的失败报告（名字来自 electron-builder 的 updaterCacheDirName）。
    installerLogs: process.platform === 'win32' && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, updaterCacheDirName(), 'installer-logs') : undefined,
    log: { warn: msg => ctx.logger.warn(msg) },
    userEntries: async () => userEntryIds(await ctx.get('pluginManager')?.listBundles() ?? [], await bundledPackageNames()),
    bundledPackages: () => bundledPackageNames(),
    // 登录后带令牌（服务端只换成 sub_hash）；未登录或带令牌失败时匿名发送。
    async send(body) {
      try { return await ctx.oidcAccounts.authorizedFetch(options.profileId, options.reportUrl, { ...request(), body }) }
      catch { return await fetch(options.reportUrl, { ...request(), body }) }
    },
  })
}
