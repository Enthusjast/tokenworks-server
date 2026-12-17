// 手机远程的主体（MOBILE-BRIDGE.md §9、§10）：开关、电脑身份和凭据、中继连接和重连、信任新手机、移除、换账号、推送。
// 和 DSH 有关的都在 CompanionHost 和 dsh/ 下；这里只管「谁能连、怎么连」。
import { sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { CompanionSession } from './companion-session.js'
import { HOST_CREDENTIAL_TYP, Jwks, TICKET_TYP, verifyJwt } from './jwt.js'
import { RelayControl, unregisterHost } from './relay-control.js'
import { SecureConnection } from './secure-connection.js'
import { DeviceStore, HostIdentity, SecretStoreUnavailable, StateStore } from './store.js'
import { CHANNEL_VERSION, RELAY_PROTOCOL, backoff, codePoints, delay, httpUrl } from './util.js'

const ENROLL_TIMEOUT_MS = 2 * 60_000
const ENROLL_BLOCK_MS = 60 * 60_000
const RENEW_BEFORE_MS = 3 * 24 * 60 * 60_000
const MAX_DEVICES = 5
/** relay.md §10：4401 换新票据再连，连续 3 次后停下，提示重新登录。 */
const MAX_AUTH_FAILURES = 3
/** 登记后连了这么久才被 4401 关掉，算新一轮的第一次，而不是接着上一轮数。 */
const AUTH_STABLE_MS = 60_000

/** 电脑上发起的一轮跑了这么久才在结束时叫醒手机（push.md §7，负责人 2026-12-10；2 分钟是建议值）。 */
export const DESKTOP_TURN_DONE_AFTER_MS = 2 * 60 * 1000

export function hostProofMessage(hostId, channelPublicKey, name) {
  return Buffer.concat([
    Buffer.from(`${RELAY_PROTOCOL} host-credential`, 'utf8'), Buffer.from([0]), Buffer.from(hostId, 'ascii'), Buffer.from([0]),
    Buffer.from(channelPublicKey, 'ascii'), Buffer.from([0]), Buffer.from(name, 'utf8'),
  ])
}

/** §9.7：默认名取系统计算机名，去掉 .local 这类后缀，最多 64 个码点，不含控制字符。 */
export function defaultHostName(hostname = os.hostname()) {
  const cleaned = String(hostname ?? '').replace(/\.(local|lan|home|localdomain)$/i, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
  return [...(cleaned || '我的电脑')].slice(0, 64).join('')
}

export function validHostName(name) {
  return typeof name === 'string' && name.trim().length > 0 && codePoints(name) <= 64 && !/[\u0000-\u001f\u007f-\u009f]/.test(name)
}

export class RemoteService extends EventEmitter {
  #options
  #control
  #connections = new Set()
  #loop
  #stopping
  #jwks
  #remote
  #credential
  #pendingEnrollment
  #wakeSent = new Set()
  /** 退出学校登录或登录状态未知：只暂停，不重置（§9.6，负责人 2026-11-28 定）。 */
  #paused = false
  #phoneTurns = new Map()
  #turnStarts = new Map()
  status = { state: 'disabled' }

  /**
   * @param {{dataDirectory: string, secretBox: object, issuer: import('./issuer.js').Issuer, companion: import('./companion-host.js').CompanionHost,
   *   audit: import('./records.js').AuditLog, productVersion: string, notify?: (event: object) => void, log?: Function}} options
   */
  constructor(options) {
    super()
    this.#options = options
    this.devices = new DeviceStore(options.dataDirectory)
    this.state = new StateStore(options.dataDirectory)
    this.identity = undefined
    this.account = undefined
  }

  get hostName() { return this.state.value.name ?? defaultHostName() }
  get enabled() { return this.state.value.enabled === true }
  get log() { return this.#options.log }

  /** 远程控制方式不是手机 App 时不连中继（§16）。 */
  #mayConnect() { return this.#options.mayConnect?.() !== false }

  async load() {
    await this.state.load()
    await this.devices.load()
    if (this.#paused) return
    if (this.enabled && this.#mayConnect()) this.#start()
  }

  #setStatus(status) {
    this.status = { ...status, at: Date.now() }
    this.emit('status', this.status)
  }

  // ---- 开关 ----

  async setEnabled(enabled) {
    if (enabled) {
      if (!this.#mayConnect()) throw Object.assign(new Error('remote control is set to another channel'), { code: 'other-channel' })
      const box = await this.#options.secretBox.status()
      if (!box.available) {
        this.#setStatus({ state: 'unavailable', reason: box.reason })
        throw Object.assign(new Error(box.reason), { code: box.reason })
      }
      await this.state.set({ enabled: true, name: this.state.value.name ?? defaultHostName() })
      await this.#options.audit.write('remote-on', {})
      if (this.#paused) this.#setStatus({ state: 'paused', reason: 'signed-out' })
      else this.#start()
    } else {
      if (!this.enabled && !this.#loop) { this.#setStatus({ state: 'disabled' }); return }
      await this.state.set({ enabled: false })
      await this.#options.audit.write('remote-off', { hostId: this.identity?.hostId })
      await this.#stop('shutdown')
      // 挂着的审批和提问不再等手机（ApprovalBroker.detachPhones）。
      this.emit('disabled')
      this.#setStatus({ state: 'disabled' })
    }
  }

  #start() {
    if (this.#loop) return
    this.#stopping = new AbortController()
    const signal = this.#stopping.signal
    this.#loop = this.#run(signal).finally(() => { this.#loop = undefined })
  }

  async #stop(reason, { wait = true } = {}) {
    this.#stopping?.abort(new Error(reason))
    this.#control?.close(1000)
    this.#control = undefined
    // 先撤掉等待中的接入请求：电脑自己关连接不算手机断开，不计入连续失败（pairing.md §3.3）。
    this.#cancelPendingEnrollment()
    // 断开连接不停回合（§6.2 第 5 条）：只结束订阅、关连接。
    for (const connection of [...this.#connections]) {
      connection.companion?.endAll(reason === 'shutdown' ? 'shutdown' : 'shutdown')
      connection.close(1000)
    }
    this.#options.companion.clearAttachments?.()
    this.#wakeSent.clear()
    if (wait) await this.#loop?.catch(() => undefined)
  }

  async shutdown() { await this.#stop('shutdown') }

  // ---- 中继连接和重连（relay.md §10） ----

  async #run(signal) {
    let attempt = 0
    let authFailures = 0
    while (!signal.aborted) {
      let registeredAt
      try {
        this.#setStatus({ state: 'connecting' })
        await this.#prepare(signal)
        const control = new RelayControl({
          relayUrl: this.#remote.relayUrl, identity: this.identity, credential: this.#credential.token,
          client: { name: 'tokenworks', version: this.#options.productVersion },
          ticket: async () => (await this.#options.issuer.hostTicket(this.identity.hostId)).ticket,
        })
        const closed = new Promise(resolve => control.once('close', resolve))
        control.on('incoming', incoming => void this.#incoming(control, incoming))
        control.on('device-removed', deviceId => void this.removeDevice(deviceId, { by: 'relay', notifyRelay: false }).catch(error => this.log?.('warn', `remove failed: ${error.message}`)))
        const registered = await control.connect()
        registeredAt = Date.now()
        this.#control = control
        attempt = 0
        await this.#reconcile(registered.devices)
        this.#setStatus({ state: 'online', hostId: this.identity.hostId })
        const renew = this.#scheduleRenewal(control)
        if (signal.aborted) { clearTimeout(renew); control.close(1000); this.#control = undefined; return }
        let onStop
        const stopped = new Promise(resolve => {
          onStop = () => resolve('stopped')
          signal.addEventListener('abort', onStop, { once: true })
        })
        let code
        try { code = await Promise.race([closed, stopped]) }
        finally { signal.removeEventListener('abort', onStop); clearTimeout(renew) }
        this.#control = undefined
        if (signal.aborted) return
        if (code === 4403) {
          // 别的账号或停用：不自动重试（relay.md §10）。
          this.#setStatus({ state: 'blocked', reason: 'relay-refused' })
          return
        }
        if (code === 4409) { this.#setStatus({ state: 'replaced' }); return }
        // 4401 和登记时被拒一样处理：下面数次数、退避（relay.md §10）。
        if (code === 4401) throw Object.assign(new Error('relay closed the connection (4401)'), { closeCode: 4401 })
        authFailures = 0
        if (code === 1000) continue
      } catch (error) {
        if (signal.aborted) return
        const code = error?.code ?? error?.closeCode
        if (error?.closeCode === 4401 && code !== 'host-limit') {
          // relay.md §10：票据或电脑凭据不被认，换新的再连（票据每次连接都新取，凭据也丢掉重新申请），
          // 中间照常退避；连续 3 次就停下，设置页显示「需要登录」。重新登录或关掉开关再打开会重新开始。
          authFailures = registeredAt !== undefined && Date.now() - registeredAt >= AUTH_STABLE_MS ? 1 : authFailures + 1
          this.#credential = undefined
          this.log?.('info', `relay refused the credentials (4401), ${authFailures} in a row`)
          if (authFailures >= MAX_AUTH_FAILURES) {
            this.#setStatus({ state: 'login-required', reason: 'relay-auth' })
            return
          }
          this.#setStatus({ state: 'offline', reason: 'relay-auth' })
          try { await delay(backoff(attempt++), signal) } catch { return }
          continue
        }
        authFailures = 0
        // 换了账号：旧身份已经清掉，马上按新账号再来一次。
        if (code === 'account-switched') { attempt = 0; continue }
        // 中继拒绝登记（relay.md §10：4403 不自动重试）。名额满由机主先移除一台，再把开关关掉重开。
        // 签发方的名额满（409 host_limit）也一样停下：都要机主先移除一台（负责人 2026-11-28：不能无限重连）。
        if (code === 'host-limit') {
          const source = error?.closeCode === 4403 ? 'relay' : 'issuer'
          this.#setStatus({ state: 'host-limit', source, hosts: [] })
          this.log?.('info', `remote stopped: account host limit (${source})`)
          const hosts = await this.otherHostNames()
          if (!signal.aborted && this.status.state === 'host-limit') this.#setStatus({ state: 'host-limit', source, hosts: hosts.map(host => host.name) })
          return
        }
        if (error?.closeCode === 4403) {
          this.#setStatus({ state: 'blocked', reason: code ?? 'relay-refused' })
          return
        }
        if (code === 'login-required') { this.#setStatus({ state: 'login-required' }) }
        else if (code === 'remote-unavailable' || code === 'remote-disabled' || code === 'not-configured') { this.#setStatus({ state: 'not-available', reason: code }) }
        // 系统凭据存储暂时不可用（桌面服务比本插件晚启动、钥匙串锁着）：照常退避重试，不退出（2026-11-27 真机联调）。
        else if (error instanceof SecretStoreUnavailable || code === 'secret-store-unavailable' || code === 'desktop-services-missing') { this.#setStatus({ state: 'unavailable', reason: code }) }
        // 身份读不出来：照样退避重试（钥匙串可能只是锁着），同时设置页给出「重置远程身份」。
        else if (code === 'identity-unreadable') { this.#setStatus({ state: 'unavailable', reason: 'identity-unreadable' }) }
        else this.#setStatus({ state: 'offline', reason: String(error?.message ?? error) })
        this.log?.('info', `remote connection failed: ${error?.code ?? error?.closeCode ?? error?.message ?? error}`)
      }
      try { await delay(backoff(attempt++), signal) } catch { return }
    }
  }

  /** 取 remote 配置、身份、电脑凭据（§9.1、§9.6）。 */
  async #prepare(signal) {
    const box = await this.#options.secretBox.status()
    if (!box.available) throw Object.assign(new Error(box.reason), { code: box.reason })
    const remote = await this.#options.issuer.remote(signal)
    if (!remote) throw Object.assign(new Error('remote not configured'), { code: 'not-configured' })
    if (this.#remote?.issuer !== remote.issuer || this.#remote?.jwksUrl !== remote.jwksUrl) {
      this.#jwks = new Jwks(() => this.#options.issuer.jwks(remote.jwksUrl))
    }
    this.#remote = remote
    if (!this.identity) {
      try { this.identity = await HostIdentity.load(this.#options.dataDirectory, this.#options.secretBox) } catch (error) {
        // 读不出来时绝不自己删身份、清手机（负责人 2026-11-27 定，§9.2）：暂时不可用就重试；真读不出来就停在
        // 「读不出这台电脑的远程身份」，由用户在设置页点「重置远程身份」（resetIdentity）。
        // 唯一例外是开发用的临时密钥随进程过期：那份身份本来就不该长期存在。
        if (error?.code !== 'identity-expired') throw error
        this.log?.('info', 'development identity expired with the previous process; starting a new one')
        await this.devices.clear().catch(() => undefined)
        await HostIdentity.destroy(this.#options.dataDirectory)
      }
    }
    if (!this.identity) {
      this.identity = HostIdentity.generate()
      await this.identity.save(this.#options.dataDirectory, this.#options.secretBox)
    }
    const { account } = await this.#options.issuer.hostTicket(this.identity.hostId)
    // 只有拿到确定的账号标识才比较；拿不到就当暂时不可用，退避重试，绝不当成换账号。
    if (typeof account !== 'string' || !account) throw Object.assign(new Error('account unknown'), { code: 'account-unknown' })
    if (this.identity.account && this.identity.account !== account) {
      await this.#accountSwitched()
      throw Object.assign(new Error('account switched'), { code: 'account-switched' })
    }
    if (!this.identity.account) {
      this.identity.account = account
      await this.identity.save(this.#options.dataDirectory, this.#options.secretBox)
    }
    this.account = account
    if (!this.#credential || this.#credential.expiresAt - Date.now() < RENEW_BEFORE_MS || this.#credential.name !== this.hostName) await this.#requestCredential()
  }

  async #requestCredential() {
    const hostId = this.identity.hostId
    const channelPublicKey = this.identity.channelPublicKey.toString('base64url')
    const name = this.hostName
    const proof = sign(null, hostProofMessage(hostId, channelPublicKey, name), this.identity.signingPrivateKey).toString('base64url')
    const { credential } = await this.#options.issuer.hostCredential({ hostId, channelPublicKey, name, proof })
    const verified = await verifyJwt(credential, { jwks: this.#jwks, issuer: this.#remote.issuer, audience: this.#remote.relayUrl, typ: HOST_CREDENTIAL_TYP })
    if (verified.hostId !== hostId || verified.channelKey !== channelPublicKey || verified.name !== name || verified.sub !== this.identity.account) {
      throw new Error('issuer returned a credential for a different computer')
    }
    this.#credential = { token: credential, expiresAt: verified.exp * 1000, name }
    // 存下来：换账号时多半是刚重启、还没重新申请，注销旧电脑要用它（relay.md §4.1）。
    // 单独拿到它没有用，注销和登记都还要这台电脑的私钥签名。
    await this.state.set({ hostCredential: { hostId, token: credential, expiresAt: this.#credential.expiresAt } })
  }

  #scheduleRenewal(control) {
    const wait = Math.max(60_000, Math.min(this.#credential.expiresAt - Date.now() - RENEW_BEFORE_MS, 24 * 60 * 60_000))
    const timer = setTimeout(() => control.close(1000), wait)
    timer.unref?.()
    return timer
  }

  async #reconcile(remoteIds) {
    const remote = new Set(remoteIds)
    for (const device of this.devices.list()) {
      if (!remote.has(device.deviceId)) await this.removeDevice(device.deviceId, { by: 'relay', notifyRelay: false })
    }
  }

  // ---- 手机接入 ----

  async #incoming(control, incoming) {
    // 只接受通道 2（pairing.md §9）：版本是手机在 connect 里自己声明的，还接受 1 就等于没修核对码。
    if (incoming.channel !== CHANNEL_VERSION) return control.decline(incoming.channelId, 'channel-version')
    if (incoming.enroll) {
      if (this.#pendingEnrollment) return control.decline(incoming.channelId, 'busy')
      if (this.state.value.enrollBlockedUntil > Date.now()) return control.decline(incoming.channelId, 'enroll-blocked')
    }
    let socket
    try { socket = await control.accept(incoming) } catch (error) {
      this.log?.('info', `data channel failed: ${error.message}`)
      return
    }
    // accept 期间远程可能已经停了（关开关、退出登录暂停、切到微信、重置身份、重连换了控制连接）：
    // #stop 只关得到当时集合里的连接，这条晚到的要当场关掉，不能留下来工作。
    if (this.#control !== control || !control.registered || this.#paused || !this.enabled || !this.#mayConnect()) {
      try { socket.close(1000) } catch { /* 已经关了 */ }
      return
    }
    const connection = new SecureConnection(this, incoming, socket)
    this.#connections.add(connection)
    void connection.run()
  }

  /** SecureConnection 用：验证手机的票据（pairing.md §3.2）。 */
  async deviceTicketValid(ticket, deviceId) {
    try {
      const payload = await verifyJwt(ticket, { jwks: this.#jwks, issuer: this.#remote.issuer, audience: this.#remote.relayUrl, typ: TICKET_TYP })
      return payload.role === 'device' && payload.sub === this.account && payload.hostId === this.identity.hostId && payload.deviceId === deviceId
    } catch { return false }
  }

  beginEnrollment(connection, details) {
    if (this.#pendingEnrollment) return 'busy'
    if (this.state.value.enrollBlockedUntil > Date.now()) return 'enroll-blocked'
    if (this.devices.size >= MAX_DEVICES) return 'busy'
    this.#pendingEnrollment = { connection, details, startedAt: Date.now() }
    return 'ok'
  }

  /** 等机主在设置页里点（§9.4）。2 分钟没有操作算超时。 */
  async confirmEnrollment(connection, details) {
    const pending = this.#pendingEnrollment
    if (!pending || pending.connection !== connection) return 'cancelled'
    pending.code = details.code
    const outcome = await new Promise(resolve => {
      pending.resolve = resolve
      pending.timer = setTimeout(() => resolve('timeout'), ENROLL_TIMEOUT_MS)
      pending.timer.unref?.()
      this.emit('enrollment', this.enrollmentRequest())
      this.#options.notify?.({ type: 'enrollment', name: details.name, platform: details.platform })
    })
    clearTimeout(pending.timer)
    if (this.#pendingEnrollment === pending) this.#pendingEnrollment = undefined
    this.emit('enrollment', undefined)
    if (outcome === 'cancelled') return outcome
    const event = { allowed: 'enroll-allowed', timeout: 'enroll-timeout', 'phone-left': 'enroll-abandoned' }[outcome] ?? 'enroll-declined'
    await this.#options.audit.write(event, { deviceId: details.deviceId, platform: details.platform, name: details.name })
    // pairing.md §3.3：拒绝、超时，以及 enroll-pending 之后手机自己断开，都计入连续 3 次（评审中 5）。
    if (outcome === 'declined' || outcome === 'timeout' || outcome === 'phone-left') await this.#countFailure()
    else await this.state.set({ enrollFailures: 0 })
    // 手机已经走了，连接那边不用再回 rejected。
    return outcome === 'phone-left' ? 'cancelled' : outcome
  }

  async #countFailure() {
    const failures = (this.state.value.enrollFailures ?? 0) + 1
    if (failures < 3) { await this.state.set({ enrollFailures: failures }); return }
    await this.state.set({ enrollFailures: 0, enrollBlockedUntil: Date.now() + ENROLL_BLOCK_MS, enrollBlockedNotice: Date.now() })
    await this.#control?.request('enroll-hold', { seconds: ENROLL_BLOCK_MS / 1000 }).catch(() => undefined)
  }

  enrollmentRequest() {
    const pending = this.#pendingEnrollment
    if (!pending?.resolve) return undefined
    const { name, platform, deviceId } = pending.details
    return { deviceId, name, platform, code: pending.code, startedAt: pending.startedAt, expiresAt: pending.startedAt + ENROLL_TIMEOUT_MS }
  }

  /** 设置页上点「信任」或「拒绝」。 */
  decideEnrollment(deviceId, allow) {
    const pending = this.#pendingEnrollment
    if (!pending?.resolve || pending.details.deviceId !== deviceId) return false
    pending.resolve(allow ? 'allowed' : 'declined')
    return true
  }

  /**
   * 撤掉等待中的接入请求。reason 为 'phone-left' 表示手机那条连接断了：已经发过 enroll-pending（确认框已弹出）的，
   * 计入连续失败（pairing.md §3.3）；还没发到那一步的不计。电脑自己停远程走 'cancelled'，不计。
   */
  cancelEnrollment(connection, reason = 'cancelled') {
    const pending = this.#pendingEnrollment
    if (!pending || pending.connection !== connection) return
    this.#pendingEnrollment = undefined
    pending.resolve?.(reason)
    clearTimeout(pending.timer)
    this.emit('enrollment', undefined)
  }

  #cancelPendingEnrollment() {
    const pending = this.#pendingEnrollment
    if (pending) this.cancelEnrollment(pending.connection)
  }

  /** 机主点了信任：先向中继登记，再落盘；落盘失败撤回登记并停掉远程（pairing.md §6、relay.md §4）。 */
  async completeEnrollment(connection, details) {
    if (!connection.open) throw Object.assign(new Error('phone left'), { reason: 'declined' })
    try {
      await this.#control.request('device-add', { deviceId: details.deviceId, key: details.key })
    } catch (error) {
      throw Object.assign(new Error(`relay refused the device: ${error.message}`), { reason: error.relayCode === 'device-limit' ? 'busy' : 'declined' })
    }
    const record = { deviceId: details.deviceId, key: details.key, name: details.name, platform: details.platform, appVersion: details.appVersion, trustedAt: Date.now(), lastConnectedAt: Date.now() }
    try { await this.devices.put(record) } catch (error) {
      await this.#control.request('device-remove', { deviceId: details.deviceId }).catch(() => undefined)
      await this.#failStop(error)
      throw Object.assign(error, { reason: 'declined' })
    }
    return record
  }

  async #failStop(error) {
    this.log?.('error', `could not save the device list; remote connections stopped: ${error.message}`)
    await this.#stop('shutdown')
    this.#setStatus({ state: 'error', reason: 'storage' })
  }

  /** SecureConnection：认证通过后接上伴侣协议。 */
  async attachCompanion(connection) {
    await this.devices.update(connection.deviceId, { lastConnectedAt: Date.now() }).catch(() => undefined)
    const session = new CompanionSession(connection, this.#options.companion)
    this.#options.companion.attach(session)
    await this.#options.audit.write('phone-connect', { deviceId: connection.deviceId })
    // 电脑上看得见手机在操作（remote-trust.md §4.4，评审中 4）：连上时发系统通知，连着时这条通知留在托盘和桌宠里。
    const device = this.devices.get(connection.deviceId)
    this.#options.notify?.({ type: 'connected', deviceId: connection.deviceId, name: device?.name ?? '手机', platform: device?.platform ?? '' })
    return session
  }

  connectionClosed(connection) {
    this.#connections.delete(connection)
    if (connection.companion) {
      this.#options.companion.detach(connection.companion)
      void this.#options.audit.write('phone-disconnect', { deviceId: connection.deviceId, code: connection.closeCode ?? null })
      const stillConnected = [...this.#connections].some(other => other.deviceId === connection.deviceId && other.companion)
      if (!stillConnected) this.#options.notify?.({ type: 'disconnected', deviceId: connection.deviceId })
    }
  }

  // ---- 移除 ----

  async removeDevice(deviceId, { by = 'desktop', notifyRelay = true } = {}) {
    // 先落盘再生效（§9.3）。
    try { await this.devices.remove(deviceId) } catch (error) { await this.#failStop(error); throw error }
    for (const connection of this.#connections) if (connection.deviceId === deviceId) connection.revoke()
    if (notifyRelay && this.#control?.registered) await this.#control.request('device-remove', { deviceId }).catch(() => undefined)
    await this.#options.audit.write('device-remove', { deviceId, by })
    this.emit('devices')
  }

  async forgetDevice(deviceId) {
    await this.removeDevice(deviceId, { by: 'phone' })
  }

  async removeAll() {
    for (const device of this.devices.list()) await this.removeDevice(device.deviceId)
  }

  /**
   * 「重置远程身份」（§9.2）：只有用户在设置页确认后才调用。尽量让中继移除旧电脑，
   * 清空已信任的手机，删掉身份；远程开着就用新身份重新连接（手机都要重新信任）。
   * @returns {{ oldHostId?: string, relayRemoved: boolean }}
   */
  async resetIdentity() {
    const directory = this.#options.dataDirectory
    const oldHostId = this.identity?.hostId ?? await HostIdentity.recordedHostId(directory)
    await this.#stop('reset')
    const relayRemoved = oldHostId ? await this.#retireFromRelay(oldHostId, this.identity) : false
    await this.devices.clear()
    await HostIdentity.destroy(directory)
    this.identity = undefined
    this.#credential = undefined
    await this.state.set({ hostCredential: undefined })
    await this.#options.audit.write('identity-reset', { hostId: oldHostId, relayRemoved })
    this.#setStatus({ state: this.enabled ? 'connecting' : 'disabled' })
    if (this.enabled && this.#mayConnect()) this.#start()
    return { oldHostId, relayRemoved }
  }

  async clearEnrollBlock() {
    await this.state.set({ enrollBlockedUntil: 0, enrollFailures: 0, enrollBlockedNotice: 0 })
    await this.#control?.request('enroll-hold', { seconds: 0 }).catch(() => undefined)
  }

  // ---- 换账号（§9.6） ----

  /**
   * 让中继删掉一台电脑的登记，尽力而为，失败只记日志。
   * 1. 身份还在：用它的签名密钥和最近一份电脑凭据向中继注销自己（relay.md §4.1），不需要票据，换账号后也能删掉旧电脑。
   * 2. 做不到（身份读不出来、没有凭据、凭据过期、旧中继不认这个路径）：不再有退路。中继的 DELETE v1/hosts/<hostId>
   *    从 2026-12-12 起要求本账号一台仍被信任的手机签名（relay.md §8，信任链评审中 6），电脑没有手机的密钥，账号票据删不掉。
   *    旧登记留在中继上，凭据最多 7 天过期后不再列给手机；在那之前，原来信任它的手机也可以自己删掉它。
   */
  async #retireFromRelay(hostId, identity) {
    let remote
    try { remote = this.#remote ?? await this.#options.issuer.remote() } catch { remote = undefined }
    if (!remote) return false
    const stored = this.state.value.hostCredential
    const credential = (this.#credential && identity && this.identity === identity) ? this.#credential.token
      : stored?.hostId === hostId && stored.expiresAt > Date.now() ? stored.token : undefined
    if (identity && credential) {
      try {
        await unregisterHost({ relayUrl: remote.relayUrl, identity, credential })
        return true
      } catch (error) { this.log?.('warn', `the relay did not take the computer's own unregister (${error?.closeCode ?? error?.message})`) }
    } else this.log?.('warn', `computer ${hostId} cannot unregister itself; its relay entry expires with its credential`)
    return false
  }

  /**
   * 换成了另一个账号（签发方给出的账号标识确定地不同，§9.6）：先用旧身份向中继注销旧电脑（失败只记日志），
   * 再清空已信任的手机、删掉身份，开关不动；下一轮按新账号生成身份重新登记。
   */
  async #accountSwitched() {
    const oldHostId = this.identity?.hostId
    this.#control?.close(1000)
    this.#control = undefined
    this.#cancelPendingEnrollment()
    for (const connection of [...this.#connections]) { connection.companion?.endAll('shutdown'); connection.close(1000) }
    // 先注销再删身份：删了私钥就签不了名。
    const relayRemoved = oldHostId ? await this.#retireFromRelay(oldHostId, this.identity) : false
    try { await this.devices.clear() } catch (error) { this.log?.('error', `could not clear devices: ${error.message}`) }
    await HostIdentity.destroy(this.#options.dataDirectory)
    this.identity = undefined
    this.account = undefined
    this.#credential = undefined
    await this.state.set({ enrollFailures: 0, enrollBlockedUntil: 0, accountChangedAt: Date.now(), hostCredential: undefined })
    this.#options.companion.hub.closeAll()
    this.#options.companion.clearAttachments?.()
    this.#wakeSent.clear()
    await this.#options.audit.write('account-switched', { hostId: oldHostId ?? null, relayRemoved })
    this.emit('devices')
  }

  /** 暂停远程：断开中继、不接受连接；身份、已信任的手机、开关都保留。 */
  async #pause(reason) {
    if (this.#paused) return
    this.#paused = true
    await this.#stop('paused')
    this.#setStatus({ state: 'paused', reason })
    await this.#options.audit.write('remote-paused', { reason })
  }

  /**
   * 学校登录状态变了（§9.6）。
   * - 退出登录、还没登录或状态未知：只暂停，插件自己不做任何重置。
   * - 登录上了：解除暂停；登录的是谁由下一轮向签发方取票据时比较，确定是另一个账号才算换账号。
   * 开发联调用的是本机开发签发方，账号固定，和桌面的学校登录无关，所以不跟随。
   */
  async accountSignal(signedIn) {
    if (this.#options.development) return
    if (!signedIn) { await this.#pause('signed-out'); return }
    if (this.#paused) {
      this.#paused = false
      await this.#options.audit.write('remote-resumed', {})
      if (this.enabled && this.#mayConnect()) this.#start()
      else this.#setStatus({ state: 'disabled' })
      return
    }
    if (!this.enabled) return
    // 中继连续 4401 后停下的（relay.md §10）：重新登录了，重新开始连。
    if (!this.#loop && this.status.state === 'login-required' && this.#mayConnect()) this.#start()
    else this.#control?.close(1000)
  }

  // ---- 改名（§9.7） ----

  async rename(name) {
    if (!validHostName(name)) throw Object.assign(new Error('invalid name'), { code: 'invalid-name' })
    await this.state.set({ name: name.trim() })
    this.#credential = undefined
    this.#control?.close(1000)
  }

  /** 同账号下的其他电脑叫什么（中继 GET v1/hosts，凭据逐个验证）。列不出来时返回空。 */
  async otherHostNames() {
    try {
      if (!this.#remote) return []
      const { ticket } = await this.#options.issuer.hostTicket(undefined)
      const response = await fetch(httpUrl(this.#remote.relayUrl, 'v1/hosts'), { headers: { authorization: `Bearer ${ticket}` }, signal: AbortSignal.timeout(10_000) })
      if (!response.ok) { await response.body?.cancel?.().catch(() => {}); return [] }
      const { hosts } = await response.json()
      const names = []
      for (const host of hosts ?? []) {
        if (host.hostId === this.identity?.hostId) continue
        try {
          const credential = await verifyJwt(host.credential, { jwks: this.#jwks, issuer: this.#remote.issuer, audience: this.#remote.relayUrl, typ: HOST_CREDENTIAL_TYP })
          if (credential.sub === this.account && credential.hostId === host.hostId) names.push({ hostId: host.hostId, name: credential.name })
        } catch { /* 验证不过的不算 */ }
      }
      return names
    } catch { return [] }
  }

  // ---- 推送（§10） ----

  connectedDevices() { return this.#options.companion.connectedDevices() }

  /** 新的审批或提问：此刻没有手机连着才叫醒全部设备；同一项只叫一次。 */
  attention(itemId) {
    if (!this.enabled || !this.#control?.registered || this.#wakeSent.has(itemId)) return
    if (this.connectedDevices().size > 0) return
    if (this.#wakeSent.size >= 500) {
      const oldest = this.#wakeSent.values().next().value
      if (oldest !== undefined) this.#wakeSent.delete(oldest)
    }
    this.#wakeSent.add(itemId)
    void this.#control.request('wake', { deviceIds: [], kind: 'attention' }).catch(() => undefined)
  }

  phoneTurn(sessionId, deviceId) { this.#phoneTurns.set(sessionId, deviceId) }

  /**
   * 一轮开始跑（会话从空闲变成运行中）：记下开始时间，结束时判断够不够长（push.md §7）。DSH 只在状态真的变化时发
   * running=true，所以每次都覆盖：上一轮的结束没收到（智能体被释放、插件重载）时，留下的旧时间不会让下一轮被当成长回合（审计 S-6）。
   */
  turnStarted(sessionId, now = Date.now()) {
    this.#turnStarts.set(sessionId, now)
  }

  /** 会话被删：清掉它的开始时间和「手机发起」标记，两个表不再只增不减（审计 S-6）。 */
  sessionRemoved(sessionId) {
    this.#turnStarts.delete(sessionId)
    this.#phoneTurns.delete(sessionId)
  }

  /** 测试用：两个表里还记着的会话（开始时间、发起的手机）。 */
  pendingTurns() { return { starts: Object.fromEntries(this.#turnStarts), phone: Object.fromEntries(this.#phoneTurns) } }

  /**
   * 一轮结束（push.md §7）：手机发起的，叫醒发起的那台手机（它连着时不发）；电脑上发起的，跑了 2 分钟以上才叫醒
   * 全部设备（负责人 2026-12-10），有手机连着时不发。手机端「任务结束时提醒我」关着的，中继按登记的 kinds 不推。
   */
  turnEnded(sessionId, now = Date.now()) {
    const startedAt = this.#turnStarts.get(sessionId)
    this.#turnStarts.delete(sessionId)
    const deviceId = this.#phoneTurns.get(sessionId)
    this.#phoneTurns.delete(sessionId)
    if (!this.enabled || !this.#control?.registered) return
    if (deviceId) {
      if (this.connectedDevices().has(deviceId)) return
      void this.#control.request('wake', { deviceIds: [deviceId], kind: 'done' }).catch(() => undefined)
      return
    }
    if (startedAt === undefined || now - startedAt < DESKTOP_TURN_DONE_AFTER_MS || this.connectedDevices().size > 0) return
    void this.#control.request('wake', { deviceIds: [], kind: 'done' }).catch(() => undefined)
  }

  /** 给设置页的状态。 */
  snapshot() {
    return {
      enabled: this.enabled,
      status: this.status,
      hostId: this.identity?.hostId ?? null,
      name: this.hostName,
      devices: this.devices.list().map(({ deviceId, name, platform, trustedAt, lastConnectedAt }) => ({
        deviceId, name, platform, trustedAt, lastConnectedAt,
        connected: [...this.#connections].some(connection => connection.ready && connection.deviceId === deviceId),
      })),
      enrollment: this.enrollmentRequest() ?? null,
      enrollBlockedUntil: this.state.value.enrollBlockedUntil > Date.now() ? this.state.value.enrollBlockedUntil : 0,
      enrollBlockedNotice: this.state.value.enrollBlockedNotice ?? 0,
      openWorkspaces: this.state.value.openWorkspaces ?? [],
      accountChangedAt: this.state.value.accountChangedAt ?? 0,
      auditFailed: this.#options.audit.failed,
    }
  }
}
