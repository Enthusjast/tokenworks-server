// tools/build/shared-files.mjs（审计 1215 R4）：edition/shared/ 的文件随插件进安装包时换成真文件，安装包里每个插件自包含。
import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSelfContained, bundleSharedFiles, sharedForward, sharedForwards } from '../build/shared-files.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SHARED = join(ROOT, 'edition/shared')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-shared-files-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const shared = join(dir, 'shared'), plugin = join(dir, 'node_modules/@ustc/demo')
  mkdirSync(shared, { recursive: true })
  mkdirSync(join(plugin, 'lib'), { recursive: true })
  return { shared, plugin }
}

test('认得转一手的文件：注释之外只有一行 export * from …/shared/<名>', () => {
  assert.deepEqual(sharedForward("// 说明\n\nexport * from '../../../shared/atomic-write.mjs'\n"), { specifier: '../../../shared/atomic-write.mjs', name: 'atomic-write.mjs' })
  assert.deepEqual(sharedForward('export * from "../../../shared/a.js";\r\n'), { specifier: '../../../shared/a.js', name: 'a.js' })
  assert.equal(sharedForward("export * from '../../../shared/a.mjs'\nexport const x = 1\n"), undefined)
  assert.equal(sharedForward("export * from './a.mjs'\n"), undefined)
  assert.equal(sharedForward("export { a } from '../../../shared/a.mjs'\n"), undefined)
})

test('打包时转一手的文件换成共享文件本身，其他文件不动', t => {
  const { shared, plugin } = fixture(t)
  writeFileSync(join(shared, 'helper.mjs'), "import { x } from './dep.mjs'\nexport const helper = x\n")
  writeFileSync(join(shared, 'dep.mjs'), 'export const x = 1\n')
  writeFileSync(join(plugin, 'lib/helper.mjs'), "// 转一手\nexport * from '../../../shared/helper.mjs'\n")
  writeFileSync(join(plugin, 'lib/dep.mjs'), "export * from '../../../shared/dep.mjs'\n")
  writeFileSync(join(plugin, 'lib/index.js'), "import { helper } from './helper.mjs'\nexport default helper\n")
  assert.deepEqual(bundleSharedFiles(plugin, shared), ['lib/dep.mjs', 'lib/helper.mjs'])
  assert.equal(readFileSync(join(plugin, 'lib/helper.mjs'), 'utf8'), readFileSync(join(shared, 'helper.mjs'), 'utf8'))
  assert.equal(readFileSync(join(plugin, 'lib/index.js'), 'utf8'), "import { helper } from './helper.mjs'\nexport default helper\n")
})

test('共享文件依赖的另一个共享文件插件没有转一手时失败', t => {
  const { shared, plugin } = fixture(t)
  writeFileSync(join(shared, 'helper.mjs'), "export * from './dep.mjs'\n")
  writeFileSync(join(shared, 'dep.mjs'), 'export const x = 1\n')
  writeFileSync(join(plugin, 'lib/helper.mjs'), "export * from '../../../shared/helper.mjs'\n")
  assert.throws(() => bundleSharedFiles(plugin, shared), /lib\/helper\.mjs imports \.\/dep\.mjs, which is not in the package/)
})

test('转一手到不存在的共享文件时失败', t => {
  const { shared, plugin } = fixture(t)
  writeFileSync(join(plugin, 'lib/gone.mjs'), "export * from '../../../shared/gone.mjs'\n")
  assert.throws(() => bundleSharedFiles(plugin, shared), /edition\/shared\/gone\.mjs, which does not exist/)
})

test('残留的跨目录 import（不是标准转一手写法）让打包失败', t => {
  const { shared, plugin } = fixture(t)
  writeFileSync(join(shared, 'helper.mjs'), 'export const helper = 1\n')
  writeFileSync(join(plugin, 'lib/index.js'), "import { helper } from '../../../shared/helper.mjs'\nexport default helper\n")
  assert.throws(() => bundleSharedFiles(plugin, shared), /outside the package/)
  writeFileSync(join(plugin, 'lib/index.js'), "export default () => import('../../other/x.js')\n")
  assert.throws(() => assertSelfContained(plugin), /outside the package/)
  writeFileSync(join(plugin, 'lib/index.js'), "module.exports = require('../../../shared/helper.mjs')\n")
  assert.throws(() => assertSelfContained(plugin), /outside the package/)
})

test('插件目录之内、lib 以外的相对 import 可以（remote 的 vendor/）', t => {
  const { plugin } = fixture(t)
  mkdirSync(join(plugin, 'vendor'))
  writeFileSync(join(plugin, 'vendor/core.js'), 'export {}\n')
  writeFileSync(join(plugin, 'package.json'), '{}\n')
  writeFileSync(join(plugin, 'lib/index.js'), "import '../vendor/core.js'\nimport manifest from '../package.json' with { type: 'json' }\nexport { manifest }\n")
  assertSelfContained(plugin)
})

test('源码树里每个转一手的文件都指向 edition/shared 里存在的同名文件', () => {
  const plugins = join(ROOT, 'edition/plugins')
  let count = 0
  for (const plugin of readdirSync(plugins)) {
    for (const forward of sharedForwards(join(plugins, plugin, 'lib'))) {
      count++
      assert.equal(forward.target, join(SHARED, forward.name), `${forward.file} 的路径层数不对`)
      assert.ok(existsSync(forward.target), `${forward.file} 指向的共享文件不存在`)
      assert.equal(basename(forward.file), forward.name, `${forward.file} 应与共享文件同名`)
    }
  }
  assert.ok(count > 0)
})

test('源码树里所有原样复制 lib 的自研插件，打包后都自包含', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-shared-files-tree-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const plugin of ['tokenworks-desktop', 'tokenworks-remote', 'tokenworks-usage', 'tokenworks-failure-report', 'workbench-native', 'tokenworks-skins', 'tokenworks-hero-scenes', 'tokenworks-guide', 'tokenworks-tool-search']) {
    const source = join(ROOT, 'edition/plugins', plugin), destination = join(dir, plugin)
    if (!existsSync(join(source, 'lib'))) continue
    cpSync(join(source, 'lib'), join(destination, 'lib'), { recursive: true })
    // build-campus 在复制 lib 之前就把 remote 的 vendor/ 放进安装包。
    if (existsSync(join(source, 'vendor'))) cpSync(join(source, 'vendor'), join(destination, 'vendor'), { recursive: true })
    if (existsSync(join(source, 'package.json'))) cpSync(join(source, 'package.json'), join(destination, 'package.json'))
    bundleSharedFiles(destination, SHARED)
    for (const forward of sharedForwards(join(source, 'lib'))) {
      const packaged = join(destination, 'lib', forward.file.slice(join(source, 'lib').length + 1))
      assert.deepEqual(readFileSync(packaged), readFileSync(join(SHARED, forward.name)))
    }
  }
})
