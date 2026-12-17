#!/usr/bin/env node
// 发版文档一致性检查（CI check 作业运行）：VERSION 指向的正式版必须同时写好
// 发布说明、中英文 README 与发布页，发布页的派生内容（更新说明页面、使用教程副本）须已重新生成。
// 标签流水线另核对标签与 VERSION 一致。只读：发现问题列出后以非零退出，不改文件。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const read = path => readFileSync(join(root, path), 'utf8')
const version = read('VERSION').trim()
const problems = []
const need = (ok, message) => { if (!ok) problems.push(message) }

need(/^\d+\.\d+\.\d+$/.test(version), `VERSION 不是正式版号：${version}`)
const tag = process.env.CI_COMMIT_TAG
// VERSION 是最近一个正式版，下面的发布说明、README、发布页都按它检查；desktop.lock.json 的 productVersion 平时比它
// 领先一版，给 dev 测试包用（716af1fb）。打 v0.2.2xx 标签时两者都要改成这个版本，所以标签要同时对上两者，
// 否则只改了 productVersion 时，下面会按上一版的文档通过。
const productVersion = JSON.parse(read('desktop.lock.json')).productVersion
if (tag && /^v0\.(?:2\.2\d\d|3\.[1-9]\d*)$/.test(tag)) {
  need(tag === `v${productVersion}`, `标签 ${tag} 与 desktop.lock.json productVersion ${productVersion} 不一致`)
  need(tag === `v${version}`, `标签 ${tag} 与 VERSION ${version} 不一致（发版时 VERSION 也要改成这个版本）`)
}
else if (tag && /^v\d+\.\d+\.\d+$/.test(tag)) need(tag === `v${version}`, `标签 ${tag} 与 VERSION ${version} 不一致`)

need(existsSync(join(root, `docs/releases/${version}.md`)), `缺少发布说明 docs/releases/${version}.md`)

const escaped = version.replaceAll('.', '\\.')
for (const [file, label] of [['README.md', '版本'], ['README_EN.md', 'Release']]) {
  const text = read(file)
  need(text.includes(`[![${label} ${version}](https://img.shields.io/badge/release-${version}-`), `${file}：版本徽章不是 ${version}`)
  need(text.includes(`/-/releases/v${version})`), `${file}：下载链接没有指向 v${version}`)
  need(text.includes(`(docs/releases/${version}.md)`), `${file}：没有链接 ${version} 的发布说明`)
  need(new RegExp(`${escaped} (发布基线|release baseline)`).test(text), `${file}：组件表的发布基线不是 ${version}`)
}

const site = read('site/tokenworks/index.html')
need(site.includes(`<h2>${version} 新版亮点</h2>`), `发布页：「新版亮点」不是 ${version}`)
need(site.includes(`<span id="ver">${version}</span>`), `发布页：默认显示的版本号不是 ${version}`)
need(site.includes(`href="releases/${version}.html"`), `发布页：没有链接 releases/${version}.html`)

// 派生内容：重新生成到临时目录后与仓库中的逐个文件比较。
function files(dir) {
  if (!existsSync(dir)) return new Map()
  const out = new Map()
  const walk = current => {
    for (const name of readdirSync(current)) {
      const path = join(current, name)
      if (statSync(path).isDirectory()) walk(path)
      else out.set(relative(dir, path), readFileSync(path))
    }
  }
  walk(dir)
  return out
}
function same(label, expected, actual) {
  const a = files(expected), b = files(actual)
  for (const [path, bytes] of a) need(b.has(path) && b.get(path).equals(bytes), `${label}/${path} 未更新，请运行 site/build.sh`)
  for (const path of b.keys()) need(a.has(path), `${label}/${path} 已无来源，请运行 site/build.sh`)
}
const work = mkdtempSync(join(tmpdir(), 'tokenworks-site-'))
try {
  execFileSync(process.execPath, [join(root, 'tools/site/build-site-releases.mjs'), '--output', join(work, 'releases')], { stdio: 'ignore' })
  same('site/tokenworks/releases', join(work, 'releases'), join(root, 'site/tokenworks/releases'))
  execFileSync(process.execPath, [join(root, 'tools/site/build-site-guide.mjs'), '--output', join(work, 'guide')], { stdio: 'ignore' })
  same('site/tokenworks/guide', join(work, 'guide'), join(root, 'site/tokenworks/guide'))
} finally { rmSync(work, { recursive: true, force: true }) }

if (problems.length) {
  console.error(`发版文档与 VERSION ${version} 不一致：\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log(`发版文档一致：${version}`)
