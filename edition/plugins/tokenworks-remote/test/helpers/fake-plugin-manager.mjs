// 测试用的假插件管理：接口照官方 @deepseek-ai/dsh-plugin-manager 的 listPlugins / setPluginEnabled（§16.3）。
// application 可以改成 restart-required / overridden，或者让调用抛错，测「停不掉微信就不开中继」。
export class FakePluginManager {
  constructor({ wechat = true, readOnlyReason, application = 'applied' } = {}) {
    this.rows = [
      { entryId: 'e-plugin-manager', moduleName: '@deepseek-ai/dsh-plugin-manager', enabled: true, readOnlyReason: 'management-required' },
      ...(wechat ? [{ entryId: 'e-wechat', moduleName: '@eduwork/dsh-wechat', enabled: true, ...(readOnlyReason ? { readOnlyReason } : { patchId: 'dsh-wechat' }) }] : []),
    ]
    this.application = application
    this.fail = undefined
    this.calls = []
    this.listeners = new Set()
  }

  get wechat() { return this.rows.find(row => row.patchId === 'dsh-wechat' || row.moduleName === '@eduwork/dsh-wechat') }

  async listPlugins() { return this.rows.map(row => ({ ...row })) }

  async setPluginEnabled(entryId, enabled) {
    this.calls.push({ entryId, enabled })
    if (this.fail) throw this.fail
    const row = this.rows.find(entry => entry.entryId === entryId)
    if (!row) throw Object.assign(new Error('unknown-plugin'), { code: 'unknown-plugin' })
    if (row.readOnlyReason) throw Object.assign(new Error(row.readOnlyReason), { code: row.readOnlyReason })
    // 只有 applied 时运行中的状态才真的变；restart-required 是写进文件、要重启才生效。
    if (this.application === 'applied') row.enabled = enabled
    for (const listener of this.listeners) listener()
    return { changed: true, application: this.application, stage: 'enable', target: entryId, enabled, ...(this.application === 'restart-required' ? { restartReason: 'no-hmr' } : {}) }
  }

  /** 模拟用户在侧边栏「插件」页手动开关 dsh-wechat。 */
  userToggle(enabled) {
    this.wechat.enabled = enabled
    for (const listener of this.listeners) listener()
  }
}
