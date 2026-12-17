import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLegacyPlugins, startPluginMigration } from '../lib/plugin-migration.js'
import { pluginNotice, pluginNoticeText, pluginMigrationSettled, shownPluginNotice } from '../src/plugin-notice.js'

async function oldHome(t, dependencies, bundles = []) {
  const root = await mkdtemp(join(tmpdir(), 'tw-plugins-')); t.after(() => rm(root, { recursive: true, force: true }))
  const old = join(root, 'tokenworks-electron', 'dsh'), profile = join(old, 'profiles', 'desktop-017'), home = join(root, 'new')
  await mkdir(profile, { recursive: true }); await mkdir(home)
  await writeFile(join(profile, 'package.json'), JSON.stringify({ dependencies, dsh: { profile: { bundles } } }))
  return { root, old, profile, home }
}
// 插件管理器的替身：按插件名给出结果，记下每次安装的 spec 和选项。
function manager(outcomes, bundles = []) {
  const calls = []
  return { calls, listBundles: async () => bundles,
    installBundle: async (spec, options) => {
      calls.push([spec, options])
      const answer = outcomes[spec] ?? { application: 'applied' }
      if (answer instanceof Error) throw answer
      return answer
    } }
}
const incompatible = { application: 'failed', error: { code: 'incompatible-version' } }

test('旧版安装清单：只取用户装的插件；不是注册表版本号的（本地路径、git、npm 别名、网址）只列出来，不自动装', async t => {
  const f = await oldHome(t, {
    'dsh-alpha': '^1.2.0', '@scope/beta': '2.0.0', 'local-plugin': 'file:../../plugins-src/local', 'gone-plugin': 'link:../missing',
    'git-plugin': 'github:someone/git-plugin#v1', '@eduwork/generated-profile': 'file:x', 'Bad Name': '1.0.0', 'ws': 'workspace:*', flag: '--registry=x',
    'alias-plugin': 'npm:evil@1.0.0', 'url-plugin': 'https://example.invalid/p.tgz', 'range-plugin': '>=1.0.0 <2 || 3.x',
  }, ['dsh-alpha', 'local-plugin', '@eduwork/generated-profile'])
  await mkdir(join(f.old, 'plugins-src', 'local'), { recursive: true })
  assert.deepEqual(await readLegacyPlugins(f.old), [
    { name: '@scope/beta', spec: '@scope/beta@2.0.0', kind: 'registry', enabled: false },
    { name: 'alias-plugin', spec: null, kind: 'manual', enabled: false },
    { name: 'dsh-alpha', spec: 'dsh-alpha@^1.2.0', kind: 'registry', enabled: true },
    { name: 'git-plugin', spec: null, kind: 'manual', enabled: false },
    { name: 'gone-plugin', spec: null, kind: 'manual', enabled: false },
    { name: 'local-plugin', spec: null, kind: 'manual', enabled: true },
    { name: 'range-plugin', spec: 'range-plugin@>=1.0.0 <2 || 3.x', kind: 'registry', enabled: false },
    { name: 'url-plugin', spec: null, kind: 'manual', enabled: false },
  ])
  assert.deepEqual(await readLegacyPlugins(join(f.root, 'nowhere')), [])
})

test('重新安装：恢复启用状态，不兼容的先试最新版，新版已有的不动，各类结果分别记下', async t => {
  const f = await oldHome(t, { 'dsh-alpha': '^1.2.0', 'dsh-old': '0.3.0', 'dsh-newer': '^0.1.0', 'dsh-build': '1.0.0', 'dsh-restart': '1.0.0', 'gone-plugin': 'file:../missing', 'dsh-shipped': '1.0.0', '@eduwork/dsh-memory': '0.1.2' }, ['dsh-alpha', '@eduwork/dsh-memory'])
  const m = manager({
    'dsh-old@0.3.0': incompatible, 'dsh-old@latest': incompatible,
    'dsh-newer@^0.1.0': incompatible,
    'dsh-build@1.0.0': { application: 'failed', error: { code: 'operation' }, pendingBuilds: ['sharp'] },
    'dsh-restart@1.0.0': { application: 'restart-required' },
  }, [{ name: 'dsh-shipped', installed: false, availability: 'installation' }, { name: 'dsh-catalog', installed: false, availability: 'missing' }])
  // 产品内置的包（插件管理器不列出）不装用户那份。
  const logs = [], run = startPluginMigration({ home: f.home, findSource: async () => f.old, pluginManager: m, bundled: new Set(['@eduwork/dsh-memory']), log: line => logs.push(line) })
  assert.equal(run.status().state, 'running')
  await run.settled
  assert.deepEqual(run.status(), { state: 'done', acknowledged: false, results: [
    { name: 'dsh-alpha', outcome: 'installed' }, { name: 'dsh-build', outcome: 'needs-approval' }, { name: 'dsh-newer', outcome: 'installed' },
    { name: 'dsh-old', outcome: 'incompatible' }, { name: 'dsh-restart', outcome: 'restart' }, { name: 'gone-plugin', outcome: 'manual' },
  ] })
  assert.deepEqual(m.calls.find(([spec]) => spec === 'dsh-alpha@^1.2.0')[1], { enabled: true })
  assert.equal(m.calls.some(([spec]) => spec.startsWith('@eduwork/dsh-memory')), false)
  assert.deepEqual(m.calls.find(([spec]) => spec === 'dsh-old@0.3.0')[1], { enabled: false })
  assert.ok(m.calls.some(([spec]) => spec === 'dsh-newer@latest'))
  assert.equal(m.calls.some(([spec]) => spec.startsWith('dsh-shipped')), false)
  // 没有替用户批准安装脚本。
  assert.equal(m.calls.some(([, options]) => 'approvedBuilds' in options), false)
  assert.deepEqual(logs, ['tokenworks-plugins: installed=3 incompatible=1 failed=0 manual=1 other=1'])
  // 走完后不再运行；用户点过「知道了」后不再提示。
  await run.acknowledge()
  const again = manager({}), next = startPluginMigration({ home: f.home, findSource: async () => f.old, pluginManager: again })
  await next.settled
  assert.equal(again.calls.length, 0); assert.equal(next.status().acknowledged, true); assert.equal(next.status().results.length, 6)
})

test('没装上的下次启动再试，最多三次；没有旧数据或没有插件时不提示', async t => {
  const f = await oldHome(t, { 'dsh-alpha': '1.0.0', 'dsh-flaky': '1.0.0' })
  const failing = { 'dsh-flaky@1.0.0': new Error('network') }
  const start = outcomes => { const m = manager(outcomes); return [m, startPluginMigration({ home: f.home, findSource: async () => f.old, pluginManager: m })] }
  let [m, run] = start(failing); await run.settled
  assert.deepEqual(run.status(), { state: 'idle', acknowledged: false, results: [{ name: 'dsh-alpha', outcome: 'installed' }, { name: 'dsh-flaky', outcome: 'failed' }] })
  await run.acknowledge();
  [m, run] = start(failing); await run.settled
  // 已装好的不重装；结果没变，用户看过的不再提示。
  assert.deepEqual(m.calls.map(([spec]) => spec), ['dsh-flaky@1.0.0']); assert.equal(run.status().acknowledged, true); assert.equal(run.status().state, 'idle');
  [m, run] = start(failing); await run.settled
  assert.equal(run.status().state, 'done');
  [m, run] = start({}); await run.settled
  assert.equal(m.calls.length, 0)

  const empty = await oldHome(t, {})
  const none = startPluginMigration({ home: empty.home, findSource: async () => empty.old, pluginManager: manager({}) }); await none.settled
  assert.deepEqual(none.status(), { state: 'done', acknowledged: true, results: [] })
  const fresh = await oldHome(t, { 'dsh-alpha': '1.0.0' })
  const nothing = startPluginMigration({ home: fresh.home, findSource: async () => null, pluginManager: manager({}) }); await nothing.settled
  assert.deepEqual(nothing.status(), { state: 'done', acknowledged: true, results: [] })
  // 没有插件管理器（服务没加载）时什么都不做，下次再说。
  const absent = startPluginMigration({ home: fresh.home, findSource: async () => fresh.old, pluginManager: undefined }); await absent.settled
  assert.equal(JSON.parse(await readFile(join(fresh.home, '.tokenworks-plugin-migration.json'), 'utf8')).done, true)
})

test('提示：装上的、不兼容的、没装上的分开说，正在装或已看过时不提示', () => {
  const results = [{ name: 'a', outcome: 'installed' }, { name: 'b', outcome: 'restart' }, { name: 'c', outcome: 'incompatible' }, { name: 'd', outcome: 'failed' }, { name: 'e', outcome: 'needs-approval' }, { name: 'f', outcome: 'missing-source' }, { name: 'g', outcome: 'manual' }]
  assert.equal(pluginNotice({ state: 'running', acknowledged: false, results }), null)
  assert.equal(pluginNotice({ state: 'done', acknowledged: true, results }), null)
  assert.equal(pluginNotice({ state: 'done', acknowledged: false, results: [] }), null)
  const notice = pluginNotice({ state: 'done', acknowledged: false, results })
  assert.deepEqual(notice, { restart: true, released: [], archived: 0, contained: [], paused: [], installed: ['a', 'b'], incompatible: ['c'], failed: ['d', 'e', 'f'], manual: ['g'] })
  const text = key => ({ pluginsInstalled: '装了{n}个：{names}。', pluginsRestart: '重开生效。', pluginsIncompatible: '不兼容：{names}。', pluginsFailed: '没装上：{names}。', pluginsManual: '要手动装：{names}。', pluginsSettings: '设置不迁移。' })[key]
  assert.equal(pluginNoticeText(notice, text), '装了2个：a、b。重开生效。不兼容：c。没装上：d、e、f。要手动装：g。设置不迁移。')
  assert.equal(pluginNoticeText({ restart: false, installed: [], incompatible: ['c'], failed: [] }, text), '不兼容：c。设置不迁移。')
  // 启动时停用的同名用户包：重装还在进行或已看过也照样说，只说这一件时不提设置迁移。
  const builtin = key => key === 'pluginsBuiltin' ? '{names} 已内置。' : text(key)
  for (const state of [{ state: 'running', acknowledged: false, results }, { state: 'done', acknowledged: true, results }, { state: 'idle', acknowledged: true, results: [] }]) {
    const only = pluginNotice({ ...state, released: ['@eduwork/dsh-memory'] })
    assert.deepEqual(only, { restart: false, released: ['@eduwork/dsh-memory'], archived: 0, contained: [], paused: [], installed: [], incompatible: [], failed: [], manual: [] })
    assert.equal(pluginNoticeText(only, builtin), '@eduwork/dsh-memory 已内置。')
  }
  assert.equal(pluginNoticeText(pluginNotice({ state: 'done', acknowledged: false, results: [results[2]], released: ['x', 'y'] }), builtin), 'x、y 已内置。不兼容：c。设置不迁移。')
  assert.equal(pluginNotice({ state: 'done', acknowledged: true, results, released: [] }), null)
  // 运行中出错被停用的用户自装插件：单独也提示，关掉时只标这一条。
  const stopped = pluginNotice({ state: 'idle', acknowledged: true, results: [], contained: ['dsh-plugin-memory'] })
  assert.deepEqual(stopped, { restart: false, released: [], archived: 0, contained: ['dsh-plugin-memory'], paused: [], installed: [], incompatible: [], failed: [], manual: [] })
  assert.equal(pluginNoticeText(stopped, key => key === 'pluginsContained' ? '{names} 不兼容，已停用。' : text(key)), 'dsh-plugin-memory 不兼容，已停用。')
  assert.deepEqual(shownPluginNotice(stopped), { results: false, archived: 0, released: [], contained: ['dsh-plugin-memory'], paused: [] })
  const paused = pluginNotice({ state: 'idle', acknowledged: true, results: [], paused: ['dsh-social-bridge-plugin'] })
  assert.deepEqual(paused, { restart: false, released: [], archived: 0, contained: [], paused: ['dsh-social-bridge-plugin'], installed: [], incompatible: [], failed: [], manual: [] })
  assert.equal(pluginNoticeText(paused, key => key === 'pluginsPaused' ? '{names} 已暂停。' : text(key)), 'dsh-social-bridge-plugin 已暂停。')
  assert.deepEqual(shownPluginNotice(paused).paused, ['dsh-social-bridge-plugin'])
  assert.equal(pluginMigrationSettled({ state: 'idle', results: [] }), false)
  assert.equal(pluginMigrationSettled({ state: 'running', results }), false)
  assert.equal(pluginMigrationSettled({ state: 'idle', results }), true)
  assert.equal(pluginMigrationSettled({ state: 'done', results: [] }), true)
  // 归档补修还没走完时继续问，归档数可能稍后才有。
  assert.equal(pluginMigrationSettled({ state: 'done', results: [], waiting: true }), false)
  assert.equal(pluginMigrationSettled({ state: 'done', results: [], waiting: false }), true)
})
