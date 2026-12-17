import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeProviders, migrateLegacyModels, piAiEditor, readLegacyProviders } from '../lib/model-migration.js'

// 测试数据只用 JSON（YAML 的子集），解析器可替换；真实混写的 YAML 由下面单独一项在有 yaml 包时检查。
const parse = text => JSON.parse(text)

async function fixture(t, rows, profile = 'desktop-017') {
  const root = await mkdtemp(join(tmpdir(), 'tw-models-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const oldHome = join(root, 'old'), home = join(root, 'new')
  await mkdir(join(oldHome, 'profiles', profile), { recursive: true })
  await mkdir(home, { recursive: true })
  if (rows !== undefined) await writeFile(join(oldHome, 'profiles', profile, 'cordis.patch.yml'), typeof rows === 'string' ? rows : JSON.stringify(rows))
  return { root, oldHome, home }
}

// 模拟配置编辑器：current 是当前 llm-pi-ai 配置，validate 抛错时整次写入不生效（与官方 resolveConfig 失败时相同）。
function fakeEditor(initial = {}, { validate = () => {} } = {}) {
  const state = { config: structuredClone(initial), edits: 0 }
  state.edit = async change => {
    state.edits++
    const next = change(structuredClone(state.config))
    validate(next)
    state.config = next
  }
  return state
}

const legacyRows = [
  { id: 'agent-default-model', config: { provider: 'my-relay', model: 'gpt-x' } },
  { id: 'llm-pi-ai', config: { providers: {
    'my-relay': { displayName: '我的中转', api: 'openai-completions', baseURL: 'https://relay.example/v1', apiKeyEnv: 'MY_RELAY_KEY', models: [{ id: 'gpt-x' }] },
    'moonshotai': { apiKeyEnv: 'MOONSHOT_API_KEY' },
  } } },
]

test('restores providers added in the old version and keeps the ones already configured', async t => {
  const { oldHome, home } = await fixture(t, legacyRows)
  const editor = fakeEditor({ providers: { moonshotai: { apiKeyEnv: 'NEW_KEY' } }, other: true })
  const result = await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => editor, parse })
  assert.deepEqual(result, { added: 1, present: 1, skipped: 0, failed: 0 })
  assert.equal(editor.config.other, true)
  assert.deepEqual(editor.config.providers.moonshotai, { apiKeyEnv: 'NEW_KEY' }, 'a provider the user re-added is not overwritten')
  assert.equal(editor.config.providers['my-relay'].baseURL, 'https://relay.example/v1')
  assert.equal(editor.config.providers['my-relay'].apiKeyEnv, 'MY_RELAY_KEY', 'the credential reference stays so a re-entered key lands in the same place')
  const marker = JSON.parse(await readFile(join(home, '.tokenworks-model-migration.json'), 'utf8'))
  assert.equal(marker.done, true)
  // 只做一次：用户之后删掉恢复的服务商，不会再被加回来。
  delete editor.config.providers['my-relay']
  assert.equal(await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => editor, parse }), null)
  assert.equal(editor.config.providers['my-relay'], undefined)
})

test('uses the last llm-pi-ai row with config and never imports the school route', async t => {
  const { oldHome, home } = await fixture(t, [
    { id: 'llm-pi-ai', config: { providers: { stale: { apiKeyEnv: 'A' } } } },
    { insert: [{ id: 'llm-pi-ai', name: 'x', config: { providers: { inserted: {} } } }] },
    { id: 'llm-pi-ai', config: { providers: { 'ustc-llm': { apiKeyEnv: 'B' }, mine: { apiKeyEnv: 'C' } } } },
  ])
  const editor = fakeEditor()
  const result = await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => editor, parse, reserved: ['ustc-llm'] })
  assert.deepEqual(result, { added: 1, present: 0, skipped: 1, failed: 0 })
  assert.deepEqual(Object.keys(editor.config.providers), ['mine'])
})

test('falls back to the older desktop profile and ignores malformed entries', async t => {
  const { oldHome, home } = await fixture(t, [{ id: 'llm-pi-ai', config: { providers: {
    good: { apiKeyEnv: 'K' }, 'Bad Id': { apiKeyEnv: 'K' }, '../escape': {}, list: [1], text: 'x',
  } } }], 'desktop')
  const legacy = await readLegacyProviders(oldHome, parse)
  assert.equal(legacy.profile, 'desktop')
  assert.deepEqual(Object.keys(legacy.providers), ['good'])
  const editor = fakeEditor()
  assert.equal((await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => editor, parse })).added, 1)
})

test('nothing to restore: finishes without touching the configuration', async t => {
  const { oldHome, home } = await fixture(t, [{ id: 'locale', config: { language: 'zh' } }])
  let asked = 0
  const result = await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => { asked++; return null }, parse })
  assert.deepEqual(result, { added: 0, present: 0, skipped: 0, failed: 0 })
  assert.equal(asked, 0)
  assert.equal(await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => null, parse }), null)
})

test('no old data or no configuration editor yet: try again next start', async t => {
  const { oldHome, home } = await fixture(t, legacyRows)
  assert.equal(await migrateLegacyModels({ home, findSource: async () => null, editor: () => fakeEditor(), parse }), null)
  assert.equal(await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => null, parse }), null)
  await assert.rejects(readFile(join(home, '.tokenworks-model-migration.json')), { code: 'ENOENT' })
  const editor = fakeEditor()
  assert.equal((await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => editor, parse })).added, 2)
})

test('one provider the new version rejects does not block the others', async t => {
  const { oldHome, home } = await fixture(t, [{ id: 'llm-pi-ai', config: { providers: {
    ok: { apiKeyEnv: 'K' }, broken: { api: 'retired-protocol' }, also: { apiKeyEnv: 'L' },
  } } }])
  const editor = fakeEditor({}, { validate: next => { if (next.providers.broken) throw new Error('config validation failed') } })
  const result = await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => editor, parse })
  assert.deepEqual(result, { added: 2, present: 0, skipped: 1, failed: 0 })
  assert.deepEqual(Object.keys(editor.config.providers).sort(), ['also', 'ok'])
  assert.equal(JSON.parse(await readFile(join(home, '.tokenworks-model-migration.json'), 'utf8')).done, true)
})

test('a transient editor failure is retried on later starts, at most three times', async t => {
  const { oldHome, home } = await fixture(t, legacyRows)
  const editor = fakeEditor({}, { validate: () => { throw new Error('Configuration entry is no longer available') } })
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => editor, parse })
    assert.equal(result.failed, 2)
    const marker = JSON.parse(await readFile(join(home, '.tokenworks-model-migration.json'), 'utf8'))
    assert.equal(marker.attempts, attempt)
    assert.equal(marker.done, attempt === 3)
  }
  assert.equal(await migrateLegacyModels({ home, findSource: async () => oldHome, editor: () => editor, parse }), null)
})

test('does not follow a linked profile patch', async t => {
  const { root, oldHome } = await fixture(t, undefined)
  const outside = join(root, 'outside.yml')
  await writeFile(outside, JSON.stringify(legacyRows))
  // Windows without Developer Mode refuses file symbolic links to ordinary users (the signing machine does).
  try { await symlink(outside, join(oldHome, 'profiles', 'desktop-017', 'cordis.patch.yml')) } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.diagnostic('file symbolic links unavailable')
    throw error
  }
  assert.equal(await readLegacyProviders(oldHome, parse), null)
})

test('mergeProviders only adds missing ids', () => {
  const merged = mergeProviders({ providers: { a: { x: 1 } }, keep: 1 }, { a: { x: 2 }, b: { y: 1 }, r: {} }, ['r'])
  assert.deepEqual(merged, { config: { providers: { a: { x: 1 }, b: { y: 1 } }, keep: 1 }, added: ['b'], present: ['a'], reserved: ['r'] })
  assert.deepEqual(mergeProviders(undefined, { b: {} }).config, { providers: { b: {} } })
})

test('piAiEditor edits the llm-pi-ai entry through the configuration editor', async () => {
  const entry = { options: { id: 'llm-pi-ai' } }
  const calls = []
  const configEditor = {
    entries: () => [{ options: { id: 'locale' } }, entry],
    edit: async (target, change) => { calls.push(target); return change({ providers: {} }) },
  }
  assert.equal(piAiEditor(undefined), null)
  assert.equal(piAiEditor({ entries: () => [], edit: async () => {} }), null)
  await piAiEditor(configEditor).edit(current => ({ ...current, touched: true }))
  assert.deepEqual(calls, [entry])
})

test('reads the mixed flow and block YAML the old settings page wrote', async t => {
  let yaml
  try { yaml = await import('yaml') } catch { t.skip('yaml package is not installed here; the campus check runs this against the product tree'); return }
  assert.equal(typeof yaml.parse, 'function')
  const { oldHome } = await fixture(t, [
    '- {',
    '    "id": "agent-default-model",',
    '    "config": { "provider": "my-relay", "model": "gpt-x" },',
    '  }',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      my-relay:',
    '        displayName: 我的中转',
    '        api: openai-completions',
    '        baseURL: https://relay.example/v1',
    '        apiKeyEnv: MY_RELAY_KEY',
    '        models:',
    '          - id: gpt-x',
    '            input: [text, image]',
    '- id: ui-theme',
    '  config: { expression: !!js "1 + 1" }',
    '',
  ].join('\n'))
  const legacy = await readLegacyProviders(oldHome)
  assert.deepEqual(legacy.providers, { 'my-relay': {
    displayName: '我的中转', api: 'openai-completions', baseURL: 'https://relay.example/v1', apiKeyEnv: 'MY_RELAY_KEY',
    models: [{ id: 'gpt-x', input: ['text', 'image'] }],
  } })
})
