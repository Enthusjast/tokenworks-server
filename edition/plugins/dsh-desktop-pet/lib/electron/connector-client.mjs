// 桌面端 Connector 客户端（tokenworks-connector/1）：把本机的桌面能力（打开链接、选目录、确认框、
// 通知、剪贴板、系统凭据存储……）提供给无头 Runtime。纯 Node 实现，不依赖 Electron。
//
// 三条规矩：
// 1. 断线重连后重新做完整握手（challenge → hello），每次都签新的服务端 nonce；
// 2. 断线期间算完的调用只缓存结果、重连后由 Runtime 重发（replayed）时回放，绝不盲目重跑有副作用的能力；
// 3. 要不要弹确认框取「帧里要求的」与「协议规定的」两者中更严的那个，调用方只能更严、不能更松。
import {randomBytes} from 'node:crypto'
import {connect as connectSocket} from 'node:net'
import {connect as connectTls} from 'node:tls'
import {
  CAPABILITIES, CREDENTIAL_KINDS, DEFAULT_LIMITS, MAJOR, MINOR, confirmPolicy, createFrameDecoder, deviceIdOf, encodeFrame,
  rawPublicKey, resultFrame, signAuth, validateCapabilityParams, validateCapabilityResult, validateClientFrame, validateServerFrame,
} from '../connector-protocol.mjs'

const BASE_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 60_000
const MIGRATE_TIMEOUT_MS = 60_000
const RESULT_CACHE_SIZE = 256
/** 这些拒绝说明配对本身不成立，再连多少次都一样：停下，交给用户处理。 */
const FATAL_REASONS = new Set(['version-unsupported', 'device-revoked', 'enroll-blocked', 'bad-signature', 'device-limit'])
const CONFIRM_RANK = {none: 0, 'first-use': 1, always: 2}
const CAPABILITY_LABELS = {
  openExternal: '打开链接', pickDirectory: '选择文件夹', secureStorage: '系统凭据存储', confirm: '确认框',
  notifications: '通知', clipboard: '剪贴板', browser: '浏览器', microphone: '麦克风',
}
const CONFIRM_PROMPTS = {
  'clipboard:readText': ['允许读取剪贴板？', '词元工坊 Runtime 请求读取这台电脑的剪贴板内容。'],
  'secureStorage:encrypt': ['允许用系统凭据存储加密数据？', '词元工坊 Runtime 请求用这台电脑的系统凭据存储加密一小段数据。'],
  'secureStorage:decrypt': ['允许用系统凭据存储解密数据？', '词元工坊 Runtime 请求用这台电脑的系统凭据存储解密一小段数据。'],
}

const coded = (code, message) => Object.assign(new Error(message), {code})
const codeOf = (error, fallback) => (typeof error?.code === 'string' && error.code.length > 0 ? error.code.slice(0, 200) : fallback)
const messageOf = (error, fallback) => (typeof error?.message === 'string' && error.message.length > 0 ? error.message.slice(0, 2000) : fallback)
const failed = (code, message) => ({ok: false, error: {code, message}})

function connect(endpoint) {
  if (typeof endpoint.socketPath === 'string') return connectSocket(endpoint.socketPath)
  const options = {host: endpoint.host, port: endpoint.port}
  // servername 只在给了域名时传：IP 地址不能放进 SNI。
  for (const name of ['servername', 'ca', 'cert', 'key']) if (endpoint[name] !== undefined) options[name] = endpoint[name]
  return connectTls(options)
}

/**
 * @param {object} options
 * @param {{socketPath: string}|{host: string, port: number, servername?: string, ca?: string, cert?: string, key?: string}} options.endpoint
 * @param {{privateKey: import('node:crypto').KeyObject|string, name: string, platform: string, appVersion: string}} options.device
 * @param {string[]} [options.capabilities] 允许提供的能力白名单，缺省是全部
 * @param {Record<string, Function>} options.handlers 能力处理器；只有这里出现的能力才会被提供
 * @param {(request: {kind: string, title: string, detail: string}) => Promise<boolean>|boolean} [options.confirm]
 * @param {(kind: string) => Promise<object>} [options.migrate] 按需给出凭据包
 * @param {(status: object) => void} [options.onStatus]
 * @param {(event: object) => void} [options.log] 只记事件与错误码，不记参数、结果和凭据
 * @param {() => number} [options.now]
 * @param {(attempt: number) => number} [options.backoff] 第 attempt 次重连前等多少毫秒
 * @param {(endpoint: object) => import('node:stream').Duplex} [options.connectImpl]
 */
export function createConnectorClient({endpoint, device, capabilities = CAPABILITIES, handlers, confirm, migrate, onStatus = () => {}, log = () => {}, now = () => Date.now(), backoff, connectImpl}) {
  if (!endpoint || (typeof endpoint.socketPath !== 'string' && !(typeof endpoint.host === 'string' && Number.isInteger(endpoint.port)))) {
    throw new TypeError('connector endpoint 必须是 {socketPath} 或 {host, port}')
  }
  const key = rawPublicKey(device.privateKey)
  const deviceId = deviceIdOf(key)
  const offered = Object.keys(handlers ?? {}).filter(name => CAPABILITIES.includes(name) && capabilities.includes(name))
  const delayFor = backoff ?? (attempt => {
    const base = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempt - 1))
    return Math.round(base / 2 + Math.random() * base / 2)
  })

  let state = 'idle', granted = [], credentials = false, pairingCode, reason
  let socket = null, decoder = null, phase = 'pre-ready', timer = null, attempt = 0
  let stopped = false, fatal = false, nextMigrateId = 1
  // 调用在飞行中的 id 跨连接保留：重连后 Runtime 重发同一 id 时认得它，结果只回一次。
  const inflight = new Set()
  const results = new Map()
  // 已确认过的能力按连接清零：first-use 的「首次」是每次连接各算一次。
  const confirmed = new Set()
  // first-use 正在等用户答复的调用：同一种能力的并发调用只弹一次框，后来者等这一次的结果。
  const firstUse = new Map()
  const migrations = new Map()

  const status = () => ({
    state, deviceId, capabilities: [...granted],
    ...(pairingCode === undefined ? {} : {pairingCode}),
    ...(reason === undefined ? {} : {reason}),
  })
  const setState = (next, extra = {}) => {
    const changed = next !== state
    state = next
    pairingCode = next === 'pending' ? extra.pairingCode : undefined
    reason = next === 'rejected' ? extra.reason : undefined
    // 授权只属于当前的 ready 会话：断开、被拒、被撤销之后一律清空，重新握手再领。
    if (next !== 'ready') { granted = []; credentials = false }
    if (changed) onStatus(status())
  }
  const send = header => {
    if (socket === null || socket.destroyed || !socket.writable) return false
    socket.write(encodeFrame(header))
    return true
  }
  const remember = (id, frame) => {
    results.set(id, frame)
    if (results.size > RESULT_CACHE_SIZE) results.delete(results.keys().next().value)
  }
  const settleMigrations = (code, message) => {
    for (const pending of migrations.values()) { clearTimeout(pending.timeout); pending.reject(coded(code, message)) }
    migrations.clear()
  }

  const scheduleReconnect = () => {
    if (stopped || fatal || timer !== null) return
    attempt += 1
    timer = setTimeout(() => { timer = null; open() }, Math.max(0, Number(delayFor(attempt)) || 0))
    timer.unref?.()
  }

  function open() {
    if (stopped) return
    setState('connecting')
    decoder = createFrameDecoder({maxHeaderBytes: DEFAULT_LIMITS.preHelloFrameBytes})
    phase = 'pre-ready'
    confirmed.clear()
    firstUse.clear()
    let current
    try { current = connectImpl ? connectImpl(endpoint) : connect(endpoint) }
    catch (error) {
      log({event: 'connect-failed', code: codeOf(error, error?.name ?? 'error')})
      scheduleReconnect()
      return
    }
    socket = current
    current.on('data', chunk => receive(current, chunk))
    current.on('error', error => log({event: 'socket-error', code: codeOf(error, error?.name ?? 'error')}))
    current.on('close', () => dropped(current))
  }

  const dropped = current => {
    if (socket !== current) return
    socket = null
    settleMigrations('connector-disconnected', 'Runtime 连接已断开')
    if (stopped || fatal) return
    if (state !== 'rejected') setState('idle')
    scheduleReconnect()
  }

  function receive(current, chunk) {
    let headers
    try { headers = decoder.push(chunk) }
    catch (error) { return broken(current, error) }
    for (const header of headers) {
      if (current !== socket) return
      try { validateServerFrame(header, {phase}) }
      catch (error) { return broken(current, error) }
      handle(current, header)
    }
  }

  // 服务端发来不合法的帧：字节流已经不可信，只能断开重来；协议名对不上则不再重连。
  function broken(current, error) {
    log({event: 'bad-server-frame', code: codeOf(error, 'bad-frame')})
    if (error?.code === 'version-unsupported') { fatal = true; setState('rejected', {reason: 'version-unsupported'}) }
    current.destroy()
  }

  function handle(current, header) {
    switch (header.t) {
      case 'challenge': return hello(current, header)
      case 'enroll-pending': return setState('pending', {pairingCode: header.pairingCode})
      case 'ready':
        granted = [...header.capabilities]
        credentials = header.credentials
        attempt = 0
        phase = 'ready'
        decoder.setMaxHeaderBytes(header.limits.maxFrameBytes)
        return setState('ready')
      case 'rejected':
        fatal = fatal || FATAL_REASONS.has(header.reason)
        setState('rejected', {reason: header.reason})
        return current.destroy()
      case 'revoked':
        fatal = true
        setState('rejected', {reason: 'device-revoked'})
        return current.destroy()
      case 'ping': return send({t: 'pong', at: now()})
      case 'pong': return
      case 'invoke': return invoke(header)
      case 'migrated': return migrated(header)
    }
  }

  function hello(current, challenge) {
    const nonce = randomBytes(32)
    try {
      send({
        t: 'hello', supportedMajors: [MAJOR], minor: MINOR,
        // 名字和版本号按协议上限截断：超长只会被服务端判成坏帧，然后无休止地重连。
        device: {deviceId, name: String(device.name ?? '').slice(0, DEFAULT_LIMITS.maxNameChars), platform: device.platform, appVersion: String(device.appVersion ?? '').slice(0, 64)},
        key: key.toString('base64url'), nonce: nonce.toString('base64url'),
        sig: signAuth(device.privateKey, challenge.serverNonce, nonce, key),
        capabilities: offered, credentials: typeof migrate === 'function',
      })
    } catch (error) {
      log({event: 'hello-failed', code: codeOf(error, error?.name ?? 'error')})
      current.destroy()
    }
  }

  function invoke(header) {
    const {id} = header
    if (inflight.has(id)) return
    if (header.replayed === true) {
      const cached = results.get(id)
      if (cached !== undefined) return send(cached)
      // 既没有缓存也没有在算：多半是应用重启过，这个调用在断线时丢了结果。有副作用的能力不能盲跑。
      return send(resultFrame(id, failed('invoke-lost', '这个调用在断线时丢了结果')))
    }
    inflight.add(id)
    void run(header).then(outcome => {
      inflight.delete(id)
      const frame = resultFrame(id, outcome)
      remember(id, frame)
      send(frame)
    })
  }

  async function run({capability, params, confirm: requested}) {
    const handler = handlers?.[capability]
    if (typeof handler !== 'function') return failed('not-supported', '这台设备没有提供这个能力')
    let policy
    try {
      const required = confirmPolicy(capability, params)
      policy = CONFIRM_RANK[requested] >= CONFIRM_RANK[required] ? requested : required
    }
    catch (error) { return failed(codeOf(error, 'invalid-params'), messageOf(error, '参数无效')) }
    // 批准通过返回 null，否则返回要发回去的失败结果。
    const denied = await approve(capability, params, policy)
    if (denied !== null) return denied
    let result
    try { result = await handler(validateCapabilityParams(capability, params)) }
    catch (error) { return failed(codeOf(error, 'capability-failed'), messageOf(error, '能力执行失败')) }
    try { return {ok: true, result: validateCapabilityResult(capability, result)} }
    catch { return failed('invalid-result', '这个能力返回的结果不符合协议') }
  }

  // 弹一次确认框：用户点了确认返回 null，否则返回失败结果。
  async function ask(capability, params) {
    if (typeof confirm !== 'function') return failed('confirm-unavailable', '这台设备不能弹出确认框')
    const [title, detail] = CONFIRM_PROMPTS[`${capability}:${params?.op}`] ?? [`允许 Runtime 使用${CAPABILITY_LABELS[capability] ?? capability}？`, '这是词元工坊 Runtime 经连接器发来的请求。']
    try { return (await confirm({kind: 'connector-capability', title, detail})) === true ? null : failed('user-declined', '用户拒绝了这次调用') }
    catch (error) { return failed(codeOf(error, 'confirm-failed'), messageOf(error, '确认框出错')) }
  }

  function approve(capability, params, policy) {
    if (policy === 'none' || (policy === 'first-use' && confirmed.has(capability))) return null
    if (policy === 'always') return ask(capability, params)
    let flight = firstUse.get(capability)
    if (flight === undefined) {
      flight = ask(capability, params).then(denied => { if (denied === null) confirmed.add(capability); return denied })
      firstUse.set(capability, flight)
      void flight.finally(() => { if (firstUse.get(capability) === flight) firstUse.delete(capability) })
    }
    return flight
  }

  function migrated(header) {
    const pending = migrations.get(header.id)
    if (pending === undefined) return
    migrations.delete(header.id)
    clearTimeout(pending.timeout)
    pending.resolve(header.ok ? {ok: true, outcome: String(header.outcome ?? 'unknown')} : {ok: false, outcome: header.error?.code ?? 'failed'})
  }

  /** 把凭据包交给 Runtime（kind 目前只有 'oidc'）。bundle 不给就向 migrate 依赖要。 */
  async function migrateRequest(kind, bundle) {
    if (state !== 'ready') throw coded('not-ready', '连接器还没有连上 Runtime')
    if (!credentials) throw coded('credentials-not-granted', 'Runtime 没有接受凭据迁移')
    if (!CREDENTIAL_KINDS.includes(kind)) throw coded('invalid-params', '不认识的凭据种类')
    if (typeof confirm !== 'function') throw coded('confirm-unavailable', '这台设备不能弹出确认框')
    if (await confirm({kind: 'connector-migrate', title: '把学校登录迁移到 Runtime', detail: '迁移后，这台电脑上的学校登录会话会复制到词元工坊 Runtime，由它代替这台电脑访问学校服务。'}) !== true) {
      throw coded('user-declined', '用户拒绝了迁移')
    }
    const payload = bundle ?? (typeof migrate === 'function' ? await migrate(kind) : undefined)
    if (payload === undefined) throw coded('not-supported', '这台设备不能导出凭据')
    const frame = {t: 'migrate', id: nextMigrateId++, kind, bundle: payload}
    try { validateClientFrame(frame, {phase: 'ready'}) }
    catch (error) { throw coded(codeOf(error, 'invalid-params'), messageOf(error, '凭据包无效')) }
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        migrations.delete(frame.id)
        reject(coded('migrate-timeout', 'Runtime 在 60 秒内没有答复'))
      }, MIGRATE_TIMEOUT_MS)
      timeout.unref?.()
      migrations.set(frame.id, {resolve, reject, timeout})
      if (!send(frame)) {
        migrations.delete(frame.id)
        clearTimeout(timeout)
        reject(coded('connector-disconnected', 'Runtime 连接已断开'))
      }
    })
  }

  function close() {
    if (stopped) return
    stopped = true
    if (timer !== null) { clearTimeout(timer); timer = null }
    settleMigrations('closed', '连接器已关闭')
    socket?.destroy()
    socket = null
    setState('closed')
  }

  open()
  return {status, migrate: migrateRequest, close}
}
