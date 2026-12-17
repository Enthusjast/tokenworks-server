import test from 'node:test'
import assert from 'node:assert/strict'
import { withGatewayFailures, imageOverflow, isResponsesServerError, timeoutKind, timeoutDetail, IMAGE_OFFLOAD_REQUIRED } from '../lib/gateway-failures.js'

class LlmError extends Error {
  constructor(message, code, options = {}) { super(message, options); this.code = code; this.failure = { message, code, ...options } }
}
const request = { provider: 'ustc-llm', model: 'qwen3.8-flash-next' }
const finish = failure => ({ type: 'finish', reason: { kind: 'error', failure } })
const collect = async stream => { const out = []; for await (const chunk of stream) out.push(chunk); return out }
const adapterOf = (chunks, thrown) => ({
  async * stream() { yield* chunks; if (thrown) throw thrown },
  async prepareCall() { return { model: { id: 'm' }, stream: () => this.stream() } },
  other: () => 'kept',
})

test('网关图片超限的两种措辞都换算出要移出的张数', () => {
  assert.equal(imageOverflow('400: {"message":"litellm.BadRequestError: OpenAIException - Invalid multimodal request: the request carries 27 image items, above this model\'s limit of 10 (the model spec)'), 17)
  assert.equal(imageOverflow('supports at most 10 image inputs; got 11'), 1)
  assert.equal(imageOverflow('carries 10 image items, above this model\'s limit of 10'), 0)
  assert.equal(imageOverflow('Connection error.'), 0)
  assert.equal(imageOverflow(undefined), 0)
})

test('超时分流空闲与等不到响应，其他错误码不算', () => {
  assert.equal(timeoutKind({ code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 300000ms 模型长时间没有输出' }), 'idle')
  assert.equal(timeoutKind({ code: 'TIMEOUT', message: 'Request timed out.' }), 'request')
  assert.equal(timeoutKind({ code: 'TRANSPORT', message: 'stream idle timeout after 1ms' }), null)
})

test('finish 里的图片超限改成 IMAGE_OFFLOAD_REQUIRED 并带张数，其余消息原样转发', async () => {
  const text = { type: 'text-delta', text: 'hi' }
  const overflow = finish({ code: 'INVALID_REQUEST', message: 'the request carries 12 image items, above this model\'s limit of 10', status: 400 })
  const wrapped = withGatewayFailures(adapterOf([text, overflow]), { LlmError })
  const [first, last] = await collect(wrapped.stream(request))
  assert.equal(first, text)
  assert.deepEqual(last.reason.failure, { code: IMAGE_OFFLOAD_REQUIRED, offloadImages: 2, message: overflow.reason.failure.message, status: 400 })
  // prepareCall 返回的 stream 同样处理；其他方法照旧
  const prepared = await wrapped.prepareCall('ustc-llm', 'm')
  assert.equal((await collect(prepared.stream(request)))[1].reason.failure.offloadImages, 2)
  assert.equal(wrapped.other(), 'kept')
  // 已经是 IMAGE_OFFLOAD_REQUIRED 的不再改
  const native = finish({ code: IMAGE_OFFLOAD_REQUIRED, offloadImages: 5, message: 'supports at most 10 image inputs; got 11' })
  assert.equal((await collect(withGatewayFailures(adapterOf([native]), { LlmError }).stream(request)))[0], native)
})

test('抛出的图片超限同样转换；其他异常原样抛出', async () => {
  const thrown = new LlmError('carries 13 image items, above this model\'s limit of 10', 'INVALID_REQUEST')
  await assert.rejects(collect(withGatewayFailures(adapterOf([], thrown), { LlmError }).stream(request)),
    error => error.code === IMAGE_OFFLOAD_REQUIRED && error.failure.offloadImages === 3 && error.cause === thrown)
  const other = new LlmError('Connection error.', 'TRANSPORT')
  await assert.rejects(collect(withGatewayFailures(adapterOf([], other), { LlmError }).stream(request)), error => error === other)
})

test('超时（finish 或抛出）按种类回调，带路由与模型；回调出错不影响对话', async () => {
  const seen = []
  const onTimeout = (...args) => seen.push(args)
  const idle = finish({ code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 300000ms' })
  assert.deepEqual(await collect(withGatewayFailures(adapterOf([idle]), { LlmError, onTimeout }).stream(request)), [idle])
  await assert.rejects(collect(withGatewayFailures(adapterOf([], new LlmError('Request timed out.', 'TIMEOUT')), { LlmError, onTimeout }).stream(request)))
  await collect(withGatewayFailures(adapterOf([finish({ code: 'TRANSPORT', message: 'terminated' })]), { LlmError, onTimeout }).stream(request))
  assert.deepEqual(seen.map(args => args.slice(0, 3)), [['idle', 'ustc-llm', 'qwen3.8-flash-next'], ['request', 'ustc-llm', 'qwen3.8-flash-next']])
  assert.equal(seen[0][3].phase, 'no-output')
  const broken = withGatewayFailures(adapterOf([idle]), { LlmError, onTimeout: () => { throw new Error('report down') } })
  assert.deepEqual(await collect(broken.stream(request)), [idle])
})

test('超时上下文：只有分档词，卡在哪一步按最后收到的输出', async () => {
  let clock = 1_000
  const seen = []
  const chunks = [{ type: 'reasoning-delta', index: 0, text: 'x' }, { type: 'tool-call-delta', index: 1, id: 't', argumentsDelta: '{' },
    finish({ code: 'TIMEOUT', message: 'pi-ai stream idle timeout after 300000ms' })]
  const adapter = { async * stream() { for (const chunk of chunks) { clock += 100_000; yield chunk } } }
  const req = { ...request, sessionId: 's1', reasoningEffort: 'high', system: 'x'.repeat(70_000), messages: [], tools: [{ name: 'write' }] }
  const wrapped = withGatewayFailures(adapter, { LlmError, now: () => clock, onTimeout: (...args) => seen.push(args[3]) })
  await collect(wrapped.stream(req))
  await collect(wrapped.stream(req))
  assert.deepEqual(seen[0], { wait: 'gt5m', phase: 'tool-args', effort: 'high', input: '64-128k', attempt: '1', tools: 'yes' })
  assert.equal(seen[1].attempt, '2', '同一会话连着失败，第二次')
  await collect(withGatewayFailures({ async * stream() { yield { type: 'finish', reason: { kind: 'completed' } } } }, { LlmError }).stream(req))
})

test('超时上下文：推理强度认不出记 default，没有工具记 no', () => {
  const detail = timeoutDetail({ startedAt: 0, now: 20_000, phase: 'text', request: { reasoningEffort: 'Max Effort!', messages: [] }, attempt: 5 })
  assert.deepEqual(detail, { wait: 'lt30s', phase: 'text', effort: 'default', input: 'lt16k', attempt: '3+', tools: 'no' })
})

test('Responses API response.failed 的 server_error / internal_error 在 finish 与 catch 路径均改写为 SERVER', async () => {
  assert.equal(isResponsesServerError({ code: 'PI_AI_ERROR', message: 'server_error: upstream failed' }), true)
  assert.equal(isResponsesServerError({ code: 'PI_AI_ERROR', message: 'Internal_Error: transient' }), true)
  assert.equal(isResponsesServerError({ code: 'PI_AI_ERROR', message: 'invalid_request_error: bad input' }), false)
  assert.equal(isResponsesServerError({ code: 'INVALID_REQUEST', message: 'server_error: wrong code' }), false)

  // finish error 路径
  const failChunk = finish({ code: 'PI_AI_ERROR', message: 'server_error: backend overloaded' })
  const wrappedFinish = withGatewayFailures(adapterOf([failChunk]), { LlmError })
  const [out] = await collect(wrappedFinish.stream(request))
  assert.equal(out.reason.failure.code, 'SERVER')
  assert.equal(out.reason.failure.message, 'server_error: backend overloaded')

  // prepareCall 返回的 stream 同样改写
  const prepared = await wrappedFinish.prepareCall('ustc-llm', 'm')
  assert.equal((await collect(prepared.stream(request)))[0].reason.failure.code, 'SERVER')

  // 非瞬时服务端错误的 PI_AI_ERROR 保持原样
  const otherChunk = finish({ code: 'PI_AI_ERROR', message: 'context_length_exceeded: too long' })
  assert.equal((await collect(withGatewayFailures(adapterOf([otherChunk]), { LlmError }).stream(request)))[0], otherChunk)

  // catch 抛出路径
  const thrown = new LlmError('internal_error: worker crashed', 'PI_AI_ERROR')
  await assert.rejects(
    collect(withGatewayFailures(adapterOf([], thrown), { LlmError }).stream(request)),
    error => error.code === 'SERVER' && error.message === 'internal_error: worker crashed' && error.cause === thrown,
  )
})

test('imageOverflow 同时兼容原有两种措辞与 Responses input_image 措辞', () => {
  assert.equal(imageOverflow('the request carries 14 input_image items, above this model\'s limit of 10'), 4)
  assert.equal(imageOverflow('supports at most 10 input_image inputs; got 13'), 3)
})

test('平台推理引擎在流里报错（stream_error / LiteLLM 包装的 Stream error: engine …）改写为可重试的 SERVER', async () => {
  const responses = 'stream_error: Stream error: engine finished the request with an error (see engine logs)'
  const fatal = 'stream_error: Stream error: engine core reported fatal failure'
  const litellm = 'litellm.APIConnectionError: APIConnectionError: OpenAIException - Stream error: engine core reported fatal failure'
  for (const message of [responses, fatal, litellm]) assert.equal(isResponsesServerError({ code: 'PI_AI_ERROR', message }), true, message)
  // 只改 PI_AI_ERROR；别的码、别的措辞不动
  assert.equal(isResponsesServerError({ code: 'INVALID_REQUEST', message: responses }), false)
  assert.equal(isResponsesServerError({ code: 'PI_AI_ERROR', message: 'Response incomplete without a provider reason' }), false)
  assert.equal(isResponsesServerError({ code: 'PI_AI_ERROR', message: 'my_stream_error: x' }), false)

  const chunk = finish({ code: 'PI_AI_ERROR', message: responses, requestId: 'resp-abc' })
  const [out] = await collect(withGatewayFailures(adapterOf([chunk]), { LlmError }).stream(request))
  assert.deepEqual(out.reason.failure, { code: 'SERVER', message: responses, requestId: 'resp-abc' })
  const thrown = new LlmError(litellm, 'PI_AI_ERROR')
  await assert.rejects(collect(withGatewayFailures(adapterOf([], thrown), { LlmError }).stream(request)), error => error.code === 'SERVER' && error.cause === thrown)
})

test('retry policy on the school route retries SERVER, so the rewritten engine error is retried', async () => {
  const { RETRYABLE_CODES } = await import('../lib/provider-config.js')
  assert.ok(RETRYABLE_CODES.includes('SERVER'))
  assert.ok(!RETRYABLE_CODES.includes('PI_AI_ERROR'))
})
