// 随包插件清单（edition/distribution.json 的 plugins，审计 1215 R3）与其他登记处一致：
// 源目录与包名、来源登记（SOURCES.json）、上游分类文档（PLUGIN-UPSTREAMS.md）、检查清单；打包入口和开发用配置只从清单取插件。
// 新增插件漏登一处时在这里失败，而不是测试悄悄不跑。
import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DERIVED_CONFIG, TEST_GROUPS, UPSTREAM_KINDS, bundledPlugins, pluginDirectory, readDistribution } from '../build/plugin-registry.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const read = path => readFileSync(join(root, path), 'utf8')
const distribution = readDistribution(root)
const rows = distribution.plugins
const sources = JSON.parse(read('tools/upstream/SOURCES.json'))

/** 插件目录里的测试文件（不进 node_modules）。 */
function testFiles(directory) {
  const found = []
  const walk = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.test\.(?:mjs|js|ts|tsx)$/.test(entry.name)) found.push(path.slice(root.length + 1).replaceAll('\\', '/'))
    }
  }
  walk(join(root, directory))
  return found.sort()
}

test('每行字段齐全，id、包名不重复，源目录的 package.json 与包名一致', () => {
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length, 'duplicate plugin id')
  assert.equal(new Set(rows.map(row => row.name)).size, rows.length, 'duplicate package name')
  for (const row of rows) {
    assert.ok(row.id && row.name && row.source, `${row.id}: id, name and source are required`)
    const manifest = join(root, row.source, 'package.json')
    assert.ok(existsSync(manifest), `${row.id}: ${row.source}/package.json is missing`)
    assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).name, row.name, `${row.id}: package name differs from ${row.source}/package.json`)
    assert.ok(Object.hasOwn(TEST_GROUPS, row.tests?.group), `${row.id}: tests.group must be one of ${Object.keys(TEST_GROUPS).join(', ')}`)
    assert.ok(Object.hasOwn(UPSTREAM_KINDS, row.upstream), `${row.id}: upstream must be one of ${Object.keys(UPSTREAM_KINDS).join(', ')}`)
    if (row.derivedConfig !== undefined) {
      assert.ok(Object.hasOwn(DERIVED_CONFIG, row.derivedConfig), `${row.id}: unknown derivedConfig`)
      assert.equal(row.config, undefined, `${row.id}: config and derivedConfig together`)
    }
  }
  // 算出的配置都能算出来。
  for (const row of bundledPlugins(distribution)) assert.equal(row.derivedConfig, undefined)
})

test('edition/plugins/ 下的每个插件都在清单里', () => {
  const listed = new Set(rows.map(pluginDirectory))
  for (const name of readdirSync(join(root, 'edition/plugins'))) {
    if (!existsSync(join(root, 'edition/plugins', name, 'package.json'))) continue
    assert.ok(listed.has(name), `edition/plugins/${name} is not in edition/distribution.json plugins`)
  }
})

test('上游类别与 SOURCES.json、PLUGIN-UPSTREAMS.md 一致', () => {
  const firstParty = new Set(sources.firstPartyPlugins)
  const community = new Set(sources.communityPackages.map(row => row.name))
  const registered = new Set([...sources.files, ...sources.addedFiles].map(row => row.path)
    .filter(path => path.startsWith('edition/plugins/')).map(path => path.split('/')[2]))
  const doc = read('docs/upstream/PLUGIN-UPSTREAMS.md')
  const sections = Object.fromEntries(Object.entries(UPSTREAM_KINDS).map(([kind, heading]) => {
    const start = doc.indexOf(`## ${heading}`)
    assert.ok(start >= 0, `PLUGIN-UPSTREAMS.md has no section ${heading}`)
    const end = doc.indexOf('\n## ', start + 1)
    return [kind, doc.slice(start, end < 0 ? undefined : end)]
  }))
  const kinds = new Map()
  for (const row of rows) {
    const directory = pluginDirectory(row)
    // 同一目录里的几个包（知识工作室和它的共享服务）同属一类。
    assert.equal(kinds.get(directory) ?? row.upstream, row.upstream, `${directory}: rows disagree on upstream`)
    kinds.set(directory, row.upstream)
  }
  for (const [directory, kind] of kinds) {
    assert.equal(firstParty.has(directory), kind === 'first-party', `${directory}: upstream ${kind} but SOURCES.json firstPartyPlugins ${firstParty.has(directory) ? 'lists' : 'does not list'} it`)
    if (kind !== 'first-party') assert.ok(registered.has(directory), `${directory}: no source rows in SOURCES.json`)
    if (kind === 'npm') {
      const names = rows.filter(row => pluginDirectory(row) === directory).map(row => row.name)
      assert.ok(names.some(name => community.has(name)), `${directory}: upstream npm but not in SOURCES.json communityPackages`)
    }
    for (const [other, text] of Object.entries(sections)) {
      assert.equal(text.includes(`\`${directory}\``), other === kind, `${directory}: PLUGIN-UPSTREAMS.md lists it ${other === kind ? 'outside' : 'under'} ${UPSTREAM_KINDS[other]}`)
    }
  }
})

test('打包入口 build-campus.mjs 只从清单取插件', () => {
  const text = read('tools/build/build-campus.mjs')
  assert.match(text, /^const entries = bundledPlugins\(distribution\)$/m)
  assert.doesNotMatch(text, /\{ id: '[^']+', name: '[^']+', source: /, 'build-campus lists a plugin by hand; add it to edition/distribution.json plugins')
  assert.doesNotMatch(text, /const selected = /)
  assert.match(text, /entries\.filter\(entry => entry\.isolatedBuild\)/)
  assert.match(text, /\{ insert: entries\.map\(entry => cordisEntry\(/)
})

test('开发用配置 configure-desktop-dev.mjs 只从清单取插件', () => {
  const text = read('tools/build/configure-desktop-dev.mjs')
  assert.match(text, /^const entries = readDistribution\(root\)\.plugins$/m)
  assert.doesNotMatch(text, /\{ id: '[^']+', name: '[^']+', source: /, 'configure-desktop-dev lists a plugin by hand; add it to edition/distribution.json plugins')
})

test('每个插件的单测都在它登记的地方跑', () => {
  const listed = group => {
    const result = spawnSync(process.execPath, [join(root, 'tools/checks.mjs'), 'list', group], { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.replaceAll('\\', '/')
  }
  const repo = listed('repo'), campus = listed('campus')
  for (const row of rows) {
    const directory = pluginDirectory(row), { group, unrun = [] } = row.tests
    const files = testFiles(row.source)
    for (const file of unrun) assert.ok(files.includes(file.startsWith(row.source) ? file : `${row.source}/${file}`), `${row.id}: tests.unrun lists a file that does not exist: ${file}`)
    const expected = files.filter(file => !unrun.some(skip => file === `${row.source}/${skip}`))
    if (group === 'repo' || group === 'campus') {
      assert.equal(new RegExp(`插件单测：${directory}[（\\n]`).test(repo), group === 'repo', `${row.id}: repo group ${group === 'repo' ? 'misses' : 'should not run'} its tests`)
      assert.ok(new RegExp(`校园行为测试：${directory}[（\\n]`).test(campus), `${row.id}: campus group misses its tests`)
      assert.ok(expected.length > 0, `${row.id}: tests.group ${group} but no test files`)
    } else if (group === 'campus-step') {
      // 整包自检（npm run check）覆盖全部测试；否则每个测试文件都要出现在某一项里。
      if (!campus.includes(`--prefix ${row.source} run check`)) {
        for (const file of expected.filter(file => /\/test\/[^/]+\.test\.(?:mjs|js)$/.test(file))) {
          assert.ok(campus.includes(file) || repo.includes(file), `${row.id}: ${file} is not run by any check; add it to a campus step or list it in tests.unrun`)
        }
      }
    } else if (group === 'package-build') {
      const manifest = JSON.parse(read(`${directory === 'dsh-knowledge-studio' ? 'edition/plugins/dsh-knowledge-studio' : row.source}/package.json`))
      assert.ok(manifest.scripts?.check, `${row.id}: package-build needs an npm check script`)
      assert.ok(row.isolatedBuild || directory === 'dsh-knowledge-studio', `${row.id}: package-build needs isolatedBuild (or to be part of the Studio build)`)
    } else if (group === 'none') {
      assert.deepEqual(expected, [], `${row.id}: tests.group none but it has test files`)
    }
  }
})
