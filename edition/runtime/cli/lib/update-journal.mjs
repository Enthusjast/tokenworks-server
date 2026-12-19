// 升级事务的 journal（§8.2）：update、rollback 与 doctor 共用。
//
//   downloading → downloaded → verified → extracted → manifest-verified → switched → restarting → health-check → committed
// （downloading 是清单里那一串之前的起始状态：还没下载完就中断时 journal 停在这里。）
// 失败时 journal 留着（rolled-back、rollback-failed，或停在中途），doctor 据此说明怎么恢复。
import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ensurePrivateDir } from './private-dir.mjs'

export const UPDATE_PHASES = Object.freeze([
  'downloading', 'downloaded', 'verified', 'extracted', 'manifest-verified', 'switched', 'restarting', 'health-check',
  'committed', 'rolled-back', 'rollback-failed',
])
export const TERMINAL_PHASES = new Set(['committed', 'rolled-back', 'rollback-failed'])
/** current 已经切到新版本、还没确认健康的阶段。 */
export const SWITCHED_PHASES = new Set(['switched', 'restarting', 'health-check'])

export const updateJournalFile = layout => path.join(layout.stateHome, 'update-journal.json')

export async function readUpdateJournal(layout) {
  try {
    const raw = JSON.parse(await readFile(updateJournalFile(layout), 'utf8'))
    return raw?.schemaVersion === 1 && typeof raw.phase === 'string' ? raw : null
  } catch { return null }
}

export async function writeUpdateJournal(layout, journal) {
  await ensurePrivateDir(layout.stateHome)
  const file = updateJournalFile(layout)
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(journal, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, file)
}
