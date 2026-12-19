// 口令封装（无头 Runtime，docs/planning/TOKENWORKS-RUNTIME.md §10.1 方案 A）：
// 没有 Electron safeStorage，服务器上也没有会话密钥环，电脑身份的包装密钥改用口令封装。
// scrypt 派生 32 字节密钥，AES-256-GCM 封装；接口与 DesktopSecretBox 一致（status / available / encrypt / decrypt）。
//
// 口令来源由调用方给（监督进程从 --remote-passphrase-file 读进来，或交互输入后放进环境变量）。
// 口令本身不落盘；落盘的只有被它封装的密文。
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCallback } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)

/** 封装头：版本 + 口令派生参数。改格式时换版本号，旧密文解不开就报 passphrase-invalid。 */
const MAGIC = Buffer.from('TWPS1', 'ascii')
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES + TAG_BYTES

const failure = (code, message) => Object.assign(new Error(message), { code })

/** 是不是口令封装的密文（RuntimeSecretBox 按内容决定交给谁解）。 */
export function isPassphraseEnvelope(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length >= HEADER_BYTES && bytes.subarray(0, MAGIC.length).equals(MAGIC)
}

/**
 * 从环境变量取口令：
 * - `TOKENWORKS_REMOTE_PASSPHRASE`：直接给（交互输入后由监督进程传进来）；
 * - `TOKENWORKS_REMOTE_PASSPHRASE_FILE`：文件路径，要求 0600，末尾一个换行会被去掉。
 *   文档写明：这等于把密钥交给同一系统用户的进程。
 * @returns {{passphrase?: string, reason?: string}} 没配就是空对象；配了但不可用时给 reason
 */
export function passphraseFromEnvironment(env = process.env) {
  const direct = env.TOKENWORKS_REMOTE_PASSPHRASE
  if (typeof direct === 'string' && direct.length > 0) {
    // 读走就删：口令不能留在进程环境里，被 Host 之后拉起的子进程继承。
    delete env.TOKENWORKS_REMOTE_PASSPHRASE
    return { passphrase: direct }
  }
  const file = env.TOKENWORKS_REMOTE_PASSPHRASE_FILE
  if (typeof file !== 'string' || file.length === 0) return {}
  try {
    if ((statSync(file).mode & 0o077) !== 0) return { reason: 'passphrase-file-permissions' }
    const value = readFileSync(file, 'utf8').replace(/\r?\n$/, '')
    return value.length > 0 ? { passphrase: value } : { reason: 'passphrase-missing' }
  } catch { return { reason: 'passphrase-file-unreadable' } }
}

export class PassphraseSecretBox {
  #source
  #reason

  /**
   * @param {() => string | undefined | Promise<string | undefined>} source 取口令；没有就返回 undefined
   * @param {{unavailableReason?: string}} [options] 口令来源本身坏了（文件权限、读不出来）时的原因码
   */
  constructor(source, options = {}) {
    this.#source = source
    this.#reason = options.unavailableReason
  }

  async #secret() {
    if (this.#reason) return undefined
    const value = await this.#source()
    return typeof value === 'string' && value.length > 0 ? value : undefined
  }

  async status() {
    if (this.#reason) return { available: false, reason: this.#reason, backend: 'passphrase' }
    return (await this.#secret()) ? { available: true, backend: 'passphrase' } : { available: false, reason: 'passphrase-missing', backend: 'passphrase' }
  }

  async available() { return (await this.status()).available }

  async encrypt(bytes) {
    const secret = await this.#secret()
    // 口令暂时没有（监督进程还没给）：按「暂时不可用」报，调用方退避重试，不当成身份读不出来。
    if (!secret) throw failure('secret-store-unavailable', 'the remote passphrase is not available')
    const salt = randomBytes(SALT_BYTES), iv = randomBytes(IV_BYTES)
    const key = await scrypt(secret, salt, KEY_BYTES, SCRYPT)
    try {
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(Buffer.from(bytes)), cipher.final()])
      return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body])
    } finally { key.fill(0) }
  }

  async decrypt(bytes) {
    const secret = await this.#secret()
    if (!secret) throw failure('secret-store-unavailable', 'the remote passphrase is not available')
    if (!isPassphraseEnvelope(bytes)) throw failure('passphrase-invalid', 'this secret was not sealed with a passphrase')
    const salt = bytes.subarray(MAGIC.length, MAGIC.length + SALT_BYTES)
    const iv = bytes.subarray(MAGIC.length + SALT_BYTES, MAGIC.length + SALT_BYTES + IV_BYTES)
    const tag = bytes.subarray(MAGIC.length + SALT_BYTES + IV_BYTES, HEADER_BYTES)
    const key = await scrypt(secret, salt, KEY_BYTES, SCRYPT)
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(bytes.subarray(HEADER_BYTES)), decipher.final()])
    } catch { throw failure('passphrase-invalid', 'the remote passphrase does not open this secret') }
    finally { key.fill(0) }
  }
}

/**
 * 无头 Runtime 的选择器：桌面服务可用就用系统凭据存储，否则用口令封装。
 * 按内容决定交给谁解，不在第一次调用时锁死（桌面服务可能比本插件晚启动）：
 * - 口令封装的密文（带 TWPS1 头）只交给口令解；
 * - 其余都是系统凭据存储封的，只交给它解；它此刻不可用就报暂时不可用，不改用口令。
 */
export class RuntimeSecretBox {
  #desktop
  #passphrase

  constructor(desktop, passphrase) { this.#desktop = desktop; this.#passphrase = passphrase }

  async #current() { return (await this.#desktop.available()) ? this.#desktop : this.#passphrase }

  async status() { return (await this.#current()).status() }
  async available() { return (await this.#current()).available() }
  async encrypt(bytes) { return (await this.#current()).encrypt(bytes) }
  async decrypt(bytes) {
    if (isPassphraseEnvelope(bytes)) return this.#passphrase.decrypt(bytes)
    if (!(await this.#desktop.available())) throw failure('secret-store-unavailable', 'system credential storage is not ready yet')
    return this.#desktop.decrypt(bytes)
  }
}
