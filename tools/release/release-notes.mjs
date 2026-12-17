#!/usr/bin/env node
// 发布说明片段（news fragments）。做法照 towncrier：每个合并请求在 docs/releases/unreleased/ 新增自己的文件
// <名字>.<类型>.md，内容是一条说明；发版时汇总成 docs/releases/<版本>.md 并删掉片段。
// 各合并请求只新增各自的文件，不改同一个文件，所以互相不冲突。
//
//   node tools/release/release-notes.mjs check                              校验片段（CI check 作业运行）
//   node tools/release/release-notes.mjs draft [--version X.Y.Z]            把现有片段汇总后打印出来，不改文件
//   node tools/release/release-notes.mjs build --version X.Y.Z [--date YYYY-MM-DD]   发版：写 docs/releases/X.Y.Z.md，删掉片段
//
// --root <目录> 指定仓库根目录（测试用）。
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 片段类型和它在发布说明里的小节，按出现顺序排列。 */
export const TYPES = [
  ['feature', '新增'],
  ['change', '变化'],
  ['fix', '修复'],
  ['security', '安全'],
  ['misc', '其他'],
]
export const DIRECTORY = 'docs/releases/unreleased'
// 目录里不算片段的文件，和 towncrier 默认忽略的一致。
const IGNORED = new Set(['README.md', '.gitkeep', '.gitignore'])
const NAME = new RegExp(`^([a-z0-9]+(?:-[a-z0-9]+)*)\\.(${TYPES.map(([type]) => type).join('|')})\\.md$`)
const VERSION = /^\d+\.\d+\.\d+$/
const order = version => version.split('.').map(Number)
const newer = (a, b) => { const x = order(a), y = order(b); return (x[0] - y[0] || x[1] - y[1] || x[2] - y[2]) > 0 }

/** 一个片段的问题列表；空数组表示合格。正文是一条说明：第一行是条目，后面只能跟缩进两格的子项。 */
export function fragmentProblems(name, text) {
  const match = NAME.exec(name)
  if (!match) {
    return [`${name}：文件名应为 <名字>.<类型>.md，名字用小写字母、数字和连字符，类型是 ${TYPES.map(([type]) => type).join('、')} 之一`]
  }
  if (name.length > 80) return [`${name}：文件名太长（最多 80 个字符）`]
  const problems = []
  if (text.includes('\r')) problems.push(`${name}：换行符应为 LF`)
  if (!text.endsWith('\n') || text.endsWith('\n\n')) problems.push(`${name}：文件应以一个换行结尾`)
  const lines = text.replace(/\n$/, '').split('\n')
  const [first = '', ...rest] = lines
  if (!first.trim()) problems.push(`${name}：第一行是说明正文，不能为空`)
  if (/^\s/.test(first)) problems.push(`${name}：第一行不要缩进`)
  if (/^([-*+] |\d+\. )/.test(first)) problems.push(`${name}：第一行不要写列表符号，汇总时会自动加`)
  for (const line of lines) {
    if (/^#{1,6} /.test(line)) problems.push(`${name}：片段里不要写标题，小节由类型决定`)
    if (/^(<{7}|={7}|>{7})( |$)/.test(line)) problems.push(`${name}：有未解决的合并冲突标记`)
    if (/[ \t]$/.test(line)) problems.push(`${name}：行尾有多余空白`)
  }
  for (const line of rest) {
    if (!/^ {2}- \S/.test(line)) problems.push(`${name}：第一行之后只能是缩进两格的子项（"  - 内容"），不能有空行或另起一段`)
  }
  return [...new Set(problems)]
}

/** 读出目录里的片段，按文件名排序（与 towncrier 一样，顺序只由文件名决定，和合并先后无关）。 */
export function readFragments(root) {
  const directory = join(root, DIRECTORY)
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => !IGNORED.has(entry.name))
    .map(entry => ({ name: entry.name, file: entry.isFile(), text: entry.isFile() ? readFileSync(join(directory, entry.name), 'utf8') : '' }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** 全部问题：片段格式，以及「未发布的版本不能有手写的发布说明文件」。 */
export function check(root) {
  const problems = []
  if (!existsSync(join(root, DIRECTORY, 'README.md'))) problems.push(`${DIRECTORY}/README.md 不存在（它也用来保住这个目录）`)
  for (const fragment of readFragments(root)) {
    if (!fragment.file) problems.push(`${DIRECTORY}/${fragment.name}：这里只放片段文件，不要建子目录`)
    else problems.push(...fragmentProblems(fragment.name, fragment.text).map(problem => `${DIRECTORY}/${problem}`))
  }
  // 未发布版本的说明只存在于片段里：留着 docs/releases/<下一版>.md 的话，大家又会去改同一个文件。
  const released = readFileSync(join(root, 'VERSION'), 'utf8').trim()
  if (VERSION.test(released)) {
    for (const name of readdirSync(join(root, 'docs/releases'))) {
      const version = /^(\d+\.\d+\.\d+)\.md$/.exec(name)?.[1]
      if (version && newer(version, released)) {
        problems.push(`docs/releases/${name}：${version} 还没发布（VERSION 是 ${released}）。未发布的说明写成 ${DIRECTORY}/ 下的片段，发版时用 build 生成这个文件`)
      }
    }
  }
  return problems
}

/** 把片段按类型汇总成 Markdown 小节。 */
export function render(fragments) {
  const sections = []
  for (const [type, title] of TYPES) {
    const entries = fragments.filter(fragment => NAME.exec(fragment.name)?.[2] === type)
    if (!entries.length) continue
    sections.push(`## ${title}\n\n${entries.map(entry => `- ${entry.text.replace(/\n$/, '')}`).join('\n')}\n`)
  }
  return sections.join('\n')
}

function document(version, lead, fragments) {
  return `# 词元工坊${version ? ` ${version}` : ''}\n\n${lead}\n\n${render(fragments)}`
}

function main(argv) {
  const [command, ...rest] = argv
  const option = name => { const index = rest.indexOf(name); return index >= 0 ? rest[index + 1] : undefined }
  const root = option('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '../..')
  const fail = message => { console.error(message); process.exit(1) }

  if (command === 'check') {
    const problems = check(root)
    if (problems.length) fail(`发布说明片段有问题：\n- ${problems.join('\n- ')}`)
    console.log(`发布说明片段合格：${readFragments(root).length} 个`)
    return
  }
  if (command !== 'draft' && command !== 'build') fail('用法：release-notes.mjs check | draft [--version X.Y.Z] | build --version X.Y.Z [--date YYYY-MM-DD]')

  const problems = check(root)
  if (problems.length) fail(`先修好片段再汇总：\n- ${problems.join('\n- ')}`)
  const fragments = readFragments(root)
  const version = option('--version')
  if (version !== undefined && !VERSION.test(version)) fail(`版本号应为 X.Y.Z：${version}`)

  if (command === 'draft') {
    process.stdout.write(document(version, `未发布。下面是已经合入、随下一版发布的改动（由 ${DIRECTORY}/ 下的片段汇总）。`, fragments))
    return
  }

  if (version === undefined) fail('build 需要 --version X.Y.Z')
  if (!fragments.length) fail(`${DIRECTORY}/ 下没有片段，没有可汇总的内容`)
  const date = option('--date') ?? new Date().toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(`日期应为 YYYY-MM-DD：${date}`)
  const target = join(root, 'docs/releases', `${version}.md`)
  if (existsSync(target)) fail(`docs/releases/${version}.md 已存在，不覆盖`)
  writeFileSync(target, document(version, `${date} 发布，标签 \`v${version}\`。`, fragments))
  for (const fragment of fragments) rmSync(join(root, DIRECTORY, fragment.name))
  console.log(`已写 docs/releases/${version}.md（${fragments.length} 条），片段已删除。`)
  console.log(`接着：补上开头的概述和「升级方式」，按重要程度调整条目顺序，把 VERSION 和 desktop.lock.json 的 productVersion 改为 ${version}，运行 site/build.sh。`)
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
