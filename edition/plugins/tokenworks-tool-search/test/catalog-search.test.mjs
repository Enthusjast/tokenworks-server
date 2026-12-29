import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_CONFIG,
  STATIC_CATALOG_PROMPT,
  createCatalogPolicy,
  createModelCapabilityCache,
  normalizeConfig,
  parseMcpToolName,
  searchToolCandidates,
  tokenize,
} from '../lib/index.js'

test('config defaults and schemastery/fallback normalization', () => {
  const def = normalizeConfig()
  assert.equal(def.enabled, false)
  assert.equal(def.requireAdditionOnly, true)
  assert.deepEqual(def.extraAlwaysOn, [])
  assert.deepEqual(def.extraDeferred, [])
  assert.equal(DEFAULT_CONFIG.enabled, false)

  const custom = normalizeConfig({
    enabled: true,
    requireAdditionOnly: false,
    extraAlwaysOn: [' browser ', 'browser', '', 123],
    extraDeferred: ['custom_', '  heavy_tool  '],
  })
  assert.equal(custom.enabled, true)
  assert.equal(custom.requireAdditionOnly, false)
  assert.deepEqual(custom.extraAlwaysOn, ['browser'])
  assert.deepEqual(custom.extraDeferred, ['custom_', 'heavy_tool'])

  // 模拟 @deepseek-ai/schemastery 的最小链式接口，确保 schema 路径可正常运行
  const chain = (defaultVal) => ({
    default(v) { return { _default: v } },
    _default: defaultVal,
  })
  const fakeZ = {
    boolean: () => chain(false),
    array: () => chain([]),
    object(shape) {
      return (input = {}) => {
        const out = {}
        for (const [k, spec] of Object.entries(shape)) {
          out[k] = input[k] !== undefined ? input[k] : spec._default
        }
        return out
      }
    },
  }
  const viaZ = normalizeConfig({ enabled: true }, fakeZ)
  assert.equal(viaZ.enabled, true)
  assert.equal(viaZ.requireAdditionOnly, true)
  assert.deepEqual(viaZ.extraAlwaysOn, [])
  assert.deepEqual(viaZ.extraDeferred, [])
})

test('catalog policy classifies verified campus tool names and research presets accurately', () => {
  const policy = createCatalogPolicy({
    extraAlwaysOn: ['office_pdf'],
    extraDeferred: ['custom_heavy', 'lab_*'],
  })

  // Always-on core & protected tools
  for (const name of [
    'read_file', 'write_file', 'bash', 'web_search', 'search_tools', 'run_code',
    'mail_list_folders', 'mail_find', 'mail_read', 'mail_get_attachment', 'mail_send',
    'memory_remember', 'memory_recall', 'memory_forget', 'memory_search_threads', 'memory_open_thread',
    'job_create', 'job_status', 'send_wechat',
  ]) {
    assert.equal(policy.isDeferred(name), false, `${name} must be always-on`)
  }

  // Verified deferred tool names across all groups
  const deferredExpected = [
    ['literature_search', 'literature'],
    ['literature_bibtex', 'literature'],
    ['literature_fulltext', 'literature'],
    ['knowledge_studio_create_artifact', 'knowledge_studio'],
    ['knowledge_studio_search', 'knowledge_studio'],
    ['office_document', 'office'],
    ['office_spreadsheet', 'office'],
    ['office_presentation', 'office'],
    ['image_providers', 'media'],
    ['image_generate', 'media'],
    ['image_edit', 'media'],
    ['speech_voices', 'media'],
    ['speech_synthesize', 'media'],
    ['media_render', 'media'],
    ['video_project', 'media'],
    ['speech_transcription_providers', 'media'],
    ['speech_transcribe', 'media'],
    ['browser', 'browser'],
    ['mcp__github__list_issues', 'mcp:github'],
    ['mcp__filesystem__read', 'mcp:filesystem'],
    ['mcp__plain_tool', 'mcp'],
    ['custom_heavy', 'custom'],
    ['lab_simulate', 'custom'],
  ]
  for (const [name, expectedCat] of deferredExpected) {
    assert.equal(policy.isDeferred(name), true, `${name} should be deferred`)
    assert.equal(policy.categoryOf(name), expectedCat, `${name} category`)
  }

  // extraAlwaysOn overrides built-in deferred
  assert.equal(policy.isDeferred('office_pdf'), false)

  // search_tools & run_code can NEVER be deferred even if put in extraDeferred
  const strictPolicy = createCatalogPolicy({ extraDeferred: ['search_tools', 'run_code', 'mcp_*'] })
  assert.equal(strictPolicy.isDeferred('search_tools'), false)
  assert.equal(strictPolicy.isDeferred('run_code'), false)

  // Research preset (canonical ustc-research AND alias tw-research) keeps literature always-on
  for (const presetId of ['ustc-research', 'tw-research']) {
    assert.equal(policy.isDeferred('literature_search', presetId), false)
    assert.equal(policy.isDeferred('literature_bibtex', presetId), false)
    assert.equal(policy.isDeferred('literature_fulltext', presetId), false)
    // Other groups stay deferred
    assert.equal(policy.isDeferred('office_document', presetId), true)
    assert.equal(policy.isDeferred('browser', presetId), true)
  }

  // Standard preset keeps literature deferred
  assert.equal(policy.isDeferred('literature_search', 'ustc-standard'), true)

  // MCP parsing preserves tool name verbatim and produces logical mcp:<server> category
  assert.deepEqual(parseMcpToolName('mcp__github__create_issue'), {
    server: 'github',
    tool: 'create_issue',
    category: 'mcp:github',
  })
  assert.deepEqual(parseMcpToolName('mcp__solo'), {
    server: null,
    tool: 'solo',
    category: 'mcp',
  })
})

test('bilingual search tokenizes Chinese & English and ranks relevant deferred tools', () => {
  const policy = createCatalogPolicy()
  const pool = [
    { name: 'literature_search', description: 'Search academic papers on DBLP and arXiv.' },
    { name: 'literature_bibtex', description: 'Fetch BibTeX citations for papers.' },
    { name: 'office_document', description: 'Create/edit DOCX or convert DOC/DOCX to PDF.' },
    { name: 'office_spreadsheet', description: 'Create/edit XLSX spreadsheets and recalculate formulas.' },
    { name: 'office_pdf', description: 'Create, inspect, merge, or extract pages from a PDF.' },
    { name: 'image_generate', description: 'Generate an image from a text prompt.' },
    { name: 'speech_transcribe', description: 'Transcribe audio speech to text.' },
    { name: 'browser', description: 'Use managed browser to navigate web pages and take screenshots.' },
    { name: 'mcp__github__list_issues', description: 'List issues in a GitHub repository.' },
    { name: 'mcp__notion__search', description: 'Search pages in Notion workspace.' },
  ]

  assert.ok(tokenize('语音转文字 speechTranscribe').includes('语音'))
  assert.ok(tokenize('语音转文字 speechTranscribe').includes('speech'))
  assert.ok(tokenize('语音转文字 speechTranscribe').includes('transcribe'))

  // Chinese query for image generation
  const imgRes = searchToolCandidates(pool, { query: '帮我画图生成图片' }, policy)
  assert.equal(imgRes.matches[0]?.tool.name, 'image_generate')

  // Chinese query for Excel spreadsheet
  const xlsRes = searchToolCandidates(pool, { query: '处理电子表格' }, policy)
  assert.equal(xlsRes.matches[0]?.tool.name, 'office_spreadsheet')

  // Chinese query for speech transcription
  const asrRes = searchToolCandidates(pool, { query: '语音转文字' }, policy)
  assert.equal(asrRes.matches[0]?.tool.name, 'speech_transcribe')

  // Category filter: mcp matches all mcp:* servers; mcp:github matches only github
  const allMcp = searchToolCandidates(pool, { query: '*', category: 'mcp' }, policy)
  assert.deepEqual(allMcp.matches.map(m => m.tool.name), ['mcp__github__list_issues', 'mcp__notion__search'])

  const ghOnly = searchToolCandidates(pool, { query: 'issues', category: 'mcp:github' }, policy)
  assert.deepEqual(ghOnly.matches.map(m => m.tool.name), ['mcp__github__list_issues'])

  // Limit clamping
  const limited = searchToolCandidates(pool, { query: '*', limit: 2 }, policy)
  assert.equal(limited.matches.length, 2)

  // Static prompt never contains dynamic MCP server names
  assert.equal(STATIC_CATALOG_PROMPT.includes('mcp__github'), false)
  assert.ok(STATIC_CATALOG_PROMPT.includes('search_tools'))
})

test('field scoring keeps camel case, Chinese bigrams, partial weights and live MCP schemas', () => {
  const policy = createCatalogPolicy()
  const fileFormat = { enum: ['bibtex', 'publication'], description: '论文摘要' }
  const tool = {
    name: 'mcp__lab__extractFile',
    description: 'fetchPaper 全文处理',
    parameters: { properties: { fileFormat } },
  }
  const score = (query, candidate = tool) =>
    searchToolCandidates([candidate], { query }, policy).matches[0]?.score ?? 0

  assert.equal(score('file'), 50 + 32 + 6) // 名称子串、名称分词、参数分词
  assert.equal(score('lab'), 50 + 45 + 32 + 24) // 分类和服务名只计一次
  assert.equal(score('paper'), 22 + 12)
  assert.equal(score('pap'), 22 + 7)
  assert.equal(score('全文处理'), 22 + 4 * 12)
  assert.equal(score('全'), 0)
  assert.equal(score('pub'), 3)
  assert.equal(score('pu'), 0)
  assert.equal(score('fetch file bibtex 全文'), 12 + 32 + 6 + 6 + 12)
  assert.equal(score('图片', { name: 'image_generate' }), 20)
  assert.equal(score('图', { name: 'image_generate' }), 0)

  fileFormat.enum[0] = 'latex'
  tool.description = 'downloadArticle'
  assert.equal(score('bibtex paper'), 0)
  assert.equal(score('latex article'), 6 + 12)
})

test('model capability cache performs synchronous O(1) lookup and tolerates individual failures', async () => {
  const warnings = []
  const llm = {
    listProviders() {
      return [{ id: 'ustc-llm' }, { id: 'broken-provider' }, { id: 'openai' }]
    },
    async listModels(provider) {
      if (provider === 'broken-provider') throw new Error('provider offline')
      if (provider === 'ustc-llm') {
        return [{ id: 'deepseek-responses' }, { id: 'deepseek-completions' }, { id: 'broken-model' }]
      }
      return [{ id: 'gpt-5' }]
    },
    async resolveModelInfo(provider, model) {
      if (model === 'broken-model') throw new Error('bad metadata')
      if (provider === 'ustc-llm' && model === 'deepseek-responses') {
        return { provider, id: model, name: model, toolUpdate: 'addition-only' }
      }
      if (provider === 'openai' && model === 'gpt-5') {
        return { provider, id: model, name: model, toolUpdate: 'in-history' }
      }
      return { provider, id: model, name: model }
    },
  }

  const cache = createModelCapabilityCache(llm, { warn: msg => warnings.push(msg) })
  await cache.refresh()

  assert.equal(cache.getToolUpdate({ provider: 'ustc-llm', model: 'deepseek-responses' }), 'addition-only')
  assert.equal(cache.getToolUpdate({ provider: 'ustc-llm', model: 'deepseek-completions' }), undefined)
  assert.equal(cache.getToolUpdate({ provider: 'openai', model: 'gpt-5' }), 'in-history')
  assert.equal(cache.getToolUpdate({ provider: 'ustc-llm', model: 'broken-model' }), undefined)
  assert.equal(cache.getToolUpdate(null), undefined)
  assert.equal(warnings.length, 2)
})
