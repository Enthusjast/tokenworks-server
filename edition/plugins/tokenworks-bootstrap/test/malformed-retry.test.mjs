import test from 'node:test'
import assert from 'node:assert/strict'
import { malformedRetryOnce } from '../lib/malformed-retry.js'

const RETRY = { kind: 'retry' }
const next = async () => RETRY

test('工具参数 JSON 不完整：同一步只交给重试插件一次', async () => {
  const listener = malformedRetryOnce()
  const agent = { session: {} }
  const failure = { code: 'MALFORMED_RESPONSE' }
  assert.equal(await listener({ agent, turn: 3, step: 2, failure }, next), RETRY)
  assert.equal(await listener({ agent, turn: 3, step: 2, failure }, next), undefined)
  // 下一步、另一个会话各自重新计
  assert.equal(await listener({ agent, turn: 3, step: 3, failure }, next), RETRY)
  assert.equal(await listener({ agent: { session: {} }, turn: 3, step: 2, failure }, next), RETRY)
})

test('DSH 0.3 的 INVALID_TOOL_ARGUMENTS 同样每步一次，和 MALFORMED_RESPONSE 合计', async () => {
  const listener = malformedRetryOnce()
  const agent = { session: {} }
  const invalid = { code: 'INVALID_TOOL_ARGUMENTS' }
  assert.equal(await listener({ agent, turn: 1, step: 1, failure: invalid }, next), RETRY)
  assert.equal(await listener({ agent, turn: 1, step: 1, failure: invalid }, next), undefined)
  assert.equal(await listener({ agent, turn: 1, step: 2, failure: { code: 'MALFORMED_RESPONSE' } }, next), RETRY)
  assert.equal(await listener({ agent, turn: 1, step: 2, failure: invalid }, next), undefined)
})

test('其他错误照常交给重试插件', async () => {
  const listener = malformedRetryOnce()
  const agent = { session: {} }
  for (let i = 0; i < 3; i++) assert.equal(await listener({ agent, turn: 1, step: 1, failure: { code: 'TIMEOUT' } }, next), RETRY)
})
