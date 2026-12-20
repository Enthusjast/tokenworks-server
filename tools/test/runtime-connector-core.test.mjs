// Connector 核心层：线协议、设备库、调用中枢。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'
import { createDeviceStore } from '../../edition/runtime/cli/lib/connector/devices.mjs'
import { ConnectorError, createHub } from '../../edition/runtime/cli/lib/connector/hub.mjs'
import {
  CAPABILITIES, CONFIRM_POLICIES, CREDENTIAL_KINDS, DEFAULT_LIMITS, MAJOR, MINOR, PROTOCOL, ProtocolError,
  authMessage, confirmPolicy, createFrameDecoder, deviceIdOf, encodeFrame, errorBody, invokeFrame, pairingCode,
  publicKeyFromRaw, rawPublicKey, resultFrame, signAuth, validateCapabilityParams, validateCapabilityResult,
  validateClientFrame, validateServerFrame, verifyAuth,
} from '../../edition/runtime/cli/lib/connector-protocol.mjs'
import { sharedForward } from '../build/shared-files.mjs'

const temp = prefix => mkdtempSync(join(tmpdir(), prefix))
const modeOf = file => statSync(file).mode & 0o777
const throwsCode = (run, code) => assert.throws(run, error => { assert.equal(error.code, code); return true })
const rejectsCode = async (promise, code) => {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code)
    return true
  })
}
/** 等一个只靠 unref 定时器推进的 Promise：自己带一个 ref 的看门狗，免得事件循环提前退出。 */
function within(promise, ms = 2000) {
  let timer
  const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`等了 ${ms} 毫秒还没结果`)), ms) })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms) })

function layoutIn(root) {
  const prefix = join(root, 'prefix')
  mkdirSync(prefix, { recursive: true })
  return resolve({
    TOKENWORKS_PREFIX: prefix,
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CONFIG_HOME: join(root, 'config'),
  })
}

function identity(name = '书房的台式机') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const raw = rawPublicKey(publicKey)
  return { privateKey, publicKey, raw, key: raw.toString('base64url'), deviceId: deviceIdOf(raw), name }
}

function helloOf(id, { serverNonce, capabilities = CAPABILITIES, credentials = false, supportedMajors = [MAJOR], name = id.name, platform = 'darwin', appVersion = '1.2.3' } = {}) {
  const nonce = randomBytes(32)
  return {
    t: 'hello',
    supportedMajors: [...supportedMajors],
    minor: MINOR,
    device: { deviceId: id.deviceId, name, platform, appVersion },
    key: id.key,
    nonce: nonce.toString('base64url'),
    sig: signAuth(id.privateKey, serverNonce, nonce, id.raw),
    capabilities: [...capabilities],
    credentials,
    // 真实的服务端在 challenge 里发过的那一个；enroll 按它重算签名。
    serverNonce: serverNonce.toString('base64url'),
  }
}

function fakeSession() {
  const session = {
    deviceId: null,
    capabilities: [],
    credentials: false,
    sent: [],
    closed: [],
    sendFails: false,
    sendThrows: false,
    send(header) {
      if (session.sendThrows) throw new Error('套接字已经关了')
      session.sent.push(header)
      return !session.sendFails
    },
    close(reason) { session.closed.push(reason) },
  }
  return session
}

function recorder() {
  const events = []
  return { events, write(event, fields) { events.push({ event, fields }) } }
}

function makeHub(root, { config = {}, now = () => Date.now(), sink = null } = {}) {
  const layout = layoutIn(root)
  const store = createDeviceStore(layout, { maxDevices: config.maxDevices ?? DEFAULT_LIMITS.maxDevices, now })
  const audit = recorder()
  const hub = createHub({
    layout, store, audit,
    config: { enabled: true, ...config },
    credentialsSink: sink,
    now,
    log: () => {},
  })
  return { layout, store, audit, hub }
}

function connect(hub, id, options = {}) {
  const session = options.session ?? fakeSession()
  const serverNonce = randomBytes(32)
  const hello = helloOf(id, { ...options, serverNonce })
  return { session, hello, serverNonce, outcome: hub.enroll(session, hello) }
}

/**
 * 登记并由主人确认，返回连着的 session。
 * offered 是设备在 hello 里报的能力（必须是能力表里的）；capabilities 是主人给的授权，可以多一个 credentials。
 */
function enrolled(hub, id, { capabilities, offered } = {}) {
  const advertised = offered ?? (capabilities ?? CAPABILITIES).filter(capability => CAPABILITIES.includes(capability))
  const first = connect(hub, id, { capabilities: advertised })
  assert.equal(first.outcome.status, 'pending')
  const device = hub.confirmEnrollment(first.outcome.index, { capabilities })
  return { device, session: first.session }
}

// ───────────────────────────── 线协议：帧 ─────────────────────────────

test('帧编解码：任意字节边界切分、一次多帧、超限与坏帧', () => {
  const frames = [
    encodeFrame({ t: 'ping', at: 1 }),
    encodeFrame({ t: 'pong', at: 2 }),
    encodeFrame({ t: 'ping', at: 3 }),
  ]
  assert.equal(frames[0].readUInt32BE(0), frames[0].length - 4, '4 字节大端头长度')
  const stream = Buffer.concat(frames)
  const expected = [{ t: 'ping', at: 1 }, { t: 'pong', at: 2 }, { t: 'ping', at: 3 }]

  const decoder = createFrameDecoder({ maxHeaderBytes: 1024 })
  assert.deepEqual(decoder.push(stream), expected)

  decoder.reset()
  assert.deepEqual(decoder.push(stream.subarray(0, 1)), [], '半个长度头什么都不出')
  assert.deepEqual(decoder.push(Buffer.alloc(0)), [])

  decoder.reset()
  const pieces = []
  for (const byte of stream) pieces.push(...decoder.push(Buffer.from([byte])))
  assert.deepEqual(pieces, expected, '逐字节喂也能解出来')

  decoder.reset()
  const whole = []
  let offset = 0
  for (const size of [1, 2, 3, 5, 8, 13, 21, 34, 55, 89]) {
    whole.push(...decoder.push(stream.subarray(offset, offset + size)))
    offset += size
    if (offset >= stream.length) break
  }
  whole.push(...decoder.push(stream.subarray(offset)))
  assert.deepEqual(whole, expected, '不规则切分也能解出来')

  throwsCode(() => decoder.push(encodeFrame({ t: 'ping', at: 'x'.repeat(2048) })), 'bad-frame')
  throwsCode(() => decoder.push(Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from('{ x')])), 'bad-frame')
  throwsCode(() => decoder.push(Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.from('[]')])), 'bad-frame')
  throwsCode(() => decoder.push(Buffer.concat([Buffer.from([0, 0, 0, 4]), Buffer.from('null')])), 'bad-frame')
  assert.deepEqual(decoder.push(encodeFrame({ t: 'ping', at: 9 })), [{ t: 'ping', at: 9 }], '出错后缓冲已清空')

  const loose = createFrameDecoder({ maxHeaderBytes: 4096 })
  assert.equal(loose.push(encodeFrame({ t: 'ping', at: 'y'.repeat(2000) })).length, 1)
  loose.setMaxHeaderBytes(16)
  throwsCode(() => loose.push(encodeFrame({ t: 'ping', at: 'z'.repeat(200) })), 'bad-frame')
  throwsCode(() => encodeFrame('不是对象'), 'bad-frame')
})

test('设备身份：各种形状的公钥、签名与配对码', () => {
  const id = identity()
  assert.equal(rawPublicKey(id.raw).length, 65)
  assert.equal(rawPublicKey(id.raw).toString('hex'), id.raw.toString('hex'))
  assert.equal(rawPublicKey(id.publicKey).toString('hex'), id.raw.toString('hex'), 'KeyObject')
  assert.equal(rawPublicKey(id.privateKey).toString('hex'), id.raw.toString('hex'), '私钥也取公钥')
  assert.equal(rawPublicKey(id.publicKey.export({ type: 'spki', format: 'pem' })).toString('hex'), id.raw.toString('hex'), 'PEM')
  assert.equal(rawPublicKey(id.publicKey.export({ type: 'spki', format: 'der' })).toString('hex'), id.raw.toString('hex'), 'DER')
  assert.equal(rawPublicKey(id.key).toString('hex'), id.raw.toString('hex'), '帧里的 base64url')
  assert.equal(publicKeyFromRaw(id.raw).asymmetricKeyDetails.namedCurve, 'prime256v1')
  assert.equal(deviceIdOf(id.raw), createHash('sha256').update(id.raw).digest('base64url'))
  assert.equal(deviceIdOf(id.publicKey), id.deviceId)

  throwsCode(() => rawPublicKey(42), 'bad-hello')
  throwsCode(() => rawPublicKey('不是 PEM'), 'bad-hello')
  throwsCode(() => rawPublicKey(Buffer.alloc(65)), 'bad-hello')
  throwsCode(() => rawPublicKey(Buffer.from('04'.repeat(65), 'hex')), 'bad-hello')
  throwsCode(() => rawPublicKey(Buffer.alloc(10)), 'bad-hello')
  throwsCode(() => publicKeyFromRaw(Buffer.alloc(64)), 'bad-hello')
  const other = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey
  throwsCode(() => rawPublicKey(other), 'bad-hello')

  const serverNonce = randomBytes(32)
  const clientNonce = randomBytes(32)
  const sig = signAuth(id.privateKey, serverNonce, clientNonce, id.raw)
  assert.equal(Buffer.from(sig, 'base64url').length, 64)
  assert.equal(verifyAuth(id.raw, sig, serverNonce, clientNonce), true)
  assert.equal(verifyAuth(id.key, sig, serverNonce, clientNonce), true)
  assert.equal(verifyAuth(id.raw, sig, randomBytes(32), clientNonce), false, '换了服务端 nonce')
  assert.equal(verifyAuth(id.raw, sig, serverNonce, randomBytes(32)), false, '换了客户端 nonce')
  assert.equal(verifyAuth(identity().raw, sig, serverNonce, clientNonce), false, '换了公钥')
  assert.equal(verifyAuth(id.raw, Buffer.from(sig, 'base64url').subarray(0, 63).toString('base64url'), serverNonce, clientNonce), false, '签名短了')
  assert.equal(verifyAuth(id.raw, '不是 base64url!!', serverNonce, clientNonce), false)
  assert.equal(verifyAuth(id.raw, '', serverNonce, clientNonce), false)
  assert.equal(verifyAuth('坏公钥', sig, serverNonce, clientNonce), false)
  assert.equal(verifyAuth(id.raw, sig, 'x'.repeat(43), clientNonce), false)

  assert.equal(
    authMessage(serverNonce, clientNonce, id.raw).toString('hex'),
    Buffer.concat([
      Buffer.from(`${PROTOCOL} device-auth\0`, 'utf8'), serverNonce, clientNonce, id.raw,
    ]).toString('hex'),
  )

  const expected = createHash('sha256')
    .update(authMessage(serverNonce, Buffer.alloc(0), id.raw))
    .digest()
    .readUInt32BE(0) % 1_000_000
  const code = pairingCode(serverNonce, id.raw)
  assert.match(code, /^\d{6}$/)
  assert.equal(code, String(expected).padStart(6, '0'))
  assert.equal(pairingCode(serverNonce, id.publicKey), code, '同一对（nonce，公钥）永远同一个码')
  assert.notEqual(pairingCode(randomBytes(32), id.raw), code)
})

test('能力参数与结果：逐个能力的合法与非法形状', () => {
  const goodParams = [
    ['openExternal', { url: 'https://example.com/a?b=1' }, { url: 'https://example.com/a?b=1' }],
    ['pickDirectory', {}, {}],
    ['pickDirectory', { title: '选一个目录', 多余: 1 }, { title: '选一个目录' }],
    ['confirm', { kind: 'run.start', title: '开始？', detail: '细节', 多余: 1 }, { kind: 'run.start', title: '开始？', detail: '细节' }],
    ['notifications', { title: '好了', body: '正文', silent: false }, { title: '好了', body: '正文', silent: false }],
    ['clipboard', { op: 'readText', text: '丢掉' }, { op: 'readText' }],
    ['clipboard', { op: 'writeText', text: '你好' }, { op: 'writeText', text: '你好' }],
    ['browser', { op: 'open', url: 'https://a.example' }, { op: 'open', url: 'https://a.example' }],
    ['microphone', { op: 'status' }, { op: 'status' }],
    ['secureStorage', { op: 'status' }, { op: 'status' }],
    ['secureStorage', { op: 'encrypt', data: 'aGk=' }, { op: 'encrypt', data: 'aGk=' }],
    ['secureStorage', { op: 'decrypt', data: 'aGVsbG8=' }, { op: 'decrypt', data: 'aGVsbG8=' }],
  ]
  for (const [capability, params, expected] of goodParams) {
    assert.deepEqual(validateCapabilityParams(capability, params), expected, `${capability} ${JSON.stringify(params)}`)
  }

  const badParams = [
    ['openExternal', { url: 'http://example.com' }],
    ['openExternal', { url: 'https://user:pw@example.com' }],
    ['openExternal', { url: `https://example.com/${'x'.repeat(4096)}` }],
    ['openExternal', { url: 'https://example.com/a\nb' }],
    ['openExternal', {}],
    ['openExternal', null],
    ['pickDirectory', { title: 'x'.repeat(201) }],
    ['pickDirectory', { title: 7 }],
    ['confirm', { kind: '有空格', title: 't' }],
    ['confirm', { kind: 'ok', title: '' }],
    ['confirm', { kind: 'ok' }],
    ['notifications', { title: 't', silent: 'yes' }],
    ['notifications', { body: '没有标题' }],
    ['clipboard', { op: 'writeText', text: 'x'.repeat(262_145) }],
    ['clipboard', { op: 'writeText' }],
    ['clipboard', { op: '清空' }],
    ['browser', { op: 'open', url: 'ftp://a.example' }],
    ['browser', { op: 'close' }],
    ['microphone', { op: 'listen' }],
    ['secureStorage', { op: 'encrypt', data: 'aGk' }],
    ['secureStorage', { op: 'encrypt', data: 'aGk-_==' }],
    ['secureStorage', { op: 'encrypt', data: 'AB==' }],
    ['secureStorage', { op: 'decrypt', data: 'A'.repeat(4097) }],
    ['secureStorage', { op: 'wipe' }],
  ]
  for (const [capability, params] of badParams) {
    throwsCode(() => validateCapabilityParams(capability, params), 'invalid-params', `${capability} ${JSON.stringify(params)}`)
  }
  throwsCode(() => validateCapabilityParams('读屏', {}), 'not-supported')

  const goodResults = [
    ['openExternal', { 多余: 1 }, {}],
    ['pickDirectory', { path: '/tmp/x', 多余: 1 }, { path: '/tmp/x' }],
    ['pickDirectory', { path: null }, { path: null }],
    ['confirm', { confirmed: true }, { confirmed: true }],
    ['notifications', { 多余: 1 }, {}],
    ['clipboard', { text: '剪贴板里的字' }, { text: '剪贴板里的字' }],
    ['clipboard', {}, {}],
    ['browser', { opened: false }, { opened: false }],
    ['microphone', { status: 'denied' }, { status: 'denied' }],
    ['secureStorage', { available: true, backend: 'keychain' }, { available: true, backend: 'keychain' }],
    ['secureStorage', { data: 'aGk=' }, { data: 'aGk=' }],
  ]
  for (const [capability, result, expected] of goodResults) {
    assert.deepEqual(validateCapabilityResult(capability, result), expected, `${capability} ${JSON.stringify(result)}`)
  }

  const badResults = [
    ['openExternal', null],
    ['pickDirectory', { path: 42 }],
    ['pickDirectory', {}],
    ['pickDirectory', { path: 'x'.repeat(32769) }],
    ['confirm', { confirmed: 'yes' }],
    ['browser', { opened: 1 }],
    ['microphone', { status: 'maybe' }],
    ['clipboard', { text: 5 }],
    ['secureStorage', { available: true }],
    ['secureStorage', { available: 'yes', backend: 'keychain' }],
    ['secureStorage', { data: '不是 base64' }],
  ]
  for (const [capability, result] of badResults) {
    throwsCode(() => validateCapabilityResult(capability, result), 'invalid-params', `${capability} ${JSON.stringify(result)}`)
  }
  throwsCode(() => validateCapabilityResult('读屏', {}), 'not-supported')
})

test('确认策略：读剪贴板、解密凭据必须确认，其余不问', () => {
  const table = [
    ['openExternal', { url: 'https://a.example' }, 'none'],
    ['pickDirectory', {}, 'none'],
    ['confirm', { kind: 'run.start', title: 't' }, 'none'],
    ['notifications', { title: 't' }, 'none'],
    ['clipboard', { op: 'readText' }, 'always'],
    ['clipboard', { op: 'writeText', text: 'x' }, 'none'],
    ['browser', { op: 'open', url: 'https://a.example' }, 'none'],
    ['microphone', { op: 'status' }, 'none'],
    ['secureStorage', { op: 'status' }, 'none'],
    ['secureStorage', { op: 'encrypt', data: 'aGk=' }, 'always'],
    ['secureStorage', { op: 'decrypt', data: 'aGk=' }, 'always'],
  ]
  for (const [capability, params, expected] of table) {
    assert.equal(confirmPolicy(capability, params), expected, `${capability} ${JSON.stringify(params)}`)
  }
  throwsCode(() => confirmPolicy('clipboard', { op: '清空' }), 'invalid-params')
  throwsCode(() => confirmPolicy('读屏', {}), 'not-supported')
  assert.deepEqual([...CONFIRM_POLICIES], ['none', 'first-use', 'always'])
  assert.deepEqual([...CREDENTIAL_KINDS], ['oidc'])
})

test('帧校验：握手前只收 hello，握手后收结果；admin 要单独开门', () => {
  const id = identity()
  const serverNonce = randomBytes(32)
  const hello = helloOf(id, { serverNonce })
  assert.equal(validateClientFrame(hello, { phase: 'pre-hello' }), hello, '原样返回同一个头')

  const readyFrames = [
    { t: 'result', id: 1, ok: true, result: { confirmed: true } },
    { t: 'result', id: 2, ok: false, error: { code: 'denied', message: '主人不让', retryable: false, details: { a: 1 } } },
    { t: 'ping', at: 1 },
    { t: 'pong', at: 2 },
    { t: 'migrate', id: 3, kind: 'oidc', bundle: { refresh: 'x' } },
  ]
  for (const frame of readyFrames) {
    assert.equal(validateClientFrame(frame, { phase: 'ready' }), frame, frame.t)
    throwsCode(() => validateClientFrame(frame, { phase: 'pre-hello' }), 'bad-frame')
  }
  throwsCode(() => validateClientFrame(hello, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'invoke', id: 1, capability: 'confirm', params: {}, caller: null, timeoutMs: 1, confirm: 'none' }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'result', id: 0, ok: true, result: {} }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'result', id: 1, ok: true }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'result', id: 1, ok: false, error: { code: '', message: 'x' } }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'result', id: 1, ok: false, error: { code: 'x', message: 'y'.repeat(2001) } }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'ping' }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'migrate', id: 1, kind: '别的', bundle: {} }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'migrate', id: 1, kind: 'oidc', bundle: { big: 'x'.repeat(DEFAULT_LIMITS.maxCredentialBytes) } }, { phase: 'ready' }), 'too-large')
  throwsCode(() => validateClientFrame(null, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'ping', at: 1 }, { phase: '乱写的阶段' }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'ping', at: 'x'.repeat(100) }, { phase: 'ready', maxFrameBytes: 50 }), 'too-large')

  const admin = { t: 'admin', id: 1, action: 'connector.confirm', index: 1 }
  throwsCode(() => validateClientFrame(admin, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateClientFrame(admin, { phase: 'pre-hello' }), 'bad-frame')
  assert.equal(validateClientFrame(admin, { phase: 'ready', allowAdmin: true }), admin)
  assert.equal(validateClientFrame(admin, { phase: 'pre-hello', allowAdmin: true }), admin)
  throwsCode(() => validateClientFrame({ t: 'admin', id: 1, action: '带 空格' }, { phase: 'ready', allowAdmin: true }), 'bad-frame')
  throwsCode(() => validateClientFrame({ t: 'admin', id: 0, action: 'x' }, { phase: 'ready', allowAdmin: true }), 'bad-frame')

  const tampered = { ...hello, device: { ...hello.device, deviceId: deviceIdOf(identity().raw) } }
  throwsCode(() => validateClientFrame(tampered, { phase: 'pre-hello' }), 'bad-hello')
  throwsCode(() => validateClientFrame({ ...hello, device: { ...hello.device, platform: 'aix' } }, { phase: 'pre-hello' }), 'bad-hello')
  throwsCode(() => validateClientFrame({ ...hello, device: { ...hello.device, name: 'x'.repeat(DEFAULT_LIMITS.maxNameChars + 1) } }, { phase: 'pre-hello' }), 'bad-hello')
  throwsCode(() => validateClientFrame({ ...hello, capabilities: ['读屏'] }, { phase: 'pre-hello' }), 'bad-hello')
  throwsCode(() => validateClientFrame({ ...hello, nonce: randomBytes(16).toString('base64url') }, { phase: 'pre-hello' }), 'bad-hello')
  throwsCode(() => validateClientFrame({ ...hello, sig: 'AAAA' }, { phase: 'pre-hello' }), 'bad-hello')
  throwsCode(() => validateClientFrame({ ...hello, key: Buffer.alloc(65).toString('base64url') }, { phase: 'pre-hello' }), 'bad-hello')
  throwsCode(() => validateClientFrame({ ...hello, credentials: 'yes' }, { phase: 'pre-hello' }), 'bad-hello')
  throwsCode(() => validateClientFrame({ ...hello, supportedMajors: [1.5] }, { phase: 'pre-hello' }), 'bad-hello')
})

test('服务端帧：challenge/ready 握手、invoke 的形状、版本不支持', () => {
  const challenge = { t: 'challenge', protocol: PROTOCOL, hostMajors: [MAJOR], serverNonce: randomBytes(32).toString('base64url'), time: 1 }
  const ready = {
    t: 'ready', major: MAJOR, minor: MINOR, deviceId: 'abc', host: { name: '书房的 Runtime', productVersion: '1.0.0', platform: 'linux' },
    capabilities: ['confirm'], credentials: false,
    limits: {
      maxFrameBytes: DEFAULT_LIMITS.maxFrameBytes, maxInvokeBytes: DEFAULT_LIMITS.maxInvokeBytes,
      defaultTimeoutMs: DEFAULT_LIMITS.defaultTimeoutMs, maxTimeoutMs: DEFAULT_LIMITS.maxTimeoutMs,
      resumeWindowMs: DEFAULT_LIMITS.resumeWindowMs,
    },
    pending: [1, 2], time: 2,
  }
  const preReady = [
    challenge,
    ready,
    { t: 'rejected', reason: 'device-revoked', details: { until: 1 } },
    { t: 'enroll-pending', pairingCode: '012345', expiresAt: 3 },
  ]
  for (const frame of preReady) {
    assert.equal(validateServerFrame(frame, { phase: 'pre-ready' }), frame, frame.t)
    throwsCode(() => validateServerFrame(frame, { phase: 'ready' }), 'bad-frame')
  }
  throwsCode(() => validateServerFrame({ ...challenge, protocol: '别的/2' }, { phase: 'pre-ready' }), 'version-unsupported')
  throwsCode(() => validateServerFrame({ ...challenge, serverNonce: 'AAAA' }, { phase: 'pre-ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ ...ready, major: 2 }, { phase: 'pre-ready' }), 'version-unsupported')
  throwsCode(() => validateServerFrame({ ...ready, pending: [0] }, { phase: 'pre-ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ ...ready, limits: { maxFrameBytes: 1 } }, { phase: 'pre-ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ t: 'enroll-pending', pairingCode: '12345', expiresAt: 1 }, { phase: 'pre-ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ t: 'rejected' }, { phase: 'pre-ready' }), 'bad-frame')

  const invoke = invokeFrame({
    id: 1, capability: 'clipboard', params: { op: 'readText' }, caller: { sessionId: 's', runId: 'r' }, timeoutMs: 1000, confirm: 'always',
  })
  assert.deepEqual(invoke, {
    t: 'invoke', id: 1, capability: 'clipboard', params: { op: 'readText' },
    caller: { sessionId: 's', runId: 'r' }, timeoutMs: 1000, confirm: 'always',
  })
  assert.equal(validateServerFrame(invoke, { phase: 'ready' }), invoke)
  assert.equal(validateServerFrame({ ...invoke, replayed: true }, { phase: 'ready' }).replayed, true)
  assert.equal(validateServerFrame(invokeFrame({ id: 2, capability: 'confirm', params: { kind: 'k', title: 't' }, timeoutMs: 5, confirm: 'none' }), { phase: 'ready' }).caller, null)
  throwsCode(() => validateServerFrame({ ...invoke, capability: '读屏' }, { phase: 'ready' }), 'not-supported')
  throwsCode(() => validateServerFrame({ ...invoke, params: { op: '清空' } }, { phase: 'ready' }), 'invalid-params')
  throwsCode(() => validateServerFrame({ ...invoke, caller: { sessionId: 'x'.repeat(DEFAULT_LIMITS.maxCallerChars + 1) } }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ ...invoke, caller: 's-1' }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ ...invoke, confirm: '随便' }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ ...invoke, timeoutMs: 0 }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame(invoke, { phase: 'pre-ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ ...invoke, id: 0 }, { phase: 'ready' }), 'bad-frame')

  for (const frame of [{ t: 'migrated', id: 1, ok: true, outcome: 'imported' }, { t: 'ping', at: 1 }, { t: 'pong', at: 2 }, { t: 'revoked', reason: 'revoked-by-owner' }]) {
    assert.equal(validateServerFrame(frame, { phase: 'ready' }), frame, frame.t)
  }
  throwsCode(() => validateServerFrame({ t: 'migrated', id: 1, ok: false }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame({ t: 'revoked' }, { phase: 'ready' }), 'bad-frame')
  throwsCode(() => validateServerFrame(invoke, { phase: 'ready', maxFrameBytes: 10 }), 'too-large')

  assert.deepEqual(resultFrame(7, { ok: true, result: { confirmed: true } }), { t: 'result', id: 7, ok: true, result: { confirmed: true } })
  assert.deepEqual(resultFrame(7, { ok: false, error: { code: 'denied', message: '不行', retryable: true, details: { a: 1 } } }), {
    t: 'result', id: 7, ok: false, error: { code: 'denied', message: '不行', retryable: true, details: { a: 1 } },
  })
  assert.deepEqual(resultFrame(7, { ok: false, error: { code: 'denied', message: '不行' } }), {
    t: 'result', id: 7, ok: false, error: { code: 'denied', message: '不行', retryable: false },
  })
  assert.deepEqual(resultFrame(7, { ok: false }), { t: 'result', id: 7, ok: false, error: { code: 'failed', message: 'failed', retryable: false } })
  assert.deepEqual(errorBody('x', 'y'), { code: 'x', message: 'y', retryable: false })
  assert.deepEqual(errorBody('x', 'y', { retryable: true, details: { a: 1 } }), { code: 'x', message: 'y', retryable: true, details: { a: 1 } })
  assert.ok(new ProtocolError('bad-frame', 'x') instanceof Error)
})

test('共享文件的转一手：只有一行 export *，打包时才能原样替换', () => {
  const text = readFileSync(new URL('../../edition/runtime/cli/lib/connector-protocol.mjs', import.meta.url), 'utf8')
  assert.deepEqual(sharedForward(text), { specifier: '../../../shared/connector-protocol.mjs', name: 'connector-protocol.mjs' })
  const layout = layoutIn(temp('tokenworks-connector-layout-'))
  assert.equal(layout.connectorSocket, join(layout.stateHome, 'connector.sock'))
  assert.equal(layout.connectorDevicesFile, join(layout.stateHome, 'connector-devices.json'))
})

// ───────────────────────────── 设备库 ─────────────────────────────

test('设备库：落盘、重新打开、限额、吊销幂等、坏文件', () => {
  const root = temp('tokenworks-connector-devices-')
  try {
    const layout = layoutIn(root)
    let clock = Date.UTC(2026, 0, 1)
    const now = () => clock
    const store = createDeviceStore(layout, { maxDevices: 2, now })
    assert.deepEqual(store.list(), [], '文件不存在就是空的')
    assert.equal(store.get('没有这台'), null)

    const first = identity('甲')
    const second = identity('乙')
    const added = store.add({
      deviceId: first.deviceId, key: first.key, name: first.name, platform: 'darwin', appVersion: '1.0.0',
      capabilities: ['confirm', 'clipboard'],
    })
    assert.deepEqual(added, {
      deviceId: first.deviceId, key: first.key, name: first.name, platform: 'darwin', appVersion: '1.0.0',
      capabilities: ['confirm', 'clipboard'], trustedAt: clock, lastConnectedAt: null, revokedAt: null,
    })
    clock += 1000
    store.add({
      deviceId: second.deviceId, key: second.key, name: second.name, platform: 'linux', appVersion: '2.0.0', capabilities: [],
    })
    assert.equal(modeOf(layout.connectorDevicesFile), 0o600)
    assert.equal(modeOf(dirname(layout.connectorDevicesFile)), 0o700)

    const reopened = createDeviceStore(layout, { maxDevices: 2, now })
    assert.deepEqual(reopened.list().map(device => device.deviceId), [first.deviceId, second.deviceId], '按登记时间排序')
    assert.deepEqual(reopened.get(first.deviceId), added)

    throwsCode(() => reopened.add({ deviceId: first.deviceId, key: first.key, name: '甲', platform: 'darwin', appVersion: '1.0.0', capabilities: [] }), 'device-exists')
    const third = identity('丙')
    throwsCode(() => reopened.add({ deviceId: third.deviceId, key: third.key, name: '丙', platform: 'win32', appVersion: '1.0.0', capabilities: [] }), 'device-limit')
    assert.throws(() => reopened.add({ deviceId: 'x', key: 'k', name: 'n', platform: 'darwin', appVersion: '1', capabilities: '不是数组' }), TypeError)

    clock += 5000
    assert.equal(reopened.touch(first.deviceId, clock).lastConnectedAt, clock)
    throwsCode(() => reopened.touch('没有这台'), 'no-such-device')
    assert.deepEqual(reopened.grant(first.deviceId, ['clipboard', 'clipboard', 'notifications']).capabilities, ['clipboard', 'notifications'])
    throwsCode(() => reopened.grant('没有这台', []), 'no-such-device')

    const revoked = reopened.revoke(first.deviceId, clock)
    assert.equal(revoked.revokedAt, clock)
    assert.equal(reopened.revoke(first.deviceId, clock + 9999).revokedAt, clock, '重复吊销保留第一次的时间')
    throwsCode(() => reopened.revoke('没有这台'), 'no-such-device')
    assert.equal(reopened.list().length, 2, '吊销的设备还在库里')
    // 吊销掉的设备不占名额
    assert.equal(reopened.add({ deviceId: third.deviceId, key: third.key, name: '丙', platform: 'win32', appVersion: '1.0.0', capabilities: [] }).deviceId, third.deviceId)

    writeFileSync(layout.connectorDevicesFile, '{ 这不是 JSON')
    throwsCode(() => createDeviceStore(layout).list(), 'device-store-corrupt')
    writeFileSync(layout.connectorDevicesFile, JSON.stringify({ schemaVersion: 2, devices: [] }))
    throwsCode(() => createDeviceStore(layout).list(), 'device-store-corrupt')
    writeFileSync(layout.connectorDevicesFile, JSON.stringify({ schemaVersion: 1, devices: [{ deviceId: 'x' }] }))
    throwsCode(() => createDeviceStore(layout).list(), 'device-store-corrupt')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('设备库：连续三次登记失败封一小时，到期自动解开', () => {
  const root = temp('tokenworks-connector-block-')
  try {
    const layout = layoutIn(root)
    let clock = Date.UTC(2026, 0, 1)
    const store = createDeviceStore(layout, { now: () => clock })
    assert.equal(store.enrollBlocked(), false)
    assert.equal(store.enrollBlockedUntil(), null)
    store.recordEnrollFailure()
    store.recordEnrollFailure()
    assert.equal(store.enrollBlocked(), false, '两次还不够')
    const blocked = store.recordEnrollFailure()
    assert.equal(blocked.failures, 3)
    assert.equal(blocked.blockedUntil, clock + 60 * 60 * 1000)
    assert.equal(store.enrollBlocked(), true)
    assert.equal(createDeviceStore(layout, { now: () => clock }).enrollBlocked(), true, '封禁也落盘')

    clock += 60 * 60 * 1000 - 1
    assert.equal(store.enrollBlocked(), true)
    clock += 1
    assert.equal(store.enrollBlocked(), false, '满一小时就解开')

    // 解封之后重新数：又要连着三次才再封
    store.recordEnrollFailure()
    store.recordEnrollFailure()
    assert.equal(store.enrollBlocked(), false)
    store.recordEnrollFailure()
    assert.equal(store.enrollBlocked(), true)

    store.clearEnrollBlock()
    assert.equal(store.enrollBlocked(), false)
    assert.equal(store.enrollBlockedUntil(), null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// ───────────────────────────── 中枢：登记 ─────────────────────────────

test('登记：待确认 → 主人确认 → 之后握手直接 ready', () => {
  const root = temp('tokenworks-connector-enroll-')
  try {
    const { hub, store, audit } = makeHub(root)
    const id = identity()
    const { session, outcome } = connect(hub, id, { capabilities: ['confirm', 'clipboard', 'secureStorage'] })
    assert.equal(outcome.status, 'pending')
    assert.match(outcome.pairingCode, /^\d{6}$/)
    assert.equal(outcome.index, 1, '序号从 1 起')
    assert.deepEqual(hub.listPending(), [{
      index: 1, deviceId: id.deviceId, name: id.name, platform: 'darwin', appVersion: '1.2.3',
      offered: ['confirm', 'clipboard', 'secureStorage'], pairingCode: outcome.pairingCode,
      createdAt: outcome.expiresAt - DEFAULT_LIMITS.enrollTimeoutMs, expiresAt: outcome.expiresAt,
    }])
    assert.deepEqual(audit.events, [{
      event: 'connector.enrollment-requested',
      fields: { deviceId: id.deviceId, name: id.name, platform: 'darwin' },
    }])
    assert.equal(hub.connected().length, 0, '没确认之前不算连上')

    const device = hub.confirmEnrollment(outcome.index, { capabilities: ['confirm', 'clipboard', 'secureStorage', 'credentials'] })
    assert.equal(device.deviceId, id.deviceId)
    assert.deepEqual(device.capabilities, ['confirm', 'clipboard'], 'secureStorage 默认不给，credentials 没开也不给')
    assert.equal(store.get(id.deviceId).deviceId, id.deviceId)
    assert.deepEqual(hub.listPending(), [])
    assert.equal(hub.connected().length, 1)
    assert.deepEqual(hub.connected()[0].capabilities, ['confirm', 'clipboard'])
    assert.equal(audit.events.at(-1).event, 'connector.enrolled')

    // 已经登记过的设备再来：握手直接过，授权是「存下来的 ∩ 客户端报的 ∩ 服务端允许的」
    const again = connect(hub, id, { capabilities: ['confirm', 'notifications'] })
    assert.deepEqual(again.outcome, { status: 'ready', granted: ['confirm'], credentials: false })
    assert.equal(again.session.deviceId, id.deviceId)
    assert.deepEqual(again.session.capabilities, ['confirm'])
    assert.equal(audit.events.at(-1).event, 'connector.connected')
    assert.deepEqual(audit.events.at(-1).fields, { deviceId: id.deviceId, name: id.name, capabilities: ['confirm'] })

    throwsCode(() => hub.confirmEnrollment(99), 'no-such-enrollment')
    throwsCode(() => hub.cancelEnrollment(99), 'no-such-enrollment')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('登记：签名、版本、吊销、封禁、名额各类拒绝', () => {
  const root = temp('tokenworks-connector-reject-')
  try {
    let clock = Date.UTC(2026, 0, 1)
    const { hub, store } = makeHub(root, { config: { maxDevices: 1 }, now: () => clock })

    const badSig = identity('签名坏的')
    const session = fakeSession()
    const serverNonce = randomBytes(32)
    const hello = helloOf(badSig, { serverNonce })
    hello.sig = signAuth(badSig.privateKey, randomBytes(32), Buffer.from(hello.nonce, 'base64url'), badSig.raw)
    assert.deepEqual(hub.enroll(session, hello), { status: 'rejected', reason: 'bad-signature' })

    const wrongNonce = identity('nonce 不对')
    const hello2 = helloOf(wrongNonce, { serverNonce: randomBytes(32) })
    hello2.serverNonce = randomBytes(32).toString('base64url')
    assert.deepEqual(hub.enroll(fakeSession(), hello2), { status: 'rejected', reason: 'bad-signature' })

    const old = identity('老版本')
    assert.deepEqual(hub.enroll(fakeSession(), helloOf(old, { serverNonce: randomBytes(32), supportedMajors: [2] })), {
      status: 'rejected', reason: 'version-unsupported', details: { hostMajors: [MAJOR], upgrade: 'client' },
    })

    const liar = identity('设备号乱报')
    const hello3 = helloOf(liar, { serverNonce: randomBytes(32) })
    hello3.device.deviceId = deviceIdOf(identity().raw)
    assert.deepEqual(hub.enroll(fakeSession(), hello3), { status: 'rejected', reason: 'bad-hello' })

    const noNonce = helloOf(identity(), { serverNonce: randomBytes(32) })
    delete noNonce.serverNonce
    assert.deepEqual(hub.enroll(fakeSession(), noNonce), { status: 'rejected', reason: 'bad-hello' })

    // 名额：先登记一台，第二台就满了
    const first = identity('第一台')
    const pending = connect(hub, first)
    assert.equal(pending.outcome.status, 'pending')
    hub.confirmEnrollment(pending.outcome.index)
    const second = identity('第二台')
    assert.deepEqual(hub.enroll(fakeSession(), helloOf(second, { serverNonce: randomBytes(32) })), {
      status: 'rejected', reason: 'device-limit', details: { maxDevices: 1 },
    })

    // 吊销之后就是 device-revoked
    hub.revoke(first.deviceId)
    assert.deepEqual(hub.enroll(fakeSession(), helloOf(first, { serverNonce: randomBytes(32) })), { status: 'rejected', reason: 'device-revoked' })

    // 封禁
    store.recordEnrollFailure()
    store.recordEnrollFailure()
    store.recordEnrollFailure()
    const blocked = hub.enroll(fakeSession(), helloOf(second, { serverNonce: randomBytes(32) }))
    assert.equal(blocked.status, 'rejected')
    assert.equal(blocked.reason, 'enroll-blocked')
    assert.equal(blocked.details.until, clock + 60 * 60 * 1000)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('登记：主人不确认就超时，超时与拒绝都记一次失败', async () => {
  const root = temp('tokenworks-connector-timeout-')
  try {
    const { hub, store, audit } = makeHub(root, { config: { enrollTimeoutMs: 20 } })
    const id = identity()
    const { session, outcome } = connect(hub, id)
    assert.equal(outcome.status, 'pending')
    await wait(60)
    assert.deepEqual(hub.listPending(), [])
    assert.deepEqual(session.closed, ['enroll-timeout'])
    assert.equal(audit.events.at(-1).event, 'connector.enrollment-timeout')
    throwsCode(() => hub.confirmEnrollment(outcome.index), 'no-such-enrollment')

    const declined = connect(hub, identity('被拒绝的'))
    assert.equal(declined.outcome.status, 'pending')
    assert.equal(hub.cancelEnrollment(declined.outcome.index), true)
    assert.deepEqual(declined.session.closed, ['enroll-declined'])
    assert.equal(audit.events.at(-1).event, 'connector.enrollment-declined')
    assert.equal(audit.events.at(-1).fields.index, declined.outcome.index)
    // 两次失败：还不到封禁
    assert.equal(store.enrollBlocked(), false)
    hub.stop()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// ───────────────────────────── 中枢：调用 ─────────────────────────────

test('调用：发给设备的帧字段精确，结果按能力表归一化', async () => {
  const root = temp('tokenworks-connector-invoke-')
  try {
    const { hub, audit } = makeHub(root, { config: { defaultTimeoutMs: 1000, maxTimeoutMs: 5000 } })
    const id = identity()
    const { session } = enrolled(hub, id, { capabilities: ['confirm', 'clipboard', 'notifications'] })

    const first = hub.invoke('confirm', { kind: 'run.start', title: '开始？', detail: '细节', 多余: 1 }, {
      caller: { sessionId: 's-1', runId: 'r-1', 别的: '丢掉' },
    })
    assert.deepEqual(session.sent, [{
      t: 'invoke', id: 1, capability: 'confirm',
      params: { kind: 'run.start', title: '开始？', detail: '细节' },
      caller: { sessionId: 's-1', runId: 'r-1' },
      timeoutMs: 1000, confirm: 'none',
    }])
    assert.equal(hub.settle(id.deviceId, 1, { ok: true, result: { confirmed: true, 多余: 1 } }), true)
    assert.deepEqual(await within(first), { confirmed: true })

    const second = hub.invoke('clipboard', { op: 'readText' })
    assert.deepEqual(session.sent[1], {
      t: 'invoke', id: 2, capability: 'clipboard', params: { op: 'readText' }, caller: null, timeoutMs: 1000, confirm: 'always',
    })
    assert.equal(hub.settle(id.deviceId, 2, { ok: true, result: { text: '剪贴板里的字' } }), true)
    assert.deepEqual(await within(second), { text: '剪贴板里的字' })

    // 默认策略之上可以更严（none → always），不能更松
    const third = hub.invoke('notifications', { title: '好了' }, { confirm: 'always', timeoutMs: 9000 })
    assert.equal(session.sent[2].confirm, 'always')
    assert.equal(session.sent[2].timeoutMs, 5000, '超时封顶')
    await rejectsCode(hub.invoke('clipboard', { op: 'readText' }, { confirm: 'none' }), 'invalid-params')
    await rejectsCode(hub.invoke('clipboard', { op: 'readText' }, { confirm: 'first-use' }), 'invalid-params')
    await rejectsCode(hub.invoke('notifications', { title: '好了' }, { confirm: '随便' }), 'invalid-params')
    assert.equal(session.sent.length, 3, '被拒的调用不往设备上发')
    hub.settle(id.deviceId, 3, { ok: false, error: { code: 'denied', message: '主人不让', retryable: false, details: { why: 'no' } } })
    await assert.rejects(within(third), error => {
      assert.ok(error instanceof ConnectorError)
      assert.equal(error.code, 'denied')
      assert.equal(error.message, '主人不让')
      assert.equal(error.retryable, false)
      assert.deepEqual(error.details, { why: 'no' })
      return true
    })

    // 设备返回的结果不合能力表：按 invalid-params 失败
    const fourth = hub.invoke('confirm', { kind: 'run.stop', title: '停？' })
    hub.settle(id.deviceId, 4, { ok: true, result: { confirmed: '是' } })
    await rejectsCode(within(fourth), 'invalid-params')
    // 错误体本身形状不对
    const fifth = hub.invoke('confirm', { kind: 'run.stop', title: '停？' })
    hub.settle(id.deviceId, 5, { ok: false, error: { message: '没有 code' } })
    await rejectsCode(within(fifth), 'invalid-params')

    const invokeEvent = callId => audit.events.find(entry => entry.event === 'connector.invoke' && entry.fields.id === callId)
    assert.deepEqual(invokeEvent(1).fields, {
      deviceId: id.deviceId, id: 1, capability: 'confirm', caller: { sessionId: 's-1', runId: 'r-1' },
      confirm: 'none', outcome: 'ok', durationMs: invokeEvent(1).fields.durationMs,
    })
    assert.equal(invokeEvent(2).fields.confirm, 'always')
    assert.equal(invokeEvent(3).fields.outcome, 'error')
    assert.equal(invokeEvent(3).fields.errorCode, 'denied')
    assert.equal(invokeEvent(4).fields.errorCode, 'invalid-params')
    assert.equal(invokeEvent(5).fields.errorCode, 'invalid-params')
    hub.stop()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('调用：没设备、没授权、参数不合法、发不出去', async () => {
  const root = temp('tokenworks-connector-invoke-errors-')
  try {
    const { hub } = makeHub(root)
    await rejectsCode(hub.invoke('confirm', { kind: 'k', title: 't' }), 'connector-unavailable')
    await assert.rejects(hub.invoke('confirm', { kind: 'k', title: 't' }), error => {
      assert.equal(error.retryable, true)
      return true
    })
    await rejectsCode(hub.invoke('confirm', { kind: 'k', title: 't' }, { deviceId: '没有这台' }), 'connector-unavailable')
    await rejectsCode(hub.invoke('读屏', {}), 'not-supported')
    await rejectsCode(hub.invoke('confirm', { kind: '有空格', title: 't' }), 'invalid-params')
    await rejectsCode(hub.invoke('confirm', { kind: 'k', title: 't' }, { caller: 's-1' }), 'invalid-params')

    const id = identity()
    const { session } = enrolled(hub, id, { capabilities: ['confirm'] })
    await rejectsCode(hub.invoke('clipboard', { op: 'readText' }), 'connector-unavailable', '没有连着能提供这个能力的设备')
    await rejectsCode(hub.invoke('clipboard', { op: 'readText' }, { deviceId: id.deviceId }), 'capability-not-granted')
    await rejectsCode(hub.invoke('secureStorage', { op: 'status' }, { deviceId: id.deviceId }), 'capability-not-granted')
    assert.deepEqual(session.sent, [], '失败的调用不往设备上发任何东西')

    session.sendFails = true
    await rejectsCode(hub.invoke('confirm', { kind: 'k', title: 't' }), 'connector-unavailable')
    session.sendFails = false
    session.sendThrows = true
    await rejectsCode(hub.invoke('confirm', { kind: 'k', title: 't' }), 'connector-unavailable')

    // 换一台也连着、也有这个能力的设备：默认挑最近接上的那台
    const other = identity('第二台')
    const second = enrolled(hub, other, { capabilities: ['confirm'] })
    const call = hub.invoke('confirm', { kind: 'k', title: 't' })
    assert.equal(second.session.sent.length, 1, '发给最近接上的那台')
    hub.settle(other.deviceId, 1, { ok: true, result: { confirmed: true } })
    assert.deepEqual(await within(call), { confirmed: true })
    hub.stop()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('调用：超时、迟到与重复的结果不算数', async () => {
  const root = temp('tokenworks-connector-invoke-timeout-')
  try {
    const { hub, audit } = makeHub(root, { config: { defaultTimeoutMs: 30 } })
    const id = identity()
    const { session } = enrolled(hub, id, { capabilities: ['confirm'] })

    const slow = hub.invoke('confirm', { kind: 'k', title: 't' })
    await assert.rejects(within(slow), error => {
      assert.equal(error.code, 'invoke-timeout')
      assert.equal(error.retryable, true)
      return true
    })
    assert.equal(hub.settle(id.deviceId, 1, { ok: true, result: { confirmed: true } }), false, '迟到的不算')
    assert.equal(audit.events.filter(entry => entry.event === 'connector.invoke').length, 1, '只审计一次')

    const good = hub.invoke('confirm', { kind: 'k', title: 't' })
    assert.equal(hub.settle(id.deviceId, 2, { ok: true, result: { confirmed: false } }), true)
    assert.deepEqual(await within(good), { confirmed: false })
    assert.equal(hub.settle(id.deviceId, 2, { ok: false, error: { code: 'denied', message: 'x' } }), false, '重复的不算')
    assert.equal(hub.settle(id.deviceId, 999, { ok: true, result: {} }), false, '不认识的 id')
    assert.equal(hub.settle('别的设备', 1, { ok: true, result: {} }), false)
    assert.deepEqual(await within(good), { confirmed: false })
    assert.equal(session.sent.length, 2)
    hub.stop()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('调用：掉线后窗口内重连带 replayed 重发，超出窗口按 connector-disconnected 失败', async () => {
  const root = temp('tokenworks-connector-resume-')
  try {
    const { hub, audit } = makeHub(root, { config: { defaultTimeoutMs: 2000, resumeWindowMs: 40 } })
    const id = identity()
    const { session } = enrolled(hub, id, { capabilities: ['confirm'] })

    const call = hub.invoke('confirm', { kind: 'k', title: 't' })
    assert.equal(hub.detach(session), true)
    assert.equal(hub.detach(session), false, '重复 detach 什么都不做')
    assert.equal(audit.events.at(-1).event, 'connector.disconnected')
    assert.deepEqual(hub.connected(), [])

    const back = fakeSession()
    back.deviceId = id.deviceId
    back.capabilities = ['confirm']
    hub.attach(back)
    assert.deepEqual(back.sent, [{
      t: 'invoke', id: 1, capability: 'confirm', params: { kind: 'k', title: 't' },
      caller: null, timeoutMs: 2000, confirm: 'none', replayed: true,
    }], '重连后带 replayed 重发同一个 id')
    assert.equal(hub.settle(id.deviceId, 1, { ok: true, result: { confirmed: true } }), true)
    assert.deepEqual(await within(call), { confirmed: true })

    const lost = hub.invoke('confirm', { kind: 'k', title: 't2' })
    assert.equal(back.sent.length, 2, '重连之后新发的调用是新的一个帧')
    assert.equal(back.sent[1].id, 2)
    assert.equal('replayed' in back.sent[1], false)
    assert.equal(hub.detach(back), true)
    await assert.rejects(within(lost), error => {
      assert.equal(error.code, 'connector-disconnected')
      assert.equal(error.retryable, true)
      return true
    })
    assert.equal(audit.events.at(-1).event, 'connector.invoke')
    assert.equal(audit.events.at(-1).fields.errorCode, 'connector-disconnected')
    hub.stop()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('主人操作：吊销通知并关连接、未结算的调用失败；改授权不影响线上连接', async () => {
  const root = temp('tokenworks-connector-revoke-')
  try {
    const { hub, store, audit } = makeHub(root, { config: { defaultTimeoutMs: 2000 } })
    const id = identity()
    const { session } = enrolled(hub, id, { capabilities: ['confirm'] })
    const call = hub.invoke('confirm', { kind: 'k', title: 't' })

    const granted = hub.grant(id.deviceId, ['confirm', 'notifications', 'secureStorage', 'credentials'])
    assert.deepEqual(granted.capabilities, ['confirm', 'notifications'], '只留服务端允许的')
    assert.deepEqual(hub.connected()[0].capabilities, ['confirm'], '线上连接保留握手时谈好的')
    throwsCode(() => hub.grant('没有这台', []), 'no-such-device')

    const revoked = hub.revoke(id.deviceId)
    assert.equal(revoked.revokedAt !== null, true)
    assert.deepEqual(session.sent.at(-1), { t: 'revoked', reason: 'revoked-by-owner' })
    assert.deepEqual(session.closed, ['revoked'])
    await rejectsCode(within(call), 'device-revoked')
    assert.deepEqual(hub.connected(), [])
    assert.equal(audit.events.at(-1).event, 'connector.revoked')
    assert.deepEqual(audit.events.at(-1).fields, { deviceId: id.deviceId })
    throwsCode(() => hub.revoke('没有这台'), 'no-such-device')
    assert.equal(store.get(id.deviceId).revokedAt, revoked.revokedAt)
    hub.stop()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('凭据迁移：四道闸门、接收端抛错、审计里没有 bundle', async () => {
  const roots = []
  const hubIn = options => {
    const root = temp('tokenworks-connector-migrate-')
    roots.push(root)
    return makeHub(root, options)
  }
  try {
    const bundle = { refresh: 'R-1', idToken: 'T-1' }
    const calls = []
    const sink = async (device, payload) => {
      calls.push({ device, payload })
      return { ok: true, outcome: 'imported' }
    }

    // 闸门一：配置没开（主人给了 credentials 也白给，授权落盘时就被过滤掉了）
    const closed = hubIn({ config: { allowCredentials: false }, sink })
    const id = identity()
    const closedDevice = enrolled(closed.hub, id, { capabilities: ['confirm', 'credentials'] })
    assert.deepEqual(closedDevice.device.capabilities, ['confirm'])
    await rejectsCode(closed.hub.migrate(id.deviceId, { kind: 'oidc', bundle }), 'capability-not-granted')
    await rejectsCode(closed.hub.migrate(id.deviceId, { kind: '别的', bundle }), 'not-supported')
    await rejectsCode(closed.hub.migrate(id.deviceId, { kind: 'oidc', bundle: '不是对象' }), 'invalid-params')
    await rejectsCode(closed.hub.migrate(id.deviceId, { kind: 'oidc', bundle: { big: 'x'.repeat(DEFAULT_LIMITS.maxCredentialBytes) } }), 'invalid-params')
    assert.equal(calls.length, 0, '闸门没过就不碰接收端')
    closed.hub.stop()

    // 闸门二：设备没有 credentials 授权
    const open = hubIn({ config: { allowCredentials: true } })
    enrolled(open.hub, id, { capabilities: ['confirm'] })
    await rejectsCode(open.hub.migrate(id.deviceId, { kind: 'oidc', bundle }), 'capability-not-granted')
    await rejectsCode(open.hub.migrate('没有这台', { kind: 'oidc', bundle }), 'no-such-device')
    // 闸门三：授权有，但设备不在线
    const offline = identity('不在线的')
    const { session: offlineSession } = enrolled(open.hub, offline, { capabilities: ['credentials'], offered: [] })
    open.hub.detach(offlineSession)
    await rejectsCode(open.hub.migrate(offline.deviceId, { kind: 'oidc', bundle }), 'connector-unavailable')
    open.hub.stop()

    // 闸门四：没有接收端
    const noSink = hubIn({ config: { allowCredentials: true } })
    enrolled(noSink.hub, id, { capabilities: ['credentials'], offered: [] })
    await rejectsCode(noSink.hub.migrate(id.deviceId, { kind: 'oidc', bundle }), 'not-supported')
    noSink.hub.stop()

    // 四道都过：交给接收端，审计里只有设备号、类型与结局
    const withSink = hubIn({ config: { allowCredentials: true }, sink })
    const { session: granted } = enrolled(withSink.hub, id, { capabilities: ['confirm', 'credentials'] })
    assert.equal(granted.capabilities.includes('credentials'), false, 'credentials 是标记，不进能力表')
    assert.equal(granted.credentials, true)
    const migrated = await withSink.hub.migrate(id.deviceId, { kind: 'oidc', bundle })
    assert.deepEqual(migrated, { ok: true, outcome: 'imported' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].device.deviceId, id.deviceId)
    assert.deepEqual(calls[0].payload, { kind: 'oidc', bundle })
    const event = withSink.audit.events.at(-1)
    assert.equal(event.event, 'connector.credentials-migrated')
    assert.deepEqual(event.fields, { deviceId: id.deviceId, kind: 'oidc', ok: true, outcome: 'imported' })
    withSink.hub.stop()

    // 接收端自己抛错：按 {ok:false, outcome: 错误码} 返回，不往外抛
    const failing = hubIn({
      config: { allowCredentials: true },
      sink: async () => { throw Object.assign(new Error('存不进去'), { code: 'credentials-store-failed' }) },
    })
    enrolled(failing.hub, id, { capabilities: ['credentials'], offered: [] })
    assert.deepEqual(await failing.hub.migrate(id.deviceId, { kind: 'oidc', bundle }), { ok: false, outcome: 'credentials-store-failed' })
    assert.deepEqual(failing.audit.events.at(-1).fields, { deviceId: id.deviceId, kind: 'oidc', ok: false, outcome: 'credentials-store-failed' })
    failing.hub.stop()
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }) }
})

test('停止：没结算的调用按 connector-stopped 失败，连接关掉', async () => {
  const root = temp('tokenworks-connector-stop-')
  try {
    const { hub, audit } = makeHub(root, { config: { defaultTimeoutMs: 5000 } })
    const id = identity()
    const { session } = enrolled(hub, id, { capabilities: ['confirm'] })
    const pendingEnrollment = connect(hub, identity('还没确认的'))
    const call = hub.invoke('confirm', { kind: 'k', title: 't' })

    hub.stop()
    await assert.rejects(within(call), error => {
      assert.equal(error.code, 'connector-stopped')
      assert.equal(error.retryable, true)
      return true
    })
    assert.deepEqual(session.closed, ['stopped'])
    assert.deepEqual(pendingEnrollment.session.closed, ['stopped'])
    assert.deepEqual(hub.connected(), [])
    assert.deepEqual(hub.listPending(), [])
    assert.equal(hub.settle(id.deviceId, 1, { ok: true, result: { confirmed: true } }), false)
    assert.equal(audit.events.at(-1).event, 'connector.invoke')
    assert.equal(audit.events.at(-1).fields.errorCode, 'connector-stopped')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('审计：任何一条都不带 params、result 与凭据 bundle', async () => {
  const root = temp('tokenworks-connector-audit-')
  try {
    const PARAM_SECRET = '参数里的秘密-9f2c'
    const RESULT_SECRET = '结果里的秘密-7c1a'
    const BUNDLE_SECRET = '凭据里的秘密-3a4b'
    const sink = async () => ({ ok: true, outcome: 'imported' })
    const { hub, audit } = makeHub(root, {
      config: { allowCredentials: true, defaultTimeoutMs: 500 },
      sink,
    })
    const id = identity()
    const { session } = enrolled(hub, id, { capabilities: ['confirm', 'clipboard', 'credentials'], offered: ['confirm', 'clipboard'] })

    const call = hub.invoke('clipboard', { op: 'writeText', text: PARAM_SECRET }, { caller: { sessionId: 's-1' } })
    hub.settle(id.deviceId, 1, { ok: true, result: { text: RESULT_SECRET } })
    assert.deepEqual(await within(call), { text: RESULT_SECRET })

    const reading = hub.invoke('clipboard', { op: 'readText' })
    hub.settle(id.deviceId, 2, { ok: false, error: { code: 'denied', message: '主人不让', details: { 原因: RESULT_SECRET } } })
    await rejectsCode(within(reading), 'denied')

    await hub.migrate(id.deviceId, { kind: 'oidc', bundle: { refreshToken: BUNDLE_SECRET } })
    // 早早就被拒的调用也进审计：能力名可以带，参数不可以
    await rejectsCode(
      hub.invoke('openExternal', { url: `https://example.com/${PARAM_SECRET}` }, { deviceId: id.deviceId }),
      'capability-not-granted',
    )
    hub.revoke(id.deviceId)
    hub.stop()

    const dump = JSON.stringify(audit.events)
    for (const secret of [PARAM_SECRET, RESULT_SECRET, BUNDLE_SECRET]) {
      assert.equal(dump.includes(secret), false, `审计里不能有 ${secret}`)
    }
    for (const entry of audit.events.filter(item => item.event === 'connector.invoke')) {
      for (const key of ['params', 'result', 'bundle', 'error']) {
        assert.equal(key in entry.fields, false, `connector.invoke 不能带 ${key}`)
      }
    }
    const migrated = audit.events.find(entry => entry.event === 'connector.credentials-migrated')
    assert.equal('bundle' in migrated.fields, false)
    assert.deepEqual(session.sent.map(frame => frame.t), ['invoke', 'invoke', 'revoked'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
