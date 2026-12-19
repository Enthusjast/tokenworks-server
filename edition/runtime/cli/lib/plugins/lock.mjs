// TokenWorks 自己的插件 lockfile（计划 §11.1 第 6 步）：
// `<dataHome>/plugins/lock.json`，目录 0700、文件 0600，原子写入（临时文件 + 改名）。
// DSH 自己没有 lockfile：装了什么版本、从哪来、文件哈希与权限声明都记在这里。
import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { failure } from '../errors.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'

export const LOCK_SCHEMA_VERSION = 1

export const pluginsDirectory = layout => path.join(layout.dataHome, 'plugins')
export const lockFile = layout => path.join(pluginsDirectory(layout), 'lock.json')

const emptyLock = () => ({ schemaVersion: LOCK_SCHEMA_VERSION, plugins: {} })

/** 读 lockfile；不存在就是空的；存在但读不懂就拒绝（不拿坏掉的记录覆盖）。 */
export async function readLock(layout) {
  let text
  try { text = await readFile(lockFile(layout), 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') return emptyLock()
    throw error
  }
  let parsed
  try { parsed = JSON.parse(text) } catch { throw failure('lock-invalid', `插件 lockfile 读不了：${lockFile(layout)}`) }
  if (parsed?.schemaVersion !== LOCK_SCHEMA_VERSION || parsed.plugins === null || typeof parsed.plugins !== 'object' || Array.isArray(parsed.plugins)) {
    throw failure('lock-invalid', `插件 lockfile 的格式不对：${lockFile(layout)}`)
  }
  return { schemaVersion: LOCK_SCHEMA_VERSION, plugins: { ...parsed.plugins } }
}

export async function writeLock(layout, lock) {
  const directory = await ensurePrivateDir(pluginsDirectory(layout))
  const file = path.join(directory, 'lock.json')
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify({ schemaVersion: LOCK_SCHEMA_VERSION, plugins: lock.plugins }, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, file)
  return file
}

/** 记一个插件；`entry === null` 表示删掉这一条。 */
export async function writeLockEntry(layout, name, entry) {
  const lock = await readLock(layout)
  if (entry === null) delete lock.plugins[name]
  else lock.plugins[name] = entry
  await writeLock(layout, lock)
  return lock
}
