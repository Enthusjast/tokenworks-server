// 照 CLI 1.2.6 的实测目录结构留下记录和日志，供单测核对清理。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function leaveTraces(dir, text) {
  const run = `2026-12-26T18-46-05-316-05-00-n2nzmx-p${process.pid}`, cwd = process.cwd().replace(/[^A-Za-z0-9]/g, '-')
  for (const [parts, file] of [[['logs/runs', run], 'qodercli.log'], [['logs/sessions', cwd, 'sid', 'segments'], `${run}.jsonl`], [['projects', cwd], 'sid.jsonl']]) {
    mkdirSync(join(dir, ...parts), { recursive: true }); writeFileSync(join(dir, ...parts, file), text)
  }
}
