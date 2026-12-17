import test from 'node:test'
import assert from 'node:assert/strict'
import { createAccountEventFilter } from '../lib/account-events.js'

const connected = { profileID: 'ustc', state: 'connected' }

test('启动后第一次读到已登录、配置已就绪：不撤下重拉', () => {
  const shouldReset = createAccountEventFilter()
  assert.equal(shouldReset(connected, { state: 'ready', flight: null }), false)
  // 之后的变化照常处理
  assert.equal(shouldReset({ profileID: 'ustc', state: 'signed-out' }, { state: 'ready' }), true)
  assert.equal(shouldReset(connected, { state: 'idle' }), true)
})

test('第一次读到已登录、配置正在拉取：不打断', () => {
  assert.equal(createAccountEventFilter()(connected, { state: 'idle', flight: Promise.resolve() }), false)
})

test('第一次读到已登录、但配置还没拿到：照旧重拉', () => {
  assert.equal(createAccountEventFilter()(connected, { state: 'retrying', flight: null }), true)
  assert.equal(createAccountEventFilter()(connected, { state: 'idle', flight: null }), true)
})

test('刚完成登录（authorizationChanged）或第一次就是退出：照旧重置', () => {
  assert.equal(createAccountEventFilter()({ ...connected, authorizationChanged: true }, { state: 'ready' }), true)
  assert.equal(createAccountEventFilter()({ profileID: 'ustc', state: 'signed-out' }, { state: 'ready' }), true)
})

test('按档案分别计第一次', () => {
  const shouldReset = createAccountEventFilter()
  assert.equal(shouldReset(connected, { state: 'ready' }), false)
  assert.equal(shouldReset({ profileID: 'other', state: 'connected' }, { state: 'ready' }), false)
  assert.equal(shouldReset(connected, { state: 'ready' }), true)
})
