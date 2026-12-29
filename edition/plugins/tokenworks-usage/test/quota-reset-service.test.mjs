// 「重置今日额度」宿主：转述服务端结果、缓存状态、防重复点击，并与客户端 wire codec 对齐。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { createQuotaResetService, parseStatus } from '../lib/quota-reset-service.js'

const GATEWAY = { routeId: 'ustc-llm', baseURL: 'https://api.llm.ustc.edu.cn' }

const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })

const STATUS = {
  enabled: true, available: true, reason: null, daily_limit: 1, weekly_limit: 3,
  remaining_today: 1, remaining_week: 3, next_available_at: null,
  window: { budget_duration: '24h', max_budget: 40, remaining_budget: 0.1, reset_at: '2026-10-22T00:00:00+08:00', resets_in_seconds: 36000 },
  last: null,
}
const AFTER = { ...STATUS, available: false, reason: 'daily_limit', remaining_today: 0, remaining_week: 2, next_available_at: '2026-10-22T00:00:00+08:00', window: null }

function makeService({ status = () => json(STATUS), reset = () => json({ result: 'succeeded', status: AFTER }), info = GATEWAY } = {}) {
  const calls = { status: 0, reset: [] }
  let resets = 0
  const bootstrap = {
    gatewayInfo: () => info,
    fetchQuotaResetStatus: async () => { calls.status += 1; return status() },
    requestQuotaReset: async init => { calls.reset.push(init); return reset() },
  }
  const warnings = []
  const service = createQuotaResetService({
    getBootstrap: () => bootstrap,
    onReset: () => { resets += 1 },
    log: { warn: message => warnings.push(message) },
    uuid: () => `click-${calls.reset.length + 1}-0000`,
  })
  return { service, calls, warnings, resets: () => resets }
}

const zh = JSON.stringify({ language: 'zh' })
const en = JSON.stringify({ language: 'en' })

test('parseStatus：未开启或形状不对时不显示按钮', () => {
  assert.equal(parseStatus(null, 'zh').visible, false)
  assert.equal(parseStatus({ enabled: false, available: true }, 'zh').visible, false)
  assert.equal(parseStatus({ error: 'x' }, 'zh').visible, false)
})

test('parseStatus：可用时带剩余次数与自动刷新时间；不可用时给出原因', () => {
  const ok = parseStatus(STATUS, 'zh')
  assert.deepEqual([ok.visible, ok.available, ok.message, ok.remainingWeek, ok.windowResetAt],
    [true, true, null, 3, '2026-10-22T00:00:00+08:00'])
  const blocked = parseStatus(AFTER, 'zh')
  assert.equal(blocked.available, false)
  assert.equal(blocked.message, '今天的重置次数已用完')
  assert.equal(blocked.nextAvailableAt, '2026-10-22T00:00:00+08:00')
  assert.equal(parseStatus({ ...AFTER, reason: 'not_exhausted' }, 'en').message, 'Available once today\'s quota is used up')
  // 服务端新增的原因码：按「未开启」措辞，不显示原码
  assert.equal(parseStatus({ ...AFTER, reason: 'something_new' }, 'zh').message, '活动未开启')
})

test('status：缓存 20 秒；服务端没有该端点（404）时隐藏', async () => {
  const { service, calls } = makeService()
  assert.equal((await service.status(zh)).available, true)
  await service.status(zh)
  assert.equal(calls.status, 1)

  const missing = makeService({ status: () => new Response('not found', { status: 404 }) })
  assert.equal((await missing.service.status(zh)).visible, false)
})

test('status：登录配置未就绪时不请求', async () => {
  const { service, calls } = makeService({ info: null })
  assert.equal((await service.status(zh)).visible, false)
  assert.equal(calls.status, 0)
})

test('reset：成功后返回新状态、让用量缓存失效，每次点击带新的 Idempotency-Key', async () => {
  const { service, calls, resets } = makeService()
  const outcome = await service.reset(zh)
  assert.equal(outcome.result, 'succeeded')
  assert.equal(outcome.message, '今日额度已重置')
  assert.equal(outcome.status.reason, 'daily_limit')
  assert.equal(resets(), 1)
  assert.match(calls.reset[0].idempotencyKey, /^click-1-/)
  // 新状态已缓存：不再查 status
  assert.equal((await service.status(zh)).reason, 'daily_limit')
  assert.equal(calls.status, 0)
  await service.reset(zh)
  assert.notEqual(calls.reset[1].idempotencyKey, calls.reset[0].idempotencyKey)
})

test('reset：重复点击合并为一个请求', async () => {
  let release
  const gate = new Promise(done => { release = done })
  const { service, calls } = makeService({ reset: async () => { await gate; return json({ result: 'succeeded', status: AFTER }) } })
  const both = Promise.all([service.reset(zh), service.reset(zh)])
  release()
  const [a, b] = await both
  assert.equal(a, b)
  assert.equal(calls.reset.length, 1)
})

test('reset：被拦下（409）、平台拒绝（502）、结果不明（202）分别给出说明', async () => {
  const blocked = makeService({ reset: () => json({ result: 'not_exhausted', error: 'not_exhausted', status: { ...STATUS, available: false, reason: 'not_exhausted' } }, 409) })
  const r1 = await blocked.service.reset(zh)
  assert.deepEqual([r1.result, r1.message, blocked.resets()], ['not_exhausted', '今日额度用满后才能重置', 0])

  const failed = makeService({ reset: () => json({ result: 'failed', status: STATUS }, 502) })
  const r2 = await failed.service.reset(en)
  assert.equal(r2.result, 'failed')
  assert.match(r2.message, /not counted/)

  const unknown = makeService({ reset: () => json({ result: 'unknown', status: AFTER }, 202) })
  const r3 = await unknown.service.reset(zh)
  assert.equal(r3.result, 'unknown')
  // 结果不明也可能已经重置：用量缓存同样失效
  assert.equal(unknown.resets(), 1)
})

test('reset：网络失败时丢弃状态缓存，下次以服务端为准', async () => {
  let fail = false
  const { service, calls, warnings } = makeService({ reset: () => { if (fail) throw new Error('fetch failed'); return json({ result: 'succeeded', status: AFTER }) } })
  await service.status(zh)
  fail = true
  const outcome = await service.reset(zh)
  assert.equal(outcome.result, 'error')
  assert.equal(warnings.length, 1)
  await service.status(zh)
  assert.equal(calls.status, 2)
})

// 用产物内联的描述符核对：zod 是 peer 依赖，CI 不装，不能直接导入 lib/typert-schemas.js。
function bundledDescriptors() {
  let loaded = null
  const window = { __ModuleLoader__: { load: entry => { loaded = entry.factory(() => ({})) } } }
  new Function('window', readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))(window)
  return loaded.wire.descriptors
}

test('wire：重置状态与结果通过客户端 strict codec', async () => {
  const byMethod = Object.fromEntries(bundledDescriptors().map(d => [d.method, d]))
  const check = (method, value) => {
    const parsed = byMethod[method].result.schema.safeParse(value)
    assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error?.issues))
  }
  const { service } = makeService()
  check('resetStatus', await service.status(zh))
  check('resetStatus', parseStatus(null, 'zh'))
  check('resetQuota', await service.reset(zh))
  const broken = makeService({ reset: () => { throw new Error('fetch failed') } })
  check('resetQuota', await broken.service.reset(zh))
})

test('invalidate 与账户切换：旧在途 status/reset 响应不污染新账户缓存且不触发 onReset', async () => {
  let releaseStatus, releaseReset
  const statusStarted = Promise.withResolvers()
  const resetStarted = Promise.withResolvers()
  let activeKey = 'key-account-1'
  let resets = 0
  let statusCalls = 0
  let resetCalls = 0
  const bootstrap = {
    gatewayInfo: () => GATEWAY,
    resolveCredential: async () => ({ value: activeKey }),
    fetchQuotaResetStatus: async () => {
      statusCalls += 1
      if (statusCalls === 1) {
        statusStarted.resolve()
        return new Promise(resolve => { releaseStatus = resolve })
      }
      return json({ ...STATUS, remaining_week: 2 })
    },
    requestQuotaReset: async () => {
      resetCalls += 1
      if (resetCalls === 1) {
        resetStarted.resolve()
        return new Promise(resolve => { releaseReset = resolve })
      }
      return json({ result: 'succeeded', status: AFTER })
    },
  }
  const service = createQuotaResetService({
    getBootstrap: () => bootstrap,
    onReset: () => { resets += 1 },
    log: { warn() {} },
    uuid: () => `click-${resetCalls}-0000`,
  })

  // 1) 在途 status 返回前发生 invalidate，旧结果不得写入缓存
  const staleStatus = service.status(zh)
  await statusStarted.promise
  service.invalidate()
  releaseStatus(json({ ...STATUS, remaining_week: 1 }))
  await staleStatus
  const freshStatus = await service.status(zh)
  assert.equal(statusCalls, 2)
  assert.equal(freshStatus.remainingWeek, 2)

  // 2) 在途 reset 返回前发生账户切换 + invalidate，不得把旧结果写入新账户、返回旧状态或触发 onReset，也不得阻塞新账户 reset
  const staleReset = service.reset(zh)
  await resetStarted.promise
  activeKey = 'key-account-2'
  service.invalidate()
  const newResetPromise = service.reset(zh)
  releaseReset(json({ result: 'succeeded', status: { ...AFTER, remaining_week: 0 } }))
  const staleOutcome = await staleReset
  assert.equal(staleOutcome.result, 'error')
  assert.equal(staleOutcome.status.visible, false, '旧账号在途响应不得向新账号界面泄露状态')
  const newOutcome = await newResetPromise
  assert.equal(resetCalls, 2, 'invalidate 应解除旧账号的 resetting 合并锁')
  assert.equal(newOutcome.result, 'succeeded')
  assert.equal(resets, 1, '仅当前账户的 reset 应触发 onReset')
})

test('reset：首次启动与账户切换后的异步重复点击仍合并为单个请求', async () => {
  let activeKey = 'key-initial'
  let resetCalls = 0
  let release
  let started = Promise.withResolvers()
  const bootstrap = {
    gatewayInfo: () => GATEWAY,
    resolveCredential: async () => ({ value: activeKey }),
    fetchQuotaResetStatus: async () => json(STATUS),
    requestQuotaReset: async () => {
      resetCalls += 1
      started.resolve()
      return new Promise(resolve => { release = resolve })
    },
  }
  const service = createQuotaResetService({
    getBootstrap: () => bootstrap,
    log: { warn() {} },
    uuid: () => `click-${resetCalls}-0000`,
  })

  // 场景 A：刚启动（identity 为 null）时首次点击，等待请求发出后再双击
  const p1 = service.reset(zh)
  await started.promise
  const p2 = service.reset(zh)
  assert.equal(p1, p2)
  assert.equal(resetCalls, 1)
  release(json({ result: 'succeeded', status: AFTER }))
  await p1

  // 场景 B：切换账号并 invalidate 后首次点击，等待请求发出后再双击
  activeKey = 'key-second'
  service.invalidate()
  started = Promise.withResolvers()
  const p3 = service.reset(zh)
  await started.promise
  const p4 = service.reset(zh)
  assert.equal(p3, p4)
  assert.equal(resetCalls, 2)
  release(json({ result: 'succeeded', status: AFTER }))
  await p3
})

test('status：平台暂不可用或限流（503）时沿用上次状态或隐藏，按 Retry-After 退避', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const code of ['llm_usage_unavailable', 'llm_usage_busy']) {
    let mode = 'ok'
    const failing = () => new Response(JSON.stringify({ error: code }), { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '30' } })
    const { service, calls, warnings } = makeService({ status: () => (mode === 'ok' ? json(STATUS) : failing()) })
    assert.equal((await service.status(zh)).available, true)
    mode = 'fail'
    now += 20_001
    const kept = await service.status(zh)
    assert.equal(kept.visible, true, '沿用上次状态')
    assert.equal(kept.available, true)
    assert.match(warnings.at(-1), new RegExp(code))
    now += 10_000
    await service.status(zh)
    assert.equal(calls.status, 2, 'Retry-After 30 秒内不重查')
    now += 20_001
    mode = 'ok'
    await service.status(zh)
    assert.equal(calls.status, 3)

    const fresh = makeService({ status: failing })
    assert.equal((await fresh.service.status(zh)).visible, false, '没有上次状态时隐藏按钮')
  }
})

test('议题 68：重置前发出的查询晚回来，不会盖掉重置后的状态', async () => {
  for (const late of [() => json(STATUS), () => json({}, 404), () => json({ error: 'busy' }, 503), () => { throw new Error('offline') }]) {
    let release
    const { service, calls, warnings } = makeService({ status: () => new Promise((resolve, reject) => { release = () => { try { resolve(late()) } catch (error) { reject(error) } } }) })
    const early = service.status(zh)
    while (release === undefined) await new Promise(resolve => setImmediate(resolve))
    assert.equal((await service.reset(zh)).status.remainingToday, 0)
    release()
    assert.equal((await early).remainingToday, 0) // 迟到的查询自己也返回新状态
    const now = await service.status(zh)
    assert.deepEqual([now.visible, now.available, now.remainingToday], [true, false, 0])
    assert.equal(calls.status, 1)
    assert.deepEqual(warnings, [])
  }
})
