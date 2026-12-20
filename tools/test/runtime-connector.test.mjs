// 桌面 Connector 的两端接线（§14）：插件里的真实客户端接上 Runtime 的真实连接器服务端与桥接。
// 验证的是协议边界本身——登记与主人确认、能力协商、调用与用户确认、吊销、凭据迁移——两端各用各的实现。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCapabilityHandlers } from '../../edition/plugins/dsh-desktop-pet/lib/electron/capabilities.mjs'
import { createConnectorClient } from '../../edition/plugins/dsh-desktop-pet/lib/electron/connector-client.mjs'
import { ensureDeviceKey } from '../../edition/plugins/dsh-desktop-pet/lib/electron/device-certificate.mjs'
import { createRuntimeConnector } from '../../edition/runtime/cli/lib/connector/host-connector.mjs'
import { createFrameDecoder, encodeFrame } from '../../edition/runtime/cli/lib/connector-protocol.mjs'
import { DEFAULT_CONFIG } from '../../edition/runtime/cli/lib/config.mjs'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'

const until = async (predicate, what, timeoutMs = 4000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = predicate()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`等不到：${what}`)
    await new Promise(done => setTimeout(done, 10))
  }
}

/** 主人的管理帧：一次连接发一帧。 */
function admin(socketPath, action, extra = {}) {
  return new Promise((resolvePromise, reject) => {
    const decoder = createFrameDecoder({ maxHeaderBytes: 1_048_576 })
    const socket = connect(socketPath)
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('管理帧超时')) }, 4000)
    socket.on('error', error => { clearTimeout(timer); reject(error) })
    socket.on('data', chunk => {
      for (const frame of decoder.push(chunk)) {
        if (frame.t === 'challenge') { socket.write(encodeFrame({ t: 'admin', id: 1, action, ...extra })); continue }
        if (frame.t !== 'admin-result' || frame.id !== 1) continue
        clearTimeout(timer)
        socket.destroy()
        resolvePromise(frame)
      }
    })
  })
}

function bridgeCall(bridge, route, body = {}) {
  return new Promise((resolvePromise, reject) => {
    const payload = JSON.stringify(body)
    const outgoing = request({
      host: '127.0.0.1', port: Number(new URL(bridge.baseURL).port), method: 'POST', path: route,
      headers: { authorization: `Bearer ${bridge.token}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) },
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolvePromise({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
    })
    outgoing.on('error', reject)
    outgoing.write(payload)
    outgoing.end()
  })
}

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tw-cx-'))
  const layout = resolve({
    TOKENWORKS_PREFIX: join(root, 'p'), XDG_DATA_HOME: join(root, 'd'),
    XDG_STATE_HOME: join(root, 's'), XDG_CONFIG_HOME: join(root, 'c'),
  })
  const migrated = []
  const connector = await createRuntimeConnector({
    layout,
    config: { ...DEFAULT_CONFIG, connector: { ...DEFAULT_CONFIG.connector, allowCredentials: true, defaultTimeoutMs: 2000, maxTimeoutMs: 8000 } },
    sinkFactory: () => async (device, { kind, bundle }) => { migrated.push({ deviceId: device.deviceId, kind, bundle }); return { ok: true, outcome: 'imported' } },
  })
  const calls = []
  const confirmations = []
  const handlers = createCapabilityHandlers({
    openExternal: async url => { calls.push(['openExternal', url]) },
    pickDirectory: async title => { calls.push(['pickDirectory', title]); return '/picked/dir' },
    confirm: async params => { calls.push(['confirm', params]); return true },
    notify: async params => { calls.push(['notifications', params]) },
    clipboard: { readText: () => { calls.push(['clipboard.readText']); return '剪贴板内容' }, writeText: text => { calls.push(['clipboard.writeText', text]) } },
    microphone: { status: () => 'granted' },
  })
  const { privateKey } = ensureDeviceKey(join(root, 'device.pem'))
  const statuses = []
  let allow = true
  const client = createConnectorClient({
    endpoint: { socketPath: connector.server.socketPath },
    device: { privateKey, name: 'Desk', platform: 'linux', appVersion: '0.3.3' },
    handlers,
    confirm: async request => { confirmations.push(request); return allow },
    migrate: async kind => { calls.push(['migrate', kind]); return { accessToken: 'access', refreshToken: 'refresh', expiresAt: 1 } },
    onStatus: status => statuses.push(status),
  })
  const cleanup = async () => {
    client.close()
    await connector.close()
    rmSync(root, { recursive: true, force: true })
  }
  return { root, layout, connector, client, handlers, calls, confirmations, statuses, migrated, setAllow: value => { allow = value }, cleanup }
}

test('the desktop client and the Runtime server complete a full connector session', async () => {
  const f = await fixture()
  try {
    // 登记：客户端停在待确认，主人经管理帧确认并授权 credentials。
    const pending = await until(() => f.client.status().state === 'pending' && f.client.status(), '待确认')
    assert.match(pending.pairingCode, /^\d{6}$/)
    const listed = await admin(f.connector.server.socketPath, 'pending')
    assert.equal(listed.result.pending[0].deviceId, pending.deviceId)
    const confirmed = await admin(f.connector.server.socketPath, 'confirm', { index: listed.result.pending[0].index, capabilities: ['openExternal', 'pickDirectory', 'confirm', 'notifications', 'clipboard', 'microphone', 'credentials'] })
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed.error))
    const ready = await until(() => f.client.status().state === 'ready' && f.client.status(), 'ready')
    assert.equal(ready.deviceId, pending.deviceId)
    assert.equal(ready.capabilities.includes('secureStorage'), false, 'secureStorage 默认不授权')
    assert.equal(ready.capabilities.includes('confirm'), true)

    // Host 侧经桥接发起的能力调用落到桌面端的处理器上。
    const confirmedOnDesktop = await bridgeCall(f.connector.bridge, '/v1/confirm', { kind: 'trust-device', name: '手机', platform: 'ios', code: '123456' })
    assert.equal(confirmedOnDesktop.status, 200, JSON.stringify(confirmedOnDesktop.body))
    assert.deepEqual(confirmedOnDesktop.body, { confirmed: true })
    assert.deepEqual(f.calls.find(entry => entry[0] === 'confirm')[1].kind, 'trust-device')
    const picked = await bridgeCall(f.connector.bridge, '/v1/directory/pick')
    assert.deepEqual(picked.body, { path: '/picked/dir' })
    const opened = await bridgeCall(f.connector.bridge, '/v1/login/open', { url: 'https://example.edu/login' })
    assert.equal(opened.status, 200, JSON.stringify(opened.body))
    assert.deepEqual(f.calls.find(entry => entry[0] === 'openExternal'), ['openExternal', 'https://example.edu/login'])

    // 读剪贴板每次都要用户确认：允许则返回内容，拒绝则失败且不读。
    const clipboard = await f.connector.hub.invoke('clipboard', { op: 'readText' })
    assert.deepEqual(clipboard, { text: '剪贴板内容' })
    assert.equal(f.confirmations.at(-1).kind, 'connector-capability')
    f.setAllow(false)
    await assert.rejects(f.connector.hub.invoke('clipboard', { op: 'readText' }), error => error.code === 'user-declined')
    assert.equal(f.calls.filter(entry => entry[0] === 'clipboard.readText').length, 1, '被拒绝的调用不能读剪贴板')
    f.setAllow(true)

    // 凭据迁移：桌面端先问用户，再把凭据包交给 Runtime 的接收端。
    const migration = await f.client.migrate('oidc')
    assert.deepEqual(migration, { ok: true, outcome: 'imported' })
    assert.equal(f.confirmations.at(-1).kind, 'connector-migrate')
    assert.equal(f.migrated.length, 1)
    assert.deepEqual(f.migrated[0].bundle, { accessToken: 'access', refreshToken: 'refresh', expiresAt: 1 })
    assert.equal(f.migrated[0].deviceId, ready.deviceId)

    // 吊销：桌面端收到通知并停止重连，之后的连接被拒。
    const revoked = await admin(f.connector.server.socketPath, 'revoke', { deviceId: ready.deviceId })
    assert.equal(revoked.ok, true, JSON.stringify(revoked.error))
    const rejected = await until(() => f.client.status().state === 'rejected' && f.client.status(), '吊销')
    assert.equal(rejected.reason, 'device-revoked')
  } finally { await f.cleanup() }
})

test('a desktop that offers no capability for the request fails with a stable code, not a hang', async () => {
  const f = await fixture()
  try {
    const pending = await until(() => f.client.status().state === 'pending' && f.client.status(), '待确认')
    const listed = await admin(f.connector.server.socketPath, 'pending')
    await admin(f.connector.server.socketPath, 'confirm', { index: listed.result.pending[0].index, capabilities: ['confirm'] })
    await until(() => f.client.status().state === 'ready', 'ready')
    assert.equal(pending.deviceId, f.client.status().deviceId)
    // 只授权了 confirm：选目录没有设备可派。
    await assert.rejects(f.connector.hub.invoke('pickDirectory', {}), error => error.code === 'connector-unavailable' && error.retryable === true)
    // 客户端不提供的能力（secureStorage 没注入处理器）：即使服务端允许也协商不到。
    assert.equal(f.client.status().capabilities.includes('secureStorage'), false)
  } finally { await f.cleanup() }
})
