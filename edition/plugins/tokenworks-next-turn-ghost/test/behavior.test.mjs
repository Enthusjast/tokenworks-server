// 按键接管、灰字可见条件、设置读取，以及宿主端的会话筛选与指令文案。
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadClient } from './load-client.mjs'
import {
  DEFAULT_MAX_LENGTH, LABEL, MARKER, RETIREMENT, buildInstruction, isEligibleSession, normalizeConfig,
} from '../lib/prompt.js'

const { decideKey, shouldShowGhost, readSettings } = loadClient().__nextTurnTest

const key = overrides => decideKey({
  key: 'Tab', visible: true, focused: true, draft: '', menuOpen: false, ...overrides,
})

test('只在灰字可见且焦点在输入框时接管 Tab', () => {
  assert.equal(key({}), 'accept')
  assert.equal(key({ visible: false }), 'pass')
  assert.equal(key({ focused: false }), 'pass')
  assert.equal(key({ key: 'Enter' }), 'pass')
  assert.equal(key({ key: 'a' }), 'pass')
})

test('带修饰键的 Tab 一律不接管', () => {
  assert.equal(key({ shiftKey: true }), 'pass')
  assert.equal(key({ ctrlKey: true }), 'pass')
  assert.equal(key({ altKey: true }), 'pass')
  assert.equal(key({ metaKey: true }), 'pass')
})

test('输入法组合期间不接管', () => {
  assert.equal(key({ isComposing: true }), 'pass')
  assert.equal(key({ keyCode: 229 }), 'pass')
  assert.equal(key({ key: 'Process' }), 'pass')
  assert.equal(key({ composing: true }), 'pass')
})

test('命令与引用菜单开着时不接管 Tab', () => {
  assert.equal(key({ menuOpen: true }), 'pass')
  assert.equal(key({ draft: '/help' }), 'pass')
  assert.equal(key({ draft: '@文件' }), 'pass')
})

test('Esc 只在灰字可见时用来关灰字', () => {
  assert.equal(key({ key: 'Escape' }), 'dismiss')
  assert.equal(key({ key: 'Escape', shiftKey: true }), 'pass')
  assert.equal(key({ key: 'Escape', visible: false }), 'pass')
  assert.equal(key({ key: 'Escape', menuOpen: true }), 'pass')
})

const ghost = overrides => shouldShowGhost({
  enabled: true, prediction: '好的', activeKey: 'a1', dismissedKey: '', running: false,
  pendingInteraction: undefined, phase: 'plain', draft: '', attachmentIds: [], queue: [], ...overrides,
})

test('灰字只在回合结束、草稿为空时出现', () => {
  assert.equal(ghost({}), true)
  assert.equal(ghost({ enabled: false }), false)
  assert.equal(ghost({ prediction: '' }), false)
  assert.equal(ghost({ activeKey: '' }), false)
  assert.equal(ghost({ dismissedKey: 'a1' }), false)
  assert.equal(ghost({ running: true }), false)
  assert.equal(ghost({ phase: 'sending' }), false)
  assert.equal(ghost({ draft: '已经写了字' }), false)
  assert.equal(ghost({ attachmentIds: ['x'] }), false)
  assert.equal(ghost({ queue: [{}] }), false)
})

test('等提问或等审批时不出现', () => {
  assert.equal(ghost({ pendingInteraction: { key: 'k', kind: 'approval', sessionId: 's' } }), false)
})

test('设置读取的默认值与边界', () => {
  // 客户端模块在 vm 上下文里跑，对象原型不同，逐字段比较。
  assert.equal(readSettings(undefined).enabled, true)
  assert.equal(readSettings(undefined).maxLength, DEFAULT_MAX_LENGTH)
  assert.equal(readSettings({ enabled: false, maxLength: 80 }).enabled, false)
  assert.equal(readSettings({ enabled: false, maxLength: 80 }).maxLength, 80)
  assert.equal(readSettings({ maxLength: 9999 }).enabled, true)
  assert.equal(readSettings({ maxLength: 9999 }).maxLength, 400)
})

test('宿主配置读取：volatile 字段取当前值', () => {
  assert.deepEqual(normalizeConfig(undefined), { enabled: true, maxLength: DEFAULT_MAX_LENGTH })
  assert.deepEqual(normalizeConfig({}), { enabled: true, maxLength: DEFAULT_MAX_LENGTH })
  assert.deepEqual(normalizeConfig({ enabled: false }), { enabled: false, maxLength: DEFAULT_MAX_LENGTH })
  assert.deepEqual(normalizeConfig({ enabled: { get: () => false }, maxLength: { get: () => 80 } }), { enabled: false, maxLength: 80 })
  assert.deepEqual(normalizeConfig({ maxLength: { get: () => { throw new Error('boom') } } }), { enabled: true, maxLength: DEFAULT_MAX_LENGTH })
  assert.equal(normalizeConfig({ maxLength: 1 }).maxLength, 40)
  assert.equal(normalizeConfig({ maxLength: 9999 }).maxLength, 400)
  assert.equal(normalizeConfig({ maxLength: Number.NaN }).maxLength, DEFAULT_MAX_LENGTH)
})

test('子代理、侧问、委派会话不注入', () => {
  assert.equal(isEligibleSession({ session: { header: {} } }), true)
  assert.equal(isEligibleSession({ session: { header: { origin: 'rewind' } } }), true)
  assert.equal(isEligibleSession({ session: { header: { delegationDepth: 0 } } }), true)
  assert.equal(isEligibleSession({ session: { header: { origin: 'subagent' } } }), false)
  assert.equal(isEligibleSession({ session: { header: { origin: 'side' } } }), false)
  assert.equal(isEligibleSession({ session: { header: { delegationDepth: 1 } } }), false)
  assert.equal(isEligibleSession({ session: {} }), false)
  assert.equal(isEligibleSession({}), false)
  assert.equal(isEligibleSession(undefined), false)
})

test('指令文案写清格式、长度和排除条件', () => {
  const text = buildInstruction(80)
  assert.ok(text.includes(`[${LABEL}]: # "${MARKER}: <一句话>"`))
  assert.ok(text.includes('60 字'))
  assert.ok(text.includes('120 个字符'))
  assert.ok(text.includes('80'))
  assert.ok(text.includes('只写 1 条建议'))
  assert.ok(text.includes('等用户回答问题或批准操作'))
  assert.ok(text.includes('被中断'))
  assert.ok(text.includes('JSON'))
  assert.ok(text.includes('子代理'))
  assert.ok(!text.includes('\u27C2'), '不要分隔符')
})

test('关掉开关后的撤回文案', () => {
  assert.ok(RETIREMENT.includes(LABEL))
  assert.ok(RETIREMENT.includes('不要再追加'))
})
