// 使用 bootstrap 替身（fetchUsage 转给 fetch 替身）验证宿主查询、缓存与登录状态变化。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createUsageService } from '../lib/usage-service.js'
import { usagePayload } from './fixtures.mjs'

const USAGE = usagePayload()

/** 换 Key 后重探的响应：别名不同，用来区分新旧两次探测。 */
const KEY_INFO_B = usagePayload({ key: { name: 'ustc-second' } })

const USAGE_URL = 'https://id.ustc.edu.cn/ai/api/v1/usage'

const GATEWAY = { routeId: 'ustc-llm', baseURL: 'https://api.llm.ustc.edu.cn' }

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

/** ai-bootstrap /usage 的正常应答。 */
function upstreamFetch(onCall, payload = USAGE) {
  return async (url, init) => {
    onCall?.(url, init)
    return jsonResponse(payload)
  }
}

/**
 * @param {{ key?: string | null, info?: object | null, fetchImpl?: Function, log?: object }} options
 */
function makeService({ key = 'sk-test', info = GATEWAY, fetchImpl, log } = {}) {
  const warnings = []
  const bootstrap = {
    gatewayInfo: () => info,
    resolveCredential: async route => (route === info?.routeId && key ? { value: key } : undefined),
    fetchUsage: init => (fetchImpl ?? upstreamFetch())(USAGE_URL, init),
  }
  const service = createUsageService({
    getBootstrap: () => bootstrap,
    log: log ?? { warn: message => warnings.push(message) },
  })
  return { service, warnings, bootstrap }
}

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

test('snapshot：登录配置未就绪时 ready=false，不请求上游', async () => {
  const { service } = makeService({
    info: null,
    fetchImpl: async () => { throw new Error('不应发起请求') },
  })
  const view = await service.snapshot('{}')
  assert.equal(view.ready, false)
  assert.equal(view.state, 'idle')
  assert.deepEqual(view.windows, [])
})

test('snapshot：Key 撤下时同样 ready=false', async () => {
  const { service } = makeService({
    key: null,
    fetchImpl: async () => { throw new Error('不应发起请求') },
  })
  assert.equal((await service.snapshot('{}')).ready, false)
})

test('snapshot：成功路径解析窗口与限额，经 bootstrap 带登录令牌查询', async () => {
  const seen = []
  const { service } = makeService({ fetchImpl: upstreamFetch((url, init) => seen.push([String(url), init])) })
  const view = await service.snapshot('{}')
  assert.equal(view.ready, true)
  assert.equal(view.state, 'ok')
  assert.equal(view.error, null)
  assert.equal(view.notice, null)
  assert.equal(view.alias, 'ustc-test')
  assert.deepEqual(view.windows.map(w => w.duration), ['3h', '12h', '24h'])
  assert.equal(view.limits.rpm.value, 20)
  assert.equal(view.limits.tpm.unlimited, true)
  assert.equal(view.fetchedAt, '2026-10-04T02:00:00.000Z', '显示平台快照的更新时间')
  assert.equal(seen.length, 1)
  assert.equal(seen[0][0], USAGE_URL)
  assert.ok(seen[0][1].signal instanceof AbortSignal)
})

test('snapshot：bootstrap 未提供 fetchUsage 时隐藏条目', async () => {
  const { service, bootstrap } = makeService({ fetchImpl: async () => { throw new Error('不应发起请求') } })
  delete bootstrap.fetchUsage
  assert.equal((await service.snapshot('{}')).ready, false)
})

test('snapshot：快照同步中或部分待更新时给出提示，未知金额不当 0', async () => {
  const pending = usagePayload({ status: 'unavailable', account: null, key: { usage_status: 'snapshot_pending', error_code: 'snapshot_pending', budget_windows: [] } })
  const first = await makeService({ fetchImpl: upstreamFetch(null, pending) }).service.snapshot('{}')
  assert.equal(first.state, 'ok')
  assert.deepEqual(first.windows, [])
  assert.equal(first.notice, '平台用量同步异常，稍后再看')
  const syncing = usagePayload({ account: null, key: { usage_status: 'snapshot_pending', error_code: 'snapshot_pending', budget_windows: [] } })
  assert.equal((await makeService({ fetchImpl: upstreamFetch(null, syncing) }).service.snapshot('{}')).notice, '用量同步中，稍后再看')
  const stale = usagePayload({ status: 'partial', account: { ...USAGE.account, spend: null, status: 'stale', error_code: 'snapshot_stale' } })
  const view = await makeService({ fetchImpl: upstreamFetch(null, stale) }).service.snapshot(JSON.stringify({ language: 'en' }))
  assert.equal(view.windows.find(w => w.duration === '24h').usedKnown, false)
  assert.match(view.notice, /awaiting an update/)
})

test('snapshot：60 秒缓存从响应完成计时，到期后重新查询', async t => {
  let now = Date.now()
  const startedAt = now
  t.mock.method(Date, 'now', () => now)
  let calls = 0
  const { service } = makeService({ fetchImpl: upstreamFetch(url => {
    calls += 1
    now += 100
  }) })
  await service.snapshot('{}')
  assert.equal(calls, 1)
  await service.snapshot('{}')
  assert.equal(calls, 1, '缓存期内不再请求')
  now = startedAt + 60_000
  await service.snapshot('{}')
  assert.equal(calls, 1, '请求开始满 60 秒时，响应缓存仍然有效')
  now += 100
  await service.snapshot('{}')
  assert.equal(calls, 2, '响应完成满 60 秒后重新查询')
})

test('snapshot：平台拒绝 Key 时给出可操作提示', async () => {
  const { service } = makeService({ fetchImpl: async () => new Response('denied', { status: 401 }) })
  const view = await service.snapshot('{}')
  assert.equal(view.ready, true)
  assert.equal(view.state, 'error')
  assert.match(view.error, /重新登录/)
})

test('snapshot：失败退避期内不重试，且保留上一次有效数据', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let mode = 'ok'
  let calls = 0
  const { service } = makeService({
    fetchImpl: async url => {
      if (mode === 'ok') return upstreamFetch()((url))
      calls += 1
      return new Response('boom', { status: 500 })
    },
  })
  await service.snapshot('{}')
  mode = 'fail'
  now += 60_000
  const failed = await service.snapshot('{}')
  assert.equal(failed.state, 'error')
  assert.match(failed.error, /HTTP 500/)
  assert.equal(failed.windows.length, 3, '保留上一次有效窗口')
  const backedOff = await service.snapshot('{}')
  assert.equal(backedOff.state, 'error')
  assert.equal(calls, 1, '退避期内不重试')
})

test('snapshot：失败退避结束后重试，成功时更新旧数据', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let mode = 'ok'
  let calls = 0
  const { service } = makeService({ fetchImpl: async url => {
    calls += 1
    return mode === 'ok' ? upstreamFetch()(url) : new Response('boom', { status: 500 })
  } })
  await service.snapshot('{}')
  mode = 'fail'
  now += 60_000
  await service.snapshot('{}')
  now += 5_001
  mode = 'ok'
  assert.equal((await service.snapshot('{}')).state, 'ok')
  assert.equal(calls, 3)
})

test('snapshot：Key 撤下后清缓存，数据不残留', async () => {
  let calls = 0
  const { service, bootstrap } = makeService({ fetchImpl: upstreamFetch(() => { calls += 1 }) })
  await service.snapshot('{}')
  assert.equal(calls, 1)
  bootstrap.resolveCredential = async () => undefined
  const view = await service.snapshot('{}')
  assert.equal(view.ready, false)
  // 恢复 Key 后重新探测。
  bootstrap.resolveCredential = async route => (route === 'ustc-llm' ? { value: 'sk-test' } : undefined)
  const fresh = await service.snapshot('{}')
  assert.equal(fresh.state, 'ok')
  assert.equal(calls, 2, '旧缓存已清，重新探测')
})

test('snapshot：invalidate 后下一次快照重新探测', async () => {
  let calls = 0
  const { service } = makeService({ fetchImpl: upstreamFetch(() => { calls += 1 }) })
  await service.snapshot('{}')
  assert.equal(calls, 1)
  service.invalidate()
  await service.snapshot('{}')
  assert.equal(calls, 2, '缓存已被订阅通知清掉')
})

test('snapshot：并发探测合并为一次上游调用（singleflight）', async () => {
  let calls = 0
  const { service } = makeService({
    fetchImpl: async url => {
      calls += 1
      await new Promise(resolve => setTimeout(resolve, 10))
      return upstreamFetch()(url)
    },
  })
  const [a, b] = await Promise.all([service.snapshot('{}'), service.snapshot('{}')])
  assert.equal(a.state, 'ok')
  assert.equal(b.state, 'ok')
  assert.equal(calls, 1, '两次并发调用只打一次上游')
})

test('snapshot：探测途中 Key 更换时丢弃旧结果，用新 Key 重探', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let phase = 1
  const { service, bootstrap } = makeService({
    fetchImpl: async () => {
      const current = phase
      if (current === 1) await gate
      return jsonResponse(current === 1 ? USAGE : KEY_INFO_B)
    },
  })
  const pending = service.snapshot('{}')
  await new Promise(resolve => setTimeout(resolve, 0))
  // 模拟 bootstrap 重拉：探测还在途中，Key 已经换新
  bootstrap.resolveCredential = async () => ({ value: 'sk-new' })
  phase = 2
  release()
  const view = await pending
  assert.equal(view.state, 'ok')
  assert.equal(view.alias, 'ustc-second', '必须用新 Key 重探，不能把旧 Key 的结果当成新状态')
})

test('snapshot：缓存随 Key 或网关地址变化失效', async () => {
  let calls = 0
  const { service, bootstrap } = makeService({ fetchImpl: upstreamFetch(() => { calls += 1 }) })
  await service.snapshot('{}')
  bootstrap.resolveCredential = async () => ({ value: 'sk-new' })
  await service.snapshot('{}')
  assert.equal(calls, 2)
  bootstrap.gatewayInfo = () => ({ ...GATEWAY, baseURL: 'https://gateway.example.edu' })
  await service.snapshot('{}')
  assert.equal(calls, 3)
})

for (const outcome of ['ok', 'error']) {
  test(`snapshot：在途请求${outcome === 'ok' ? '成功' : '失败'}时已退出登录，返回未就绪`, async () => {
    const started = deferred()
    const response = deferred()
    const { service, bootstrap } = makeService({
      fetchImpl: async url => {
        started.resolve()
        await response.promise
        return outcome === 'ok' ? upstreamFetch()(url) : new Response('denied', { status: 401 })
      },
    })
    const pending = service.snapshot('{}')
    await started.promise
    bootstrap.gatewayInfo = () => null
    service.invalidate()
    response.resolve()
    const view = await pending
    assert.equal(view.ready, false)
    assert.equal(view.error, null)
    assert.deepEqual(view.windows, [])
  })

  test(`snapshot：在途请求${outcome === 'ok' ? '成功' : '失败'}时网关已更换，用新网关重探`, async () => {
    const started = deferred()
    const response = deferred()
    const seen = []
    const { service, bootstrap } = makeService({
      fetchImpl: async url => {
        seen.push(String(url))
        if (seen.length === 1) {
          started.resolve()
          await response.promise
          return outcome === 'ok' ? upstreamFetch()(url) : new Response('denied', { status: 401 })
        }
        return jsonResponse(KEY_INFO_B)
      },
    })
    const pending = service.snapshot('{}')
    await started.promise
    bootstrap.gatewayInfo = () => ({ ...GATEWAY, baseURL: 'https://gateway.example.edu' })
    service.invalidate()
    response.resolve()
    const view = await pending
    assert.equal(view.state, 'ok')
    assert.equal(view.alias, 'ustc-second')
    assert.equal(seen.length, 2, '网关更换后丢弃在途结果，重新查询一次')
  })
}

test('snapshot：同一 Key 的配置在探测途中失效，重新获取数据', async () => {
  const started = deferred()
  const response = deferred()
  let calls = 0
  const { service } = makeService({
    fetchImpl: async url => {
      if (++calls === 1) {
        started.resolve()
        await response.promise
        return upstreamFetch()(url)
      }
      return jsonResponse(KEY_INFO_B)
    },
  })
  const pending = service.snapshot('{}')
  await started.promise
  service.invalidate()
  response.resolve()
  assert.equal((await pending).alias, 'ustc-second')
  assert.equal(calls, 2)
})

test('snapshot：探测期间配置连续变化时最多重试一次', async () => {
  let calls = 0
  const { service, bootstrap } = makeService({ fetchImpl: async url => {
    const attempt = ++calls
    bootstrap.resolveCredential = async () => ({ value: `sk-test-${attempt}` })
    return upstreamFetch()(url)
  } })
  const view = await service.snapshot('{}')
  assert.equal(view.ready, true)
  assert.equal(view.state, 'error')
  assert.match(view.error, /登录配置刚刚更新/)
  assert.deepEqual(view.windows, [])
  assert.equal(calls, 2)
})

test('snapshot：失败缓存跟随请求语言显示', async () => {
  let calls = 0
  const { service } = makeService({ fetchImpl: async () => {
    calls += 1
    return new Response('denied', { status: 401 })
  } })
  assert.match((await service.snapshot('{}')).error, /重新登录/)
  const english = await service.snapshot(JSON.stringify({ language: 'en' }))
  assert.match(english.error, /sign in again/i)
  assert.equal(calls, 1)
})

test('snapshot：已用金额不同仍取较小可用余额，作为正常统计结果', async () => {
  const account = { ...USAGE.account, budget_duration: '3h', max_budget: 30, spend: 9, reset_at: USAGE.key.budget_windows[0].reset_at }
  const { service, warnings } = makeService({ fetchImpl: upstreamFetch(null, usagePayload({ account })) })
  const view = await service.snapshot('{}')
  assert.equal(view.state, 'ok')
  assert.equal(view.windows.find(window => window.duration === '3h').remaining, 21)
  assert.deepEqual(warnings, [])
})

test('snapshot：同档预算配置不同时记录日志，相同内容去重', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const account = { ...USAGE.account, budget_duration: '3h', max_budget: 31, spend: 9, reset_at: null }
  const { service, warnings } = makeService({ fetchImpl: upstreamFetch(null, usagePayload({ account })) })
  await service.snapshot('{}')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /不一致/)
  now += 60_000
  await service.snapshot('{}')
  assert.equal(warnings.length, 1, '同一组警告只写一次')
  service.invalidate()
  await service.snapshot('{}')
  assert.equal(warnings.length, 1, 'invalidate 不重置去重（内容没变）')
})

test('snapshot：上游返回 HTML 时提示响应格式错误', async () => {
  const { service } = makeService({
    fetchImpl: async () => new Response('<html>502 Bad Gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  })
  const view = await service.snapshot('{}')
  assert.equal(view.state, 'error')
  assert.match(view.error, /不是 JSON/)
})

for (const [label, response, zh, en] of [
  ['超大响应', () => new Response('x'.repeat(256 * 1024 + 1)), '响应超过大小上限', 'The response exceeded the size limit'],
  ['未知响应形状', () => jsonResponse({ info: {} }), '无法读取用量数据', 'Could not read quota from the response'],
  ['未知异常', () => { throw new TypeError('Cannot read properties of undefined') }, '暂时无法获取用量，请稍后重试', 'Could not retrieve quota. Please try again.'],
]) {
  test(`snapshot：${label}的中英文提示与失败缓存`, async () => {
    let calls = 0
    const { service } = makeService({ fetchImpl: async () => { calls += 1; return response() } })
    assert.equal((await service.snapshot('{}')).error, zh)
    assert.equal((await service.snapshot(JSON.stringify({ language: 'en' }))).error, en)
    assert.equal(calls, 1)
  })
}

test('snapshot：失败日志保留异常与网络原因，同一次探测只记录一次并遮蔽凭据', async () => {
  const key = 'synthetic-gateway-credential'
  const cause = Object.assign(new Error(`connect refused ${key}`), { code: 'ECONNREFUSED' })
  const error = new TypeError(`fetch failed ${key}`, { cause })
  const { service, warnings } = makeService({ key, fetchImpl: async () => { throw error } })
  await Promise.all([service.snapshot('{}'), service.snapshot('{}')])
  await service.snapshot(JSON.stringify({ language: 'en' }))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /TypeError/)
  assert.match(warnings[0], /ECONNREFUSED/)
  assert.match(warnings[0], /connect refused/)
  assert.ok(!warnings[0].includes(key))
})

/** ai-bootstrap 的 5xx 错误应答：JSON 体带错误码，可带 Retry-After。 */
function errorResponse(status, code, retryAfter) {
  const headers = { 'content-type': 'application/json' }
  if (retryAfter !== undefined) headers['retry-after'] = retryAfter
  return new Response(JSON.stringify({ error: code, message: 'retry shortly', request_id: 'req-1' }), { status, headers })
}

for (const [label, response, zh, en] of [
  ['503 llm_usage_unavailable', () => errorResponse(503, 'llm_usage_unavailable', '30'), '用量查询暂不可用，稍后再试', 'Quota is temporarily unavailable. Please try again later.'],
  ['旧服务端 502 downstream_unavailable', () => errorResponse(502, 'downstream_unavailable'), '用量查询暂不可用，稍后再试', 'Quota is temporarily unavailable. Please try again later.'],
  ['503 llm_usage_busy', () => errorResponse(503, 'llm_usage_busy', '30'), '用量查询繁忙，稍后再试', 'Quota queries are busy. Please try again later.'],
  ['503 响应体不是 JSON', () => new Response('<html>503</html>', { status: 503 }), '用量查询繁忙，稍后再试（HTTP 503）', 'Quota queries are busy. Please try again later (HTTP 503).'],
  ['502 响应体不是 JSON', () => new Response('<html>502</html>', { status: 502 }), '学校服务返回 HTTP 502', 'The campus service returned HTTP 502'],
  ['502 其他错误码', () => errorResponse(502, 'llm_error'), '学校服务返回 HTTP 502', 'The campus service returned HTTP 502'],
]) {
  test(`snapshot：${label}无上次数据时的中英文提示，不当登录失效、金额不当 0`, async () => {
    const { service } = makeService({ fetchImpl: async () => response() })
    const view = await service.snapshot('{}')
    assert.equal(view.ready, true)
    assert.equal(view.state, 'error')
    assert.equal(view.error, zh)
    assert.deepEqual(view.windows, [])
    assert.doesNotMatch(view.error, /登录/)
    assert.equal((await service.snapshot(JSON.stringify({ language: 'en' }))).error, en)
  })
}

test('snapshot：503 llm_usage_unavailable 时保留上次用量，只附提示', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let mode = 'ok'
  const { service } = makeService({ fetchImpl: async url => (mode === 'ok' ? upstreamFetch()(url) : errorResponse(503, 'llm_usage_unavailable', '30')) })
  const ok = await service.snapshot('{}')
  mode = 'fail'
  now += 60_000
  const view = await service.snapshot('{}')
  assert.equal(view.ready, true)
  assert.equal(view.error, '用量查询暂不可用，稍后再试')
  assert.deepEqual(view.windows, ok.windows, '金额沿用上次成功的数据')
  assert.equal(view.alias, ok.alias)
  assert.equal(view.fetchedAt, ok.fetchedAt)
})

test('snapshot：遵守 Retry-After，期间不重查；到期后再查', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let calls = 0
  let mode = 'fail'
  const { service } = makeService({ fetchImpl: async url => {
    calls += 1
    return mode === 'ok' ? upstreamFetch()(url) : errorResponse(503, 'llm_usage_unavailable', '30')
  } })
  await service.snapshot('{}')
  now += 5_001
  await service.snapshot('{}')
  now += 20_000
  await service.snapshot('{}')
  assert.equal(calls, 1, '30 秒内不重查')
  now += 5_000
  mode = 'ok'
  assert.equal((await service.snapshot('{}')).state, 'ok')
  assert.equal(calls, 2)
})

test('snapshot：Retry-After 短于本地退避时不缩短间隔；缺失时按本地退避', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const retryAfter of ['1', undefined, 'soon']) {
    let calls = 0
    const { service } = makeService({ fetchImpl: async () => { calls += 1; return errorResponse(503, 'llm_usage_busy', retryAfter) } })
    await service.snapshot('{}')
    now += 2_000
    await service.snapshot('{}')
    assert.equal(calls, 1, `Retry-After=${retryAfter} 时 5 秒内不重查`)
    now += 3_001
    await service.snapshot('{}')
    assert.equal(calls, 2, `Retry-After=${retryAfter} 时 5 秒后重查`)
  }
})

test('snapshot：错误码写入失败日志', async () => {
  const { service, warnings } = makeService({ fetchImpl: async () => errorResponse(503, 'llm_usage_unavailable', '30') })
  await service.snapshot('{}')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /HTTP 503/)
  assert.match(warnings[0], /llm_usage_unavailable/)
})
