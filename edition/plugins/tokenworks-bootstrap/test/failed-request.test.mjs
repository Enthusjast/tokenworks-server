import test from 'node:test'
import assert from 'node:assert/strict'
import { createFailedRequestStore, withRequestCapture, requestBody } from '../lib/failed-request.js'

const collect = async stream => { const out = []; try { for await (const chunk of stream) out.push(chunk) } catch {} return out }
const fail = { type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT', message: 'x' } } }
const ok = { type: 'finish', reason: { kind: 'completed' } }
const image = { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/png', bytes: 2048, width: 640, height: 480, name: '我的截图.png' } }
const options = {
  sessionId: 's1', provider: 'ustc-llm', model: 'deepseek-flash', reasoningEffort: 'high', system: 'SYSTEM + AGENTS.md',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }, image, { type: 'file', attachment: { attachmentId: 'f', name: 'a.pdf', bytes: 9, mediaType: 'application/pdf' } }] }],
  tools: [{ name: 'write', description: 'd', parameters: { type: 'object' } }], signal: new AbortController().signal,
}

test('失败的请求按会话记下，成功一次清掉', async () => {
  const store = createFailedRequestStore({ now: () => 5 })
  const adapterOf = chunks => ({ async * stream() { yield* chunks } })
  await collect(withRequestCapture(adapterOf([fail]), store).stream(options))
  const got = store.get('s1')
  assert.equal(got.code, 'TIMEOUT')
  assert.equal(got.request.system, 'SYSTEM + AGENTS.md')
  assert.deepEqual(got.request.tools, options.tools)
  await collect(withRequestCapture(adapterOf([ok]), store).stream(options))
  assert.equal(store.get('s1'), null)
})

test('抛出也记下；用户取消不记', async () => {
  const store = createFailedRequestStore()
  const thrower = error => ({ async * stream() { throw error } })
  await collect(withRequestCapture(thrower(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })), store).stream(options))
  assert.equal(store.get('s1').code, 'TIMEOUT')
  await collect(withRequestCapture(thrower(Object.assign(new Error('a'), { name: 'AbortError' })), store).stream({ ...options, sessionId: 's2' }))
  assert.equal(store.get('s2'), null)
})

test('图片、文件只留类型、大小、尺寸，不带编号和文件名', () => {
  const body = requestBody(options)
  assert.deepEqual(body.messages[0].content[1], { type: 'image', mediaType: 'image/png', bytes: 2048, width: 640, height: 480 })
  assert.deepEqual(body.messages[0].content[2], { type: 'file', mediaType: 'application/pdf', bytes: 9 })
  assert.equal('signal' in body, false)
  assert.equal(JSON.stringify(body).includes('我的截图'), false)
})

test('运行时换成说明文字的附件：抹掉文件名、哈希和本机路径', () => {
  // dsh-llm 在调用适配器前已把文件块换成这几种文字（content.ts）。
  const file = '[File "成绩单 \\"终稿\\".pdf" (1234 bytes, sha256:0a1b2c3d): verbatim read-only copy saved at "/data/zhangsan/att/0a1b.pdf". Read that path with your file tools when its contents are needed.]'
  const missing = '[File "a.docx" (9 bytes, sha256:deadbeef) was uploaded, but the current execution environment cannot access a readable path.]'
  const image = 'Image "截图.png" (sha256:' + 'ab'.repeat(32) + '); request preview 640x480px. Normalized copy (read-only; may be resized or re-encoded): "D:\\\\资料\\\\张三\\\\x.png" (640x480px, image/png).'
  const omitted = '[image omitted to fit request image limits; sha256:' + 'cd'.repeat(32) + '. No local normalized image path is available.]'
  const textOnly = '[image omitted because this model accepts text only; attachment sha256:0a1b2c3d]'
  const body = requestBody({ ...options, system: 'keep sha256:feed as is', messages: [{ role: 'user', content: [file, missing, image, omitted, textOnly, '普通文字 "引号" 不动'].map(text => ({ type: 'text', text })) }] })
  const texts = body.messages[0].content.map(block => block.text)
  assert.equal(texts[0], '[File (1234 bytes): verbatim read-only copy saved at "…". Read that path with your file tools when its contents are needed.]')
  assert.equal(texts[1], '[File (9 bytes) was uploaded, but the current execution environment cannot access a readable path.]')
  assert.equal(texts[2], 'Image (attachment); request preview 640x480px. Normalized copy (read-only; may be resized or re-encoded): "…" (640x480px, image/png).')
  assert.equal(texts[3], '[image omitted to fit request image limits; (attachment). No local normalized image path is available.]')
  assert.equal(texts[4], '[image omitted because this model accepts text only; attachment]')
  assert.equal(texts[5], '普通文字 "引号" 不动')
  assert.equal(body.system, 'keep sha256:feed as is')
  for (const leak of ['成绩单', 'zhangsan', '张三', '截图', '0a1b2c3d', 'abab']) assert.equal(JSON.stringify(body.messages).includes(leak), false, leak)
})

test('起标题、压缩等旁路请求不记也不清；换账号时清空', async () => {
  const store = createFailedRequestStore()
  const adapterOf = chunks => ({ async * stream() { yield* chunks } })
  await collect(withRequestCapture(adapterOf([fail]), store).stream(options))
  await collect(withRequestCapture(adapterOf([ok]), store).stream({ ...options, purpose: 'session-title' }))
  assert.equal(store.get('s1').request.messages.length, 1)
  await collect(withRequestCapture(adapterOf([fail]), store).stream({ ...options, purpose: 'compaction', messages: [] }))
  assert.equal(store.get('s1').request.messages.length, 1)
  store.clear()
  assert.equal(store.get('s1'), null)
})

test('requestBody 与 withRequestCapture 按 (provider, model) 记录协议 api，且不泄露凭据', async () => {
  assert.equal('api' in requestBody(options), false)
  assert.equal(requestBody(options, { api: 'openai-responses' }).api, 'openai-responses')
  assert.equal('api' in requestBody(options, { api: '' }), false)

  const store = createFailedRequestStore({ now: () => 42 })
  const resolveApi = (provider, model) => provider === 'ustc-llm' && model === 'gpt-resp' ? 'openai-responses' : 'openai-completions'
  const adapterOf = (chunks, thrown) => ({
    async * stream() { yield* chunks; if (thrown) throw thrown },
    async prepareCall() { return { model: { id: 'gpt-resp' }, stream: opts => this.stream(opts) } },
  })
  const respOptions = { ...options, model: 'gpt-resp', headers: { authorization: 'Bearer secret-key' } }

  await collect(withRequestCapture(adapterOf([fail]), store, { resolveApi }).stream(respOptions))
  const captured = store.get('s1')
  assert.equal(captured.request.api, 'openai-responses')
  assert.equal(JSON.stringify(captured).includes('secret-key'), false)

  // prepareCall 返回的 stream 与抛出路径同样记录 api
  const prepared = await withRequestCapture(adapterOf([], Object.assign(new Error('boom'), { code: 'SERVER' })), store, { resolveApi }).prepareCall('ustc-llm', 'deepseek-flash')
  await collect(prepared.stream({ ...options, sessionId: 's2', model: 'deepseek-flash' }))
  assert.equal(store.get('s2').request.api, 'openai-completions')
  assert.equal(store.get('s2').code, 'SERVER')

  // resolveApi 抛错不影响失败请求记录
  await collect(withRequestCapture(adapterOf([fail]), store, { resolveApi: () => { throw new Error('bad') } }).stream({ ...options, sessionId: 's3' }))
  assert.equal('api' in store.get('s3').request, false)
})
