#!/usr/bin/env node
// 把正式版（X.Y.Z）发布说明 docs/releases/*.md 生成静态页面 site/tokenworks/releases/，供发布页链接。
// git.ustc.edu.cn 对外不可浏览：指向仓库内文档和 GitLab 的链接只保留文字；「验证范围」是内部验收记录，不上页面。
// 只认发布说明用到的 Markdown：标题、段落、列表（含勾选项）、表格、引用、粗体、行内代码、链接。
import { readFileSync, readdirSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const source = join(root, 'docs/releases')
// --output <目录> 供 tools/release/check-release-docs.mjs 生成到临时目录比较。
const flag = process.argv.indexOf('--output')
const output = flag > 0 ? process.argv[flag + 1] : join(root, 'site/tokenworks/releases')
const internalSections = new Set(['验证范围'])

const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const slug = text => text.trim().toLowerCase().replace(/\s+/g, '-')

function link(label, href) {
  const release = /^(\d+\.\d+\.\d+)\.md(#.*)?$/.exec(href)
  if (release) return `<a href="${release[1]}.html${release[2] ? '#' + encodeURIComponent(release[2].slice(1)) : ''}">${label}</a>`
  if (!/^https:\/\//.test(href) || /^https:\/\/git\.ustc\.edu\.cn\//.test(href)) return label
  return `<a href="${escape(href)}">${label}</a>`
}

function inline(text) {
  const codes = []
  let html = escape(text).replace(/`([^`]+)`/g, (_, code) => `\u0000${codes.push(code) - 1}\u0000`)
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => link(label, href.replace(/&amp;/g, '&')))
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  return html.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`)
}

function render(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out = []
  let title = '', skipping = false, list = null, paragraph = []
  const flushParagraph = () => { if (paragraph.length) out.push(`<p>${inline(paragraph.join(''))}</p>`); paragraph = [] }
  const closeList = () => { if (list) out.push(`</${list}>`); list = null }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const heading = /^(#{1,3}) (.+)$/.exec(line)
    if (heading) {
      flushParagraph(); closeList()
      const level = heading[1].length, text = heading[2].trim()
      if (level === 1) { title = text; continue }
      skipping = level === 2 && internalSections.has(text)
      if (!skipping) out.push(`<h${level} id="${escape(slug(text))}">${inline(text)}</h${level}>`)
      continue
    }
    if (skipping) continue
    if (!line.trim()) { flushParagraph(); closeList(); continue }
    if (line.startsWith('|')) {
      flushParagraph(); closeList()
      const rows = []
      for (; i < lines.length && lines[i].startsWith('|'); i++) rows.push(lines[i].replace(/^\||\|$/g, '').split('|').map(cell => cell.trim()))
      i--
      const [head, , ...body] = rows
      out.push('<div class="table"><table><thead><tr>' + head.map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>' +
        body.map(r => '<tr>' + r.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>')
      continue
    }
    const item = /^(\s*)(- |\d+\. )(.*)$/.exec(line)
    if (item) {
      flushParagraph()
      const kind = item[2] === '- ' ? 'ul' : 'ol'
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind }
      let text = item[3]
      const check = /^\[( |x)\] (.*)$/.exec(text)
      if (check) text = `${check[1] === 'x' ? '✅' : '⬜'} ${check[2]}`
      out.push(`<li${item[1] ? ' class="sub"' : ''}>${inline(text)}</li>`)
      continue
    }
    if (line.startsWith('> ')) { flushParagraph(); closeList(); out.push(`<blockquote>${inline(line.slice(2))}</blockquote>`); continue }
    closeList()
    paragraph.push(line.trim())
  }
  flushParagraph(); closeList()
  return { title, body: out.join('\n') }
}

// 与首页 site/tokenworks/index.html 同一套颜色、字体和顶栏，跟随系统浅色、深色。
const style = `
:root { color-scheme: light; --bg:#f5f8fd; --panel:#fff; --soft:rgba(30,60,130,.05); --fg:#0b1530; --muted:#4a566e; --faint:#5f6a82; --line:rgba(30,60,130,.12); --line-2:rgba(30,60,130,.22);
  --link:#1d5fd1; --cyan-text:#0e7490; --nav-bg:rgba(245,248,253,.8); --code-bg:rgba(40,90,200,.08); --tint-fg:#1f3f80; --cyan:#22d3ee; --blue:#3d8bff;
  --grad-text:linear-gradient(90deg,#0891b2 0%,#2563eb 38%,#6d4fe0 70%,#db2777 100%); --mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace; }
@media (prefers-color-scheme: dark) { :root { color-scheme: dark; --bg:#05070d; --panel:rgba(255,255,255,.035); --soft:rgba(255,255,255,.05); --fg:#eef2ff; --muted:#97a3bd; --faint:#5f6b85; --line:rgba(160,185,255,.12); --line-2:rgba(160,185,255,.22);
  --link:#7fb4ff; --cyan-text:#22d3ee; --nav-bg:rgba(5,7,13,.7); --code-bg:rgba(120,160,255,.12); --tint-fg:#cfe0ff; --grad-text:linear-gradient(90deg,#22d3ee 0%,#3d8bff 38%,#8b7bff 70%,#ff6fb1 100%); } }
* { box-sizing: border-box; }
html { background:var(--bg); }
body { margin:0; background:var(--bg); color:var(--fg); line-height:1.7; -webkit-font-smoothing:antialiased; font-family:-apple-system,BlinkMacSystemFont,"SF Pro SC","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif; }
a { color:var(--link); text-decoration:none; } a:hover { text-decoration:underline; }
.wrap { max-width:820px; margin:0 auto; padding:0 22px; }
.nav { position:sticky; top:0; z-index:10; background:var(--nav-bg); backdrop-filter:saturate(1.6) blur(18px); -webkit-backdrop-filter:saturate(1.6) blur(18px); border-bottom:1px solid var(--line); }
.nav .wrap { max-width:1120px; display:flex; align-items:center; gap:22px; height:52px; font-size:14px; }
.nav .brand { display:flex; align-items:center; gap:9px; color:var(--fg); font-weight:600; font-size:15px; margin-right:auto; }
.nav .brand img { width:22px; height:22px; }
.nav a { color:var(--muted); } .nav a:hover { color:var(--fg); text-decoration:none; }
.nav .get { color:#04121f; background:linear-gradient(90deg,var(--cyan),var(--blue)); padding:5px 16px; border-radius:99px; font-weight:600; }
.nav .get:hover { color:#04121f; }
main { padding-bottom:20px; }
.kicker { margin:48px 0 0; font-family:var(--mono); font-size:13px; letter-spacing:.16em; color:var(--cyan-text); }
h1 { font-size:36px; line-height:1.2; margin:10px 0 6px; letter-spacing:-.005em; }
h1 .grad { background:var(--grad-text); -webkit-background-clip:text; background-clip:text; color:transparent; }
h2 { font-size:22px; margin:36px 0 8px; padding-bottom:8px; border-bottom:1px solid var(--line); } h3 { font-size:17px; margin:24px 0 6px; }
p, li { color:var(--muted); } strong { color:var(--fg); }
ul, ol { padding-left:22px; } li { margin:6px 0; } li.sub { margin-left:22px; list-style:circle; }
code { font-family:var(--mono); font-size:.88em; background:var(--code-bg); border:1px solid var(--line); padding:1px 6px; border-radius:6px; color:var(--tint-fg); word-break:break-all; }
blockquote { margin:14px 0; padding:12px 18px; border:1px solid var(--line-2); border-left:3px solid var(--cyan-text); background:var(--panel); border-radius:12px; color:var(--muted); }
.table { overflow-x:auto; } table { border-collapse:collapse; width:100%; font-size:14px; margin:12px 0; } th, td { border:1px solid var(--line); padding:8px 10px; text-align:left; vertical-align:top; color:var(--muted); } th { background:var(--soft); color:var(--fg); }
.list { list-style:none; padding:0; margin:24px 0 0; border-top:1px solid var(--line); }
.list li { margin:0; padding:14px 4px; border-bottom:1px solid var(--line); display:flex; justify-content:space-between; gap:16px; }
.list a { font-weight:600; } .list span { color:var(--faint); font-family:var(--mono); font-size:13px; white-space:nowrap; }
footer { margin:64px 0 0; padding:24px 0 40px; border-top:1px solid var(--line); color:var(--faint); font-size:14px; }
@media (max-width:760px) { .wrap { padding:0 16px; } .nav .wrap { gap:16px; } .nav .hide-s { display:none; } h1 { font-size:27px; } .kicker { margin-top:32px; } }
`

const page = (title, body) => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="color-scheme" content="light dark">
<link rel="icon" href="../icon.png">
<style>${style}</style>
</head>
<body>
<nav class="nav"><div class="wrap"><a class="brand" href="../"><img src="../icon.png" alt="">词元工坊</a><a class="hide-s" href="./">全部更新说明</a><a href="../guide/">使用教程</a><a class="get" href="../#downloads">下载</a></div></nav>
<main class="wrap">
${body}
</main>
<footer><div class="wrap">下载最新版：<a href="../#downloads">tokenworks.ustc.edu.cn</a>。已安装的用户在应用内更新即可。</div></footer>
</body>
</html>
`

const order = v => v.split('.').map(Number)
const compare = (a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] }
// Notes for a version above VERSION are drafts of the next release: keep them
// in docs/releases but off the public site until that version is published.
const released = readFileSync(join(root, 'VERSION'), 'utf8').trim()
const versions = readdirSync(source).map(f => /^(\d+\.\d+\.\d+)\.md$/.exec(f)?.[1]).filter(Boolean)
  .filter(v => compare(v, released) <= 0).sort((a, b) => compare(b, a))

rmSync(output, { recursive: true, force: true })
mkdirSync(output, { recursive: true })
const entries = []
for (const version of versions) {
  const { title, body } = render(readFileSync(join(source, `${version}.md`), 'utf8'))
  writeFileSync(join(output, `${version}.html`), page(title || `词元工坊 ${version}`, `<div class="kicker">RELEASE NOTES · 更新说明</div>\n<h1>${escape(title || `词元工坊 ${version}`)}</h1>\n${body}`))
  const date = /(\d{4}-\d{2}-\d{2}) 发布/.exec(readFileSync(join(source, `${version}.md`), 'utf8'))?.[1] || ''
  entries.push(`<li><a href="${version}.html">${escape(title || version)}</a>${date ? `<span>${date}</span>` : ''}</li>`)
}
writeFileSync(join(output, 'index.html'), page('词元工坊更新说明', `<div class="kicker">RELEASE NOTES · 更新说明</div>\n<h1>词元工坊<span class="grad">更新说明</span></h1>\n<p>每个正式版的新功能、修复和升级方式。已安装的用户在应用内更新即可。</p>\n<ul class="list">\n${entries.join('\n')}\n</ul>`))
console.log(`已生成 ${versions.length} 个版本的更新说明：site/tokenworks/releases/`)
