// 开发环境的构建脚本和源码副本拥有自己的 node_modules，不能从仓库根借另一版 DSH。
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { npmCli } from '../build/pinned-toolchain.mjs'
import { bundledPlugins, readDistribution } from '../build/plugin-registry.mjs'
import { repoRoot } from './base.mjs'
import { createWatcher } from './runtime-dev.mjs'

const entries = bundledPlugins(readDistribution(repoRoot))
const copy = (source, target) => cpSync(source, target, {
  recursive: true, filter: file => !['node_modules', '.git', '.local', 'coverage', '__pycache__', '.tmp', 'artifacts'].includes(basename(file)),
})

export function campusReady(project) {
  if (!project) return false
  const modules = join(project, 'campus/node_modules')
  const bundle = join(modules, '@ustc/tokenworks-desktop')
  return ['cordis.patch.yml', 'memory.patch.yml', 'publisher-bootstrap.json', 'build.json'].every(file => existsSync(join(bundle, file)))
    && entries.every(entry => existsSync(join(modules, entry.name, 'package.json')))
}

// 插件管理器只枚举安装清单的直接依赖。与正式包一样保留 CLI 的依赖并加入校园包；
// 按 scoped 包布局放置，保证插件保护规则也能找到同级的 @ustc/tokenworks-desktop。
// 启动时生成，兼容已运行过 setup:web 的开发目录，不改官方检出或用户 profile。
export function campusInstallAnchor(project, upstream) {
  const modules = join(project, 'campus/node_modules')
  const cli = JSON.parse(readFileSync(join(upstream, 'apps/cli/package.json'), 'utf8'))
  const campus = JSON.parse(readFileSync(join(modules, '@ustc/tokenworks-desktop/package.json'), 'utf8'))
  const host = join(modules, '@ustc/tokenworks-web-host')
  const anchor = join(host, 'package.json')
  mkdirSync(host, { recursive: true })
  writeFileSync(anchor, JSON.stringify({
    private: true,
    dependencies: { ...cli.dependencies, [cli.name]: cli.version, [campus.name]: campus.version },
  }))
  return anchor
}

export async function buildCampus({ dir, upstream, primary, run }) {
  const project = mkdtempSync(join(dir, 'project-'))
  const campus = join(project, 'campus')
  try {
    for (const path of ['edition', 'tools/build', 'tools/upstream', 'desktop.lock.json', 'package.json']) {
      copy(join(repoRoot, path), join(project, path))
    }
    await run(['tools/build/prepare-desktop-dev.mjs', upstream], project)
    await run([npmCli(), 'ci', '--prefix', 'tools/build/client-bundles', '--ignore-scripts', '--no-audit', '--no-fund'], project)
    await run(['tools/build/build-client-bundles.mjs'], project)
    await run(['tools/build/build-campus.mjs', campus], project, {
      DSH_OFFICE_PYTHON: join(primary, 'dependencies/python/bin/python3'),
      DSH_OFFICE_NODE: join(primary, 'dependencies/node/bin/node'),
      TOKENWORKS_MEDIA_CACHE: join(repoRoot, '.local/downloads/media'),
      TOKENWORKS_CAMPUS_BUILD_CACHE: join(dir, 'cache'),
    })
    if (!campusReady(project)) throw Error('校园包不完整，未切换开发环境')
    return project
  } catch (error) {
    rmSync(project, { recursive: true, force: true })
    throw error
  }
}

// 不向正在使用的 lib/ 写入半成品。编译失败时保留上一次成功的文件。
export async function publishClient(lib, compile) {
  const stage = mkdtempSync(join(lib, '.client-'))
  try {
    await compile(stage)
    renameSync(join(stage, 'client.js'), join(lib, 'client.js'))
  } finally { rmSync(stage, { recursive: true, force: true }) }
}

export async function watchCampus(project, pollMs) {
  // 编译器来自运行时选择的独立工作区，不是本仓根目录的 node_modules。
  const load = file => import(pathToFileURL(join(project, 'tools/build', file)).href)
  const { clientEntries, buildCampusClient } = await load('campus-client.mjs')
  const { CLIENT_BUNDLES, bundle } = await load('build-client-bundles.mjs')
  const clients = entries.filter(e => clientEntries.has(e.id) || CLIENT_BUNDLES.includes(e.id) || e.id === 'uicard')
  const sync = path => {
    const dest = join(project, path)
    rmSync(dest, { recursive: true, force: true })
    if (existsSync(join(repoRoot, path))) copy(join(repoRoot, path), dest)
  }
  async function rebuild(entry) {
    const lib = join(project, 'campus/node_modules', entry.name, 'lib')
    await publishClient(lib, async stage => {
      if (clientEntries.has(entry.id)) await buildCampusClient(project, entry, stage, true)
      else if (entry.id === 'uicard') {
        // 卡片的 build.mjs 同时生成模型和宿主，先在源码副本里生成，再只发布客户端。
        const source = join(project, entry.source)
        execFileSync(process.execPath, ['build.mjs'], { cwd: source, stdio: 'inherit' })
        cpSync(join(source, 'lib/client.js'), join(stage, 'client.js'))
      } else writeFileSync(join(stage, 'client.js'), (await bundle(entry.id)).text)
    })
    console.log(`[dev:web] 客户端已更新：${entry.id}`)
  }
  async function update(paths) {
    const dirty = new Set()
    for (const path of paths) {
      if (path.startsWith('edition/shared/')) {
        sync(path)
        for (const entry of clients) dirty.add(entry)
        console.log('[dev:web] 共享模块的宿主副本需重新运行 pnpm setup:web')
        continue
      }
      const entry = clients.find(e => path.startsWith(`${e.source}/`))
      if (entry && /^(src|lib)\//.test(path.slice(entry.source.length + 1))) {
        sync(path)
        dirty.add(entry)
        if (path.includes('/src/') && !path.includes('/src/host/')) continue
      }
      if (path === 'edition/runtime/runtime.patch.yml') continue
      console.log(`[dev:web] ${path}：宿主或非独立客户端改动请停止服务后运行 pnpm setup:web`)
    }
    for (const entry of dirty) {
      try { await rebuild(entry) } catch (error) { console.error(`[dev:web] ${entry.id} 编译失败，保留上一版：`, error) }
    }
  }
  let pending = Promise.resolve()
  // 首轮编译与后续变更共用串行队列，启动期间的保存也不会被旧产物覆盖。
  const watcher = createWatcher({ pollMs, onChange(paths) {
    pending = pending.then(() => update(paths)).catch(error => console.error('[dev:web]', error))
  } })
  pending = pending.then(async () => {
    sync('edition/shared')
    for (const entry of clients) {
      for (const folder of ['src', 'lib']) sync(`${entry.source}/${folder}`)
      await rebuild(entry)
    }
  })
  try { await pending } catch (error) { watcher.close(); throw error }
  return async () => { watcher.close(); await pending }
}
