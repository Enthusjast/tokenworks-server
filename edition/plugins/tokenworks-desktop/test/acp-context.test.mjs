import test from 'node:test'
import assert from 'node:assert/strict'
import { estimateContext, formatTokens } from '../src/acp-context-model.js'

const route = provider => ({ provider, model: 'm' })
const selection = { lastUsed: route('tokenworks-qoder') }
const breakdown = { systemTokens: 7000, toolsTokens: 19000, messageTokens: 54000 }
const pressure = { contextWindow: 200000 }

for (const [provider, contextWindow, percent] of [
  ['tokenworks-qoder', 128000, '63%'],
  ['tokenworks-codex', 200000, '40%'],
  ['tokenworks-antigravity', 1048576, '8%'],
]) test(provider + ' reads the current route capacity and all three components', () => {
  const lastUsed = route(provider)
  const result = estimateContext({ lastUsed, next: lastUsed }, { contextWindow }, breakdown)
  assert.deepEqual(result, { capacity: contextWindow, used: 80000, counts: [7000, 19000, 54000], ratio: 80000/contextWindow, percent })
})

test('never duplicates the native meter or estimates for unrelated providers', () => {
  for (const native of [{ pressureTokens: 0 }, { projectedTokens: 0 }, { pressureTokens: 42 }]) {
    assert.equal(estimateContext(selection, { ...pressure, ...native }, breakdown), null)
  }
  assert.equal(estimateContext({ lastUsed: route('ustc-llm') }, pressure, breakdown), null)
  assert.equal(estimateContext(undefined, pressure, breakdown), null)
})

test('never carries a window across a pending provider or model change', () => {
  for (const next of [route('tokenworks-codex'), { ...selection.lastUsed, model: 'other' }]) {
    assert.equal(estimateContext({ ...selection, next }, pressure, breakdown), null)
  }
})

test('no empty, incomplete or invalid reading', () => {
  for (const contextWindow of [undefined, 0, -1, Infinity]) {
    assert.equal(estimateContext(selection, { contextWindow }, breakdown), null)
  }
  for (const parts of [undefined, {}, { ...breakdown, toolsTokens: -1 }, { systemTokens: 0, toolsTokens: 0, messageTokens: 0 }]) {
    assert.equal(estimateContext(selection, pressure, parts), null)
  }
})

test('bounded after overflow, decreases on compaction, preserves small nonzero readings', () => {
  const read = messageTokens => estimateContext(selection, pressure, { systemTokens: 0, toolsTokens: 0, messageTokens })
  assert.equal(read(300000).ratio, 1)
  assert.equal(read(300000).used, 300000)
  assert.equal(read(60000).percent, '30%')
  assert.equal(read(300).percent, '<1%')
  assert.deepEqual([120, 7100, 399000, 1048576].map(formatTokens), ['120', '7.1K', '399K', '1M'])
})

test('composer dock registers a localized estimate and yields to the native meter', async () => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { registerAcpContextMeter } = await import('../src/acp-context-meter.js')
  let component, messages
  registerAcpContextMeter({
    effect: fn => fn(),
    locale: { register: (_, texts) => { messages = texts } },
    slots: {
      inject: (name, fn) => { assert.equal(name, 'conversation.composer.dock'); fn() },
      register: (_, view) => { component = view },
    },
  })
  const values = { modelSelection: selection, contextPressure: pressure, contextBreakdown: breakdown }
  const render = lang => renderToStaticMarkup(createElement(component, {
    sessionId: 's', useProjection: key => values[key], t: key => messages[lang][key],
  }))
  const markup = render('zh')
  for (const text of ['上下文已用（估算）', '≈40%', '~80K / 200K', '系统提示词', '工具定义', '对话消息']) {
    assert.ok(markup.includes(text), text)
  }
  assert.match(render('en'), /Context used \(estimate\)/)
  values.contextPressure = { ...pressure, projectedTokens: 10 }
  assert.equal(render('zh'), '')
})
