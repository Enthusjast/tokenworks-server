#!/usr/bin/env node
// 自研插件的界面打包文件（lib/client.js）从 src/client.ts 重建，或核对入库的文件与重建结果逐字节一致。
// 这些文件是压缩成一行的产物（最大的 520 KB 左右），入库后原样进安装包；不核对的话，合并请求里改动这一行审查时看不出来
// （审计 2026-11-24 S2；tokenworks-guide、tokenworks-skins 由审计 2026-12-12 L-9 纳入；tokenworks-bootstrap 原为手写，审计 1215 第 4-3 节迁到 TS 后纳入）。工具链版本锁在 tools/build/client-bundles/package-lock.json。
//
//   npm ci --prefix tools/build/client-bundles --ignore-scripts
//   node tools/build/build-client-bundles.mjs            重建并写回 lib/client.js（改了 src/client.ts 之后运行，产物一起提交）
//   node tools/build/build-client-bundles.mjs --check    只核对，不写文件；不一致时退出码为 1
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../..', import.meta.url))
const toolchain = join(root, 'tools/build/client-bundles')
export const CLIENT_BUNDLES = ['tokenworks-bootstrap', 'tokenworks-failure-report', 'tokenworks-guide', 'tokenworks-models', 'tokenworks-remote', 'tokenworks-skins', 'tokenworks-usage']

const lock = JSON.parse(readFileSync(join(toolchain, 'package-lock.json'), 'utf8'))
let esbuild
try {
  esbuild = createRequire(join(toolchain, 'package.json'))('esbuild')
} catch {
  console.error('缺少构建工具：先运行 npm ci --prefix tools/build/client-bundles --ignore-scripts')
  process.exit(2)
}
// 工具链必须就是锁文件里的版本，否则产物对不上，也说明装的不是核对过的包。
for (const name of ['esbuild', 'zod', '@deepseek-ai/dsh-typert-protocol']) {
  const installed = JSON.parse(readFileSync(join(toolchain, 'node_modules', name, 'package.json'), 'utf8')).version
  if (installed !== lock.packages[`node_modules/${name}`].version) {
    console.error(`${name} 的版本（${installed}）与锁文件不一致：重新运行 npm ci --prefix tools/build/client-bundles --ignore-scripts`)
    process.exit(2)
  }
}

export async function bundle(plugin) {
  const directory = join(root, 'edition/plugins', plugin)
  const { name } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  const result = await esbuild.build({
    absWorkingDir: directory,
    entryPoints: ['src/client.ts'],
    outfile: 'lib/client.js',
    write: false,
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'es2022',
    minify: true,
    logLevel: 'warning',
    // nodePaths 优先级低于工作树里的 node_modules，防止本地开发版 zod 改变入库产物。
    alias: { zod: join(toolchain, 'node_modules/zod') },
    nodePaths: [join(toolchain, 'node_modules')],
    // 界面里引用的图片（tokenworks-bootstrap 的产品标识）以 data URL 内联，安装包里不另带图片文件。
    loader: { '.png': 'dataurl' },
    external: ['react', 'react/*', 'react-dom', 'react-dom/*', '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives'],
    banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
    footer: { js: 'return module.exports;}});' },
  })
  return { path: join(directory, 'lib/client.js'), text: result.outputFiles[0].text.replace(/[ \t]+$/gm, '') }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes('--check')
  const unknown = process.argv.slice(2).filter(argument => argument !== '--check')
  if (unknown.length) { console.error(`不认识的参数：${unknown.join(' ')}`); process.exit(2) }
  let stale = 0
  for (const plugin of CLIENT_BUNDLES) {
    const { path, text } = await bundle(plugin)
    let committed
    // Windows 检出时可能把换行转成 CRLF：比较前还原。
    try { committed = readFileSync(path, 'utf8').replace(/\r\n/g, '\n') } catch { committed = undefined }
    if (committed === text) { console.log(`${plugin}: lib/client.js 与 src/client.ts 一致`); continue }
    if (check) { stale++; console.error(`${plugin}: lib/client.js 与从 src/client.ts 重建的结果不一致。运行 node tools/build/build-client-bundles.mjs 后提交产物；不要手改 lib/client.js。`); continue }
    writeFileSync(path, text)
    console.log(`${plugin}: 已重建 lib/client.js`)
  }
  process.exit(stale ? 1 : 0)
}
