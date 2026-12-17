// 一条手机的数据连接：Noise NK 握手、enroll / auth（pairing.md §4、§5），之后把伴侣协议的帧交给 CompanionSession。
// 结构照 tokenworks-mobile 的 tools/fake-host/src/secure-connection.js。
//
// 硬性要求（MOBILE-BRIDGE.md §6）：这条连接只拥有自己的订阅，不拥有任何 DSH 资源。连接断开时只通知
// owner.connectionClosed()，由它摘掉订阅；不停回合、不回答审批。
import { createPublicKey, randomBytes, verify } from 'node:crypto'
import { channelCore } from './channel-core.js'
import { CHANNEL_PROTOCOL, MAX_BACKLOG_BYTES, PRE_HELLO_HEADER_BYTES, codePoints, decodeBase64url, sha256, withTimeout } from './util.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const PLATFORMS = new Set(['android', 'ios', 'harmony'])
/**
 * 设备名不接受的字符：控制字符、格式字符（零宽、方向覆盖、BOM 等）、行分隔符和段分隔符、U+180E（审计 S-5）。
 * 零宽连接符 U+200D 除外：组合表情（👨‍💻 等）离不开它，它也拼不出假的一行、改不了文字方向。
 */
export const UNSAFE_NAME = /(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u180e]/u
const CONNECTION_MAX_AGE_MS = 24 * 60 * 60 * 1000

export function deviceAuthMessage(handshakeHash) {
  return Buffer.concat([Buffer.from(`${CHANNEL_PROTOCOL} device-auth`, 'utf8'), Buffer.from([0]), Buffer.from(handshakeHash)])
}

export function deviceIdentity(raw) {
  const publicKey = createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') },
    format: 'jwk',
  })
  return { publicKey, deviceId: sha256(raw).toString('base64url') }
}

function fail(message, closeCode) {
  return Object.assign(new Error(message), { closeCode })
}

export class SecureConnection {
  #owner
  #incoming
  #socket
  #queue = []
  #queuedBytes = 0
  #waiters = []
  #closed = false
  #transport
  #decoder
  #handshakeHash
  #awaitingConfirmation = false
  #ageTimer
  deviceId
  ready = false
  companion

  /**
   * @param owner RemoteService：identity、devices、enrollment、companion 的提供者
   * @param incoming relay 的 incoming 消息
   * @param socket 已发出 accept 的数据连接
   */
  constructor(owner, incoming, socket) {
    this.#owner = owner
    this.#incoming = incoming
    this.#socket = socket
    socket.addEventListener('message', event => this.#push(event.data))
    socket.addEventListener('close', event => {
      this.closeCode = event.code
      this.#closed = true
      // 等机主确认时手机走了：这次请求作废，设置页的确认框随之关闭（pairing.md §5.1），并计入连续失败（§3.3）。
      if (this.#awaitingConfirmation) { this.#awaitingConfirmation = false; this.#owner.cancelEnrollment(this, 'phone-left') }
      for (const waiter of this.#waiters.splice(0)) waiter.reject(fail('data channel closed', event.code))
    })
  }

  get enroll() { return this.#incoming.enroll === true }
  get open() { return !this.#closed && this.#socket.readyState === WebSocket.OPEN }

  async run() {
    try {
      const opened = await this.#next(15_000)
      if (typeof opened !== 'string' || JSON.parse(opened).t !== 'open') throw fail('relay did not open the data channel', 4400)
      await this.#handshake()
      while (this.open) {
        const message = await this.#next(this.ready ? undefined : 10_000)
        if (typeof message === 'string') throw fail('text after open', 4400)
        let plaintext
        try { plaintext = this.#transport.decrypt(new Uint8Array(message)) } catch { throw fail('decrypt failed', 4400) }
        let frame
        try { frame = this.#decoder.push(plaintext) } catch { throw fail('bad framing', 4400) }
        if (!frame) continue
        const header = frame.header
        const body = frame.body
        frame.free?.()
        if (this.ready) await this.#readyFrame(header, body)
        else await this.#initialFrame(header)
      }
    } catch (error) {
      if (error?.code === 'timeout' && !error.closeCode) error.closeCode = 4408
      if (this.open) this.#socket.close(error?.closeCode ?? 4400)
      if (!error?.closeCode) this.#owner.log?.('warn', `channel error: ${error?.message ?? error}`)
    } finally {
      clearTimeout(this.#ageTimer)
      this.#closed = true
      this.#queue.length = 0
      this.#queuedBytes = 0
      try { this.#transport?.free?.() } catch { /* ignore */ }
      this.#transport = undefined
      try { this.#decoder?.free?.() } catch { /* ignore */ }
      this.#decoder = undefined
      if (this.#awaitingConfirmation) this.#owner.cancelEnrollment(this, 'phone-left')
      this.#awaitingConfirmation = false
      this.#owner.connectionClosed(this)
    }
  }

  #push(data) {
    const size = typeof data === 'string' ? data.length : data.byteLength
    if (this.#queuedBytes + size > MAX_BACKLOG_BYTES) { this.close(4429); return }
    const waiter = this.#waiters.shift()
    if (waiter) waiter.resolve(data)
    else { this.#queue.push(data); this.#queuedBytes += size }
  }

  #next(timeoutMs) {
    if (this.#queue.length) {
      const data = this.#queue.shift()
      this.#queuedBytes -= typeof data === 'string' ? data.length : data.byteLength
      return Promise.resolve(data)
    }
    if (this.#closed) return Promise.reject(fail('data channel closed', this.closeCode))
    const promise = new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }))
    return timeoutMs ? withTimeout(promise, timeoutMs, 'channel handshake or authentication timed out') : promise
  }

  async #handshake() {
    const first = await this.#next(10_000)
    if (typeof first === 'string') throw fail('expected Noise message 1', 4400)
    const core = channelCore()
    const privateKey = this.#owner.identity.channelPrivateKeyBytes()
    let handshake
    try {
      handshake = new core.HostHandshake(this.#owner.identity.hostId, privateKey)
      try { handshake.readMessage1(new Uint8Array(first)) } catch { throw fail('bad handshake', 4400) }
      const second = handshake.writeMessage2()
      this.#handshakeHash = Buffer.from(handshake.handshakeHash())
      this.#send(second)
      this.#transport = handshake.intoTransport()
      handshake = undefined
    } finally {
      try { handshake?.free?.() } catch { /* ignore */ }
      privateKey.fill(0)
    }
    this.#decoder = new core.FrameDecoder(PRE_HELLO_HEADER_BYTES, 0)
    this.#ageTimer = setTimeout(() => this.close(1000), CONNECTION_MAX_AGE_MS)
    this.#ageTimer.unref?.()
  }

  #send(bytes) {
    if (!this.open) throw fail('channel closed', 1000)
    if (this.#socket.bufferedAmount + bytes.length > MAX_BACKLOG_BYTES) {
      this.close(4429)
      throw fail('send backlog exceeded', 4429)
    }
    this.#socket.send(bytes)
  }

  /** 发一帧（JSON 头部加可选正文）。hello 之后由 companion 设定上限。 */
  sendFrame(headerObject, body = new Uint8Array(), limits = { header: PRE_HELLO_HEADER_BYTES, body: 0 }) {
    if (!this.open) return false
    const header = encoder.encode(JSON.stringify(headerObject))
    const chunks = channelCore().encodeFrame(header, body, limits.header, limits.body)
    for (const chunk of chunks) this.#send(this.#transport.encrypt(chunk))
    return true
  }

  /** hello 成功后放宽帧上限（pairing.md §7）。 */
  setLimits(maxHeader, maxBody) {
    this.#decoder?.free?.()
    this.#decoder = new (channelCore().FrameDecoder)(maxHeader, maxBody)
  }

  #channel(frame) { this.sendFrame(frame) }

  async #initialFrame(header) {
    let frame
    try { frame = JSON.parse(decoder.decode(header)) } catch { throw fail('invalid enroll/auth frame', 4400) }
    if (frame?.t === 'enroll') await this.#enrollFrame(frame)
    else if (frame?.t === 'auth') await this.#authFrame(frame)
    else throw fail('first frame must be enroll or auth', 4400)
  }

  #signatureValid(publicKey, signature) {
    try { return verify('sha256', deviceAuthMessage(this.#handshakeHash), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature) } catch { return false }
  }

  async #enrollFrame(frame) {
    const key = decodeBase64url(frame.key, 65)
    const signature = decodeBase64url(frame.sig, 64)
    // 设备名里不许有控制字符、看不见的格式字符、行分隔符和段分隔符（审计 S-5）：它会出现在原生确认框、通知和设置页里。
    if (!key || key[0] !== 4 || !signature || typeof frame.name !== 'string' || !frame.name || codePoints(frame.name) > 64 || UNSAFE_NAME.test(frame.name)
      || !PLATFORMS.has(frame.platform) || typeof frame.appVersion !== 'string' || frame.appVersion.length > 64) return this.#reject('bad-signature')
    if (typeof frame.ticket !== 'string') return this.#reject('bad-ticket')
    let identity
    try { identity = deviceIdentity(key) } catch { return this.#reject('bad-signature') }
    if (!this.#signatureValid(identity.publicKey, signature) || this.#incoming.deviceId !== identity.deviceId) return this.#reject('bad-signature')
    // pairing.md §3.2：电脑自己验证票据，不依赖中继。
    if (!(await this.#owner.deviceTicketValid(frame.ticket, identity.deviceId))) return this.#reject('bad-ticket')
    const details = { deviceId: identity.deviceId, key: key.toString('base64url'), name: frame.name, platform: frame.platform, appVersion: frame.appVersion }
    const existing = this.#owner.devices.get(identity.deviceId)
    if (existing) {
      if (existing.key !== details.key) return this.#reject('bad-signature')
      return this.#ready(existing.deviceId)
    }
    // 验票据期间手机可能已经走了：这时还没弹窗，直接结束，不占用待确认的位置，也不计数。
    if (!this.open) return
    const began = this.#owner.beginEnrollment(this, details)
    if (began !== 'ok') return this.#reject(began)
    this.#awaitingConfirmation = true
    // pairing.md §3.4：§3.2 的检查全部通过之后才新取 nonce，每次 enroll 都不同。手机的公钥和握手哈希这时已经定死，
    // 换不了；nonce 走加密通道，中继看不到，也就算不出机主手机上的码。
    const nonce = randomBytes(32)
    const code = channelCore().pairingCode(this.#handshakeHash, key, nonce)
    this.#channel({ t: 'enroll-pending', nonce: nonce.toString('base64url') })
    const outcome = await this.#owner.confirmEnrollment(this, { ...details, code })
    this.#awaitingConfirmation = false
    if (outcome === 'cancelled' || !this.open) return
    if (outcome !== 'allowed') return this.#reject(outcome === 'timeout' ? 'timeout' : 'declined')
    let record
    try { record = await this.#owner.completeEnrollment(this, details) } catch (error) {
      return this.#reject(error?.reason ?? 'declined')
    }
    return this.#ready(record.deviceId)
  }

  async #authFrame(frame) {
    if (typeof frame.deviceId !== 'string') return this.#reject('unknown-device')
    const record = this.#owner.devices.get(frame.deviceId)
    if (!record) return this.#reject('unknown-device')
    const signature = decodeBase64url(frame.sig, 64)
    const raw = decodeBase64url(record.key, 65)
    if (!signature || !raw) return this.#reject('bad-signature')
    let identity
    try { identity = deviceIdentity(raw) } catch { return this.#reject('bad-signature') }
    if (identity.deviceId !== frame.deviceId || !this.#signatureValid(identity.publicKey, signature)) return this.#reject('bad-signature')
    return this.#ready(record.deviceId)
  }

  async #ready(deviceId) {
    this.deviceId = deviceId
    this.ready = true
    this.companion = await this.#owner.attachCompanion(this)
    this.#channel({ t: 'ready', deviceId, host: { name: this.#owner.hostName } })
  }

  #reject(reason) {
    try { this.#channel({ t: 'rejected', reason }) } catch { /* 已断开 */ }
    this.close(4403)
  }

  async #readyFrame(header, body) {
    let channel
    try { channel = JSON.parse(decoder.decode(header)) } catch { channel = undefined }
    if (channel?.t === 'forget') {
      if (body.length) throw fail('forget cannot have a body', 4400)
      await this.#owner.forgetDevice(this.deviceId, 'phone')
      this.close(1000)
      return
    }
    await this.companion.receive(header, body)
  }

  revoke() {
    if (!this.open) return
    try { if (this.#transport) this.#channel({ t: 'revoked' }) } catch { /* 已断开 */ }
    this.close(4403)
  }

  close(code = 1000) {
    if (this.#socket.readyState < WebSocket.CLOSING) this.#socket.close(code)
  }
}
