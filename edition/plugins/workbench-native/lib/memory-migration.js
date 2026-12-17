// 0.2.109 的本地记忆在 <旧数据目录>/memory.sqlite3（@eduwork/dsh-memory 0.1.x，存储域 local_memory v1）。新版的同一插件
// 把记忆存在官方 JSON 存储里，这里把旧记录读出来，交给插件的 importData（与在设置里导入记忆同一入口，相同内容合并）。
// 旧文件不改：连同未合并的 -wal 复制到临时目录再打开。每个数据目录只做一次，读写失败的最多再试两次。
import { copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const MARKER = '.tokenworks-memory-migration.json'
const MAX_ATTEMPTS = 3
const MAX_RECORDS = 10_000
// importData 只收 8 MB 以内的文档；分批送，每批留出余量。
const BATCH_BYTES = 6_000_000

async function readState(path, key) {
  try {
    const row = JSON.parse(await readFile(path, 'utf8'))
    if (row?.schemaVersion !== 1) throw Error('unexpected')
    // 换了来源（key 不同）就从头再做一次。
    if ((row.key ?? null) !== key) return { attempts: 0, done: false }
    return { attempts: Number.isInteger(row.attempts) ? row.attempts : 0, done: row.done === true }
  } catch { return { attempts: 0, done: false } }
}

const regularFile = async path => { try { const info = await lstat(path); return info.isFile() && !info.isSymbolicLink() } catch { return false } }

/**
 * 读出旧版的记忆记录。文件不是旧插件的库、或没有记录时返回空数组。
 * @param {string} database 旧版 memory.sqlite3 的副本（会被打开读写，不要传原文件）。
 * @returns {Promise<object[]>}
 */
export async function readLegacyMemories(database) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(database)
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name))
    if (!tables.has('u_local_memory_records')) return []
    const rows = []
    for (const { value } of db.prepare('SELECT value FROM u_local_memory_records ORDER BY key LIMIT ?').all(MAX_RECORDS)) {
      try {
        const record = JSON.parse(value)
        if (record && typeof record === 'object' && !Array.isArray(record) && typeof record.content === 'string' && record.content.trim()) rows.push(record)
      } catch { /* 坏的一行不影响其他记录 */ }
    }
    return rows
  } finally { db.close() }
}

/**
 * 把旧版的本地记忆导入新数据目录。
 * @param {{home:string, findSource:() => Promise<string|null>, importData:(document:string) => Promise<{imported?:number, merged?:number, skipped?:number}>, log?:(message:string) => void, marker?:string, key?:string|null, label?:string}} options
 *   importData 为记忆插件 localMemories 服务的同名方法。marker、key、label 供别的来源复用（见 index.js 用户自装的记忆插件）：
 *   各自的完成记录、来源标识（变了就再做一次）、日志里的名字。
 * @returns {Promise<{found:number, imported:number, merged:number, skipped:number, failed:number}|null>} 没有做（已做过、没有旧数据）时为 null。
 */
export async function migrateLegacyMemories({ home, findSource, importData, log = () => {}, marker: markerName = MARKER, key = null, label = 'memories' }) {
  const marker = join(home, markerName), state = await readState(marker, key)
  if (state.done) return null
  const source = await findSource()
  if (!source) return null
  const result = { found: 0, imported: 0, merged: 0, skipped: 0, failed: 0 }
  const original = join(source, 'memory.sqlite3')
  if (await regularFile(original)) {
    const scratch = join(home, `.memory-migration-${randomUUID()}`)
    try {
      await mkdir(scratch, { recursive: true })
      const copy = join(scratch, 'memory.sqlite3')
      await copyFile(original, copy)
      if (await regularFile(`${original}-wal`)) await copyFile(`${original}-wal`, `${copy}-wal`)
      const records = await readLegacyMemories(copy)
      result.found = records.length
      let batch = [], bytes = 0
      const send = async () => {
        if (!batch.length) return
        try {
          const outcome = await importData(JSON.stringify({ format: 'dsh-local-memory', version: 2, records: batch }))
          result.imported += outcome?.imported ?? 0; result.merged += outcome?.merged ?? 0; result.skipped += outcome?.skipped ?? 0
        } catch { result.failed += batch.length }
        batch = []; bytes = 0
      }
      for (const record of records) {
        const size = Buffer.byteLength(JSON.stringify(record))
        if (size > BATCH_BYTES) { result.skipped++; continue }
        if (bytes + size > BATCH_BYTES) await send()
        batch.push(record); bytes += size
      }
      await send()
    } catch { result.failed++ }
    finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}) }
  }
  const attempts = state.attempts + 1, done = result.failed === 0 || attempts >= MAX_ATTEMPTS
  await writeFile(marker, JSON.stringify({ schemaVersion: 1, ...(key === null ? {} : { key }), attempts, done, ...result }) + '\n', { mode: 0o600 }).catch(() => {})
  log(`tokenworks-import: ${label} found=${result.found} imported=${result.imported} merged=${result.merged} skipped=${result.skipped} failed=${result.failed}`)
  return result
}
