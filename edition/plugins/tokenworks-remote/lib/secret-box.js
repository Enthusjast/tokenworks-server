// 系统凭据存储（MOBILE-BRIDGE.md §9.2，负责人 2026-11-27 定）：经 dsh-desktop-pet 的 desktopServices 调桌面的 safeStorage。
// 区分两种不可用（设置页提示不同）：
// - desktop-services-missing：「桌面服务」那一项（eduwork-desktop-services）被停用，或者不是在桌面里运行；
// - secret-store-unavailable：桌面服务在，但本机系统凭据存储不可用（例如 Linux 没有密钥环）。

export class DesktopSecretBox {
  #services

  /** @param {() => any} services 取当前的 desktopServices（插件可能晚到或被停用） */
  constructor(services) { this.#services = services }

  async status() {
    const services = this.#services()
    if (!services || typeof services.secureStorageStatus !== 'function') return { available: false, reason: 'desktop-services-missing' }
    const status = await services.secureStorageStatus().catch(() => ({ available: false }))
    return status.available ? { available: true, backend: status.backend } : { available: false, reason: 'secret-store-unavailable', backend: status.backend }
  }

  async available() { return (await this.status()).available }

  async encrypt(bytes) {
    const sealed = await this.#services().secureStorageEncrypt(Buffer.from(bytes).toString('base64'))
    return Buffer.from(sealed, 'base64')
  }

  async decrypt(bytes) {
    const plain = await this.#services().secureStorageDecrypt(Buffer.from(bytes).toString('base64'))
    return Buffer.from(plain, 'base64')
  }
}

/**
 * 只给开发联调：本机回环的开发签发方 + 本地中继时，没有桌面外壳（无界面的 dsh），用进程内的随机密钥。
 * 包装密钥不落盘，Host 一重启，电脑身份就读不出来，会重新生成——这是有意的，开发身份不该长期存在。
 */
export const EPHEMERAL_MARKER = 'ephemeral'

export class EphemeralSecretBox {
  #key = Buffer.alloc(0)
  async status() { return { available: true, backend: 'ephemeral-development' } }
  async available() { return true }
  async encrypt(bytes) { this.#key = Buffer.from(bytes); return Buffer.from(EPHEMERAL_MARKER) }
  async decrypt() {
    if (!this.#key.length) throw Object.assign(new Error('development identity expired with the previous process'), { code: 'identity-expired' })
    return Buffer.from(this.#key)
  }
}

/**
 * 开发联调：桌面服务可用时用系统凭据存储，否则用进程内的临时密钥。
 * 按数据决定用哪个，不在第一次调用时锁死：桌面服务可能比本插件晚启动（2026-11-27 真机联调，开发包重启后
 * 第一次检查时桌面服务还没就绪，锁成了临时密钥，读不出钥匙串里的旧身份）。
 * - 用临时密钥包的（内容是 EPHEMERAL_MARKER）只交给临时密钥解；
 * - 其余都是系统凭据存储包的，只交给它解；它此刻不可用就报暂时不可用，等它起来，不改用临时密钥。
 */
export class FallbackSecretBox {
  #primary
  #fallback

  constructor(primary, fallback) { this.#primary = primary; this.#fallback = fallback }

  async #current() { return (await this.#primary.available()) ? this.#primary : this.#fallback }

  async status() { return (await this.#current()).status() }
  async available() { return true }
  async encrypt(bytes) { return (await this.#current()).encrypt(bytes) }
  async decrypt(bytes) {
    if (Buffer.from(bytes).toString('latin1') === EPHEMERAL_MARKER) return this.#fallback.decrypt(bytes)
    if (!(await this.#primary.available())) throw Object.assign(new Error('system credential storage is not ready yet'), { code: 'secret-store-unavailable' })
    return this.#primary.decrypt(bytes)
  }
}
