// 合并请求只改了说明文档时，完整的校园检查（.gitlab-ci.yml 的 check:campus、check:campus:linux）直接通过，不占开发机。
// 只认这几类：docs/ 下的任何文件、仓库根目录的 *.md、其他位置的 README*.md 与 CHANGELOG*.md。
// 进安装包或被检查读取的 Markdown 不算说明文档：技能（skills/）、插件引导（guide/）和语言包（locale/）里的照常检查。
// 用法：node tools/docs-only-change.mjs <基准提交>，输出 docs-only 或 code。拿不到变更列表（基准不在浅克隆里等）一律输出 code。
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const shipped = /(^|\/)(skills|guide|locale)\//

/**
 * @param {string[]} paths - changed paths relative to the repository root, with forward slashes.
 * @returns {boolean} true when there is at least one path and every one is documentation only.
 */
export function isDocsOnly(paths) {
  if (paths.length === 0) return false
  return paths.every(path => {
    if (path.startsWith('docs/')) return true
    if (shipped.test(path)) return false
    if (!path.includes('/') && path.endsWith('.md')) return true
    return /(^|\/)(README|CHANGELOG)[^/]*\.md$/.test(path)
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const base = process.argv[2]
  let paths = []
  if (base && /^[0-9a-f]{7,64}$/.test(base)) {
    try {
      paths = execFileSync('git', ['diff', '--name-only', '--no-renames', base, 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\n').filter(Boolean)
    } catch { paths = [] }
  }
  process.stdout.write(isDocsOnly(paths) ? 'docs-only\n' : 'code\n')
}
