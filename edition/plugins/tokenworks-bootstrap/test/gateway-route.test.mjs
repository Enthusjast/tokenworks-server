import assert from 'node:assert/strict'
import { test } from 'node:test'
import { notReadyGuard, notReadyMessage, NOT_READY_MESSAGE, withSessionHeader, withProductAgent, productAgent, SESSION_HEADER } from '../lib/gateway-route.js'

class LlmError extends Error {
  constructor(message, code) { super(message); this.code = code }
}

function fakeAdapter() {
  const calls = []
  return {
    calls,
    async *stream(options) { calls.push(['stream', options.provider]); yield { type: 'text', text: 'ok' } },
    prepareCall(provider, model) { calls.push(['prepare', provider, model]); return Promise.resolve({ model }) },
    listModels(provider) { calls.push(['list', provider]); return Promise.resolve([{ id: 'm' }]) },
  }
}

test('配置未就绪时给出可读提示，而不是 NO_ADAPTER', async () => {
  const base = fakeAdapter()
  const guarded = notReadyGuard(base, { ready: () => false, LlmError })
  await assert.rejects(guarded.prepareCall('ustc-llm', 'm'), error => error.code === 'NOT_READY' && error.message === NOT_READY_MESSAGE)
  await assert.rejects(async () => { for await (const _ of guarded.stream({ provider: 'ustc-llm' })) {} }, /学校模型配置尚未获取/)
  assert.deepEqual(await guarded.listModels('ustc-llm'), [])
  assert.deepEqual(base.calls, [])
})

test('就绪后原样转交', async () => {
  const base = fakeAdapter()
  const guarded = notReadyGuard(base, { ready: provider => provider === 'ustc-llm', LlmError })
  assert.deepEqual(await guarded.prepareCall('ustc-llm', 'm'), { model: 'm' })
  const chunks = []
  for await (const chunk of guarded.stream({ provider: 'ustc-llm' })) chunks.push(chunk)
  assert.deepEqual(chunks, [{ type: 'text', text: 'ok' }])
  assert.deepEqual(await guarded.listModels('ustc-llm'), [{ id: 'm' }])
})

test('配置尚未获取时按取配置的状态说明原因，错误码不变', async () => {
  const at = (state, fields = {}) => notReadyMessage({ state, issue: null, lastFailure: null, flight: null, ...fields })
  assert.match(at('signed-out'), /尚未登录/)
  assert.match(at('idle'), /正在获取/)
  assert.match(at('ready', { flight: Promise.resolve() }), /正在获取/)
  assert.equal(at('retrying', { lastFailure: 'HTTP 502 downstream_unavailable' }), '学校模型配置暂时取不到（HTTP 502 downstream_unavailable），正在自动重试；请检查网络后稍候再试。')
  assert.match(at('expired', { lastFailure: '请求失败：ECONNRESET' }), /ECONNRESET/)
  assert.match(at('not-admitted', { issue: 'not-admitted' }), /在校师生/)
  assert.match(at('retrying', { issue: 'llm-enrollment', lastFailure: 'HTTP 409 llm_enrollment_required' }), /开通/)
  // 建档缺资料时等不来，提示里要有本人可做的一步，不能只叫人稍候
  assert.match(at('retrying', { issue: 'llm-enrollment', lastFailure: 'HTTP 409 llm_enrollment_required' }), /超过半小时.*登录 llm\.ustc\.edu\.cn/)
  assert.match(at('retrying', { issue: 'llm-key-unusable' }), /API Key 已停用/)
  assert.match(at('retrying', { issue: 'llm-key-pending', lastFailure: 'HTTP 503 llm_key_pending' }), /正在为你创建.*API Key.*稍候/)
  assert.match(at('retrying', { issue: 'llm-no-models', lastFailure: 'HTTP 409 llm_no_authorized_models' }), /没有可用模型的授权.*llm\.ustc\.edu\.cn/)
  // 没有配置时的兜底原因不换文字：仍带上具体的失败原因
  assert.match(at('retrying', { issue: 'config-unavailable', lastFailure: 'HTTP 502 downstream_unavailable' }), /HTTP 502 downstream_unavailable/)
  assert.match(at('rejected', { issue: 'config-rejected' }), /无法使用.*更新词元工坊/)
  assert.match(at('rejected'), /无法使用/)
  assert.equal(at('ready'), NOT_READY_MESSAGE)
  assert.equal(notReadyMessage(undefined), NOT_READY_MESSAGE)
  const base = { async prepareCall() { throw new Error('unreachable') }, async * stream() {} }
  class LlmError extends Error { constructor(message, code) { super(message); this.code = code } }
  const guarded = notReadyGuard(base, { ready: () => false, LlmError, message: () => at('signed-out') })
  await assert.rejects(guarded.prepareCall('ustc-llm', 'm'), error => error.code === 'NOT_READY' && /尚未登录/.test(error.message))
})

test('有会话 ID 时向学校网关加会话头，没有时不加，原有请求头保留', () => {
  const request = { provider: 'ustc-llm', model: 'm', baseURL: 'https://gateway.example.edu/v1' }
  const withSession = withSessionHeader({ ...request, sessionId: 'session-1' }, new Headers({ 'x-keep': '1' }))
  assert.equal(SESSION_HEADER, 'x-tokenworks-session-id')
  assert.equal(withSession.get(SESSION_HEADER), 'session-1')
  assert.equal(withSession.get('x-keep'), '1')
  assert.equal(withSessionHeader(request, new Headers()).has(SESSION_HEADER), false)
  assert.equal(withSessionHeader({ ...request, sessionId: '' }, new Headers()).has(SESSION_HEADER), false)
})

// 照抄锁定官方提交 9c2670d3 的 packages/llm/llm-pi-ai/src/adapter.ts requestHeaders()：
// 先放配置的请求头，再交给 prepareHeaders，最后用 headers.set 写入官方 UA，结果用 Object.fromEntries 取出。
const OFFICIAL_UA = 'deepseek-harness/0.2.2-rc.5 (+https://github.com/deepseek-ai/deepseek-harness) dsh-profile/desktop'
function officialRequestHeaders(configured, request, prepare) {
  const initial = new Headers()
  for (const [name, value] of Object.entries(configured ?? {})) initial.set(name, value)
  const headers = prepare === undefined ? initial : prepare(Object.freeze(request), initial)
  for (const [name, value] of Object.entries({ 'user-agent': OFFICIAL_UA })) headers.set(name, value)
  return Object.fromEntries(headers)
}

test('发往学校网关的 UA 以 TokenWorks/<版本> 开头，官方 UA 原样在后，会话头和其他头不变', () => {
  const env = { TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.208' }
  const request = { provider: 'ustc-llm', model: 'm', baseURL: 'https://gateway.example.edu/v1', sessionId: 'session-1' }
  const sent = officialRequestHeaders({ 'x-keep': '1' }, request, (req, headers) => withSessionHeader(req, headers, env))
  assert.deepEqual(sent, {
    'user-agent': `TokenWorks/0.2.208 ${OFFICIAL_UA}`,
    'x-keep': '1',
    [SESSION_HEADER]: 'session-1',
  })
  // 没有会话 ID 的调用同样带产品记号，不加会话头。
  const noSession = officialRequestHeaders({}, { ...request, sessionId: undefined }, (req, headers) => withSessionHeader(req, headers, env))
  assert.deepEqual(noSession, { 'user-agent': `TokenWorks/0.2.208 ${OFFICIAL_UA}` })
})

test('测试包版本号原样带上；产品记号缺失或格式不对时与官方 UA 完全一致', () => {
  const request = { provider: 'ustc-llm', model: 'm', baseURL: 'https://gateway.example.edu/v1' }
  const send = env => officialRequestHeaders({}, request, (req, headers) => withSessionHeader(req, headers, env))['user-agent']
  assert.equal(send({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.208-test.20261208.1' }), `TokenWorks/0.2.208-test.20261208.1 ${OFFICIAL_UA}`)
  assert.equal(send({}), OFFICIAL_UA)
  assert.equal(send({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks 0.2.208\r\nx: y' }), OFFICIAL_UA)
  // 旧底座的变量不用：旧底座的运行时自己会加。
  assert.equal(send({ EDUWORK_USER_AGENT_PRODUCT: 'TokenWorks/0.2.109' }), OFFICIAL_UA)
})

test('已带产品记号的 UA 不重复加，配置里的 UA 同样加前缀', () => {
  const env = { TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.208' }
  const headers = withProductAgent(new Headers({ 'User-Agent': 'custom/1' }), env)
  assert.equal(headers.get('user-agent'), 'TokenWorks/0.2.208 custom/1')
  headers.set('user-agent', 'TokenWorks/0.2.208 custom/1')
  assert.equal(headers.get('user-agent'), 'TokenWorks/0.2.208 custom/1')
  assert.equal(productAgent(env), 'TokenWorks/0.2.208')
})
