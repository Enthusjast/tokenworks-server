// rollback（§8.2）：把 current 换成 versions/ 里保留着的另一版，并按迁移 journal 还原数据。
// 目标比当前旧才还原数据；去更新的版本不动数据。实例在跑就按原来的参数重启，停着就保持停着。
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { withOperationLock } from '../lock.mjs'
import { restoreMigrations } from '../migrations.mjs'
import { parseOptions } from '../options.mjs'
import { resolve } from '../paths.mjs'
import { writeUpdateJournal } from '../update-journal.mjs'
import { versions } from './doctor.mjs'
import { bringUp, captureRuntime, switchCurrent } from './update.mjs'

const out = line => process.stdout.write(`${line}\n`)
const err = line => process.stderr.write(`${line}\n`)

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  const answer = await new Promise(resolveQuestion => rl.question(question, resolveQuestion))
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

/** 版本号从新到旧排（数字段按数值比：0.3.10 在 0.3.9 之后）。 */
const newerFirst = (a, b) => b.name.localeCompare(a.name, undefined, { numeric: true })

/** 退出码：0 成功；1 失败；3 另一个操作正在进行。 */
export async function rollback(args) {
  const options = parseOptions(args, { booleans: ['yes'] })
  const layout = resolve()
  if (layout.versionRoot === null) { err('没有找到安装目录。'); return 1 }
  return withOperationLock(layout, () => rollbackUnlocked(layout, options), { command: `rollback ${args.join(' ')}`.trim() })
}

async function rollbackUnlocked(layout, options) {
  const versionsRoot = path.join(layout.prefix, 'versions')
  const current = path.resolve(layout.versionRoot)
  const others = []
  for (const name of await readdir(versionsRoot).catch(() => [])) {
    if (name.startsWith('.')) continue
    const directory = path.join(versionsRoot, name)
    const info = await stat(directory).catch(() => null)
    if (info?.isDirectory() === true && path.resolve(directory) !== current) others.push({ name, directory })
  }
  if (others.length === 0) { err('没有可以回退的版本：versions/ 里只有当前这一版。'); return 1 }
  others.sort(newerFirst)
  const target = others[0]
  const from = await versions(layout)
  const older = target.name.localeCompare(from.version, undefined, { numeric: true }) < 0
  const runtime = await captureRuntime(layout)
  if (options.yes !== true && !(await confirm(`把 ${from.version} 换成 ${target.name}？${older ? '数据会按迁移记录还原。' : ''}[y/N] `))) {
    out('已取消。')
    return 0
  }

  const journal = {
    schemaVersion: 1, oldVersion: from.version, newVersion: target.name, phase: 'switched',
    previousRunning: runtime.running, runtime, startedAt: new Date().toISOString(), failure: null, rollback: null,
  }
  await writeUpdateJournal(layout, journal)
  await switchCurrent(layout.prefix, target.directory)
  const restored = older ? await restoreMigrations(layout) : { restored: 0, skipped: [] }
  journal.phase = 'restarting'
  await writeUpdateJournal(layout, journal)
  const up = runtime.running === true ? await bringUp(target.directory, runtime) : { ok: true }
  if (!up.ok) {
    journal.phase = 'rollback-failed'
    journal.failure = { phase: 'restarting', code: 'health-check', message: `${target.name} 没有起来：${up.reason}`, classification: null, at: new Date().toISOString() }
    journal.rollback = { at: new Date().toISOString(), restoredVersion: target.name, reason: up.reason }
    await writeUpdateJournal(layout, journal)
    err(`已切到 ${target.name}，但它没有起来：${up.reason}。没有再动任何东西；tokenworks doctor 看怎么恢复。`)
    return 1
  }
  journal.phase = 'rolled-back'
  journal.rollback = { at: new Date().toISOString(), restoredVersion: target.name, reason: '手动回退' }
  await writeUpdateJournal(layout, journal)
  out(`已回退到 ${target.name}${runtime.running === true ? '' : '（实例保持停止）'}。`)
  if (restored.skipped.length > 0) out(`有 ${restored.skipped.length} 个文件在迁移之后被改过，没有还原：${restored.skipped.join('、')}`)
  return 0
}
