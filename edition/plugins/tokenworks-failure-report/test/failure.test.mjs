import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_BYTES, MAX_REQUEST_BYTES, buildFailureRecord, buildRequestRecord, reportableFailure, turnEvents } from '../lib/turn-record.js'
import { appVersion, createFailureService } from '../lib/failure-service.js'

const empty = { kind: 'error', error: { code: 'EMPTY_RESPONSE', message: 'model "deepseek-v4-flash" returned a completed response with no content' } }
let seq = 0
const ev = (type, data) => ({ type, seq: seq++, time: 1_761_638_950_000 + seq, data })

function log({ reason = empty, toolOutput = 'ok', userText = '帮我总结这篇论文' } = {}) {
  seq = 0
  return [
    ev('turn/start', { turn: 0 }), ev('user/message', { content: '上一轮' }), ev('turn/end', { turn: 0, reason: { kind: 'completed' } }),
    ev('turn/start', { turn: 1 }),
    ev('system/message', { turn: 1, step: 0, message: { content: 'system prompt' } }),
    ev('request/header', { header: { config: { provider: 'ustc-llm', model: 'deepseek-v4-flash' }, tools: [{ name: 'read', description: 'x'.repeat(5000), parameters: {} }] }, reason: 'initial' }),
    ev('user/message', { content: userText }),
    ev('user/message', { source: { kind: 'skill' }, content: [{ type: 'text', text: 'AGENTS.md secret notes' }] }),
    ev('tool/call', { turn: 1, step: 0, callId: 'c1', name: 'read', arguments: '{"path":"a.pdf"}' }),
    ev('tool/result', { turn: 1, step: 0, message: { content: toolOutput } }),
    ev('assistant/message', { turn: 1, step: 1, message: { content: [{ type: 'reasoning', text: 'private thinking' }, { type: 'text', text: '回复' }] } }),
    ev('assistant/attempt', { turn: 1, step: 1, stream: [{ type: 'reasoning-chunks', texts: ['think', 'ing'] }, { type: 'text-chunks', texts: ['回', '复'] }, { kind: 'done', replay: { response: { responseId: 'chatcmpl-abc123', stopReason: 'stop' } } }] }),
    ev('turn/end', { turn: 1, reason }),
    ev('turn/start', { turn: 2 }),
  ]
}

const input = events => ({ events, sessionId: 'ses_1', turn: 1, version: '0.2.106', os: 'darwin', arch: 'arm64' })

test('only platform errors are reportable', () => {
  assert.deepEqual(reportableFailure(empty), { code: 'EMPTY_RESPONSE', message: empty.error.message })
  for (const code of ['ABORTED', 'AUTH', 'QUOTA', 'ACCOUNT_QUOTA', 'CONTEXT_WINDOW_EXCEEDED']) {
    assert.equal(reportableFailure({ kind: 'error', error: { code, message: 'x' } }), null)
  }
  // 网关额度用完：官方归为 PI_AI_ERROR，也不显示提交按钮
  const budget = '学校模型 3h 额度已用完，请等额度恢复后再试；点左下角账户可查看剩余用量和恢复时间。\n422: {"error":"ExceededBudget: Key over 3h budget. Spend=$30.1, Limit=$30.0"}'
  assert.equal(reportableFailure({ kind: 'error', error: { code: 'PI_AI_ERROR', message: budget } }), null)
  const total = 'ustc-llm API error (422): {"message":"Budget has been exceeded! Key=sk-x Current cost: 47.3, Max budget: 30.0","type":"budget_exceeded","param":null,"code":"422"}'
  assert.equal(reportableFailure({ kind: 'error', error: { code: 'PI_AI_ERROR', message: total } }), null)
  assert.equal(reportableFailure({ kind: 'error', error: { code: 'PI_AI_ERROR', message: `学校模型额度已用完，请等额度恢复后再试；点左下角账户可查看剩余用量和恢复时间。\n${total}` } }), null)
  assert.deepEqual(reportableFailure({ kind: 'error', error: { code: 'PI_AI_ERROR', message: '500 budget service down' } }), { code: 'PI_AI_ERROR', message: '500 budget service down' })
  // 学校平台按状态码报的错：401/403/413/422/429 原因明确，不出提交按钮；400/404/5xx 仍可提交
  const gate = (code, message) => reportableFailure({ kind: 'error', error: { code, message } })
  for (const [code, message] of [
    ['RATE_LIMIT', '请求太频繁了（429），学校模型每个账号每分钟最多 20 次请求。请等一分钟左右再继续。\nustc-llm API error (429): {"message":"Rate limit exceeded"}'],
    ['RATE_LIMIT', '429: {"message":"Rate limit exceeded for api_key: …"}'],
    ['INVALID_REQUEST', '这次发送的内容太大（413）…\nustc-llm API error (413): payload too large'],
    ['PI_AI_ERROR', 'ustc-llm API error (422): {"message":"other wording"}'],
    ['GATEWAY_KEY_INVALID', '学校模型的访问凭据已失效（401），正在尝试重新获取配置。'],
    ['GATEWAY_FORBIDDEN', '你的账号目前不能使用「x」（403）。\nustc-llm API error (403): {}'],
  ]) assert.equal(gate(code, message), null, message)
  for (const [code, message] of [
    ['INVALID_REQUEST', '「deepseek-flash」暂时没有可用的服务节点（404）…\n404: {"message":"litellm.NotFoundError"}'],
    ['SERVER', '学校模型平台暂时出了点问题（503）…\nustc-llm API error (503): upstream connect error'],
    ['INVALID_REQUEST', 'ustc-llm API error (400): {"message":"bad"}'],
  ]) assert.deepEqual(gate(code, message), { code, message })
  assert.equal(reportableFailure({ kind: 'completed' }), null)
  assert.equal(reportableFailure({ kind: 'aborted', reason: {} }), null)
  assert.equal(reportableFailure({ kind: 'error', error: { message: 'x'.repeat(5000) } }).message.length, 4000)
})

test('takes exactly the failed turn', () => {
  const slice = turnEvents(log(), 1)
  assert.equal(slice[0].type, 'turn/start')
  assert.equal(slice.at(-1).type, 'turn/end')
  assert.ok(!slice.some(event => event.data?.content === '上一轮'))
})

test('builds the envelope with model, response ids and tool names only', () => {
  const { body, bytes, eventCount } = buildFailureRecord(input(log()))
  assert.equal(body.schemaVersion, 1)
  assert.deepEqual(body.failure, { code: 'EMPTY_RESPONSE', message: empty.error.message })
  assert.equal(body.model, 'deepseek-v4-flash')
  assert.deepEqual(body.responseIds, ['chatcmpl-abc123'])
  assert.equal(body.sessionId, 'ses_1')
  assert.equal(body.turn, 1)
  assert.equal(eventCount, 10)
  assert.equal(body.truncated, false)
  assert.deepEqual(body.events.find(event => event.type === 'request/header').data.header.tools, ['read'])
  assert.ok(bytes < MAX_BYTES)
})

test('system prompt, injected context and reasoning are sent as lengths only', () => {
  const { body } = buildFailureRecord(input(log()))
  const text = JSON.stringify(body.events)
  for (const secret of ['system prompt', 'AGENTS.md secret', 'private thinking', '"think"']) assert.ok(!text.includes(secret), secret)
  assert.deepEqual(body.events.find(event => event.type === 'system/message').data.message.content, [{ type: 'omitted', chars: 13 }])
  assert.deepEqual(body.events.find(event => event.data?.source?.kind === 'skill').data.content, [{ type: 'omitted', chars: 22 }])
  const reply = body.events.find(event => event.type === 'assistant/message').data.message.content
  assert.deepEqual(reply, [{ type: 'reasoning', omitted: true, chars: 16 }, { type: 'text', text: '回复' }])
  const stream = body.events.find(event => event.type === 'assistant/attempt').data.stream
  assert.deepEqual(stream.slice(0, 2), [{ type: 'reasoning-chunks', omitted: true, chars: 8 }, { type: 'text-chunks', texts: ['回', '复'] }])
  // The user's own message is still sent.
  assert.ok(text.includes('帮我总结这篇论文'))
})

test('tool output is cut at 2KB and marked truncated', () => {
  const { body } = buildFailureRecord(input(log({ toolOutput: 'y'.repeat(10_000) })))
  const result = body.events.find(event => event.type === 'tool/result').data.message.content
  assert.ok(result.startsWith('y'.repeat(2048)) && result.includes('原长 10000'))
  assert.equal(body.truncated, true)
})

test('huge turns stay under the size cap', () => {
  seq = 0
  const events = [ev('turn/start', { turn: 1 })]
  for (let i = 0; i < 1500; i++) events.push(ev('tool/result', { turn: 1, step: i, message: { content: 'z'.repeat(3000) } }))
  events.push(ev('turn/end', { turn: 1, reason: empty }))
  const { body, bytes } = buildFailureRecord(input(events))
  assert.ok(bytes <= MAX_BYTES)
  assert.equal(body.truncated, true)
  assert.equal(body.events.at(-1).type, 'turn/end')
})

test('oversized event arrays keep the start and the longest fitting suffix', () => {
  seq = 0
  const events = [ev('turn/start', { turn: 1 })]
  const content = Array(20).fill('中🙂\n"'.repeat(24))
  for (let i = 0; i < 70; i++) events.push(ev('tool/result', { step: i, content }))
  events.push(ev('turn/end', { turn: 1, reason: empty }))
  const { body, bytes, eventCount } = buildFailureRecord(input(events))
  assert.equal(eventCount, events.length)
  assert.equal(body.truncated, true)
  assert.equal(bytes, Buffer.byteLength(JSON.stringify(body)))
  assert.ok(bytes <= MAX_BYTES)
  const firstKept = body.events[1].seq
  assert.ok(firstKept > 1)
  assert.deepEqual(body.events, [events[0], ...events.slice(firstKept)])
  assert.ok(bytes + Buffer.byteLength(JSON.stringify(events[firstKept - 1])) + 1 > MAX_BYTES)
})

test('not reportable turns build nothing', () => {
  assert.equal(buildFailureRecord(input(log({ reason: { kind: 'completed' } }))), null)
  assert.equal(buildFailureRecord({ ...input(log()), turn: 2 }), null)
})

test('app version comes from the desktop product header', () => {
  assert.equal(appVersion({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.106' }), '0.2.106')
  assert.equal(appVersion({ TOKENWORKS_USER_AGENT_PRODUCT: 'bad value' }), '0.0.0')
  assert.equal(appVersion({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.205-test.20261128.8' }), '0.2.205-test.20261128.8')
  // 只认桌面壳给的 TokenWorks 记号（edition/shared/product-agent.mjs）。
  assert.equal(appVersion({ TOKENWORKS_USER_AGENT_PRODUCT: 'Other/1.0.0' }), '0.0.0')
  // 旧底座的变量不再读。
  assert.equal(appVersion({ EDUWORK_USER_AGENT_PRODUCT: 'TokenWorks/0.2.106' }), '0.0.0')
})

function service({ status = 201, json = { id: '3f2a9c0d1b7e4a55' }, events = log(), submit } = {}) {
  const sent = []
  const svc = createFailureService({
    getSession: id => id === 'ses_1' ? { snapshotEvents: () => events } : undefined,
    getBootstrap: () => ({
      submitFailure: submit ?? (async body => { sent.push(JSON.parse(body)); return { status, json: async () => json } }),
    }),
    env: { TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.106' }, platform: 'darwin', arch: 'arm64',
  })
  return { svc, sent }
}
const req = (extra = {}) => JSON.stringify({ sessionId: 'ses_1', turn: 1, language: 'zh', ...extra })

// 先预览拿凭据，再带着凭据提交。
const confirmed = (svc, extra = {}) => req({ ...extra, token: svc.preview(req(extra)).token })

test('preview reports size and the exact content without sending', async () => {
  const { svc, sent } = service()
  const value = svc.preview(req())
  assert.equal(value.ready, true)
  assert.match(value.token, /^[A-Za-z0-9_-]{43}$/)
  assert.ok(value.bytes > 0 && value.eventCount === 10)
  assert.equal(sent.length, 0)
  await svc.submit(req({ token: value.token }))
  assert.deepEqual(JSON.parse(value.content), sent[0], 'the preview shows what is sent')
})

test('submit sends once and remembers the id', async () => {
  const { svc, sent } = service()
  assert.deepEqual(await svc.submit(confirmed(svc)), { ok: true, id: '3f2a9c0d1b7e4a55', message: null })
  assert.deepEqual(await svc.submit(req()), { ok: true, id: '3f2a9c0d1b7e4a55', message: null })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].version, '0.2.106')
  assert.equal(svc.preview(req()).submittedId, '3f2a9c0d1b7e4a55')
})

test('submit requires a one-time token from a preview of the same turn and content', async () => {
  const events = log()
  const { svc, sent } = service({ events })
  // 没有预览、伪造的、别的轮次的凭据都不发。
  assert.match((await svc.submit(req())).message, /重新打开预览/)
  assert.equal((await svc.submit(req({ token: 'A'.repeat(43) }))).ok, false)
  const token = svc.preview(req()).token
  assert.equal((await svc.submit(req({ sessionId: 'ses_2', token }))).ok, false)
  // 校验失败的凭据已作废。
  assert.equal((await svc.submit(req({ token }))).ok, false)
  // 预览之后内容变了：拒绝。
  const changed = svc.preview(req()).token
  // 换掉第 1 轮的用户消息（模拟预览后会话内容被改写）。
  events.splice(6, 1, log({ userText: '另一段内容' })[6])
  assert.match((await svc.submit(req({ token: changed }))).message, /不一致/)
  assert.equal(sent.length, 0)
  // 过期的凭据不能用。
  let clock = 0
  const timed = createFailureService({ getSession: () => ({ snapshotEvents: () => log() }), now: () => clock,
    getBootstrap: () => ({ submitFailure: async body => { sent.push(body); return { status: 201, json: async () => ({ id: 'ab' }) } } }) })
  const old = timed.preview(req()).token
  clock = 31 * 60_000
  assert.equal((await timed.submit(req({ token: old }))).ok, false)
  assert.equal(sent.length, 0)
})

test('a transient failure keeps the token for a retry in the same preview', async () => {
  let fail = true
  const { svc, sent } = service({ submit: async body => { if (fail) throw new TypeError('fetch failed'); sent.push(body); return { status: 201, json: async () => ({ id: 'abc' }) } } })
  const request = confirmed(svc)
  assert.equal((await svc.submit(request)).ok, false)
  fail = false
  assert.deepEqual(await svc.submit(request), { ok: true, id: 'abc', message: null })
  assert.equal(sent.length, 1)
})

test('server refusals become user messages', async () => {
  const refuse = async (options, extra) => { const { svc } = service(options); return (await svc.submit(confirmed(svc, extra))).message }
  assert.match(await refuse({ status: 429, json: { error: 'daily_limit' } }), /次数已用完/)
  assert.match(await refuse({ status: 401, json: {} }), /重新登录/)
  assert.match(await refuse({ status: 503, json: {} }), /暂未开放/)
  assert.match(await refuse({ status: 500, json: {} }, { language: 'en' }), /Could not submit/)
  const network = service({ submit: async () => { throw new TypeError('fetch failed') } })
  assert.equal((await network.svc.submit(confirmed(network.svc))).ok, false)
})

test('missing session or non-reportable turn is not sent', async () => {
  const { svc, sent } = service()
  assert.equal(svc.preview(req({ sessionId: 'gone' })).ready, false)
  assert.equal((await svc.submit(req({ turn: 0 }))).ok, false)
  assert.equal(sent.length, 0)
})

const failedRequest = (messages = [{ role: 'user', content: [{ type: 'text', text: '帮我总结这篇论文' }] }]) => ({
  provider: 'ustc-llm', model: 'deepseek-v4-flash', reasoningEffort: 'high', system: 'system prompt with AGENTS.md', messages,
  tools: [{ name: 'read', description: 'Read a file', parameters: { type: 'object' } }],
})
// 会话停在失败的第 1 轮（没有之后的轮次）
const lastTurnLog = () => log().filter(event => !(event.type === 'turn/start' && event.data.turn === 2))
// 请求失败的时间：晚于这一轮开始
const AT = 1_761_638_960_000

test('the failed request is sent whole when it belongs to the last failed turn', () => {
  const built = buildRequestRecord({ ...input(lastTurnLog()), request: failedRequest(), capturedAt: AT })
  assert.equal(built.body.request.system, 'system prompt with AGENTS.md')
  assert.deepEqual(built.body.request.tools[0].parameters, { type: 'object' })
  assert.equal(built.body.model, 'deepseek-v4-flash')
  assert.equal(built.body.truncated, false)
  assert.equal('events' in built.body, false)
  assert.equal(built.eventCount, 1)
  // 之后又开了一轮：记下的请求不是这一轮的
  assert.equal(buildRequestRecord({ ...input(log()), request: failedRequest(), capturedAt: AT }), null)
})

test('a request captured before this turn started belongs to an earlier turn and is not used', () => {
  assert.equal(buildRequestRecord({ ...input(lastTurnLog()), request: failedRequest(), capturedAt: 1_761_638_900_000 }), null)
  assert.equal(buildRequestRecord({ ...input(lastTurnLog()), request: failedRequest(), capturedAt: undefined }), null)
})

test('an oversized request shortens earlier messages and keeps the last two whole', () => {
  const long = 'x'.repeat(300_000)
  const messages = [0, 1, 2, 3, 4].map(i => ({ role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `${i}:${long}` }] }))
  const built = buildRequestRecord({ ...input(lastTurnLog()), request: failedRequest(messages), capturedAt: AT })
  assert.ok(built.bytes <= MAX_REQUEST_BYTES)
  assert.equal(built.body.truncated, true)
  const kept = built.body.request.messages
  assert.equal(kept.at(-1).content[0].text.length, long.length + 2)
  assert.equal(kept.at(-2).content[0].text.length, long.length + 2)
  assert.ok(kept[0].content[0].text.length < 20_000)
})

test('middle message removal counts UTF-8, escapes and commas at the exact byte limit', () => {
  const messages = Array.from({ length: 9 }, (_, i) => ({ role: 'user', content: i + '中🙂\n"'.repeat(24) }))
  const build = system => buildRequestRecord({ ...input(lastTurnLog()), request: { ...failedRequest(messages), system }, capturedAt: AT })
  const kept = [messages[0], ...messages.slice(5)]
  const { body } = build('')
  const target = { ...body, truncated: true, request: { ...body.request, messages: kept } }
  const filler = 'x'.repeat(MAX_REQUEST_BYTES - Buffer.byteLength(JSON.stringify(target)))
  const exact = build(filler)
  assert.equal(exact.eventCount, messages.length)
  assert.equal(exact.body.truncated, true)
  assert.equal(exact.bytes, MAX_REQUEST_BYTES)
  assert.equal(exact.bytes, Buffer.byteLength(JSON.stringify(exact.body)))
  assert.deepEqual(exact.body.request.messages, kept)
  const over = build(filler + 'x')
  assert.deepEqual(over.body.request.messages, [messages[0], ...messages.slice(6)])
  assert.equal(over.bytes, Buffer.byteLength(JSON.stringify(over.body)))
  assert.equal(build('x'.repeat(MAX_REQUEST_BYTES)), null, 'the first and last two messages cannot be removed')
  assert.equal(messages.length, 9)
})

test('preview prefers the failed request and falls back to the turn record', () => {
  const service = request => createFailureService({
    getSession: () => ({ snapshotEvents: lastTurnLog }),
    getBootstrap: () => ({ submitFailure: async () => ({ status: 201, json: async () => ({ id: 'ab' }) }), failedRequest: () => request }),
    env: { TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.205' }, platform: 'darwin', arch: 'arm64',
  })
  const ask = JSON.stringify({ sessionId: 'ses_1', turn: 1 })
  const fromRequest = service({ code: 'EMPTY_RESPONSE', at: AT, request: failedRequest() }).preview(ask)
  assert.equal(fromRequest.kind, 'request')
  assert.match(fromRequest.content, /system prompt with AGENTS\.md/)
  const fromTurn = service(null).preview(ask)
  assert.equal(fromTurn.kind, 'turn')
  assert.doesNotMatch(fromTurn.content, /AGENTS\.md secret notes/)
})

test('a turn that failed on the user\'s own provider is not offered to the school', async () => {
  const { onSchoolRoute } = await import('../lib/failure-service.js')
  const events = log()
  const school = () => ({ snapshot: () => ({ provider: 'ustc-llm' }) })
  assert.equal(onSchoolRoute(events, 1, school), true)
  const own = events.map(event => event.type === 'request/header' ? { ...event, data: { ...event.data, header: { ...event.data.header, config: { provider: 'deepseek', model: 'deepseek-chat' } } } } : event)
  assert.equal(onSchoolRoute(own, 1, school), false)
  // Unknown route name or no header: keep the old behaviour.
  assert.equal(onSchoolRoute(own, 1, () => ({})), true)
  assert.equal(onSchoolRoute(own.filter(event => event.type !== 'request/header'), 1, school), true)
  assert.equal(onSchoolRoute(own, 1, () => { throw new Error('gone') }), true)

  const sent = []
  const svc = createFailureService({
    getSession: id => id === 'ses_1' ? { snapshotEvents: () => own } : undefined,
    getBootstrap: () => ({ ...school(), submitFailure: async body => { sent.push(body); return { status: 201, json: async () => ({ id: 'ab' }) } } }),
    env: {}, platform: 'darwin', arch: 'arm64',
  })
  assert.match(svc.preview(req()).message ?? '', /不是模型平台的错误/)
  assert.equal(sent.length, 0)
})

test('the interface asks the host whether to offer the button: hidden only for the user\'s own provider', () => {
  const events = log()
  const own = events.map(event => event.type === 'request/header' ? { ...event, data: { ...event.data, header: { ...event.data.header, config: { provider: 'deepseek', model: 'deepseek-chat' } } } } : event)
  const school = { snapshot: () => ({ provider: 'ustc-llm' }) }
  const service = (sessionEvents, bootstrap = school) => createFailureService({
    getSession: id => id === 'ses_1' ? { snapshotEvents: () => sessionEvents } : undefined, getBootstrap: () => bootstrap, env: {},
  })
  assert.deepEqual(service(events).reportable(req()), { reportable: true })
  assert.deepEqual(service(own).reportable(req()), { reportable: false })
  // A captured school request decides it; so do an unloaded session or an unknown route (the preview explains).
  assert.deepEqual(service(own, { ...school, failedRequest: () => ({ request: {}, at: 0 }) }).reportable(req()), { reportable: true })
  assert.deepEqual(service(own).reportable(JSON.stringify({ sessionId: 'ses_gone', turn: 1 })), { reportable: true })
  assert.deepEqual(service(own, {}).reportable(req()), { reportable: true })
})

test('clear() 切换账户后作废预览凭据、清空已提交缓存，并阻止过期提交写回状态或重试恢复凭据', async () => {
  // 1) 未使用过的预览凭据在 clear() 后立即失效；已提交记录在 clear() 后被清空
  const basic = service()
  const unusedToken = basic.svc.preview(req()).token
  basic.svc.clear()
  assert.equal((await basic.svc.submit(req({ token: unusedToken }))).ok, false)
  assert.equal((await basic.svc.submit(confirmed(basic.svc))).ok, true)
  assert.equal(basic.svc.preview(req()).submittedId, '3f2a9c0d1b7e4a55')
  basic.svc.clear()
  assert.equal(basic.svc.preview(req()).submittedId, null)

  // 2) 过期在途成功提交（合法 hex ID）不得写回新账户的 submitted 缓存
  const submitStarted = Promise.withResolvers()
  let releaseSubmit
  const inflightOk = service({
    submit: async body => {
      inflightOk.sent.push(JSON.parse(body))
      submitStarted.resolve()
      return new Promise(resolve => { releaseSubmit = resolve })
    },
  })
  const token1 = inflightOk.svc.preview(req()).token
  const pendingSubmit = inflightOk.svc.submit(req({ token: token1 }))
  await submitStarted.promise
  inflightOk.svc.clear()
  releaseSubmit({ status: 201, json: async () => ({ id: 'a1b2c3d4e5f60718' }) })
  assert.equal((await pendingSubmit).ok, true)
  assert.equal(inflightOk.svc.preview(req()).submittedId, null)

  // 3) 过期在途失败提交不得经 retry() 把旧凭据放回 tokens 供新账户复用
  const failStarted = Promise.withResolvers()
  let rejectSubmit
  const inflightErr = service({
    submit: async () => {
      failStarted.resolve()
      return new Promise((_, reject) => { rejectSubmit = reject })
    },
  })
  const token2 = inflightErr.svc.preview(req()).token
  const pendingFail = inflightErr.svc.submit(req({ token: token2 }))
  await failStarted.promise
  inflightErr.svc.clear()
  rejectSubmit(new TypeError('fetch failed'))
  assert.equal((await pendingFail).ok, false)
  assert.equal((await inflightErr.svc.submit(req({ token: token2 }))).ok, false)
})

test('the user-installed plugin list names packages and source kinds, never git addresses or local paths', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { userPluginList, pluginSource, MAX_PLUGINS } = await import('../lib/plugin-list.js')
  const dir = mkdtempSync(join(tmpdir(), 'tw-plugin-list-'))
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: {
      'dsh-pet': '^0.3.8',
      '@linxin666/dsh-client-ui-git-graph': '^0.4.14',
      'dsh-social-bridge-plugin': 'link:C:/WeChatAgent/data/workspace/packages/dsh-social-bridge-plugin',
      'dsh-bili-whale': 'https://codeload.github.com/Alterssss/dsh-bili-whale/tar.gz/refs/heads/main',
      '@dsh-external/mathanalysis-b1-tutor': 'https://git.ustc.edu.cn/someone/tutor/-/archive/main/tutor-main.tar.gz',
      'local-thing': 'file:../thing',
      'shipped-plugin': '1.0.0',
      'Bad Name': '1.0.0',
    } }))
    writeFileSync(join(dir, 'install.json'), JSON.stringify({ dependencies: { 'shipped-plugin': '1.0.0' } }))
    const list = userPluginList(dir, join(dir, 'install.json'))
    assert.deepEqual(list, [
      { name: '@dsh-external/mathanalysis-b1-tutor', source: 'git' },
      { name: '@linxin666/dsh-client-ui-git-graph', source: 'npm', version: '^0.4.14' },
      { name: 'dsh-bili-whale', source: 'git' },
      { name: 'dsh-pet', source: 'npm', version: '^0.3.8' },
      { name: 'dsh-social-bridge-plugin', source: 'link' },
      { name: 'local-thing', source: 'file' },
    ])
    assert.doesNotMatch(JSON.stringify(list), /WeChatAgent|someone|Alterssss/)
    assert.deepEqual(pluginSource('https://example.com/x.tgz'), { source: 'url' })
    assert.deepEqual(pluginSource('npm:other@1'), { source: 'other' })
    assert.deepEqual(userPluginList(join(dir, 'missing'), undefined), [])
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`p${String(i).padStart(2, '0')}`, '1.0.0'])) }))
    assert.equal(userPluginList(dir).length, MAX_PLUGINS)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the record carries the plugin list when there is one, and the preview shows it', () => {
  const plugins = [{ name: 'dsh-social-bridge-plugin', source: 'link' }]
  assert.deepEqual(buildFailureRecord({ ...input(log()), plugins }).body.plugins, plugins)
  assert.equal('plugins' in buildFailureRecord({ ...input(log()), plugins: [] }).body, false)
  const svc = createFailureService({
    getSession: () => ({ snapshotEvents: () => log() }),
    getBootstrap: () => ({ submitFailure: async () => ({ status: 201, json: async () => ({ id: 'ab' }) }) }),
    getPlugins: () => plugins, platform: 'win32', arch: 'x64',
  })
  assert.match(svc.preview(JSON.stringify({ sessionId: 'ses_1', turn: 1 })).content, /dsh-social-bridge-plugin/)
  const broken = createFailureService({
    getSession: () => ({ snapshotEvents: () => log() }),
    getBootstrap: () => ({ submitFailure: async () => ({ status: 201, json: async () => ({ id: 'ab' }) }) }),
    getPlugins: () => { throw new Error('unreadable') }, platform: 'win32', arch: 'x64',
  })
  assert.equal(broken.preview(JSON.stringify({ sessionId: 'ses_1', turn: 1 })).ready, true)
})

test('the failed attempt\'s gateway request id is sent with the response ids (both record kinds)', () => {
  const engine = { kind: 'error', error: { code: 'SERVER', message: 'stream_error: Stream error: engine finished the request with an error (see engine logs)', requestId: 'resp-wdDnY9LxJpe1KrPNHDJapHsQ' } }
  assert.deepEqual(buildFailureRecord(input(log({ reason: engine }))).body.responseIds, ['chatcmpl-abc123', 'resp-wdDnY9LxJpe1KrPNHDJapHsQ'])
  const lastTurn = log({ reason: engine }).filter(event => !(event.type === 'turn/start' && event.data.turn === 2))
  assert.deepEqual(buildRequestRecord({ ...input(lastTurn), request: failedRequest(), capturedAt: AT }).body.responseIds, ['chatcmpl-abc123', 'resp-wdDnY9LxJpe1KrPNHDJapHsQ'])
  // 原因里只留 code 和 message；编号不合格式的不带
  assert.deepEqual(buildFailureRecord(input(log({ reason: engine }))).body.failure, { code: 'SERVER', message: engine.error.message })
  const odd = { kind: 'error', error: { ...engine.error, requestId: 'bad id with spaces' } }
  assert.deepEqual(buildFailureRecord(input(log({ reason: odd }))).body.responseIds, ['chatcmpl-abc123'])
})
