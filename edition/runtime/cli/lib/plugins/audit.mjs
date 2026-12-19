// 插件审计（计划 §11.1 第 7 步）：`<dataHome>/plugins/audit.jsonl`，只追加，一行一个 JSON。
// 装、卸、回滚、拒绝都记；口令与带凭据的地址永远不写进去。
import { appendFile, chmod, readFile } from 'node:fs/promises'
import path from 'node:path'
import { EXIT } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { redact } from '../redact.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { pluginsDirectory } from './lock.mjs'

export const auditFile = layout => path.join(pluginsDirectory(layout), 'audit.jsonl')

/** 记录里允许出现的字段，顺序固定；其余的多余字段丢掉。 */
const FIELDS = Object.freeze(['time', 'action', 'name', 'version', 'resolved', 'integrity', 'user', 'outcome', 'reason', 'checks'])

/**
 * 追加一条审计记录。
 * @param {object} layout
 * @param {Record<string, unknown>} record
 */
export async function appendAudit(layout, record) {
  await ensurePrivateDir(pluginsDirectory(layout))
  const line = {}
  for (const field of FIELDS) {
    const value = record[field]
    if (value === undefined || value === null) continue
    line[field] = field === 'reason' ? redact(String(value)) : value
  }
  const file = auditFile(layout)
  await appendFile(file, `${JSON.stringify(line)}\n`, { mode: 0o600 })
  await chmod(file, 0o600).catch(() => {})
  return line
}

/** 读全部审计记录；读不懂的行跳过（审计不能因为一行坏数据就查不了）。 */
export async function readAudit(layout) {
  let text
  try { text = await readFile(auditFile(layout), 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const records = []
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) records.push(parsed)
    } catch { /* 坏行跳过。 */ }
  }
  return records
}

/** `tokenworks plugin audit [--json]` */
export async function auditCommand(layout, args) {
  const options = parseMachineOptions(args)
  const records = await readAudit(layout)
  if (options.json === true) {
    emitJson({ ok: true, records })
    return EXIT.ok
  }
  if (records.length === 0) {
    out('还没有插件审计记录。')
    return EXIT.ok
  }
  for (const record of records) {
    out(`${record.time ?? '?'}  ${record.action ?? '?'}  ${record.name ?? '?'}@${record.version ?? '?'}  ${record.outcome ?? '?'}  ${record.user ?? '?'}${record.reason === undefined ? '' : `  ${record.reason}`}`)
  }
  return EXIT.ok
}
