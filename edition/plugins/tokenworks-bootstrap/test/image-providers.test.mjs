// 生图模型同步：按每次拉到的配置注册或撤下，Key 不进注册信息。
import test from 'node:test'
import assert from 'node:assert/strict'
import { imageProviderSpecs, createImageProviderSync } from '../lib/image-providers.js'

const config = imageModels => ({ gateway: { baseURL: 'https://gateway.example.edu', apiKey: 'synthetic-key' }, imageModels })
const qwen = { name: 'qwen-image-2.1', endpoint: '/v1/images/generations', label: 'Qwen Image', sizes: ['1024x1024'] }

test('规格：基地址拼上端点前缀，n 固定 1，取 b64_json', () => {
  const [spec] = imageProviderSpecs(config([qwen]))
  assert.deepEqual(spec, { id: 'tokenworks-image-qwen-image-2-1', title: 'Qwen Image', model: 'qwen-image-2.1',
    baseURL: 'https://gateway.example.edu/v1', nativeSizes: ['1024x1024'], responseFormat: 'b64_json', count: 1 })
  assert.equal(JSON.stringify(spec).includes('synthetic-key'), false, 'Key 不进注册信息')
  assert.deepEqual(imageProviderSpecs(config([{ ...qwen, name: '图像', endpoint: '/images/generations' }]))[0].id, 'tokenworks-image-1')
  assert.equal(imageProviderSpecs(config([{ ...qwen, endpoint: '/images/generations' }]))[0].baseURL, 'https://gateway.example.edu')
  assert.deepEqual(imageProviderSpecs(null), [])
  assert.equal('edit' in spec, false, '没有编辑接口时不注册编辑')
  const [editable] = imageProviderSpecs(config([{ ...qwen, editEndpoint: '/v1/images/edits', editMaxImages: 2 }]))
  assert.equal(editable.edit, true)
  assert.equal(editable.editMaxImages, 2)
  assert.equal(editable.baseURL, 'https://gateway.example.edu/v1', '编辑与生成共用基地址')
})

test('同步：出现时注册、不变不重注册、消失时撤下，Key 每次现取', async () => {
  const active = new Map(), logs = []
  let registrations = 0, key = 'k1'
  const service = { register(spec) { registrations += 1; active.set(spec.id, spec); return () => active.delete(spec.id) } }
  const sync = createImageProviderSync(service, { resolveApiKey: async () => key, log: { info: msg => logs.push(msg), warn: msg => logs.push(msg) } })
  sync.update(config([]))
  assert.equal(active.size, 0)
  sync.update(config([qwen]))
  assert.equal(active.size, 1)
  sync.update(config([qwen]))
  assert.equal(registrations, 1, '配置没变不重注册')
  const spec = active.get('tokenworks-image-qwen-image-2-1')
  assert.equal(await spec.resolveApiKey(), 'k1')
  key = 'k2'
  assert.equal(await spec.resolveApiKey(), 'k2', '换 Key 后取新 Key')
  assert.equal(await spec.available(), true)
  key = undefined
  assert.equal(await spec.available(), false, '撤下配置时不可用')
  sync.update(config([{ ...qwen, sizes: [] }]))
  assert.equal(registrations, 2)
  assert.deepEqual(active.get('tokenworks-image-qwen-image-2-1').nativeSizes, [])
  sync.update(null)
  assert.equal(active.size, 0, '配置撤下时生图入口消失')
  sync.update(config([qwen]))
  sync.dispose()
  assert.equal(active.size, 0)
  assert.equal(logs.some(msg => msg.includes('k1') || msg.includes('k2')), false)
})

test('同步：核心拒绝的条目只跳过该条并记日志', () => {
  const logs = [], active = []
  const service = { register(spec) { if (spec.model === 'bad') throw new Error('rejected'); active.push(spec.id); return () => {} } }
  createImageProviderSync(service, { resolveApiKey: async () => 'k', log: { info: msg => logs.push(msg), warn: msg => logs.push(msg) } })
    .update(config([{ ...qwen, name: 'bad' }, qwen]))
  assert.deepEqual(active, ['tokenworks-image-qwen-image-2-1'])
  assert.match(logs.join('\n'), /生图模型 bad 未启用/)
})
