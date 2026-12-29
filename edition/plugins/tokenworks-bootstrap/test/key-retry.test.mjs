import test from 'node:test'
import assert from 'node:assert/strict'
import { GATEWAY_KEY_INVALID } from '../lib/gateway-status.js'
import { gatewayKeyRetryOnce, keyFailureMessage, KEY_STILL_REJECTED_MESSAGE } from '../lib/key-retry.js'

const RETRY = { kind: 'retry' }
const next = async () => RETRY
const payloadOf = (session, failure, signal) => ({ agent: { session }, turn: 2, step: 5, failure, ...signal ? { signal } : {} })

test('非 401 原样交给后面的重试插件，不触发拉取', async () => {
  let calls = 0
  const listener = gatewayKeyRetryOnce({ recover: async () => { calls++; return { changed: true } } })
  const failure = { code: 'TIMEOUT' }
  assert.equal(await listener(payloadOf({}, failure), next), RETRY)
  assert.equal(calls, 0)
})

test('网关 401：拿到新 Key 才返回 retry，且同一步最多恢复一次', async () => {
  let calls = 0
  const listener = gatewayKeyRetryOnce({ recover: async () => { calls++; return { changed: true, refresher: {} } } })
  const session = {}
  const failure = { code: GATEWAY_KEY_INVALID, message: '初次提示' }
  assert.deepEqual(await listener(payloadOf(session, failure), next), RETRY)
  assert.equal(failure.message, '初次提示', '准备重发时不改初次提示（重发成功用户根本看不到）')
  // 换 Key 后重发仍 401：不再重试，提示换成「重试后仍未通过」
  const again = { code: GATEWAY_KEY_INVALID, message: '第二次的初次提示' }
  assert.equal(await listener(payloadOf(session, again), next), undefined)
  assert.equal(again.message, KEY_STILL_REJECTED_MESSAGE)
  assert.equal(calls, 1)
  // 下一步、另一轮、另一会话重新计
  assert.deepEqual(await listener({ agent: { session }, turn: 2, step: 6, failure: { code: GATEWAY_KEY_INVALID } }, next), RETRY)
  assert.deepEqual(await listener({ agent: { session }, turn: 3, step: 5, failure: { code: GATEWAY_KEY_INVALID } }, next), RETRY)
  assert.deepEqual(await listener(payloadOf({}, { code: GATEWAY_KEY_INVALID }), next), RETRY)
})

test('网关 401：Key 没变或重取抛错时不重发，最终提示改成对应原因且不含 Key', async () => {
  const refresher = { issue: null, lastFailure: null }
  const listener = gatewayKeyRetryOnce({ recover: async () => ({ changed: false, refresher }) })
  const same = { code: GATEWAY_KEY_INVALID, message: '正在尝试重新获取' }
  assert.equal(await listener(payloadOf({}, same), next), undefined)
  assert.match(same.message, /下发的仍是同一把 Key/)
  assert.doesNotMatch(same.message, /正在尝试重新获取|退出后重新登录/)

  const failing = { code: GATEWAY_KEY_INVALID, message: 'x' }
  refresher.lastFailure = 'HTTP 502'
  assert.equal(await listener(payloadOf({}, failing), next), undefined)
  assert.match(failing.message, /重新获取配置未成功（HTTP 502）/)

  const throwing = { code: GATEWAY_KEY_INVALID, message: 'x' }
  const listenerThrow = gatewayKeyRetryOnce({ recover: async () => { throw new Error('boom') } })
  assert.equal(await listenerThrow(payloadOf({}, throwing), next), undefined)
  assert.equal(throwing.message, KEY_STILL_REJECTED_MESSAGE)

  // 冻结的 failure 也不抛异常
  const frozen = Object.freeze({ code: GATEWAY_KEY_INVALID, message: 'x' })
  assert.equal(await listenerThrow(payloadOf({}, frozen), next), undefined)
})

test('平台报 Key 停用时：401 最终提示直接指向 llm.ustc.edu.cn 启用 Key，不提重登统一身份认证', async () => {
  const listener = gatewayKeyRetryOnce({ recover: async () => ({ changed: false, refresher: { issue: 'llm-key-unusable', lastFailure: 'HTTP 409 llm_key_unusable' } }) })
  const failure = { code: GATEWAY_KEY_INVALID, message: 'x' }
  assert.equal(await listener(payloadOf({}, failure), next), undefined)
  assert.match(failure.message, /API Key 已停用/)
  assert.match(failure.message, /llm\.ustc\.edu\.cn/)
  assert.doesNotMatch(failure.message, /重登|重新登录/)
  assert.equal(keyFailureMessage({ issue: 'llm-key-pending' }), '正在为你创建大模型公共服务平台的 API Key，通常很快完成，完成后即可使用模型，请稍候再发送。')
})

test('已中止的轮次不重试', async () => {
  const aborted = new AbortController()
  aborted.abort()
  let calls = 0
  const listener = gatewayKeyRetryOnce({ recover: async () => { calls++; return { changed: true } } })
  assert.equal(await listener(payloadOf({}, { code: GATEWAY_KEY_INVALID }, aborted.signal), next), undefined)
  assert.equal(calls, 0)

  const midAbort = new AbortController()
  const listener2 = gatewayKeyRetryOnce({ recover: async () => { midAbort.abort(); return { changed: true } } })
  assert.equal(await listener2(payloadOf({}, { code: GATEWAY_KEY_INVALID }, midAbort.signal), next), undefined)
})
