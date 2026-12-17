#!/usr/bin/env node
// 把随包使用教程 edition/plugins/tokenworks-guide/guide/ 复制到下载站 site/tokenworks/guide/，
// 并只在网站副本的页面顶部加一条回首页的顶栏（应用内的教程不需要，也不改它）。
// --output <目录> 供 tools/release/check-release-docs.mjs 生成到临时目录比较。
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const source = join(root, 'edition/plugins/tokenworks-guide/guide')
const flag = process.argv.indexOf('--output')
const output = flag > 0 ? process.argv[flag + 1] : join(root, 'site/tokenworks/guide')

const style = `<style>
.site-bar { position: sticky; top: 0; z-index: 20; margin: 0 calc(50% - 50vw); display: flex; align-items: center; gap: 22px; height: 48px; padding: 0 max(16px, calc((100% - 1120px) / 2)); font: 14px/1 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  background: rgba(245,248,253,.85); backdrop-filter: saturate(1.6) blur(18px); -webkit-backdrop-filter: saturate(1.6) blur(18px); border-bottom: 1px solid rgba(30,60,130,.12); }
.site-bar a { color: #4a566e; text-decoration: none; } .site-bar a:hover { color: #0b1530; }
.site-bar .brand { display: flex; align-items: center; gap: 9px; margin-right: auto; color: #0b1530; font-weight: 600; font-size: 15px; }
.site-bar .brand img { width: 22px; height: 22px; }
.site-bar .get { color: #04121f; background: linear-gradient(90deg, #22d3ee, #3d8bff); padding: 7px 16px; border-radius: 99px; font-weight: 600; }
.site-bar .get:hover { color: #04121f; }
html { scroll-padding-top: 64px; }
.site-bar ~ .shell .toc { top: calc(env(safe-area-inset-top, 0px) + 80px); }
@media (prefers-color-scheme: dark) { .site-bar { background: rgba(5,7,13,.8); border-bottom-color: rgba(160,185,255,.12); } .site-bar a { color: #97a3bd; } .site-bar .brand, .site-bar a:hover { color: #eef2ff; } }
@media (max-width: 560px) { .site-bar { gap: 16px; } .site-bar .hide-s { display: none; } }
</style>
`
const bar = `<nav class="site-bar" aria-label="网站"><a class="brand" href="../"><img src="../icon.png" alt="">词元工坊</a><a class="hide-s" href="../releases/">更新说明</a><a class="get" href="../#downloads">下载</a></nav>
`

rmSync(output, { recursive: true, force: true })
cpSync(source, output, { recursive: true })
const page = join(output, 'index.html')
let html = readFileSync(page, 'utf8')
if (!html.includes('</head>') || !/<body[^>]*>\n/.test(html)) throw new Error('使用教程的 index.html 结构变了，找不到 </head> 或 <body>')
html = html.replace('</head>', `${style}</head>`).replace(/(<body[^>]*>\n)/, `$1${bar}`)
writeFileSync(page, html)
console.log('已同步：site/tokenworks/guide（网站副本加了回首页的顶栏）')
