import test from 'node:test'
import assert from 'node:assert/strict'
import { readBootstrapConfig } from '../lib/bootstrap-config.js'
import { toProviderConfig, UnsupportedGatewayError, STREAM_IDLE_TIMEOUT_MS } from '../lib/provider-config.js'
import { BootstrapRefresher, RETRY_DELAYS_MS, NUDGE_INTERVAL_MS, retryAfterMs, fetchErrorCode, fetchFailure } from '../lib/refresher.js'
import { createRuntime } from '../lib/index.js'

const KEY_A = 'replace-with-synthetic-key-a'
const KEY_B = 'replace-with-synthetic-key-b'
const T0 = 1_800_000_000_000

const doc = (key = KEY_A, extra = {}) => ({
  inferenceProvider: 'gateway',
  inferenceCredentialKind: 'static',
  inferenceGatewayBaseUrl: 'https://gateway.example.edu',
  inferenceGatewayApiKey: key,
  inferenceModels: [{ name: 'model-a', labelOverride: 'Model A' }, { name: 'model-b' }],
  expiresAt: Math.floor(T0 / 1000) + 3600,
  coworkTabEnabled: true,
  ...extra,
})
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const options = { routeId: 'ustc-llm', displayName: '大模型公共服务平台', openaiPath: '/v1', modelCatalog: {}, allowInsecureDevelopment: false }

function fakeTimers(start = T0) {
  const clock = { now: start, timers: [] }
  return {
    clock,
    timers: {
      now: () => clock.now,
      setTimer: (fn, ms) => { const t = { fn, at: clock.now + ms }; clock.timers.push(t); return t },
      clearTimer: t => { clock.timers = clock.timers.filter(x => x !== t) },
    },
    next: () => clock.timers.reduce((a, b) => (a && a.at <= b.at ? a : b), null),
  }
}

test('provider 配置：补 /v1，能力来自目录，Key 不进入配置', () => {
  const config = readBootstrapConfig(doc())
  const out = toProviderConfig(config, { ...options, modelCatalog: { 'model-a': { capabilities: { reasoning: true, vision: true }, contextWindow: 131072, maxOutputTokens: 16384 } } })
  const route = out.providers['ustc-llm']
  assert.equal(route.baseURL, 'https://gateway.example.edu/v1')
  assert.deepEqual(route.models[0], { id: 'model-a', name: 'Model A', reasoning: true, input: ['text', 'image'], contextWindow: 131072, maxTokens: 16384 })
  assert.deepEqual(route.models[1], { id: 'model-b', name: 'model-b', reasoning: false, input: ['text'] })
  assert.ok(!JSON.stringify(out).includes(KEY_A))
})

test('provider 配置：bootstrap 下发的能力与思考强度进入模型条目', () => {
  const document = doc()
  document.inferenceModels = [{ name: 'model-a', capabilities: { reasoning: true, vision: true }, reasoningEfforts: { off: null, high: 'high' }, defaultReasoningEffort: 'high' }]
  const route = toProviderConfig(readBootstrapConfig(document), options).providers['ustc-llm']
  assert.deepEqual(route.models[0], { id: 'model-a', name: 'model-a', reasoning: true, input: ['text', 'image'], reasoningEfforts: { off: null, high: 'high' }, defaultReasoningEffort: 'high' })
})

test('provider 配置：透传 Responses api、隔离跨协议 compat，并按 responsesPath 覆盖 Responses 模型 baseURL', () => {
  const document = doc(KEY_A, {
    responsesPath: '/responses-v1',
    inferenceModels: [
      { name: 'resp-model', api: 'openai-responses', compat: { supportsMidConvoSystemMessages: true, supportsToolSearch: true, sendPromptCacheKey: true } },
      { name: 'chat-explicit', api: 'openai-completions', compat: { thinkingFormat: 'openai' } },
      { name: 'chat-default' },
    ],
  })
  const catalog = {
    // 旧目录里按 completions 登记了 compat：服务端切成 responses 时绝不能污染
    'resp-model': { compat: { thinkingFormat: 'deepseek', supportsReasoningEffort: false, requiresReasoningContentOnAssistantMessages: true } },
    'chat-default': { compat: { supportsReasoningEffort: false } },
  }
  const route = toProviderConfig(readBootstrapConfig(document), { ...options, modelCatalog: catalog }).providers['ustc-llm']
  assert.equal(route.baseURL, 'https://gateway.example.edu/v1')
  assert.equal(route.models[0].api, 'openai-responses')
  assert.equal(route.models[0].baseURL, 'https://gateway.example.edu/responses-v1')
  assert.deepEqual(route.models[0].compat, { supportsMidConvoSystemMessages: true, supportsToolSearch: true, sendPromptCacheKey: true })
  assert.equal(route.models[1].api, 'openai-completions')
  assert.equal('baseURL' in route.models[1], false)
  assert.deepEqual(route.models[1].compat, { thinkingFormat: 'openai' })
  assert.equal('api' in route.models[2], false)
  assert.equal('baseURL' in route.models[2], false)
  assert.deepEqual(route.models[2].compat, { supportsReasoningEffort: false })

  // responsesPath 与 openaiPath 相同时不冗余写入模型级 baseURL
  const samePathDoc = doc(KEY_A, {
    responsesPath: '/v1',
    inferenceModels: [{ name: 'resp-model', api: 'openai-responses' }],
  })
  const samePathRoute = toProviderConfig(readBootstrapConfig(samePathDoc), options).providers['ustc-llm']
  assert.equal(samePathRoute.models[0].api, 'openai-responses')
  assert.equal('baseURL' in samePathRoute.models[0], false)
})

test('provider 配置：学校网关的流空闲超时短于 DSH 默认的 300 秒', () => {
  const route = toProviderConfig(readBootstrapConfig(doc()), options).providers['ustc-llm']
  assert.equal(route.streamIdleTimeoutMs, STREAM_IDLE_TIMEOUT_MS)
  assert.equal(STREAM_IDLE_TIMEOUT_MS, 300_000)
})

test('provider 配置：次数和退避用 DSH 默认，重试码在默认之外加 MALFORMED_RESPONSE 和 INVALID_TOOL_ARGUMENTS', () => {
  const route = toProviderConfig(readBootstrapConfig(doc()), options).providers['ustc-llm']
  assert.deepEqual(route.retryPolicy, { mode: 'normal', retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'MALFORMED_RESPONSE', 'INVALID_TOOL_ARGUMENTS'] })
})

test('provider 配置：已带 /v1 的地址不重复追加', () => {
  const config = readBootstrapConfig(doc(KEY_A, { inferenceGatewayBaseUrl: 'https://gateway.example.edu/v1' }))
  assert.equal(toProviderConfig(config, options).providers['ustc-llm'].baseURL, 'https://gateway.example.edu/v1')
})

test('provider 配置：v1 不支持的认证方式与自定义请求头明确拒绝', () => {
  assert.throws(() => toProviderConfig(readBootstrapConfig(doc(KEY_A, { inferenceGatewayAuthScheme: 'x-api-key' })), options), UnsupportedGatewayError)
  assert.throws(() => toProviderConfig(readBootstrapConfig(doc(KEY_A, { inferenceCustomHeaders: { 'X-Tenant': 'a' } })), options), UnsupportedGatewayError)
})

function harness(responses, { onUnauthorized, defaults, log } = {}) {
  const t = fakeTimers()
  const replaced = []
  const provider = { replaceConfig: config => replaced.push(config) }
  const queue = [...responses]
  const runtime = createRuntime({ provider, options, timers: t.timers, onUnauthorized, defaults, log, fetchDocument: async () => { const r = queue.shift(); if (r instanceof Error) throw r; return r } })
  return { t, replaced, runtime }
}

test('成功拉取后注册路由，Key 只经 resolveCredential 取得', async () => {
  const { replaced, runtime, t } = harness([json(doc())])
  await runtime.refresher.refresh()
  assert.equal(replaced.length, 1)
  assert.deepEqual(Object.keys(replaced[0].providers), ['ustc-llm'])
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_A })
  assert.equal(await runtime.resolveCredential('other-route'), undefined)
  // expiresAt 在 1 小时后，重检间隔 10 分钟：下次在 10 分钟后。
  assert.equal(t.next().at - T0, 10 * 60_000)
})

test('重拉换 Key 后即时生效，无需重启', async () => {
  const { runtime, t } = harness([json(doc(KEY_A)), json(doc(KEY_B))])
  await runtime.refresher.refresh()
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_B })
})

test('gatewayInfo：配置生效后给出网关信息，未登录或撤下后为 null', async () => {
  const { runtime } = harness([json(doc()), json({ error: 'forbidden' }, 403)])
  assert.equal(runtime.gatewayInfo(), null)
  await runtime.refresher.refresh()
  assert.deepEqual(runtime.gatewayInfo(), { routeId: 'ustc-llm', baseURL: 'https://gateway.example.edu' })
  await runtime.refresher.refresh()
  assert.equal(runtime.gatewayInfo(), null, '路由撤下后不能再把网关信息给随包插件')
})

test('401（服务端不再认本机令牌）撤下路由并退出登录，界面回到登录页', async () => {
  let signedOut = 0
  const { replaced, runtime, t } = harness([json(doc()), json({ error: 'unauthorized' }, 401)], { onUnauthorized: () => { signedOut++ } })
  await runtime.refresher.refresh()
  await runtime.refresher.refresh()
  assert.deepEqual(replaced.at(-1), { providers: {} })
  assert.equal(runtime.refresher.state, 'signed-out')
  assert.equal(signedOut, 1)
  assert.equal(t.next(), null)
})

test('日志：首次可用与 401 各记一次，定期刷新不重复，且不含 Key', async () => {
  const lines = []
  const t = fakeTimers()
  const queue = [json(doc()), json(doc()), json({}, 401)]
  const runtime = createRuntime({ provider: { replaceConfig() {} }, options, timers: t.timers, onUnauthorized() {},
    log: { info: m => lines.push(m), warn: m => lines.push(m) }, fetchDocument: async () => queue.shift() })
  await runtime.refresher.refresh()
  await runtime.refresher.refresh()
  await runtime.refresher.refresh()
  assert.equal(lines.filter(line => line.includes('配置已应用')).length, 1)
  assert.equal(lines.filter(line => line.includes('HTTP 401')).length, 1)
  assert.ok(lines.every(line => !line.includes(KEY_A)))
})

test('日志：前向兼容 warnings 写入日志但不重复刷屏且不含 Key', async () => {
  const lines = []
  const t = fakeTimers()
  const warnDoc = () => doc(KEY_A, {
    inferenceModels: [
      { name: 'future-m', api: 'openai-realtime' },
      { name: 'resp-m', api: 'openai-responses', compat: { supportsMidConvoEffort: true, supportsDeveloperRole: true } },
    ],
  })
  const queue = [json(warnDoc()), json(warnDoc())]
  const runtime = createRuntime({
    provider: { replaceConfig() {} },
    options,
    timers: t.timers,
    onUnauthorized() {},
    log: { info: m => lines.push(m), warn: m => lines.push(m) },
    fetchDocument: async () => queue.shift(),
  })
  await runtime.refresher.refresh()
  await runtime.refresher.refresh()
  assert.equal(lines.filter(line => line.includes('future-m')).length, 1)
  assert.equal(lines.filter(line => line.includes('supportsMidConvoEffort')).length, 1)
  assert.ok(lines.every(line => !line.includes(KEY_A)))
})

test('403 与本机未登录不触发退出登录', async () => {
  let signedOut = 0
  const onUnauthorized = () => { signedOut++ }
  const login = Object.assign(new Error('login'), { code: 'oidc_login_required' })
  for (const response of [json({ error: 'forbidden' }, 403), login]) await harness([response], { onUnauthorized }).runtime.refresher.refresh()
  assert.equal(signedOut, 0)
})

test('退出失效登录本身失败时只记日志，路由照样撤下', async () => {
  const { runtime } = harness([json({}, 401)], { onUnauthorized: () => { throw new Error('offline') } })
  await runtime.refresher.refresh()
  assert.equal(runtime.refresher.state, 'signed-out')
})

test('403（非在校）撤下路由并停止轮询', async () => {
  const { replaced, runtime, t } = harness([json(doc()), json({ error: 'forbidden' }, 403)])
  await runtime.refresher.refresh()
  await runtime.refresher.refresh()
  assert.deepEqual(replaced.at(-1), { providers: {} })
  assert.equal(await runtime.resolveCredential('ustc-llm'), undefined)
  assert.equal(runtime.refresher.state, 'not-admitted')
  assert.equal(t.next(), null)
})

test('403 在快照里给出 not-admitted 供界面说明原因，换账户后清除', async () => {
  const { runtime } = harness([json({ error: 'forbidden' }, 403), json(doc())])
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'not-admitted')
  await runtime.refresher.accountChanged()
  assert.equal(runtime.snapshot().issue, null)
})

test('未登录时静默等待，不注册路由', async () => {
  const error = Object.assign(new Error('login'), { code: 'oidc_login_required' })
  const { replaced, runtime, t } = harness([error])
  await runtime.refresher.refresh()
  assert.equal(replaced.length, 0)
  assert.equal(runtime.refresher.state, 'signed-out')
  assert.equal(t.next(), null)
})

test('服务端故障时保留现有 Key 直到 expiresAt，按退避重试，过期后撤下', async () => {
  const { runtime, t, replaced } = harness([json(doc()), json({}, 502), json({}, 502)])
  await runtime.refresher.refresh()
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_A })
  assert.equal(t.next().at - t.clock.now, RETRY_DELAYS_MS[0])
  t.clock.now = T0 + 3600 * 1000 + 1
  await runtime.refresher.refresh()
  assert.equal(await runtime.resolveCredential('ustc-llm'), undefined)
  assert.deepEqual(replaced.at(-1), { providers: {} })
  assert.equal(runtime.refresher.state, 'expired')
})

test('配置无法应用时保留旧配置，不在日志中写出 Key', async () => {
  const messages = []
  const t = fakeTimers()
  const provider = { replaceConfig() {} }
  const queue = [json(doc(KEY_A)), json(doc(KEY_B, { inferenceGatewayAuthScheme: 'x-api-key' }))]
  const runtime = createRuntime({ provider, options, timers: t.timers, log: { info: m => messages.push(m), warn: m => messages.push(m) }, fetchDocument: async () => queue.shift() })
  await runtime.refresher.refresh()
  await runtime.refresher.refresh()
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_A })
  assert.equal(runtime.refresher.state, 'rejected')
  assert.ok(messages.every(m => !m.includes(KEY_A) && !m.includes(KEY_B)))
})

test('未在大模型平台注册：快照带 issue 供界面提示，照常退避重试，注册后自动清除', async () => {
  const enrollment = () => json({ error: 'llm_enrollment_required', message: 'x' }, 409)
  const { runtime, t } = harness([enrollment(), json({ error: 'downstream_unavailable' }, 502), json(doc())])
  let notified = 0
  runtime.subscribe(() => { notified++ })
  assert.equal(runtime.snapshot().issue, null)
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'llm-enrollment')
  assert.equal(runtime.snapshot().ready, false)
  assert.equal(t.next().at - t.clock.now, RETRY_DELAYS_MS[0])
  assert.equal(notified, 1)
  // 平台临时故障：不再提示注册；手里没有配置，模型列表是空的，改为说明配置取不到
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'config-unavailable')
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().ready, true)
  assert.equal(runtime.snapshot().issue, null)
})

test('平台 Key 停用给出对应 issue；非 JSON 错误体不影响退避', async () => {
  const notJson = { ok: false, status: 502, json: async () => { throw new SyntaxError('html') } }
  const { runtime, t } = harness([json({ error: 'llm_key_unusable' }, 409), notJson])
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'llm-key-unusable')
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'config-unavailable')
  assert.equal(runtime.refresher.state, 'retrying')
})

// 现场问题（2026-11，新用户）：已登录、在校园网，模型选择器只有「暂无可用模型」，界面上没有任何说明。
const withRetryAfter = (body, status, seconds) => ({ ...json(body, status), headers: { get: name => name.toLowerCase() === 'retry-after' ? String(seconds) : null } })

test('新用户：平台正在建 Key（503 llm_key_pending）给出原因，按 Retry-After 尽快重取，建好后自动恢复', async () => {
  const pending = () => withRetryAfter({ error: 'llm_key_pending' }, 503, 10)
  const { runtime, t } = harness([pending(), pending(), json(doc())])
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'llm-key-pending')
  assert.equal(runtime.snapshot().ready, false)
  assert.deepEqual(runtime.snapshot().models, [])
  assert.equal(t.next().at - t.clock.now, 10_000, '服务端说 10 秒后再来，不等 60 秒')
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.equal(t.next().at - t.clock.now, 10_000)
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().ready, true)
  assert.equal(runtime.snapshot().issue, null)
  assert.equal(runtime.snapshot().models.length, 2)
})

test('Retry-After 只在前几次照办，一直失败就回到退避；写坏的值不用', async () => {
  const pending = () => withRetryAfter({ error: 'llm_key_pending' }, 503, 10)
  const { runtime, t } = harness(Array.from({ length: RETRY_DELAYS_MS.length + 1 }, pending))
  for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt++) {
    await runtime.refresher.refresh()
    assert.equal(t.next().at - t.clock.now, 10_000)
    t.clock.now = t.next().at
  }
  await runtime.refresher.refresh()
  assert.equal(t.next().at - t.clock.now, RETRY_DELAYS_MS.at(-1), '持续失败不再每 10 秒请求一次')
  const header = value => ({ headers: { get: () => value } })
  assert.equal(retryAfterMs(header('120')), 120_000)
  assert.equal(retryAfterMs(header('0')), 5_000, '不低于 5 秒')
  assert.equal(retryAfterMs(header('86400')), RETRY_DELAYS_MS.at(-1), '不超过最长退避')
  for (const bad of [null, '', 'soon', '-5', '1.5', 'Wed, 21 Oct 2026 07:28:00 GMT']) assert.equal(retryAfterMs(header(bad)), null)
  assert.equal(retryAfterMs({}), null)
  assert.equal(retryAfterMs({ headers: { get() { throw new Error('closed') } } }), null)
})

test('Key 没有任何模型授权（409 llm_no_authorized_models）给出对应原因', async () => {
  const { runtime } = harness([json({ error: 'llm_no_authorized_models' }, 409)])
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'llm-no-models')
})

test('没有任何可用配置时，取不到（断网、服务端故障、限流）也给出原因；界面在看时可提前重取', async () => {
  const offline = Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' })
  for (const failure of [offline, json({ error: 'downstream_unavailable' }, 502), json({ error: 'rate_limited' }, 429), json({}, 500)]) {
    const { runtime, t } = harness([failure, json(doc())])
    let notified = 0
    runtime.subscribe(() => { notified++ })
    await runtime.refresher.refresh()
    assert.equal(runtime.snapshot().issue, 'config-unavailable')
    assert.equal(runtime.refresher.state, 'retrying')
    assert.equal(notified, 1, '界面得到通知')
    t.clock.now += NUDGE_INTERVAL_MS
    runtime.nudge()
    await runtime.refresher.flight
    assert.equal(runtime.snapshot().ready, true)
    assert.equal(runtime.snapshot().issue, null)
  }
})

test('已有配置在用时，临时取不到不打扰用户；配置过期撤下后才说明', async () => {
  const { runtime, t } = harness([json(doc()), json({ error: 'downstream_unavailable' }, 502), json({ error: 'downstream_unavailable' }, 502)])
  await runtime.refresher.refresh()
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().ready, true)
  assert.equal(runtime.snapshot().issue, null, '模型还能用，不提示')
  t.clock.now = T0 + 3600_000
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().ready, false)
  assert.equal(runtime.refresher.state, 'expired')
  assert.equal(runtime.snapshot().issue, 'config-unavailable')
})

test('取到的配置本机用不了（读不懂或无法应用）且没有旧配置：说明要更新，不提前重取', async () => {
  const unreadable = harness([json(doc(KEY_A, { inferenceModels: [] }))])
  await unreadable.runtime.refresher.refresh()
  assert.equal(unreadable.runtime.snapshot().issue, 'config-rejected')
  assert.equal(unreadable.t.next().at - unreadable.t.clock.now, RETRY_DELAYS_MS[0], '照常退避重试')
  unreadable.t.clock.now += NUDGE_INTERVAL_MS
  unreadable.runtime.nudge()
  assert.equal(unreadable.runtime.refresher.flight, null, '同一份文档再取也一样')

  const unusable = harness([json(doc(KEY_A, { inferenceGatewayAuthScheme: 'x-api-key' })), json(doc())])
  await unusable.runtime.refresher.refresh()
  assert.equal(unusable.runtime.refresher.state, 'rejected')
  assert.equal(unusable.runtime.snapshot().issue, 'config-rejected')
  unusable.t.clock.now = unusable.t.next().at
  await unusable.runtime.refresher.refresh()
  assert.equal(unusable.runtime.snapshot().issue, null)

  // 不是 JSON（例如上网认证页冒充的 200）属于取不到，不是版本问题
  const portal = harness([{ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <') } }])
  await portal.runtime.refresher.refresh()
  assert.equal(portal.runtime.snapshot().issue, 'config-unavailable')
  // 解析器的报错会带出原文片段（可能是 Key 的一段）：提示里只有固定文案。
  assert.equal(portal.runtime.refresher.lastFailure, '响应不是有效 JSON')
})

test('账户变化或退出登录清除 issue', async () => {
  const signedOut = Object.assign(new Error('login'), { code: 'oidc_login_required' })
  const { runtime } = harness([json({ error: 'llm_enrollment_required' }, 409), signedOut])
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'llm-enrollment')
  await runtime.refresher.accountChanged()
  assert.equal(runtime.snapshot().issue, null)
})

test('并发触发合并为一次请求', async () => {
  let calls = 0
  const t = fakeTimers()
  const refresher = new BootstrapRefresher({ ...t.timers, fetchDocument: async () => { calls++; return json(doc()) }, onConfig() {}, onClear() {} })
  await Promise.all([refresher.refresh(), refresher.refresh(), refresher.refresh()])
  assert.equal(calls, 1)
})

test('ensureDefaultModel switches to the school route unless a school model is already chosen', async () => {
  const { ensureDefaultModel } = await import('../lib/index.js')
  const saved = []
  const defaults = sel => ({ currentSelection: () => sel, saveSelection: async next => { saved.push(next) } })
  const config = { models: [{ id: 'a' }, { id: 'b' }], defaultModel: 'b' }
  await ensureDefaultModel(defaults({ provider: 'deepseek-official', model: 'deepseek-flash' }), 'ustc-llm', config)
  assert.deepEqual(saved.pop(), { provider: 'ustc-llm', model: 'b' })
  assert.equal(ensureDefaultModel(defaults({ provider: 'ustc-llm', model: 'a' }), 'ustc-llm', config), null)
  await ensureDefaultModel(defaults({ provider: 'ustc-llm', model: 'gone' }), 'ustc-llm', config)
  assert.deepEqual(saved.pop(), { provider: 'ustc-llm', model: 'b' })
  assert.equal(ensureDefaultModel(undefined, 'ustc-llm', config), null)
})

test('ensureDefaultModel follows a changed server default only when the user stayed on the old default', async () => {
  const { ensureDefaultModel } = await import('../lib/index.js')
  const config = { models: [{ id: 'a' }, { id: 'b' }], defaultModel: 'b' }
  const saved = []
  const defaults = current => ({ currentSelection: () => current, saveSelection: async next => { saved.push(next.model) } })
  await ensureDefaultModel(defaults({ provider: 'ustc-llm', model: 'a' }), 'ustc-llm', config, 'a')
  assert.equal(ensureDefaultModel(defaults({ provider: 'ustc-llm', model: 'a' }), 'ustc-llm', config, 'c'), null)
  assert.equal(ensureDefaultModel(defaults({ provider: 'ustc-llm', model: 'b' }), 'ustc-llm', config, 'a'), null)
  assert.deepEqual(saved, ['b'])
})

test('上次下发的默认模型跨重启保留：用户仍停在旧默认上时跟随服务端的新默认', async () => {
  const t = fakeTimers()
  const saved = [], selections = []
  const defaults = { currentSelection: () => ({ provider: 'ustc-llm', model: 'model-a' }), saveSelection: async next => { selections.push(next.model) } }
  const provider = { replaceConfig() {} }
  const body = doc(KEY_A, { inferenceModels: [{ name: 'model-a' }, { name: 'model-b', isFamilyDefault: true }] })
  const runtime = createRuntime({ provider, options, timers: t.timers, defaults: () => defaults,
    store: { load: () => 'model-a', save: value => saved.push(value) }, fetchDocument: async () => json(body) })
  await runtime.refresher.refresh()
  assert.deepEqual(selections, ['model-b'])
  assert.deepEqual(saved, ['model-b'])
  runtime.refresher.stop()
})

test('provider 分组名以发行版配置为准', () => {
  const config = readBootstrapConfig(doc(KEY_A, { deploymentDisplayName: '词元计划' }))
  assert.equal(toProviderConfig(config, { ...options, displayName: '中国科大 · 大模型公共服务平台' }).providers['ustc-llm'].displayName, '中国科大 · 大模型公共服务平台')
  assert.equal(toProviderConfig(config, { ...options, displayName: '' }).providers['ustc-llm'].displayName, '词元计划')
})

test('账户变化：立即撤下旧配置，进行中的旧请求返回后不再生效', async () => {
  const t = fakeTimers()
  const replaced = []
  const provider = { replaceConfig: config => replaced.push(config) }
  let release
  const slow = new Promise(resolve => { release = resolve })
  const queue = [() => json(doc(KEY_A)), () => slow, () => json(doc(KEY_B))]
  const runtime = createRuntime({ provider, options, timers: t.timers, fetchDocument: async () => queue.shift()() })
  await runtime.refresher.refresh()
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_A })
  t.clock.now = t.next().at
  const pending = runtime.refresher.refresh()
  const switched = runtime.refresher.accountChanged()
  await Promise.resolve()
  assert.equal(await runtime.resolveCredential('ustc-llm'), undefined)
  release(json(doc(KEY_A)))
  await pending
  await switched
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_B })
  assert.equal(queue.length, 0)
})

test('服务端返回已过期的配置：不应用，按退避重试而不是连续请求', async () => {
  const { runtime, t, replaced } = harness([json(doc(KEY_A, { expiresAt: Math.floor(T0 / 1000) - 1 }))])
  await runtime.refresher.refresh()
  assert.equal(replaced.length, 0)
  assert.equal(await runtime.resolveCredential('ustc-llm'), undefined)
  assert.equal(t.next().at - T0, RETRY_DELAYS_MS[0])
})

test('新配置无法应用时，旧配置到期照常撤下', async () => {
  const t = fakeTimers()
  const replaced = []
  const unsupported = () => json(doc(KEY_B, { inferenceGatewayAuthScheme: 'x-api-key', expiresAt: Math.floor(T0 / 1000) + 7200 }))
  const queue = [() => json(doc(KEY_A)), unsupported, unsupported]
  const runtime = createRuntime({ provider: { replaceConfig: c => replaced.push(c) }, options, timers: t.timers, fetchDocument: async () => queue.shift()() })
  await runtime.refresher.refresh()
  t.clock.now = T0 + 50 * 60_000
  await runtime.refresher.refresh()
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_A })
  // 下一次检查不晚于旧 Key 的到期时间。
  assert.equal(t.next().at, T0 + 3600 * 1000)
  t.clock.now = t.next().at
  await runtime.refresher.refresh()
  assert.equal(await runtime.resolveCredential('ustc-llm'), undefined)
  assert.deepEqual(replaced.at(-1), { providers: {} })
})

test('组织公告横幅随配置进快照，撤下配置时一并清除', async () => {
  const { runtime } = harness([json(doc(KEY_A, { banner: { enabled: true, text: '公告', linkUrl: 'https://x.edu.cn' } })), json({ error: 'unauthorized' }, 401)])
  assert.equal(runtime.snapshot().banner, null)
  await runtime.refresher.refresh()
  assert.deepEqual(runtime.snapshot().banner, { text: '公告', url: 'https://x.edu.cn/', background: null, color: null })
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().banner, null)
})


test('未注册时界面读快照可提前重取：至多每分钟一次，注册好即恢复；403 与正常状态不重取', async () => {
  const enrollment = () => json({ error: 'llm_enrollment_required' }, 409)
  const { runtime, t } = harness([enrollment(), enrollment(), json(doc())])
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().issue, 'llm-enrollment')
  const fetched = () => runtime.refresher.flight ?? Promise.resolve()
  runtime.nudge(); await fetched()
  assert.equal(runtime.snapshot().issue, 'llm-enrollment', '刚请求过：不到一分钟不重取')
  t.clock.now += NUDGE_INTERVAL_MS
  runtime.nudge(); await fetched()
  t.clock.now += NUDGE_INTERVAL_MS
  runtime.nudge(); await fetched()
  assert.equal(runtime.snapshot().ready, true)
  assert.equal(runtime.snapshot().issue, null)

  const denied = harness([json({ error: 'forbidden' }, 403)])
  await denied.runtime.refresher.refresh()
  denied.t.clock.now += NUDGE_INTERVAL_MS
  denied.runtime.nudge()
  assert.equal(denied.runtime.refresher.flight, null, '不在开放范围不会自己变化')
})

import { apply as applyBootstrap, CHUNKED_EDITS_PROMPT } from '../lib/index.js'

test('the system prompt asks for small tool calls', async () => {
  const sections = []
  const ctx = new Proxy({ inject: (deps, fn) => { if (deps[0] === 'systemPrompt') fn({ systemPrompt: { section: s => sections.push(s) } }) } }, {
    get: (target, key) => key in target ? target[key] : () => { throw new Error('stop') },
  })
  await applyBootstrap(ctx, {}).catch(() => {})
  assert.equal(sections.length, 1)
  assert.equal(sections[0].text, CHUNKED_EDITS_PROMPT)
  assert.match(CHUNKED_EDITS_PROMPT, /200 lines/)
})

test('生图模型随配置进快照，只含名称与尺寸，不进对话模型；撤下配置时一并清除', async () => {
  const image = { name: 'qwen-image-2.1', endpoint: '/v1/images/generations', labelOverride: 'Qwen Image', sizes: ['1024x1024'] }
  const { runtime } = harness([json(doc(KEY_A, { imageModels: [image] })), json({ error: 'unauthorized' }, 401)])
  assert.deepEqual(runtime.snapshot().imageModels, [])
  await runtime.refresher.refresh()
  assert.deepEqual(runtime.snapshot().imageModels, [{ id: 'qwen-image-2.1', name: 'Qwen Image', sizes: ['1024x1024'] }])
  assert.equal(runtime.snapshot().models.some(model => model.id === 'qwen-image-2.1'), false)
  assert.equal(JSON.stringify(runtime.snapshot()).includes(KEY_A), false)
  await runtime.refresher.refresh()
  assert.deepEqual(runtime.snapshot().imageModels, [])
})

test('syncDefault: a default model service that starts late still gets the preset, or the delivered default', async () => {
  const saved = []
  let current = { provider: '', model: '' }, service
  const defaults = () => service
  const { runtime } = harness([json(doc(KEY_A))], { defaults })
  // 服务还没起来：什么也做不了，也不报错。
  runtime.syncDefault()
  service = { currentSelection: () => current, saveSelection: async next => { saved.push(next); current = next } }
  runtime.syncDefault()
  await Promise.resolve()
  assert.deepEqual(saved.pop(), { provider: 'ustc-llm', model: 'auto' })
  // 配置到达时服务又不在：等它回来再补上服务端的默认模型。
  service = undefined
  await runtime.refresher.refresh()
  assert.equal(saved.length, 0)
  service = { currentSelection: () => current, saveSelection: async next => { saved.push(next); current = next } }
  runtime.syncDefault()
  await Promise.resolve()
  assert.equal(saved.pop()?.provider, 'ustc-llm')
})

test('a preset the core did not keep (config editor not up yet) is reported, and the next syncDefault saves it', async () => {
  const warnings = []
  let current = { provider: '', model: '' }, editorUp = false
  const service = { currentSelection: () => current, saveSelection: async next => { if (editorUp) current = next } }
  const { runtime } = harness([json(doc(KEY_A))], { defaults: () => service, log: { warn: msg => warnings.push(msg) } })
  runtime.syncDefault()
  await new Promise(done => setImmediate(done))
  assert.deepEqual(current, { provider: '', model: '' })
  assert.match(warnings.join('\n'), /默认模型没有保存上/)
  editorUp = true
  runtime.syncDefault()
  await new Promise(done => setImmediate(done))
  assert.deepEqual(current, { provider: 'ustc-llm', model: 'auto' })
})

test('a data home without a default model is pointed at the school route, so an early message explains itself', async () => {
  const { presetDefaultRoute, ensureDefaultModel } = await import('../lib/index.js')
  const saved = []
  const defaults = current => ({ currentSelection: () => current, saveSelection: async next => { saved.push(next) } })
  // 新数据目录：没有默认模型，底座会报 agent … has no provider/model。
  for (const empty of [{ provider: '', model: '' }, { provider: undefined, model: undefined }, { provider: 'ustc-llm', model: '' }]) {
    assert.deepEqual(await presetDefaultRoute(defaults(empty), 'ustc-llm'), { provider: 'ustc-llm', model: 'auto' })
  }
  assert.deepEqual(await presetDefaultRoute(defaults({ provider: '', model: '' }), 'ustc-llm', 'deepseek-flash'), { provider: 'ustc-llm', model: 'deepseek-flash' })
  assert.deepEqual(await presetDefaultRoute({ currentSelection() { throw new Error('unset') }, saveSelection: async next => { saved.push(next) } }, 'ustc-llm'), { provider: 'ustc-llm', model: 'auto' })
  // 已有默认模型（学校的或用户自己的）不动；没有默认模型服务或没有学校路由时不做。
  saved.length = 0
  assert.equal(presetDefaultRoute(defaults({ provider: 'ustc-llm', model: 'a' }), 'ustc-llm'), null)
  assert.equal(presetDefaultRoute(defaults({ provider: 'deepseek-official', model: 'deepseek-flash' }), 'ustc-llm'), null)
  assert.equal(presetDefaultRoute(undefined, 'ustc-llm'), null)
  assert.equal(presetDefaultRoute(defaults({ provider: '', model: '' }), ''), null)
  assert.equal(saved.length, 0)
  // 配置到达后，占位名换成服务端指定的默认模型。
  await ensureDefaultModel(defaults({ provider: 'ustc-llm', model: 'auto' }), 'ustc-llm', { models: [{ id: 'a' }, { id: 'b' }], defaultModel: 'b' })
  assert.deepEqual(saved.pop(), { provider: 'ustc-llm', model: 'b' })
})

test('the runtime presets the default when the configuration cannot be fetched and when the interface asks', async () => {
  const { createRuntime } = await import('../lib/index.js')
  const saved = []; let current = { provider: '', model: '' }
  const defaults = { currentSelection: () => current, saveSelection: async next => { saved.push(next); current = next } }
  const runtime = createRuntime({ provider: { replaceConfig() {} }, options: { routeId: 'ustc-llm' }, defaults: () => defaults,
    fetchDocument: async () => { throw new TypeError('fetch failed') }, timers: { setTimeout: () => 0, clearTimeout() {} } })
  await runtime.nudge(); await new Promise(done => setImmediate(done))
  assert.deepEqual(saved, [{ provider: 'ustc-llm', model: 'auto' }])
  await runtime.nudge(); await new Promise(done => setImmediate(done))
  assert.equal(saved.length, 1)
})

test('配置应用后的后续处理出错：仍算应用成功，退出登录照常撤下 Key', async () => {
  const warnings = []
  const { runtime, replaced } = harness([json(doc()), new Error('offline')], { defaults: () => { throw new Error('default model service is gone') }, log: { warn: line => warnings.push(line) } })
  await runtime.refresher.refresh()
  assert.equal(runtime.snapshot().ready, true)
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_A })
  assert.ok(warnings.some(line => line.includes('配置已应用，后续处理出错')))
  await runtime.refresher.accountChanged()
  assert.equal(await runtime.resolveCredential('ustc-llm'), undefined)
  assert.deepEqual(replaced.at(-1).providers ?? {}, {})
})

test('快速连续切换账户：串行化刷新、中止在途请求，过期 401 不触发退出登录', async () => {
  const t = fakeTimers()
  const replaced = []
  const signals = []
  let signedOut = 0
  let releaseFirst, releaseSecond
  let secondStarted
  const waitSecond = new Promise(resolve => { secondStarted = resolve })
  const first = new Promise(resolve => { releaseFirst = resolve })
  const second = new Promise(resolve => { releaseSecond = resolve })
  const queue = [
    () => first,
    () => { secondStarted(); return second },
    () => json(doc(KEY_B)),
  ]
  const runtime = createRuntime({
    provider: { replaceConfig: config => replaced.push(config) },
    options,
    timers: t.timers,
    onUnauthorized: () => { signedOut++ },
    fetchDocument: async ({ signal } = {}) => {
      signals.push(signal)
      return queue.shift()()
    },
  })
  const initial = runtime.refresher.refresh()
  const switch1 = runtime.refresher.accountChanged()
  assert.equal(signals[0]?.aborted, true, '切换账户应中止上一代的在途请求')
  releaseFirst(json({ error: 'unauthorized' }, 401))
  await initial
  await waitSecond
  // switch1 正在拉取时再次切换账户：switch1 被中止，其旧响应不生效，switch2 最终应用 KEY_B
  const switch2 = runtime.refresher.accountChanged()
  assert.equal(signals[1]?.aborted, true, '连续切换应中止前一次切换的在途请求')
  releaseSecond(json(doc(KEY_A)))
  await Promise.all([switch1, switch2])
  assert.equal(signedOut, 0, '上一代的 401 不得触发当前账户退出登录')
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_B })
  assert.equal(runtime.refresher.state, 'ready')
  assert.equal(queue.length, 0)
  runtime.refresher.stop()
})

test('账户切换收尾期间的 refresh/nudge 不会并发抢跑，响应体读取期间也可中止', async () => {
  const t = fakeTimers()
  const signals = []
  let releaseBody
  let bodyStarted
  const waitBody = new Promise(resolve => { bodyStarted = resolve })
  let calls = 0
  const runtime = createRuntime({
    provider: { replaceConfig() {} },
    options,
    timers: t.timers,
    fetchDocument: async ({ signal } = {}) => {
      calls += 1
      signals.push(signal)
      if (calls === 1) {
        return {
          ok: true,
          status: 200,
          json: () => { bodyStarted(); return new Promise(resolve => { releaseBody = resolve }) },
        }
      }
      return json(doc(KEY_B))
    },
  })
  const first = runtime.refresher.refresh()
  await waitBody
  const switched = runtime.refresher.accountChanged()
  assert.equal(signals[0]?.aborted, true, '响应体读取期间切换账户仍应触发 abort')
  // 切换尚未收尾时调用 refresh()/nudge() 不得额外发起并发请求
  const joined = runtime.refresher.refresh()
  t.clock.now += NUDGE_INTERVAL_MS
  runtime.nudge()
  releaseBody(doc(KEY_A))
  await Promise.all([first, switched, joined])
  assert.equal(calls, 2)
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_B })
  runtime.refresher.stop()
})

test('updaterCacheDirName 按构建风味选择正确的更新器缓存目录', async () => {
  const { updaterCacheDirName } = await import('../lib/index.js')
  assert.equal(updaterCacheDirName({}), 'tokenworks-desktop-updater')
  assert.equal(updaterCacheDirName({ TOKENWORKS_APP_ID: 'cn.edu.ustc.tokenworks' }), 'tokenworks-desktop-updater')
  assert.equal(updaterCacheDirName({ TOKENWORKS_APP_ID: 'cn.edu.ustc.tokenworks.nightly' }), 'tokenworks-desktop-nightly-updater')
  assert.equal(updaterCacheDirName({ TOKENWORKS_APP_ID: 'cn.edu.ustc.tokenworks.dev' }), 'tokenworks-desktop-dev-updater')
})

test('取配置请求超时：提示「请求超时」，不再是 DOMException 的数字 code 23', async () => {
  const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  assert.equal(timeout.code, 23)
  assert.equal(fetchErrorCode(timeout), 'timeout')
  assert.equal(fetchErrorCode(Object.assign(new TypeError('fetch failed'), { cause: timeout })), 'timeout')
  assert.equal(fetchFailure(timeout), '请求超时')
  assert.equal(fetchFailure(Object.assign(new Error('x'), { code: 'ENOTFOUND' })), '请求失败：ENOTFOUND')
  // 其他 DOMException 的数字 code 也不当原因码
  assert.equal(fetchErrorCode(new DOMException('x', 'NetworkError')), 'NetworkError')

  const { runtime } = harness([timeout])
  await runtime.refresher.refresh()
  assert.equal(runtime.refresher.lastFailure, '请求超时')
})

test('取配置请求失败：从 fetch 的 cause 里取出真正的网络错误码', async () => {
  const wrapped = (cause) => Object.assign(new TypeError('fetch failed'), { cause })
  assert.equal(fetchErrorCode(wrapped(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))), 'ECONNRESET')
  assert.equal(fetchErrorCode(wrapped({ name: 'ConnectTimeoutError', code: 'UND_ERR_CONNECT_TIMEOUT' })), 'UND_ERR_CONNECT_TIMEOUT')
  assert.equal(fetchErrorCode(wrapped({ name: 'AggregateError', cause: { code: 'ENETUNREACH' } })), 'ENETUNREACH')
  assert.equal(fetchErrorCode(wrapped({ name: 'SocketError' })), 'SocketError')
  assert.equal(fetchErrorCode(wrapped(new Error('other'))), 'TypeError')
  assert.equal(fetchErrorCode(Object.assign(new Error('x'), { code: 'oidc_refresh_failed' })), 'oidc_refresh_failed')
  assert.equal(fetchErrorCode(undefined), 'network')

  const { runtime } = harness([wrapped(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }))])
  await runtime.refresher.refresh()
  assert.equal(runtime.refresher.lastFailure, '请求失败：ENOTFOUND')
})

test('网关 401 恢复：先等在飞旧拉取收尾再新拉一次，拿到新 Key 才算 changed，且并发合并', async () => {
  const t = fakeTimers()
  const calls = []
  let releaseInflight
  const inflight = new Promise(resolve => { releaseInflight = () => resolve(json(doc(KEY_A))) })
  const queue = [json(doc(KEY_A)), inflight, json(doc(KEY_A)), json(doc(KEY_B))]
  const provider = { replaceConfig() {} }
  const runtime = createRuntime({ provider, options, timers: t.timers, fetchDocument: async () => { calls.push(1); return queue.shift() } })
  await runtime.refresher.refresh()
  // 后台已有一个在飞拉取（比如 onKeyInvalid 刚触发的）：它返回的仍是旧 Key A
  const oldFlight = runtime.refresher.refresh()
  let recovered
  const first = runtime.recoverGatewayKey().then(value => { recovered = value })
  const merged = runtime.recoverGatewayKey()
  releaseInflight()
  await oldFlight
  await Promise.all([first, merged])
  assert.equal(calls.length, 3, '首次加载 + 在飞旧拉取 + 强制新拉一次')
  assert.equal(recovered.changed, false, '新拉回来的仍是 Key A，不算换到了新 Key')
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_A })

  const after = await runtime.recoverGatewayKey()
  assert.equal(after.changed, true, '下一次新拉拿到 Key B 才算 changed')
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_B })
})

test('平台报 llm_key_unusable 时撤下旧 Key：不再拿停用 Key 撞网关 401，提示启用 Key', async () => {
  const { runtime } = harness([json(doc(KEY_A)), json({ error: 'llm_key_unusable' }, 409)])
  await runtime.refresher.refresh()
  assert.deepEqual(await runtime.resolveCredential('ustc-llm'), { value: KEY_A })
  const outcome = await runtime.recoverGatewayKey()
  assert.equal(outcome.changed, false)
  assert.equal(await runtime.resolveCredential('ustc-llm'), undefined, '停用后不再保留旧 Key')
  assert.equal(outcome.refresher.issue, 'llm-key-unusable')
  const { notReadyMessage } = await import('../lib/gateway-route.js')
  assert.match(notReadyMessage(outcome.refresher), /API Key 已停用.*llm\.ustc\.edu\.cn/)
  assert.equal(runtime.snapshot().ready, false)
  assert.equal(runtime.snapshot().issue, 'llm-key-unusable')
})
