// 无依赖 Runtime API 客户端（edition/runtime/sdk/tokenworks-runtime.mjs）：
// 传输（TCP 与 Unix 套接字）、请求形状、错误映射、SSE 解析、产物下载与摘要校验、取消。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { createClient, RuntimeApiError } from '../../edition/runtime/sdk/tokenworks-runtime.mjs'

const TOKEN = 'twrt_tok_0123456789abcdef_c2VjcmV0'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

const readBody = request => new Promise(resolve => {
  const chunks = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
})

const sendJson = (response, status, payload) => {
  const text = JSON.stringify(payload)
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

/** 起一个记录请求的桩服务；t.after 负责关闭它并清掉仍在连接的套接字。 */
async function startStub(t, handler, { socketPath = null } = {}) {
  const requests = []
  const sockets = new Set()
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, headers: request.headers, body: null })
    const record = requests[requests.length - 1]
    Promise.resolve(readBody(request).then(body => { record.body = body }))
      .then(() => handler(request, response, record))
      .catch(error => { response.destroy(); throw error })
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise(resolve => (socketPath ? server.listen(socketPath, resolve) : server.listen(0, '127.0.0.1', resolve)))
  t.after(async () => {
    server.closeAllConnections?.()
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => server.close(resolve))
  })
  const address = server.address()
  return { requests, baseURL: `http://127.0.0.1:${address.port}`, socketPath }
}

test('JSON 路由：方法、路径、请求头与请求体都对得上', async t => {
  const run = { id: 'run_1', status: 'running' }
  const { requests, baseURL } = await startStub(t, (request, response) => {
    const path = request.url.split('?')[0]
    if (path === '/runtime/v1/health') return sendJson(response, 200, { ok: true, apiVersion: 1, runtimeVersion: '1.2.3', status: 'ready', activeRuns: 1, queuedRuns: 0 })
    if (path === '/runtime/v1/runs' && request.method === 'POST') return sendJson(response, 201, { ok: true, run })
    if (path === '/runtime/v1/runs') return sendJson(response, 200, { ok: true, runs: [run], nextCursor: 'run_0' })
    if (path === '/runtime/v1/runs/run_1') return sendJson(response, 200, { ok: true, run })
    if (path === '/runtime/v1/runs/run_1/cancel') return sendJson(response, 200, { ok: true, run: { ...run, status: 'cancelled' } })
    if (path === '/runtime/v1/runs/run_1/artifacts') return sendJson(response, 200, { ok: true, artifacts: [{ id: 'a1', path: 'out.txt' }] })
    if (path === '/runtime/v1/runs/run_1/approvals' && request.method === 'GET') return sendJson(response, 200, { ok: true, approvals: [{ id: 'ap1', state: 'pending' }] })
    if (path === '/runtime/v1/runs/run_1/approvals') return sendJson(response, 200, { ok: true, approvalId: 'ap1', outcome: 'allowed' })
    return sendJson(response, 404, { ok: false, error: { code: 'not-found', message: '没有这个路由', retryable: false } })
  })
  const client = createClient({ baseURL, token: TOKEN })

  assert.deepEqual(await client.health(), { ok: true, apiVersion: 1, runtimeVersion: '1.2.3', status: 'ready', activeRuns: 1, queuedRuns: 0 })

  const created = await client.runs.create({
    workspace: '/srv/ws', input: { text: '你好' }, preset: 'default', permissionMode: 'ask', model: 'deepseek/chat', idempotencyKey: 'key-1',
  })
  assert.deepEqual(created, { run, created: true })

  assert.deepEqual(await client.runs.get('run_1'), { run })
  assert.deepEqual(await client.runs.list({ status: 'running', limit: 5, cursor: 'run_9' }), { runs: [run], nextCursor: 'run_0' })
  assert.deepEqual(await client.runs.cancel('run_1'), { run: { ...run, status: 'cancelled' } })
  assert.deepEqual(await client.runs.artifacts('run_1'), { artifacts: [{ id: 'a1', path: 'out.txt' }] })
  assert.deepEqual(await client.runs.approvals('run_1'), { approvals: [{ id: 'ap1', state: 'pending' }] })
  assert.deepEqual(await client.runs.answerApproval('run_1', { approvalId: 'ap1', decision: 'allow', passphrase: 'p@ss' }), { approvalId: 'ap1', outcome: 'allowed' })

  const shape = requests.map(entry => `${entry.method} ${entry.url}`)
  assert.deepEqual(shape, [
    'GET /runtime/v1/health',
    'POST /runtime/v1/runs',
    'GET /runtime/v1/runs/run_1',
    'GET /runtime/v1/runs?status=running&limit=5&cursor=run_9',
    'POST /runtime/v1/runs/run_1/cancel',
    'GET /runtime/v1/runs/run_1/artifacts',
    'GET /runtime/v1/runs/run_1/approvals',
    'POST /runtime/v1/runs/run_1/approvals',
  ])
  for (const entry of requests) {
    assert.equal(entry.headers.authorization, `Bearer ${TOKEN}`)
    assert.equal(entry.headers.accept, 'application/json')
  }
  assert.deepEqual(JSON.parse(requests[1].body), {
    workspace: '/srv/ws', input: { text: '你好' }, preset: 'default', permissionMode: 'ask', model: 'deepseek/chat', idempotencyKey: 'key-1',
  })
  assert.equal(requests[1].headers['idempotency-key'], 'key-1')
  assert.equal(requests[1].headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(requests[7].body), { approvalId: 'ap1', decision: 'allow', passphrase: 'p@ss' })
  // 未给出的字段不能出现在请求体里（服务端会把多余的键当校验错误）。
  const minimal = await client.runs.create({ workspace: '/srv/ws', input: { text: 'x' } })
  assert.equal(minimal.created, true)
  assert.deepEqual(JSON.parse(requests[8].body), { workspace: '/srv/ws', input: { text: 'x' } })
  assert.equal(requests[8].headers['idempotency-key'], undefined)
})

test('create：幂等重放返回 200 时 created 为 false', async t => {
  const run = { id: 'run_2' }
  const { baseURL } = await startStub(t, (request, response) => sendJson(response, 200, { ok: true, run }))
  const client = createClient({ baseURL, token: TOKEN })
  assert.deepEqual(await client.runs.create({ workspace: '/srv/ws', input: { text: 'x' }, idempotencyKey: 'k' }), { run, created: false })
})

test('错误映射：401/403/409/429 取服务端错误体，其余退回 http-<status>，令牌不进消息', async t => {
  const { baseURL } = await startStub(t, (request, response) => {
    const path = request.url
    if (path === '/runtime/v1/runs/unauthorized') return sendJson(response, 401, { ok: false, error: { code: 'unauthorized', message: `令牌 ${TOKEN} 无效`, retryable: false } })
    if (path === '/runtime/v1/runs/forbidden') return sendJson(response, 403, { ok: false, error: { code: 'forbidden', message: '缺少权限', retryable: false, details: { requiredScope: 'artifacts:read' } } })
    if (path === '/runtime/v1/runs/conflict') return sendJson(response, 409, { ok: false, error: { code: 'idempotency-conflict', message: '幂等键冲突', retryable: false } })
    if (path === '/runtime/v1/runs/limited') return sendJson(response, 429, { ok: false, error: { code: 'rate-limited', message: '太频繁', retryable: true } })
    if (path === '/runtime/v1/runs/plain') {
      response.writeHead(500, { 'content-type': 'text/plain' })
      return response.end('boom')
    }
    if (path === '/runtime/v1/runs/notjson') {
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end('<html>')
    }
    return sendJson(response, 418, { ok: false, error: { code: 'teapot', message: 'x' } })
  })
  const client = createClient({ baseURL, token: TOKEN })

  await assert.rejects(client.runs.get('unauthorized'), error => {
    assert.ok(error instanceof RuntimeApiError)
    assert.equal(error.name, 'RuntimeApiError')
    assert.equal(error.code, 'unauthorized')
    assert.equal(error.status, 401)
    assert.equal(error.retryable, false)
    assert.equal(error.message.includes(TOKEN), false)
    assert.match(error.message, /\*\*\*/)
    return true
  })
  await assert.rejects(client.runs.get('forbidden'), error => {
    assert.equal(error.code, 'forbidden')
    assert.equal(error.status, 403)
    assert.deepEqual(error.details, { requiredScope: 'artifacts:read' })
    return true
  })
  await assert.rejects(client.runs.get('conflict'), error => {
    assert.equal(error.code, 'idempotency-conflict')
    assert.equal(error.retryable, false)
    return true
  })
  await assert.rejects(client.runs.get('limited'), error => {
    assert.equal(error.code, 'rate-limited')
    assert.equal(error.status, 429)
    assert.equal(error.retryable, true)
    return true
  })
  // 响应体不是 {ok:false,error:{…}}：退回 http-<status>，5xx 视为可重试。
  await assert.rejects(client.runs.get('plain'), error => {
    assert.equal(error.code, 'http-500')
    assert.equal(error.status, 500)
    assert.equal(error.retryable, true)
    assert.match(error.message, /boom/)
    return true
  })
  // 缺 retryable 字段时按状态码推断。
  await assert.rejects(client.runs.get('teapot'), error => {
    assert.equal(error.code, 'teapot')
    assert.equal(error.retryable, false)
    return true
  })
  // 2xx 但不是 JSON：不能当成成功的空结果。
  await assert.rejects(client.runs.get('notjson'), error => {
    assert.equal(error.code, 'invalid-response')
    assert.equal(error.status, 200)
    return true
  })
})

test('网络失败：抛 code 为 network 的可重试错误', async () => {
  // 占一个端口再放掉：之后连它就是连接被拒绝。
  const server = createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  const client = createClient({ baseURL: `http://127.0.0.1:${port}`, token: TOKEN })
  await assert.rejects(client.health(), error => {
    assert.ok(error instanceof RuntimeApiError)
    assert.equal(error.code, 'network')
    assert.equal(error.retryable, true)
    assert.equal(error.status, null)
    assert.equal(error.message.includes(TOKEN), false)
    return true
  })
})

test('SSE：跨块折行、多行 data、心跳注释、id/event 字段与 event: end', async t => {
  const text = [
    ': keep-alive',
    '',
    'id: 1',
    'event: message.assistant',
    'data: {"seq":1,"at":"2026-01-01T00:00:00.000Z","runId":"run_1",',
    'data: "type":"message.assistant","data":{"text":"测试"}}',
    '',
    'id: 2',
    'event: turn.ended',
    'data: {"seq":2,"at":"2026-01-01T00:00:01.000Z","runId":"run_1","type":"turn.ended","data":{}}',
    '',
    'event: end',
    'data: {"runId":"run_1"}',
    '',
    // end 之后还有事件：迭代必须已经停下，不能把它们吐给调用方。
    'id: 3',
    'event: turn.started',
    'data: {"seq":3}',
    '',
  ].join('\n')
  const buffer = Buffer.from(text, 'utf8')
  // 切点：一个落在行中间，一个落在一个多字节字符的中间，一个落在 JSON 记号中间。
  const charIndex = text.indexOf('测')
  const insideChar = Buffer.byteLength(text.slice(0, charIndex), 'utf8') + 1
  const cuts = [buffer.indexOf('\n') + 3, insideChar, insideChar + 40, buffer.length]
  const { baseURL } = await startStub(t, async (request, response) => {
    assert.equal(request.url, '/runtime/v1/runs/run_1/events?since=0')
    assert.equal(request.headers.accept, 'text/event-stream')
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    let start = 0
    for (const end of cuts) {
      response.write(buffer.subarray(start, end))
      start = end
      await delay(5)
    }
    response.end()
  })
  const client = createClient({ baseURL, token: TOKEN })

  const seen = []
  for await (const event of client.runs.events('run_1', { since: 0 })) seen.push(event)
  assert.deepEqual(seen, [
    { seq: 1, at: '2026-01-01T00:00:00.000Z', runId: 'run_1', type: 'message.assistant', data: { text: '测试' } },
    { seq: 2, at: '2026-01-01T00:00:01.000Z', runId: 'run_1', type: 'turn.ended', data: {} },
  ])
})

test('SSE：非 2xx 仍然抛 RuntimeApiError，事件体不是 JSON 也报错', async t => {
  const { baseURL } = await startStub(t, (request, response) => {
    if (request.url.includes('/bad')) return sendJson(response, 403, { ok: false, error: { code: 'forbidden', message: '缺少权限', retryable: false, details: { requiredScope: 'events:read' } } })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end('id: 1\nevent: turn.started\ndata: not-json\n\n')
  })
  const client = createClient({ baseURL, token: TOKEN })
  await assert.rejects(async () => {
    for await (const event of client.runs.events('bad')) void event
  }, error => {
    assert.equal(error.code, 'forbidden')
    assert.equal(error.status, 403)
    assert.deepEqual(error.details, { requiredScope: 'events:read' })
    return true
  })
  await assert.rejects(async () => {
    for await (const event of client.runs.events('run_1')) void event
  }, { code: 'invalid-event' })
})

test('SSE：AbortSignal 取消在途流，迭代安静结束', async t => {
  let closed = false
  const { baseURL } = await startStub(t, (request, response) => {
    response.on('close', () => { closed = true })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write('id: 1\nevent: turn.started\ndata: {"seq":1}\n\n')
    // 之后一直不写、不关：只能靠取消把迭代结束。
  })
  const client = createClient({ baseURL, token: TOKEN })
  const controller = new AbortController()
  const seen = []
  const drained = (async () => {
    for await (const event of client.runs.events('run_1', { signal: controller.signal })) {
      seen.push(event)
      controller.abort()
    }
  })()
  // 取消不生效时不能挂死：5 秒还没结束就算失败（定时器用完就清，别拖住进程）。
  let timer
  const outcome = await Promise.race([
    drained.then(() => 'done'),
    new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), 5000) }),
  ])
  clearTimeout(timer)
  assert.equal(outcome, 'done')
  assert.deepEqual(seen, [{ seq: 1 }])
  // 取消必须真的把连接断掉，而不是把迭代丢下不管。
  for (let attempt = 0; attempt < 100 && !closed; attempt += 1) await delay(20)
  assert.equal(closed, true)

  // 已经取消的 signal：直接抛 aborted，不发请求。
  const aborted = createClient({ baseURL, token: TOKEN })
  await assert.rejects(async () => {
    for await (const event of aborted.runs.events('run_1', { signal: AbortSignal.abort() })) void event
  }, { code: 'aborted' })
})

test('产物下载：边流边算 sha256，与 x-artifact-sha256 不一致时报错', async t => {
  const payload = Buffer.from('产物内容'.repeat(4096), 'utf8')
  const digest = createHash('sha256').update(payload).digest('hex')
  const directory = mkdtempSync(join(tmpdir(), 'runtime-sdk-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { requests, baseURL } = await startStub(t, async (request, response) => {
    if (request.url.endsWith('/missing')) return sendJson(response, 404, { ok: false, error: { code: 'artifact-not-found', message: '没有这个产物', retryable: false } })
    const wrong = request.url.includes('wrong')
    response.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': payload.length,
      'x-artifact-sha256': wrong ? 'f'.repeat(64) : digest,
    })
    for (let offset = 0; offset < payload.length; offset += 997) {
      response.write(payload.subarray(offset, offset + 997))
      await delay(1)
    }
    response.end()
  })
  const client = createClient({ baseURL, token: TOKEN })

  const target = join(directory, 'artifact.bin')
  const result = await client.runs.downloadArtifact('run_1', 'a1', { to: target })
  assert.deepEqual(result, { bytes: payload.length, sha256: digest })
  assert.equal(Buffer.compare(readFileSync(target), payload), 0)
  assert.equal(requests[0].url, '/runtime/v1/runs/run_1/artifacts/a1')
  assert.equal(requests[0].headers.accept, 'application/octet-stream')
  assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`)

  // 目标是 Writable：同样要拿到字节数与摘要。
  const chunks = []
  const sink = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done() } })
  assert.deepEqual(await client.runs.downloadArtifact('run_1', 'a1', { to: sink }), { bytes: payload.length, sha256: digest })
  assert.equal(Buffer.compare(Buffer.concat(chunks), payload), 0)

  await assert.rejects(client.runs.downloadArtifact('run_1', 'wrong', { to: join(directory, 'bad.bin') }), error => {
    assert.ok(error instanceof RuntimeApiError)
    assert.equal(error.code, 'artifact-digest-mismatch')
    assert.equal(error.details.expected, 'f'.repeat(64))
    assert.equal(error.details.actual, digest)
    return true
  })
  await assert.rejects(client.runs.downloadArtifact('run_1', 'missing', { to: join(directory, 'none.bin') }), { code: 'artifact-not-found' })
  assert.throws(() => client.runs.downloadArtifact('run_1', 'a1', {}), TypeError)
})

test('Unix 套接字传输与 eventsPage', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'runtime-sdk-sock-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const socketPath = join(directory, 'api.sock')
  const { requests } = await startStub(t, (request, response) => {
    if (request.url.startsWith('/runtime/v1/runs/run_1/events')) {
      return sendJson(response, 200, { ok: true, events: [{ seq: 2, type: 'turn.ended' }], nextSince: 2, finished: true })
    }
    return sendJson(response, 200, { ok: true, apiVersion: 1, runtimeVersion: '1.2.3', status: 'ready', activeRuns: 0, queuedRuns: 0 })
  }, { socketPath })
  const client = createClient({ socketPath, token: TOKEN })

  assert.equal((await client.health()).status, 'ready')
  assert.deepEqual(await client.runs.eventsPage('run_1', { since: 1, limit: 50 }), {
    events: [{ seq: 2, type: 'turn.ended' }], nextSince: 2, finished: true,
  })
  assert.equal(requests[0].url, '/runtime/v1/health')
  assert.equal(requests[0].headers.host, 'localhost')
  assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`)
  assert.equal(requests[1].url, '/runtime/v1/runs/run_1/events?since=1&limit=50')
  assert.equal(requests[1].headers.accept, 'application/json')
})

test('fetchImpl：给了就用它发请求（JSON 与产物流都要能接上）', async t => {
  const payload = Buffer.from('fetch 产物')
  const digest = createHash('sha256').update(payload).digest('hex')
  const directory = mkdtempSync(join(tmpdir(), 'runtime-sdk-fetch-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { baseURL } = await startStub(t, (request, response) => {
    if (request.url.startsWith('/runtime/v1/runs/run_1/artifacts/')) {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'x-artifact-sha256': digest })
      return response.end(payload)
    }
    return sendJson(response, 200, { ok: true, apiVersion: 1, runtimeVersion: '1.2.3', status: 'ready', activeRuns: 0, queuedRuns: 0 })
  })
  const client = createClient({ baseURL, token: TOKEN, fetchImpl: fetch })
  assert.equal((await client.health()).runtimeVersion, '1.2.3')
  const target = join(directory, 'a.bin')
  assert.deepEqual(await client.runs.downloadArtifact('run_1', 'a1', { to: target }), { bytes: payload.length, sha256: digest })
})

test('createClient 的参数校验', () => {
  assert.throws(() => createClient({ token: TOKEN }), TypeError)
  assert.throws(() => createClient({ baseURL: 'http://127.0.0.1:1', socketPath: '/tmp/x.sock', token: TOKEN }), TypeError)
  assert.throws(() => createClient({ baseURL: 'http://127.0.0.1:1' }), TypeError)
  assert.throws(() => createClient({ baseURL: 'ftp://example.invalid', token: TOKEN }), TypeError)
  assert.equal(typeof createClient({ baseURL: 'http://127.0.0.1:1', token: TOKEN }).runs.events, 'function')
})

test('SSE：CRLF 换行与没有 data 的空行不产生事件', async t => {
  const { baseURL } = await startStub(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end('event: ping\r\n\r\nid: 7\r\nevent: turn.started\r\ndata: {"seq":7}\r\n\r\nevent: end\r\ndata: {}\r\n\r\n')
  })
  const seen = []
  for await (const event of createClient({ baseURL, token: TOKEN }).runs.events('run_1')) seen.push(event)
  assert.deepEqual(seen, [{ seq: 7 }])
})

