import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function loadBundle() {
  let loaded
  const window = { __ModuleLoader__: { load: entry => { loaded = { id: entry.id, module: entry.factory(require) } } } }
  new Function('window', source)(window)
  assert.ok(loaded, 'ModuleLoader.load 未被调用')
  return loaded
}

function render(props) {
  const { module } = loadBundle()
  return renderToStaticMarkup(React.createElement(module.UicardFenceLayer, props))
}

const valid = {
  'flow-h': { type: 'flow-h', title: '横向', steps: [{ t: '一', icon: 'chip' }, { t: '二', icon: 'arrow-right' }] },
  'flow-v': { type: 'flow-v', steps: [{ t: '唯一', s: '说明', icon: 'clock' }] },
  tree: { type: 'tree', root: { t: '根', icon: 'database' }, children: [{ t: '子', icon: 'file' }] },
  compare: { type: 'compare', left: { t: '左', points: ['甲'] }, right: { t: '右', points: [{ t: '乙', s: '说明' }] } },
  kv: { type: 'kv', items: [{ k: '键', v: '值', s: '说明' }] },
  chart: { type: 'chart', kind: 'bar', labels: ['一', '二'], series: [{ name: '序列 A', data: [2, 4] }, { name: '序列 B', data: [3, 1], tone: 'success' }], unit: '个' },
  table: { type: 'table', headers: ['名称', '值'], rows: [['甲', '乙']] },
  timeline: { type: 'timeline', events: [{ time: '09:00', t: '开始', icon: 'clock' }, { time: '10:00', t: '完成', tone: 'success', icon: 'check' }] },
  metric: { type: 'metric', items: [{ label: '成功率', value: '99%', delta: '+2%', tone: 'success', icon: 'trending-up' }] },
  callout: { type: 'callout', title: '提醒', text: '注意备份', tone: 'warn', icon: 'alert', badge: '重要' },
}

test('客户端产物 id 与包名一致，只注册官方 uicard 围栏槽位', () => {
  const { id, module } = loadBundle()
  assert.equal(id, '@ustc/dsh-uicard')
  assert.equal(id, manifest.name)
  assert.equal(module.name, 'uicard')
  assert.deepEqual(module.inject, ['slots'])
  const registrations = []
  const injections = []
  module.apply({ slots: {
    inject: (name, contribute) => { injections.push(name); contribute() },
    register: (entry, component) => { registrations.push({ entry, component }) },
  } })
  assert.deepEqual(injections, ['conversation.chat.markdown.fence'])
  assert.equal(registrations.length, 1)
  assert.deepEqual(registrations[0].entry, { name: 'conversation.chat.markdown.fence', key: 'uicard', id: '@ustc/dsh-uicard/fence/uicard' })
  assert.equal(registrations[0].component, module.UicardFenceLayer)
})

for (const [type, card] of Object.entries(valid)) {
  test(`React 组件原位渲染 ${type}，文本作为子节点输出`, () => {
    const html = render({ code: JSON.stringify(card), streaming: false })
    assert.match(html, new RegExp(`data-uicard="${type}"`))
    assert.doesNotMatch(html, /dangerouslySetInnerHTML/)
    if (!['kv', 'chart', 'table'].includes(type)) assert.match(html, /ustc-uicard__icon/)
  })
}

test('共享样式字段在旧卡上输出 tone、density、icon 和 badge', () => {
  const html = render({ code: JSON.stringify({ type: 'kv', title: '服务', items: [{ k: '状态', v: '正常' }], tone: 'success', density: 'compact', icon: 'shield', badge: '稳定' }), streaming: false })
  assert.match(html, /data-tone="success"/)
  assert.match(html, /data-density="compact"/)
  assert.match(html, /ustc-uicard--density-compact/)
  assert.match(html, /ustc-uicard__badge--success/)
  assert.match(html, /data-icon="shield"/)
})

test('未知图标在实际组件中回退 box', () => {
  const html = render({ code: '{"type":"flow-v","steps":[{"t":"步骤","icon":"rocket"}]}', streaming: false })
  assert.match(html, /data-icon="box"/)
  assert.doesNotMatch(html, /data-icon="rocket"/)
})

test('bar 输出分组矩形，line 输出路径，多序列图例带语义色', () => {
  const bar = render({ code: JSON.stringify(valid.chart), streaming: false })
  assert.equal((bar.match(/<rect/g) ?? []).length, 4)
  assert.match(bar, /ustc-uicard__legend/)
  assert.match(bar, /ustc-uicard__series--success/)
  assert.match(bar, /单位：个/)
  const line = render({ code: JSON.stringify({ ...valid.chart, kind: 'line', series: [{ name: '趋势', data: [-1, 2] }] }), streaming: false })
  assert.match(line, /ustc-uicard__line/)
  assert.match(line, /<circle/)
  assert.doesNotMatch(line, /NaN|Infinity/)
})

test('chart SVG 与 table 内部滚动自包含，窄屏网格和换行规则存在', () => {
  const html = render({ code: JSON.stringify(valid.table), streaming: false })
  assert.match(html, /ustc-uicard__table-scroll/)
  assert.match(html, /overflow:auto/)
  assert.match(html, /width:max-content;min-width:100%/)
  assert.match(html, /ustc-uicard__chart-svg\{display:block;width:100%;max-width:100%;height:auto/)
  assert.match(html, /@media\(max-width:480px\)/)
  assert.match(html, /overflow-wrap:anywhere/)
  assert.match(html, /grid-template-columns:minmax\(0,1fr\)/)
})

test('timeline、metric、callout 输出语义结构与项目级 tone', () => {
  const timeline = render({ code: JSON.stringify(valid.timeline), streaming: false })
  assert.match(timeline, /<time>09:00<\/time>/)
  assert.match(timeline, /ustc-uicard__series--success/)
  const metric = render({ code: JSON.stringify(valid.metric), streaming: false })
  assert.match(metric, /ustc-uicard__metric--success/)
  assert.match(metric, /ustc-uicard__badge--success/)
  const callout = render({ code: JSON.stringify(valid.callout), streaming: false })
  assert.match(callout, /ustc-uicard--tone-warn/)
  assert.match(callout, /ustc-uicard__callout/)
  assert.match(callout, /data-icon="alert"/)
})

test('streaming 时原样渲染 children 源码，不解析半成品', () => {
  const html = render({ code: '{"type":"flow-h",', streaming: true, children: React.createElement('pre', { 'data-source': true }, '{"type":"flow-h",') })
  assert.match(html, /data-source="true"/)
  assert.match(html, /\{&quot;type&quot;:&quot;flow-h&quot;,/)
  assert.doesNotMatch(html, /ustc-uicard/)
})

test('定稿后渲染卡片而不再显示 children 源码', () => {
  const html = render({ code: JSON.stringify(valid['flow-v']), streaming: false, children: React.createElement('pre', null, '不应出现') })
  assert.match(html, /data-uicard="flow-v"/)
  assert.doesNotMatch(html, /不应出现/)
})

test('非法 JSON、未知 type 与非法新卡均有诊断和可读回退', () => {
  const invalid = render({ code: '{bad', streaming: false })
  assert.match(invalid, /data-uicard-error="invalid-json"/)
  assert.match(invalid, /role="alert"/)
  assert.match(invalid, /\{bad/)
  const malformed = render({ code: '{"type":{"toString":null}}', streaming: false })
  assert.match(malformed, /data-uicard-error="unknown-type"/)
  assert.match(malformed, /应为字符串/)
  const unknown = render({ code: '{"type":"unknown-card"}', streaming: false })
  assert.match(unknown, /data-uicard-error="unknown-type"/)
  assert.match(unknown, /未知 type/)
  const chart = render({ code: '{"type":"chart","kind":"bar","labels":[],"series":[]}', streaming: false })
  assert.match(chart, /data-uicard-error="invalid-schema"/)
  assert.match(chart, /chart.labels/)
})

test('组件转义文本，不开放 raw HTML', () => {
  const html = render({ code: JSON.stringify({ type: 'kv', title: '<img src=x onerror=alert(1)>', items: [{ k: '<script>alert(1)</script>', v: '<b>值</b>' }] }), streaming: false })
  assert.doesNotMatch(html, /<script>|<img|<b>值<\/b>/)
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /&lt;b&gt;值&lt;\/b&gt;/)
  const clientSource = readFileSync(new URL('../src/client/Uicard.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(clientSource, /dangerouslySetInnerHTML|MutationObserver/)
})

test('flow-h 支持横向浏览，窄屏 compare 改单列且长文本可换行', () => {
  const html = render({ code: JSON.stringify(valid['flow-h']), streaming: false })
  assert.match(html, /ustc-uicard__steps--horizontal/)
  assert.match(html, /overflow-x:auto/)
  assert.match(html, /@media\(max-width:480px\)/)
  assert.match(html, /grid-template-columns:minmax\(0,1fr\)/)
  assert.match(html, /overflow-wrap:anywhere/)
})
