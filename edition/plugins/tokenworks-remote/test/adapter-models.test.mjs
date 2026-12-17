// DSH 0.3 把模型目录从 sessionController.modelCatalog 挪到 modelController.catalog（升级指南 models-remote）。
// 0.2.2 的旧接口已不再兼容（插件下限 >=0.3.0-rc.2）；没有 modelController 时要明确报错。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DshAdapter } from '../lib/dsh/adapter.js'

const catalog = { default: { provider: 'ustc', model: 'smart' }, groups: [{ id: 'ustc', models: [{ id: 'smart' }] }] }

test('DSH 0.3: the catalog comes from modelController', async () => {
  const ctx = {
    get: name => name === 'modelController' ? { catalog: async () => catalog } : undefined,
    sessionController: {},
  }
  assert.deepEqual(await new DshAdapter(ctx).modelCatalog(), catalog)
})

test('without modelController the adapter fails loudly instead of using the removed 0.2.2 API', async () => {
  const ctx = { get: () => undefined, sessionController: { modelCatalog: async () => catalog } }
  await assert.rejects(new DshAdapter(ctx).modelCatalog(), /modelController/)
})
