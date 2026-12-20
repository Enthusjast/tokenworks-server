// Connector 客户端：对着一个说原始帧的假 Runtime（Unix 套接字 + 一个 TLS 用例）验证握手、确认策略、
// 重放与重连。假服务端只负责发帧和记账，签名与帧校验由协议模块自己完成。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {X509Certificate, generateKeyPairSync, randomBytes} from 'node:crypto'
import {mkdtempSync, rmSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Duplex, PassThrough} from 'node:stream'
import {createServer as createTlsServer} from 'node:tls'
import {createConnectorClient} from '../lib/electron/connector-client.mjs'
import {createSelfSignedCertificate} from '../lib/electron/device-certificate.mjs'
import {DEFAULT_LIMITS, PROTOCOL, createFrameDecoder, deviceIdOf, encodeFrame, rawPublicKey, verifyAuth} from '../lib/connector-protocol.mjs'

const {privateKey} = generateKeyPairSync('ec', {namedCurve: 'prime256v1'})
const device = {privateKey, name: '测试桌面', platform: 'linux', appVersion: '0.1.2'}
const deviceId = deviceIdOf(privateKey)
const FATAL_REASONS = ['version-unsupported', 'device-revoked', 'enroll-blocked', 'bad-signature', 'device-limit']

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate, what, timeout = 3000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = predicate()
    if (value) return value
    if (Date.now() > deadline) throw new Error('等待超时：' + what)
    await tick(2)
  }
}
const frames = (connection, type) => connection.frames.filter(header => header.t === type)

async function startServer(t, {tls, onFrame} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'connector-client-'))
  const socketPath = join(dir, 'connector.sock')
  const connections = []
  const accept = socket => {
    const connection = {
      socket, frames: [], hello: undefined, verified: undefined,
      nonce: randomBytes(32).toString('base64url'),
      send(header) { if (!socket.destroyed) socket.write(encodeFrame(header)) },
      drop() { socket.destroy() },
    }
    const decoder = createFrameDecoder({maxHeaderBytes: DEFAULT_LIMITS.maxFrameBytes})
    socket.on('error', () => {})
    socket.on('data', chunk => {
      for (const header of decoder.push(chunk)) {
        connection.frames.push(header)
        if (header.t === 'hello') {
          connection.hello = header
          // 每个连接用自己的服务端 nonce 验签：重连后的握手必须是新签的。
          connection.verified = verifyAuth(header.key, header.sig, connection.nonce, header.nonce)
        }
        onFrame?.(connection, header)
      }
    })
    connections.push(connection)
    connection.send({t: 'challenge', protocol: PROTOCOL, hostMajors: [1], serverNonce: connection.nonce, time: Date.now()})
  }
  const server = tls ? createTlsServer(tls, accept) : createServer(accept)
  const listening = new Promise(resolve => {
    if (tls) server.listen(0, '127.0.0.1', () => resolve({host: '127.0.0.1', port: server.address().port}))
    else server.listen(socketPath, () => resolve({socketPath}))
  })
  t.after(async () => {
    for (const connection of connections) connection.socket.destroy()
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, {recursive: true, force: true})
  })
  return {connections, endpoint: await listening}
}

function ready(connection, {capabilities = ['notifications'], credentials = false, pending = []} = {}) {
  connection.send({
    t: 'ready', major: 1, minor: 0, deviceId: connection.hello.device.deviceId,
    host: {name: 'test-runtime', productVersion: '1.0.0', platform: 'linux'},
    capabilities, credentials, pending, time: Date.now(),
    limits: {
      maxFrameBytes: DEFAULT_LIMITS.maxFrameBytes, maxInvokeBytes: DEFAULT_LIMITS.maxInvokeBytes,
      defaultTimeoutMs: DEFAULT_LIMITS.defaultTimeoutMs, maxTimeoutMs: DEFAULT_LIMITS.maxTimeoutMs, resumeWindowMs: DEFAULT_LIMITS.resumeWindowMs,
    },
  })
}

function invoke(connection, {id, capability, params, confirm = 'none', replayed = false}) {
  connection.send({t: 'invoke', id, capability, params, caller: null, timeoutMs: 30_000, confirm, ...(replayed ? {replayed: true} : {})})
}

function makeClient(t, endpoint, {handlers = {}, confirm = () => true, migrate, capabilities, backoff = () => 5} = {}) {
  const statuses = []
  const attempts = []
  const client = createConnectorClient({
    endpoint, device, capabilities, handlers, confirm, migrate,
    backoff: attempt => { attempts.push(attempt); return backoff(attempt) },
    now: () => 1_700_000_000_000,
    onStatus: status => statuses.push(status),
  })
  t.after(() => client.close())
  return {client, statuses, attempts}
}

async function connected(server, index = -1) {
  await until(() => server.connections.at(index)?.hello, 'hello')
  const connection = server.connections.at(index)
  assert.equal(connection.verified, true, 'hello 的签名必须对着本次连接的服务端 nonce 验过')
  assert.equal(connection.hello.device.deviceId, deviceId)
  return connection
}

test('hello 报出设备身份与提供的能力，ready 之后才接受调用并应答 ping', async t => {
  const calls = []
  const server = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {capabilities: ['notifications', 'confirm']}) }})
  const {client, statuses} = makeClient(t, server.endpoint, {
    handlers: {notifications: params => { calls.push(params); return {}}, confirm: () => ({confirmed: true}), clipboard: () => ({text: 'x'})},
    capabilities: ['notifications', 'confirm'],
  })
  const connection = await connected(server)
  const {hello} = connection
  assert.equal(hello.t, 'hello')
  assert.deepEqual(hello.supportedMajors, [1])
  assert.equal(hello.minor, 0)
  assert.deepEqual(hello.device, {deviceId, name: device.name, platform: 'linux', appVersion: '0.1.2'})
  assert.equal(hello.key, rawPublicKey(privateKey).toString('base64url'))
  assert.equal(Buffer.from(hello.nonce, 'base64url').length, 32)
  assert.deepEqual(hello.capabilities, ['notifications', 'confirm'], '只提供白名单内、且有处理器的能力')
  assert.equal(hello.credentials, false, '没有 migrate 依赖就不提供凭据')

  await until(() => client.status().state === 'ready', 'ready')
  assert.deepEqual(client.status(), {state: 'ready', deviceId, capabilities: ['notifications', 'confirm']})
  assert.deepEqual(statuses.map(status => status.state), ['connecting', 'ready'])

  connection.send({t: 'ping', at: 1})
  const pong = await until(() => frames(connection, 'pong')[0], 'pong')
  assert.deepEqual(pong, {t: 'pong', at: 1_700_000_000_000})

  invoke(connection, {id: 1, capability: 'notifications', params: {title: '标题', extra: '丢掉'}})
  const result = await until(() => frames(connection, 'result')[0], 'result')
  assert.deepEqual(result, {t: 'result', id: 1, ok: true, result: {}})
  assert.deepEqual(calls, [{title: '标题'}])
})

test('配对中保留配对码，连接断掉后重新握手', async t => {
  const server = await startServer(t, {onFrame: (connection, header) => {
    if (header.t !== 'hello') return
    if (server.connections.length === 1) connection.send({t: 'enroll-pending', pairingCode: '123456', expiresAt: Date.now() + 60_000})
    else ready(connection)
  }})
  const {client, statuses} = makeClient(t, server.endpoint)
  const first = await connected(server)
  await until(() => client.status().state === 'pending', 'pending')
  assert.deepEqual(client.status(), {state: 'pending', deviceId, capabilities: [], pairingCode: '123456'})

  first.drop()
  const second = await connected(server, 1)
  await until(() => client.status().state === 'ready', 'ready')
  assert.deepEqual(client.status(), {state: 'ready', deviceId, capabilities: ['notifications']})
  assert.notEqual(second.hello.nonce, first.hello.nonce, '每次握手都用新的客户端 nonce')
  assert.notEqual(second.nonce, first.nonce)
  assert.deepEqual(statuses.map(status => status.state), ['connecting', 'pending', 'idle', 'connecting', 'ready'])
})

test('确认策略取帧要求与协议规定中更严的一个', async t => {
  const asked = []
  const calls = []
  const confirm = async request => { asked.push(request); return true }
  const handlers = {
    openExternal: params => { calls.push(params); return {} },
    clipboard: params => { calls.push(params); return {text: '剪贴板内容'} },
  }
  const server = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {capabilities: ['openExternal', 'clipboard']}) }})
  const {client} = makeClient(t, server.endpoint, {handlers, confirm})
  const connection = await connected(server)
  await until(() => client.status().state === 'ready', 'ready')
  const url = 'https://example.edu/a'

  // 协议规定读剪贴板必须每次问；帧里写 none 也不能放宽。
  for (const id of [1, 2]) invoke(connection, {id, capability: 'clipboard', params: {op: 'readText'}})
  await until(() => frames(connection, 'result').length === 2, '两次剪贴板结果')
  assert.equal(asked.length, 2)
  assert.deepEqual(asked.map(request => request.kind), ['connector-capability', 'connector-capability'])
  assert.match(asked[0].title, /剪贴板/u)

  // first-use：每次连接每种能力只问一次。
  for (const id of [3, 4]) invoke(connection, {id, capability: 'openExternal', params: {url}, confirm: 'first-use'})
  await until(() => frames(connection, 'result').length === 4, '两次打开链接结果')
  assert.equal(asked.length, 3)

  // 帧里要求 always：协议本来不问的也要每次问。
  for (const id of [5, 6]) invoke(connection, {id, capability: 'openExternal', params: {url}, confirm: 'always'})
  await until(() => frames(connection, 'result').length === 6, '两次 always 结果')
  assert.equal(asked.length, 5)

  // 写剪贴板协议上不问，帧里也没要求：不问。
  invoke(connection, {id: 7, capability: 'clipboard', params: {op: 'writeText', text: 'x'}})
  await until(() => frames(connection, 'result').length === 7, '写剪贴板结果')
  assert.equal(asked.length, 5)
  assert.equal(calls.length, 7)

  // 换一条连接，first-use 的首次要重新算。
  connection.drop()
  const second = await connected(server, 1)
  await until(() => client.status().state === 'ready', '重新 ready')
  invoke(second, {id: 8, capability: 'openExternal', params: {url}, confirm: 'first-use'})
  await until(() => frames(second, 'result').length === 1, '新连接上的结果')
  assert.equal(asked.length, 6)
})

test('用户拒绝或没有确认框时，能力不会被执行', async t => {
  const calls = []
  const handlers = {clipboard: params => { calls.push(params); return {text: 'x'}}, openExternal: () => { calls.push('open'); return {} }}
  const declined = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {capabilities: ['clipboard', 'openExternal']}) }})
  const first = makeClient(t, declined.endpoint, {handlers, confirm: () => false})
  const connection = await connected(declined)
  await until(() => first.client.status().state === 'ready', 'ready')
  for (const [id, capability, params, confirm] of [[1, 'clipboard', {op: 'readText'}, 'none'], [2, 'openExternal', {url: 'https://example.edu/a'}, 'always']]) {
    invoke(connection, {id, capability, params, confirm})
    const result = await until(() => frames(connection, 'result').find(frame => frame.id === id), '被拒绝的结果')
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'user-declined')
  }
  assert.deepEqual(calls, [])

  const unavailable = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {capabilities: ['clipboard']}) }})
  const second = makeClient(t, unavailable.endpoint, {handlers, confirm: null})
  const other = await connected(unavailable)
  await until(() => second.client.status().state === 'ready', 'ready')
  invoke(other, {id: 1, capability: 'clipboard', params: {op: 'readText'}})
  const result = await until(() => frames(other, 'result')[0], '没有确认框的结果')
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'confirm-unavailable')
  assert.deepEqual(calls, [])
})

test('重复的 id 只算一次；重放的调用回放缓存结果，丢了结果的回放不盲跑', async t => {
  const calls = []
  const releases = []
  const server = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection) }})
  makeClient(t, server.endpoint, {handlers: {notifications: params => { calls.push(params); return new Promise(resolve => releases.push(() => resolve({}))) }}})
  const connection = await connected(server)
  const title = {title: '一次'}

  invoke(connection, {id: 1, capability: 'notifications', params: title})
  invoke(connection, {id: 1, capability: 'notifications', params: {title: '重复'}})
  await until(() => calls.length === 1, '处理器只被调用一次')
  await tick()
  assert.deepEqual(frames(connection, 'result'), [], '还在算的时候不答复')
  releases[0]()
  const first = await until(() => frames(connection, 'result')[0], '第一个结果')
  assert.deepEqual(first, {t: 'result', id: 1, ok: true, result: {}})
  await tick()
  assert.equal(frames(connection, 'result').length, 1, '重复的调用不产生第二个结果')

  invoke(connection, {id: 1, capability: 'notifications', params: title, replayed: true})
  await until(() => frames(connection, 'result').length === 2, '缓存结果的重放')
  assert.deepEqual(frames(connection, 'result')[1], first)
  assert.equal(calls.length, 1, '重放不重跑能力')

  invoke(connection, {id: 2, capability: 'notifications', params: {title: '丢了'}, replayed: true})
  const lost = await until(() => frames(connection, 'result')[2], '丢了的结果')
  assert.equal(lost.ok, false)
  assert.equal(lost.error.code, 'invoke-lost')
  assert.equal(lost.error.message, '这个调用在断线时丢了结果')
  assert.equal(calls.length, 1)

  invoke(connection, {id: 3, capability: 'notifications', params: {title: '在算'}})
  await until(() => calls.length === 2, '第三次调用')
  invoke(connection, {id: 3, capability: 'notifications', params: {title: '在算'}, replayed: true})
  await tick()
  assert.equal(frames(connection, 'result').length, 3, '正在算的重放不答复')
  releases[1]()
  await until(() => frames(connection, 'result').length === 4, '在算的结果')
  await tick()
  assert.equal(frames(connection, 'result').length, 4)
  assert.equal(frames(connection, 'result')[3].id, 3)
})

test('断线重连后重新握手；断线期间算完的调用只答复一次', async t => {
  const calls = []
  let release
  const server = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {pending: [7]}) }})
  const {client, attempts} = makeClient(t, server.endpoint, {
    handlers: {notifications: params => { calls.push(params); return new Promise(resolve => { release = () => resolve({}) }) }},
  })
  const first = await connected(server)
  await until(() => client.status().state === 'ready', 'ready')
  invoke(first, {id: 7, capability: 'notifications', params: {title: '跨断线'}})
  await until(() => calls.length === 1, '调用开始')
  first.drop()

  const second = await connected(server, 1)
  await until(() => client.status().state === 'ready', '重新 ready')
  assert.deepEqual(attempts, [1])
  assert.notEqual(second.hello.sig, first.hello.sig, '新连接必须重新签名')
  invoke(second, {id: 7, capability: 'notifications', params: {title: '跨断线'}, replayed: true})
  await tick()
  assert.deepEqual(frames(second, 'result'), [], '正在算的重放不答复')
  release()
  const result = await until(() => frames(second, 'result')[0], '迟到的结果')
  assert.deepEqual(result, {t: 'result', id: 7, ok: true, result: {}})
  await tick()
  assert.equal(frames(second, 'result').length, 1, '结果只发一次')
  assert.equal(calls.length, 1)
})

test('处理器的错误与不合协议的结果都折成失败结果，不带堆栈', async t => {
  const server = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {capabilities: ['notifications', 'microphone']}) }})
  makeClient(t, server.endpoint, {
    handlers: {
      notifications: () => { throw Object.assign(new Error('桌面通知失败'), {code: 'notify-failed', stack: '秘密堆栈'}) },
      microphone: () => ({status: 'weird'}),
    },
  })
  const connection = await connected(server)
  invoke(connection, {id: 1, capability: 'notifications', params: {title: '失败'}})
  invoke(connection, {id: 2, capability: 'microphone', params: {op: 'status'}})
  invoke(connection, {id: 3, capability: 'openExternal', params: {url: 'https://example.edu/a'}})
  await until(() => frames(connection, 'result').length === 3, '三个结果')
  const [failed, invalid, unsupported] = [1, 2, 3].map(id => frames(connection, 'result').find(frame => frame.id === id))
  assert.deepEqual(failed, {t: 'result', id: 1, ok: false, error: {code: 'notify-failed', message: '桌面通知失败', retryable: false}})
  assert.equal(invalid.error.code, 'invalid-result')
  assert.equal(unsupported.error.code, 'not-supported')
  assert.equal(JSON.stringify(failed).includes('秘密堆栈'), false)
})

test('撤销与致命的拒绝不再重连；可恢复的拒绝和坏帧会重连', async t => {
  for (const reason of FATAL_REASONS) {
    await t.test('rejected: ' + reason, async t => {
      const server = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') connection.send({t: 'rejected', reason}) }})
      const {client} = makeClient(t, server.endpoint)
      await connected(server)
      await until(() => client.status().state === 'rejected', 'rejected')
      assert.deepEqual(client.status(), {state: 'rejected', deviceId, capabilities: [], reason})
      await tick(60)
      assert.equal(server.connections.length, 1, '致命的拒绝不重连')
    })
  }

  await t.test('revoked', async t => {
    const server = await startServer(t, {onFrame: (connection, header) => {
      if (header.t === 'hello') ready(connection)
      else if (header.t === 'pong') connection.send({t: 'revoked', reason: 'owner'})
    }})
    const {client} = makeClient(t, server.endpoint)
    const connection = await connected(server)
    connection.send({t: 'ping', at: 1})
    await until(() => client.status().state === 'rejected', 'rejected')
    assert.deepEqual(client.status(), {state: 'rejected', deviceId, capabilities: [], reason: 'device-revoked'})
    await tick(60)
    assert.equal(server.connections.length, 1)
    client.close()
    assert.equal(client.status().state, 'closed')
  })

  await t.test('version-unsupported', async t => {
    const server = await startServer(t, {onFrame: (connection, header) => {
      if (header.t === 'hello') connection.send({t: 'rejected', reason: 'version-unsupported', details: {hostMajors: [2]}})
    }})
    const {client} = makeClient(t, server.endpoint)
    await connected(server)
    await until(() => client.status().state === 'rejected', 'rejected')
    assert.equal(client.status().reason, 'version-unsupported')
    await tick(60)
    assert.equal(server.connections.length, 1)
  })

  await t.test('可恢复的拒绝', async t => {
    const server = await startServer(t, {onFrame: (connection, header) => {
      if (header.t !== 'hello') return
      if (server.connections.length === 1) connection.send({t: 'rejected', reason: 'too-large'})
      else ready(connection)
    }})
    const {client} = makeClient(t, server.endpoint)
    await connected(server)
    await until(() => client.status().state === 'ready', '重连后 ready')
    assert.equal(server.connections.length, 2)
  })

  await t.test('服务端发来不合法的帧', async t => {
    const calls = []
    const server = await startServer(t, {onFrame: (connection, header) => {
      if (header.t !== 'hello') return
      if (server.connections.length === 1) connection.send({t: 'invoke', id: 1, capability: 'telepathy', params: {}, caller: null, timeoutMs: 1000, confirm: 'none'})
      else ready(connection)
    }})
    const {client} = makeClient(t, server.endpoint, {handlers: {notifications: params => { calls.push(params); return {} }}})
    await connected(server)
    await until(() => client.status().state === 'ready', '重连后 ready')
    assert.equal(server.connections.length, 2)
    assert.deepEqual(calls, [], '不合法的帧不会触发能力')
  })
})

test('凭据迁移：先确认，再发 migrate 帧，按 migrated 帧的 id 结账', async t => {
  const asked = []
  const server = await startServer(t, {onFrame: (connection, header) => {
    if (header.t === 'hello') return ready(connection, {credentials: true})
    if (header.t === 'migrate') connection.send({t: 'migrated', id: header.id, ok: true, outcome: 'imported'})
  }})
  const {client} = makeClient(t, server.endpoint, {
    confirm: request => { asked.push(request); return true },
    migrate: kind => ({kind, accessToken: 'synthetic-token'}),
  })
  const connection = await connected(server)
  await until(() => client.status().state === 'ready', 'ready')

  assert.deepEqual(await client.migrate('oidc'), {ok: true, outcome: 'imported'})
  assert.equal(asked.length, 1)
  assert.equal(asked[0].kind, 'connector-migrate')
  assert.equal(asked[0].title, '把学校登录迁移到 Runtime')
  assert.match(asked[0].detail, /Runtime/u)
  assert.deepEqual(frames(connection, 'migrate'), [{t: 'migrate', id: 1, kind: 'oidc', bundle: {kind: 'oidc', accessToken: 'synthetic-token'}}])

  // bridge 路由直接带来凭据包时不再向 migrate 依赖要。
  assert.deepEqual(await client.migrate('oidc', {accessToken: 'from-bridge'}), {ok: true, outcome: 'imported'})
  assert.deepEqual(frames(connection, 'migrate')[1], {t: 'migrate', id: 2, kind: 'oidc', bundle: {accessToken: 'from-bridge'}})
  assert.equal(asked.length, 2)

  await assert.rejects(client.migrate('password'), error => error.code === 'invalid-params')
  await assert.rejects(client.migrate('oidc', {data: 'x'.repeat(70_000)}), error => error.code === 'too-large')
  assert.equal(frames(connection, 'migrate').length, 2, '不合法的请求不发出帧')
})

test('凭据迁移：拒绝、未就绪、未授权、失败结果与断线', async t => {
  const refused = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {credentials: true}) }})
  const first = makeClient(t, refused.endpoint, {confirm: () => false, migrate: () => ({accessToken: 'x'})})
  await assert.rejects(first.client.migrate('oidc'), error => error.code === 'not-ready')
  const connection = await connected(refused)
  await until(() => first.client.status().state === 'ready', 'ready')
  await assert.rejects(first.client.migrate('oidc'), error => error.code === 'user-declined')
  assert.deepEqual(frames(connection, 'migrate'), [], '用户拒绝时不发凭据')

  const granted = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {credentials: false}) }})
  const second = makeClient(t, granted.endpoint, {migrate: () => ({accessToken: 'x'})})
  const other = await connected(granted)
  await until(() => second.client.status().state === 'ready', 'ready')
  await assert.rejects(second.client.migrate('oidc'), error => error.code === 'credentials-not-granted')
  assert.deepEqual(frames(other, 'migrate'), [], '没有授权就不发凭据')

  const failing = await startServer(t, {onFrame: (connection, header) => {
    if (header.t === 'hello') return ready(connection, {credentials: true})
    if (header.t === 'migrate') connection.send({t: 'migrated', id: header.id, ok: false, error: {code: 'no-profile', message: '没有可用的 profile'}})
  }})
  const rejected = makeClient(t, failing.endpoint, {migrate: () => ({accessToken: 'x'})})
  const answered = await connected(failing)
  await until(() => rejected.client.status().state === 'ready', 'ready')
  assert.deepEqual(await rejected.client.migrate('oidc', {accessToken: 'y'}), {ok: false, outcome: 'no-profile'})
  assert.equal(frames(answered, 'migrate').length, 1)

  const silent = await startServer(t, {onFrame: (connection, header) => { if (header.t === 'hello') ready(connection, {credentials: true}) }})
  const third = makeClient(t, silent.endpoint, {migrate: () => ({accessToken: 'x'})})
  const dropped = await connected(silent)
  await until(() => third.client.status().state === 'ready', 'ready')
  const pending = third.client.migrate('oidc')
  await until(() => frames(dropped, 'migrate').length === 1, 'migrate 帧已发出')
  dropped.drop()
  await assert.rejects(pending, error => error.code === 'connector-disconnected')
})

test('TLS：握手证书里的公钥必须就是 hello 里的设备公钥', async t => {
  const serverKey = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}).privateKey
  const serverCert = createSelfSignedCertificate(serverKey, {commonName: 'localhost'})
  const deviceCert = createSelfSignedCertificate(privateKey, {commonName: deviceId})
  let peer
  const server = await startServer(t, {
    tls: {cert: serverCert, key: serverKey.export({type: 'pkcs8', format: 'pem'}), requestCert: true, rejectUnauthorized: false},
    onFrame: (connection, header) => {
      if (header.t !== 'hello') return
      peer = new X509Certificate(connection.socket.getPeerCertificate().raw)
      ready(connection)
    },
  })
  const {client} = makeClient(t, {...server.endpoint, servername: 'localhost', ca: serverCert, cert: deviceCert, key: privateKey.export({type: 'pkcs8', format: 'pem'})})
  const connection = await connected(server)
  await until(() => client.status().state === 'ready', 'ready')
  assert.deepEqual(rawPublicKey(peer.publicKey), rawPublicKey(connection.hello.key))
})

test('connectImpl 可以换掉内置的传输', async t => {
  // 两个方向各一条管道：客户端写进来的进 toServer，服务端写出去的进 toClient。
  const toClient = new PassThrough(), toServer = new PassThrough()
  const sent = []
  toServer.on('data', chunk => sent.push(chunk))
  const custom = createConnectorClient({
    endpoint: {socketPath: '/nonexistent'}, device, handlers: {},
    connectImpl: endpoint => { assert.deepEqual(endpoint, {socketPath: '/nonexistent'}); return Duplex.from({readable: toClient, writable: toServer}) },
  })
  t.after(() => custom.close())
  const nonce = randomBytes(32).toString('base64url')
  toClient.write(encodeFrame({t: 'challenge', protocol: PROTOCOL, hostMajors: [1], serverNonce: nonce, time: Date.now()}))
  const hello = await until(() => {
    const decoder = createFrameDecoder({maxHeaderBytes: DEFAULT_LIMITS.maxFrameBytes})
    return decoder.push(Buffer.concat(sent))[0]
  }, 'hello')
  assert.equal(verifyAuth(hello.key, hello.sig, nonce, hello.nonce), true)
})
