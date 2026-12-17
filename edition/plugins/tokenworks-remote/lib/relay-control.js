// 电脑到中继的控制连接（relay.md §4）。一个对象对应一条连接；重连由 RemoteService 负责。
// 票据和电脑凭据只在内存里经过，不写日志。
import { sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { RELAY_PROTOCOL, websocketUrl, withTimeout } from './util.js'

export function registrationMessage(relayUrl, nonce) {
  return Buffer.concat([
    Buffer.from(`${RELAY_PROTOCOL} host-register`, 'utf8'), Buffer.from([0]),
    Buffer.from(relayUrl, 'utf8'), Buffer.from([0]),
    Buffer.from(nonce, 'base64url'),
  ])
}

/** 注销签名的内容（relay.md §4.1）：和登记只差标签。 */
export function unregistrationMessage(relayUrl, nonce) {
  return Buffer.concat([
    Buffer.from(`${RELAY_PROTOCOL} host-unregister`, 'utf8'), Buffer.from([0]),
    Buffer.from(relayUrl, 'utf8'), Buffer.from([0]),
    Buffer.from(nonce, 'base64url'),
  ])
}

/**
 * 电脑用自己的签名密钥和电脑凭据向中继注销自己（relay.md §4.1，2026-11-28）：不需要票据，
 * 一条一次性连接，中继发 challenge，电脑回签名，中继回 unregistered 后以 1000 关闭。
 * 中继没有这台电脑的记录时也回 unregistered。失败时抛出，closeCode 是中继的关闭码。
 * @param {{relayUrl: string, identity: {hostId: string, signingPrivateKey: import('node:crypto').KeyObject}, credential: string, timeoutMs?: number}} options
 */
export async function unregisterHost({ relayUrl, identity, credential, timeoutMs = 10_000 }) {
  const socket = openSocket(websocketUrl(relayUrl, 'v1/host/unregister'))
  try {
    return await withTimeout(new Promise((resolve, reject) => {
      socket.addEventListener('message', event => {
        let message
        try { message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')) } catch { return }
        if (message.t === 'challenge' && typeof message.nonce === 'string') {
          const sig = sign(null, unregistrationMessage(relayUrl, message.nonce), identity.signingPrivateKey).toString('base64url')
          socket.send(JSON.stringify({ t: 'unregister', protocol: RELAY_PROTOCOL, hostId: identity.hostId, sig, credential }))
        } else if (message.t === 'unregistered' && message.hostId === identity.hostId) resolve(true)
      })
      socket.addEventListener('close', event => reject(Object.assign(new Error(`relay did not unregister (${event.code})`), { closeCode: event.code })))
      socket.addEventListener('error', () => reject(Object.assign(new Error('relay unreachable'), { closeCode: 0 })))
    }), timeoutMs, 'relay unregister timed out')
  } finally {
    try { socket.close(1000) } catch { /* 已经关了 */ }
  }
}

export function openSocket(url) {
  const socket = new WebSocket(url)
  socket.binaryType = 'arraybuffer'
  return socket
}

export class RelayControl extends EventEmitter {
  #options
  #socket
  #queue = []
  #waiters = []
  #pending = new Map()
  #requestId = 0
  #keepalive
  registered = false
  closeCode

  /**
   * @param {{relayUrl: string, identity: import('./store.js').HostIdentity, ticket: () => Promise<string>,
   *   credential: string, client?: object, pingIntervalMs?: number}} options
   */
  constructor(options) {
    super()
    this.#options = options
  }

  async connect() {
    const socket = openSocket(websocketUrl(this.#options.relayUrl, 'v1/host'))
    this.#socket = socket
    socket.addEventListener('message', event => {
      if (typeof event.data !== 'string') { socket.close(4400); return }
      let message
      try { message = JSON.parse(event.data) } catch { socket.close(4400); return }
      // 登记被拒时中继先说原因（例如 host-limit），再关闭（relay.md §4）。
      if (message.t === 'rejected' && typeof message.reason === 'string') this.rejectedReason = message.reason
      this.#dispatch(message)
    })
    socket.addEventListener('close', event => {
      clearInterval(this.#keepalive)
      this.registered = false
      this.closeCode = event.code
      const error = Object.assign(new Error(`relay control closed (${event.code})`), { closeCode: event.code, ...(this.rejectedReason ? { code: this.rejectedReason } : {}) })
      for (const waiter of this.#waiters.splice(0)) waiter.reject(error)
      for (const pending of this.#pending.values()) pending.reject(error)
      this.#pending.clear()
      this.emit('close', event.code)
    })
    socket.addEventListener('error', () => undefined)
    try {
      await withTimeout(new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true })
        socket.addEventListener('close', event => reject(Object.assign(new Error(`relay refused (${event.code})`), { closeCode: event.code, ...(this.rejectedReason ? { code: this.rejectedReason } : {}) })), { once: true })
      }), 15_000, 'relay connection timed out')
      const { identity } = this.#options
      socket.send(JSON.stringify({ t: 'auth', ticket: await this.#options.ticket() }))
      const challenge = await this.#next(message => message.t === 'challenge')
      const sig = sign(null, registrationMessage(this.#options.relayUrl, challenge.nonce), identity.signingPrivateKey).toString('base64url')
      socket.send(JSON.stringify({
        t: 'register', protocol: RELAY_PROTOCOL, hostId: identity.hostId, sig,
        credential: this.#options.credential, ...(this.#options.client ? { client: this.#options.client } : {}),
      }))
      const registered = await this.#next(message => message.t === 'registered')
      if (registered.hostId !== identity.hostId || !Array.isArray(registered.devices)) {
        socket.close(4400)
        throw new Error('relay returned an invalid registration')
      }
      this.registered = true
      this.#keepalive = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: 'ping' }))
      }, this.#options.pingIntervalMs ?? 30_000)
      this.#keepalive.unref?.()
      return registered
    } catch (error) {
      if (socket.readyState < WebSocket.CLOSING) { try { socket.close(1000) } catch { /* ignore */ } }
      throw error
    }
  }

  #dispatch(message) {
    if (!this.registered) {
      const index = this.#waiters.findIndex(waiter => waiter.predicate(message))
      if (index >= 0) this.#waiters.splice(index, 1)[0].resolve(message)
      else this.#queue.push(message)
      return
    }
    if (message.t === 'ok' || message.t === 'error') {
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      if (message.t === 'ok') pending.resolve(message)
      else pending.reject(Object.assign(new Error(`relay request failed: ${message.code}`), { relayCode: message.code }))
    } else if (message.t === 'incoming') this.emit('incoming', message)
    else if (message.t === 'device-removed') this.emit('device-removed', message.deviceId)
  }

  #next(predicate) {
    const index = this.#queue.findIndex(predicate)
    if (index >= 0) return Promise.resolve(this.#queue.splice(index, 1)[0])
    return withTimeout(new Promise((resolve, reject) => this.#waiters.push({ predicate, resolve, reject })), 10_000, 'relay did not answer')
  }

  request(type, fields = {}) {
    if (!this.registered || this.#socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('relay control is not registered'))
    const id = ++this.#requestId
    const promise = withTimeout(new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject })), 10_000, `relay ${type} timed out`)
      .finally(() => this.#pending.delete(id))
    this.#socket.send(JSON.stringify({ t: type, id, ...fields }))
    return promise
  }

  decline(channelId, reason) {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify({ t: 'decline', channelId, reason }))
  }

  /** 收到 incoming 后开数据连接（relay.md §4「数据连接」）。返回已经发出 accept 的 socket。 */
  async accept(incoming) {
    const socket = openSocket(websocketUrl(this.#options.relayUrl, 'v1/host/channel'))
    socket.addEventListener('error', () => undefined)
    try {
      await withTimeout(new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true })
        socket.addEventListener('close', event => reject(new Error(`data channel refused (${event.code})`)), { once: true })
      }), 15_000, 'data channel timed out')
      socket.send(JSON.stringify({ t: 'accept', channelId: incoming.channelId, hostId: this.#options.identity.hostId, acceptToken: incoming.acceptToken }))
      return socket
    } catch (error) {
      if (socket.readyState < WebSocket.CLOSING) { try { socket.close(1000) } catch { /* ignore */ } }
      throw error
    }
  }

  close(code = 1000) {
    clearInterval(this.#keepalive)
    this.registered = false
    if (this.#socket && this.#socket.readyState < WebSocket.CLOSING) this.#socket.close(code)
  }
}
