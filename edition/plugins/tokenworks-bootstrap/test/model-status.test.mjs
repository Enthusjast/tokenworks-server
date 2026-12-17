// 学校模型「正常 / 拥塞」：缓存、退避、过期不显示、关掉时不发请求。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createModelStatus, parseModelStatus, FRESH_MS, MAX_AGE_MS } from '../lib/model-status.js'

const T0 = Date.parse('2026-12-12T06:10:00Z')
const body = (over = {}) => ({ fetchedAt: '2026-12-12T06:09:00Z', stale: false, models: {
  'glm-5.3-flash': { status: 'unhealthy', checkedAt: '2026-12-12T06:06:50Z' },
  'deepseek-flash-1': { status: 'healthy', checkedAt: '2026-12-12T06:06:50Z' },
}, ...over })
const reply = (status, json, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => json })

function setup({ replies = [], enabled = () => true } = {}) {
  let clock = T0
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    const next = replies.length > 1 ? replies.shift() : replies[0]
    if (next instanceof Error) throw next
    return next
  }
  const status = createModelStatus({ url: 'https://id.example/ai/api/v1/model-status', fetch, enabled, now: () => clock, headers: { 'user-agent': 'TokenWorks/0.2.208' } })
  return { status, calls, advance: ms => { clock += ms } }
}

test('解析：只收已知状态，时间解析成毫秒，格式不对抛错', () => {
  const parsed = parseModelStatus(body({ models: { a: { status: 'healthy', checkedAt: 'bad' }, b: { status: 'busy' }, c: null, '': { status: 'healthy' } } }))
  assert.deepEqual([...parsed.models], [['a', { state: 'healthy', checkedAt: null }]])
  assert.throws(() => parseModelStatus([]))
  assert.throws(() => parseModelStatus({ models: [] }))
})

test('取到后一分钟内不再请求；请求匿名，只带产品头', async () => {
  const { status, calls, advance } = setup({ replies: [reply(200, body())] })
  const view = await status.read()
  assert.deepEqual(view, {
    'glm-5.3-flash': { state: 'unhealthy', checkedAt: '2026-12-12T06:06:50.000Z' },
    'deepseek-flash-1': { state: 'healthy', checkedAt: '2026-12-12T06:06:50.000Z' },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.headers.authorization, undefined)
  assert.equal(calls[0].init.headers['user-agent'], 'TokenWorks/0.2.208')
  advance(FRESH_MS - 1)
  await status.read()
  assert.equal(calls.length, 1)
  advance(1)
  await status.read()
  assert.equal(calls.length, 2)
})

test('平台检查时间超过 15 分钟的不显示', async () => {
  const { status, advance } = setup({ replies: [reply(200, body())] })
  await status.read()
  advance(MAX_AGE_MS)
  // 再取仍是同一份旧结果
  assert.deepEqual(await status.read(), {})
})

test('失败保留上次结果，按 Retry-After 或退避再试', async () => {
  const { status, calls, advance } = setup({ replies: [reply(200, body()), reply(503, {}, { 'retry-after': '45' }), new TypeError('fetch failed'), reply(200, body())] })
  await status.read()
  advance(FRESH_MS)
  const kept = await status.read()
  assert.equal(kept['glm-5.3-flash'].state, 'unhealthy', '失败时沿用上次结果')
  assert.equal(calls.length, 2)
  advance(44_000)
  await status.read()
  assert.equal(calls.length, 2, 'Retry-After 之内不请求')
  advance(1_000)
  await status.read()
  assert.equal(calls.length, 3)
  advance(59_000)
  await status.read()
  assert.equal(calls.length, 3, '网络错误后第二次退避 2 分钟')
  advance(61_000)
  await status.read()
  assert.equal(calls.length, 4)
})

test('服务端没开（404）：清空，一小时内不再请求', async () => {
  const { status, calls, advance } = setup({ replies: [reply(200, body()), reply(404, { error: 'not_found' })] })
  await status.read()
  advance(FRESH_MS)
  assert.deepEqual(await status.read(), {})
  advance(30 * 60_000)
  await status.read()
  assert.equal(calls.length, 2)
})

test('返回格式不对当作失败', async () => {
  const { status } = setup({ replies: [reply(200, { models: 'x' })] })
  assert.deepEqual(await status.read(), {})
})

test('未登录或用个人模型时不发请求', async () => {
  let on = false
  const { status, calls } = setup({ replies: [reply(200, body())], enabled: () => on })
  assert.deepEqual(await status.read(), {})
  assert.equal(calls.length, 0)
  on = true
  await status.read()
  assert.equal(calls.length, 1)
})

test('请求很慢时界面最多等 1.5 秒，结果到了下次读取再显示', async () => {
  let release
  const slow = new Promise(resolve => { release = resolve })
  let clock = T0
  const status = createModelStatus({ url: 'https://x/model-status', fetch: () => slow, now: () => clock })
  const started = Date.now()
  assert.deepEqual(await status.read(), {})
  assert.ok(Date.now() - started < 3_000)
  release(reply(200, body()))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal((await status.read())['glm-5.3-flash'].state, 'unhealthy')
})
