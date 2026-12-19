// uninstall（§9.1）：停掉实例、删掉 systemd 单元与安装前缀。数据、状态与配置默认保留，--purge 才一起删。
import { readFile, readlink, rm } from 'node:fs/promises'
import path from 'node:path'
import { EXIT, failure } from '../errors.mjs'
import { withOperationLock } from '../lock.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { stopSupervisor } from '../process.mjs'
import { confirm } from '../prompt.mjs'
import { runningState } from '../state.mjs'
import { removeUnit } from './service.mjs'

/** 启动器只在它确实指向本前缀（或内容引用了本前缀）时才删。 */
async function launcherPointingAt(prefix) {
  const launcher = path.join(process.env.HOME ?? '', '.local', 'bin', 'tokenworks')
  const link = await readlink(launcher).catch(() => null)
  if (link !== null) return link.includes(prefix) ? launcher : null
  const content = await readFile(launcher, 'utf8').catch(() => null)
  return content !== null && content.includes(prefix) ? launcher : null
}

export async function uninstall(args) {
  const options = parseMachineOptions(args, { booleans: ['keep-data', 'purge', 'yes'] })
  if (options['keep-data'] === true && options.purge === true) throw failure('usage', '--keep-data 与 --purge 不能同时给')
  const layout = resolve()
  const purge = options.purge === true
  const { running } = await runningState(layout)
  const kept = purge ? [] : [layout.dataHome, layout.stateHome, layout.configFile]
  if (!(await confirm(`卸载词元工坊 Runtime（${layout.prefix}${purge ? '，连同数据、状态与配置' : '，保留数据、状态与配置'}）？[y/N] `, { yes: options.yes === true }))) {
    out('已取消。')
    return EXIT.ok
  }
  return withOperationLock(layout, async () => {
    if (running) {
      const result = await stopSupervisor(layout, { timeoutMs: 30_000 })
      if (result.timedOut === true) throw failure('stop-timeout', '实例没有停下来；先 tokenworks stop，再卸载。')
    }
    const unit = await removeUnit()
    const launcher = await launcherPointingAt(layout.prefix)
    const removed = [layout.prefix, ...(launcher === null ? [] : [launcher])]
    for (const target of removed) await rm(target, { recursive: true, force: true })
    if (purge) {
      for (const target of [layout.dataHome, layout.stateHome, path.dirname(layout.configFile)]) await rm(target, { recursive: true, force: true })
    }
    if (options.json === true) { emitJson({ ok: true, uninstalled: true, purge, removed, unit, kept }); return EXIT.ok }
    out(`已卸载：${removed.join('、')}`)
    if (unit.length > 0) out(`已删除 systemd 单元：${unit}`)
    out(purge ? '数据、状态与配置已一并删除。' : `数据、状态与配置保留在：${kept.join('、')}`)
    return EXIT.ok
  }, { command: `uninstall ${args.join(' ')}`.trim() })
}
