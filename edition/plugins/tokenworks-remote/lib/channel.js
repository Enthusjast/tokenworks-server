// 远程控制方式：USTC 手机 App 和微信二选一（MOBILE-BRIDGE.md §16，负责人 2026-11-27 定）。
//
// - app：本插件连中继；dsh-wechat 插件被停用（不收不发）。
// - wechat：本插件断开中继、不接受连接；dsh-wechat 启用，行为和以前一样。
// - off：两边都停。
//
// dsh-wechat 用官方插件管理停用（pluginManager.setPluginEnabled），和用户在侧边栏「插件」页手动开关是同一个调用，
// 不改它的源码。停用没有立即生效（没有 HMR、被别的补丁覆盖、失败）时，宁可都不通：不开中继。
import { existsSync } from 'node:fs'
import path from 'node:path'

export const CHANNELS = ['app', 'wechat', 'off']
export const WECHAT_PATCH_ID = 'dsh-wechat'
export const WECHAT_MODULE = '@eduwork/dsh-wechat'

export class ChannelError extends Error {
  constructor(code, message) {
    super(message ?? code)
    this.code = code
  }
}

/** dsh-wechat 的启用状态，经官方插件管理读写。 */
export class WechatSwitch {
  #manager

  /** @param {() => any} manager 取当前的 pluginManager 服务（可能没有） */
  constructor(manager) { this.#manager = manager }

  async #row() {
    const manager = this.#manager()
    if (!manager?.listPlugins) return { manager: undefined, row: undefined }
    const rows = await manager.listPlugins()
    // 只读的行（unaddressable 等）没有 patchId，按模块名也要认出来，否则会被当成「没装微信」而放行手机 App。
    return { manager, row: rows.find(row => row.patchId === WECHAT_PATCH_ID || row.moduleName === WECHAT_MODULE) }
  }

  /** @returns {{ present: boolean, enabled?: boolean, managed: boolean, reason?: string }} */
  async status() {
    let found
    try { found = await this.#row() } catch (error) { return { present: true, managed: false, reason: `list-failed: ${error?.message ?? error}` } }
    if (!found.manager) return { present: true, managed: false, reason: 'plugin-manager-unavailable' }
    if (!found.row) return { present: false, managed: true }
    return { present: true, enabled: found.row.enabled === true, managed: found.row.readOnlyReason === undefined, ...(found.row.readOnlyReason ? { reason: found.row.readOnlyReason } : {}) }
  }

  /**
   * 把 dsh-wechat 设成启用或停用。没有装 dsh-wechat 算成功（没有第二个通道）。
   * @returns {{ ok: boolean, reason?: string, application?: string }} ok 表示现在确实是这个状态
   */
  async setEnabled(enabled) {
    let found
    try { found = await this.#row() } catch (error) { return { ok: false, reason: `list-failed: ${error?.message ?? error}` } }
    if (!found.manager) return { ok: false, reason: 'plugin-manager-unavailable' }
    if (!found.row) return { ok: true, reason: 'not-installed' }
    if (found.row.readOnlyReason) return { ok: false, reason: found.row.readOnlyReason }
    if ((found.row.enabled === true) === enabled) return { ok: true }
    let result
    try { result = await found.manager.setPluginEnabled(found.row.entryId, enabled) } catch (error) {
      return { ok: false, reason: error?.code ?? error?.message ?? String(error) }
    }
    if (result?.application === 'applied') return { ok: true, application: 'applied' }
    return { ok: false, application: result?.application, reason: result?.restartReason ?? result?.error?.code ?? result?.application ?? 'unknown' }
  }
}

/**
 * 老用户迁移（§16.4）：没有保存过方式时的默认值。
 * 只有微信插件此刻是启用的、并且登录过微信，才沿用微信；用户自己停用的微信插件不因为迁移被重新打开。
 * @param {{ remoteEnabled: boolean, dshHome: string, wechatEnabled: boolean }} input
 */
export function migratedChannel({ remoteEnabled, dshHome, wechatEnabled }) {
  if (remoteEnabled) return 'app'
  if (wechatEnabled !== true) return 'off'
  const wechat = path.join(dshHome, 'wechat')
  if (existsSync(path.join(wechat, 'auth', 'token.json')) || existsSync(path.join(wechat, 'config.json'))) return 'wechat'
  return 'off'
}

export class ChannelControl {
  #state
  #remote
  #wechat
  #offered
  #dshHome
  #log
  #busy = Promise.resolve()
  #applying = false

  /**
   * @param {object} options
   * @param {{ value: object, set(patch: object): Promise<void> }} options.state 本插件的 state.json
   * @param {{ enabled: boolean, setEnabled(enabled: boolean): Promise<void> }} options.remote
   * @param {WechatSwitch} options.wechat
   * @param {() => Promise<boolean>} options.offered 学校是否开放了手机远程
   * @param {string} options.dshHome
   */
  constructor({ state, remote, wechat, offered, dshHome, log }) {
    this.#state = state
    this.#remote = remote
    this.#wechat = wechat
    this.#offered = offered
    this.#dshHome = dshHome
    this.#log = log
  }

  /** 已定下的方式；学校开放之前、用户也没选过时是 undefined（这时不碰微信）。 */
  get channel() {
    const value = this.#state.value.channel
    return CHANNELS.includes(value) ? value : undefined
  }

  /** 本插件此刻能不能连中继：只有选了手机 App；还没定方式时沿用旧开关（只有内部测试包会是开着的）。 */
  mayConnect() {
    return this.channel === undefined || this.channel === 'app'
  }

  #serial(task) {
    const run = this.#busy.then(task, task)
    this.#busy = run.catch(() => undefined)
    return run
  }

  /** 还没定方式而学校已经开放：按 §16.4 定下来并执行。返回定下的方式（没定就是 undefined）。 */
  resolve() {
    return this.#serial(async () => {
      if (this.channel) return this.channel
      if (!(await this.#offered())) return undefined
      const wechatStatus = await this.#wechat.status()
      const next = migratedChannel({ remoteEnabled: this.#remote.enabled, dshHome: this.#dshHome, wechatEnabled: wechatStatus.enabled })
      this.#log?.('info', `remote control channel defaults to ${next}`)
      try { await this.#apply(next, { migrating: true }) } catch (error) {
        // 迁移时打不开手机 App（例如系统凭据存储不可用），就记成关闭，不留半开状态。
        this.#log?.('warn', `could not apply the default channel ${next}: ${error?.message ?? error}`)
        if (this.channel !== 'off') await this.#apply('off').catch(() => undefined)
      }
      return this.channel
    })
  }

  /** 用户在设置页选了一种方式。 */
  set(next) {
    if (!CHANNELS.includes(next)) return Promise.reject(new ChannelError('bad-channel'))
    return this.#serial(() => this.#apply(next))
  }

  /** @param {{ migrating?: boolean }} [options] 迁移只记下方式，绝不去启用微信插件。 */
  async #apply(next, { migrating = false } = {}) {
    this.#applying = true
    try {
      if (next === 'app') {
        // 先停微信、确认停掉了，再连中继。
        const wechat = await this.#wechat.setEnabled(false)
        if (!wechat.ok) {
          await this.#remote.setEnabled(false)
          await this.#state.set({ channel: this.channel ?? 'off', channelNotice: { code: 'wechat-still-on', reason: wechat.reason, at: Date.now() } })
          throw new ChannelError('wechat-still-on', wechat.reason)
        }
        await this.#state.set({ channel: 'app', channelNotice: undefined })
        try { await this.#remote.setEnabled(true) } catch (error) {
          await this.#state.set({ channel: 'off' })
          throw error
        }
        return { channel: 'app' }
      }
      // 离开手机 App：先断中继，再动微信。
      await this.#remote.setEnabled(false)
      await this.#state.set({ channel: next, channelNotice: undefined })
      const wechat = migrating && next === 'wechat' ? { ok: true } : await this.#wechat.setEnabled(next === 'wechat')
      if (!wechat.ok) {
        await this.#state.set({ channelNotice: { code: next === 'wechat' ? 'wechat-not-started' : 'wechat-still-on', reason: wechat.reason, at: Date.now() } })
      }
      return { channel: next, wechat }
    } finally { this.#applying = false }
  }

  /** 启动时核对一次：保存的方式为准（§16.3）。 */
  reconcile() {
    return this.#serial(async () => {
      const channel = this.channel
      if (!channel) return
      if (channel !== 'app' && this.#remote.enabled) await this.#remote.setEnabled(false)
      const status = await this.#wechat.status()
      if (!status.present || status.enabled === undefined) return
      const want = channel === 'wechat'
      if (status.enabled !== want) {
        this.#applying = true
        try {
          const result = await this.#wechat.setEnabled(want)
          if (!result.ok && channel === 'app') {
            // 停不掉微信就不连中继。
            await this.#remote.setEnabled(false)
            await this.#state.set({ channelNotice: { code: 'wechat-still-on', reason: result.reason, at: Date.now() } })
          }
        } finally { this.#applying = false }
      }
    })
  }

  /**
   * 插件管理里 dsh-wechat 的状态变了（侧边栏「插件」页手动开关）：保证最多一个通道在工作。
   * 本插件自己切换引起的变化不处理。
   *
   * 在「插件」页启用 dsh-wechat 不算选了微信（审计 2026-12-12 L-4）：改用微信要在「设置 → 远程控制 / 微信控制」里经原生确认
   * （index.js setChannel）。这里先断中继、方式记成 off，再把微信停回去（off 下微信本来就是停的，§16.2）；
   * 停不掉（要重启才生效等）时记一条提示，下次启动 reconcile 会按 off 再停一次。
   */
  wechatChanged() {
    if (this.#applying) return Promise.resolve()
    return this.#serial(async () => {
      const channel = this.channel
      if (!channel) return
      const status = await this.#wechat.status()
      if (status.enabled === true && channel !== 'wechat') {
        await this.#remote.setEnabled(false)
        await this.#state.set({ channel: 'off', channelNotice: { code: 'wechat-enabled-elsewhere', at: Date.now() } })
        this.#applying = true
        let wechat
        try { wechat = await this.#wechat.setEnabled(false) } finally { this.#applying = false }
        if (!wechat.ok) await this.#state.set({ channelNotice: { code: 'wechat-still-on', reason: wechat.reason, at: Date.now() } })
        this.#log?.('warn', `dsh-wechat was enabled outside the remote control settings; channel set to off${wechat.ok ? '' : ` (wechat still on: ${wechat.reason})`}`)
      } else if (status.enabled === false && channel === 'wechat') {
        await this.#state.set({ channel: 'off', channelNotice: { code: 'wechat-disabled-elsewhere', at: Date.now() } })
      }
    })
  }

  /** 给设置页的快照。 */
  async snapshot() {
    const wechat = await this.#wechat.status()
    return { channel: this.channel, channelNotice: this.#state.value.channelNotice, wechat }
  }
}
