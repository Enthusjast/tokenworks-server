// 审计日志：一条事件一行 JSON，追加到 `layout.apiAuditFile`。
//
// 不变量：
// 1. 写不成功也不能影响主流程——write 永不抛错、永不拒绝；
// 2. 落盘的字符串一定经过 redact()（凭据不能进审计）；
// 3. 字符串封顶 4 KiB、嵌套封顶 4 层，防止一条事件把磁盘撑爆。
import { chmod, open, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { redact } from '../redact.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'

const MAX_STRING_BYTES = 4 * 1024
const MAX_DEPTH = 4
const TRUNCATION = '…[truncated]'
const DEPTH_MARK = '[max-depth]'
const CIRCULAR_MARK = '[circular]'
const MASK = '***'
// 字段名本身是凭据的（与 redact() 认的 JSON 字段一致）：值整个涂掉，不看它长什么样。
// 逐字段 redact() 只能涂「字符串里写着 ?token=…」这种；`{passphrase:'x'}` 这种必须按字段名处理。
const SENSITIVE_KEY = /^(?:token|access_token|id_token|refresh_token|code|passphrase|client_secret|authorization)$/i

/** 按字节截断，且不会把一个多字节字符切成两半。 */
function capString(text) {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= MAX_STRING_BYTES) return text
  let end = MAX_STRING_BYTES - Buffer.byteLength(TRUNCATION, 'utf8')
  // 落点必须在字符边界上：接着的字节是续字节（10xxxxxx）就往回退。
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1
  return `${bytes.subarray(0, end).toString('utf8')}${TRUNCATION}`
}

function sanitize(value, depth, ancestors) {
  if (typeof value === 'string') return capString(redact(value))
  if (value === null) return null
  const kind = typeof value
  if (kind === 'number' || kind === 'boolean') return Number.isFinite(value) || kind === 'boolean' ? value : null
  if (kind === 'bigint') return capString(redact(String(value)))
  if (kind !== 'object') return undefined // function / symbol / undefined：JSON 本来就存不下
  if (depth > MAX_DEPTH) return DEPTH_MARK
  if (ancestors.has(value)) return CIRCULAR_MARK
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map(item => {
        const safe = sanitize(item, depth + 1, ancestors)
        return safe === undefined ? null : safe
      })
    }
    const output = {}
    for (const [key, item] of Object.entries(value)) {
      const safeKey = capString(redact(key))
      if (SENSITIVE_KEY.test(key.trim())) { output[safeKey] = MASK; continue }
      const safe = sanitize(item, depth + 1, ancestors)
      if (safe !== undefined) output[safeKey] = safe
    }
    return output
  } finally { ancestors.delete(value) }
}

function buildLine(event, fields, at) {
  const safeFields = sanitize(fields ?? {}, 0, new Set())
  const safeEvent = sanitize(String(event ?? ''), 1, new Set())
  // fields 不是普通对象（数组、字符串）时别让展开把下标变成字段名。
  const spread = safeFields !== null && typeof safeFields === 'object' && !Array.isArray(safeFields) ? safeFields : { fields: safeFields }
  return JSON.stringify({ at, event: safeEvent, ...spread })
}

/**
 * @param {object} layout
 * @param {{now?: () => number, maxBytes?: number, keep?: number}} [options]
 * @returns {{path: string, write: (event: string, fields?: object) => Promise<void>}}
 *   write 返回的 Promise 永不拒绝；拿到它就能确定这一行已经落盘（或确定写失败了）。
 */
export function createAudit(layout, { now = () => Date.now(), maxBytes = 32 * 1024 * 1024, keep = 3 } = {}) {
  const file = layout.apiAuditFile
  let size = null
  let chain = Promise.resolve()

  async function currentSize() {
    try { return (await stat(file)).size } catch { return 0 }
  }

  async function rotate() {
    if (!Number.isInteger(keep) || keep <= 0) { await rm(file, { force: true }); return }
    for (let index = keep; index >= 2; index -= 1) {
      await rename(`${file}.${index - 1}`, `${file}.${index}`).catch(error => { if (error?.code !== 'ENOENT') throw error })
    }
    await rename(file, `${file}.1`).catch(error => { if (error?.code !== 'ENOENT') throw error })
  }

  async function append(line) {
    const bytes = Buffer.byteLength(line, 'utf8') + 1
    await ensurePrivateDir(path.dirname(file))
    if (size === null) size = await currentSize()
    // 先轮转再写：单行永远不会把文件撑过 maxBytes。
    if (size > 0 && size + bytes > maxBytes) { await rotate(); size = 0 }
    const handle = await open(file, 'a', 0o600)
    try { await handle.writeFile(`${line}\n`) } finally { await handle.close() }
    await chmod(file, 0o600).catch(() => {})
    size += bytes
  }

  const write = (event, fields = {}) => {
    let line
    try { line = buildLine(event, fields, new Date(now()).toISOString()) }
    catch { line = JSON.stringify({ at: new Date().toISOString(), event: 'audit-entry-unserializable' }) }
    const next = chain.then(() => append(line)).catch(() => {})
    chain = next
    return next
  }

  return { path: file, write }
}
