// 手机远程（词元工坊 Mobile 的电脑端桥接插件）。设计见 docs/planning/MOBILE-BRIDGE.md。
//
// 插件随包启用，「允许手机远程」默认关。打开后才连中继；手机断线、锁屏、切后台都不影响电脑上正在跑的回合（§6）。
import { homedir } from 'node:os'
import path from 'node:path'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CompanionHost } from './companion-host.js'
import { DshAdapter } from './dsh/adapter.js'
import { ApprovalBroker } from './dsh/approvals.js'
import { SessionHub } from './dsh/sessions.js'
import { Issuer } from './issuer.js'
import { AuditLog, RequestLedger } from './records.js'
import { ChannelControl, WechatSwitch } from './channel.js'
import { RemoteService, validHostName } from './remote.js'
import { DesktopSecretBox, EphemeralSecretBox, FallbackSecretBox } from './secret-box.js'
import { PassphraseSecretBox, RuntimeSecretBox, passphraseFromEnvironment } from './passphrase-secret-box.js'
import { OwnerConfirmation, ownerConfirmFilePath } from './owner-confirm.js'
import { ConfirmationCenter, answerApprovalOnComputer } from './center.js'
import { isPrivileged } from './dsh/approvals.js'
import { confirmOnDesktop } from './desktop-confirm.js'
import { DesktopNotices } from './desktop-notices.js'

export const name = 'tokenworks-remote'
import { productVersion } from './product-version.js'
import { BOOTSTRAP_URL, PROFILE_ID } from './campus.mjs'
const initializers = []


const fail = (code, message) => { throw new RemoteError(code, message, {}) }

export default class TokenworksRemote extends TypertRemoteService {
  static inject = ['sessionController']

  constructor(ctx, config = {}) {
    super(ctx, 'tokenworksRemote')
    for (const initialize of initializers) initialize.call(this)
    const development = config.development === true
    const profileId = config.profileId ?? PROFILE_ID
    const dshHome = process.env.DSH_HOME || homedir()
    const dataDirectory = config.dataDirectory ?? path.join(dshHome, 'tokenworks-remote')
    const log = (level, message) => ctx.logger?.(name)?.[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info']?.(message)
    this.dsh = new DshAdapter(ctx)
    this.hub = new SessionHub({ dsh: this.dsh, indexDirectory: path.join(dataDirectory, 'index'), log })
    this.audit = new AuditLog(dataDirectory)
    this.issuer = new Issuer({
      bootstrapUrl: config.bootstrapUrl ?? BOOTSTRAP_URL,
      development,
      authorizedFetch: (url, init) => {
        const accounts = ctx.get('oidcAccounts')
        if (!accounts?.authorizedFetch) throw Object.assign(new Error('school sign-in unavailable'), { code: 'oidc_login_required' })
        return accounts.authorizedFetch(profileId, url, init)
      },
    })
    // 开发联调时，有桌面服务就照样用系统凭据存储（真机验证要测到它）；只有无界面的 dsh 才退回进程内的临时密钥。
    const desktopBox = new DesktopSecretBox(() => ctx.get('desktopServices'))
    // 无头 Runtime（§10.1 方案 A）：没有桌面外壳时用口令封装；桌面服务在就照旧用系统凭据存储。
    // 直接给的口令只读一次（读走就从环境里删掉），之后用缓存；文件来源每次重读，口令文件换了不必重启。
    const passphraseSource = passphraseFromEnvironment()
    const passphraseBox = new PassphraseSecretBox(async () => passphraseSource.passphrase ?? passphraseFromEnvironment().passphrase, { unavailableReason: passphraseSource.reason })
    const secretBox = development ? new FallbackSecretBox(desktopBox, new EphemeralSecretBox()) : new RuntimeSecretBox(desktopBox, passphraseBox)
    this.secretBox = secretBox
    // 扩大权限动作的 owner 口令确认（§10.2）：桌面上有原生对话框，Runtime 上只有口令。
    // 成功和失败都写审计（§10.4），变化交给确认中心记成事件。
    this.ownerConfirmation = new OwnerConfirmation({
      file: ownerConfirmFilePath(dataDirectory), log,
      audit: (event, fields) => this.audit.write(event, fields),
      onChange: change => this.center?.recordOwnerConfirmation(change),
    })
    ctx.effect(() => () => this.ownerConfirmation.close(), 'tokenworks-remote: owner confirmations')
    this.confirmOnDesktop = request => confirmOnDesktop(ctx.get('desktopServices'), request, { development })
    this.notices = new DesktopNotices(ctx, log)
    let remote
    this.broker = new ApprovalBroker({
      hub: this.hub,
      enabled: () => remote?.enabled === true,
      onChange: change => {
        void this.companion.brokerChanged(change)
        this.center?.recordBrokerChange(change)
        if (change.type === 'approval.add' || change.type === 'question.add') remote.attention(change.record.id)
      },
      answerLate: (record, answer) => this.dsh.answerLate(record.agent, record.callId, answer),
      // desktopOnly（companion-v1 §4.4）：会话实际生效的沙箱，以及审批、权限和插件配置所在的 DSH 数据目录。
      sandboxMode: sessionId => this.dsh.sandboxMode(sessionId),
      settingsRoots: () => [process.env.DSH_HOME || path.join(homedir(), '.dsh')],
      // 桌面窗口答了「允许」的提权审批：先要 owner 口令（§10.5）。
      requireOwnerApproval: (record, source) => this.requestApprovalEscalation(record, source),
      log,
    })
    this.companion = new CompanionHost({
      dsh: this.dsh, hub: this.hub, broker: this.broker, audit: this.audit,
      ledger: new RequestLedger(dataDirectory),
      hostName: () => remote.hostName,
      productVersion,
      openWorkspaces: () => remote.state.value.openWorkspaces ?? [],
      onPhoneTurn: (sessionId, deviceId) => remote.phoneTurn(sessionId, deviceId),
      // 手机想允许提权审批（§10.5）：登记一条 owner 确认；确认后替这台手机允许，记审计、弹电脑通知（审计 M-2(a)）。
      onPrivilegedAllow: event => this.privilegedAllowFromDevice(event.approvalId, event.deviceId),
      log,
    })
    let channel
    remote = new RemoteService({
      dataDirectory, secretBox, issuer: this.issuer, companion: this.companion, audit: this.audit, productVersion: productVersion(), log, development,
      notify: event => this.notices.notify(event),
      mayConnect: () => channel.mayConnect(),
    })
    this.remote = remote
    remote.on('disabled', () => this.broker.detachPhones())
    remote.on('enrollment', request => { if (!request) this.notices.notify({ type: 'enrollment-ended' }) })
    // 远程控制方式：手机 App 和微信二选一（§16）。dsh-wechat 经官方插件管理停用，不改它的源码。
    channel = new ChannelControl({
      state: remote.state, remote, wechat: new WechatSwitch(() => ctx.get('pluginManager')),
      offered: async () => Boolean(await this.issuer.remote().catch(() => undefined)), dshHome, log,
    })
    this.channel = channel
    // 统一确认中心（§10.4）：待确认清单 + 带序号的事件，CLI 和 WebUI 共用。
    this.center = new ConfirmationCenter({
      remote, broker: this.broker, ownerConfirmation: this.ownerConfirmation,
      channel: () => this.channel.channel,
      secretBox: this.secretBox,
      // 配置待确认（tokenworks-desktop 的 tokenworksUpdates 服务）：没有这个服务就是 null。
      configuration: async () => {
        const updates = ctx.get('tokenworksUpdates')
        if (typeof updates?.status !== 'function') return null
        const status = await updates.status()
        return typeof status?.awaitingConfirmation === 'boolean' ? status.awaitingConfirmation : null
      },
      log,
    })

    // 审批和提问的竞答者，和手机连接无关（§7.1）。
    ctx.effect(() => this.dsh.onApproval((req, next) => this.broker.onApproval(req, next).catch(error => {
      log('warn', `approval answerer failed: ${error?.message ?? error}`)
      return next()
    })), 'tokenworks-remote: approvals')
    ctx.effect(() => this.dsh.onQuestion((req, next) => this.broker.onQuestion(req, next)), 'tokenworks-remote: questions')
    ctx.effect(() => this.dsh.onSessionEvents((kind, sessionId, running) => {
      this.companion.sessionEvent(kind, sessionId)
      if (kind === 'removed') remote.sessionRemoved(sessionId)
      if (kind === 'status' && running === true) remote.turnStarted(sessionId)
      if (kind === 'status' && running === false) remote.turnEnded(sessionId)
    }), 'tokenworks-remote: session events')
    // 登录、退出或换账号后，「学校是否开放」要重新问（offered 的缓存是按账号的）。
    ctx.on('oidc/accounts-changed', event => {
      if (event?.profileID !== profileId) return
      this.offerCache = undefined
      void remote.accountSignal(event.state === 'connected')
    })
    ctx.on('tokenworks/account-switched', () => { this.offerCache = undefined; void remote.accountSignal(true) })
    ctx.effect(() => () => { void remote.shutdown(); this.hub.closeAll() }, 'tokenworks-remote: shutdown')
    // 侧边栏「插件」页手动开关 dsh-wechat：保证最多一个通道在工作（§16.3）。
    ctx.on('plugin-manager/changed', () => { void channel.wechatChanged().catch(error => log('warn', `channel sync failed: ${error?.message ?? error}`)) })
    void remote.load()
      .then(() => {
        // 插件管理在 apply 期间可能正持锁协调，核对放到下一轮事件循环（§16.3）。
        const timer = setTimeout(() => {
          void channel.reconcile().then(() => channel.resolve()).catch(error => log('warn', `could not reconcile the remote control channel: ${error?.message ?? error}`))
        }, 1000)
        ctx.effect(() => () => clearTimeout(timer), 'tokenworks-remote: channel reconcile')
      })
      .catch(error => log('error', `could not load remote state: ${error?.message ?? error}`))
    void this.audit.prune()
    // 插件没运行时被删掉的会话收不到 removed，启动时清一次它们的条目编号索引。
    void this.hub.pruneIndexes().catch(error => log('warn', `could not prune session indexes: ${error?.message ?? error}`))
  }

  // ---- 设置页 ----

  /**
   * 学校开放之前不显示「设置 → 手机远程」（负责人 2026-11-27 定，MOBILE-BRIDGE.md §15）：
   * 取配置里有 remote，或者远程已经开着（要能关掉），才算开放。结果缓存 5 分钟；没登录时算没开放，但不缓存，
   * 登录后下一次就重新问（否则先开应用再登录要等 5 分钟才出现设置页）。
   *
   * 本类经 RPC 调用的方法里不能用 JS 私有成员（#x）：DSH 通过 Proxy 调用服务，私有成员穿不过 Proxy，
   * 会报「Receiver must be an instance of class TokenworksRemote」（0.2.206-nightly.20261130.793 实测，设置页因此不出现）。
   */
  async offered() {
    // 方式一旦定下来，这一页一直显示，保证随时能换回微信（§16.4）。
    if (this.remote.enabled || this.channel.channel) return { offered: true }
    if (this.offerCache && Date.now() - this.offerCache.at < 5 * 60_000) return { offered: this.offerCache.value }
    let value
    try { value = Boolean(await this.issuer.remote()) } catch (error) {
      if (error?.code === 'login-required') return { offered: false }
      value = this.offerCache?.value ?? false
    }
    this.offerCache = { at: Date.now(), value }
    // 学校刚开放：按 §16.4 定下远程控制方式。
    if (value) await this.channel.resolve().catch(error => this.ctx.logger?.(name)?.warn?.(`could not resolve the remote control channel: ${error?.message ?? error}`))
    return { offered: value }
  }

  async status() {
    const snapshot = this.remote.snapshot()
    const secretStore = this.remote.enabled ? { available: true } : await this.secretBox.status().catch(() => ({ available: false, reason: 'secret-store-unavailable' }))
    const ownerConfirm = await this.ownerConfirmation.status().catch(() => ({ available: false, reason: 'confirm-file-unreadable' }))
    return { ...snapshot, ...(await this.channel.snapshot()), secretStore, ownerConfirm, recent: await this.audit.recentByDevice(), activity: await phoneActivity(this) }
  }

  /** 远程控制方式：app（USTC 手机 App）、wechat（微信）、off（关闭）。另一个通道随之停掉（§16）。 */
  async setChannel(channel) {
    // 打开远程或改用微信要在电脑上原生确认（GATEWAY-SESSION-SECRET.md 选项 c）；关闭不用。
    if ((channel === 'app' || channel === 'wechat') && channel !== this.channel.channel) await this.requireDesktopConfirmation({ kind: 'set-channel', channel })
    try { await this.channel.set(channel) } catch (error) {
      if (['desktop-services-missing', 'secret-store-unavailable', 'wechat-still-on', 'bad-channel'].includes(error?.code)) fail('gateway/bad-request', error.code)
      fail('gateway/internal', '无法保存设置，请检查数据目录权限后重试 / Could not save the setting')
    }
    return this.status()
  }

  async decideEnrollment(deviceId, allow) {
    if (allow) {
      const request = this.remote.enrollmentRequest()
      if (!request || request.deviceId !== deviceId) fail('gateway/bad-request', '这次请求已经结束 / The request has ended')
      await this.requireDesktopConfirmation({ kind: 'trust-device', name: request.name, platform: request.platform, code: request.code })
    }
    if (!this.remote.decideEnrollment(deviceId, allow)) fail('gateway/bad-request', '这次请求已经结束 / The request has ended')
    return this.status()
  }

  async removeDevice(deviceId) {
    try { await this.remote.removeDevice(deviceId) } catch { fail('gateway/internal', '移除没有保存成功，远程已停止 / Could not save the removal') }
    return this.status()
  }

  async removeAllDevices() {
    try { await this.remote.removeAll() } catch { fail('gateway/internal', '移除没有保存成功，远程已停止 / Could not save the removal') }
    return this.status()
  }

  /** 「重置远程身份」：只在用户确认后由设置页调用（§9.2）。已信任的手机都要重新信任。 */
  async resetIdentity() {
    await this.requireDesktopConfirmation({ kind: 'reset-identity' })
    try { await this.remote.resetIdentity() } catch { fail('gateway/internal', '重置没有完成，请检查数据目录权限后重试 / Could not reset the identity') }
    return this.status()
  }

  async clearEnrollBlock() {
    await this.requireDesktopConfirmation({ kind: 'clear-enroll-block' })
    await this.remote.clearEnrollBlock()
    return this.status()
  }

  /** 改名前查同账号下有没有同名电脑（§9.7）：只提示，不阻止。 */
  async sameNameHosts(name) {
    if (!validHostName(name)) return { names: [] }
    const wanted = name.trim().toLowerCase()
    const hosts = await this.remote.otherHostNames()
    return { names: hosts.filter(host => host.name.trim().toLowerCase() === wanted).map(host => ({ hostId: host.hostId, name: host.name })) }
  }

  async rename(name) {
    if (!validHostName(name)) fail('gateway/bad-request', '名称需要 1 到 64 个字，不能有控制字符 / Name must be 1–64 characters')
    await this.remote.rename(name)
    return this.status()
  }

  async workspaces() {
    const registered = this.dsh.workspaces()
    const open = new Set(this.remote.state.value.openWorkspaces ?? [])
    const items = registered.map(({ id, title, path: location }) => ({ id, title, path: location, open: open.has(id) }))
    const known = new Set(items.map(item => item.id))
    for (const item of await this.dsh.list().catch(() => [])) {
      if (item.parentSessionId || item.blank || registered.some(workspace => workspace.sessionIds.includes(item.sessionId))) continue
      const synthetic = DshAdapter.cwdWorkspace(item.cwd)
      if (known.has(synthetic.id)) continue
      known.add(synthetic.id)
      items.push({ id: synthetic.id, title: synthetic.title, path: synthetic.path, open: open.has(synthetic.id) })
    }
    return { items }
  }

  /** 确认没通过就以网关错误结束这次调用，界面显示原因。不在网关方法列表里，不对外暴露。 */
  async requireDesktopConfirmation(request) {
    try { await this.confirmOnDesktop(request); return } catch (error) {
      if (error?.code !== 'confirm-unavailable') {
        fail(error?.code === 'confirm-failed' ? 'gateway/internal' : 'gateway/bad-request', error?.message ?? 'confirmation failed')
      }
    }
    // 无头 Runtime 没有原生对话框：改用 owner 口令（§10.2）。调用挂起，直到有人带口令确认、取消或超时。
    try { await this.ownerConfirmation.request(request.kind, request) } catch (error) {
      const unavailable = ['confirm-unavailable', 'confirm-file-unreadable', 'confirm-file-invalid', 'confirm-file-permissions'].includes(error?.code)
      fail(unavailable ? 'gateway/internal' : 'gateway/bad-request', error?.message ?? 'confirmation failed')
    }
  }

  /** 无头 Runtime（§10.2）：列出等待 owner 口令确认的动作。 */
  ownerConfirmations() { return this.ownerConfirmation.list() }
  /** 带口令确认一个挂起的动作；口令不对拒绝，连续错 5 次这次确认作废。 */
  confirmOwnerAction(id, passphrase) { return throughGateway(() => this.ownerConfirmation.confirm(id, passphrase)) }
  cancelOwnerAction(id) { return this.ownerConfirmation.cancel(id) }
  /** 换口令要带旧口令。首次设置不经 RPC（否则只有网关凭据的人也能设一个），由 `tokenworks remote passphrase set` 在本机写摘要文件。 */
  rotateOwnerPassphrase(current, next) { return throughGateway(() => this.ownerConfirmation.rotatePassphrase(current, next)) }

  /**
   * 提权审批要 owner 口令（§10.5）：登记一条 approval-escalation 确认。同一条审批只挂一条（dedupeKey）。
   * 确认成功 resolve；取消、过期、口令连错或根本登记不上（没有摘要文件、超过上限）reject。
   */
  requestApprovalEscalation(record, source) {
    const data = { approvalId: record.id, toolName: record.toolName || 'tool', title: record.title ?? '', deviceId: source?.deviceId ?? null }
    return this.ownerConfirmation.request('approval-escalation', data, { dedupeKey: record.id })
  }

  /**
   * 手机想允许一条提权审批（§10.5）：登记 owner 确认。确认成功就替那台手机允许；审批已经结束则什么都不做。
   * 手机那一次回答已经被拒绝（forbidden），这里的确认和代答不影响它。
   */
  privilegedAllowFromDevice(approvalId, deviceId) {
    const record = this.broker.approvalRecord(approvalId)
    if (!record) return
    this.requestApprovalEscalation(record, { deviceId }).then(() => phoneApprovalAllowed(this, record, deviceId), () => {})
  }

  /** 不带条目的一次性 owner 口令核对（§11.1 插件安装等动作的 owner 确认）；与确认共用全局失败计数和退避。 */
  async verifyOwnerPassphrase(passphrase) { return throughGateway(() => this.ownerConfirmation.verify(passphrase)) }

  /** 统一确认中心（§10.4）：现在等机主处理的事项，按创建时间排序，序号从 1 开始。 */
  pending() { return this.center.pending() }
  async confirmPending(index, passphrase) { return throughGateway(() => this.center.confirmPending(index, passphrase)) }
  async cancelPending(index) { return throughGateway(() => this.center.cancelPending(index)) }
  /** 增量事件：since 省略时只给当前序号之后的事件（第一次调用拿到空列表和当前序号）。 */
  async events(since) { return this.center.events(since) }

  /** 审批列表（§10.5）：还在等答复的在前，最近刚结束的在后。 */
  approvals() {
    const records = this.broker.approvalRecords()
    const waiting = records.filter(record => record.state === 'pending').sort((left, right) => left.createdAt - right.createdAt)
    const resolved = records.filter(record => record.state !== 'pending').sort((left, right) => (right.resolvedAt ?? 0) - (left.resolvedAt ?? 0))
    return { items: [...waiting, ...resolved].map(approvalItem) }
  }

  /** 命令行回答一条审批；提权审批的「允许」必须带 owner 口令（§10.5），拒绝不用。 */
  async answerApproval(id, decision, passphrase) {
    return throughGateway(() => answerApprovalOnComputer({ broker: this.broker, ownerConfirmation: this.ownerConfirmation }, id, decision, passphrase))
  }

  /** §8.2：电脑上对单个工作区放开「手机发起的任务必须走审批」。默认都不放开。 */
  async setWorkspaceOpen(workspaceId, open) {
    if (open) {
      const workspace = (await this.workspaces()).items.find(item => item.id === workspaceId)
      if (!workspace) fail('gateway/bad-request', '找不到这个工作区 / Workspace not found')
      await this.requireDesktopConfirmation({ kind: 'open-workspace', title: workspace.title || workspace.path, path: workspace.path || workspace.title })
    }
    const current = new Set(this.remote.state.value.openWorkspaces ?? [])
    if (open) current.add(workspaceId)
    else current.delete(workspaceId)
    await this.remote.state.set({ openWorkspaces: [...current] })
    return this.workspaces()
  }
}

/** 调用方按 code 分支的稳定错误码；别的错误一律按 gateway/internal 报出去。 */
const RPC_CODES = new Set(['gateway/bad-request', 'owner-passphrase-required', 'confirm-unavailable', 'confirm-rejected', 'confirm-locked',
  'confirm-expired', 'confirm-cancelled', 'confirm-unknown', 'confirm-limit'])

/**
 * 确认流程抛的是带 code 的普通错误，而网关只认 RemoteError：不换过去，调用方（CLI、WebUI）只能看到 gateway/internal。
 */
async function throughGateway(operation) {
  try { return await operation() } catch (error) {
    if (error?.isDSHRemoteError === true) throw error
    const code = RPC_CODES.has(error?.code) ? error.code : 'gateway/internal'
    throw new RemoteError(code, error?.message ?? String(error), error?.details ?? {})
  }
}

/** 一条审批的对外形状（`tokenworks approvals list` 和确认中心共用）。 */
function approvalItem(record) {
  return {
    id: record.id, sessionId: record.sessionId, sessionTitle: record.sessionTitle ?? '', toolName: record.toolName || 'tool', category: record.category ?? null,
    title: record.title ?? '', detail: record.detail?.text ?? null, truncated: record.detail?.truncated === true,
    desktopOnly: record.desktopOnly === true, desktopOnlyReason: record.desktopOnlyReason ?? null,
    escalation: record.escalation === true, privileged: isPrivileged(record), state: record.state,
    createdAt: new Date(record.createdAt).toISOString(), resolvedAt: record.resolvedAt ? new Date(record.resolvedAt).toISOString() : null, by: record.by ?? null,
  }
}

/**
 * owner 口令确认之后，替那台手机允许一条提权审批（§10.5）。桌面窗口正等着同一条确认时由桌面收场，这里不代答。
 * 审批已经结束（别的途径答了）就什么都不做。
 */
async function phoneApprovalAllowed(service, record, deviceId) {
  if (record.ownerSource === 'desktop' || record.state !== 'pending') return
  try { service.broker.answerApproval(record.id, 'allow-once', deviceId, { ownerConfirmed: true }) } catch { return }
  const device = service.remote.devices.get(deviceId)
  service.notices.notify({ type: 'escalation-allowed', deviceId, approvalId: record.id, toolName: record.toolName || 'tool', name: device?.name ?? '手机', platform: device?.platform ?? '' })
  await service.audit.write('phone-approval', { deviceId, approvalId: record.id, outcome: 'allowed', sessionId: record.sessionId,
    toolName: record.toolName || 'tool', ...(record.category ? { category: record.category } : {}), ...(record.escalation ? { escalation: true } : {}) })
}

/** 每台手机最近的操作，带会话标题（设置页「最近操作」，remote-trust.md §4.4）。会话列表取不到时只给时间和事件。 */
async function phoneActivity(service) {
  // 设置页开着时每 2 秒取一次状态：读审计和会话列表的结果缓存 5 秒。
  if (service.activityCache && Date.now() - service.activityCache.at < 5000) return service.activityCache.value
  const value = await readPhoneActivity(service)
  service.activityCache = { at: Date.now(), value }
  return value
}

async function readPhoneActivity(service) {
  const activity = await service.audit.activityByDevice()
  const wanted = new Set(Object.values(activity).flat().map(entry => entry.sessionId).filter(Boolean))
  if (!wanted.size) return activity
  let titles = new Map()
  try {
    const items = await service.dsh.list()
    titles = new Map(items.filter(item => wanted.has(item.sessionId))
      .map(item => [item.sessionId, typeof item.projections?.values?.title === 'string' ? item.projections.values.title : '']))
  } catch { return activity }
  for (const list of Object.values(activity)) {
    for (const entry of list) if (entry.sessionId && titles.get(entry.sessionId)) entry.sessionTitle = titles.get(entry.sessionId)
  }
  return activity
}

for (const method of ['offered', 'status', 'setChannel', 'decideEnrollment', 'removeDevice', 'removeAllDevices', 'resetIdentity', 'clearEnrollBlock', 'sameNameHosts', 'rename', 'workspaces', 'setWorkspaceOpen',
  'ownerConfirmations', 'confirmOwnerAction', 'cancelOwnerAction', 'rotateOwnerPassphrase',
  'pending', 'confirmPending', 'cancelPending', 'events', 'approvals', 'answerApproval', 'verifyOwnerPassphrase']) {
  Remote(method)(TokenworksRemote.prototype[method], {
    kind: 'method', name: method, static: false, private: false,
    addInitializer(initializer) { initializers.push(initializer) },
  })
}
