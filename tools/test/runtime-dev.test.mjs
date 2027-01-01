import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { bundledPlugins, readDistribution } from '../build/plugin-registry.mjs'
import { resolveBase } from '../dev/base.mjs'
import { webOptions } from '../dev/web.mjs'
import { campusInstallAnchor, publishClient } from '../dev/web-campus.mjs'
import { classifyChanges, cloneTree, createWatcher, devEnvironment, devPaths, parseArgs, prepareLayout, readyMessage, watchRoots } from '../dev/runtime-dev.mjs'
import { ownedPaths, restagePlugin, stagingKind } from '../dev/stage-plugins.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const distribution = readDistribution(root)
const lock = JSON.parse(readFileSync(join(root, 'desktop.lock.json'), 'utf8'))

function write(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

/** 一个最小的仓库：desktop.lock.json、命令实现、覆盖层、更新源与 SDK（prepareLayout 要用）。 */
function fakeRepo(directory) {
  write(join(directory, 'desktop.lock.json'), readFileSync(join(root, 'desktop.lock.json'), 'utf8'))
  write(join(directory, 'edition/runtime/cli/bin/tokenworks.mjs'), '// entry\n')
  write(join(directory, 'edition/runtime/cli/bin/supervisor.mjs'), '// supervisor\n')
  write(join(directory, 'edition/runtime/runtime.patch.yml'), '- id: tokenworks-desktop\n')
  write(join(directory, 'edition/publisher/runtime-updates.json'), '{"schemaVersion":1}\n')
  mkdirSync(join(directory, 'edition/runtime/sdk'), { recursive: true })
  return directory
}

function fakeBase(directory) {
  write(join(directory, 'runtime/dsh/node_modules/@deepseek-ai/dsh/package.json'), '{"name":"@deepseek-ai/dsh"}\n')
  write(join(directory, 'runtime/dsh/node_modules/@ustc/tokenworks-desktop/package.json'), '{"name":"@ustc/tokenworks-desktop"}\n')
  write(join(directory, 'runtime/node/bin/node'), 'node\n')
  write(join(directory, 'runtime/primary-runtime/dependencies/python/bin/python3'), 'python\n')
  write(join(directory, 'media-browser/chrome-linux64/chrome'), 'chrome\n')
  write(join(directory, 'share/build.json'), '{"version":"0.0.0"}\n')
  return directory
}

test('源码 Host 从官方清单发现可选插件，并优先解析编译后的校园包，兼容已有开发目录', t => {
  const project = mkdtempSync(join(tmpdir(), 'tw-web-plugins-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const upstream = join(project, 'upstream')
  const cli = join(upstream, 'apps/cli')
  const optional = '@deepseek-ai/dsh-experimental-auto-review'
  const campus = '@ustc/tokenworks-desktop'
  write(join(cli, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.0.0', dependencies: { [optional]: 'workspace:*' } }))
  const review = join(project, 'node_modules', optional, 'package.json')
  write(review, JSON.stringify({ name: optional }))
  write(join(project, 'node_modules', campus, 'package.json'), '{}')
  write(join(project, 'campus/package.json'), JSON.stringify({ dependencies: { '@deepseek-ai/dsh': '*', [campus]: '*' } }))
  const bundled = join(project, 'campus/node_modules', campus, 'package.json')
  write(bundled, JSON.stringify({ name: campus, version: '0.3.4', dsh: { bundle: { patch: './cordis.patch.yml' } } }))

  const anchor = campusInstallAnchor(project, upstream)
  const fromInstall = createRequire(anchor)
  const { dependencies } = JSON.parse(readFileSync(anchor, 'utf8'))
  assert.equal(dependencies[optional], 'workspace:*')
  assert.equal(dependencies[campus], '0.3.4')
  assert.equal(fromInstall.resolve(`${optional}/package.json`), review)
  assert.equal(fromInstall.resolve(`${campus}/package.json`), bundled)
  assert.equal(campusInstallAnchor(project, upstream), anchor)
})

test('源码开发的上游路径与 Host 参数分离，构建和 Vitest 保留第一个选项', () => {
  const web = webOptions('dev', ['--skip-build', '--upstream=/work/dsh', '--no-open', '--port', '3081', '--poll=750'])
  assert.equal(web.upstream, '/work/dsh')
  assert.equal(web.pollMs, 750)
  assert.equal(web.skipBuild, true)
  assert.deepEqual(web.args, ['--port', '3081'])
  assert.deepEqual(webOptions('build:web', ['--sourcemap', '--upstream', '/other']).args, ['--sourcemap'])
  assert.deepEqual(webOptions('vitest', ['run', 'packages/client/store', '-t', 'watch']).args, ['run', 'packages/client/store', '-t', 'watch'])
  assert.throws(() => webOptions('dev', ['--no-serve', '--port', '3081']), /--no-serve/)
  assert.throws(() => webOptions('dev', ['--poll=0']), /--poll/)
  assert.throws(() => webOptions('start', ['--host=0.0.0.0']), /回环/)
  assert.throws(() => webOptions('dev', ['--upstream', '--skip-build']), /目录/)
})

test('客户端编译失败不发布半成品，修好后可继续热替换', async t => {
  const lib = mkdtempSync(join(tmpdir(), 'tw-web-bundle-'))
  t.after(() => rmSync(lib, { recursive: true, force: true }))
  const bundle = join(lib, 'client.js')
  writeFileSync(bundle, 'before')
  await assert.rejects(publishClient(lib, stage => {
    writeFileSync(join(stage, 'client.js'), 'partial')
    throw Error('build failed')
  }), /build failed/)
  assert.equal(readFileSync(bundle, 'utf8'), 'before')
  await publishClient(lib, stage => writeFileSync(join(stage, 'client.js'), 'after'))
  assert.equal(readFileSync(bundle, 'utf8'), 'after')
  assert.deepEqual(readdirSync(lib), ['client.js'])
})

test('parseArgs：默认起开发服务器，命令与开关各归各位', () => {
  assert.deepEqual(parseArgs([]), {
    command: 'serve', rest: [], port: 3088, host: '127.0.0.1', skipPrepare: false, watch: true, stagePlugins: true, build: false, help: false,
  })
  const serve = parseArgs(['serve', '--base', '/tmp/base', '--port', '9000', '--host', '::1', '--skip-prepare', '--no-watch', '--no-stage-plugins', '--poll=100'])
  assert.equal(serve.command, 'serve')
  assert.equal(serve.base, '/tmp/base')
  assert.equal(serve.port, 9000)
  assert.equal(serve.host, '::1')
  assert.equal(serve.skipPrepare, true)
  assert.equal(serve.watch, false)
  assert.equal(serve.stagePlugins, false)
  assert.equal(serve.pollMs, 100)
  const status = parseArgs(['status', '--json'])
  assert.equal(status.command, 'status')
  assert.deepEqual(status.rest, ['--json'])
  assert.throws(() => parseArgs(['--port', '0']), /--port/)
  assert.throws(() => parseArgs(['--poll=0']), /--poll/)
  assert.throws(() => parseArgs(['--nope']), /不认识/)
})

test('resolveBase：显式指定、环境变量、构建记录，都没有就报错', () => {
  const work = mkdtempSync(join(tmpdir(), 'tokenworks-dev-base-'))
  try {
    const repo = join(work, 'repo')
    const base = join(work, 'base')
    mkdirSync(repo)
    assert.equal(resolveBase({ repo, base }), base)
    assert.equal(resolveBase({ repo, env: { TOKENWORKS_DEV_BASE: base } }), base)
    write(join(repo, '.local/runtime-build.json'), JSON.stringify({ runtime: join(base, 'runtime/dsh') }))
    assert.equal(resolveBase({ repo, env: {} }), base)
    assert.throws(() => resolveBase({ repo: join(work, 'empty'), env: {} }), /找不到基准版本目录/)
  } finally { rmSync(work, { recursive: true, force: true }) }
})

test('prepareLayout：开发树指向仓库源码，current 解析到版本目录，大目录是真实复制', () => {
  const work = mkdtempSync(join(tmpdir(), 'tokenworks-dev-layout-'))
  try {
    const repo = fakeRepo(join(work, 'repo'))
    const base = fakeBase(join(work, 'base'))
    const paths = prepareLayout({ repo, base })
    assert.equal(realpathSync(paths.current), realpathSync(paths.version))
    assert.equal(lstatSync(join(paths.version, 'bin/supervisor.mjs')).isSymbolicLink(), true)
    assert.equal(readlinkSync(join(paths.version, 'bin/supervisor.mjs')), join(repo, 'edition/runtime/cli/bin/supervisor.mjs'))
    assert.equal(readlinkSync(join(paths.version, 'share/runtime.patch.yml')), join(repo, 'edition/runtime/runtime.patch.yml'))
    assert.equal(readlinkSync(join(paths.version, 'share/runtime-updates.json')), join(repo, 'edition/publisher/runtime-updates.json'))
    const build = JSON.parse(readFileSync(join(paths.version, 'share/build.json'), 'utf8'))
    assert.equal(build.version, `${lock.productVersion}-dev`)
    assert.equal(build.upstreamCommit, lock.commit)
    const staged = join(paths.version, 'runtime/dsh/node_modules/@deepseek-ai/dsh/package.json')
    const original = join(base, 'runtime/dsh/node_modules/@deepseek-ai/dsh/package.json')
    assert.equal(readFileSync(staged, 'utf8'), readFileSync(original, 'utf8'))
    assert.notEqual(statSync(staged).ino, statSync(original).ino, '开发树与基准树不共享 inode')
    // 开发树里的就地写（Host、Python、浏览器的缓存与日志）不能改到基准树。
    writeFileSync(staged, '{"name":"@deepseek-ai/dsh","touched":true}\n')
    assert.equal(readFileSync(original, 'utf8'), '{"name":"@deepseek-ai/dsh"}\n')
    assert.match(readFileSync(join(paths.version, 'bin/tokenworks'), 'utf8'), /tokenworks\.mjs/)
    assert.equal(readFileSync(paths.baseFile, 'utf8').trim(), base)
    // 再准备一次：旧版本目录整个换掉，current 仍然指对。
    prepareLayout({ repo, base, paths })
    assert.equal(realpathSync(paths.current), realpathSync(paths.version))
    assert.equal(readFileSync(join(paths.version, 'runtime/node/bin/node'), 'utf8'), 'node\n')
  } finally { rmSync(work, { recursive: true, force: true }) }
})

test('重摆插件只换开发树里的包，基准树不变', async () => {
  const work = mkdtempSync(join(tmpdir(), 'tokenworks-dev-stage-'))
  try {
    const repo = join(work, 'repo')
    write(join(repo, 'edition/shared/shared-thing.mjs'), 'export const shared = 1\n')
    write(join(repo, 'edition/plugins/demo/lib/shared-thing.mjs'), "// 转一手\n\nexport * from '../../../shared/shared-thing.mjs'\n")
    write(join(repo, 'edition/plugins/demo/lib/index.js'), "import './helper.js'\nimport { shared } from './shared-thing.mjs'\nexport { shared }\n")
    write(join(repo, 'edition/plugins/demo/lib/helper.js'), 'export const helper = "v1"\n')
    write(join(repo, 'edition/plugins/demo/locale/zh.json'), '{"name":"演示"}\n')
    write(join(repo, 'edition/plugins/demo/package.json'), JSON.stringify({
      name: 'demo', version: '1.0.0', main: 'lib/index.js', devDependencies: { x: '1' }, scripts: { test: 'true' },
    }))
    // 基准树里的构建产物：与源码摆出来的一致，外加一个不属于重摆范围的 node_modules。
    const base = join(work, 'base/node_modules/demo')
    write(join(base, 'lib/shared-thing.mjs'), 'export const shared = 1\n')
    write(join(base, 'lib/index.js'), "import './helper.js'\nimport { shared } from './shared-thing.mjs'\nexport { shared }\n")
    write(join(base, 'lib/helper.js'), 'export const helper = "v1"\n')
    write(join(base, 'locale/zh.json'), '{"name":"演示"}\n')
    write(join(base, 'package.json'), '{"name":"demo","version":"1.0.0","private":true}\n')
    write(join(base, 'node_modules/keep/index.js'), 'module.exports = 1\n')
    const dev = join(work, 'dev/node_modules/demo')
    cloneTree(base, dev)

    write(join(repo, 'edition/plugins/demo/lib/helper.js'), 'export const helper = "v2"\n')
    const entry = { id: 'demo', name: 'demo', source: 'edition/plugins/demo' }
    const workDirectory = join(work, 'stage')
    mkdirSync(workDirectory)
    const result = await restagePlugin({ root: repo, entry, packageDirectory: dev, distribution: { plugins: [] }, workDirectory })
    assert.equal(result.client, false)
    assert.equal(readFileSync(join(dev, 'lib/helper.js'), 'utf8'), 'export const helper = "v2"\n')
    assert.equal(readFileSync(join(base, 'lib/helper.js'), 'utf8'), 'export const helper = "v1"\n', '基准树不能被改写')
    assert.equal(readFileSync(join(dev, 'lib/shared-thing.mjs'), 'utf8'), 'export const shared = 1\n', '转一手的共享文件换成共享文件本身')
    const manifest = JSON.parse(readFileSync(join(dev, 'package.json'), 'utf8'))
    assert.equal(manifest.private, true)
    assert.equal(manifest.devDependencies, undefined)
    assert.equal(manifest.scripts, undefined)
    assert.equal(readFileSync(join(dev, 'node_modules/keep/index.js'), 'utf8'), 'module.exports = 1\n', '不属于重摆范围的路径保持原样')
    assert.ok(ownedPaths(entry).includes('lib'))
    assert.deepEqual(readdirSyncSorted(workDirectory), [], '临时目录用完即删')
  } finally { rmSync(work, { recursive: true, force: true }) }
})

function readdirSyncSorted(directory) {
  return readdirSync(directory).sort()
}

test('stagingKind：每个随包插件的摆法与它的源码目录一致', () => {
  const unsupported = []
  for (const entry of bundledPlugins(distribution)) {
    const kind = stagingKind(entry)
    if (kind === 'lib') assert.ok(existsSync(join(root, entry.source, 'lib')), `${entry.id} 应有 lib/`)
    else if (kind === 'host') assert.ok(existsSync(join(root, entry.source, 'src/host')), `${entry.id} 应有 src/host/`)
    else unsupported.push(entry.id)
  }
  assert.deepEqual(unsupported.sort(), [
    'dsh-artifact-services', 'dsh-knowledge-studio', 'dsh-mail-assistant', 'dsh-wechat', 'eduwork-annotation', 'literature', 'mermaid',
    'tokenworks-codex', 'tokenworks-desktop', 'tokenworks-qoder', 'tool-browser',
  ])
})

test('classifyChanges：命令实现与覆盖层重启，client bundle 热替换，开发树做不到的只提示', () => {
  const runtime = classifyChanges({
    paths: ['edition/runtime/cli/lib/cli.mjs', 'edition/runtime/runtime.patch.yml', 'edition/shared/software-update-protocol.mjs'], distribution,
  })
  assert.deepEqual(runtime.restart.sort(), ['edition/runtime/cli', 'edition/runtime/runtime.patch.yml', 'edition/shared'])
  assert.deepEqual(runtime.plugins, [])
  assert.deepEqual(runtime.notes, [])

  const client = classifyChanges({ paths: ['edition/plugins/tokenworks-usage/src/client.js'], distribution })
  assert.deepEqual(client.restart, [])
  assert.equal(client.plugins.length, 1)
  assert.equal(client.plugins[0].entry.id, 'tokenworks-usage')
  assert.equal(client.plugins[0].clientOnly, true)

  const mixed = classifyChanges({ paths: ['edition/plugins/tokenworks-usage/src/client.js', 'edition/plugins/tokenworks-usage/lib/index.js'], distribution })
  assert.equal(mixed.plugins[0].clientOnly, false)

  const unsupported = classifyChanges({
    paths: ['edition/plugins/dsh-mail/lib/index.js', 'edition/plugins/tokenworks-desktop/lib/index.js', 'edition/distribution.json'], distribution,
  })
  assert.deepEqual(unsupported.restart, [])
  assert.deepEqual(unsupported.plugins, [])
  assert.equal(unsupported.notes.length, 3)

  const ignored = classifyChanges({ paths: ['edition/runtime/sdk/tokenworks-sdk.mjs', 'edition/runtime/README.md', 'README.md'], distribution })
  assert.deepEqual(ignored, { restart: [], plugins: [], notes: [] })
})

test('createWatcher（轮询）：源码变更触发一次回调', async () => {
  const work = mkdtempSync(join(tmpdir(), 'tokenworks-dev-watch-'))
  try {
    const repo = join(work, 'repo')
    const file = join(repo, 'edition/runtime/cli/lib/x.mjs')
    write(file, 'export const v = 1\n')
    const changes = []
    let resolveSeen
    const seen = new Promise(resolve => { resolveSeen = resolve })
    const watcher = createWatcher({ repo, pollMs: 20, onChange: batch => { changes.push(...batch); resolveSeen() } })
    await new Promise(done => setTimeout(done, 60))
    writeFileSync(file, 'export const v = 2\n')
    await Promise.race([seen, new Promise((_, reject) => setTimeout(() => reject(new Error('没有收到变更')), 5_000))])
    watcher.close()
    assert.ok(changes.includes('edition/runtime/cli/lib/x.mjs'))
  } finally { rmSync(work, { recursive: true, force: true }) }
})

test('readyMessage：就绪地址带上启动行里的 token，状态里没有时退回监听地址', () => {
  const withToken = { baseURL: 'http://127.0.0.1:3088/', launchURL: 'http://127.0.0.1:3088/?token=abc123', version: '0.3.3-dev' }
  assert.equal(readyMessage(withToken), '已就绪（版本 0.3.3-dev）：http://127.0.0.1:3088/?token=abc123')
  assert.equal(readyMessage({ baseURL: 'http://127.0.0.1:3088/', version: '0.3.3-dev' }), '已就绪（版本 0.3.3-dev）：http://127.0.0.1:3088/')
})

test('devEnvironment 与 watchRoots：环境与监听范围都在开发树和 edition 下', () => {
  const paths = devPaths('/repo')
  assert.deepEqual(devEnvironment(paths, { PATH: '/bin', TOKENWORKS_PREFIX: '/somewhere' }), {
    PATH: '/bin', TOKENWORKS_PREFIX: paths.prefix, XDG_DATA_HOME: paths.data, XDG_STATE_HOME: paths.state, XDG_CONFIG_HOME: paths.config,
  })
  assert.deepEqual(watchRoots('/repo').map(item => item.dir),
    ['/repo/edition/runtime', '/repo/edition/shared', '/repo/edition/plugins', '/repo/edition'])
})
