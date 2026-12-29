// 基准版本目录的解析：开发服务器（tools/dev/runtime-dev.mjs）与插件核对（tools/dev/stage-plugins.mjs --check）共用。
// 基准树是 tools/Build-Runtime.sh 产出的版本目录，只读。
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))

/** 基准版本目录：显式指定 > 环境变量 TOKENWORKS_DEV_BASE > .local/runtime-build.json 里的 runtime 所在的版本目录。 */
export function resolveBase({ repo = repoRoot, base, env = process.env } = {}) {
  if (base !== undefined) return resolve(base)
  if (typeof env.TOKENWORKS_DEV_BASE === 'string' && env.TOKENWORKS_DEV_BASE.length > 0) return resolve(env.TOKENWORKS_DEV_BASE)
  const record = join(repo, '.local', 'runtime-build.json')
  if (existsSync(record)) {
    try {
      const runtime = JSON.parse(readFileSync(record, 'utf8')).runtime
      if (typeof runtime === 'string' && runtime.length > 0) return resolve(runtime, '..', '..')
    } catch { /* 记录坏了就按没有处理。 */ }
  }
  throw Error('找不到基准版本目录：先用 tools/Build-Runtime.sh 构建，或用 --base <版本目录> / TOKENWORKS_DEV_BASE 指定')
}
