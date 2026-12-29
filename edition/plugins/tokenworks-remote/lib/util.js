// 共用的小工具。不依赖第三方包；Node 24 自带 WebSocket 和 Web Crypto。
import { createHash } from 'node:crypto'

// pairing.md §9：2026-12-12 起是 /2（核对码混入电脑在 enroll-pending 里给的 nonce），只接受 2，不兼容 /1。
export const CHANNEL_PROTOCOL = 'tokenworks-channel/2'
export const CHANNEL_VERSION = 2
export const RELAY_PROTOCOL = 'tokenworks-relay/1'
export const PRE_HELLO_HEADER_BYTES = 64 * 1024
export const MAX_BACKLOG_BYTES = 16 * 1024 * 1024
export const LIMITS = Object.freeze({
  maxFrameBytes: 1_048_576,
  maxAttachmentBytes: 10_485_760,
  maxPromptChars: 100_000,
})

export const sha256 = value => createHash('sha256').update(value).digest()

export function decodeBase64url(value, length) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined
  const decoded = Buffer.from(value, 'base64url')
  if (length !== undefined && decoded.length !== length) return undefined
  return decoded.toString('base64url') === value ? decoded : undefined
}

/** relay.md §2：中继基础地址必须是规范形式，逐字比较，不做归一化。开发时允许本机回环的 http。 */
export function canonicalRelayUrl(value) {
  if (typeof value !== 'string') return false
  let url
  try { url = new URL(value) } catch { return false }
  if (url.search || url.hash || url.username || url.password || !url.pathname.endsWith('/')) return false
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) return false
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  return url.toString() === value
}

export function isLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
}

export function websocketUrl(base, suffix) {
  const url = new URL(base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = `${url.pathname}${suffix}`
  return url.toString()
}

export function httpUrl(base, suffix) {
  const url = new URL(base)
  url.pathname = `${url.pathname}${suffix}`
  return url.toString()
}

export function hostPlatform(platform = process.platform) {
  if (platform === 'win32') return 'windows'
  if (platform === 'darwin') return 'macos'
  return 'linux'
}

export function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const onAbort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, milliseconds)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function withTimeout(promise, milliseconds, message = 'Operation timed out') {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(message), { code: 'timeout' })), milliseconds)
      timer.unref?.()
    }),
  ]).finally(() => clearTimeout(timer))
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

export function codePoints(text) {
  let count = 0
  for (const _ of text) count++
  return count
}

const encoder = new TextEncoder()

/** 按码点截断；返回 `{text, truncated}`，长度按 UTF-8 字节限制（companion-v1 §4.3 的 8 KiB）。 */
export function truncateBytes(text, maxBytes) {
  const value = typeof text === 'string' ? text : JSON.stringify(text ?? '')
  if (value.length <= maxBytes && Buffer.byteLength(value) <= maxBytes) return { text: value, truncated: false }
  // 大段工具输出只编码能装入协议上限的前缀。read 是完整码点占用的 UTF-16 单元数。
  const { read } = encoder.encodeInto(value, new Uint8Array(Math.max(0, maxBytes)))
  // 拷贝前缀，避免会话条目长期引用整段原文；保留未配对的代理项和开头的 BOM。
  const prefix = Buffer.from(value.slice(0, read), 'utf16le').toString('utf16le')
  return { text: prefix, truncated: true }
}

/** 重连退避：从 1 秒起每次翻倍，最长 60 秒，带随机抖动（relay.md §10）。 */
export function backoff(attempt) {
  const base = Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6))
  return Math.round(base / 2 + Math.random() * base / 2)
}

export class CompanionError extends Error {
  constructor(code, message, { retryable, details } = {}) {
    super(message)
    this.code = code
    if (retryable !== undefined) this.retryable = retryable
    if (details !== undefined) this.details = details
  }
}
