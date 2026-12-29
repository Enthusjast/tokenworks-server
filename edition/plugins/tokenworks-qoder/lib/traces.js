// Qoder 会把每次运行的完整对话写进自己的记录和诊断日志，日志默认留 30 天，没有关闭开关
// （https://docs.qoder.cn/cli/settings-reference ）。每次运行结束后只删除这一次的，按临时目录名认，不读取内容。
import { readdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'

const list = async dir => { try { return await readdir(dir) } catch { return [] } }
const drop = path => rm(path, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})

/** work 是这次运行的临时目录，名字唯一；Qoder 用工作目录的路径给记录命名。 */
export async function removeTraces(configDir, work) {
  const name = basename(work)
  const runs = new Set()
  for (const parent of ['logs/sessions', 'projects']) {
    for (const project of await list(join(configDir, parent))) {
      if (!project.includes(name)) continue
      const dir = join(configDir, parent, project)
      // logs/sessions/<目录>/<会话>/segments/<运行编号>.jsonl 对应 logs/runs/<运行编号>/
      for (const session of await list(dir)) for (const file of await list(join(dir, session, 'segments'))) if (/^[\w-]+\.jsonl$/.test(file)) runs.add(file.slice(0, -6))
      await drop(dir)
    }
  }
  for (const run of runs) await drop(join(configDir, 'logs/runs', run))
}
