import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { modelInformation, minimumContext, validateContext } from '../lib/model-preferences.js'
import { modelPreferenceStore } from '../lib/model-store.js'
import { readBootstrapConfig } from '../lib/bootstrap-config.js'
import { createRuntime } from '../lib/index.js'
const model = { id: 'example', label: 'Example', description: 'Short summary', details: 'Full detail', contextWindow: 262000, maxOutputTokens: 32768, capabilities: { tools: true, vision: true, reasoning: false }, reasoningEfforts: null, defaultReasoningEffort: null }
const document = { inferenceProvider: 'gateway', inferenceCredentialKind: 'static', inferenceGatewayBaseUrl: 'https://gateway.example.edu', inferenceGatewayApiKey: 'synthetic-test-key', inferenceModels: [{ name: model.id, labelOverride: model.label, description: model.description, details: model.details, contextWindow: model.contextWindow, maxOutputTokens: model.maxOutputTokens, capabilities: model.capabilities }], expiresAt: Math.floor(Date.now()/1000)+3600 }
const options = { routeId: 'example-route', modelCatalog: {}, displayName: 'Example', openaiPath: '/v1' }
const response = () => Promise.resolve({ ok: true, json: async () => document })

test('bootstrap retains descriptions and max output; rejects invalid text without echoing contents', () => {
  const config = readBootstrapConfig(document)
  assert.equal(config.models[0].description, model.description)
  assert.equal(config.models[0].details, model.details)
  assert.equal(config.models[0].maxOutputTokens, 32768)
  assert.throws(() => readBootstrapConfig({ ...document, inferenceModels: [{ name: 'example', description: '<private>'.repeat(100) }] }), error => !error.message.includes('<private>'))
  assert.throws(() => readBootstrapConfig({ ...document, inferenceModels: [{ name: 'example', details: {} }] }))
})
test('context overrides stay below school limit and preserve output/compaction space', () => {
  const [row] = modelInformation([model])
  assert.equal(row.adjustable, true)
  assert.ok(row.minimumContext > model.maxOutputTokens + 65536)
  validateContext(row, row.minimumContext)
  assert.throws(() => validateContext(row, row.minimumContext - 1))
  assert.throws(() => validateContext(row, 262001))
  assert.throws(() => validateContext(row, 200000.5))
  assert.equal(modelInformation([model], { example: 229376 })[0].effectiveContext, 229376)
  assert.equal(modelInformation([model], { example: 131072 })[0].effectiveContext, 262000)
  assert.equal(modelInformation([{ ...model, maxOutputTokens: null }], { example: 131072 })[0].effectiveContext, 262000)
  assert.equal(modelInformation([{ ...model, contextWindow: 120000 }], { example: 131072 })[0].effectiveContext, 120000)
  assert.equal(modelInformation([{ ...model, maxOutputTokens: 200000 }])[0].adjustable, false)
  // Every allowed limit leaves at least 128K of history before automatic compaction.
  for (const window of [229376, 262000]) {
    const budget = window - model.maxOutputTokens, threshold = Math.min(window * .8, budget - 65536)
    assert.ok(threshold >= 131072 && budget * .16 < threshold)
  }
  assert.equal(minimumContext(null), null)
})
test('preferences persist atomically; invalid existing files are preserved', () => {
  const directory = mkdtempSync(join(tmpdir(), 'model-preferences-'))
  try {
    const file = join(directory, 'tokenworks-models.json'), store = modelPreferenceStore(file)
    assert.deepEqual(store.load(), {})
    store.save({ example: 131072 })
    assert.deepEqual(store.load(), { example: 131072 })
    store.save({})
    assert.deepEqual(store.load(), {})
    writeFileSync(file, '{invalid')
    assert.throws(() => store.load())
    assert.equal(readFileSync(file, 'utf8'), '{invalid')
    assert.throws(() => store.save({ example: -1 }))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
test('runtime applies saved preferences, preserves them across refresh, resets and clears public catalog on logout', async () => {
  let route, saved
  const runtime = createRuntime({ provider: { replaceConfig: value => { route = value } }, fetchDocument: response, options,
    preferences: { load: () => ({ example: 230000 }), save: value => { saved = value } } })
  try {
    await runtime.refresher.refresh()
    assert.equal(route.providers['example-route'].models[0].contextWindow, 230000)
    assert.equal(route.providers['example-route'].models[0].maxTokens, 32768)
    assert.ok(!JSON.stringify(runtime.snapshot()).includes('synthetic-test-key'))
    runtime.setContext('example', 240000)
    assert.equal(saved.example, 240000)
    await runtime.refresher.refresh()
    assert.equal(route.providers['example-route'].models[0].contextWindow, 240000)
    runtime.setContext('example', null)
    assert.deepEqual(saved, {})
    assert.equal(route.providers['example-route'].models[0].contextWindow, 262000)
    assert.throws(() => runtime.setContext('missing', 240000))
    await runtime.refresher.drop('signed-out')
    assert.equal(runtime.snapshot().ready, false)
    assert.deepEqual(runtime.snapshot().models, [])
  } finally { runtime.refresher.stop() }
})
test('failed persistence rolls back live context; school changes invalidate unsafe overrides', async () => {
  let route
  const runtime = createRuntime({ provider: { replaceConfig: value => { route = value } }, fetchDocument: response, options,
    preferences: { load: () => ({ example: 230000 }), save: () => { throw new Error('synthetic disk failure') } } })
  try {
    await runtime.refresher.refresh()
    assert.throws(() => runtime.setContext('example', 240000), /disk failure/)
    assert.equal(route.providers['example-route'].models[0].contextWindow, 230000)
    assert.equal(runtime.snapshot().models[0].effectiveContext, 230000)
  } finally { runtime.refresher.stop() }
})
test('corrupt local preferences do not disable school models and cannot be overwritten via UI', async () => {
  let route
  const runtime = createRuntime({ provider: { replaceConfig: value => { route = value } }, fetchDocument: response, options,
    preferences: { load: () => { throw new Error('synthetic read failure') } } })
  try {
    await runtime.refresher.refresh()
    assert.equal(route.providers['example-route'].models[0].contextWindow, 262000)
    assert.ok(runtime.snapshot().preferencesError)
    assert.throws(() => runtime.setContext('example', 230000))
  } finally { runtime.refresher.stop() }
})
test('manual local edits are not overwritten by subsequent settings saves', () => {
  const directory = mkdtempSync(join(tmpdir(), 'model-preferences-'))
  try {
    const file = join(directory, 'tokenworks-models.json'), store = modelPreferenceStore(file)
    store.load(); store.save({ example: 131072 })
    const manuallyEdited = JSON.stringify({ schemaVersion: 1, contextOverrides: { example: 160000 } })
    writeFileSync(file, manuallyEdited)
    assert.throws(() => store.save({ example: 180000 }), /restart/)
    assert.equal(readFileSync(file, 'utf8'), manuallyEdited)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
test('a saved limit that would compact every turn no longer applies', () => {
  // Reported case: deepseek-flash (1M, 384K output) limited to 512K left a ~75K compaction threshold.
  const [row] = modelInformation([{ ...model, id: 'deepseek-flash', contextWindow: 1000000, maxOutputTokens: 384000 }], { 'deepseek-flash': 524288 })
  assert.equal(row.overrideApplied, false)
  assert.equal(row.effectiveContext, 1000000)
  assert.throws(() => validateContext(row, 524288))
})
test('provided deployment output limits determine safe local context ranges', () => {
  const deployment = [
    ['deepseek-flash', 1000000, 384000, 580608],
    ['deepseek-flash-2', 1000000, 384000, 580608],
    ['deepseek-v4-flash', 1000000, 384000, 580608],
    ['deepseek-v4-flash-ascend1', 1000000, 384000, 580608],
    ['glm-5.3-flash', 1000000, 128000, 324608],
    ['qwen3.8-flash-next', 262000, 32768, 229376],
  ]
  for (const [id, contextWindow, maxOutputTokens, minimum] of deployment) {
    const [row] = modelInformation([{ ...model, id, contextWindow, maxOutputTokens }])
    assert.equal(row.minimumContext, minimum)
    assert.equal(row.adjustable, true)
    validateContext(row, minimum)
    assert.throws(() => validateContext(row, minimum - 1))
  }
})
test('edition description fallback works before server text arrives; server text wins', async () => {
  const item = { name: 'example', contextWindow: 262000, maxOutputTokens: 32768 }
  const catalog = { example: { description: 'Local summary', details: 'Local details' } }
  const runtime = createRuntime({ provider: { replaceConfig() {} }, fetchDocument: () => Promise.resolve({ ok: true, json: async () => ({ ...document, inferenceModels: [item] }) }), options: { ...options, modelCatalog: catalog } })
  try {
    await runtime.refresher.refresh()
    assert.equal(runtime.snapshot().models[0].description, 'Local summary')
    assert.equal(runtime.snapshot().models[0].details, 'Local details')
    item.description = 'Server summary'; item.details = 'Server details'
    await runtime.refresher.refresh()
    assert.equal(runtime.snapshot().models[0].description, 'Server summary')
    assert.equal(runtime.snapshot().models[0].details, 'Server details')
  } finally { runtime.refresher.stop() }
})

test('optional badge is display-only text shown after the model name', async () => {
  const { toProviderConfig } = await import('../lib/provider-config.js')
  const config = readBootstrapConfig({ ...document, inferenceModels: [{ ...document.inferenceModels[0], badge: ' 教职工专属 ' }] })
  assert.equal(config.models[0].badge, '教职工专属')
  assert.equal(modelInformation(config.models)[0].badge, '教职工专属')
  const provider = Object.values(toProviderConfig(config, { routeId: 'school' }).providers)[0]
  assert.equal(provider.models[0].name, 'Example · 教职工专属')
  assert.equal(readBootstrapConfig(document).models[0].badge, null)
  assert.throws(() => readBootstrapConfig({ ...document, inferenceModels: [{ name: 'example', badge: '超'.repeat(13) }] }))
  assert.throws(() => readBootstrapConfig({ ...document, inferenceModels: [{ name: 'example', badge: 1 }] }))
})
