// Connector 服务端（tokenworks-connector/1）：桌面端经本机 Unix 套接字接进来，
// 拿这台机器的能力（打开链接、选目录、确认框、通知、凭据盒……）。
//
// 不变量：
// 1. 设备身份只认签名（hub 验签）与钉死的证书公钥：客户端报什么都不算；
// 2. admin 帧只在本机 Unix 套接字上收，TCP/TLS 监听上一律拒（远端不能替主人确认设备）；
// 3. 登记与调用都由 hub 记账，这里只管传输：帧校验、顺序、存活、收尾；
// 4. 日志里只有设备号、帧类型与错误码，没有能力参数、结果与凭据包。
import { X509Certificate, randomBytes } from 'node:crypto'
import { chmod, readFile, rm } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import path from 'node:path'
import { createServer as createTlsServer } from 'node:tls'
import {
  CAPABILITIES, DEFAULT_LIMITS, MAJOR, MINOR, PROTOCOL, ProtocolError,
  createFrameDecoder, deviceIdOf, encodeFrame, rawPublicKey, validateClientFrame,
} from '../connector-protocol.mjs'
import { failure } from '../errors.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { redact } from '../redact.mjs'

/** 心跳间隔与「多久没收到客户端帧就算死了」。 */
const KEEPALIVE_MS = 30_000
const KEEPALIVE_TIMEOUT_MS = 90_000
const NONCE_BYTES = 32
/** 错误码与消息进帧之前的硬上限（协议帧校验要求 code/message 有长度）。 */
const MAX_CODE_CHARS = 200
const MAX_MESSAGE_CHARS = 2000

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isPositiveInt = value => Number.isInteger(value) && value >= 1
const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
const isLoopbackHost = host => host === '::1' || host === '127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(host)
const short = (value, max, fallback) => {
  const text = typeof value === 'string' ? value : String(value ?? '')
  const clipped = text.slice(0, max)
  return clipped.length > 0 ? clipped : fallback
}

function listenServer(server, options) {
  return new Promise((resolve, reject) => {
    const onError = error => { server.off('listening', onListening); reject(error) }
    const onListening = () => { server.off('error', onError); resolve() }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options)
  })
}

function closeServer(server) {
  return new Promise(resolve => {
    server.close(() => resolve())
    // 还挂着的连接不会自己结束：close 之后强制断开，close() 才能真的返回。
    server.closeAllConnections?.()
  })
}

/**
 * 起 Connector 服务端：一个 Unix 套接字（主人与本机命令用），可选再起一个 TCP 监听（有 TLS 就钉客户端证书）。
 * @param {{layout: object, config: object, hub: object, now?: () => number, log?: (line: string) => void,
 *   hostInfo?: {name: string, productVersion: string, platform: string}, allowInsecureHttp?: boolean}} options
 * @returns {Promise<{close: () => Promise<void>, socketPath: string, address: {host: string, port: number}|null}>}
 */
export async function createConnectorServer({
  layout, config = {}, hub, now = () => Date.now(), log = () => {},
  hostInfo = { name: 'tokenworks-runtime', productVersion: 'unknown', platform: process.platform },
  allowInsecureHttp = false,
}) {
  const socketPath = config.socketPath ?? layout?.connectorSocket
  if (typeof socketPath !== 'string' || socketPath.length === 0) throw failure('invalid-config', 'connector.socketPath 必须是绝对路径')
  if (hub === null || typeof hub !== 'object') throw failure('invalid-config', 'connector 需要一个调用中枢（hub）')

  const limits = {
    maxFrameBytes: DEFAULT_LIMITS.maxFrameBytes,
    maxInvokeBytes: DEFAULT_LIMITS.maxInvokeBytes,
    defaultTimeoutMs: positive(config.defaultTimeoutMs, DEFAULT_LIMITS.defaultTimeoutMs),
    maxTimeoutMs: positive(config.maxTimeoutMs, DEFAULT_LIMITS.maxTimeoutMs),
    resumeWindowMs: positive(config.resumeWindowMs, DEFAULT_LIMITS.resumeWindowMs),
  }
  // 服务端允许的能力：secureStorage 默认不开（它能把主人的凭据搬来搬去）。
  const serverAllowed = CAPABILITIES.filter(capability => capability !== 'secureStorage' || config.allowSecureStorage === true)
  const allowCredentials = config.allowCredentials === true
  const host = {
    name: short(hostInfo?.name, 200, 'tokenworks-runtime'),
    productVersion: short(hostInfo?.productVersion, 64, 'unknown'),
    platform: short(hostInfo?.platform, 64, process.platform),
  }
  const note = message => log(redact(String(message)))

  /** 活着连接（含还在等主人确认的登记）。 */
  const connections = new Set()
  /** 登记序号 → 等主人确认的连接。 */
  const waiting = new Map()

  function write(socket, header) {
    if (socket.destroyed || socket.writableEnded || !socket.writable) return false
    try { socket.write(encodeFrame(header)); return true }
    catch (error) { note(`写帧失败：${error?.message ?? error}`); return false }
  }

  function attach(socket, { isUnix, pinned }) {
    const decoder = createFrameDecoder({ maxHeaderBytes: DEFAULT_LIMITS.preHelloFrameBytes })
    const serverNonce = randomBytes(NONCE_BYTES).toString('base64url')
    const connection = {
      socket,
      phase: 'pre-hello',
      readySent: false,
      attached: false,
      closed: false,
      index: null,
      offered: [],
      // hub 在 ready 之前就可能把重发的调用递过来（它 attach 得比 ready 早）：先排队，ready 写出去再按序发。
      queue: [],
      lastFrameAt: now(),
      timer: null,
      reason: null,
    }
    const session = {
      deviceId: null,
      capabilities: [],
      credentials: false,
      send: header => {
        if (socket.destroyed) return false
        if (!connection.readySent) { connection.queue.push(header); return true }
        return write(socket, header)
      },
      close: reason => {
        connection.reason = reason ?? connection.reason
        try { socket.end() } catch { /* 已经没了。 */ }
      },
    }
    connection.session = session

    const cleanup = reason => {
      if (connection.closed) return
      connection.closed = true
      if (connection.reason === null) connection.reason = reason ?? null
      if (connection.timer !== null) { clearInterval(connection.timer); connection.timer = null }
      if (connection.index !== null && waiting.get(connection.index) === connection) waiting.delete(connection.index)
      connections.delete(connection)
      // 登记与调用都由 hub 记账：断线时告诉它一声，让没结算的调用进重连窗口。
      if (connection.attached) {
        connection.attached = false
        try { hub.detach(session) } catch (error) { note(`断开登记失败：${error?.message ?? error}`) }
      }
    }

    const finish = reason => {
      cleanup(reason)
      try { socket.destroy() } catch { /* 已经没了。 */ }
    }

    const reject = (reason, details) => {
      const frame = { t: 'rejected', reason: short(reason, MAX_CODE_CHARS, 'bad-frame') }
      if (isPlainObject(details)) frame.details = details
      write(socket, frame)
      cleanup('rejected')
      try { socket.end() } catch { /* 已经没了。 */ }
    }

    /** 主人确认了这条登记：hub 已经把连接接上，这里补发 ready。 */
    connection.confirm = device => {
      if (connection.closed || connection.readySent) return
      connection.attached = true
      const granted = device.capabilities.filter(capability => connection.offered.includes(capability) && serverAllowed.includes(capability))
      const credentials = allowCredentials && device.capabilities.includes('credentials')
      sendReady(device.deviceId, granted, credentials)
    }

    function pendingIds(deviceId) {
      if (typeof hub.pendingFor === 'function') {
        const ids = hub.pendingFor(deviceId)
        return Array.isArray(ids) ? ids.filter(isPositiveInt) : []
      }
      return connection.queue.filter(header => header?.t === 'invoke' && isPositiveInt(header.id)).map(header => header.id)
    }

    function sendReady(deviceId, granted, credentials) {
      if (connection.closed) return
      const frame = {
        t: 'ready',
        major: MAJOR,
        minor: MINOR,
        deviceId: short(deviceId, 200, 'unknown'),
        host,
        capabilities: Array.isArray(granted) ? granted.filter(capability => CAPABILITIES.includes(capability)) : [],
        credentials: credentials === true,
        limits,
        pending: pendingIds(deviceId),
        time: now(),
      }
      connection.readySent = true
      connection.phase = 'ready'
      decoder.setMaxHeaderBytes(limits.maxFrameBytes)
      write(socket, frame)
      const queued = connection.queue
      connection.queue = []
      for (const header of queued) session.send(header)
    }

    function handleHello(header) {
      if (pinned) {
        // 钉死证书：这条连接上的公钥必须就是 hello 里签名的那个公钥，缺证书或对不上都不再往下走。
        const peer = typeof socket.getPeerCertificate === 'function' ? socket.getPeerCertificate() : null
        if (peer === null || peer === undefined || !peer.raw) { reject('tls-client-cert-required'); return }
        let peerKey
        let helloKey
        try { peerKey = rawPublicKey(new X509Certificate(peer.raw).publicKey) }
        catch (error) { reject('bad-signature', { reason: error?.code ?? 'bad-certificate' }); return }
        try { helloKey = rawPublicKey(header.key) }
        catch (error) { reject(error?.code ?? 'bad-hello'); return }
        if (!peerKey.equals(helloKey)) { reject('bad-signature'); return }
      }

      let outcome
      try { outcome = hub.enroll(session, { ...header, serverNonce }) }
      catch (error) {
        note(`登记失败：${error?.code ?? 'failed'}（${error?.message ?? error}）`)
        reject('failed')
        return
      }
      if (outcome?.status === 'ready') {
        connection.attached = true
        sendReady(session.deviceId ?? safeDeviceId(header.key), outcome.granted ?? [], outcome.credentials === true)
        return
      }
      if (outcome?.status === 'pending') {
        connection.index = outcome.index
        connection.offered = Array.isArray(header.capabilities) ? [...header.capabilities] : []
        waiting.set(outcome.index, connection)
        write(socket, { t: 'enroll-pending', pairingCode: outcome.pairingCode, expiresAt: outcome.expiresAt })
        return
      }
      reject(outcome?.reason ?? 'bad-hello', outcome?.details)
    }

    async function handleAdmin(header) {
      try {
        const result = await dispatchAdmin(header)
        write(socket, { t: 'admin-result', id: header.id, ok: true, result })
      } catch (error) {
        write(socket, {
          t: 'admin-result', id: header.id, ok: false,
          error: { code: short(error?.code, MAX_CODE_CHARS, 'failed'), message: short(error?.message, MAX_MESSAGE_CHARS, '管理操作失败') },
        })
      }
    }

    async function handleMigrate(header) {
      let reply
      try {
        const result = await hub.migrate(session.deviceId, { kind: header.kind, bundle: header.bundle })
        if (result?.ok === true) {
          reply = { t: 'migrated', id: header.id, ok: true, ...(result.outcome === undefined ? {} : { outcome: result.outcome }) }
        } else {
          // 接收端自己拒了（没有 profile、Host 连不上）：帧校验要求失败时带 error 体。
          const code = short(result?.outcome, MAX_CODE_CHARS, 'migration-failed')
          reply = {
            t: 'migrated', id: header.id, ok: false, ...(result?.outcome === undefined ? {} : { outcome: result.outcome }),
            error: { code, message: '凭据迁移没有成功' },
          }
        }
      } catch (error) {
        reply = {
          t: 'migrated', id: header.id, ok: false,
          error: { code: short(error?.code, MAX_CODE_CHARS, 'failed'), message: short(error?.message, MAX_MESSAGE_CHARS, '凭据迁移失败') },
        }
      }
      write(socket, reply)
    }

    function handleFrame(header) {
      let frame
      try {
        frame = validateClientFrame(header, {
          phase: connection.phase,
          maxFrameBytes: connection.phase === 'pre-hello' ? DEFAULT_LIMITS.preHelloFrameBytes : limits.maxFrameBytes,
          allowAdmin: isUnix,
        })
      } catch (error) {
        if (error instanceof ProtocolError) { reject(error.code, error.details); return }
        reject('bad-frame')
        return
      }
      switch (frame.t) {
        case 'hello': handleHello(frame); return
        case 'admin': void handleAdmin(frame); return
        case 'result':
          if (typeof session.deviceId === 'string') hub.settle(session.deviceId, frame.id, { ok: frame.ok, result: frame.result, error: frame.error })
          return
        case 'ping': write(socket, { t: 'pong', at: now() }); return
        case 'pong': return
        case 'migrate': void handleMigrate(frame); return
        default: return
      }
    }

    socket.on('data', chunk => {
      connection.lastFrameAt = now()
      let headers
      try { headers = decoder.push(chunk) }
      catch (error) {
        reject(error instanceof ProtocolError ? error.code : 'bad-frame', error?.details)
        return
      }
      for (const header of headers) {
        if (connection.closed) return
        try { handleFrame(header) }
        catch (error) {
          note(`处理帧失败：${error?.code ?? 'failed'}（${error?.message ?? error}）`)
          reject('failed')
          return
        }
      }
    })
    socket.on('error', error => { note(`连接出错：${error?.message ?? error}`); cleanup('socket-error') })
    socket.on('close', () => cleanup('socket-close'))
    socket.setNoDelay?.(true)

    connection.timer = setInterval(() => {
      if (connection.closed) return
      if (now() - connection.lastFrameAt > KEEPALIVE_TIMEOUT_MS) {
        note('连接超时没有动静，关闭。')
        finish('keepalive-timeout')
        return
      }
      // 握手完成之前不能发 ping（那时的服务端帧只有 challenge/ready/rejected/enroll-pending）。
      if (connection.phase === 'ready') write(socket, { t: 'ping', at: now() })
    }, KEEPALIVE_MS)
    connection.timer.unref?.()

    connections.add(connection)
    write(socket, { t: 'challenge', protocol: PROTOCOL, hostMajors: [MAJOR], serverNonce, time: now() })
    return connection
  }

  function safeDeviceId(key) {
    try { return deviceIdOf(key) } catch { return 'unknown' }
  }

  function requireIndex(value) {
    if (!isPositiveInt(value)) throw failure('invalid-params', 'index 必须是正整数')
    return value
  }

  function requireDeviceId(value) {
    if (typeof value !== 'string' || value.length === 0) throw failure('invalid-params', 'deviceId 必须是非空字符串')
    return value
  }

  function requireCapabilities(value) {
    if (!Array.isArray(value) || value.some(capability => typeof capability !== 'string')) {
      throw failure('invalid-params', 'capabilities 必须是字符串数组')
    }
    return value
  }

  /** 主人的管理动作：结果形状与 `tokenworks connector` 命令约定一致。 */
  async function dispatchAdmin(header) {
    switch (header.action) {
      case 'status':
        return {
          enabled: true,
          socketPath,
          listen: config.listen ?? null,
          connected: hub.connected(),
          pending: hub.listPending(),
          devices: hub.devices(),
        }
      case 'pending':
        return { pending: hub.listPending() }
      case 'devices':
        return { devices: hub.devices(), connected: hub.connected() }
      case 'confirm': {
        const index = requireIndex(header.index)
        const capabilities = header.capabilities === undefined ? undefined : requireCapabilities(header.capabilities)
        const device = hub.confirmEnrollment(index, capabilities === undefined ? {} : { capabilities })
        const connection = waiting.get(index)
        waiting.delete(index)
        connection?.confirm(device)
        return { device }
      }
      case 'cancel': {
        const index = requireIndex(header.index)
        waiting.delete(index)
        hub.cancelEnrollment(index)
        return { index }
      }
      case 'revoke':
        return { deviceId: hub.revoke(requireDeviceId(header.deviceId)).deviceId }
      case 'grant':
        return { device: hub.grant(requireDeviceId(header.deviceId), requireCapabilities(header.capabilities)) }
      default:
        throw failure('not-supported', `不认识的管理动作：${short(header.action, 64, '?')}`)
    }
  }

  await ensurePrivateDir(path.dirname(socketPath))
  // 上次异常退出留下的套接字文件会让 listen 直接 EADDRINUSE：先清掉。
  await rm(socketPath, { force: true }).catch(() => {})

  const servers = []
  const unix = createNetServer(socket => { attach(socket, { isUnix: true, pinned: false }) })
  servers.push(unix)

  let address = null
  if (config.listen !== null && config.listen !== undefined) {
    const listenHost = config.listen.host
    const listenPort = config.listen.port
    if (typeof listenHost !== 'string' || listenHost.length === 0 || !Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
      throw failure('invalid-config', 'connector.listen 必须是 { host, port }')
    }
    const tls = config.tls ?? null
    if (tls === null && !isLoopbackHost(listenHost) && allowInsecureHttp !== true) {
      throw failure('insecure-listener', `监听地址 ${listenHost} 不是本机回环地址，又没有配置 TLS；明文监听会把设备身份与能力调用暴露给网络上的人。配 connector.tls，或只监听 127.0.0.1。`)
    }
    let tcp
    if (tls === null) {
      tcp = createNetServer(socket => { attach(socket, { isUnix: false, pinned: false }) })
    } else {
      tcp = createTlsServer(
        { cert: await readFile(tls.cert), key: await readFile(tls.key), requestCert: true, rejectUnauthorized: false },
        socket => { attach(socket, { isUnix: false, pinned: true }) },
      )
      // 握手阶段的失败（证书格式不对、客户端直接断开）不能把监督进程带崩。
      tcp.on('tlsClientError', error => { note(`TLS 握手失败：${error?.message ?? error}`) })
    }
    servers.push(tcp)
    try {
      await listenServer(unix, { path: socketPath })
      await listenServer(tcp, { host: listenHost, port: listenPort })
    } catch (error) {
      await Promise.all(servers.map(closeServer))
      await rm(socketPath, { force: true }).catch(() => {})
      throw error
    }
    const bound = tcp.address()
    address = typeof bound === 'object' && bound !== null ? { host: bound.address, port: bound.port } : { host: listenHost, port: listenPort }
  } else {
    try {
      await listenServer(unix, { path: socketPath })
    } catch (error) {
      await Promise.all(servers.map(closeServer))
      await rm(socketPath, { force: true }).catch(() => {})
      throw error
    }
  }
  await chmod(socketPath, 0o600)

  return {
    socketPath,
    address,
    close: async () => {
      for (const connection of [...connections]) {
        if (connection.timer !== null) { clearInterval(connection.timer); connection.timer = null }
        if (connection.attached) {
          connection.attached = false
          try { hub.detach(connection.session) } catch (error) { note(`断开登记失败：${error?.message ?? error}`) }
        }
        // 先标记成已收尾：socket 的 close 事件再来时什么都不用做。
        connection.closed = true
        try { connection.socket.destroy() } catch { /* 已经没了。 */ }
      }
      connections.clear()
      waiting.clear()
      await Promise.all(servers.map(closeServer))
      await rm(socketPath, { force: true }).catch(() => {})
    },
  }
}
