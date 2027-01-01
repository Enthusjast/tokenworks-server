// 解析与截断的对抗性用例：围栏代码、行内代码、缩进代码、多条定义、缺 marker、引号不配对、超长截断。
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadClient } from './load-client.mjs'

const {
  LABEL, MARKER, DEFAULT_MAX_LENGTH, clampLength, truncateCodePoints, extractPrediction,
  cleanPrediction, looksStructured, pickAssistant, encodePrediction,
} = loadClient().__nextTurnTest

const def = text => `[${LABEL}]: # "${MARKER}: ${text}"`

test('多条定义取最后一条', () => {
  const text = ['正文。', '', def('第一条'), '', def('第二条')].join('\n')
  assert.equal(extractPrediction(text), '第二条')
})

test('围栏代码块里的定义不取', () => {
  assert.equal(extractPrediction(['```', def('代码里'), '```'].join('\n')), '')
  assert.equal(extractPrediction(['~~~', def('代码里'), '~~~'].join('\n')), '')
  assert.equal(extractPrediction(['```js', def('代码里'), '```'].join('\n')), '')
  assert.equal(extractPrediction(['```', def('围栏没闭合'), ''].join('\n')), '')
  assert.equal(extractPrediction(['```', def('围栏里'), '```', '', def('围栏外')].join('\n')), '围栏外')
})

test('行内代码与缩进代码块里的定义不取', () => {
  assert.equal(extractPrediction('`' + def('行内') + '`'), '')
  assert.equal(extractPrediction('`' + def('行内') + '` 后面的正文'), '')
  assert.equal(extractPrediction('    ' + def('缩进')), '')
})

test('缺 marker 或引号不配对不取', () => {
  assert.equal(extractPrediction(`[${LABEL}]: # "没有标记"`), '')
  assert.equal(extractPrediction(`[${LABEL}]: # "${MARKER}: 少了收尾引号`), '')
  assert.equal(extractPrediction(`[${LABEL}]: # ${MARKER}: 没有引号`), '')
  assert.equal(extractPrediction(`[${LABEL}]: # "${MARKER} 少了冒号"`), '')
  assert.equal(extractPrediction(''), '')
  assert.equal(extractPrediction(undefined), '')
})

test('全角冒号与前后空白都认', () => {
  assert.equal(extractPrediction(`  [${LABEL}]: # "${MARKER}：好的"   `), '好的')
  assert.equal(extractPrediction(def('  带空格  ')), '带空格')
})

test('超长按码点截断，不拆代理对', () => {
  const emoji = '\u{1F600}'.repeat(20)
  const result = truncateCodePoints(emoji, 5)
  assert.equal(Array.from(result).length, 5)
  assert.ok(result.endsWith('\u2026'))
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  assert.equal(lone.test(result), false, '不能留下孤立代理项')
  assert.equal(truncateCodePoints('短', DEFAULT_MAX_LENGTH), '短')
  assert.equal(Array.from(truncateCodePoints('a'.repeat(300), DEFAULT_MAX_LENGTH)).length, DEFAULT_MAX_LENGTH)
})

test('cleanPrediction 规整、拒绝空值并截断', () => {
  assert.equal(cleanPrediction('  好的，\n继续  ', DEFAULT_MAX_LENGTH), '好的， 继续')
  assert.equal(cleanPrediction('"外面又包了一层引号"', DEFAULT_MAX_LENGTH), '外面又包了一层引号')
  assert.equal(cleanPrediction('', DEFAULT_MAX_LENGTH), '')
  assert.equal(cleanPrediction('   ', DEFAULT_MAX_LENGTH), '')
  assert.equal(cleanPrediction('none', DEFAULT_MAX_LENGTH), '')
  assert.equal(cleanPrediction('\u65E0\u6CD5\u9884\u6D4B', DEFAULT_MAX_LENGTH), '')
  assert.equal(cleanPrediction(`${MARKER}: 又写了一遍标记`, DEFAULT_MAX_LENGTH), '')
  const long = cleanPrediction('字'.repeat(300), DEFAULT_MAX_LENGTH)
  assert.equal(Array.from(long).length, DEFAULT_MAX_LENGTH)
  assert.equal(cleanPrediction('字'.repeat(300), 40).length <= 40, true)
})

test('clampLength 夹在 40–400 之间', () => {
  assert.equal(clampLength(undefined), DEFAULT_MAX_LENGTH)
  assert.equal(clampLength('80'), 80)
  assert.equal(clampLength(10), 40)
  assert.equal(clampLength(9999), 400)
  assert.equal(clampLength(Number.NaN), DEFAULT_MAX_LENGTH)
  assert.equal(clampLength(120.9), 120)
})

test('looksStructured 只认能解析的 JSON', () => {
  assert.equal(looksStructured('{"a":1}'), true)
  assert.equal(looksStructured(' [1, 2] '), true)
  assert.equal(looksStructured('{不是 JSON'), false)
  assert.equal(looksStructured('正文'), false)
})

const node = (key, kind, data) => ({ key, kind, id: key, data })
const snapshot = nodes => ({ order: nodes.map(item => item.key), nodes: { get: key => nodes.find(item => item.key === key) } })
const assistant = (overrides = {}) => node('a1', 'assistant-step', {
  status: 'settled',
  turn: 1,
  step: 1,
  blocks: [{ kind: 'text', text: '正文\n\n' + def('好的') }],
  ...overrides,
})
const tail = node('t1', 'turn-tail', { turn: 1 })

test('最后一条是已结算的助手文本时给出建议', () => {
  const picked = pickAssistant(snapshot([assistant(), tail]))
  assert.equal(picked.key, 'a1')
  assert.equal(encodePrediction(snapshot([assistant(), tail])), 'a1\u0000好的')
  assert.equal(encodePrediction(snapshot([assistant({ blocks: [{ kind: 'text', text: '没有定义' }] }), tail])), '')
})

test('被中断、仍在运行、最后不是文本块时不给建议', () => {
  assert.equal(pickAssistant(snapshot([assistant({ status: 'running' }), tail])), null)
  assert.equal(pickAssistant(snapshot([assistant({ status: 'interrupted' }), tail])), null)
  assert.equal(pickAssistant(snapshot([assistant({ finalNode: { interrupted: true } }), tail])), null)
  assert.equal(pickAssistant(snapshot([assistant({ blocks: [{ kind: 'text', text: 'x' }, { kind: 'tool-call', callId: 'c', name: 'n', argsRaw: '{}' }] }), tail])), null)
  assert.equal(pickAssistant(snapshot([tail])), null)
  assert.equal(pickAssistant({ order: [], nodes: {} }), null)
})

test('助手之后还有截断、报错或新消息时不给建议', () => {
  assert.equal(pickAssistant(snapshot([assistant(), node('m1', 'turn-max-tokens', { turn: 1 })])), null)
  assert.equal(pickAssistant(snapshot([assistant(), node('e1', 'turn-error', { turn: 1 })])), null)
  assert.equal(pickAssistant(snapshot([assistant(), node('u1', 'user', {})])), null)
  assert.equal(pickAssistant(snapshot([assistant(), node('c1', 'tool', {})])), null)
})

test('结构化输出不给建议', () => {
  const blocks = [{ kind: 'text', text: '{"answer":42}\n\n' + def('好的') }]
  assert.equal(pickAssistant(snapshot([assistant({ blocks }), tail])), null)
})
