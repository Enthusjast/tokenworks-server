// 插件数据目录里的持久化：电脑身份（两把私钥，经系统凭据存储包装）、已信任的手机、远程状态。
//
// pairing.md §2：私钥不能明文写盘。两把私钥用一把 32 字节的随机包装密钥做 AES-256-GCM 加密后写文件；
// 包装密钥交给 secretBox（桌面的 safeStorage）加密后才落盘。secretBox 不可用时不允许生成或读取身份。
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { writeFileAtomic } from './atomic-write.mjs'

const IDENTITY_FILE = 'identity.json'
const DEVICES_FILE = 'devices.json'
const STATE_FILE = 'state.json'

export class SecretStoreUnavailable extends Error {
  constructor(message = 'system credential storage is unavailable') {
    super(message)
    this.code = 'secret-store-unavailable'
  }
}

/** 电脑身份读不出来，而且不是暂时的：只能由用户在设置页重置（§9.2）。 */
export class IdentityUnreadable extends Error {
  constructor(message = 'the computer identity cannot be read') {
    super(message)
    this.code = 'identity-unreadable'
  }
}

/** 先写临时文件、fsync、再改名，失败时抛出（MOBILE-BRIDGE.md §9.3：移除先落盘再生效）。写法在 edition/shared/atomic-write.mjs。 */
export async function writeAtomic(file, text, mode = 0o600) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFileAtomic(file, text, { mode })
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

function seal(key, plaintext) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

function unseal(key, sealed) {
  const bytes = Buffer.from(sealed, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
}

/** 电脑身份：Ed25519 签名密钥（公钥即 hostId）和 X25519 通道密钥。 */
export class HostIdentity {
  #signing
  #channel

  constructor(signing, channel) {
    this.#signing = signing
    this.#channel = channel
    this.hostId = createPublicKey(signing).export({ format: 'jwk' }).x
    this.channelPublicKey = Buffer.from(createPublicKey(channel).export({ format: 'jwk' }).x, 'base64url')
  }

  get signingPrivateKey() { return this.#signing }

  /** 给通道库用的 32 字节原始私钥副本；用完由调用方清零。 */
  channelPrivateKeyBytes() {
    return Buffer.from(this.#channel.export({ format: 'jwk' }).d, 'base64url')
  }

  static generate() {
    return new HostIdentity(generateKeyPairSync('ed25519').privateKey, generateKeyPairSync('x25519').privateKey)
  }

  /**
   * 读电脑身份（§9.2）。读不出来时绝不自己删（2026-11-27 负责人定）：
   * - 系统凭据存储此刻不可用（桌面服务还没起来）→ SecretStoreUnavailable，稍后重试；
   * - 存储在、但解不开或文件不对（钥匙串锁着、弹窗被拒、换了 Mac、条目被删、文件损坏）→ IdentityUnreadable，
   *   设置页给「重置远程身份」，用户点了才删身份、清手机（RemoteService.resetIdentity）；
   * - 只有开发用的临时密钥随进程过期（identity-expired）时，调用方可以自己重来。
   */
  static async load(directory, secretBox) {
    let record
    try { record = await readJson(path.join(directory, IDENTITY_FILE)) } catch (error) { throw new IdentityUnreadable(`identity file unreadable: ${error?.message ?? error}`) }
    if (!record) return undefined
    if (typeof record !== 'object' || record.version !== 1 || typeof record.wrapping !== 'string') throw new IdentityUnreadable('unknown identity file version')
    if (!(await secretBox.available())) throw new SecretStoreUnavailable()
    let wrapping
    try { wrapping = await secretBox.decrypt(Buffer.from(record.wrapping, 'base64')) } catch (error) {
      if (error?.code === 'identity-expired') throw error
      if (error?.code === 'secret-store-unavailable' || error?.code === 'desktop-services-missing') throw new SecretStoreUnavailable(error.message)
      throw new IdentityUnreadable(`could not unwrap the computer identity: ${error?.message ?? error}`)
    }
    try {
      const signing = createPrivateKey({ key: unseal(wrapping, record.signing), format: 'der', type: 'pkcs8' })
      const channel = createPrivateKey({ key: unseal(wrapping, record.channel), format: 'der', type: 'pkcs8' })
      const identity = new HostIdentity(signing, channel)
      if (identity.hostId !== record.hostId) throw new Error('identity file does not match its key')
      identity.account = typeof record.account === 'string' ? record.account : undefined
      return identity
    } catch (error) {
      throw new IdentityUnreadable(error?.message ?? String(error))
    } finally {
      wrapping.fill(0)
    }
  }

  /** 身份文件里记的 hostId（不用解密）。重置时用它让中继移除旧电脑。 */
  static async recordedHostId(directory) {
    const record = await readJson(path.join(directory, IDENTITY_FILE)).catch(() => undefined)
    return typeof record?.hostId === 'string' ? record.hostId : undefined
  }

  async save(directory, secretBox) {
    if (!(await secretBox.available())) throw new SecretStoreUnavailable()
    const wrapping = randomBytes(32)
    try {
      const record = {
        version: 1,
        hostId: this.hostId,
        account: this.account ?? null,
        wrapping: (await secretBox.encrypt(wrapping)).toString('base64'),
        signing: seal(wrapping, this.#signing.export({ format: 'der', type: 'pkcs8' })),
        channel: seal(wrapping, this.#channel.export({ format: 'der', type: 'pkcs8' })),
      }
      await writeAtomic(path.join(directory, IDENTITY_FILE), `${JSON.stringify(record, null, 2)}\n`)
    } finally {
      wrapping.fill(0)
    }
  }

  static async destroy(directory) {
    await rm(path.join(directory, IDENTITY_FILE), { force: true })
  }
}

/** 已信任的手机。每次改动都先落盘，落盘成功才返回。 */
export class DeviceStore {
  #file
  #devices = new Map()

  constructor(directory) { this.#file = path.join(directory, DEVICES_FILE) }

  async load() {
    const record = await readJson(this.#file)
    this.#devices = new Map((record?.devices ?? []).map(device => [device.deviceId, device]))
    return this
  }

  get(deviceId) { return this.#devices.get(deviceId) }
  list() { return [...this.#devices.values()] }
  get size() { return this.#devices.size }

  async #commit(next) {
    await writeAtomic(this.#file, `${JSON.stringify({ version: 1, devices: [...next.values()] }, null, 2)}\n`)
    this.#devices = next
  }

  async put(device) {
    const next = new Map(this.#devices)
    next.set(device.deviceId, device)
    await this.#commit(next)
  }

  async update(deviceId, patch) {
    const current = this.#devices.get(deviceId)
    if (!current) return
    await this.put({ ...current, ...patch })
  }

  async remove(deviceId) {
    if (!this.#devices.has(deviceId)) return false
    const next = new Map(this.#devices)
    next.delete(deviceId)
    await this.#commit(next)
    return true
  }

  async clear() { await this.#commit(new Map()) }
}

/** 远程开关、电脑名称、放开审批的工作区、接入请求的计数。 */
export class StateStore {
  #file
  value = { enabled: false, name: null, openWorkspaces: [], enrollFailures: 0, enrollBlockedUntil: 0, notices: [] }

  constructor(directory) { this.#file = path.join(directory, STATE_FILE) }

  async load() {
    const record = await readJson(this.#file)
    if (record && typeof record === 'object') this.value = { ...this.value, ...record }
    return this
  }

  async set(patch) {
    const next = { ...this.value, ...patch }
    await writeAtomic(this.#file, `${JSON.stringify(next, null, 2)}\n`)
    this.value = next
  }
}
