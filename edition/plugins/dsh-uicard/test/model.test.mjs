import test from 'node:test'
import assert from 'node:assert/strict'
import { DENSITIES, ICON_NAMES, TONES, fallbackMarkdown, normalizeIcon, parseUicard } from '../lib/model.js'

const samples = {
  'flow-h': { type: 'flow-h', title: '发布流程', cap: '六步以内', steps: [{ t: '开发', s: '完成实现', icon: 'code' }, { t: '验收', icon: 'shield' }] },
  'flow-v': { type: 'flow-v', steps: [{ t: '读取' }, { t: '解析' }, { t: '渲染' }] },
  tree: { type: 'tree', root: { t: '项目', icon: 'box' }, children: [{ t: '客户端', s: 'React', icon: 'chip' }, { t: '文档', icon: 'file' }] },
  compare: { type: 'compare', left: { t: '方案 A', icon: 'cpu', points: ['简单', { t: '快速', s: '一步完成' }] }, right: { t: '方案 B', points: [{ t: '可扩展' }] } },
  kv: { type: 'kv', title: '状态', items: [{ k: '版本', v: '0.1.0', s: '开发版' }, { k: '空值', v: '' }] },
  chart: { type: 'chart', kind: 'bar', labels: ['一月', '二月'], series: [{ name: '访问量', data: [12, 18] }], unit: '万次' },
  table: { type: 'table', headers: ['名称', '状态'], rows: [['构建', '通过'], ['部署', 2]] },
  timeline: { type: 'timeline', events: [{ time: '09:00', t: '开始', s: '准备', icon: 'clock', tone: 'info' }, { time: '10:00', t: '完成', tone: 'success' }] },
  metric: { type: 'metric', items: [{ label: '成功率', value: '99.9%', delta: '+1.2%', tone: 'success', icon: 'trending-up' }, { label: '延迟', value: 42 }] },
  callout: { type: 'callout', title: '注意', text: '先备份，再升级。', tone: 'warn', icon: 'alert' },
}

function invalid(value) {
  const result = parseUicard(JSON.stringify(value))
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'invalid-schema')
  assert.ok(result.markdown.length > 0)
  return result
}

for (const [type, value] of Object.entries(samples)) {
  test(`schema 接受合法 ${type} 卡片并保留 envelope`, () => {
    const result = parseUicard(JSON.stringify(value))
    assert.equal(result.ok, true)
    assert.equal(result.value.type, type)
    assert.equal(result.value.tone, value.tone ?? 'neutral')
    assert.equal(result.value.density, 'comfortable')
    if (value.title !== undefined) assert.equal(result.value.title, value.title)
  })
}

test('样式层接受全部 tone 和 density，旧卡可组合 icon 与 badge', () => {
  assert.deepEqual([...TONES], ['neutral', 'info', 'success', 'warn', 'danger'])
  assert.deepEqual([...DENSITIES], ['compact', 'comfortable'])
  for (const tone of TONES) {
    for (const density of DENSITIES) {
      const result = parseUicard(JSON.stringify({ type: 'kv', title: '服务', items: [{ k: '状态', v: '正常' }], tone, density, icon: 'shield', badge: '稳定' }))
      assert.equal(result.ok, true)
      assert.equal(result.value.tone, tone)
      assert.equal(result.value.density, density)
      assert.equal(result.value.icon, 'shield')
      assert.equal(result.value.badge, '稳定')
    }
  }
})

test('未知 tone、density 和超长 badge 明确回退', () => {
  invalid({ type: 'kv', tone: 'purple', items: [{ k: 'a', v: 'b' }] })
  invalid({ type: 'kv', density: 'spacious', items: [{ k: 'a', v: 'b' }] })
  invalid({ type: 'kv', badge: 'x'.repeat(41), items: [{ k: 'a', v: 'b' }] })
  invalid({ type: 'callout', title: 'x'.repeat(201), text: '内容' })
})

test('图标白名单完整，未知图标回退 box，缺省保持缺省', () => {
  assert.deepEqual([...ICON_NAMES], [
    'chip', 'cpu', 'database', 'image', 'code', 'search', 'shield', 'box', 'users',
    'git-branch', 'file', 'clock', 'arrow-right', 'check', 'alert', 'info',
    'trending-up', 'trending-down', 'calendar', 'table', 'chart', 'star', 'flag',
  ])
  for (const name of ICON_NAMES) assert.equal(normalizeIcon(name), name)
  assert.equal(normalizeIcon('not-an-icon'), 'box')
  assert.equal(normalizeIcon(42), 'box')
  assert.equal(normalizeIcon(undefined), undefined)
  const result = parseUicard(JSON.stringify({ type: 'flow-v', steps: [{ t: '未知图标', icon: 'rocket' }] }))
  assert.equal(result.ok, true)
  assert.equal(result.value.steps[0].icon, 'box')
})

test('非法 JSON 不抛出，保留诊断与原始源码', () => {
  const result = parseUicard('{"type":"kv",')
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'invalid-json')
  assert.match(result.error.message, /JSON 解析失败/)
  assert.ok(result.markdown.includes('{"type":"kv",'))
})

test('未知 type 不抛出并回退源码', () => {
  const result = parseUicard('{"type":"unknown-card","items":[]}')
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'unknown-type')
  assert.match(result.error.message, /unknown-card/)
  assert.match(result.markdown, /~~~json/)
})

test('flow 超过六步回退为编号列表', () => {
  const value = { type: 'flow-h', steps: Array.from({ length: 7 }, (_, i) => ({ t: `步骤 ${i + 1}` })) }
  const result = invalid(value)
  assert.match(result.error.message, /1–6/)
  assert.match(result.markdown, /^1\. 步骤 1/m)
  assert.match(result.markdown, /^7\. 步骤 7/m)
})

test('compare 超过四点回退为 GFM 表格，字符串和对象 point 均可读', () => {
  const value = { type: 'compare', left: { t: '左', points: ['一', '二', '三', '四', '五'] }, right: { t: '右', points: [{ t: '甲', s: '说明' }] } }
  const result = invalid(value)
  assert.match(result.error.message, /1–4/)
  assert.match(result.markdown, /^\| 左 \| 右 \|/)
  assert.match(result.markdown, /\| 五 \|  \|/)
  assert.match(result.markdown, /甲 — 说明/)
})

test('tree 超过两层回退为缩进列表', () => {
  const value = { type: 'tree', root: { t: '根' }, children: [{ t: '子', children: [{ t: '孙' }] }] }
  const result = invalid(value)
  assert.match(result.error.message, /严格两层/)
  assert.equal(result.markdown, '- 根\n  - 子')
})

test('tree children 为空与 kv items 为空均回退且不空白', () => {
  const tree = invalid({ type: 'tree', root: { t: '根' }, children: [] })
  assert.match(tree.markdown, /根/)
  const kv = invalid({ type: 'kv', items: [] })
  assert.match(kv.error.message, /不应为空/)
  assert.match(kv.markdown, /^\| 键 \| 值 \|/)
  assert.match(kv.markdown, /无可用项/)
})

test('chart 接受单序列 bar、多序列 line 和有限负数', () => {
  for (const value of [samples.chart, { type: 'chart', kind: 'line', labels: ['A', 'B', 'C'], series: [{ name: '一', data: [-2, 0, 3.5], tone: 'danger' }, { name: '二', data: [1, 2, 4] }] }]) {
    const result = parseUicard(JSON.stringify(value))
    assert.equal(result.ok, true)
    assert.equal(result.value.series.length, value.series.length)
    assert.deepEqual(result.value.series[0].data, value.series[0].data)
  }
})

test('chart 缺字段、空数组、超量 labels/series、长度不齐和未知 kind 均回退', () => {
  const base = samples.chart
  for (const value of [
    { type: 'chart', labels: ['A'], series: [{ name: '一', data: [1] }] },
    { ...base, kind: 'pie' },
    { ...base, labels: [] },
    { ...base, labels: Array.from({ length: 13 }, (_, i) => String(i)) },
    { ...base, series: [] },
    { ...base, series: Array.from({ length: 5 }, (_, i) => ({ name: String(i), data: [1, 2] })) },
    { ...base, series: [{ name: '不齐', data: [1] }] },
    { ...base, series: [{ data: [1, 2] }] },
    { ...base, unit: 'x'.repeat(25) },
  ]) invalid(value)
})

test('chart 非有限数和超范围数值回退且保留可读表格', () => {
  const infinite = parseUicard('{"type":"chart","kind":"bar","labels":["A"],"series":[{"name":"一","data":[1e999]}]}')
  assert.equal(infinite.ok, false)
  assert.match(infinite.error.message, /有限数值/)
  assert.match(infinite.markdown, /\| 标签 \| 一 \|/)
  invalid({ type: 'chart', kind: 'bar', labels: ['A'], series: [{ name: '一', data: [1e12 + 1] }] })
  invalid({ type: 'chart', kind: 'bar', labels: ['A'], series: [{ name: '一', data: ['1'] }] })
})

test('table 校验 headers/rows 形状、单元格类型与数量上限', () => {
  const base = samples.table
  for (const value of [
    { type: 'table', headers: [], rows: [] },
    { ...base, rows: [] },
    { ...base, headers: Array.from({ length: 9 }, (_, i) => String(i)) },
    { ...base, rows: [['只有一列']] },
    { ...base, rows: [['对象', {}]] },
    { ...base, rows: [['非数字', 'x'.repeat(501)]] },
    { ...base, rows: Array.from({ length: 51 }, () => ['a', 'b']) },
  ]) invalid(value)
  const result = invalid({ ...base, rows: [['管道|值', '第二行'], null] })
  assert.match(result.markdown, /管道\\\|值/)
})

test('timeline 校验事件必填、数量、文本与 tone', () => {
  for (const value of [
    { type: 'timeline', events: [] },
    { type: 'timeline', events: [{ t: '缺时间' }] },
    { type: 'timeline', events: [{ time: '今天' }] },
    { type: 'timeline', events: [{ time: '今天', t: '发布', tone: 'blue' }] },
    { type: 'timeline', events: Array.from({ length: 21 }, (_, i) => ({ time: String(i), t: '事件' })) },
  ]) invalid(value)
  const result = invalid({ type: 'timeline', events: [{ time: '09:00', t: '可用' }, null] })
  assert.match(result.markdown, /09:00 — 可用/)
  assert.match(result.markdown, /无效事件/)
})

test('metric 校验 KPI 网格、有限 value、delta 和数量', () => {
  for (const value of [
    { type: 'metric', items: [] },
    { type: 'metric', items: [{ value: 1 }] },
    { type: 'metric', items: [{ label: '指标' }] },
    { type: 'metric', items: [{ label: '指标', value: 1, delta: '' }] },
    { type: 'metric', items: [{ label: '指标', value: 1, tone: 'bad' }] },
    { type: 'metric', items: Array.from({ length: 9 }, (_, i) => ({ label: String(i), value: i })) },
  ]) invalid(value)
  const infinite = parseUicard('{"type":"metric","items":[{"label":"值","value":1e999}]}')
  assert.equal(infinite.ok, false)
  assert.match(infinite.error.message, /有限数值/)
})

test('callout 必须有有限长度 text，回退为引用', () => {
  invalid({ type: 'callout', title: '缺正文' })
  invalid({ type: 'callout', text: '' })
  invalid({ type: 'callout', text: 'x'.repeat(1001) })
  const result = invalid({ type: 'callout', title: '提醒', text: '' })
  assert.match(result.markdown, /^> 提醒/m)
})

test('Markdown 回退转义表格管道、行内标记和换行', () => {
  const markdown = fallbackMarkdown('', { type: 'kv', items: [{ k: 'a|b', v: '`*x*`\n下一行', s: 'c|d' }] })
  assert.ok(markdown.includes('a\\|b'))
  assert.ok(markdown.includes('\\`\\*x\\*\\` 下一行'))
  assert.ok(markdown.includes('c\\|d'))
})

test('非法结构也尽可能保留可读内容', () => {
  const result = invalid({ type: 'flow-v', steps: [{ t: '可用' }, null] })
  assert.match(result.markdown, /1\. 可用/)
  assert.match(result.markdown, /2\. （无效步骤）/)
})

test('图表回退限制尺寸，超长源码只保留有限预览', () => {
  const raw = { type: 'chart', kind: 'bar', labels: Array(512).fill('A'), series: Array(512).fill({}) }
  const source = JSON.stringify(raw)
  assert.equal(invalid(raw).markdown, source)
  const tooLong = parseUicard(' '.repeat(262145) + JSON.stringify(samples.chart))
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.markdown.length, 8192)
  assert.ok(tooLong.markdown.endsWith('…'))
  assert.ok(invalid({ type: 'table', headers: ['a'], rows: Array(51).fill(['x'.repeat(500)]) }).markdown.length <= 8192)
  assert.ok(parseUicard('{'.repeat(20000)).markdown.length <= 8192)
})

test('异常类型不调用对象的字符串转换，诊断长度受限', () => {
  for (const type of [{ toString: null }, [{ toString: 1 }], 'x'.repeat(5000)]) {
    const result = parseUicard(JSON.stringify({ type }))
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'unknown-type')
    assert.ok(result.error.message.length <= 100)
  }
})
