// 测试用的「手机」：真实的中继连接、Noise 握手、enroll / auth 和伴侣协议，只用于本插件的端到端测试。
// 照 relay.md §5、pairing.md §4–§5 写；用 vendor 的通道库和 companion-protocol，和手机三端同一套。
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createRequire } from 'node:module'
import { applyClientFrame, createClientState, decodePlaintextFrame, encodePlaintextFrame, noteSentRequest, projectClientState, responseOptions } from '../../vendor/companion-protocol/index.js'

const require = createRequire(import.meta.url)
const core = require('../../vendor/channel-core/tokenworks_channel_core.js')
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const ALL_CAPABILITIES = ['workspaces.list', 'sessions.list', 'sessions.search', 'sessions.follow', 'sessions.create', 'sessions.prompt',
  'sessions.cancel', 'approvals', 'questions', 'models.select', 'attachments.image']

export function phoneIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
  return { privateKey, key: raw.toString('base64url'), raw, deviceId: createHash('sha256').update(raw).digest('base64url') }
}

function wsUrl(base, suffix) {
  const url = new URL(base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname += suffix
  return url.toString()
}

/** 开发签发方的调用（和 Android 调试构建一样带固定的开发令牌）。 */
export async function issuerCall(issuerBase, pathname, body) {
  const response = await fetch(new URL(pathname, issuerBase), {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer local-debug-oidc-access', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) throw new Error(`issuer ${pathname} ${response.status}`)
  return response.json()
}

export class Phone {
  constructor({ relayUrl, issuerBase, identity = phoneIdentity(), name = '测试手机', platform = 'android' }) {
    Object.assign(this, { relayUrl, issuerBase, identity, name, platform })
    this.state = createClientState()
    this.events = []
    this.channelFrames = []
    this.closed = undefined
    this.nextId = 0
    this.pending = new Map()
    this.waiters = []
  }

  async hosts() {
    const { ticket } = await issuerCall(this.issuerBase, 'relay/tickets', { role: 'device' })
    const response = await fetch(new URL('v1/hosts', this.relayUrl), { headers: { authorization: `Bearer ${ticket}` } })
    if (!response.ok) throw new Error(`hosts ${response.status}`)
    return (await response.json()).hosts
  }

  /**
   * 连上一台电脑。enroll 为真时请求信任（新手机）。返回第一条通道帧（ready / enroll-pending / rejected）。
   * channel 是 connect 里声明的通道版本（pairing.md §9），默认 2；测试旧手机时传 1。
   * handshakeOnly 为真时握手完就返回，不发 enroll / auth（测试「enroll-pending 之前断开」）。
   */
  async connect(host, { enroll = false, channel = 2, handshakeOnly = false } = {}) {
    const credential = JSON.parse(Buffer.from(host.credential.split('.')[1], 'base64url').toString('utf8'))
    this.hostId = host.hostId
    const { ticket } = await issuerCall(this.issuerBase, 'relay/tickets', { role: 'device', hostId: host.hostId, deviceId: this.identity.deviceId })
    this.ticket = ticket
    const socket = new WebSocket(wsUrl(this.relayUrl, 'v1/device'))
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    const inbox = []
    let wake
    socket.addEventListener('message', event => { inbox.push(event.data); wake?.() })
    this.closed = new Promise(resolve => socket.addEventListener('close', event => { this.closeCode = event.code; resolve(event.code); wake?.() }))
    const next = async () => {
      while (!inbox.length) {
        if (this.closeCode !== undefined) throw new Error(`closed ${this.closeCode}`)
        await new Promise(resolve => { wake = resolve })
      }
      return inbox.shift()
    }
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
    socket.send(JSON.stringify({ t: 'auth', ticket }))
    const challenge = JSON.parse(await next())
    if (challenge.t !== 'challenge') throw new Error(`expected challenge, got ${challenge.t}`)
    const signed = Buffer.concat([Buffer.from('tokenworks-relay/1 device-connect'), Buffer.from([0]), Buffer.from(this.relayUrl), Buffer.from([0]),
      Buffer.from(host.hostId, 'ascii'), Buffer.from([0]), Buffer.from(challenge.nonce, 'base64url')])
    const sig = sign('sha256', signed, { key: this.identity.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    socket.send(JSON.stringify({ t: 'connect', protocol: 'tokenworks-relay/1', hostId: host.hostId, deviceId: this.identity.deviceId, channel, sig,
      ...(enroll ? { enroll: true, key: this.identity.key } : {}), client: { name: 'tokenworks-mobile', platform: this.platform, version: '1.0.0' } }))
    const opened = await next()
    if (typeof opened !== 'string' || JSON.parse(opened).t !== 'open') throw new Error(`relay said ${opened}`)
    const handshake = new core.DeviceHandshake(host.hostId, Buffer.from(credential.channelKey, 'base64url'))
    socket.send(handshake.writeMessage1())
    handshake.readMessage2(new Uint8Array(await next()))
    this.handshakeHash = Buffer.from(handshake.handshakeHash())
    this.transport = handshake.intoTransport()
    this.decoder = new core.FrameDecoder(64 * 1024, 0)
    this.limits = { header: 64 * 1024, body: 0 }
    const authSig = sign('sha256', Buffer.concat([Buffer.from('tokenworks-channel/2 device-auth'), Buffer.from([0]), this.handshakeHash]),
      { key: this.identity.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    this.#pump(next)
    if (handshakeOnly) return undefined
    if (enroll) this.#sendRaw({ t: 'enroll', key: this.identity.key, sig: authSig, ticket, name: this.name, platform: this.platform, appVersion: '1.0.0' })
    else this.#sendRaw({ t: 'auth', deviceId: this.identity.deviceId, sig: authSig })
    return this.channelFrame()
  }

  /** 手机上显示的核对码：只有收到带 nonce 的 enroll-pending 之后才算得出（pairing.md §3.4）。 */
  pairingCode() {
    if (!this.pairingNonce) throw new Error('no enroll-pending nonce yet')
    return core.pairingCode(this.handshakeHash, this.identity.raw, this.pairingNonce)
  }

  async #pump(next) {
    try {
      for (;;) {
        const data = await next()
        const frame = this.decoder.push(this.transport.decrypt(new Uint8Array(data)))
        if (!frame) continue
        const header = frame.header
        const body = frame.body
        const json = JSON.parse(decoder.decode(header))
        if (json.t === 'enroll-pending') {
          // pairing.md §5.1：没有 nonce 或长度不对是协议错误，手机不显示任何码。
          const nonce = typeof json.nonce === 'string' ? Buffer.from(json.nonce, 'base64url') : undefined
          if (!nonce || nonce.length !== 32 || nonce.toString('base64url') !== json.nonce) throw new Error('enroll-pending without a valid nonce')
          this.pairingNonce = nonce
        }
        if (['enroll-pending', 'ready', 'rejected', 'revoked'].includes(json.t)) { this.channelFrames.push(json); this.#wakeAll(); continue }
        const decoded = decodePlaintextFrame(header, body, { direction: 'h2c', maxHeaderBytes: this.limits.header, ...(json.t === 'res' && this.pending.get(json.id) ? responseOptions(this.pending.get(json.id).method, { direction: 'h2c', maxAttachmentBytes: 20 * 1024 * 1024 }) : {}) })
        applyClientFrame(this.state, decoded.frame)
        if (json.t === 'res') {
          const waiter = this.pending.get(json.id)
          this.pending.delete(json.id)
          waiter?.resolve({ ...decoded.frame, body: decoded.body })
        } else this.events.push(decoded.frame)
        this.#wakeAll()
      }
    } catch (error) {
      this.pumpError = error
      for (const waiter of this.pending.values()) waiter.reject(error)
      this.#wakeAll()
    }
  }

  #wakeAll() { for (const waiter of this.waiters.splice(0)) waiter() }

  async waitFor(predicate, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const value = predicate()
      if (value) return value
      if (Date.now() > deadline) throw new Error('timed out waiting')
      if (this.closeCode !== undefined && !value) {
        const late = predicate()
        if (late) return late
        throw new Error(`connection closed (${this.closeCode})`)
      }
      await Promise.race([new Promise(resolve => this.waiters.push(resolve)), new Promise(resolve => setTimeout(resolve, 200))])
    }
  }

  channelFrame() {
    return this.waitFor(() => this.channelFrames.shift())
  }

  #sendRaw(object, body = new Uint8Array()) {
    const header = encoder.encode(JSON.stringify(object))
    for (const chunk of core.encodeFrame(header, body, this.limits.header, this.limits.body)) this.socket.send(this.transport.encrypt(chunk))
  }

  async request(method, params = {}, body) {
    const id = ++this.nextId
    const frame = { t: 'req', id, method, params }
    const encoded = encodePlaintextFrame(frame, body ?? new Uint8Array(), { direction: 'c2h', maxAttachmentBytes: 20 * 1024 * 1024 })
    noteSentRequest(this.state, frame)
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }))
    this.#sendRaw(JSON.parse(decoder.decode(encoded.header)), encoded.body)
    const response = await promise
    if (method === 'hello' && response.ok) {
      this.limits = { header: response.result.limits.maxFrameBytes, body: response.result.limits.maxAttachmentBytes }
      this.decoder = new core.FrameDecoder(this.limits.header, this.limits.body)
    }
    return response
  }

  hello(capabilities = ALL_CAPABILITIES) {
    return this.request('hello', { supportedMajors: [1], minor: 0, client: { platform: this.platform, appVersion: '1.0.0', deviceName: this.name }, capabilities, locale: 'zh-CN' })
  }

  projection() { return projectClientState(this.state) }

  eventsOf(name) { return this.events.filter(event => event.event === name) }

  forget() { this.#sendRaw({ t: 'forget' }); this.socket.close(1000) }

  /** 模拟断网：直接关掉连接，不发任何告别。 */
  drop(code = 1000) { this.socket.close(code) }
}
