// SSH 远程执行（exec-host）开关：经官方插件管理读写隐藏 bundle，和插件页开关同一套管理 API。
// 失败语义照 tokenworks-remote/lib/channel.js：设完再读确认，不一致按失败报，宁可不通也不半通。
// 手机远程的会话创建只传 requestId/sessionId/mode/content（tokenworks-remote/lib/dsh/adapter.js），
// 伴侣协议没有 execHost 方法，手机来源会话选不了远端主机；已有会话的主机选择只来自电脑端新建会话行。
export const EXEC_HOST_BUNDLE = '@deepseek-ai/dsh-client-ui-exec-host'

export class ExecHostSwitch {
  #manager

  /** @param {() => any} manager 取当前的 pluginManager 服务（可能没有） */
  constructor(manager) { this.#manager = manager }

  async #row() {
    const manager = this.#manager()
    if (!manager?.listBundles || !manager?.setBundleEnabled) return { manager: undefined, row: undefined }
    const rows = await manager.listBundles()
    return { manager, row: rows.find(row => row.name === EXEC_HOST_BUNDLE) }
  }

  /** @returns {{ present: boolean, enabled: boolean, managed: boolean, reason?: string }} */
  async status() {
    let found
    try { found = await this.#row() } catch (error) { return { present: true, enabled: false, managed: false, reason: `list-failed: ${error?.message ?? error}` } }
    if (!found.manager) return { present: true, enabled: false, managed: false, reason: 'plugin-manager-unavailable' }
    if (!found.row) return { present: false, enabled: false, managed: true, reason: 'not-installed' }
    return { present: true, enabled: found.row.enabled === true, managed: true }
  }

  /** @returns {{ ok: boolean, enabled: boolean, reason?: string }} ok 表示现在确实是这个状态 */
  async setEnabled(enabled) {
    let found
    try { found = await this.#row() } catch (error) { return { ok: false, enabled: false, reason: `list-failed: ${error?.message ?? error}` } }
    if (!found.manager) return { ok: false, enabled: false, reason: 'plugin-manager-unavailable' }
    if (!found.row) return { ok: false, enabled: false, reason: 'not-installed' }
    try { await found.manager.setBundleEnabled(EXEC_HOST_BUNDLE, enabled) } catch (error) { return { ok: false, enabled: false, reason: `set-failed: ${error?.message ?? error}` } }
    let after
    try { after = await this.status() } catch { after = { managed: false, enabled: false } }
    if (!after.managed || after.enabled !== enabled) return { ok: false, enabled: after.enabled === true, reason: 'overridden' }
    return { ok: true, enabled }
  }
}