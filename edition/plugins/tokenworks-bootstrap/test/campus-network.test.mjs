import assert from 'node:assert/strict'
import test from 'node:test'
import { createCampusProbe, withCampusHint, CAMPUS_HINT } from '../lib/campus-network.js'

class LlmError extends Error {
  constructor(message, code, options) { super(message, options); this.code = code }
}
const reply = body => async () => ({ ok: true, json: async () => body })
const probeOf = state => ({ check: async () => state })
const finish = (code, message = 'Request timed out.') => ({ type: 'finish', reason: { kind: 'error', failure: Object.freeze({ code, message }) } })
async function collect(stream) { const out = []; for await (const chunk of stream) out.push(chunk); return out }

test('the probe reads the nginx verdict and treats anything else as unknown', async () => {
  assert.equal(await createCampusProbe({ url: 'https://x/netcheck', fetch: reply({ campus: 1 }) }).check(), 'campus')
  assert.equal(await createCampusProbe({ url: 'https://x/netcheck', fetch: reply({ campus: 0 }) }).check(), 'off-campus')
  assert.equal(await createCampusProbe({ url: 'https://x/netcheck', fetch: reply({}) }).check(), 'unknown')
  assert.equal(await createCampusProbe({ url: 'https://x/netcheck', fetch: async () => ({ ok: false }) }).check(), 'unknown')
  assert.equal(await createCampusProbe({ url: 'https://x/netcheck', fetch: async () => { throw new TypeError('fetch failed') } }).check(), 'unknown')
  assert.equal(await createCampusProbe({ url: '' }).check(), 'unknown')
})

test('a network failure off campus gets the iWAN hint; other failures and campus users do not', async () => {
  const adapter = chunks => ({ stream: async function * () { yield * chunks } , providerInfo: () => 'info' })
  const off = withCampusHint(adapter([{ type: 'text' }, finish('TIMEOUT')]), { probe: probeOf('off-campus'), LlmError })
  const [text, end] = await collect(off.stream({}))
  assert.deepEqual(text, { type: 'text' })
  assert.equal(end.reason.failure.message, `Request timed out.\n${CAMPUS_HINT.zh}`)
  assert.equal(end.reason.failure.code, 'TIMEOUT')
  assert.equal(off.providerInfo(), 'info')
  for (const [state, code] of [['campus', 'TIMEOUT'], ['unknown', 'TRANSPORT'], ['off-campus', 'RATE_LIMIT']]) {
    const [chunk] = await collect(withCampusHint(adapter([finish(code)]), { probe: probeOf(state), LlmError }).stream({}))
    assert.equal(chunk.reason.failure.message, 'Request timed out.')
  }
})

test('thrown transport errors and prepared calls are covered too', async () => {
  const failing = { async * stream() { throw new LlmError('connect ETIMEDOUT', 'TRANSPORT') } }
  await assert.rejects(collect(withCampusHint(failing, { probe: probeOf('off-campus'), LlmError }).stream({})),
    error => error instanceof LlmError && error.code === 'TRANSPORT' && error.message.endsWith(CAMPUS_HINT.zh) && error.cause.message === 'connect ETIMEDOUT')
  const prepared = withCampusHint({ async prepareCall() { return { model: 'm', stream: async function * () { yield finish('TIMEOUT') } } } }, { probe: probeOf('off-campus'), LlmError })
  const call = await prepared.prepareCall('p', 'm')
  assert.equal(call.model, 'm')
  const [chunk] = await collect(call.stream({}))
  assert.match(chunk.reason.failure.message, /iWAN/)
})

import { IDLE_TIMEOUT_HINT } from '../lib/campus-network.js'

test('stream idle timeouts suggest smaller edits, on campus or off', async () => {
  const adapter = chunks => ({ stream: async function * () { yield * chunks } })
  const idle = { type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 300000ms' } } }
  const [onCampus] = await collect(withCampusHint(adapter([idle]), { probe: probeOf('campus'), LlmError }).stream({}))
  assert.equal(onCampus.reason.failure.message, `pi-ai stream idle timeout after 300000ms\n${IDLE_TIMEOUT_HINT.zh}`)
  const [offCampus] = await collect(withCampusHint(adapter([idle]), { probe: probeOf('off-campus'), LlmError }).stream({}))
  assert.equal(offCampus.reason.failure.message, `pi-ai stream idle timeout after 300000ms\n${IDLE_TIMEOUT_HINT.zh}\n${CAMPUS_HINT.zh}`)
  const thrown = { stream: async function * () { throw new LlmError('pi-ai stream idle timeout after 300000ms', 'TIMEOUT') } }
  await assert.rejects(collect(withCampusHint(thrown, { probe: probeOf('campus'), LlmError }).stream({})),
    error => error instanceof LlmError && error.code === 'TIMEOUT' && error.message.endsWith(IDLE_TIMEOUT_HINT.zh))
})

test('额度用完：在英文原文前补一句中文说明，不探测校园网', async () => {
  const adapter = chunks => ({ stream: async function * () { yield * chunks } })
  let probed = 0
  const raw = '422: {"message":"ExceededBudget: Key over 3h budget. Spend=$30.1652, Limit=$30.0"}'
  const [chunk] = await collect(withCampusHint(adapter([finish('PI_AI_ERROR', raw)]), { probe: { check: async () => { probed++; return 'off-campus' } }, LlmError }).stream({}))
  const message = chunk.reason.failure.message
  assert.match(message, /^学校模型 3h 额度已用完（平台计 30\.17 \/ 上限 30\.00，平台数值，面板上是约一分钟前的快照），请等额度恢复后再试/)
  assert.ok(message.endsWith(raw), '原文保留')
  assert.equal(probed, 0)
  // 另一种写法：总额度用完，不带时段
  const total = 'ustc-llm API error (422): {"message":"Budget has been exceeded! Key=sk-x Current cost: 54.311282, Max budget: 30.0","type":"budget_exceeded","param":null,"code":"422"}'
  const [whole] = await collect(withCampusHint(adapter([finish('PI_AI_ERROR', total)]), { probe: probeOf('off-campus'), LlmError }).stream({}))
  assert.equal(whole.reason.failure.message, `学校模型额度已用完（平台计 54.31 / 上限 30.00，平台数值，面板上是约一分钟前的快照），请等额度恢复后再试；点左下角账户可查看剩余用量和恢复时间。\n${total.replace('Key=sk-x', 'Key=…')}`)
  const [plain] = await collect(withCampusHint(adapter([finish('PI_AI_ERROR', 'rate limited')]), { probe: probeOf('campus'), LlmError }).stream({}))
  assert.equal(plain.reason.failure.message, 'rate limited')
})

test('额度用完的数字：两种字段名都取，缺数字时退回原来的纯文字提示', async () => {
  const adapter = chunks => ({ stream: async function * () { yield * chunks } })
  const hintOf = async raw => {
    const [chunk] = await collect(withCampusHint(adapter([finish('PI_AI_ERROR', raw)]), { probe: probeOf('campus'), LlmError }).stream({}))
    return chunk.reason.failure.message.split('\n')[0]
  }
  const tail = '，请等额度恢复后再试；点左下角账户可查看剩余用量和恢复时间。'
  const numbers = (spent, limit) => `（平台计 ${spent} / 上限 ${limit}，平台数值，面板上是约一分钟前的快照）`
  // `Budget has been exceeded!` 的数值字段是 Current cost / Max budget（群反馈里用户贴的就是这种）
  assert.equal(
    await hintOf('422: {"message":"Budget has been exceeded! Key=sk-x Current cost: 30.013642999999998, Max budget: 30.0","type":"budget_exceeded"}'),
    `学校模型额度已用完${numbers('30.01', '30.00')}${tail}`,
  )
  // `ExceededBudget … over 3h budget` 的数值字段是 Spend= / Limit=，带时段
  assert.equal(
    await hintOf('422: {"message":"ExceededBudget: Key over 3h budget. Spend=$30.1652, Limit=$30.0"}'),
    `学校模型 3h 额度已用完${numbers('30.17', '30.00')}${tail}`,
  )
  // 只有标记没有数字：与改动前逐字一致
  assert.equal(await hintOf('422: {"message":"Budget has been exceeded!"}'), `学校模型额度已用完${tail}`)
  assert.equal(await hintOf('422: {"message":"ExceededBudget: Key over 3h budget."}'), `学校模型 3h 额度已用完${tail}`)
  // 上限不是数字（LiteLLM 有时写 `Max budget: None`）也退回纯文字，不写半截数字
  assert.equal(
    await hintOf('422: {"message":"Budget has been exceeded! Current cost: 30.01, Max budget: None"}'),
    `学校模型额度已用完${tail}`,
  )
  // 科学计数法或异常小数不能截断成错数，统一退回纯文字
  assert.equal(
    await hintOf('422: {"message":"Budget has been exceeded! Current cost: 1.5e-05, Max budget: 30.0"}'),
    `学校模型额度已用完${tail}`,
  )
  assert.equal(
    await hintOf('422: {"message":"Budget has been exceeded! Current cost: 1.5e+05, Max budget: 30.0"}'),
    `学校模型额度已用完${tail}`,
  )
  assert.equal(
    await hintOf('422: {"message":"Budget has been exceeded! Current cost: 30.0, Max budget: 1e-05"}'),
    `学校模型额度已用完${tail}`,
  )
  // 其他字段名包含 spend/limit 子串时不误匹配
  assert.equal(
    await hintOf('422: {"message":"overspend=5, rate_limit=20"}'),
    `学校模型额度已用完${tail}`,
  )
  assert.equal(
    await hintOf('422: {"message":"pre-spend=5, rate-limit=20"}'),
    `学校模型额度已用完${tail}`,
  )
  // 422 但正文没写上述标记：只要带这两个字段，也把平台数值写出来（平台换措辞时不至于又看不到数字）
  assert.equal(await hintOf('422: {"message":"Current cost: 3, Max budget: 9"}'), `学校模型额度已用完${numbers('3.00', '9.00')}${tail}`)
  // 句末自带英文句点时仍正常解析
  assert.equal(
    await hintOf('422: {"message":"ExceededBudget: Key over 3h budget. Spend=$30.1652, Limit=$30.0."}'),
    `学校模型 3h 额度已用完${numbers('30.17', '30.00')}${tail}`,
  )
  // 连字段都没有：仍是纯文字
  assert.equal(await hintOf('ustc-llm API error (422): {"message":"something else"}'), `学校模型额度已用完${tail}`)
})

import { GATEWAY_FORBIDDEN, GATEWAY_KEY_INVALID, gatewayHint, gatewayStatus } from '../lib/gateway-status.js'

test('学校平台按状态码报错：补中文说明和下一步做法，原文保留在后面（遮掉 Key）', async () => {
  const adapter = chunks => ({ stream: async function * () { yield * chunks } })
  const run = async (code, message, extra = {}) => {
    const [chunk] = await collect(withCampusHint(adapter([finish(code, message)]), { probe: probeOf('campus'), LlmError, ...extra }).stream({ model: 'deepseek-flash' }))
    return chunk.reason.failure
  }
  const rate = 'ustc-llm API error (429): {"message":"Rate limit exceeded for api_key: sk-abcdef123. Limit type: requests. Current limit: 20, Remaining: 0. Limit resets at: 2026-12-07 12:40:01 UTC","type":"throttling_error"}'
  const limited = await run('RATE_LIMIT', rate, { now: () => Date.parse('2026-12-07T12:39:30Z') })
  assert.equal(limited.code, 'RATE_LIMIT')
  const clock = new Date('2026-12-07T12:40:01Z')
  const hhmm = `${String(clock.getHours()).padStart(2, '0')}:${String(clock.getMinutes()).padStart(2, '0')}`
  assert.equal(limited.message.split('\n')[0], `请求太频繁了（429），学校模型每个账号每分钟最多 20 次请求。大约 ${hhmm} 恢复，请等一分钟左右再继续。`)
  assert.match(limited.message, /api_key: … Limit type/)
  assert.doesNotMatch(limited.message, /abcdef123/)

  const notFound = await run('INVALID_REQUEST', '404: {"message":"litellm.NotFoundError: model group \'deepseek-flash\' failed"}')
  assert.match(notFound.message, /^「deepseek-flash」暂时没有可用的服务节点（404）/)
  assert.equal(notFound.code, 'INVALID_REQUEST')

  const forbidden = await run('AUTH', 'ustc-llm API error (403): {"message":"The requested model \'x\' is not available for this API key"}')
  assert.equal(forbidden.code, GATEWAY_FORBIDDEN)
  assert.match(forbidden.message, /^你的账号目前不能使用「deepseek-flash」（403）。请在输入框下方的模型列表里换一个模型再试。\nustc-llm API error \(403\)/)

  // 压缩上下文（含切换模型前的压缩）用的是对话原来的模型：没有权限时换模型也没用，要说清楚只能新开对话。
  const compact = async (message, purpose) => {
    const [chunk] = await collect(withCampusHint(adapter([finish('AUTH', message)]), { probe: probeOf('campus'), LlmError }).stream({ model: 'deepseek-v4-flash-ascend1', purpose }))
    return chunk.reason.failure
  }
  const stuck = await compact('ustc-llm API error (403): {"message":"The requested model \'deepseek-v4-flash-ascend1\' is not available for this API key"}', 'compaction')
  assert.equal(stuck.code, GATEWAY_FORBIDDEN)
  assert.match(stuck.message, /^你的账号目前不能使用「deepseek-v4-flash-ascend1」（403）。这个对话较长，.*请新开一个对话。\nustc-llm API error \(403\)/)
  assert.doesNotMatch(stuck.message, /换一个模型再试/)
  assert.match((await compact('403: {"message":"not available"}', 'knowledge-studio')).message, /请在输入框下方的模型列表里换一个模型再试/, '其他辅助请求照常提示换模型')

  let refreshed = 0
  const expired = await run('AUTH', 'ustc-llm API error (401): {"message":"Authentication Error, Invalid proxy server token passed. Received API Key = sk-...wxyz"}', { onKeyInvalid: () => { refreshed++ } })
  assert.equal(expired.code, GATEWAY_KEY_INVALID)
  assert.doesNotMatch(expired.message, /sk-|API error/, '401 原文不保留')
  assert.match(expired.message, /^学校模型的访问凭据已失效（401）/)
  assert.match(expired.message, /llm\.ustc\.edu\.cn/)
  assert.doesNotMatch(expired.message, /退出后重新登录/)
  assert.equal(refreshed, 1)

  assert.match((await run('INVALID_REQUEST', 'ustc-llm API error (413): payload too large')).message, /^这次发送的内容太大（413）/)
  assert.match((await run('INVALID_REQUEST', 'ustc-llm API error (400): {"message":"litellm.BadRequestError"}')).message, /^学校模型平台没能处理这次请求（400）/)
  assert.match((await run('SERVER', 'ustc-llm API error (503): upstream connect error')).message, /^学校模型平台暂时出了点问题（503），已经自动重试过/)
  assert.match((await run('PI_AI_ERROR', 'ustc-llm API error (422): {"message":"something else"}')).message, /^学校模型额度已用完/)
  // 没有状态码的报错不动（平台推理引擎出错除外，见下一个测试）
  assert.equal((await run('PI_AI_ERROR', 'Response incomplete without a provider reason')).message, 'Response incomplete without a provider reason')
})

test('抛出的错误同样处理，已补过说明的不重复补；预先准备的调用也带上模型名', async () => {
  const thrown = { async * stream() { throw new LlmError('ustc-llm API error (401): bad key', 'AUTH') } }
  let refreshed = 0
  await assert.rejects(collect(withCampusHint(thrown, { probe: probeOf('campus'), LlmError, onKeyInvalid: () => { refreshed++ } }).stream({})),
    error => error instanceof LlmError && error.code === GATEWAY_KEY_INVALID && error.message.startsWith('学校模型的访问凭据已失效') && error.cause.message.includes('401'))
  assert.equal(refreshed, 1)
  const once = withCampusHint(withCampusHint({ stream: async function * () { yield finish('RATE_LIMIT', '429: {"message":"Rate limit exceeded"}') } }, { probe: probeOf('campus'), LlmError }), { probe: probeOf('campus'), LlmError })
  const [chunk] = await collect(once.stream({}))
  assert.equal(chunk.reason.failure.message.match(/请求太频繁了/g).length, 1)
  const prepared = withCampusHint({ async prepareCall() { return { stream: async function * () { yield finish('INVALID_REQUEST', '404: no upstream') } } } }, { probe: probeOf('campus'), LlmError })
  const call = await prepared.prepareCall('ustc-llm', 'glm-5.3-flash')
  const [notFound] = await collect(call.stream({}))
  assert.match(notFound.reason.failure.message, /^「glm-5.3-flash」暂时没有可用的服务节点/)
})

test('状态码识别', () => {
  assert.equal(gatewayStatus('ustc-llm API error (429): {}'), 429)
  assert.equal(gatewayStatus('422: {"message":"x"}'), 422)
  assert.equal(gatewayStatus('提示\n503: upstream'), 503)
  assert.equal(gatewayStatus('took 300000ms'), 0)
  assert.equal(gatewayStatus('404 {"error":{}}'), 404)
  assert.equal(gatewayHint('404 is mentioned later'), null)
  assert.equal(gatewayHint('Request timed out.'), null)
})

test('对话用的模型已下线或改名（UNKNOWN_MODEL）：准备阶段和流里都补中文说明，原文保留，只补一次', async () => {
  const raw = 'pi-ai provider "ustc-llm" has no configured model "deepseek-v4-flash"'
  const hint = /^这个对话用的「deepseek-v4-flash」已经下线或改了名字.*换一个模型.*新开一个对话。\n/s
  const failing = { async prepareCall() { throw new LlmError(raw, 'UNKNOWN_MODEL') } }
  await assert.rejects(withCampusHint(failing, { probe: probeOf('off-campus'), LlmError }).prepareCall('ustc-llm', 'deepseek-v4-flash'),
    error => error instanceof LlmError && error.code === 'UNKNOWN_MODEL' && hint.test(error.message) && error.message.endsWith(raw)
      && !error.message.includes('iWAN') && error.cause.message === raw)
  const streamed = withCampusHint({ stream: async function * () { yield finish('UNKNOWN_MODEL', raw) } }, { probe: probeOf('campus'), LlmError })
  const [chunk] = await collect(withCampusHint(streamed, { probe: probeOf('campus'), LlmError }).stream({}))
  assert.match(chunk.reason.failure.message, hint)
  assert.equal(chunk.reason.failure.message.match(/这个对话用的/g).length, 1)
  assert.equal(chunk.reason.failure.code, 'UNKNOWN_MODEL')
})

test('准备阶段的其他失败与取消原样抛出', async () => {
  const other = new LlmError('something else', 'INVALID_CONFIG')
  await assert.rejects(withCampusHint({ async prepareCall() { throw other } }, { probe: probeOf('campus'), LlmError }).prepareCall('ustc-llm', 'm'), error => error === other)
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
  await assert.rejects(withCampusHint({ async prepareCall() { throw abort } }, { probe: probeOf('campus'), LlmError }).prepareCall('ustc-llm', 'm'), error => error === abort)
})

test('平台推理引擎出错（不带状态码）：补中文说明，原文保留，不探测校园网，只补一次', async () => {
  const responses = 'stream_error: Stream error: engine finished the request with an error (see engine logs)'
  const litellm = 'litellm.APIConnectionError: APIConnectionError: OpenAIException - Stream error: engine core reported fatal failure'
  const hint = '学校模型平台上「glm-5.3-flash」的推理服务出错，这次没能生成回复，已经自动重试过。请稍后再试，或先换一个模型；反复出现请点「提交给学校排查」。'
  for (const raw of [responses, litellm]) {
    assert.deepEqual(gatewayHint(raw, { model: 'glm-5.3-flash' }), { status: 0, keepRaw: true, hint })
  }
  assert.equal(gatewayHint('Response incomplete without a provider reason'), null)
  let probed = 0
  const probe = { check: async () => { probed++; return 'off-campus' } }
  const adapter = { stream: async function * () { yield finish('SERVER', responses) } }
  const [chunk] = await collect(withCampusHint(adapter, { probe, LlmError }).stream({ model: 'glm-5.3-flash' }))
  assert.equal(chunk.reason.failure.code, 'SERVER')
  assert.equal(chunk.reason.failure.message, `${hint}\n${responses}`)
  assert.equal(probed, 0)
  const again = { stream: async function * () { yield finish('SERVER', chunk.reason.failure.message) } }
  assert.equal((await collect(withCampusHint(again, { probe, LlmError }).stream({ model: 'glm-5.3-flash' })))[0].reason.failure.message, `${hint}\n${responses}`)
})
