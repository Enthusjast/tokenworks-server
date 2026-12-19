// rollback（§8.2、§9.1）：把 current 换成 versions/ 里保留着的另一版，并按迁移 journal 还原数据。
// 目标比当前旧才还原数据；去更新的版本不动数据。实例在跑就按原来的参数重启，停着就保持停着。
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { EXIT, failure } from '../errors.mjs'
import { withOperationLock } from '../lock.mjs'
import { restoreMigrations } from '../migrations.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { confirm } from '../prompt.mjs'
import { writeUpdateJournal } from '../update-journal.mjs'
import { versions } from './doctor.mjs'
import { bringUp, captureRuntime, switchCurrent } from './update.mjs'

/** 版本号从新到旧排（数字段按数值比：0.3.10 在 0.3.9 之后）。 */
const newerFirst = (a, b) => b.name.localeCompare(a.name, undefined, { numeric: true })

/** 退出码：0 成功；1 失败；2 没有可回退的版本；3 另一个操作正在进行；14 需要确认。 */
export async function rollback(args) {
  const options = parseMachineOptions(args, { booleans: ['yes'], strings: ['to'] })
  const layout = resolve()
  if (layout.versionRoot === null) throw failure('not-installed', '没有找到安装目录。')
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
  if (others.length === 0) throw failure('no-such-version', '没有可以回退的版本：versions/ 里只有当前这一版。')
  others.sort(newerFirst)
  const from = await versions(layout)
  let target = others[0]
  if (options.to !== undefined) {
    target = others.find(candidate => candidate.name === options.to)
    if (target === undefined) throw failure('no-such-version', `没有保留着版本 ${options.to}；可回退：${others.map(candidate => candidate.name).join('、')}。`)
  }
  const older = target.name.localeCompare(from.version, undefined, { numeric: true }) < 0
  const runtime = await captureRuntime(layout)
  if (!(await confirm(`把 ${from.version} 换成 ${target.name}？${older ? '数据会按迁移记录还原。' : ''}[y/N] `, { yes: options.yes === true }))) {
    out('已取消。')
    return EXIT.ok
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
  const up = runtime.running === true ? await bringUp(target.directory, runtime, undefined, { quiet: options.json === true }) : { ok: true }
  if (!up.ok) {
    journal.phase = 'rollback-failed'
    journal.failure = { phase: 'restarting', code: 'health-check', message: `${target.name} 没有起来：${up.reason}`, classification: null, at: new Date().toISOString() }
    journal.rollback = { at: new Date().toISOString(), restoredVersion: target.name, reason: up.reason }
    await writeUpdateJournal(layout, journal)
    throw failure('rollback-failed', `已切到 ${target.name}，但它没有起来：${up.reason}。没有再动任何东西；tokenworks doctor 看怎么恢复。`, { details: { phase: 'rollback-failed', version: target.name } })
  }
  journal.phase = 'rolled-back'
  journal.rollback = { at: new Date().toISOString(), restoredVersion: target.name, reason: '手动回退' }
  await writeUpdateJournal(layout, journal)
  if (options.json === true) {
    emitJson({ ok: true, from: from.version, to: target.name, phase: 'rolled-back', restarted: runtime.running, dataRestored: restored.restored, dataSkipped: restored.skipped })
    return EXIT.ok
  }
  out(`已回退到 ${target.name}${runtime.running === true ? '' : '（实例保持停止）'}。`)
  if (restored.skipped.length > 0) out(`有 ${restored.skipped.length} 个文件在迁移之后被改过，没有还原：${restored.skipped.join('、')}`)
  return EXIT.ok
}
