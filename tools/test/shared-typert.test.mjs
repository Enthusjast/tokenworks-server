// edition/shared/typert-manifest.mjs（审计 1215 R4）：自研插件的 typert.host.js、typert.remote-client.js 改为按包名生成。
// 此前各份的差异：desktop、workbench-native 的 remote-client 有具名导出 TYPERT_REMOTE，usage、failure-report、remote
// 只有默认导出；包名有的手写、有的取 typert-schemas.js 的 packageName。统一后两种导出都有，包名照旧。
// bootstrap、models（审计 R4 收尾）此前也是手写包名、remote-client 只有默认导出；bootstrap 手写界面里另抄的那份描述格式
// 不经这里，由它自己的一致性测试核对。
// 这里按 dsh-typert-loader 挂载时的检查核对清单形状，并核对每个插件的包名与 package.json 相同。
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { hostTypert, remoteTypert } from '../../edition/shared/typert-manifest.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const PLUGINS = ['tokenworks-bootstrap', 'tokenworks-desktop', 'tokenworks-failure-report', 'tokenworks-models', 'tokenworks-remote', 'tokenworks-usage', 'workbench-native']

// repo 组没有官方运行时，插件的 typert-schemas.js 引用的 zod 解析不到。这里只关心包名和导出，
// 把 zod 换成一个什么都能调用的替身：描述的内容不同，但 host 和 remote 两面拿到的是同一个数组。
const ZOD_STUB = 'const p = new Proxy(function () {}, { get: (_, key) => key === "then" ? undefined : p, apply: () => p, construct: () => p }); export const z = p; export default p;'
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === 'zod') return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(ZOD_STUB)}), shortCircuit: true }
  return next(specifier, context)
}`))

/** dsh-typert-loader（@deepseek-ai/dsh-typert-loader lib/index.js）挂载时对 TYPERT 的检查。 */
function assertLoaderAccepts(packageName, manifest) {
  assert.equal(typeof manifest, 'object')
  assert.equal(manifest.package, packageName)
  assert.equal(manifest.face, 'host')
  assert.ok(Array.isArray(manifest.schemas))
  for (const key of ['services', 'events', 'objects']) assert.ok(Array.isArray(manifest.model[key]), key)
  assert.ok(Array.isArray(manifest.invocations))
}

test('host 清单与 remote 描述的形状', () => {
  const invocations = [{ id: '@ustc/demo#x/y' }]
  const host = hostTypert('@ustc/demo', invocations)
  assertLoaderAccepts('@ustc/demo', host)
  assert.deepEqual(host, { package: '@ustc/demo', face: 'host', schemas: [], invocations, model: { services: [], events: [], objects: [] } })
  assert.equal(host.invocations, invocations)
  assert.deepEqual(remoteTypert('@ustc/demo', invocations), { package: '@ustc/demo', descriptors: invocations })
  // 每次生成新对象，插件之间不共享可变的数组。
  assert.notEqual(hostTypert('@ustc/a', []).schemas, hostTypert('@ustc/b', []).schemas)
})

for (const plugin of PLUGINS) {
  test(`${plugin}：包名与 package.json 相同，两面用同一份调用描述`, async () => {
    const directory = join(ROOT, 'edition/plugins', plugin)
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    const { name } = manifest
    assert.equal(manifest.exports['./typert'], './lib/typert.host.js')
    const host = await import(pathToFileURL(join(directory, 'lib/typert.host.js')))
    const remote = await import(pathToFileURL(join(directory, 'lib/typert.remote-client.js')))
    assertLoaderAccepts(name, host.TYPERT)
    assert.equal(host.default, host.TYPERT)
    assert.equal(remote.default, remote.TYPERT_REMOTE)
    assert.equal(remote.default.package, name)
    assert.equal(remote.default.descriptors, host.TYPERT.invocations)
  })
}
