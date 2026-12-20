// Connector 线协议（tokenworks-connector/1）：桌面端与无头 Runtime 之间的唯一约定，两边共用这一份。
//
// 帧：4 字节大端头长度 + UTF-8 JSON 头；v1 没有消息体，一个帧就是一个 JSON 头。
// 约定：
// 1. 形状不对一律抛 ProtocolError，调用方按 code 分支，不看 message；
// 2. 能力参数与结果「严格校验 + 归一化」：不认识的键直接丢掉，不原样透传；
// 3. 能力要不要确认由 confirmPolicy 这张表说了算，调用方只能更严、不能更松。
import { createHash, createPublicKey, sign, verify } from 'node:crypto'

export const PROTOCOL = 'tokenworks-connector/1'
export const MAJOR = 1
export const MINOR = 0
export const CAPABILITIES = Object.freeze([
  'openExternal', 'pickDirectory', 'secureStorage', 'confirm', 'notifications', 'clipboard', 'browser', 'microphone',
])
export const CREDENTIAL_KINDS = Object.freeze(['oidc'])
export const CONFIRM_POLICIES = Object.freeze(['none', 'first-use', 'always'])
export const DEFAULT_LIMITS = Object.freeze({
  maxFrameBytes: 1_048_576,
  preHelloFrameBytes: 65_536,
  maxInvokeBytes: 262_144,
  defaultTimeoutMs: 30_000,
  maxTimeoutMs: 600_000,
  resumeWindowMs: 120_000,
  maxNameChars: 64,
  maxDevices: 5,
  enrollTimeoutMs: 120_000,
  maxCredentialBytes: 65_536,
  maxCallerChars: 256,
})

/** 协议层错误；code 是机器分支用的稳定取值。 */
export class ProtocolError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'ProtocolError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

const fail = (code, message, details) => { throw new ProtocolError(code, message, details) }

// ───────────────────────────── 小工具 ─────────────────────────────

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value, min, max) => typeof value === 'string' && value.length >= min && value.length <= max
const isPositiveInt = value => Number.isInteger(value) && value >= 1
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/

/** 帧的字节数：序列化不了（循环引用等）就算坏帧。 */
function frameBytes(value, code = 'bad-frame') {
  let text
  try { text = JSON.stringify(value) } catch { fail(code, '帧不是可序列化的 JSON') }
  if (typeof text !== 'string') fail(code, '帧必须是 JSON 对象')
  return Buffer.byteLength(text, 'utf8')
}

/** base64url → 字节；给了 expected 就必须是这个长度。 */
function base64urlBytes(value, expected, what, code) {
  if (typeof value !== 'string' || !BASE64URL.test(value)) fail(code, `${what} 必须是 base64url`)
  const bytes = Buffer.from(value, 'base64url')
  if (expected !== undefined && bytes.length !== expected) fail(code, `${what} 必须是 ${expected} 字节`)
  return bytes
}

// ───────────────────────────── 帧编解码 ─────────────────────────────

/** 编码一个帧：4 字节大端头长度 + UTF-8 JSON 头。 */
export function encodeFrame(header) {
  if (!isPlainObject(header)) fail('bad-frame', '帧必须是对象')
  const json = Buffer.from(JSON.stringify(header), 'utf8')
  const frame = Buffer.allocUnsafe(4 + json.length)
  frame.writeUInt32BE(json.length, 0)
  json.copy(frame, 4)
  return frame
}

/**
 * 增量解码器：一次 push 可能给出 0..n 个头，帧可以按任意字节边界切开。
 * 超限、JSON 不合法、不是对象都抛 ProtocolError('bad-frame')，并且顺手清空缓冲——
 * 出错之后的字节流已经没有对齐保证，不能接着解。
 */
export function createFrameDecoder({ maxHeaderBytes = DEFAULT_LIMITS.maxFrameBytes } = {}) {
  let limit = maxHeaderBytes
  let buffer = Buffer.alloc(0)
  const broken = message => { buffer = Buffer.alloc(0); throw new ProtocolError('bad-frame', message) }
  return {
    push(chunk) {
      if (!(chunk instanceof Uint8Array)) broken('帧数据必须是字节')
      buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, Buffer.from(chunk)])
      const headers = []
      for (;;) {
        if (buffer.length < 4) break
        const length = buffer.readUInt32BE(0)
        if (length > limit) broken(`帧头超过 ${limit} 字节`)
        if (buffer.length < 4 + length) break
        let header
        try { header = JSON.parse(buffer.subarray(4, 4 + length).toString('utf8')) } catch { broken('帧头不是合法 JSON') }
        if (!isPlainObject(header)) broken('帧头必须是 JSON 对象')
        headers.push(header)
        buffer = buffer.subarray(4 + length)
      }
      return headers
    },
    /** 改上限（握手前收紧、握手后放开）；下一次 push 起生效。 */
    setMaxHeaderBytes(next) {
      if (!isPositiveInt(next)) throw new ProtocolError('bad-frame', 'maxHeaderBytes 必须是正整数')
      limit = next
    },
    reset() { buffer = Buffer.alloc(0) },
  }
}

// ───────────────────────────── 设备身份 ─────────────────────────────

// P-256 未压缩点：04 || X(32) || Y(32)。
const RAW_POINT_BYTES = 65
const NONCE_BYTES = 32
const SIGNATURE_BYTES = 64
// SPKI(DER) 里 id-ecPublicKey + prime256v1 的固定前缀（26 字节），后面直接跟 65 字节的点。
const SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex')
const SPKI_DER_BYTES = SPKI_PREFIX.length + RAW_POINT_BYTES
const AUTH_PREFIX = Buffer.from(`${PROTOCOL} device-auth\0`, 'utf8')
const EMPTY_NONCE = Buffer.alloc(0)

function pointOfSpkiDer(der) {
  if (der.length !== SPKI_DER_BYTES || !der.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX)) return null
  return der.subarray(SPKI_PREFIX.length)
}

/** 65 字节原始点 → 公钥 KeyObject；不在曲线上、不是未压缩点都算 bad-hello。 */
export function publicKeyFromRaw(raw) {
  if (!(raw instanceof Uint8Array)) fail('bad-hello', '公钥必须是字节')
  const point = Buffer.from(raw)
  if (point.length !== RAW_POINT_BYTES || point[0] !== 0x04) fail('bad-hello', `公钥必须是 ${RAW_POINT_BYTES} 字节的未压缩点`)
  try { return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, point]), format: 'der', type: 'spki' }) }
  catch { fail('bad-hello', '公钥不是 P-256 曲线上的点') }
}

/**
 * 任何形式的公钥 → 65 字节未压缩点。
 * 认 KeyObject（公钥或私钥）、PEM、DER(SPKI)、65 字节原始点，以及编码后的 65 字节 base64url（帧里就是这种）。
 * 其余一律 bad-hello：认错形状比拒绝更危险。
 */
export function rawPublicKey(key) {
  if (key instanceof Uint8Array) {
    const bytes = Buffer.from(key)
    if (bytes.length === RAW_POINT_BYTES) {
      publicKeyFromRaw(bytes)
      return bytes
    }
    const point = pointOfSpkiDer(bytes)
    if (point === null) fail('bad-hello', '公钥必须是 KeyObject、PEM、DER(SPKI) 或 65 字节原始点')
    publicKeyFromRaw(point)
    return Buffer.from(point)
  }
  if (typeof key === 'string') {
    if (BASE64URL.test(key)) {
      const bytes = Buffer.from(key, 'base64url')
      if (bytes.length === RAW_POINT_BYTES && bytes[0] === 0x04) {
        publicKeyFromRaw(bytes)
        return bytes
      }
    }
    let object
    try { object = createPublicKey(key) } catch { fail('bad-hello', '公钥 PEM 解析不了') }
    return rawPublicKey(object)
  }
  if (isPlainObject(key) && typeof key.type === 'string' && key.asymmetricKeyType !== undefined) {
    const object = key.type === 'private' ? createPublicKey(key) : key
    if (object.asymmetricKeyType !== 'ec' || object.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      fail('bad-hello', '公钥必须是 P-256')
    }
    const point = pointOfSpkiDer(Buffer.from(object.export({ type: 'spki', format: 'der' })))
    if (point === null) fail('bad-hello', '公钥的 SPKI 形状不对')
    publicKeyFromRaw(point)
    return Buffer.from(point)
  }
  fail('bad-hello', '公钥必须是 KeyObject、PEM、DER(SPKI) 或 65 字节原始点')
}

/** 设备号 = 公钥指纹：客户端报什么都不算，签名也盖不住一个假的设备号。 */
export function deviceIdOf(key) {
  return createHash('sha256').update(rawPublicKey(key)).digest('base64url')
}

/** nonce 可以是字节，也可以是帧里的 base64url 串。 */
function nonceBytes(value, what) {
  if (value instanceof Uint8Array) return Buffer.from(value)
  if (typeof value === 'string' && BASE64URL.test(value)) return Buffer.from(value, 'base64url')
  fail('bad-hello', `${what} 必须是字节或 base64url 串`)
}

/** 签名覆盖的内容：协议名 + 服务端 nonce + 客户端 nonce + 公钥，双方都按这个拼。 */
export function authMessage(serverNonce, clientNonce, key) {
  return Buffer.concat([
    AUTH_PREFIX, nonceBytes(serverNonce, 'serverNonce'), nonceBytes(clientNonce, 'clientNonce'), rawPublicKey(key),
  ])
}

/** 用设备私钥签名，返回 base64url（IEEE-P1363，64 字节）。 */
export function signAuth(privateKey, serverNonce, clientNonce, key) {
  const signature = sign('sha256', authMessage(serverNonce, clientNonce, key), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  if (signature.length !== SIGNATURE_BYTES) fail('bad-signature', `签名必须是 ${SIGNATURE_BYTES} 字节`)
  return signature.toString('base64url')
}

/** 验签；任何形状不对（公钥、签名、nonce）都返回 false，不抛错——调用方只需要「过/不过」。 */
export function verifyAuth(key, sig, serverNonce, clientNonce) {
  try {
    const raw = rawPublicKey(key)
    const publicKey = publicKeyFromRaw(raw)
    let signature
    if (sig instanceof Uint8Array) signature = Buffer.from(sig)
    else if (typeof sig === 'string' && BASE64URL.test(sig)) signature = Buffer.from(sig, 'base64url')
    else return false
    if (signature.length !== SIGNATURE_BYTES) return false
    const message = Buffer.concat([AUTH_PREFIX, nonceBytes(serverNonce, 'serverNonce'), nonceBytes(clientNonce, 'clientNonce'), raw])
    return verify('sha256', message, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature)
  } catch { return false }
}

/** 配对码：主人在这台设备上看到的 6 位数字，只由（服务端 nonce，公钥）决定。 */
export function pairingCode(serverNonce, key) {
  const digest = createHash('sha256').update(authMessage(serverNonce, EMPTY_NONCE, key)).digest()
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0')
}

// ───────────────────────────── 能力参数与结果 ─────────────────────────────

const HTTPS_MAX_CHARS = 4096
const CLIPBOARD_TEXT_MAX_CHARS = 262_144
const SECURE_DATA_MAX_CHARS = 4096
const MICROPHONE_STATUSES = Object.freeze(['granted', 'denied', 'restricted', 'not-determined', 'unknown'])

function httpsUrl(value) {
  if (!isText(value, 1, HTTPS_MAX_CHARS)) fail('invalid-params', `url 必须是 1–${HTTPS_MAX_CHARS} 个字符`)
  if (/[\s\u0000-\u001f]/.test(value)) fail('invalid-params', 'url 不能含空白或控制字符')
  let url
  try { url = new URL(value) } catch { fail('invalid-params', 'url 不是合法地址') }
  if (url.protocol !== 'https:') fail('invalid-params', 'url 只能是 https')
  if (url.username !== '' || url.password !== '') fail('invalid-params', 'url 不能带用户名或口令')
  return value
}

/** 规范 base64：解出来再编回去必须一模一样（拒绝 base64url、拒绝多余的填充位）。 */
function canonicalBase64(value, maxChars) {
  if (!isText(value, 0, maxChars)) fail('invalid-params', `data 必须是不超过 ${maxChars} 个字符的 base64`)
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) fail('invalid-params', 'data 必须是标准 base64')
  if (Buffer.from(value, 'base64').toString('base64') !== value) fail('invalid-params', 'data 必须是规范 base64')
  return value
}

/**
 * 校验并归一化能力参数：只保留这张表认识的键。
 * @throws {ProtocolError} 'not-supported'（不认识的能力）| 'invalid-params'
 */
export function validateCapabilityParams(capability, params) {
  if (!CAPABILITIES.includes(capability)) fail('not-supported', `不认识的能力：${capability}`)
  if (!isPlainObject(params)) fail('invalid-params', 'params 必须是对象')
  switch (capability) {
    case 'openExternal':
      return { url: httpsUrl(params.url) }
    case 'pickDirectory': {
      const out = {}
      if (params.title !== undefined) {
        if (!isText(params.title, 0, 200)) fail('invalid-params', 'title 必须是不超过 200 个字符的字符串')
        out.title = params.title
      }
      return out
    }
    case 'confirm': {
      if (typeof params.kind !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(params.kind)) {
        fail('invalid-params', 'kind 只能由 1–64 个字母、数字、点、下划线、连字符组成')
      }
      if (!isText(params.title, 1, 200)) fail('invalid-params', 'title 必须是 1–200 个字符')
      const out = { kind: params.kind, title: params.title }
      if (params.detail !== undefined) {
        if (!isText(params.detail, 0, 4000)) fail('invalid-params', 'detail 必须是不超过 4000 个字符')
        out.detail = params.detail
      }
      return out
    }
    case 'notifications': {
      if (!isText(params.title, 1, 200)) fail('invalid-params', 'title 必须是 1–200 个字符')
      const out = { title: params.title }
      if (params.body !== undefined) {
        if (!isText(params.body, 0, 4000)) fail('invalid-params', 'body 必须是不超过 4000 个字符')
        out.body = params.body
      }
      if (params.silent !== undefined) {
        if (typeof params.silent !== 'boolean') fail('invalid-params', 'silent 必须是布尔值')
        out.silent = params.silent
      }
      return out
    }
    case 'clipboard': {
      if (params.op === 'readText') return { op: 'readText' }
      if (params.op === 'writeText') {
        if (!isText(params.text, 0, CLIPBOARD_TEXT_MAX_CHARS)) fail('invalid-params', `text 必须是不超过 ${CLIPBOARD_TEXT_MAX_CHARS} 个字符的字符串`)
        return { op: 'writeText', text: params.text }
      }
      fail('invalid-params', 'clipboard 的 op 只能是 readText 或 writeText')
    }
    case 'browser': {
      if (params.op !== 'open') fail('invalid-params', 'browser 的 op 只能是 open')
      return { op: 'open', url: httpsUrl(params.url) }
    }
    case 'microphone': {
      if (params.op !== 'status') fail('invalid-params', 'microphone 的 op 只能是 status')
      return { op: 'status' }
    }
    case 'secureStorage': {
      if (params.op === 'status') return { op: 'status' }
      if (params.op === 'encrypt' || params.op === 'decrypt') {
        return { op: params.op, data: canonicalBase64(params.data, SECURE_DATA_MAX_CHARS) }
      }
      fail('invalid-params', 'secureStorage 的 op 只能是 status、encrypt 或 decrypt')
    }
    default:
      fail('not-supported', `不认识的能力：${capability}`)
  }
}

/**
 * 校验并归一化设备返回的结果。参数里没有 op，所以 clipboard / secureStorage 按形状二选一。
 * @throws {ProtocolError} 'not-supported'（不认识的能力）| 'invalid-params'
 */
export function validateCapabilityResult(capability, result) {
  if (!CAPABILITIES.includes(capability)) fail('not-supported', `不认识的能力：${capability}`)
  if (!isPlainObject(result)) fail('invalid-params', 'result 必须是对象')
  switch (capability) {
    case 'openExternal':
    case 'notifications':
      return {}
    case 'pickDirectory': {
      if (result.path !== null && !isText(result.path, 0, 32768)) fail('invalid-params', 'path 必须是不超过 32768 个字符的字符串或 null')
      return { path: result.path }
    }
    case 'confirm': {
      if (typeof result.confirmed !== 'boolean') fail('invalid-params', 'confirmed 必须是布尔值')
      return { confirmed: result.confirmed }
    }
    case 'browser': {
      if (typeof result.opened !== 'boolean') fail('invalid-params', 'opened 必须是布尔值')
      return { opened: result.opened }
    }
    case 'microphone': {
      if (!MICROPHONE_STATUSES.includes(result.status)) fail('invalid-params', `status 只能是 ${MICROPHONE_STATUSES.join('、')}`)
      return { status: result.status }
    }
    case 'clipboard': {
      if (result.text === undefined) return {}
      if (typeof result.text !== 'string') fail('invalid-params', 'text 必须是字符串')
      return { text: result.text }
    }
    case 'secureStorage': {
      if (result.data === undefined) {
        if (typeof result.available !== 'boolean') fail('invalid-params', 'available 必须是布尔值')
        if (!isText(result.backend, 0, 200)) fail('invalid-params', 'backend 必须是不超过 200 个字符的字符串')
        return { available: result.available, backend: result.backend }
      }
      return { data: canonicalBase64(result.data, SECURE_DATA_MAX_CHARS) }
    }
    default:
      fail('not-supported', `不认识的能力：${capability}`)
  }
}

/** 这个调用要不要在设备上先问一句：读剪贴板、解密凭据必须问，其余不问。 */
export function confirmPolicy(capability, params) {
  const normalized = validateCapabilityParams(capability, params)
  switch (capability) {
    case 'clipboard':
      return normalized.op === 'readText' ? 'always' : 'none'
    case 'secureStorage':
      return normalized.op === 'status' ? 'none' : 'always'
    default:
      return 'none'
  }
}

// ───────────────────────────── 帧校验 ─────────────────────────────

const PLATFORMS = Object.freeze(['darwin', 'linux', 'win32'])
const CLIENT_PRE_HELLO = new Set(['hello'])
const CLIENT_READY = new Set(['result', 'ping', 'pong', 'migrate'])
const SERVER_PRE_READY = new Set(['challenge', 'ready', 'rejected', 'enroll-pending'])
const SERVER_READY = new Set(['invoke', 'migrated', 'ping', 'pong', 'revoked'])

function validateErrorBody(body, code) {
  if (!isPlainObject(body)) fail(code, 'error 必须是对象')
  if (!isText(body.code, 1, 200)) fail(code, 'error.code 必须是 1–200 个字符')
  if (!isText(body.message, 1, 2000)) fail(code, 'error.message 必须是 1–2000 个字符')
  if (body.retryable !== undefined && typeof body.retryable !== 'boolean') fail(code, 'error.retryable 必须是布尔值')
  if (body.details !== undefined && !isPlainObject(body.details)) fail(code, 'error.details 必须是对象')
}

function validateHello(header) {
  if (!Array.isArray(header.supportedMajors) || header.supportedMajors.some(major => !isPositiveInt(major))) {
    fail('bad-hello', 'supportedMajors 必须是正整数数组')
  }
  if (!Number.isInteger(header.minor) || header.minor < 0) fail('bad-hello', 'minor 必须是非负整数')
  const device = header.device
  if (!isPlainObject(device)) fail('bad-hello', 'device 必须是对象')
  if (!isText(device.deviceId, 1, 200)) fail('bad-hello', 'deviceId 必须是非空字符串')
  if (!isText(device.name, 0, DEFAULT_LIMITS.maxNameChars)) fail('bad-hello', `name 必须是不超过 ${DEFAULT_LIMITS.maxNameChars} 个字符的字符串`)
  if (!PLATFORMS.includes(device.platform)) fail('bad-hello', `platform 只能是 ${PLATFORMS.join('、')}`)
  if (!isText(device.appVersion, 0, 64)) fail('bad-hello', 'appVersion 必须是不超过 64 个字符的字符串')
  const key = base64urlBytes(header.key, RAW_POINT_BYTES, 'key', 'bad-hello')
  // 设备号是公钥的指纹：报了别的就算坏帧。
  if (deviceIdOf(key) !== device.deviceId) fail('bad-hello', 'deviceId 与公钥对不上')
  base64urlBytes(header.nonce, NONCE_BYTES, 'nonce', 'bad-hello')
  base64urlBytes(header.sig, SIGNATURE_BYTES, 'sig', 'bad-hello')
  if (!Array.isArray(header.capabilities) || header.capabilities.some(capability => !CAPABILITIES.includes(capability))) {
    fail('bad-hello', 'capabilities 必须是不认识的能力之外的子集')
  }
  if (typeof header.credentials !== 'boolean') fail('bad-hello', 'credentials 必须是布尔值')
}

function validateResult(header) {
  if (!isPositiveInt(header.id)) fail('bad-frame', 'result.id 必须是正整数')
  if (typeof header.ok !== 'boolean') fail('bad-frame', 'result.ok 必须是布尔值')
  if (header.ok) {
    if (header.result === undefined) fail('bad-frame', '成功的 result 帧缺 result')
    if (header.error !== undefined) fail('bad-frame', '成功的 result 帧不能带 error')
  } else {
    if (header.result !== undefined) fail('bad-frame', '失败的 result 帧不能带 result')
    validateErrorBody(header.error, 'bad-frame')
  }
}

function validatePing(header) {
  if (!isFiniteNumber(header.at)) fail('bad-frame', 'ping/pong 的 at 必须是数字')
}

function validateMigrate(header) {
  if (!isPositiveInt(header.id)) fail('bad-frame', 'migrate.id 必须是正整数')
  if (!CREDENTIAL_KINDS.includes(header.kind)) fail('bad-frame', `kind 只能是 ${CREDENTIAL_KINDS.join('、')}`)
  if (!isPlainObject(header.bundle)) fail('bad-frame', 'bundle 必须是对象')
  if (frameBytes(header.bundle) > DEFAULT_LIMITS.maxCredentialBytes) fail('too-large', `bundle 超过 ${DEFAULT_LIMITS.maxCredentialBytes} 字节`)
}

function validateAdmin(header) {
  if (!isPositiveInt(header.id)) fail('bad-frame', 'admin.id 必须是正整数')
  if (typeof header.action !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(header.action)) {
    fail('bad-frame', 'admin.action 只能由 1–64 个字母、数字、点、下划线、连字符组成')
  }
}

/**
 * 校验设备发来的帧。
 * @param {'pre-hello'|'ready'} phase
 * @throws {ProtocolError} 'bad-frame'（阶段不对、形状不对）| 'bad-hello' | 'too-large'
 */
export function validateClientFrame(header, { phase, maxFrameBytes = DEFAULT_LIMITS.maxFrameBytes, allowAdmin = false } = {}) {
  if (!isPlainObject(header) || typeof header.t !== 'string') fail('bad-frame', '帧必须是有 t 的对象')
  if (frameBytes(header) > maxFrameBytes) fail('too-large', `帧超过 ${maxFrameBytes} 字节`)
  const allowed = phase === 'pre-hello' ? CLIENT_PRE_HELLO : phase === 'ready' ? CLIENT_READY : null
  if (allowed === null) fail('bad-frame', `不认识的阶段：${phase}`)
  if (!allowed.has(header.t) && !(header.t === 'admin' && allowAdmin)) fail('bad-frame', `这个阶段不接受 ${header.t} 帧`)
  switch (header.t) {
    case 'hello': validateHello(header); break
    case 'result': validateResult(header); break
    case 'ping':
    case 'pong': validatePing(header); break
    case 'migrate': validateMigrate(header); break
    case 'admin': validateAdmin(header); break
    default: break
  }
  return header
}

function validateChallenge(header) {
  if (header.protocol !== PROTOCOL) fail('version-unsupported', '协议名对不上', { hostProtocol: header.protocol })
  if (!Array.isArray(header.hostMajors) || header.hostMajors.length === 0 || header.hostMajors.some(major => !isPositiveInt(major))) {
    fail('bad-frame', 'hostMajors 必须是非空的正整数数组')
  }
  base64urlBytes(header.serverNonce, NONCE_BYTES, 'serverNonce', 'bad-frame')
  if (!isFiniteNumber(header.time)) fail('bad-frame', 'time 必须是数字')
}

function validateReady(header) {
  if (!isPositiveInt(header.major)) fail('bad-frame', 'major 必须是正整数')
  if (header.major !== MAJOR) fail('version-unsupported', '主版本不支持', { hostMajors: [MAJOR] })
  if (!Number.isInteger(header.minor) || header.minor < 0) fail('bad-frame', 'minor 必须是非负整数')
  if (!isText(header.deviceId, 1, 200)) fail('bad-frame', 'deviceId 必须是非空字符串')
  const host = header.host
  if (!isPlainObject(host) || !isText(host.name, 1, 200) || !isText(host.productVersion, 1, 64) || !isText(host.platform, 1, 64)) {
    fail('bad-frame', 'host 必须是 { name, productVersion, platform }')
  }
  if (!Array.isArray(header.capabilities) || header.capabilities.some(capability => !CAPABILITIES.includes(capability))) {
    fail('bad-frame', 'capabilities 必须是不认识的能力之外的子集')
  }
  if (typeof header.credentials !== 'boolean') fail('bad-frame', 'credentials 必须是布尔值')
  if (!isPlainObject(header.limits)) fail('bad-frame', 'limits 必须是对象')
  for (const key of ['maxFrameBytes', 'maxInvokeBytes', 'defaultTimeoutMs', 'maxTimeoutMs', 'resumeWindowMs']) {
    if (!isPositiveInt(header.limits[key])) fail('bad-frame', `limits.${key} 必须是正整数`)
  }
  if (!Array.isArray(header.pending) || header.pending.some(id => !isPositiveInt(id))) fail('bad-frame', 'pending 必须是正整数数组')
  if (!isFiniteNumber(header.time)) fail('bad-frame', 'time 必须是数字')
}

function validateRejected(header) {
  if (!isText(header.reason, 1, 200)) fail('bad-frame', 'reason 必须是 1–200 个字符')
  if (header.details !== undefined && !isPlainObject(header.details)) fail('bad-frame', 'details 必须是对象')
}

function validateEnrollPending(header) {
  if (typeof header.pairingCode !== 'string' || !/^\d{6}$/.test(header.pairingCode)) fail('bad-frame', 'pairingCode 必须是 6 位数字')
  if (!isFiniteNumber(header.expiresAt)) fail('bad-frame', 'expiresAt 必须是数字')
}

function validateInvoke(header) {
  if (!isPositiveInt(header.id)) fail('bad-frame', 'invoke.id 必须是正整数')
  if (!CAPABILITIES.includes(header.capability)) fail('not-supported', `不认识的能力：${header.capability}`)
  validateCapabilityParams(header.capability, header.params)
  if (header.caller !== null && !isPlainObject(header.caller)) fail('bad-frame', 'caller 必须是对象或 null')
  if (isPlainObject(header.caller)) {
    for (const key of ['sessionId', 'runId']) {
      const value = header.caller[key]
      if (value !== undefined && !isText(value, 0, DEFAULT_LIMITS.maxCallerChars)) {
        fail('bad-frame', `caller.${key} 必须是不超过 ${DEFAULT_LIMITS.maxCallerChars} 个字符的字符串`)
      }
    }
  }
  if (!isFiniteNumber(header.timeoutMs) || header.timeoutMs <= 0) fail('bad-frame', 'timeoutMs 必须是正数')
  if (!CONFIRM_POLICIES.includes(header.confirm)) fail('bad-frame', `confirm 只能是 ${CONFIRM_POLICIES.join('、')}`)
  if (header.replayed !== undefined && typeof header.replayed !== 'boolean') fail('bad-frame', 'replayed 必须是布尔值')
}

function validateMigrated(header) {
  if (!isPositiveInt(header.id)) fail('bad-frame', 'migrated.id 必须是正整数')
  if (typeof header.ok !== 'boolean') fail('bad-frame', 'migrated.ok 必须是布尔值')
  if (!header.ok) validateErrorBody(header.error, 'bad-frame')
}

function validateRevoked(header) {
  if (!isText(header.reason, 1, 200)) fail('bad-frame', 'reason 必须是 1–200 个字符')
}

/**
 * 校验 Runtime 发给设备的帧。
 * @param {'pre-ready'|'ready'} phase
 * @throws {ProtocolError} 'bad-frame' | 'too-large' | 'version-unsupported' | 'not-supported' | 'invalid-params'
 */
export function validateServerFrame(header, { phase, maxFrameBytes = DEFAULT_LIMITS.maxFrameBytes } = {}) {
  if (!isPlainObject(header) || typeof header.t !== 'string') fail('bad-frame', '帧必须是有 t 的对象')
  if (frameBytes(header) > maxFrameBytes) fail('too-large', `帧超过 ${maxFrameBytes} 字节`)
  const allowed = phase === 'pre-ready' ? SERVER_PRE_READY : phase === 'ready' ? SERVER_READY : null
  if (allowed === null) fail('bad-frame', `不认识的阶段：${phase}`)
  if (!allowed.has(header.t)) fail('bad-frame', `这个阶段不接受 ${header.t} 帧`)
  switch (header.t) {
    case 'challenge': validateChallenge(header); break
    case 'ready': validateReady(header); break
    case 'rejected': validateRejected(header); break
    case 'enroll-pending': validateEnrollPending(header); break
    case 'invoke': validateInvoke(header); break
    case 'migrated': validateMigrated(header); break
    case 'ping':
    case 'pong': validatePing(header); break
    case 'revoked': validateRevoked(header); break
    default: break
  }
  return header
}

// ───────────────────────────── 帧构造 ─────────────────────────────

/** 服务端 → 设备的调用帧。replayed 只在重连重发时出现。 */
export function invokeFrame({ id, capability, params, caller = null, timeoutMs, confirm, replayed } = {}) {
  const frame = { t: 'invoke', id, capability, params, caller, timeoutMs, confirm }
  if (replayed !== undefined) frame.replayed = replayed
  return frame
}

/** 统一错误体；retryable 永远给一个布尔值，details 没有就不带。 */
export function errorBody(code, message, { retryable = false, details } = {}) {
  const body = { code, message, retryable: retryable === true }
  if (details !== undefined) body.details = details
  return body
}

/** 设备 → 服务端的结果帧。outcome 形状不对时按「失败 + failed」发出去，不把坏形状透传给对端。 */
export function resultFrame(id, outcome) {
  if (outcome?.ok === true) return { t: 'result', id, ok: true, result: outcome.result }
  const error = isPlainObject(outcome?.error) ? outcome.error : {}
  const code = isText(error.code, 1, 200) ? error.code : 'failed'
  const message = isText(error.message, 1, 2000) ? error.message : code
  return {
    t: 'result', id, ok: false,
    error: errorBody(code, message, {
      retryable: error.retryable === true,
      ...(isPlainObject(error.details) ? { details: error.details } : {}),
    }),
  }
}
