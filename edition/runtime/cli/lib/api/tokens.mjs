// Runtime API 的作用域令牌（/runtime/v1 的鉴权）。
//
// 口令（secret）只在创建时返回一次：磁盘上只留 sha256，明文与哈希都不进日志、不进列表。
// 存储文件 `layout.apiTokensFile` = {schemaVersion:1, tokens:[{…record, hash}]}，原子写、0600。
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, open, readFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { failure } from '../errors.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'

/** 全部作用域：令牌只能拿到这里面的子集。 */
export const SCOPES = Object.freeze(['runs:read', 'runs:write', 'runs:cancel', 'events:read', 'artifacts:read', 'approvals:read', 'approvals:write'])

/** 令牌最长有效期（秒）。null 表示不过期。 */
export const MAX_TTL_SECONDS = 90 * 24 * 3600

const STORE_SCHEMA_VERSION = 1
const SECRET_PATTERN = /^twrt_(tok_[0-9a-f]{16})_[A-Za-z0-9_-]+$/
const HASH_PATTERN = /^[0-9a-f]{64}$/
/** lastUsedAt 最多每 60 秒落一次盘：鉴权是热路径，不能每次请求都重写令牌文件。 */
const LAST_USED_INTERVAL_MS = 60_000

/** 写队列：同一个文件上的读-改-写必须串行，否则并发创建/吊销会互相覆盖。 */
const writeQueues = new Map()

function enqueue(file, task) {
  const previous = writeQueues.get(file) ?? Promise.resolve()
  const run = previous.then(task)
  const settled = run.then(() => {}, () => {})
  writeQueues.set(file, settled)
  settled.then(() => { if (writeQueues.get(file) === settled) writeQueues.delete(file) })
  return run
}

async function readStore(layout) {
  let raw
  try { raw = await readFile(layout.apiTokensFile, 'utf8') }
  catch (error) {
    // 没有文件 = 还没有任何令牌；别的错误（权限、目录不存在）照常抛。
    if (error?.code === 'ENOENT') return { tokens: [] }
    throw error
  }
  let parsed
  try { parsed = JSON.parse(raw) }
  catch { throw failure('token-store-corrupt', '令牌存储文件不是合法的 JSON') }
  if (parsed?.schemaVersion !== STORE_SCHEMA_VERSION || !Array.isArray(parsed.tokens)) {
    throw failure('token-store-corrupt', '令牌存储文件的结构不对')
  }
  for (const entry of parsed.tokens) {
    // 形状不对的条目一律当整份存储损坏：宁可拒绝服务，也不能靠猜着放行。
    if (typeof entry?.id !== 'string' || !/^tok_[0-9a-f]{16}$/.test(entry.id)
      || typeof entry?.hash !== 'string' || !HASH_PATTERN.test(entry.hash)
      || !Array.isArray(entry?.scopes)) {
      throw failure('token-store-corrupt', '令牌存储文件里有条目缺字段')
    }
  }
  return { tokens: parsed.tokens }
}

async function writeStore(layout, store) {
  await ensurePrivateDir(path.dirname(layout.apiTokensFile))
  const temporary = `${layout.apiTokensFile}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify({ schemaVersion: STORE_SCHEMA_VERSION, tokens: store.tokens }, null, 2)}\n`)
    await handle.sync()
  } finally { await handle.close() }
  await rename(temporary, layout.apiTokensFile)
  await chmod(layout.apiTokensFile, 0o600)
}

/** 对外的记录形状：永远不带 hash。 */
function publicRecord(entry) {
  return {
    id: entry.id,
    name: typeof entry.name === 'string' ? entry.name : '',
    scopes: Array.isArray(entry.scopes) ? [...entry.scopes] : [],
    workspaceRoots: Array.isArray(entry.workspaceRoots) ? [...entry.workspaceRoots] : null,
    createdAt: entry.createdAt ?? null,
    expiresAt: entry.expiresAt ?? null,
    lastUsedAt: entry.lastUsedAt ?? null,
    revokedAt: entry.revokedAt ?? null,
  }
}

/**
 * 解析作用域列表：'a,b' → ['a','b']。
 * 未知、重复、空项、空列表都拒绝——作用域写错等于把权限给错人。
 */
export function parseScopes(value) {
  const raw = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : null
  if (raw === null) throw failure('invalid-scope', '作用域必须是逗号分隔的字符串或字符串数组')
  const scopes = []
  for (const item of raw) {
    const scope = typeof item === 'string' ? item.trim() : ''
    if (scope.length === 0) throw failure('invalid-scope', '作用域不能为空')
    if (!SCOPES.includes(scope)) throw failure('invalid-scope', `未知作用域：${scope}`)
    if (scopes.includes(scope)) throw failure('invalid-scope', `作用域重复：${scope}`)
    scopes.push(scope)
  }
  if (scopes.length === 0) throw failure('invalid-scope', '至少要有一个作用域')
  return scopes
}

function sameHash(stored, secret) {
  const expected = Buffer.from(stored, 'hex')
  const actual = createHash('sha256').update(secret, 'utf8').digest()
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/**
 * 新建令牌。secret 只在这里返回一次，之后磁盘上只有它的 sha256。
 * @param {object} layout
 * @param {{name: string, scopes: string|string[], ttlSeconds?: number|null, workspaceRoots?: string[]|null, now?: number}} options
 * @returns {Promise<{record: object, secret: string}>}
 */
export async function createToken(layout, { name, scopes, ttlSeconds = null, workspaceRoots = null, now = Date.now() } = {}) {
  const tokenName = typeof name === 'string' ? name.trim() : ''
  if (tokenName.length === 0 || tokenName.length > 200) throw failure('invalid-token-name', '令牌名必须是非空字符串（最长 200 个字符）')
  const scopeList = parseScopes(scopes)
  if (ttlSeconds !== null && ttlSeconds !== undefined) {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > MAX_TTL_SECONDS) {
      throw failure('invalid-ttl', `有效期必须是 1 到 ${MAX_TTL_SECONDS} 秒之间的整数`)
    }
  }
  let roots = null
  if (workspaceRoots !== null && workspaceRoots !== undefined) {
    if (!Array.isArray(workspaceRoots)) throw failure('invalid-workspace-root', 'workspaceRoots 必须是绝对路径数组')
    roots = workspaceRoots.map(root => {
      if (typeof root !== 'string' || !path.isAbsolute(root)) throw failure('invalid-workspace-root', 'workspaceRoots 里的每一项都必须是绝对路径')
      return root
    })
  }
  const id = `tok_${randomBytes(8).toString('hex')}`
  const secret = `twrt_${id}_${randomBytes(32).toString('base64url')}`
  const createdAt = new Date(now).toISOString()
  const record = {
    id,
    name: tokenName,
    scopes: scopeList,
    workspaceRoots: roots,
    createdAt,
    expiresAt: Number.isInteger(ttlSeconds) ? new Date(now + ttlSeconds * 1000).toISOString() : null,
    lastUsedAt: null,
    revokedAt: null,
  }
  const hash = createHash('sha256').update(secret, 'utf8').digest('hex')
  await enqueue(layout.apiTokensFile, async () => {
    const store = await readStore(layout)
    store.tokens.push({ ...record, hash })
    await writeStore(layout, store)
  })
  return { record, secret }
}

/** 全部令牌（不含 hash），新的在前。 */
export async function listTokens(layout) {
  const store = await readStore(layout)
  return store.tokens
    .map(publicRecord)
    .sort((left, right) => {
      const leftAt = left.createdAt ?? ''
      const rightAt = right.createdAt ?? ''
      if (leftAt !== rightAt) return leftAt < rightAt ? 1 : -1
      return left.id < right.id ? 1 : left.id > right.id ? -1 : 0
    })
}

/** 吊销令牌；重复吊销保留第一次的时间。 */
export async function revokeToken(layout, id, now = Date.now()) {
  const record = await enqueue(layout.apiTokensFile, async () => {
    const store = await readStore(layout)
    const entry = store.tokens.find(token => token.id === id)
    if (entry === undefined) throw failure('no-such-token', `没有这个令牌：${id}`)
    if (typeof entry.revokedAt !== 'string') entry.revokedAt = new Date(now).toISOString()
    await writeStore(layout, store)
    return publicRecord(entry)
  })
  return record
}

/**
 * 校验口令。
 * @returns {Promise<{record: object}|{record: null, reason: 'unknown'|'revoked'|'expired'}>}
 */
export async function verifyToken(layout, secret, now = Date.now()) {
  if (typeof secret !== 'string') return { record: null, reason: 'unknown' }
  const match = SECRET_PATTERN.exec(secret)
  if (match === null) return { record: null, reason: 'unknown' }
  const store = await readStore(layout)
  const entry = store.tokens.find(token => token.id === match[1])
  // 口令形状对但哈希对不上（文件被改过）也说 unknown：不向调用方泄露存储里的细节。
  if (entry === undefined || !sameHash(entry.hash, secret)) return { record: null, reason: 'unknown' }
  if (typeof entry.revokedAt === 'string') return { record: null, reason: 'revoked' }
  if (typeof entry.expiresAt === 'string' && Date.parse(entry.expiresAt) <= now) return { record: null, reason: 'expired' }

  const record = publicRecord(entry)
  const stale = record.lastUsedAt === null || now - Date.parse(record.lastUsedAt) >= LAST_USED_INTERVAL_MS
  if (!stale) return { record }
  const stamp = new Date(now).toISOString()
  try {
    await enqueue(layout.apiTokensFile, async () => {
      const fresh = await readStore(layout)
      const target = fresh.tokens.find(token => token.id === entry.id)
      if (target === undefined) return
      target.lastUsedAt = stamp
      await writeStore(layout, fresh)
    })
    record.lastUsedAt = stamp
  } catch {
    // 记不上使用时间不影响鉴权结果：令牌本身是好的。
  }
  return { record }
}
