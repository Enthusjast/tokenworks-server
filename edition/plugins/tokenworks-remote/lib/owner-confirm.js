// owner 口令确认（无头 Runtime，docs/planning/TOKENWORKS-RUNTIME.md §10.2 方案 A）。
//
// 扩大远程权限的 5 个动作（切换通道、信任设备、重置身份、解除注册限制、放开工作区）在桌面上由主进程弹原生对话框确认。
// Runtime 没有外壳：改用独立于启动 token 的 owner 口令。口令只存 scrypt 摘要（文件 0600），Host 侧校验。
// 口令不对，confirm 拒绝；连续错 MAX_ATTEMPTS 次，这次确认作废。
//
// 计划 §10.4 追加的加固（手机远程确认中心）：
// - 全局连续失败计数 + 指数退避：第 3 次起锁定，锁定期间 confirm / verify / rotatePassphrase 不跑 scrypt 直接拒绝；
// - 按 kind 和全局的挂起上限，防止确认请求堆满内存；
// - 重复请求合并（dedupeKey，默认按 data 的稳定 JSON），同一个动作只挂一条确认；
// - 成功和失败都写审计（写不进去不影响流程），并通过 onChange 通知确认中心。
//
// 语义降级写在这里：能读状态文件（0600）的同一用户进程同样能冒充网关 owner；口令挡住的是「只有网关凭据、没有口令」的人
// （例如经中继的通道）。要更强的隔离得靠系统密钥环或硬件令牌。
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { stableStringify } from './util.js'
import { writeAtomic } from './store.js'

const scrypt = promisify(scryptCallback)

export const OWNER_CONFIRM_FILE = 'owner-confirm.json'
const DEFAULT_TTL_MS = 300_000
const MIN_TTL_MS = 5_000
const MAX_TTL_MS = 600_000
const MAX_ATTEMPTS = 5
const MAX_HISTORY = 64
const KEY_BYTES = 32
const SALT_BYTES = 16
const MIN_PASSPHRASE_LENGTH = 8
const MAX_PASSPHRASE_LENGTH = 512
const PARAMS = Object.freeze({ N: 32768, r: 8, p: 1 })
const MAXMEM = 64 * 1024 * 1024
/** 同一个 kind 最多挂起几条确认、全局最多挂起几条（计划 §10.4）。 */
const DEFAULT_KIND_PENDING_LIMIT = 3
const DEFAULT_PENDING_LIMIT = 16
/** 全局连续错第 3 次起开始锁定（计划 §10.4）。 */
const LOCKOUT_AFTER_FAILURES = 3
const BACKOFF_BASE_MS = 60_000
const BACKOFF_MAX_MS = 15 * 60_000

const failure = (code, message, details) => Object.assign(new Error(message), { code, ...(details ? { details } : {}) })

/** 第 n 次连续失败后的锁定时长：60 秒起，每次翻倍，最多 15 分钟。 */
export function lockoutMs(failures) {
  if (failures < LOCKOUT_AFTER_FAILURES) return 0
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failures - LOCKOUT_AFTER_FAILURES))
}

export function ownerConfirmFilePath(dataDirectory) { return path.join(dataDirectory, OWNER_CONFIRM_FILE) }

function validParams(params) {
  return Boolean(params) && Number.isInteger(params.N) && params.N >= 16384 && params.N <= 262144 && (params.N & (params.N - 1)) === 0
    && Number.isInteger(params.r) && params.r >= 1 && params.r <= 16
    && Number.isInteger(params.p) && params.p >= 1 && params.p <= 4
}

function canonical(value, bytes) {
  const buffer = Buffer.from(String(value), 'base64')
  return buffer.length === bytes && buffer.toString('base64') === value ? buffer : undefined
}

export class OwnerConfirmation {
  #file
  #ttl
  #now
  #log
  #audit
  #onChange
  #kindPendingLimit
  #pendingLimit
  #entries = new Map()
  /** 全局连续口令错误次数；一次校验通过就清零。 */
  #failures = 0
  #lockedUntil = 0

  /**
   * @param {{file: string, ttlMs?: number, now?: () => number, log?: (level: string, message: string) => void,
   *   audit?: (event: string, fields: object) => Promise<void>, onChange?: (event: { type: string, entry?: object }) => void,
   *   kindPendingLimit?: number, pendingLimit?: number}} options
   */
  constructor({ file, ttlMs = DEFAULT_TTL_MS, now = Date.now, log, audit, onChange, kindPendingLimit = DEFAULT_KIND_PENDING_LIMIT, pendingLimit = DEFAULT_PENDING_LIMIT } = {}) {
    if (typeof file !== 'string' || file.length === 0) throw new Error('owner confirmation needs a file path')
    if (!Number.isInteger(ttlMs) || ttlMs < MIN_TTL_MS || ttlMs > MAX_TTL_MS) throw new Error(`owner confirmation ttlMs must be between ${MIN_TTL_MS} and ${MAX_TTL_MS}`)
    if (!Number.isInteger(kindPendingLimit) || kindPendingLimit < 1) throw new Error('owner confirmation kindPendingLimit must be a positive integer')
    if (!Number.isInteger(pendingLimit) || pendingLimit < 1) throw new Error('owner confirmation pendingLimit must be a positive integer')
    this.#file = file
    this.#ttl = ttlMs
    this.#now = now
    this.#log = log
    this.#audit = audit
    this.#onChange = onChange
    this.#kindPendingLimit = kindPendingLimit
    this.#pendingLimit = pendingLimit
  }

  get file() { return this.#file }

  /** 读摘要文件；权限不是 0600、格式不对都算不可用，不猜。 */
  async #record() {
    let info
    try { info = await stat(this.#file) } catch (error) {
      if (error?.code === 'ENOENT') return { available: false, reason: 'confirm-not-configured' }
      return { available: false, reason: 'confirm-file-unreadable' }
    }
    if (!info.isFile() || (info.mode & 0o077) !== 0) return { available: false, reason: 'confirm-file-permissions' }
    let record
    try { record = JSON.parse(await readFile(this.#file, 'utf8')) } catch { return { available: false, reason: 'confirm-file-invalid' } }
    if (!record || record.version !== 1 || record.algorithm !== 'scrypt' || !validParams(record.params)) return { available: false, reason: 'confirm-file-invalid' }
    const salt = canonical(record.salt, SALT_BYTES), digest = canonical(record.digest, KEY_BYTES)
    if (!salt || !digest) return { available: false, reason: 'confirm-file-invalid' }
    return { available: true, salt, digest, params: record.params }
  }

  async status() {
    const record = await this.#record()
    const base = record.available ? { available: true, file: this.#file } : { available: false, reason: record.reason }
    // 锁定期间多给一个 lockedUntil（ISO），CLI 和 WebUI 据此显示还要等多久。
    return this.#lockedUntil > this.#now() ? { ...base, lockedUntil: new Date(this.#lockedUntil).toISOString() } : base
  }

  async #verify(passphrase, record) {
    if (typeof passphrase !== 'string' || passphrase.length === 0 || passphrase.length > MAX_PASSPHRASE_LENGTH) return false
    const derived = await scrypt(passphrase, record.salt, KEY_BYTES, { ...record.params, maxmem: MAXMEM })
    try { return derived.length === record.digest.length && timingSafeEqual(derived, record.digest) }
    finally { derived.fill(0) }
  }

  #assertLength(passphrase) {
    if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH || passphrase.length > MAX_PASSPHRASE_LENGTH) {
      throw failure('passphrase-too-short', `the owner passphrase must be ${MIN_PASSPHRASE_LENGTH}–${MAX_PASSPHRASE_LENGTH} characters`)
    }
  }

  /** 写审计；审计写不进去绝不能影响确认流程（计划 §10.4）。 */
  #writeAudit(event, fields = {}) {
    if (!this.#audit) return
    try {
      void Promise.resolve(this.#audit(event, fields)).catch(error => this.#log?.('warn', `owner confirmation audit failed: ${error?.message ?? error}`))
    } catch (error) { this.#log?.('warn', `owner confirmation audit failed: ${error?.message ?? error}`) }
  }

  #notify(type, entry) {
    if (!this.#onChange) return
    try { this.#onChange({ type, entry: entry ? this.#view(entry) : undefined }) } catch (error) {
      this.#log?.('warn', `owner confirmation listener failed: ${error?.message ?? error}`)
    }
  }

  #view(entry) {
    return {
      id: entry.id, kind: entry.kind, data: entry.data, state: entry.state, attempts: entry.attempts,
      createdAt: new Date(entry.createdAt).toISOString(), expiresAt: new Date(entry.expiresAt).toISOString(),
    }
  }

  /** 锁定期间直接拒绝，不跑 scrypt（计划 §10.4：指数退避）。 */
  #assertUnlocked() {
    const retryAfterMs = this.#lockedUntil - this.#now()
    if (retryAfterMs <= 0) return
    this.#writeAudit('owner-confirm-locked', { retryAfterMs, failures: this.#failures })
    throw failure('confirm-locked', `too many wrong owner passphrases; try again in ${Math.ceil(retryAfterMs / 1000)} seconds`, { retryAfterMs })
  }

  #registerFailure() {
    this.#failures += 1
    const wait = lockoutMs(this.#failures)
    if (wait > 0) this.#lockedUntil = this.#now() + wait
    return this.#failures
  }

  #registerSuccess() {
    this.#failures = 0
    this.#lockedUntil = 0
  }

  async #write(passphrase) {
    const salt = randomBytes(SALT_BYTES)
    const digest = await scrypt(passphrase, salt, KEY_BYTES, { ...PARAMS, maxmem: MAXMEM })
    try {
      const record = { version: 1, algorithm: 'scrypt', params: PARAMS, salt: salt.toString('base64'), digest: digest.toString('base64') }
      await writeAtomic(this.#file, `${JSON.stringify(record, null, 2)}\n`, 0o600)
    } finally { digest.fill(0) }
  }

  /** 第一次设置：已经有摘要文件时一律拒绝，换口令走 rotatePassphrase。 */
  async setPassphrase(passphrase) {
    this.#assertLength(passphrase)
    const existing = await stat(this.#file).catch(error => {
      if (error?.code === 'ENOENT') return undefined
      throw failure('confirm-file-unreadable', 'the owner confirmation file cannot be read')
    })
    if (existing) throw failure('confirm-already-configured', 'an owner passphrase is already configured; rotate it with the current passphrase')
    await this.#write(passphrase)
    return this.status()
  }

  async rotatePassphrase(current, next) {
    this.#assertLength(next)
    this.#assertUnlocked()
    const record = await this.#record()
    if (!record.available) throw failure('confirm-unavailable', `owner confirmation is not available (${record.reason})`)
    if (!(await this.#verify(current, record))) {
      const failures = this.#registerFailure()
      this.#writeAudit('owner-confirm-rejected', { failures })
      this.#notify('rejected')
      throw failure('confirm-rejected', 'wrong owner passphrase')
    }
    this.#registerSuccess()
    await this.#write(next)
    this.#writeAudit('owner-confirm-allowed', { rotated: true })
    return this.status()
  }

  /** 不针对某条确认的口令校验（确认中心用它确认手机接入等不带条目的动作）。和 confirm 共用全局失败计数和审计。 */
  async verify(passphrase) {
    this.#assertUnlocked()
    const record = await this.#record()
    if (!record.available) throw failure('confirm-unavailable', `owner confirmation is not available (${record.reason})`)
    if (!(await this.#verify(passphrase, record))) {
      const failures = this.#registerFailure()
      this.#writeAudit('owner-confirm-rejected', { failures })
      this.#notify('rejected')
      throw failure('confirm-rejected', 'wrong owner passphrase')
    }
    this.#registerSuccess()
    this.#writeAudit('owner-confirm-allowed', {})
    this.#notify('confirmed')
    return { verified: true }
  }

  /**
   * 发起一次确认：挂起，直到有人带口令确认、取消或超时。
   * @param {string} kind 确认种类（set-channel / trust-device / reset-identity / clear-enroll-block / open-workspace / approval-escalation）
   * @param {object} [data] 给确认人看的说明（设备名、验证码、工作区标题等）
   * @param {{dedupeKey?: string}} [options] 同一个 kind + dedupeKey 已有挂起的确认时，直接返回那一条
   */
  async request(kind, data = {}, { dedupeKey } = {}) {
    const key = dedupeKey ?? stableStringify(data ?? {})
    const duplicate = this.#duplicate(kind, key)
    if (duplicate) return duplicate.settled
    const status = await this.status()
    if (!status.available) throw failure('confirm-unavailable', `owner confirmation is not available (${status.reason})`)
    // status() 是异步的：等它的这段时间里可能已经有人登记了同一条。
    const merged = this.#duplicate(kind, key)
    if (merged) return merged.settled
    const pending = [...this.#entries.values()].filter(entry => entry.state === 'pending')
    if (pending.filter(entry => entry.kind === kind).length >= this.#kindPendingLimit) {
      throw failure('confirm-limit', `too many pending ${kind} confirmations`)
    }
    if (pending.length >= this.#pendingLimit) throw failure('confirm-limit', 'too many pending confirmations')
    const id = randomBytes(16).toString('base64url')
    const createdAt = this.#now()
    const entry = { id, kind, data, dedupeKey: key, state: 'pending', createdAt, expiresAt: createdAt + this.#ttl, attempts: 0 }
    const settled = new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject })
    entry.settled = settled
    entry.timer = setTimeout(() => this.#settle(entry, 'expired', failure('confirm-expired', 'the confirmation expired before it was approved')), this.#ttl)
    entry.timer.unref?.()
    this.#entries.set(id, entry)
    this.#prune()
    this.#log?.('info', `owner confirmation requested: ${kind}`)
    this.#writeAudit('owner-confirm-requested', { id, kind })
    this.#notify('requested', entry)
    return settled
  }

  #duplicate(kind, key) {
    for (const entry of this.#entries.values()) if (entry.state === 'pending' && entry.kind === kind && entry.dedupeKey === key) return entry
    return undefined
  }

  list() { return [...this.#entries.values()].map(entry => this.#view(entry)) }

  async confirm(id, passphrase) {
    const entry = this.#entries.get(id)
    if (!entry) throw failure('confirm-unknown', 'this confirmation is no longer available')
    if (entry.state !== 'pending') throw failure('confirm-expired', `this confirmation is already ${entry.state}`)
    if (this.#now() >= entry.expiresAt) {
      const error = failure('confirm-expired', 'the confirmation expired before it was approved')
      this.#settle(entry, 'expired', error)
      throw error
    }
    this.#assertUnlocked()
    const record = await this.#record()
    if (!record.available) throw failure('confirm-unavailable', `owner confirmation is not available (${record.reason})`)
    if (!(await this.#verify(passphrase, record))) {
      entry.attempts += 1
      const failures = this.#registerFailure()
      this.#writeAudit('owner-confirm-rejected', { id, kind: entry.kind, failures, attempts: entry.attempts })
      this.#notify('rejected', entry)
      if (entry.attempts >= MAX_ATTEMPTS) {
        const error = failure('confirm-rejected', 'too many wrong passphrases; the confirmation was cancelled')
        this.#settle(entry, 'failed', error)
        throw error
      }
      throw failure('confirm-rejected', 'wrong owner passphrase')
    }
    this.#registerSuccess()
    this.#settle(entry, 'confirmed')
    return { id, kind: entry.kind, state: entry.state }
  }

  cancel(id, state = 'cancelled') {
    const entry = this.#entries.get(id)
    if (!entry) throw failure('confirm-unknown', 'this confirmation is no longer available')
    if (entry.state !== 'pending') throw failure('confirm-expired', `this confirmation is already ${entry.state}`)
    this.#settle(entry, state, failure('confirm-cancelled', 'the confirmation was cancelled'))
    return { id, kind: entry.kind, state: entry.state }
  }

  /** 宿主退出：所有挂起的确认按取消结束，调用方不会一直挂着。 */
  close() {
    for (const entry of [...this.#entries.values()]) this.#settle(entry, 'cancelled', failure('confirm-cancelled', 'the host stopped before the confirmation was approved'))
  }

  #settle(entry, state, error) {
    if (entry.state !== 'pending') return
    entry.state = state
    clearTimeout(entry.timer)
    if (error) entry.reject(error)
    else entry.resolve()
    this.#prune()
    const fields = { id: entry.id, kind: entry.kind }
    if (state === 'confirmed') { this.#writeAudit('owner-confirm-allowed', fields); this.#notify('confirmed', entry) }
    else if (state === 'cancelled') { this.#writeAudit('owner-confirm-cancelled', fields); this.#notify('cancelled', entry) }
    else if (state === 'expired') { this.#writeAudit('owner-confirm-expired', fields); this.#notify('expired', entry) }
    else if (state === 'failed') { this.#writeAudit('owner-confirm-failed', fields); this.#notify('failed', entry) }
  }

  #prune() {
    if (this.#entries.size <= MAX_HISTORY) return
    const ordered = [...this.#entries.values()].sort((left, right) => left.createdAt - right.createdAt)
    for (const entry of ordered) {
      if (this.#entries.size <= MAX_HISTORY) break
      if (entry.state === 'pending') continue
      this.#entries.delete(entry.id)
    }
  }
}
