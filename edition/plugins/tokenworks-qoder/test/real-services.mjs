#!/usr/bin/env node
// 用锁定版本官方底座的真实服务（模型循环、工具、确认、后台任务、子进程、命令）跑插件，模型和 Qoder CLI 都是模拟的。
// 用法：node test/real-services.mjs <官方源码目录> <装好依赖的官方检出>
// 第二个目录只提供第三方 npm 包和 esbuild。不进 npm test，因为需要官方源码。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (!process.argv[3]) throw new Error('Usage: node test/real-services.mjs <official source> <official checkout with node_modules>')
const source = resolve(process.argv[2]), installed = resolve(process.argv[3])
const store = join(installed, 'node_modules/.pnpm')
const esbuildDir = readdirSync(store).filter(name => name.startsWith('esbuild@')).sort().at(-1)
const { build } = createRequire(join(store, esbuildDir, 'node_modules/esbuild/package.json'))('./lib/main.js')

const packages = new Map()
const scan = (dir, depth) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules') continue
    const file = join(dir, entry.name, 'package.json')
    if (existsSync(file)) { const manifest = JSON.parse(readFileSync(file, 'utf8')); packages.set(manifest.name, { dir: join(dir, entry.name), manifest }) }
    if (depth) scan(join(dir, entry.name), depth - 1)
  }
}
scan(join(source, 'packages'), 2); scan(join(source, 'vendor'), 2)

const official = { name: 'official-source', setup(b) {
  b.onResolve({ filter: /^@deepseek-ai\// }, ({ path }) => {
    const [scope, short, ...rest] = path.split('/')
    const pkg = packages.get(`${scope}/${short}`)
    if (!pkg) return { path, external: true }
    if (rest[0] === 'locale') return { path: join(pkg.dir, ...rest) }
    const entry = pkg.manifest.exports?.[rest.length ? `./${rest.join('/')}` : '.']
    const target = (typeof entry === 'string' ? entry : entry?.default ?? entry?.import ?? pkg.manifest.main ?? 'lib/index.js')
      .replace(/^\.\//, '').replace(/^lib\/(types\/)?/, 'src/').replace(/\.m?js$/, '')
    for (const suffix of ['.ts', '.tsx', '.js', '.mjs', '/index.ts']) if (existsSync(join(pkg.dir, target + suffix))) return { path: join(pkg.dir, target + suffix) }
    throw new Error(`cannot map ${path} (${target})`)
  })
} }

const here = dirname(fileURLToPath(import.meta.url))
const out = mkdtempSync(join(here, '.real-services-'))
try {
  const outfile = join(out, 'lib/bundle.mjs')
  await build({
    entryPoints: [join(here, 'real-services.entry.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'error',
    alias: { '#mock-adapter': join(source, 'packages/core/agent-loop/tests/mock-adapter.ts') },
    nodePaths: [join(installed, 'node_modules'), join(store, 'node_modules')], plugins: [official], external: ['node-pty', 'koffi', '@qodercn-ai/qodercn-agent-sdk'],
    tsconfigRaw: { compilerOptions: { experimentalDecorators: false, target: 'es2022', useDefineForClassFields: true } },
    banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  })
  writeFileSync(join(out, 'package.json'), '{"type":"module","version":"0.0.0-test"}')
  const result = spawnSync(process.execPath, ['--test', outfile], {
    stdio: 'inherit',
    // 数据目录指向临时位置，绝不碰真实的 ~/.dsh 和 ~/.qoder-cn。
    env: { ...process.env, DSH_HOME: join(out, 'home'), QODER_PILOT_FAKE: join(here, 'fake-qoder.mjs'), QODERCN_PERSONAL_ACCESS_TOKEN: 'user-pat', QODERCN_PERMISSION_MODE: 'bypass_permissions' },
  })
  process.exitCode = result.status ?? 1
} finally { rmSync(out, { recursive: true, force: true }) }
