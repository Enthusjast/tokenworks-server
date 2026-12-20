// Connector 调用中枢：登记与配对、能力授予、invoke 的发与收、凭据迁移的闸门。
//
// 规则：
// 1. 审计只写设备号、能力、调用方标识、结局与耗时——params、result、凭据 bundle 永远不进审计；
// 2. invoke 的 id 按设备计数，重连后接着往下数，不会撞上还没结算的调用；
// 3. 设备掉线后调用保留 resumeWindowMs：窗口内重连就带 replayed 重发，超时以 connector-disconnected 失败；
// 4. 存储（devices）由外部注入，这里不碰磁盘，也不碰套接字：session 只暴露 send/close。
import {
  CAPABILITIES, CONFIRM_POLICIES, CREDENTIAL_KINDS, DEFAULT_LIMITS, MAJOR, ProtocolError,
  confirmPolicy, deviceIdOf, invokeFrame, pairingCode, validateCapabilityParams, validateCapabilityResult,
  validateClientFrame, verifyAuth,
} from '../connector-protocol.mjs'
import { redact } from '../redact.mjs'

/** 这些码换一台设备、重连或重试就有可能成功。 */
const RETRYABLE = new Set(['connector-unavailable', 'invoke-timeout', 'connector-disconnected', 'connector-stopped'])
const NONCE_BYTES = 32
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/

export class ConnectorError extends Error {
  constructor(code, message, { retryable = RETRYABLE.has(code), details } = {}) {
    super(message)
    this.name = 'ConnectorError'
    this.code = code
    this.retryable = retryable === true
    if (details !== undefined) this.details = details
  }
}

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** ProtocolError → ConnectorError：调用方只看得懂中枢的错误码。 */
function toParamError(error) {
  if (error instanceof ConnectorError) return error
  if (error instanceof ProtocolError) {
    return new ConnectorError(error.code === 'not-supported' ? 'not-supported' : 'invalid-params', error.message)
  }
  return new ConnectorError('invalid-params', error?.message ?? String(error))
}

function readNonce(value) {
  if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value)
    return bytes.length === NONCE_BYTES ? bytes : null
  }
  if (typeof value === 'string' && BASE64URL.test(value)) {
    const bytes = Buffer.from(value, 'base64url')
    return bytes.length === NONCE_BYTES ? bytes : null
  }
  return null
}

/** caller 只留 sessionId / runId 两个字符串键：别的东西不能顺着调用方标识混进审计。 */
function normalizeCaller(caller) {
  if (caller === null || caller === undefined) return null
  if (!isPlainObject(caller)) throw new ConnectorError('invalid-params', 'caller 必须是对象或 null')
  const out = {}
  for (const key of ['sessionId', 'runId']) {
    const value = caller[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.length > DEFAULT_LIMITS.maxCallerChars) {
      throw new ConnectorError('invalid-params', `caller.${key} 必须是不超过 ${DEFAULT_LIMITS.maxCallerChars} 个字符的字符串`)
    }
    out[key] = value
  }
  return out
}

/**
 * @param {object} options
 * @param {object} options.layout 路径布局（只用来在日志里指明套接字）
 * @param {object} options.store 设备库（createDeviceStore 的返回值）
 * @param {{write: (event: string, fields: object) => void}} options.audit 审计；不写 params / result / bundle
 * @param {object} [options.config] connector 配置段
 * @param {(device: object, payload: {kind: string, bundle: object}) => Promise<{ok: boolean, outcome?: unknown}>} [options.credentialsSink]
 */
export function createHub({ layout, store, audit, config = {}, credentialsSink = null, now = () => Date.now(), log = () => {} } = {}) {
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
  const limits = {
    maxDevices: positive(config.maxDevices, DEFAULT_LIMITS.maxDevices),
    resumeWindowMs: positive(config.resumeWindowMs, DEFAULT_LIMITS.resumeWindowMs),
    defaultTimeoutMs: positive(config.defaultTimeoutMs, DEFAULT_LIMITS.defaultTimeoutMs),
    maxTimeoutMs: positive(config.maxTimeoutMs, DEFAULT_LIMITS.maxTimeoutMs),
    enrollTimeoutMs: positive(config.enrollTimeoutMs, DEFAULT_LIMITS.enrollTimeoutMs),
  }
  const allowSecureStorage = config.allowSecureStorage === true
  const allowCredentials = config.allowCredentials === true
  // 服务端允许的能力：secureStorage 默认不开（它能把主人的凭据搬来搬去）。
  const serverAllowed = CAPABILITIES.filter(capability => capability !== 'secureStorage' || allowSecureStorage)
  const write = typeof audit?.write === 'function' ? (event, fields) => audit.write(event, fields) : () => {}
  const note = message => log(redact(String(message)))

  /** deviceId → { session, capabilities, credentials, attachedAt, seq } */
  const sessions = new Map()
  /** deviceId → Map(id → invocation) */
  const pending = new Map()
  /** deviceId → 下一个 invoke id（重连不清零）。 */
  const nextIds = new Map()
  /** index → 待主人确认的登记。 */
  const enrollments = new Map()
  let attachSeq = 0
  let enrollmentSeq = 0

  const later = (ms, run) => {
    const timer = setTimeout(run, ms)
    timer.unref?.()
    return timer
  }

  function closeSession(session, reason) {
    try { session?.close?.(reason) }
    catch (error) { note(`关闭连接失败：${error?.message ?? error}`) }
  }

  function writeInvoke({ deviceId, id, capability, caller, confirm, error = null, startedAt }) {
    write('connector.invoke', {
      // 设备号不是字符串就不写：调用方传进来的怪东西不能顺着这一栏进审计。
      deviceId: typeof deviceId === 'string' ? deviceId : null,
      id: id ?? null,
      // 能力名不是字符串就不写：调用方传进来的怪东西不能顺着这一栏进审计。
      capability: typeof capability === 'string' ? capability : null,
      caller: caller ?? null,
      confirm: confirm ?? null,
      outcome: error === null ? 'ok' : 'error',
      ...(error === null ? {} : { errorCode: typeof error.code === 'string' ? error.code : 'failed' }),
      durationMs: Math.max(0, now() - startedAt),
    })
  }

  /** 结算一个调用：清定时器、出审计、resolve/reject。已结算的再进来就是 no-op。 */
  function finish(invocation, { result, error } = {}) {
    if (invocation.settled) return false
    invocation.settled = true
    const open = pending.get(invocation.deviceId)
    if (open !== undefined) {
      open.delete(invocation.id)
      if (open.size === 0) pending.delete(invocation.deviceId)
    }
    if (invocation.timeoutTimer !== null) { clearTimeout(invocation.timeoutTimer); invocation.timeoutTimer = null }
    if (invocation.resumeTimer !== null) { clearTimeout(invocation.resumeTimer); invocation.resumeTimer = null }
    writeInvoke({
      deviceId: invocation.deviceId, id: invocation.id, capability: invocation.capability,
      caller: invocation.caller, confirm: invocation.confirm, error: error ?? null, startedAt: invocation.startedAt,
    })
    if (error === undefined || error === null) invocation.resolve(result)
    else invocation.reject(error)
    return true
  }

  function rejected(reason, message, details) {
    note(`connector 登记被拒：${reason}（${message}）`)
    return { status: 'rejected', reason, ...(details === undefined ? {} : { details }) }
  }

  // ───────────────────────────── 登记 ─────────────────────────────

  function clearEnrollment(index) {
    const record = enrollments.get(index)
    if (record === undefined) return undefined
    enrollments.delete(index)
    if (record.timer !== null) { clearTimeout(record.timer); record.timer = null }
    return record
  }

  function expireEnrollment(index) {
    const record = clearEnrollment(index)
    if (record === undefined) return
    write('connector.enrollment-timeout', { deviceId: record.deviceId, index })
    store.recordEnrollFailure()
    closeSession(record.session, 'enroll-timeout')
  }

  /**
   * 握手完成后登记一台设备。hello 由调用方补上它发 challenge 时的 serverNonce。
   * @returns {{status:'ready', granted: string[], credentials: boolean}
   *   | {status:'pending', index: number, pairingCode: string, expiresAt: number}
   *   | {status:'rejected', reason: string, details?: object}}
   */
  function enroll(session, hello) {
    const serverNonce = readNonce(hello?.serverNonce)
    if (serverNonce === null) return rejected('bad-hello', 'challenge 的 serverNonce 不对')
    // 先验签：签名不过的连接不配走到任何别的分支。
    if (!verifyAuth(hello?.key, hello?.sig, serverNonce, hello?.nonce)) return rejected('bad-signature', '签名校验失败')
    try { validateClientFrame(hello, { phase: 'pre-hello' }) }
    catch (error) {
      if (!(error instanceof ProtocolError)) throw error
      return rejected(error.code, error.message)
    }

    const deviceId = deviceIdOf(hello.key)
    if (!hello.supportedMajors.includes(MAJOR)) {
      return rejected('version-unsupported', '客户端不支持这个主版本', { hostMajors: [MAJOR], upgrade: 'client' })
    }

    const known = store.get(deviceId)
    if (known !== null) {
      if (known.revokedAt !== null) return rejected('device-revoked', '这台设备已被吊销')
      const granted = known.capabilities
        .filter(capability => hello.capabilities.includes(capability) && serverAllowed.includes(capability))
      const credentials = allowCredentials && hello.credentials === true && known.capabilities.includes('credentials')
      store.touch(deviceId, now())
      session.deviceId = deviceId
      session.capabilities = granted
      session.credentials = credentials
      attach(session)
      write('connector.connected', { deviceId, name: known.name, capabilities: granted })
      return { status: 'ready', granted, credentials }
    }

    if (store.enrollBlocked()) {
      return rejected('enroll-blocked', '登记暂时关闭', { until: store.enrollBlockedUntil?.() ?? null })
    }
    if (store.list().filter(device => device.revokedAt === null).length >= limits.maxDevices) {
      return rejected('device-limit', '设备数已满', { maxDevices: limits.maxDevices })
    }

    // 同一台设备重复来登记：旧的那条等待连接先关掉，只留最新的。
    for (const [index, record] of [...enrollments]) {
      if (record.deviceId === deviceId) {
        clearEnrollment(index)
        closeSession(record.session, 'enroll-replaced')
      }
    }

    const createdAt = now()
    const index = ++enrollmentSeq
    const record = {
      index,
      deviceId,
      key: hello.key,
      name: hello.device.name,
      platform: hello.device.platform,
      appVersion: hello.device.appVersion,
      offered: [...hello.capabilities],
      pairingCode: pairingCode(serverNonce, hello.key),
      createdAt,
      expiresAt: createdAt + limits.enrollTimeoutMs,
      session,
      timer: null,
    }
    record.timer = later(limits.enrollTimeoutMs, () => expireEnrollment(index))
    enrollments.set(index, record)
    write('connector.enrollment-requested', { deviceId, name: record.name, platform: record.platform })
    return { status: 'pending', index, pairingCode: record.pairingCode, expiresAt: record.expiresAt }
  }

  /** 待主人确认的登记（不含等待中的连接）。 */
  function listPending() {
    return [...enrollments.values()]
      .sort((left, right) => left.index - right.index)
      .map(({ index, deviceId, name, platform, appVersion, offered, pairingCode: code, createdAt, expiresAt }) => (
        { index, deviceId, name, platform, appVersion, offered, pairingCode: code, createdAt, expiresAt }
      ))
  }

  /** 主人确认：登记入库、把等待中的连接接上。 */
  function confirmEnrollment(index, { capabilities } = {}) {
    const record = clearEnrollment(index)
    if (record === undefined) throw new ConnectorError('no-such-enrollment', `没有第 ${index} 条待确认的登记`)
    const wanted = Array.isArray(capabilities) ? capabilities : serverAllowed
    const grants = [...new Set(wanted.filter(capability => typeof capability === 'string'
      && (serverAllowed.includes(capability) || (capability === 'credentials' && allowCredentials))))]
    let device
    try {
      device = store.add({
        deviceId: record.deviceId,
        key: record.key,
        name: record.name,
        platform: record.platform,
        appVersion: record.appVersion,
        capabilities: grants,
      })
    } catch (error) {
      if (error?.code === 'device-limit') throw new ConnectorError('device-limit', error.message, { details: error.details })
      if (error?.code === 'device-exists') throw new ConnectorError('device-exists', error.message, { details: error.details })
      throw error
    }
    write('connector.enrolled', { deviceId: device.deviceId, name: device.name, platform: device.platform, capabilities: grants })
    store.clearEnrollBlock()
    record.session.deviceId = device.deviceId
    record.session.capabilities = grants.filter(capability => capability !== 'credentials')
    record.session.credentials = grants.includes('credentials')
    attach(record.session)
    return device
  }

  /** 主人拒绝：记一次失败，关掉等待中的连接。 */
  function cancelEnrollment(index) {
    const record = clearEnrollment(index)
    if (record === undefined) throw new ConnectorError('no-such-enrollment', `没有第 ${index} 条待确认的登记`)
    write('connector.enrollment-declined', { deviceId: record.deviceId, index })
    store.recordEnrollFailure()
    closeSession(record.session, 'enroll-declined')
    return true
  }

  // ───────────────────────────── 连接 ─────────────────────────────

  /**
   * 接上一台设备的连接；这台设备还没结算的调用全部带 replayed 重发一遍。
   * @param {{deviceId: string, capabilities: string[], send: (header: object) => boolean|void, close: (reason: string) => void}} session
   */
  function attach(session) {
    const deviceId = session?.deviceId
    if (typeof deviceId !== 'string' || deviceId.length === 0) throw new ConnectorError('invalid-params', 'session 缺 deviceId')
    const previous = sessions.get(deviceId)
    if (previous !== undefined && previous.session !== session) {
      // 一台设备只认一条连接：旧的那条作废。
      sessions.delete(deviceId)
      write('connector.disconnected', { deviceId, reason: 'replaced' })
      closeSession(previous.session, 'replaced')
    }
    sessions.set(deviceId, {
      session,
      capabilities: Array.isArray(session.capabilities) ? [...session.capabilities] : [],
      credentials: session.credentials === true,
      attachedAt: now(),
      seq: ++attachSeq,
    })
    const open = pending.get(deviceId)
    if (open === undefined) return
    for (const invocation of open.values()) {
      if (invocation.resumeTimer !== null) { clearTimeout(invocation.resumeTimer); invocation.resumeTimer = null }
      try { session.send({ ...invocation.frame, replayed: true }) }
      catch (error) { note(`重发调用 ${invocation.id} 失败：${error?.message ?? error}`) }
    }
  }

  /** 连接断了：没结算的调用进重连窗口，窗口内没人回来就按 connector-disconnected 失败。 */
  function detach(session) {
    const deviceId = session?.deviceId
    const record = typeof deviceId === 'string' ? sessions.get(deviceId) : undefined
    // 已经被新连接顶掉的旧 session 再来 detach：什么都不做，别把新连接摘了。
    if (record === undefined || record.session !== session) return false
    sessions.delete(deviceId)
    write('connector.disconnected', { deviceId })
    const open = pending.get(deviceId)
    if (open === undefined) return true
    for (const invocation of open.values()) {
      if (invocation.resumeTimer !== null) continue
      invocation.resumeTimer = later(limits.resumeWindowMs, () => {
        invocation.resumeTimer = null
        finish(invocation, { error: new ConnectorError('connector-disconnected', '设备在重连窗口内没有回来') })
      })
    }
    return true
  }

  // ───────────────────────────── 调用 ─────────────────────────────

  /** @returns {{id: string, record: object}} 最近接上、且被授予了这个能力的设备。 */
  function pickDevice(capability, deviceId) {
    if (deviceId !== null) {
      const record = sessions.get(deviceId)
      if (record === undefined) throw new ConnectorError('connector-unavailable', `设备 ${deviceId} 没有连着`)
      if (!record.capabilities.includes(capability)) {
        throw new ConnectorError('capability-not-granted', `设备 ${deviceId} 没有被授予 ${capability}`)
      }
      return { id: deviceId, record }
    }
    let chosen = null
    for (const [id, record] of sessions) {
      if (!record.capabilities.includes(capability)) continue
      if (chosen === null || record.seq > chosen.record.seq) chosen = { id, record }
    }
    if (chosen === null) throw new ConnectorError('connector-unavailable', '没有连着能提供这个能力的设备')
    return chosen
  }

  /**
   * 向设备要一次能力。
   * @param {string} capability
   * @param {object} params
   * @param {{deviceId?: string|null, caller?: object|null, timeoutMs?: number, confirm?: string}} [options]
   * @returns {Promise<object>} 设备返回的结果（已按能力表归一化）
   */
  async function invoke(capability, params, options = {}) {
    const { deviceId = null, caller = null, timeoutMs, confirm } = options ?? {}
    const startedAt = now()
    let auditCaller = null
    const refuse = error => {
      writeInvoke({ deviceId, id: null, capability, caller: auditCaller, confirm: null, error, startedAt })
      throw error
    }

    let normalized
    try { normalized = validateCapabilityParams(capability, params) }
    catch (error) { refuse(toParamError(error)) }

    try { auditCaller = normalizeCaller(caller) }
    catch (error) { refuse(error) }

    let picked
    try { picked = pickDevice(capability, deviceId) }
    catch (error) { refuse(error) }
    const record = picked.record

    const policy = confirmPolicy(capability, normalized)
    let resolvedConfirm = policy
    if (confirm !== undefined && confirm !== null) {
      if (!CONFIRM_POLICIES.includes(confirm)) {
        refuse(new ConnectorError('invalid-params', `confirm 只能是 ${CONFIRM_POLICIES.join('、')}`))
      }
      // 只许更严：把「always」降成「none」等于绕过设备上的确认。
      if (CONFIRM_POLICIES.indexOf(confirm) < CONFIRM_POLICIES.indexOf(policy)) {
        refuse(new ConnectorError('invalid-params', `confirm 不能比默认的 ${policy} 宽松`))
      }
      resolvedConfirm = confirm
    }

    const timeout = Math.min(
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : limits.defaultTimeoutMs,
      limits.maxTimeoutMs,
    )
    const chosenId = picked.id
    const id = (nextIds.get(chosenId) ?? 0) + 1
    nextIds.set(chosenId, id)
    const frame = invokeFrame({
      id, capability, params: normalized, caller: auditCaller, timeoutMs: timeout, confirm: resolvedConfirm,
    })

    const invocation = {
      id, deviceId: chosenId, capability, caller: auditCaller, confirm: resolvedConfirm,
      frame, startedAt, settled: false, timeoutTimer: null, resumeTimer: null, resolve: null, reject: null,
    }
    const settled = new Promise((resolve, reject) => { invocation.resolve = resolve; invocation.reject = reject })
    let open = pending.get(chosenId)
    if (open === undefined) { open = new Map(); pending.set(chosenId, open) }
    open.set(id, invocation)
    invocation.timeoutTimer = later(timeout, () => {
      invocation.timeoutTimer = null
      finish(invocation, { error: new ConnectorError('invoke-timeout', `设备没有在 ${timeout} 毫秒内回答`, { details: { timeoutMs: timeout } }) })
    })

    try {
      if (record.session.send(frame) === false) {
        finish(invocation, { error: new ConnectorError('connector-unavailable', '设备连接已经不可写') })
      }
    } catch (error) {
      finish(invocation, { error: new ConnectorError('connector-unavailable', `发送失败：${error?.message ?? error}`) })
    }
    return await settled
  }

  /**
   * 设备交回一个结果。id 不认识、已经结算过都当没发生（迟到或重复的 result 不能改写结局）。
   * @returns {boolean} 是否真的结算了一个调用
   */
  function settle(deviceId, id, outcome) {
    const invocation = pending.get(deviceId)?.get(id)
    if (invocation === undefined || invocation.settled) return false
    if (outcome?.ok === true) {
      let result
      try { result = validateCapabilityResult(invocation.capability, outcome.result) }
      catch (error) {
        return finish(invocation, { error: new ConnectorError('invalid-params', `设备返回的结果不合法：${error?.message ?? error}`) })
      }
      return finish(invocation, { result })
    }
    const body = outcome?.error
    if (!isPlainObject(body) || typeof body.code !== 'string' || body.code.length === 0) {
      return finish(invocation, { error: new ConnectorError('invalid-params', '设备返回的错误体不合法') })
    }
    return finish(invocation, {
      error: new ConnectorError(body.code, String(body.message ?? body.code), {
        retryable: body.retryable === true,
        ...(isPlainObject(body.details) ? { details: body.details } : {}),
      }),
    })
  }

  // ───────────────────────────── 主人操作 ─────────────────────────────

  /** 全部登记过的设备（含已吊销的）。 */
  function devices() {
    return store.list()
  }

  /** 现在连着的设备，按接上的先后。 */
  function connected() {
    return [...sessions.entries()]
      .sort((left, right) => left[1].seq - right[1].seq)
      .map(([deviceId, record]) => ({
        deviceId,
        name: store.get(deviceId)?.name ?? null,
        capabilities: [...record.capabilities],
        credentials: record.credentials,
        attachedAt: record.attachedAt,
      }))
  }

  /** 吊销：通知在线连接、关掉它、让没结算的调用以 device-revoked 失败。 */
  function revoke(deviceId) {
    let device
    try { device = store.revoke(deviceId, now()) }
    catch (error) {
      if (error?.code === 'no-such-device') throw new ConnectorError('no-such-device', error.message)
      throw error
    }
    const record = sessions.get(deviceId)
    if (record !== undefined) {
      sessions.delete(deviceId)
      try { record.session.send({ t: 'revoked', reason: 'revoked-by-owner' }) }
      catch (error) { note(`通知吊销失败：${error?.message ?? error}`) }
      closeSession(record.session, 'revoked')
    }
    const open = pending.get(deviceId)
    if (open !== undefined) {
      for (const invocation of [...open.values()]) {
        finish(invocation, { error: new ConnectorError('device-revoked', '设备已被吊销') })
      }
    }
    write('connector.revoked', { deviceId })
    return device
  }

  /** 改授权：只落盘，线上连接保留它握手时谈好的那一份，重连才生效。 */
  function grant(deviceId, capabilities) {
    const list = Array.isArray(capabilities)
      ? capabilities.filter(capability => typeof capability === 'string'
        && (serverAllowed.includes(capability) || (capability === 'credentials' && allowCredentials)))
      : []
    try { return store.grant(deviceId, [...new Set(list)]) }
    catch (error) {
      if (error?.code === 'no-such-device') throw new ConnectorError('no-such-device', error.message)
      throw error
    }
  }

  /**
   * 设备把凭据搬过来。四道闸门：配置开、设备被授予 credentials、设备在线、有接收端。
   * 闸门不过抛 ConnectorError；接收端自己抛错则按 {ok:false, outcome: 错误码} 返回。
   * @returns {Promise<{ok: boolean, outcome?: unknown}>}
   */
  async function migrate(deviceId, { kind, bundle } = {}) {
    if (!CREDENTIAL_KINDS.includes(kind)) throw new ConnectorError('not-supported', `不认识的凭据类型：${kind}`)
    if (!isPlainObject(bundle)) throw new ConnectorError('invalid-params', 'bundle 必须是对象')
    let bytes
    try { bytes = Buffer.byteLength(JSON.stringify(bundle), 'utf8') }
    catch { throw new ConnectorError('invalid-params', 'bundle 不是可序列化的 JSON') }
    if (bytes > DEFAULT_LIMITS.maxCredentialBytes) {
      throw new ConnectorError('invalid-params', `bundle 超过 ${DEFAULT_LIMITS.maxCredentialBytes} 字节`, { details: { bytes } })
    }
    if (!allowCredentials) throw new ConnectorError('capability-not-granted', '凭据迁移没有打开')
    const device = store.get(deviceId)
    if (device === null) throw new ConnectorError('no-such-device', `没有这台设备：${deviceId}`)
    if (!device.capabilities.includes('credentials')) {
      throw new ConnectorError('capability-not-granted', '这台设备没有凭据迁移的授权')
    }
    if (!sessions.has(deviceId)) throw new ConnectorError('connector-unavailable', `设备 ${deviceId} 没有连着`)
    if (typeof credentialsSink !== 'function') throw new ConnectorError('not-supported', '这个 Runtime 没有接凭据迁移')

    try {
      const result = await credentialsSink(device, { kind, bundle })
      const ok = result?.ok === true
      const outcome = typeof result?.outcome === 'string' ? result.outcome : (ok ? 'ok' : 'error')
      write('connector.credentials-migrated', { deviceId, kind, ok, outcome })
      return { ok, outcome: result?.outcome }
    } catch (error) {
      const code = typeof error?.code === 'string' && error.code.length > 0 ? error.code : 'failed'
      write('connector.credentials-migrated', { deviceId, kind, ok: false, outcome: code })
      return { ok: false, outcome: code }
    }
  }

  /** 停：所有没结算的调用以 connector-stopped 失败，定时器全清，连接全关。 */
  function stop() {
    for (const [index, record] of [...enrollments]) {
      clearEnrollment(index)
      closeSession(record.session, 'stopped')
    }
    for (const open of [...pending.values()]) {
      for (const invocation of [...open.values()]) {
        finish(invocation, { error: new ConnectorError('connector-stopped', 'Connector 已停止') })
      }
    }
    pending.clear()
    for (const [deviceId, record] of [...sessions]) {
      sessions.delete(deviceId)
      closeSession(record.session, 'stopped')
    }
    sessions.clear()
    note(`connector 已停止（${layout?.connectorSocket ?? '未知套接字'}）`)
  }

  return {
    attach,
    detach,
    invoke,
    settle,
    enroll,
    listPending,
    confirmEnrollment,
    cancelEnrollment,
    devices,
    connected,
    revoke,
    grant,
    migrate,
    stop,
    /** 这台设备还在等结果的调用编号（ready 帧的 pending 用），按编号升序。 */
    pendingFor(deviceId) {
      return [...(pending.get(deviceId)?.keys() ?? [])].sort((left, right) => left - right)
    },
  }
}
