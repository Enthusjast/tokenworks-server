// 数据迁移（§8.4）：配置、profile、远程口令与凭据文件各自从 schema 1 升到 2。
//
// - 迁移前备份：每个被改写的文件先把原内容存进 stateHome/migration-backups/；
// - 每步有 journal：stateHome/migrations.json 记下每一步改了什么、备份在哪、什么时候做的；先记账再改；
// - 可重复执行：已经是目标 schema 就不再跑，迁移本身也先判断再改；
// - 失败可恢复：一步失败时这一步已做的改动按 journal 逐条还原，journal 里留着失败原因；
// - 回退：tokenworks rollback 与升级失败的回退按 journal 逆序还原，迁移之后又被改过的文件不动；
// - 兼容性：数据 schema 比本版本新的，start 直接拒绝，不去改它。
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const DATA_SCHEMA_VERSION = 2
const JOURNAL_SCHEMA_VERSION = 1

/** kind → 模块；每个 kind 的 from 是它最早认识的 schema。 */
export const MIGRATIONS = Object.freeze([
  { kind: 'config', from: 1, to: 2, module: './migrations/config-001-to-002.mjs' },
  { kind: 'profile', from: 1, to: 2, module: './migrations/profile-001-to-002.mjs' },
  { kind: 'remote', from: 1, to: 2, module: './migrations/remote-001-to-002.mjs' },
  { kind: 'credentials', from: 1, to: 2, module: './migrations/credentials-001-to-002.mjs' },
])

const failure = (code, message) => Object.assign(new Error(message), { code })
const sha256 = text => createHash('sha256').update(text).digest('hex')

export const migrationJournalFile = layout => path.join(layout.stateHome, 'migrations.json')

const emptyJournal = () => ({ schemaVersion: JOURNAL_SCHEMA_VERSION, versions: {}, steps: [], failure: null })

export async function readMigrationJournal(layout) {
  try {
    const raw = JSON.parse(await readFile(migrationJournalFile(layout), 'utf8'))
    if (raw?.schemaVersion !== JOURNAL_SCHEMA_VERSION || raw.versions === null || typeof raw.versions !== 'object' || !Array.isArray(raw.steps)) return emptyJournal()
    return raw
  } catch { return emptyJournal() }
}

async function writeMigrationJournal(layout, journal) {
  await mkdir(layout.stateHome, { recursive: true, mode: 0o700 })
  const file = migrationJournalFile(layout)
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(journal, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, file)
}

/** journal 里记着的最高数据 schema；没有记录就是 1。 */
export function journalSchemaVersion(journal) {
  return Math.max(1, ...Object.values(journal.versions).filter(Number.isInteger))
}

/** 数据是不是比本版本新；是就抛 data-newer（start 拒绝启动，不去改它）。 */
export async function assertDataCompatible(layout) {
  const newest = journalSchemaVersion(await readMigrationJournal(layout))
  if (newest > DATA_SCHEMA_VERSION) {
    throw failure('data-newer', `数据已经迁移到 schema ${newest}，本版本只认到 ${DATA_SCHEMA_VERSION}；升级到匹配的版本，或用 tokenworks rollback 还原数据备份。`)
  }
  return newest
}

/** 一步迁移能用的助手：只经它们改数据，框架据此记账、备份和还原。 */
function contextFor(layout, journal, step) {
  const save = () => writeMigrationJournal(layout, journal)
  return {
    layout,
    note: text => { step.notes.push(text) },
    /** 改写一个文件：原内容先备份（原来没有就记 null），写完记下新内容的摘要；权限保持原样。 */
    async rewrite(file, content) {
      const info = await stat(file).catch(error => { if (error?.code === 'ENOENT') return null; throw error })
      let backup = null
      if (info !== null) {
        await mkdir(path.join(layout.stateHome, 'migration-backups'), { recursive: true, mode: 0o700 })
        backup = path.join('migration-backups', `${step.kind}-${sha256(file).slice(0, 16)}.bak`)
        await writeFile(path.join(layout.stateHome, backup), await readFile(file, 'utf8'), { mode: 0o600 })
      }
      step.changes.push({ type: 'write', file, backup, afterSha256: sha256(content) })
      await save()
      const temporary = `${file}.${randomUUID()}.tmp`
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(temporary, content, { mode: info === null ? 0o600 : info.mode & 0o777 })
      await rename(temporary, file)
    },
    /** 把文件或目录的权限改成 mode；不存在或已经是这个权限时什么也不做。 */
    async setMode(file, mode) {
      const info = await stat(file).catch(error => { if (error?.code === 'ENOENT') return null; throw error })
      if (info === null || (info.mode & 0o777) === mode) return false
      step.changes.push({ type: 'mode', file, before: info.mode & 0o777, after: mode })
      await save()
      await chmod(file, mode)
      return true
    },
  }
}

/** 还原一条改动；迁移之后又被改过（或已经还原过）的文件不动，返回 false。 */
async function undoChange(layout, change) {
  if (change.type === 'mode') {
    await chmod(change.file, change.before).catch(error => { if (error?.code !== 'ENOENT') throw error })
    return true
  }
  const current = await readFile(change.file, 'utf8').catch(error => { if (error?.code === 'ENOENT') return null; throw error })
  if (current === null || sha256(current) !== change.afterSha256) return false
  if (typeof change.backup !== 'string') { await rm(change.file, { force: true }); return true }
  const mode = (await stat(change.file)).mode & 0o777
  const temporary = `${change.file}.${randomUUID()}.tmp`
  await writeFile(temporary, await readFile(path.join(layout.stateHome, change.backup), 'utf8'), { mode })
  await rename(temporary, change.file)
  return true
}

/** 逆序还原一步的全部改动，删掉它的备份；返回没能还原的文件。 */
async function undoStep(layout, step) {
  const skipped = []
  for (const change of [...step.changes].reverse()) {
    if (!(await undoChange(layout, change).catch(() => false))) skipped.push(change.file)
  }
  for (const change of step.changes) {
    if (typeof change.backup === 'string') await rm(path.join(layout.stateHome, change.backup), { force: true }).catch(() => {})
  }
  return skipped
}

/**
 * 把落后的数据迁到当前 schema。已经是最新就什么都不做。
 * @param {{log?: (line: string) => void, migrations?: typeof MIGRATIONS}} [options] migrations 只给测试替换用
 * @returns {Promise<{applied: string[], versions: Record<string, number>}>}
 */
export async function runMigrations(layout, { log = () => {}, migrations = MIGRATIONS } = {}) {
  await assertDataCompatible(layout)
  const journal = await readMigrationJournal(layout)
  const applied = []
  for (const migration of migrations) {
    const current = journal.versions[migration.kind] ?? migration.from
    if (current >= migration.to) continue
    const step = { kind: migration.kind, from: current, to: migration.to, at: new Date().toISOString(), notes: [], changes: [] }
    journal.steps.push(step)
    journal.failure = null
    await writeMigrationJournal(layout, journal)
    try {
      const { migrate } = await import(migration.module)
      await migrate(contextFor(layout, journal, step))
    } catch (error) {
      await undoStep(layout, step)
      journal.steps = journal.steps.filter(entry => entry !== step)
      journal.failure = { kind: migration.kind, at: new Date().toISOString(), message: error?.message ?? String(error) }
      await writeMigrationJournal(layout, journal)
      throw failure('migration-failed', `数据迁移 ${migration.kind} ${current}→${migration.to} 失败：${error?.message ?? error}`)
    }
    journal.versions[migration.kind] = migration.to
    await writeMigrationJournal(layout, journal)
    applied.push(migration.kind)
    log(`数据迁移 ${migration.kind} ${current}→${migration.to}${step.notes.length > 0 ? `：${step.notes.join('；')}` : ''}`)
  }
  return { applied, versions: { ...journal.versions } }
}

/**
 * 按 journal 逆序还原全部迁移，数据回到最早认识的 schema。
 * @returns {Promise<{restored: number, skipped: string[]}>} skipped 是迁移之后又被改过、没有还原的文件
 */
export async function restoreMigrations(layout) {
  const journal = await readMigrationJournal(layout)
  let restored = 0
  const skipped = []
  for (const step of [...journal.steps].reverse()) {
    for (const change of [...step.changes].reverse()) {
      if (await undoChange(layout, change).catch(() => false)) restored += 1
      else skipped.push(change.file)
    }
    for (const change of step.changes) {
      if (typeof change.backup === 'string') await rm(path.join(layout.stateHome, change.backup), { force: true }).catch(() => {})
    }
  }
  if (journal.steps.length > 0 || Object.keys(journal.versions).length > 0 || journal.failure !== null) {
    journal.steps = []
    journal.versions = {}
    journal.failure = null
    await writeMigrationJournal(layout, journal)
  }
  return { restored, skipped }
}
