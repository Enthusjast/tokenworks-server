// ai-bootstrap 错误应答解析：错误码、Retry-After 与退避下限。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { backoffMs, isUsageBusy, isUsageUnavailable, parseRetryAfter, upstreamError } from '../lib/upstream-error.js'

test('parseRetryAfter：秒数、HTTP 日期、非法值与上限', () => {
  const now = Date.parse('2026-12-09T00:00:00Z')
  assert.equal(parseRetryAfter('30', now), 30_000)
  assert.equal(parseRetryAfter('Wed, 09 Dec 2026 00:00:45 GMT', now), 45_000)
  assert.equal(parseRetryAfter(null, now), null)
  assert.equal(parseRetryAfter('0', now), null)
  assert.equal(parseRetryAfter('-5', now), null)
  assert.equal(parseRetryAfter('soon', now), null)
  assert.equal(parseRetryAfter('86400', now), 10 * 60_000)
})

test('upstreamError：读 JSON 的 error 字段；不是 JSON 或形状不对时为 null', async () => {
  const withCode = await upstreamError(new Response('{"error":"llm_usage_unavailable"}', { status: 503, headers: { 'retry-after': '30' } }))
  assert.equal(withCode.message, 'HTTP 503')
  assert.equal(withCode.status, 503)
  assert.equal(withCode.code, 'llm_usage_unavailable')
  assert.equal(withCode.retryAfterMs, 30_000)
  assert.equal((await upstreamError(new Response('<html>', { status: 503 }))).code, null)
  assert.equal((await upstreamError(new Response('{"error":{"x":1}}', { status: 503 }))).code, null)
  assert.equal((await upstreamError(new Response('{"error":"Bad <b>"}', { status: 503 }))).code, null)
})

test('分类与退避', () => {
  assert.equal(isUsageUnavailable({ status: 503, code: 'llm_usage_unavailable' }), true)
  assert.equal(isUsageUnavailable({ status: 502, code: 'downstream_unavailable' }), true)
  assert.equal(isUsageUnavailable({ status: 503, code: 'downstream_unavailable' }), false)
  assert.equal(isUsageBusy({ status: 503, code: 'llm_usage_busy' }), true)
  assert.equal(backoffMs({ retryAfterMs: 30_000 }, 5_000), 30_000)
  assert.equal(backoffMs({ retryAfterMs: 1_000 }, 5_000), 5_000)
  assert.equal(backoffMs(new Error('x'), 5_000), 5_000)
})
