import test from 'node:test'
import assert from 'node:assert/strict'
import { readBootstrapConfig, withCapabilities, nextFetchAt, BootstrapConfigError, RESPONSES_COMPAT_KEYS } from '../lib/bootstrap-config.js'

const KEY = 'replace-with-synthetic-gateway-key'

// 形状取自 ai-bootstrap 实际下发的文档，取值均为合成数据。
const sample = () => ({
  inferenceProvider: 'gateway',
  inferenceCredentialKind: 'static',
  inferenceGatewayBaseUrl: 'https://gateway.example.edu/',
  inferenceGatewayApiKey: KEY,
  inferenceGatewayAuthScheme: 'bearer',
  inferenceModels: [{ name: 'model-a', labelOverride: 'Model A' }, 'model-b'],
  expiresAt: 1790000000,
  disableNonessentialTelemetry: true,
  disableEssentialTelemetry: true,
  coworkTabEnabled: true,
  isClaudeCodeForDesktopEnabled: false,
  managedMcpServers: [],
})

test('读取 v1 子集：网关、模型、到期时间与遥测', () => {
  const none = { description: null, details: null, badge: null, contextWindow: null, maxOutputTokens: null, api: null, compat: null, capabilities: null, reasoningEfforts: null, defaultReasoningEffort: null }
  const config = readBootstrapConfig(sample())
  assert.deepEqual(config.gateway, { baseURL: 'https://gateway.example.edu', apiKey: KEY, authScheme: 'bearer', headers: {} })
  assert.deepEqual(config.models, [{ id: 'model-a', label: 'Model A', ...none }, { id: 'model-b', label: 'model-b', ...none }])
  assert.equal(config.defaultModel, 'model-a')
  assert.equal(config.responsesPath, null)
  assert.deepEqual(config.warnings, [])
  assert.equal(config.refreshAt, 1790000000 * 1000)
  assert.equal(config.recheckMinutes, 10)
  assert.equal(config.telemetryDisabled, true)
})

test('Claude 专属键只记录键名并忽略', () => {
  assert.deepEqual(readBootstrapConfig(sample()).ignoredKeys, ['coworkTabEnabled', 'isClaudeCodeForDesktopEnabled', 'managedMcpServers'])
})

test('expiresAt 同时接受秒与毫秒', () => {
  assert.equal(readBootstrapConfig({ ...sample(), expiresAt: 1790000000123 }).refreshAt, 1790000000123)
  assert.equal(readBootstrapConfig({ ...sample(), expiresAt: undefined }).refreshAt, null)
})

test('v1 只接受 gateway 与 static 凭证', () => {
  assert.throws(() => readBootstrapConfig({ ...sample(), inferenceProvider: 'bedrock' }), BootstrapConfigError)
  assert.throws(() => readBootstrapConfig({ ...sample(), inferenceCredentialKind: 'helper-script' }), BootstrapConfigError)
  assert.equal(readBootstrapConfig({ ...sample(), inferenceCredentialKind: undefined }).gateway.apiKey, KEY)
})

test('网关地址必须是 HTTPS，开发模式可放行 HTTP', () => {
  const insecure = { ...sample(), inferenceGatewayBaseUrl: 'http://127.0.0.1:4000' }
  assert.throws(() => readBootstrapConfig(insecure), BootstrapConfigError)
  assert.equal(readBootstrapConfig(insecure, { allowInsecure: true }).gateway.baseURL, 'http://127.0.0.1:4000')
})

test('自定义请求头不得覆盖凭证头', () => {
  assert.throws(() => readBootstrapConfig({ ...sample(), inferenceCustomHeaders: { Authorization: 'x' } }), /authorization/)
  assert.deepEqual(readBootstrapConfig({ ...sample(), inferenceCustomHeaders: { 'X-Tenant': 'ustc' } }).gateway.headers, { 'X-Tenant': 'ustc' })
})

test('错误信息不泄露 Key 取值', () => {
  for (const broken of [{ inferenceModels: [] }, { inferenceGatewayAuthScheme: 'basic' }, { inferenceGatewayBaseUrl: 'ftp://x' }]) {
    try { readBootstrapConfig({ ...sample(), ...broken }); assert.fail('expected rejection') }
    catch (error) { assert.ok(error instanceof BootstrapConfigError); assert.ok(!error.message.includes(KEY)) }
  }
})

test('能力来自模型目录，未登记的模型按纯文本处理', () => {
  const [a, b] = withCapabilities(readBootstrapConfig(sample()).models, {
    'model-a': { capabilities: { tools: true, reasoning: true }, contextWindow: 131072, maxOutputTokens: 32768 },
  })
  assert.deepEqual(a.capabilities, { tools: true, reasoning: true, vision: false })
  assert.equal(a.contextWindow, 131072)
  assert.equal(b.catalogued, false)
  assert.deepEqual(b.capabilities, { tools: false, reasoning: false, vision: false })
})

test('重拉时间取 expiresAt 与重检间隔中较早者', () => {
  const config = readBootstrapConfig({ ...sample(), expiresAt: 2_000 })
  assert.equal(nextFetchAt(config, 0), 600_000)
  assert.equal(nextFetchAt({ ...config, refreshAt: 60_000 }, 0), 60_000)
})

test('isFamilyDefault picks the default model, else the first', () => {
  const base = { inferenceProvider: 'gateway', inferenceGatewayBaseUrl: 'https://gw.example.edu', inferenceGatewayApiKey: 'k' }
  assert.equal(readBootstrapConfig({ ...base, inferenceModels: ['a', { name: 'b', isFamilyDefault: true }] }).defaultModel, 'b')
  assert.equal(readBootstrapConfig({ ...base, inferenceModels: ['a', 'b'] }).defaultModel, 'a')
})

test('上下文长度按下发：contextWindow 优先，supports1m 视为 100 万，下发值覆盖模型目录', () => {
  const base = { inferenceProvider: 'gateway', inferenceGatewayBaseUrl: 'https://llm.example.edu.cn', inferenceGatewayApiKey: 'k' }
  const config = readBootstrapConfig({ ...base, inferenceModels: [
    { name: 'a', contextWindow: 262144, maxOutputTokens: 32768 }, { name: 'b', supports1m: true }, 'c'] })
  assert.deepEqual(config.models.map(m => [m.contextWindow, m.maxOutputTokens]), [[262144, 32768], [1000000, null], [null, null]])
  const merged = withCapabilities(config.models, { b: { contextWindow: 128000 }, c: { contextWindow: 128000 } })
  assert.deepEqual(merged.map(m => m.contextWindow), [262144, 1000000, 128000])
  assert.throws(() => readBootstrapConfig({ ...base, inferenceModels: [{ name: 'x', contextWindow: '1M' }] }))
})

test('bootstrap 下发的能力与思考强度逐字段优先于模型目录', () => {
  const doc = sample()
  doc.inferenceModels = [
    { name: 'model-a', capabilities: { vision: true }, reasoningEfforts: { off: null, high: 'high' }, defaultReasoningEffort: 'high' },
    { name: 'model-b', capabilities: { reasoning: true } },
  ]
  const [a, b] = withCapabilities(readBootstrapConfig(doc).models, {
    'model-a': { capabilities: { tools: true, reasoning: true }, reasoningEfforts: { low: 'low' }, defaultReasoningEffort: 'low' },
    'model-b': { reasoningEfforts: { low: 'low', medium: 'medium' }, defaultReasoningEffort: 'medium' },
  })
  assert.deepEqual(a.capabilities, { tools: true, reasoning: true, vision: true })
  assert.deepEqual(a.reasoningEfforts, { off: null, high: 'high' })
  assert.equal(a.defaultReasoningEffort, 'high')
  assert.deepEqual(b.capabilities, { tools: false, reasoning: true, vision: false })
  assert.deepEqual(b.reasoningEfforts, { low: 'low', medium: 'medium' })
  assert.equal(b.defaultReasoningEffort, 'medium')
  assert.equal(b.catalogued, true)
})

test('下发的能力字段写错时拒收整份配置', () => {
  for (const extra of [
    { capabilities: { vision: 'yes' } }, { capabilities: { audio: true } },
    { reasoningEfforts: {} }, { reasoningEfforts: { turbo: 'turbo' } }, { reasoningEfforts: { high: null } },
    { defaultReasoningEffort: 'high' }, { reasoningEfforts: { low: 'low' }, defaultReasoningEffort: 'high' },
  ]) {
    const doc = sample()
    doc.inferenceModels = [{ name: 'model-a', ...extra }]
    assert.throws(() => readBootstrapConfig(doc), BootstrapConfigError)
  }
})

test('组织公告横幅：只取文字和 https 链接，写坏了按没有处理', () => {
  const banner = value => readBootstrapConfig({ ...sample(), banner: value }).banner
  assert.equal(readBootstrapConfig(sample()).banner, null)
  assert.deepEqual(banner({ enabled: true, text: ' 公告 ', linkUrl: 'https://x.edu.cn/a', backgroundColor: '#92400e', textColor: 'red' }), { text: '公告', url: 'https://x.edu.cn/a', background: '#92400e', color: null })
  assert.deepEqual(banner({ enabled: true, text: '公告', linkUrl: 'http://x.edu.cn' }), { text: '公告', url: null, background: null, color: null })
  assert.deepEqual(banner({ enabled: true, text: '公告', linkUrl: 'javascript:alert(1)' }), { text: '公告', url: null, background: null, color: null })
  assert.equal(banner({ enabled: false, text: '公告' }), null)
  assert.equal(banner({ enabled: true, text: '' }), null)
  assert.equal(banner('公告'), null)
  assert.equal(readBootstrapConfig({ ...sample(), banner: {} }).ignoredKeys.includes('banner'), false)
})

test('imageModels：只取 /images/generations 端点，坏条目只丢该条，不影响对话模型', () => {
  const config = readBootstrapConfig({ ...sample(), imageModels: [
    { name: 'qwen-image-2.1', endpoint: '/v1/images/generations', labelOverride: 'Qwen Image', sizes: ['1024x1024', '1024x1024', '9x9', 'big'], extra: true },
    { name: 'plain', endpoint: '/v1/images/generations' },
    { name: 'chat', endpoint: '/v1/chat/completions' },
    { name: 'escape', endpoint: '/v1/../images/generations' },
    { name: 'qwen-image-2.1', endpoint: '/v1/images/generations' },
    { endpoint: '/v1/images/generations' }, 'bare',
  ] })
  assert.deepEqual(config.imageModels, [
    { name: 'qwen-image-2.1', endpoint: '/v1/images/generations', label: 'Qwen Image', sizes: ['1024x1024'] },
    { name: 'plain', endpoint: '/v1/images/generations', label: 'plain', sizes: [] },
  ])
  assert.deepEqual(config.models.map(model => model.id), ['model-a', 'model-b'], '生图模型不进对话模型列表')
  assert.equal(config.defaultModel, 'model-a')
  assert.equal(config.ignoredKeys.includes('imageModels'), false)
  assert.deepEqual(readBootstrapConfig(sample()).imageModels, [])
  assert.deepEqual(readBootstrapConfig({ ...sample(), imageModels: {} }).imageModels, [])
})

test('imageModels：editEndpoint 与生成端点同前缀才开改图，写坏的只丢编辑、照常生图', () => {
  const gen = '/v1/images/generations'
  const config = readBootstrapConfig({ ...sample(), imageModels: [
    { name: 'edit', endpoint: gen, editEndpoint: '/v1/images/edits' },
    { name: 'edit3', endpoint: gen, editEndpoint: '/v1/images/edits', editMaxImages: 3 },
    { name: 'bad-count', endpoint: gen, editEndpoint: '/v1/images/edits', editMaxImages: 17 },
    { name: 'other-prefix', endpoint: gen, editEndpoint: '/v2/images/edits' },
    { name: 'escape', endpoint: gen, editEndpoint: '/v1/../images/edits' },
    { name: 'not-edits', endpoint: gen, editEndpoint: '/v1/images/generations' },
    { name: 'count-only', endpoint: gen, editMaxImages: 2 },
  ] })
  const row = name => config.imageModels.find(model => model.name === name)
  assert.deepEqual(row('edit'), { name: 'edit', endpoint: gen, label: 'edit', sizes: [], editEndpoint: '/v1/images/edits', editMaxImages: 1 })
  assert.equal(row('edit3').editMaxImages, 3)
  assert.equal(row('bad-count').editMaxImages, 1, '张数写坏时按 1 张')
  for (const name of ['other-prefix', 'escape', 'not-edits', 'count-only']) {
    assert.equal(row(name).endpoint, gen, `${name} 照常生图`)
    assert.equal('editEndpoint' in row(name), false, `${name} 不开改图`)
    assert.equal('editMaxImages' in row(name), false)
  }
})

test('限定了网关域名时只接受该域名及其子域名；开发模式不限', () => {
  const at = url => ({ ...sample(), inferenceGatewayBaseUrl: url })
  const only = { hostSuffixes: ['.ustc.edu.cn'] }
  assert.equal(readBootstrapConfig(at('https://api.llm.ustc.edu.cn'), only).gateway.baseURL, 'https://api.llm.ustc.edu.cn')
  assert.equal(readBootstrapConfig(at('https://USTC.edu.cn/v1/'), only).gateway.baseURL, 'https://ustc.edu.cn/v1')
  for (const url of ['https://gateway.example.edu', 'https://evilustc.edu.cn', 'https://ustc.edu.cn.evil.example', 'https://202.38.64.1']) {
    assert.throws(() => readBootstrapConfig(at(url), only), error => error instanceof BootstrapConfigError && error.key === 'inferenceGatewayBaseUrl' && /不在允许的域名内/.test(error.message), url)
  }
  // 不带点的写法同样按整段域名比较。
  assert.throws(() => readBootstrapConfig(at('https://evilustc.edu.cn'), { hostSuffixes: ['ustc.edu.cn'] }), BootstrapConfigError)
  // 没限定（默认）和开发模式：照旧。
  assert.equal(readBootstrapConfig(at('https://gateway.example.edu')).gateway.baseURL, 'https://gateway.example.edu')
  assert.equal(readBootstrapConfig(at('http://127.0.0.1:4000'), { ...only, allowInsecure: true }).gateway.baseURL, 'http://127.0.0.1:4000')
})

test('Responses API 与未知 api 前向兼容降级：跳过单条并记录 warnings，defaultModel 自动回退，全空时拒收', () => {
  const doc = {
    ...sample(),
    inferenceModels: [
      { name: 'future-realtime', api: 'openai-realtime', isFamilyDefault: true, capabilities: { audio: true } },
      { name: 'bad-type-api', api: 42 },
      { name: 'resp-model', api: 'openai-responses' },
      { name: 'chat-model', api: 'openai-completions' },
    ],
  }
  const config = readBootstrapConfig(doc)
  assert.deepEqual(config.models.map(m => [m.id, m.api]), [
    ['resp-model', 'openai-responses'],
    ['chat-model', 'openai-completions'],
  ])
  assert.equal(config.defaultModel, 'resp-model', '被跳过的默认模型自动回退到剩余有效模型的首项')
  assert.equal(config.warnings.length, 2)
  assert.ok(config.warnings.some(w => w.includes('future-realtime')))
  assert.ok(config.warnings.some(w => w.includes('bad-type-api')))
  assert.ok(config.warnings.every(w => !w.includes(KEY)))

  // 若剩余有效模型里还有 isFamilyDefault，优先选剩余的默认项
  const fallbackDefault = readBootstrapConfig({
    ...sample(),
    inferenceModels: [
      { name: 'future-1', api: 'openai-v9', isFamilyDefault: true },
      { name: 'first-valid', api: 'openai-responses' },
      { name: 'second-default', api: 'openai-responses', isFamilyDefault: true },
    ],
  })
  assert.equal(fallbackDefault.defaultModel, 'second-default')

  // 全部被过滤后剩余 0 个有效模型，抛 BootstrapConfigError('inferenceModels', ...)
  assert.throws(
    () => readBootstrapConfig({ ...sample(), inferenceModels: [{ name: 'only-future', api: 'anthropic-messages' }] }),
    error => error instanceof BootstrapConfigError && error.key === 'inferenceModels',
  )
})

test('compat 白名单校验与前向兼容降级：剥离未知/非法字段并守卫工具更新前置条件', () => {
  assert.equal(RESPONSES_COMPAT_KEYS.includes('supportsMidConvoEffort'), false, '严禁包含 supportsMidConvoEffort')
  const fullResponsesCompat = {
    supportsDeveloperRole: true,
    supportsMaxOutputTokens: true,
    supportsStrictMode: false,
    supportsLongCacheRetention: true,
    supportsMidConvoSystemMessages: true,
    supportsToolSearch: true,
    supportsAdditionalTools: true,
    omitReasoningWhenOff: true,
    supportsReasoningSummary: false,
    supportsEncryptedReasoning: true,
    sendPromptCacheKey: true,
  }
  const full = readBootstrapConfig({
    ...sample(),
    inferenceModels: [{ name: 'resp-full', api: 'openai-responses', compat: fullResponsesCompat }],
  })
  assert.deepEqual(full.models[0].compat, fullResponsesCompat)
  assert.deepEqual(full.warnings, [])

  // 未知字段、supportsMidConvoEffort、Chat 专属字段、类型错误全部静默剥离并记 warnings，绝不抛错
  const degraded = readBootstrapConfig({
    ...sample(),
    inferenceModels: [
      {
        name: 'resp-degraded',
        api: 'openai-responses',
        compat: {
          supportsDeveloperRole: false,
          supportsMidConvoEffort: true,
          thinkingFormat: 'deepseek',
          futureSwitch: true,
          sendPromptCacheKey: 'yes',
        },
      },
      {
        name: 'resp-missing-midconvo',
        api: 'openai-responses',
        compat: {
          supportsToolSearch: true,
          supportsAdditionalTools: true,
          supportsDeveloperRole: true,
        },
      },
      {
        name: 'resp-disabled-tool-search',
        api: 'openai-responses',
        compat: { supportsToolSearch: false },
      },
      {
        name: 'chat-degraded',
        compat: {
          thinkingFormat: 'openai',
          maxTokensField: 'max_completion_tokens',
          supportsReasoningEffort: false,
          supportsToolSearch: true,
          maxTokensFieldBad: true,
        },
      },
      {
        name: 'chat-bad-enum',
        compat: { thinkingFormat: 'not-real', maxTokensField: 'bad', supportsStore: 'no' },
      },
      { name: 'bad-compat-type', compat: 'not-object' },
    ],
  })
  const byId = id => degraded.models.find(m => m.id === id)
  assert.deepEqual(byId('resp-degraded').compat, { supportsDeveloperRole: false })
  assert.deepEqual(byId('resp-missing-midconvo').compat, { supportsDeveloperRole: true })
  assert.deepEqual(byId('resp-disabled-tool-search').compat, { supportsToolSearch: false })
  assert.deepEqual(byId('chat-degraded').compat, {
    thinkingFormat: 'openai',
    maxTokensField: 'max_completion_tokens',
    supportsReasoningEffort: false,
  })
  assert.equal(byId('chat-bad-enum').compat, null)
  assert.equal(byId('bad-compat-type').compat, null)
  assert.ok(degraded.warnings.some(w => w.includes('supportsMidConvoEffort')))
  assert.ok(degraded.warnings.some(w => w.includes('supportsToolSearch')))
  assert.ok(degraded.warnings.some(w => w.includes('supportsAdditionalTools')))
  assert.ok(degraded.warnings.some(w => w.includes('futureSwitch')))
  assert.ok(degraded.warnings.some(w => w.includes('bad-compat-type')))
})

test('withCapabilities：api 优先级与跨协议 modelCatalog 隔离', () => {
  const doc = {
    ...sample(),
    inferenceModels: [
      { name: 'switched-to-responses', api: 'openai-responses' },
      { name: 'switched-to-completions', api: 'openai-completions' },
      { name: 'catalog-responses' },
      { name: 'both-responses', api: 'openai-responses', compat: { supportsDeveloperRole: false, sendPromptCacheKey: true } },
      { name: 'disable-midconvo', api: 'openai-responses', compat: { supportsMidConvoSystemMessages: false } },
    ],
  }
  const catalog = {
    'switched-to-responses': { compat: { thinkingFormat: 'deepseek', supportsReasoningEffort: false } },
    'switched-to-completions': { api: 'openai-responses', compat: { supportsMidConvoSystemMessages: true, supportsToolSearch: true } },
    'catalog-responses': { api: 'openai-responses', compat: { supportsMidConvoSystemMessages: true, supportsToolSearch: true } },
    'both-responses': { api: 'openai-responses', compat: { supportsDeveloperRole: true, supportsLongCacheRetention: true } },
    'disable-midconvo': { api: 'openai-responses', compat: { supportsMidConvoSystemMessages: true, supportsToolSearch: true, supportsAdditionalTools: true } },
  }
  const merged = withCapabilities(readBootstrapConfig(doc).models, catalog)
  const byId = id => merged.find(m => m.id === id)

  assert.equal(byId('switched-to-responses').api, 'openai-responses')
  assert.equal(byId('switched-to-responses').compat, null, '不同协议绝不继承 catalog.compat')

  assert.equal(byId('switched-to-completions').api, 'openai-completions')
  assert.equal(byId('switched-to-completions').compat, null, '服务端显式指定 completions 时不继承 catalog 的 responses compat')

  assert.equal(byId('catalog-responses').api, 'openai-responses')
  assert.deepEqual(byId('catalog-responses').compat, { supportsMidConvoSystemMessages: true, supportsToolSearch: true })

  assert.equal(byId('both-responses').api, 'openai-responses')
  assert.deepEqual(byId('both-responses').compat, { supportsDeveloperRole: false, supportsLongCacheRetention: true, sendPromptCacheKey: true })

  // 服务端关闭 supportsMidConvoSystemMessages 时，从 catalog 继承来的 supportsToolSearch / supportsAdditionalTools 一并清除
  assert.deepEqual(byId('disable-midconvo').compat, { supportsMidConvoSystemMessages: false })
})

test('responsesPath 校验安全相对路径格式且不进入 ignoredKeys', () => {
  const ok = readBootstrapConfig({ ...sample(), responsesPath: '/responses/v1/' })
  assert.equal(ok.responsesPath, '/responses/v1')
  assert.equal(ok.ignoredKeys.includes('responsesPath'), false)
  for (const bad of ['v1', '/v1/../secret', '/v1/./a', '/v1//a', '/v1?a=1', '/v1#x', 'https://evil.example/v1', '', 123]) {
    assert.throws(
      () => readBootstrapConfig({ ...sample(), responsesPath: bad }),
      error => error instanceof BootstrapConfigError && error.key === 'responsesPath',
      String(bad),
    )
  }
})
