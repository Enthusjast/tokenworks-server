// Connector 服务端与本机桥接的集成测试（§14）：真实的协议、设备库、hub、服务端与桥接，
// 桌面端用一个按帧说话的假客户端代替。验证登记与配对、能力协商、桥接路由、断线重发、吊销、
// mTLS 钉证书、凭据迁移与审计里没有参数和凭据。
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import { createSelfSignedCertificate } from '../../edition/plugins/dsh-desktop-pet/lib/electron/device-certificate.mjs'
import { createBridgeServer } from '../../edition/runtime/cli/lib/connector/bridge.mjs'
import { createDeviceStore } from '../../edition/runtime/cli/lib/connector/devices.mjs'
import { createRuntimeConnector } from '../../edition/runtime/cli/lib/connector/host-connector.mjs'
import { createHub } from '../../edition/runtime/cli/lib/connector/hub.mjs'
import { createConnectorServer } from '../../edition/runtime/cli/lib/connector/server.mjs'
import { createFrameDecoder, deviceIdOf, encodeFrame, rawPublicKey, signAuth } from '../../edition/runtime/cli/lib/connector-protocol.mjs'
import { DEFAULT_CONFIG } from '../../edition/runtime/cli/lib/config.mjs'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'

const ALL_CAPABILITIES = ['openExternal', 'pickDirectory', 'secureStorage', 'confirm', 'notifications', 'clipboard', 'browser', 'microphone']
const wait = ms => new Promise(done => setTimeout(done, ms))

/** 一条按帧收发的连接：记下收到的全部帧，等某一帧，发送帧。 */
function openClient(target) {
  const frames = []
  const waiters = []
  const decoder = createFrameDecoder({ maxHeaderBytes: 1_048_576 })
  const socket = target.tls === true
    ? tlsConnect({ host: target.host, port: target.port, rejectUnauthorized: false, ...(target.cert === undefined ? {} : { cert: target.cert, key: target.key }) })
    : target.socketPath === undefined ? connect({ host: target.host, port: target.port }) : connect(target.socketPath)
  const client = {
    frames,
    socket,
    onFrame: null,
    send: header => socket.write(encodeFrame(header)),
    waitFor(predicate, timeoutMs = 3000) {
      const hit = frames.find(predicate)
      if (hit !== undefined) return Promise.resolve(hit)
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => reject(new Error('等待帧超时')), timeoutMs)
        waiters.push({ predicate, resolve: header => { clearTimeout(timer); resolvePromise(header) } })
      })
    },
    close: () => socket.destroy(),
  }
  socket.on('data', chunk => {
    for (const header of decoder.push(chunk)) {
      frames.push(header)
      if (typeof client.onFrame === 'function') client.onFrame(header)
      for (const waiter of [...waiters]) {
        if (!waiter.predicate(header)) continue
        waiters.splice(waiters.indexOf(waiter), 1)
        waiter.resolve(header)
      }
    }
  })
  socket.on('error', () => {})
  return client
}

function newDevice() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const key = rawPublicKey(publicKey).toString('base64url')
  return { privateKey, key, deviceId: deviceIdOf(key) }
}

/** 等 challenge，再发签名的 hello。 */
async function hello(client, device, { capabilities = ALL_CAPABILITIES, credentials = false, majors = [1], sign = true } = {}) {
  const challenge = await client.waitFor(frame => frame.t === 'challenge')
  assert.equal(challenge.protocol, 'tokenworks-connector/1')
  const nonce = randomBytes(32).toString('base64url')
  const sig = sign ? signAuth(device.privateKey, challenge.serverNonce, nonce, device.key) : randomBytes(64).toString('base64url')
  client.send({
    t: 'hello', supportedMajors: majors, minor: 0,
    device: { deviceId: device.deviceId, name: 'Test Desktop', platform: 'linux', appVersion: '0.3.3' },
    key: device.key, nonce, sig, capabilities, credentials,
  })
}

/** 假桌面端对调用的默认应答。 */
function answer(client, overrides = {}) {
  client.onFrame = frame => {
    if (frame.t !== 'invoke') return
    const handler = overrides[frame.capability]
    if (handler === null) return
    const result = handler === undefined
      ? ({ confirm: { confirmed: true }, pickDirectory: { path: '/picked' }, openExternal: {}, notifications: {} })[frame.capability] ?? {}
      : handler(frame)
    client.send({ t: 'result', id: frame.id, ok: true, result })
  }
}

async function fixture(overrides = {}, { sink = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tw-conn-'))
  const layout = resolve({
    TOKENWORKS_PREFIX: join(root, 'p'), XDG_DATA_HOME: join(root, 'd'),
    XDG_STATE_HOME: join(root, 's'), XDG_CONFIG_HOME: join(root, 'c'),
  })
  const audit = { entries: [], write(event, fields) { this.entries.push({ event, ...fields }) } }
  const config = { ...DEFAULT_CONFIG.connector, resumeWindowMs: 3000, defaultTimeoutMs: 2000, maxTimeoutMs: 8000, enrollTimeoutMs: 5000, ...overrides }
  const store = createDeviceStore(layout, { maxDevices: config.maxDevices })
  const hub = createHub({ layout, store, audit, config, credentialsSink: sink })
  const server = await createConnectorServer({ layout, config, hub, hostInfo: { name: 'runtime-test', productVersion: '0.0.0', platform: 'linux' } })
  const bridge = await createBridgeServer({ hub, config })
  const admin = async (action, extra = {}) => {
    const client = openClient({ socketPath: server.socketPath })
    await client.waitFor(frame => frame.t === 'challenge')
    client.send({ t: 'admin', id: 1, action, ...extra })
    const result = await client.waitFor(frame => frame.t === 'admin-result' && frame.id === 1)
    client.close()
    return result
  }
  const cleanup = async () => {
    await bridge.close()
    await server.close()
    await hub.stop()
    rmSync(root, { recursive: true, force: true })
  }
  return { root, layout, config, store, hub, server, bridge, audit, admin, cleanup }
}

/** 走桥接发一个 Host 侧的请求。 */
function bridgeCall(bridge, route, body = {}, { token = bridge.token, headers = {} } = {}) {
  return new Promise((resolvePromise, reject) => {
    const payload = JSON.stringify(body)
    const outgoing = request({
      host: '127.0.0.1', port: Number(new URL(bridge.baseURL).port), method: 'POST', path: route,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), ...headers },
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let parsed = null
        try { parsed = JSON.parse(text) } catch { /* 非 JSON 的错误体。 */ }
        resolvePromise({ status: response.statusCode, body: parsed, text })
      })
    })
    outgoing.on('error', reject)
    outgoing.write(payload)
    outgoing.end()
  })
}

/** 登记一台设备并由主人确认，返回已 ready 的客户端。 */
async function pair(f, { device = newDevice(), capabilities = ALL_CAPABILITIES, credentials = false, target } = {}) {
  const client = openClient(target ?? { socketPath: f.server.socketPath })
  await hello(client, device, { capabilities, credentials })
  await client.waitFor(frame => frame.t === 'enroll-pending')
  const confirmed = await f.admin('confirm', { index: (await f.admin('pending')).result.pending[0].index })
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed.error))
  const ready = await client.waitFor(frame => frame.t === 'ready')
  return { client, device, ready }
}

test('enrollment: pending with a pairing code, owner confirm, ready, and the bridge reaches the desktop', async () => {
  const f = await fixture()
  try {
    const device = newDevice()
    const client = openClient({ socketPath: f.server.socketPath })
    await hello(client, device)
    const pending = await client.waitFor(frame => frame.t === 'enroll-pending')
    assert.match(pending.pairingCode, /^\d{6}$/)
    const status = await f.admin('status')
    assert.equal(status.result.pending.length, 1)
    assert.equal(status.result.pending[0].deviceId, device.deviceId)
    assert.equal(status.result.connected.length, 0)

    const confirmed = await f.admin('confirm', { index: status.result.pending[0].index })
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed.error))
    const ready = await client.waitFor(frame => frame.t === 'ready')
    assert.equal(ready.major, 1)
    assert.equal(ready.deviceId, device.deviceId)
    // secureStorage 默认不给：Runtime 自己的密钥不能依赖一台桌面在线。
    assert.deepEqual(ready.capabilities.sort(), ALL_CAPABILITIES.filter(capability => capability !== 'secureStorage').sort())
    assert.equal(ready.credentials, false)
    answer(client)

    const confirm = await bridgeCall(f.bridge, '/v1/confirm', { kind: 'open-workspace', title: '打开工作区', path: '/work/project' })
    assert.equal(confirm.status, 200, confirm.text)
    assert.deepEqual(confirm.body, { confirmed: true })
    const picked = await bridgeCall(f.bridge, '/v1/directory/pick')
    assert.deepEqual(picked.body, { path: '/picked' })
    const opened = await bridgeCall(f.bridge, '/v1/login/open', { url: 'https://example.edu/login' })
    assert.equal(opened.status, 200, opened.text)
    const insecure = await bridgeCall(f.bridge, '/v1/login/open', { url: 'http://example.edu/login' })
    assert.equal(insecure.status, 400, insecure.text)
    // 桥接的鉴权：错令牌、带 Origin 一律 403。
    assert.equal((await bridgeCall(f.bridge, '/v1/directory/pick', {}, { token: 'x'.repeat(64) })).status, 403)
    assert.equal((await bridgeCall(f.bridge, '/v1/directory/pick', {}, { headers: { origin: 'https://evil.example' } })).status, 403)
    // 没有授权的能力：secureStorage 一律当不可用，状态查询回落到口令盒。
    const storage = await bridgeCall(f.bridge, '/v1/secure-storage/status')
    assert.equal(storage.status, 200, storage.text)
    assert.deepEqual(storage.body, { available: false, backend: 'none' })
    const encrypt = await bridgeCall(f.bridge, '/v1/secure-storage/encrypt', { data: 'AAAA' })
    assert.equal(encrypt.status, 503, encrypt.text)
    assert.equal(encrypt.body.error.code, 'connector-unavailable')

    // 调用帧带着调用方会话、超时与确认策略；审计里只有能力名与结果。
    const invoke = client.frames.find(frame => frame.t === 'invoke' && frame.capability === 'confirm')
    assert.equal(invoke.caller, null)
    assert.equal(typeof invoke.timeoutMs, 'number')
    assert.equal(invoke.confirm, 'none')
    // 桥接把 Host 的原生确认请求翻成给桌面的确认参数：种类原样，标题与说明由它生成。
    assert.equal(invoke.params.kind, 'open-workspace')
    assert.equal(typeof invoke.params.title, 'string')
    assert.ok(invoke.params.title.length > 0)
    assert.match(invoke.params.detail, /工作区：打开工作区/)
    assert.match(invoke.params.detail, /路径：\/work\/project/)
    const caller = await bridgeCall(f.bridge, '/v1/directory/pick', {}, { headers: { 'x-tokenworks-caller': JSON.stringify({ sessionId: 'session-1', runId: 'run-1' }) } })
    assert.equal(caller.status, 200, caller.text)
    const withCaller = client.frames.filter(frame => frame.t === 'invoke' && frame.capability === 'pickDirectory').at(-1)
    assert.deepEqual(withCaller.caller, { sessionId: 'session-1', runId: 'run-1' })
    const auditText = JSON.stringify(f.audit.entries)
    assert.ok(f.audit.entries.some(entry => entry.event === 'connector.enrolled' && entry.deviceId === device.deviceId))
    assert.ok(f.audit.entries.some(entry => entry.event === 'connector.invoke' && entry.capability === 'confirm' && entry.outcome === 'ok'))
    assert.equal(auditText.includes('打开工作区'), false)
    assert.equal(auditText.includes('/work/project'), false)
    assert.equal(auditText.includes('/picked'), false)
    client.close()
  } finally { await f.cleanup() }
})

test('a known device is ready at once; a forged signature and an unsupported major are rejected', async () => {
  const f = await fixture()
  try {
    const { client, device } = await pair(f)
    client.close()

    const again = openClient({ socketPath: f.server.socketPath })
    await hello(again, device)
    const ready = await again.waitFor(frame => frame.t === 'ready')
    assert.equal(ready.deviceId, device.deviceId)
    again.close()

    const forged = openClient({ socketPath: f.server.socketPath })
    await hello(forged, newDevice(), { sign: false })
    const rejected = await forged.waitFor(frame => frame.t === 'rejected')
    assert.equal(rejected.reason, 'bad-signature')
    forged.close()

    const future = openClient({ socketPath: f.server.socketPath })
    await hello(future, newDevice(), { majors: [2] })
    const version = await future.waitFor(frame => frame.t === 'rejected')
    assert.equal(version.reason, 'version-unsupported')
    assert.deepEqual(version.details.hostMajors, [1])
    future.close()

    // 被拒的登记不算设备，也不留待确认。
    assert.deepEqual((await f.admin('pending')).result.pending, [])
  } finally { await f.cleanup() }
})

test('an invocation that outlives a disconnect is replayed after reconnect and settled exactly once', async () => {
  const f = await fixture()
  try {
    const { client, device } = await pair(f)
    // 这次调用桌面端不回答，随后连接断掉。
    client.onFrame = () => {}
    const pendingCall = bridgeCall(f.bridge, '/v1/confirm', { kind: 'trust-device', title: '信任设备' })
    const first = await client.waitFor(frame => frame.t === 'invoke')
    client.close()

    const back = openClient({ socketPath: f.server.socketPath })
    await hello(back, device)
    const ready = await back.waitFor(frame => frame.t === 'ready')
    assert.deepEqual(ready.pending, [first.id])
    const replay = await back.waitFor(frame => frame.t === 'invoke' && frame.replayed === true)
    assert.equal(replay.id, first.id)
    assert.deepEqual(replay.params, first.params)
    back.send({ t: 'result', id: replay.id, ok: true, result: { confirmed: true } })
    const settled = await pendingCall
    assert.equal(settled.status, 200, settled.text)
    assert.deepEqual(settled.body, { confirmed: true })
    // 再答一次不算数：同一个编号只结算一次。
    back.send({ t: 'result', id: replay.id, ok: true, result: { confirmed: false } })
    await wait(50)
    const invokes = f.audit.entries.filter(entry => entry.event === 'connector.invoke' && entry.id === first.id)
    assert.equal(invokes.length, 1)
    assert.equal(invokes[0].outcome, 'ok')
    back.close()
  } finally { await f.cleanup() }
})

test('revocation closes the live connection and refuses the device afterwards', async () => {
  const f = await fixture()
  try {
    const { client, device } = await pair(f)
    const revoked = await f.admin('revoke', { deviceId: device.deviceId })
    assert.equal(revoked.ok, true, JSON.stringify(revoked.error))
    const notice = await client.waitFor(frame => frame.t === 'revoked')
    assert.equal(notice.reason, 'revoked-by-owner')
    client.close()

    const again = openClient({ socketPath: f.server.socketPath })
    await hello(again, device)
    const rejected = await again.waitFor(frame => frame.t === 'rejected')
    assert.equal(rejected.reason, 'device-revoked')
    again.close()
    const devices = (await f.admin('devices')).result.devices
    assert.equal(devices.find(entry => entry.deviceId === device.deviceId).revokedAt !== null, true)
    assert.ok(f.audit.entries.some(entry => entry.event === 'connector.revoked' && entry.deviceId === device.deviceId))
  } finally { await f.cleanup() }
})

test('admin frames are refused on the TCP listener and a non-loopback listener without TLS is refused', async () => {
  const f = await fixture({ listen: { host: '127.0.0.1', port: 0 } })
  try {
    assert.equal(typeof f.server.address.port, 'number')
    const remote = openClient({ host: '127.0.0.1', port: f.server.address.port })
    await remote.waitFor(frame => frame.t === 'challenge')
    remote.send({ t: 'admin', id: 1, action: 'devices' })
    const rejected = await remote.waitFor(frame => frame.t === 'rejected')
    assert.equal(rejected.reason, 'bad-frame')
    remote.close()
  } finally { await f.cleanup() }

  const root = mkdtempSync(join(tmpdir(), 'tw-conn-insecure-'))
  try {
    const layout = resolve({ TOKENWORKS_PREFIX: join(root, 'p'), XDG_STATE_HOME: join(root, 's') })
    const hub = createHub({ layout, store: createDeviceStore(layout), audit: { write() {} }, config: DEFAULT_CONFIG.connector })
    await assert.rejects(
      createConnectorServer({ layout, config: { ...DEFAULT_CONFIG.connector, listen: { host: '10.1.2.3', port: 0 } }, hub }),
      error => error.code === 'insecure-listener',
    )
    await hub.stop()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('mTLS: the client certificate is pinned to the device key', async () => {
  const f = await fixture()
  try {
    // 服务端证书（自签，测试客户端不校验服务端链；这里验的是服务端钉客户端证书）。
    const serverKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    mkdirSync(join(f.root, 'tls'), { recursive: true })
    const certFile = join(f.root, 'tls', 'server.crt')
    const keyFile = join(f.root, 'tls', 'server.key')
    writeFileSync(certFile, createSelfSignedCertificate(serverKey.privateKey, { commonName: 'localhost' }))
    writeFileSync(keyFile, serverKey.privateKey.export({ type: 'pkcs8', format: 'pem' }))
    // 原来的服务端先收掉，再起一个带 TLS 的；它不归 fixture 的 cleanup 管（那个闭包拿的是原来的句柄），用完自己收。
    await f.server.close()
    const tlsServer = await createConnectorServer({
      layout: f.layout, config: { ...f.config, listen: { host: '127.0.0.1', port: 0 }, tls: { cert: certFile, key: keyFile } }, hub: f.hub,
    })
    const target = port => ({ host: '127.0.0.1', port, tls: true })
    try {
    const device = newDevice()
    const pem = device.privateKey.export({ type: 'pkcs8', format: 'pem' })
    const cert = createSelfSignedCertificate(device.privateKey, { commonName: device.deviceId })
    const good = openClient({ ...target(tlsServer.address.port), cert, key: pem })
    await hello(good, device)
    const pending = await good.waitFor(frame => frame.t === 'enroll-pending')
    assert.match(pending.pairingCode, /^\d{6}$/)
    const confirmed = await f.admin('confirm', { index: (await f.admin('pending')).result.pending[0].index })
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed.error))
    await good.waitFor(frame => frame.t === 'ready')
    good.close()

    // 证书是另一把钥匙的：签名对得上自己的 key，但证书对不上。
    const other = newDevice()
    const impostor = openClient({ ...target(tlsServer.address.port), cert: createSelfSignedCertificate(other.privateKey, { commonName: other.deviceId }), key: other.privateKey.export({ type: 'pkcs8', format: 'pem' }) })
    await hello(impostor, device)
    const rejected = await impostor.waitFor(frame => frame.t === 'rejected')
    assert.equal(rejected.reason, 'bad-signature')
    impostor.close()

    // 不带客户端证书。
    const anonymous = openClient(target(tlsServer.address.port))
    await hello(anonymous, device)
    const missing = await anonymous.waitFor(frame => frame.t === 'rejected')
    assert.equal(missing.reason, 'tls-client-cert-required')
    anonymous.close()
    } finally { await tlsServer.close() }
  } finally { await f.cleanup() }
})

test('credential migration needs the owner opt-in, goes through the sink, and never reaches the audit', async () => {
  const migrated = []
  const sink = async (device, { kind, bundle }) => { migrated.push({ deviceId: device.deviceId, kind, bundle }); return { ok: true, outcome: 'imported' } }
  const off = await fixture({}, { sink })
  try {
    const { client } = await pair(off, { credentials: true })
    client.send({ t: 'migrate', id: 7, kind: 'oidc', bundle: { accessToken: 'secret-access', refreshToken: 'secret-refresh', expiresAt: 1 } })
    const refused = await client.waitFor(frame => frame.t === 'migrated' && frame.id === 7)
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, 'capability-not-granted')
    assert.deepEqual(migrated, [])
    client.close()
  } finally { await off.cleanup() }

  const on = await fixture({ allowCredentials: true }, { sink })
  try {
    const device = newDevice()
    const client = openClient({ socketPath: on.server.socketPath })
    await hello(client, device, { credentials: true })
    await client.waitFor(frame => frame.t === 'enroll-pending')
    // 主人显式给了 credentials 这项授权。
    const index = (await on.admin('pending')).result.pending[0].index
    const confirmed = await on.admin('confirm', { index, capabilities: ['confirm', 'credentials'] })
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed.error))
    const ready = await client.waitFor(frame => frame.t === 'ready')
    assert.equal(ready.credentials, true)
    client.send({ t: 'migrate', id: 8, kind: 'oidc', bundle: { accessToken: 'secret-access', refreshToken: 'secret-refresh', expiresAt: 1 } })
    const done = await client.waitFor(frame => frame.t === 'migrated' && frame.id === 8)
    assert.equal(done.ok, true, JSON.stringify(done.error))
    assert.equal(done.outcome, 'imported')
    assert.deepEqual(migrated, [{ deviceId: device.deviceId, kind: 'oidc', bundle: { accessToken: 'secret-access', refreshToken: 'secret-refresh', expiresAt: 1 } }])
    const auditText = JSON.stringify(on.audit.entries)
    assert.ok(on.audit.entries.some(entry => entry.event === 'connector.credentials-migrated' && entry.deviceId === device.deviceId && entry.outcome === 'imported'))
    assert.equal(auditText.includes('secret-access'), false)
    assert.equal(auditText.includes('secret-refresh'), false)
    client.close()
  } finally { await on.cleanup() }
})

test('createRuntimeConnector: disabled is a no-op; enabled hands the Host a bridge and the sink reaches the Host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tw-cw-'))
  try {
    const layout = resolve({
      TOKENWORKS_PREFIX: join(root, 'p'), XDG_DATA_HOME: join(root, 'd'),
      XDG_STATE_HOME: join(root, 's'), XDG_CONFIG_HOME: join(root, 'c'),
    })
    const disabled = await createRuntimeConnector({ layout, config: { ...DEFAULT_CONFIG, connector: { ...DEFAULT_CONFIG.connector, enabled: false } } })
    assert.equal(disabled.bridge, null)
    await disabled.close()

    // 假 Host：/connect 换 cookie，configuration 给 profile，importSession 收下会话。
    const seen = []
    const host = await new Promise(done => {
      const httpServer = createServer((req, res) => {
        const chunks = []
        req.on('data', chunk => chunks.push(chunk))
        req.on('end', () => {
          if (req.url.startsWith('/connect')) {
            res.writeHead(302, { 'set-cookie': 'host-authentication-token=abc; Path=/' })
            res.end()
            return
          }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          seen.push({ url: req.url, cookie: req.headers.cookie, args: body.payload?.args })
          const value = req.url === '/api/oidcAccounts/configuration' ? { profiles: [{ id: 'ustc' }] } : { ok: true }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value } }))
        })
      })
      httpServer.listen(0, '127.0.0.1', () => done(httpServer))
    })
    const connector = await createRuntimeConnector({ layout, config: { ...DEFAULT_CONFIG, connector: { ...DEFAULT_CONFIG.connector, allowCredentials: true } } })
    try {
      assert.equal(typeof connector.bridge.baseURL, 'string')
      assert.match(connector.bridge.token, /^[0-9a-f]{64}$/)
      const client = openClient({ socketPath: connector.server.socketPath })
      const device = newDevice()
      await hello(client, device, { credentials: true })
      await client.waitFor(frame => frame.t === 'enroll-pending')
      const index = (await adminOf(connector.server.socketPath, 'pending')).result.pending[0].index
      const confirmed = await adminOf(connector.server.socketPath, 'confirm', { index, capabilities: ['confirm', 'credentials'] })
      assert.equal(confirmed.ok, true, JSON.stringify(confirmed.error))
      await client.waitFor(frame => frame.t === 'ready')

      // Host 还没就绪：迁移失败但不崩。
      client.send({ t: 'migrate', id: 1, kind: 'oidc', bundle: { accessToken: 'a', expiresAt: 1 } })
      const early = await client.waitFor(frame => frame.t === 'migrated' && frame.id === 1)
      assert.equal(early.ok, false)
      assert.equal(early.error.code, 'host-unavailable')

      connector.attachHost({ baseURL: `http://127.0.0.1:${host.address().port}/`, token: 'process-token' })
      client.send({ t: 'migrate', id: 2, kind: 'oidc', bundle: { accessToken: 'a', refreshToken: 'r', expiresAt: 1 } })
      const done = await client.waitFor(frame => frame.t === 'migrated' && frame.id === 2)
      assert.equal(done.ok, true, JSON.stringify(done.error))
      assert.equal(done.outcome, 'imported')
      const imported = seen.find(entry => entry.url === '/api/oidcAccounts/importSession')
      assert.deepEqual(imported.args, { profileID: 'ustc', session: { accessToken: 'a', refreshToken: 'r', expiresAt: 1 } })
      assert.match(imported.cookie, /host-authentication-token=abc/)
      client.close()
    } finally {
      await connector?.close?.()
      host.closeAllConnections()
      await new Promise(done => host.close(done))
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

/** 一次性的管理帧（给 createRuntimeConnector 的测试用）。 */
async function adminOf(socketPath, action, extra = {}) {
  const client = openClient({ socketPath })
  await client.waitFor(frame => frame.t === 'challenge')
  client.send({ t: 'admin', id: 1, action, ...extra })
  const result = await client.waitFor(frame => frame.t === 'admin-result' && frame.id === 1)
  client.close()
  return result
}
