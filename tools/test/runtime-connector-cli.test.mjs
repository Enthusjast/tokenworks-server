// 连接器（tokenworks-connector/1）的命令面与配置段：config.mjs 的 connector 校验、
// `tokenworks connector …` 走本机 Unix 套接字发 admin 帧的各种结局。
// 这里用假的 admin 服务端：命令只依赖帧的形状，不依赖真的设备库。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG, readConfig, validateConfig } from '../../edition/runtime/cli/lib/config.mjs'
import { connector } from '../../edition/runtime/cli/lib/commands/connector.mjs'
import { DEFAULT_LIMITS, createFrameDecoder, encodeFrame } from '../../edition/runtime/cli/lib/connector-protocol.mjs'
import { setOutput } from '../../edition/runtime/cli/lib/output.mjs'

const ENV_KEYS = ['TOKENWORKS_PREFIX', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME']

/** 一个临时安装根：改环境变量让 resolve() 落到这里，结束后原样恢复。 */
async function withInstall(body) {
  // Unix 套接字的路径上限是 107 字节：目录名压到最短，TMPDIR 很长的机器上也能监听。
  const root = mkdtempSync(join(tmpdir(), 'tw-cli-'))
  const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))
  const env = {
    TOKENWORKS_PREFIX: join(root, 'p'),
    XDG_DATA_HOME: join(root, 'd'),
    XDG_STATE_HOME: join(root, 's'),
    XDG_CONFIG_HOME: join(root, 'c'),
  }
  for (const [key, value] of Object.entries(env)) process.env[key] = value
  const layout = {
    socketPath: join(env.XDG_STATE_HOME, 'tokenworks-runtime', 'connector.sock'),
    configFile: join(env.XDG_CONFIG_HOME, 'tokenworks', 'runtime.json'),
  }
  mkdirSync(join(env.XDG_STATE_HOME, 'tokenworks-runtime'), { recursive: true })
  try { return await body({ root, env, layout }) } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
  }
}

/** 假的 admin 服务端：收 admin 帧，按 handler 的答复回同号的 admin-result。 */
async function fakeAdmin(socketPath, handler) {
  const received = []
  const server = net.createServer(socket => {
    const decoder = createFrameDecoder({ maxHeaderBytes: DEFAULT_LIMITS.maxFrameBytes })
    socket.on('data', chunk => {
      for (const header of decoder.push(chunk)) {
        if (header.t !== 'admin') continue
        received.push(header)
        socket.write(encodeFrame({ t: 'admin-result', id: header.id, ...handler(header) }))
      }
    })
    socket.on('error', () => { /* 命令先断开也没关系。 */ })
  })
  await new Promise(done => server.listen(socketPath, done))
  return { received, close: () => new Promise(done => server.close(done)) }
}

/** 跑命令并接走输出；命令抛 failure 时把错误原样带回。 */
async function runCli(args) {
  const lines = { out: [], err: [] }
  const stream = list => ({ write: line => { list.push(line); return true } })
  setOutput({ out: stream(lines.out), err: stream(lines.err) })
  try {
    const code = await connector(args)
    return { code, stdout: lines.out.join(''), stderr: lines.err.join(''), error: null }
  } catch (error) {
    return { code: null, stdout: lines.out.join(''), stderr: lines.err.join(''), error }
  } finally { setOutput() }
}

const ok = result => ({ ok: true, result })

const CONNECTED = Object.freeze([{ deviceId: 'dev-1', name: '办公电脑', capabilities: ['confirm', 'openExternal'], credentials: false, attachedAt: 1_700_000_000_000 }])
const PENDING = Object.freeze([{
  index: 1, deviceId: 'dev-2', name: '笔记本', platform: 'darwin', appVersion: '1.2.3',
  offered: ['confirm'], pairingCode: '482913', createdAt: 1_700_000_000_000, expiresAt: 1_700_000_120_000,
}])
const DEVICE = Object.freeze({
  deviceId: 'dev-1', key: 'k', name: '办公电脑', platform: 'win32', appVersion: '1.2.3',
  capabilities: ['confirm', 'openExternal'], trustedAt: 1_700_000_000_000, lastConnectedAt: 1_700_000_060_000, revokedAt: null,
})

test('connector 配置段：默认值、未知字段与各类坏值', async () => {
  assert.deepEqual(DEFAULT_CONFIG.connector, {
    enabled: true,
    socketPath: null,
    listen: null,
    tls: null,
    allowSecureStorage: false,
    allowCredentials: false,
    maxDevices: 5,
    resumeWindowMs: 120000,
    defaultTimeoutMs: 30000,
    maxTimeoutMs: 600000,
    enrollTimeoutMs: 120000,
  })
  // 校验后必须是一份新的、可以改的对象（默认值是冻结的）。
  const config = validateConfig({})
  assert.deepEqual(config.connector, DEFAULT_CONFIG.connector)
  assert.notEqual(config.connector, DEFAULT_CONFIG.connector)
  assert.equal(Object.isFrozen(config.connector), false)

  const bad = [
    { nope: 1 },
    { enabled: 'yes' },
    { socketPath: 'relative/connector.sock' },
    { listen: { host: '0.0.0.0', port: 3080 } },
    { listen: { host: 'localhost', port: 3080 } },
    { listen: { host: '127.0.0.1', port: 70000 } },
    { listen: { host: '127.0.0.1', port: -1 } },
    { listen: { host: '127.0.0.1', port: 1.5 } },
    { listen: [] },
    { tls: { cert: 1, key: 'k' } },
    { tls: { cert: 'c' } },
    { allowSecureStorage: 1 },
    { allowCredentials: 'true' },
    { maxDevices: 0 },
    { resumeWindowMs: -1 },
    { defaultTimeoutMs: 1.5 },
    { maxTimeoutMs: '600000' },
    { enrollTimeoutMs: 0 },
  ]
  for (const connectorSection of bad) {
    assert.throws(() => validateConfig({ connector: connectorSection }), { code: 'invalid-config' }, JSON.stringify(connectorSection))
  }
  assert.throws(() => validateConfig({ connector: [] }), { code: 'invalid-config' })
  assert.throws(() => validateConfig({ connector: null }), { code: 'invalid-config' })

  const good = validateConfig({
    connector: { enabled: false, socketPath: '/run/tokenworks.sock', listen: { host: '127.0.0.1', port: 0 }, tls: { cert: 'c', key: 'k' }, allowSecureStorage: true, maxDevices: 2 },
  })
  assert.deepEqual(good.connector, {
    enabled: false,
    socketPath: '/run/tokenworks.sock',
    listen: { host: '127.0.0.1', port: 0 },
    tls: { cert: 'c', key: 'k' },
    allowSecureStorage: true,
    allowCredentials: false,
    maxDevices: 2,
    resumeWindowMs: 120000,
    defaultTimeoutMs: 30000,
    maxTimeoutMs: 600000,
    enrollTimeoutMs: 120000,
  })
  // listen 也要换一份新对象：不能把调用方给的那份原样留着。
  assert.notEqual(good.connector.listen, undefined)
})

test('readConfig：没有文件时原样返回默认值，有文件时按 connector 段校验', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-connector-config-'))
  try {
    const layout = { configFile: join(root, 'runtime.json') }
    const defaults = await readConfig(layout)
    assert.deepEqual(defaults, { ...DEFAULT_CONFIG })
    assert.equal(defaults.connector, DEFAULT_CONFIG.connector)

    writeFileSync(layout.configFile, JSON.stringify({ port: 3080, connector: { allowCredentials: true, maxDevices: 3 } }))
    const config = await readConfig(layout)
    assert.equal(config.connector.allowCredentials, true)
    assert.equal(config.connector.maxDevices, 3)
    assert.equal(config.connector.enabled, true)
    assert.notEqual(config.connector, DEFAULT_CONFIG.connector)

    writeFileSync(layout.configFile, JSON.stringify({ connector: { maxDevices: 0 } }))
    await assert.rejects(readConfig(layout), { code: 'invalid-config' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('connector status --json：已连接设备与待确认接入', async () => {
  await withInstall(async ({ layout }) => {
    const server = await fakeAdmin(layout.socketPath, () => ok({ enabled: true, connected: CONNECTED, pending: PENDING, devices: [DEVICE] }))
    try {
      const result = await runCli(['status', '--json'])
      assert.equal(result.error, null)
      assert.equal(result.code, 0)
      const document = JSON.parse(result.stdout)
      assert.equal(document.ok, true)
      assert.equal(document.running, true)
      assert.equal(document.socketPath, layout.socketPath)
      assert.deepEqual(document.connected, CONNECTED)
      assert.deepEqual(document.pending, PENDING)
      assert.deepEqual(server.received, [{ t: 'admin', id: 1, action: 'status' }])
    } finally { await server.close() }
  })
})

test('connector devices --json 与 pending 的中文输出', async () => {
  await withInstall(async ({ layout }) => {
    const server = await fakeAdmin(layout.socketPath, header => {
      if (header.action === 'devices') return ok({ devices: [DEVICE], connected: CONNECTED })
      if (header.action === 'pending') return ok({ pending: PENDING })
      return { ok: false, error: { code: 'not-supported', message: '不认识的 action' } }
    })
    try {
      const devices = await runCli(['devices', '--json'])
      assert.equal(devices.error, null)
      assert.deepEqual(JSON.parse(devices.stdout), { ok: true, devices: [DEVICE] })

      const pending = await runCli(['pending'])
      assert.equal(pending.error, null)
      assert.equal(pending.stdout.includes('482913'), true)
      assert.equal(pending.stdout.includes('笔记本'), true)
      assert.equal(pending.stdout.includes('dev-2'), true)
      assert.equal(pending.stdout.includes('darwin'), true)
      assert.match(pending.stdout, /^1 {2}笔记本（dev-2） {2}482913 {2}darwin {2}到期 /m)
    } finally { await server.close() }
  })
})

test('connector confirm 1 --allow confirm,openExternal：把能力原样带给服务端', async () => {
  await withInstall(async ({ layout }) => {
    const server = await fakeAdmin(layout.socketPath, header => (header.action === 'confirm'
      ? ok({ device: { ...DEVICE, capabilities: ['confirm', 'openExternal'] } })
      : { ok: false, error: { code: 'not-supported', message: '不认识的 action' } }))
    try {
      const result = await runCli(['confirm', '1', '--allow', 'confirm,openExternal'])
      assert.equal(result.error, null)
      assert.deepEqual(server.received, [{ t: 'admin', id: 1, action: 'confirm', index: 1, capabilities: ['confirm', 'openExternal'] }])
      assert.match(result.stdout, /已确认接入 1：办公电脑（dev-1）/)

      // 不给 --allow 就不带 capabilities：授予范围由服务端按设备申请的能力决定。
      const plain = await runCli(['confirm', '2'])
      assert.equal(plain.error, null)
      assert.deepEqual(server.received[1], { t: 'admin', id: 1, action: 'confirm', index: 2 })

      const json = await runCli(['confirm', '1', '--allow', 'confirm', '--json'])
      assert.equal(json.error, null)
      assert.equal(JSON.parse(json.stdout).ok, true)

      for (const args of [['confirm', '0'], ['confirm', 'abc'], ['confirm', '1', '--allow', 'nope'], ['confirm', '1', '--allow', '']]) {
        const usage = await runCli(args)
        assert.equal(usage.error?.code, 'usage', args.join(' '))
        assert.equal(server.received.length, 3)
      }
    } finally { await server.close() }
  })
})

test('connector revoke / grant / cancel：各自改了什么', async () => {
  await withInstall(async ({ layout }) => {
    const server = await fakeAdmin(layout.socketPath, header => {
      if (header.action === 'revoke') return ok({ deviceId: header.deviceId })
      if (header.action === 'grant') return ok({ device: { ...DEVICE, capabilities: header.capabilities } })
      if (header.action === 'cancel') return ok({ index: header.index })
      return { ok: false, error: { code: 'not-supported', message: '不认识的 action' } }
    })
    try {
      const revoked = await runCli(['revoke', 'dev-1'])
      assert.equal(revoked.error, null)
      assert.match(revoked.stdout, /已吊销设备 dev-1。/)
      assert.deepEqual(server.received[0], { t: 'admin', id: 1, action: 'revoke', deviceId: 'dev-1' })

      const granted = await runCli(['grant', 'dev-1', 'confirm,notifications'])
      assert.equal(granted.error, null)
      assert.match(granted.stdout, /confirm、notifications/)
      assert.deepEqual(server.received[1], { t: 'admin', id: 1, action: 'grant', deviceId: 'dev-1', capabilities: ['confirm', 'notifications'] })

      const cancelled = await runCli(['cancel', '3'])
      assert.equal(cancelled.error, null)
      assert.match(cancelled.stdout, /已拒绝接入 3。/)
      assert.deepEqual(server.received[2], { t: 'admin', id: 1, action: 'cancel', index: 3 })

      for (const args of [['grant', 'dev-1'], ['revoke'], ['nope']]) {
        const usage = await runCli(args)
        assert.equal(usage.error?.code, 'usage', args.join(' '))
      }
    } finally { await server.close() }
  })
})

test('admin-result 的错误原样变成 failure；握手帧被忽略', async () => {
  await withInstall(async ({ layout }) => {
    const server = net.createServer(socket => {
      const decoder = createFrameDecoder({ maxHeaderBytes: DEFAULT_LIMITS.maxFrameBytes })
      socket.on('data', chunk => {
        for (const header of decoder.push(chunk)) {
          if (header.t !== 'admin') continue
          // 先发一个 challenge：命令必须只认同号的 admin-result。
          socket.write(encodeFrame({ t: 'challenge', protocol: 'tokenworks-connector/1', hostMajors: [1], serverNonce: 'n', time: 1 }))
          socket.write(encodeFrame({ t: 'admin-result', id: header.id, ok: false, error: { code: 'no-such-enrollment', message: '没有这一项' } }))
        }
      })
      socket.on('error', () => { /* 同上。 */ })
    })
    await new Promise(done => server.listen(layout.socketPath, done))
    try {
      const result = await runCli(['confirm', '9'])
      assert.equal(result.error?.code, 'no-such-enrollment')
      assert.equal(result.error?.message, '没有这一项')
    } finally { await new Promise(done => server.close(done)) }
  })
})

test('套接字不存在：not-running', async () => {
  await withInstall(async ({ layout }) => {
    const result = await runCli(['status'])
    assert.equal(result.error?.code, 'not-running')
    assert.match(result.error?.message ?? '', /找不到连接器套接字/)
    assert.equal(result.stdout, '')
  })
})
