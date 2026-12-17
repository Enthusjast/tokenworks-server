import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { startPetBridge } from '../../dsh-desktop-pet/lib/electron/bridge.mjs'

// 只测 chooseImport / inspectImport 的取舍，Typert 基类用替身代替。
const stub = 'data:text/javascript,' + encodeURIComponent('export class TypertRemoteService{constructor(ctx){this.ctx=ctx}};export const Remote=()=>()=>{}')
const hook = registerHooks({ resolve(name, context, next) { return name === '@deepseek-ai/dsh-typert-protocol' ? { url: stub, shortCircuit: true } : next(name, context) } })
const { default: Workbench } = await import('../lib/index.js')
hook.deregister()

function workbench(desktopServices) {
  const previews = [], state = { value: 'idle' }
  const self = Object.create(Workbench.prototype)
  self.ctx = { get: name => name === 'desktopServices' ? desktopServices : undefined }
  self.importer = { status: () => ({ state: state.value }), preview: source => { previews.push(source); return { state: 'scanning', source } } }
  return { self, previews, state }
}
// 与 dsh-desktop-pet 的 pickDirectory 相同的走法：经私有桥取系统选择框的结果。
async function bridged(t, answer) {
  const bridge = await startPetBridge({ pet: () => {}, attention: () => {}, configuration: async () => ({ path: null }), directory: async () => answer(), log: () => {} })
  t.after(() => bridge.close())
  return { canPickDirectory: () => true, async pickDirectory() {
    const response = await fetch(bridge.baseURL + '/v1/directory/pick', { method: 'POST', headers: { authorization: 'Bearer ' + bridge.token, 'content-type': 'application/json' }, body: '{}' })
    if (!response.ok) throw Error('picker failed')
    return (await response.json()).path
  } }
}

test('chooseImport previews only the host-picked folder', async t => {
  let answer = { path: '/synthetic/old-data' }
  const { self, previews, state } = workbench(await bridged(t, () => answer))
  assert.deepEqual(await self.chooseImport(), { picker: 'inspected', status: { state: 'scanning', source: '/synthetic/old-data' } })
  answer = { path: null }
  assert.deepEqual(await self.chooseImport(), { picker: 'canceled', status: { state: 'idle' } })
  assert.deepEqual(previews, ['/synthetic/old-data'])
  assert.throws(() => self.inspectImport('/etc'), /系统文件夹选择框/)
  state.value = 'running'
  await assert.rejects(self.chooseImport(), /正在进行/)
  assert.deepEqual(previews, ['/synthetic/old-data'])
})

test('without a usable native picker the UI path fallback stays available', async () => {
  for (const services of [undefined, {}, { canPickDirectory: () => false, pickDirectory: async () => { throw Error('unreachable') } }]) {
    const { self, previews } = workbench(services)
    assert.deepEqual(await self.chooseImport(), { picker: 'unavailable', status: { state: 'idle' } })
    self.inspectImport('/synthetic/manual'); assert.deepEqual(previews, ['/synthetic/manual'])
  }
})
