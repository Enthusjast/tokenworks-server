import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { skillDisplayMetadata } from '../lib/skill-display.js'

const { skillCenterRows } = await import('../lib/view-model.js')

test('publisher card text replaces product defaults without changing skill identity or settings', () => {
  const display = skillDisplayMetadata({ metadata: { eduwork: {
    displayName: '机构联网搜索与浏览', displayDescription: '使用机构搜索服务查找资料，通过官方浏览器阅读网页。',
  } } })
  const [row] = skillCenterRows([{ name: 'browser', description: 'Model-facing instructions', source: 'builtin',
    ...display, available: false, requirement: '请登录机构账号' }], { disabled: ['browser'] })
  assert.equal(row.label, display.displayName)
  assert.equal(row.description, display.displayDescription)
  assert.equal(row.name, 'browser')
  assert.equal(row.group, 'research')
  assert.equal(row.enabled, false)
  assert.equal(row.available, false)
  assert.equal(row.requirement, '请登录机构账号')
})

test('unannotated built-in and personal skills keep their existing labels and descriptions', () => {
  const rows = skillCenterRows([
    { name: 'browser', description: 'English model description', source: 'builtin',
      ...skillDisplayMetadata({ metadata: { eduwork: { displayName: '  ', displayDescription: false } } }) },
    { name: 'my-skill', description: '我的个人技能', source: 'personal' },
  ])
  const browser = rows.find(row => row.name === 'browser')
  assert.equal(browser.label, '网页搜索与浏览')
  assert.equal(browser.description, '查找互联网公开资料、阅读网页并操作网站。')
  assert.equal(rows.find(row => row.name === 'my-skill').description, '我的个人技能')
})

test('the real catalog and strict RPC codec preserve publisher display fields', async t => {
  const root = await mkdtemp(join(tmpdir(), 'eduwork-skill-display-'))
  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  await mkdir(join(root, 'browser'))
  await writeFile(join(root, 'browser', 'SKILL.md'), [
    '---', 'name: browser', 'description: Model-facing browser guidance',
    'metadata:', '  eduwork:', '    displayName: 机构联网搜索与浏览',
    '    displayDescription: 使用机构搜索服务与官方浏览器。', '---', '', '# Browser',
  ].join('\n'))
  const { FileSystemSkillProvider } = await import('@deepseek-ai/dsh-skill-filesystem')
  const { Context } = await import('@deepseek-ai/cordis')
  const { readSkillCatalog } = await import('../lib/catalog.js')
  const { skillCatalogResult: codec } = await import('../lib/typert-schemas.js')
  const ctx = new Context(), controller = new AbortController()
  const provider = new FileSystemSkillProvider(ctx, {signal:controller.signal,invalidate(){}}, {includeDefaultRoots:false,watch:false,bundledSkillDir:root})
  t.after(async () => {controller.abort();await provider.dispose();await ctx.fiber.dispose()})
  const catalog = await readSkillCatalog(ctx, provider, { listDefinitions: async () => [] }, controller.signal)
  const transported = codec.schema.parse(JSON.parse(JSON.stringify(catalog)))
  assert.equal(transported.skills[0].description, 'Model-facing browser guidance')
  const [row] = skillCenterRows(transported.skills)
  assert.equal(row.label, '机构联网搜索与浏览')
  assert.equal(row.description, '使用机构搜索服务与官方浏览器。')
})

test('a distribution skill can join a built-in group; personal skills and unknown groups stay custom', () => {
  const rows = skillCenterRows([
    { name: 'cad-drawings', description: 'x', source: 'builtin', ...skillDisplayMetadata({ metadata: { eduwork: { displayName: 'CAD 图纸', group: 'assist' } } }) },
    { name: 'odd', description: 'x', source: 'builtin', ...skillDisplayMetadata({ metadata: { eduwork: { group: 'nowhere' } } }) },
    { name: 'mine', description: 'x', source: 'personal', group: 'create' },
  ], { defaultDisabled: ['cad-drawings'] })
  const cad = rows.find(row => row.name === 'cad-drawings')
  assert.deepEqual([cad.label, cad.group, cad.enabled], ['CAD 图纸', 'assist', false])
  assert.equal(rows.find(row => row.name === 'odd').group, 'custom')
  assert.equal(rows.find(row => row.name === 'mine').group, 'custom')
})

test('school labels follow the supplied locale and retain the raw personal alias for removal', () => {
  const rows = skillCenterRows([
    { name: 'cad-drawings', description: '中文模型说明', source: 'builtin', displayName: 'CAD 图纸', displayDescription: '中文显示说明' },
    { name: 'documents', description: 'Legacy personal document instructions', source: 'personal', removable: true },
  ], {}, [{ name: 'cad-drawings', group: 'assist', label: 'CAD drawings', description: 'Inspect drawings', localized: true }])
  assert.equal(rows[0].label, 'CAD drawings')
  assert.equal(rows[0].description, 'Inspect drawings')
  assert.equal(rows[0].group, 'assist')
  assert.equal(rows[1].name, 'artifact-documents')
  assert.equal(rows[1].sourceName, 'documents')
})

test('official building-block skills stay off the skill page, personal skills of the same name stay listed', () => {
  const rows = skillCenterRows([
    { name: 'office-docx', description: 'Create, read, edit, and validate Word documents (.docx).', source: 'builtin' },
    { name: 'dsh-doc', description: 'DeepSeek Harness documentation', source: 'builtin' },
    { name: 'artifact-documents', description: 'Word', source: 'builtin' },
    { name: 'office', description: '我的同名个人技能', source: 'personal' },
  ], { disabled: ['office-xlsx'] })
  assert.deepEqual(rows.map(row => row.name).sort(), ['artifact-documents', 'office'])
})
