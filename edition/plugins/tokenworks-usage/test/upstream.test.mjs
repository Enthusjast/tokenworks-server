// 按平台额度快照格式验证预算解析、合并与重置前额度估算。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_WINDOWS,
  asTimestamp,
  assembleUsage,
  bindingWindow,
  durationMs,
  mergeWindows,
  parseLimit,
  parseUsage,
  windowReach,
} from '../lib/upstream.js'
import { usagePayload, window } from './fixtures.mjs'

/** 造一档：spend 为 null 表示上游没给窗口内用量。 */
const windowAt = (duration, limit, spend, resetAt, scope = 'key') => ({
  duration,
  limit,
  windowSpend: spend,
  usedKnown: spend !== null,
  remaining: spend === null ? null : limit - spend,
  usedPercent: spend === null ? null : (spend / limit) * 100,
  resetAt,
  scope,
})

// Key 级 3h / 12h 两档，24h 档在用户共享账户
const KEY_INFO = {
  windows: [
    windowAt('3h', 30, 0.3907, '2026-10-04T04:00:00.000Z'),
    windowAt('12h', 70, 0.3907, '2026-10-04T13:00:00.000Z'),
  ],
  limits: { rpm: parseLimit(20), parallel: parseLimit(20), tpm: parseLimit(null) },
  alias: 'ustc-test',
  blocked: false,
}
const USER_WINDOWS = [windowAt('24h', 100, 0.390654, '2026-10-04T16:00:00.000Z', 'user')]

test('parseLimit：显式 null 是无限，缺失/0/负数/小数是未知', () => {
  assert.deepEqual(parseLimit(null), { known: false, unlimited: true, value: null })
  assert.deepEqual(parseLimit(20), { known: true, unlimited: false, value: 20 })
  for (const raw of [undefined, 0, -1, 1.5, NaN, '', 'x', '1.5']) {
    assert.deepEqual(parseLimit(raw), { known: false, unlimited: false, value: null }, `raw=${String(raw)}`)
  }
  // Python 侧把 Decimal 序列化成字符串的变体：按数字读
  assert.deepEqual(parseLimit('20'), { known: true, unlimited: false, value: 20 })
})

test('asTimestamp：认 RFC3339（含纳秒）与 epoch 秒/毫秒，裸时间串一律不认', () => {
  assert.equal(asTimestamp('2026-10-04T12:00:00+08:00'), '2026-10-04T04:00:00.000Z')
  assert.equal(asTimestamp('2026-10-04T12:00:00.000000Z'), '2026-10-04T12:00:00.000Z')
  assert.equal(asTimestamp('2026-10-04 12:00:00Z'), '2026-10-04T12:00:00.000Z')
  // epoch：> 1e12 当毫秒，否则当秒；数字与数字字符串都收
  assert.equal(asTimestamp(1791081389), '2026-10-04T02:36:29.000Z')
  assert.equal(asTimestamp('1791081389'), '2026-10-04T02:36:29.000Z')
  assert.equal(asTimestamp(1791081389041), '2026-10-04T02:36:29.041Z')
  // 无时区的时间返回 null。
  assert.equal(asTimestamp('2026-10-04 12:00:00'), null)
  assert.equal(asTimestamp('2026-10-04T12:00:00'), null)
  for (const raw of [undefined, null, '', '  ', 'nope', 0, -1, NaN, {}]) {
    assert.equal(asTimestamp(raw), null, `raw=${String(raw)}`)
  }
})

test('parseUsage：Key 窗口与共享账户分别读取，按上限升序', () => {
  const usage = parseUsage(usagePayload())
  assert.deepEqual(usage.windows.map(w => [w.duration, w.scope, w.windowSpend]), [['3h', 'key', 0.3907], ['12h', 'key', 0.3907], ['24h', 'user', 0.390654]])
  assert.equal(usage.windows[0].resetAt, '2026-10-04T04:00:00.000Z')
  assert.equal(usage.limits.rpm.value, 20)
  assert.equal(usage.limits.tpm.unlimited, true)
  assert.equal(usage.alias, 'ustc-test')
  assert.equal(usage.blocked, false)
  assert.equal(usage.sync, null)
  assert.equal(usage.updatedAt, '2026-10-04T02:00:00.000Z')
})

test('parseUsage：快照过旧或跨过重置边界时金额未知，不当 0', () => {
  const usage = parseUsage(usagePayload({ status: 'partial', key: { budget_windows: [
    window('3h', 30, 2.5, '2026-10-04T12:00:00+08:00', { status: 'stale', error_code: 'snapshot_stale' }),
    window('12h', 70, null, '2026-10-04T09:00:00+08:00', { error_code: 'snapshot_reset_elapsed' }),
  ] } }))
  const [three, twelve] = usage.windows
  assert.equal(three.usedKnown, false, '状态不正常时即使带了金额也不显示')
  assert.equal(twelve.usedKnown, false)
  assert.equal(twelve.resetAt, null, '跨过重置边界后不沿用旧的重置时间')
  assert.equal(usage.sync, 'stale')
})

test('parseUsage：首次查询同步中；无限额档跳过；未知限额字段标为未知', () => {
  const usage = parseUsage(usagePayload({
    status: 'unavailable', account: null,
    key: {
      usage_status: 'snapshot_pending', error_code: 'snapshot_pending',
      budget_windows: [window('3h', null, null, null, { limit_status: 'unlimited', error_code: 'snapshot_pending' })],
      rate_limits: { rpm_limit: 20, tpm_limit: null, max_parallel_requests: null, unknown_fields: ['tpm_limit'] },
    },
  }))
  assert.deepEqual(usage.windows, [])
  assert.equal(usage.sync, 'error', '顶层 unavailable 按同步异常提示')
  assert.equal(usage.limits.tpm.known, false)
  assert.equal(usage.limits.tpm.unlimited, false)
  assert.equal(usage.limits.parallel.unlimited, true)
  assert.equal(parseUsage(usagePayload({ key: { usage_status: 'snapshot_pending', error_code: 'snapshot_pending' } })).sync, 'pending')
})

test('parseUsage：没有 Key 数据时同步异常；停用的 Key 标记；形状不识别时抛错', () => {
  const missing = parseUsage({ status: 'ok', key: null, account: null })
  assert.equal(missing.sync, 'error')
  assert.deepEqual(missing.windows, [])
  assert.equal(parseUsage(usagePayload({ key: { status: 'disabled' } })).blocked, true)
  assert.throws(() => parseUsage([]), /usage:/)
  assert.throws(() => parseUsage({ info: {} }), /usage:/)
})

test('parseUsage：独立 Key 的主预算按 Key 口径，与同档 Key 窗口合并', () => {
  const usage = parseUsage(usagePayload({
    key: { budget_windows: [window('24h', 100, 3, '2026-10-04T16:00:00Z')] },
    account: { scope: 'key', spend: 2, max_budget: 100, budget_duration: '1d', reset_at: '2026-10-04T16:00:00Z', status: 'ok', limit_status: 'limited' },
  }))
  assert.equal(usage.windows.length, 1)
  assert.equal(usage.windows[0].windowSpend, 3)
})

// ── 合并策略 ──────────────────────────────────────────────────────────

test('mergeWindows：三档合并（无同档重叠时各自保留），按上限升序', () => {
  const { windows, warnings } = mergeWindows(KEY_INFO.windows, USER_WINDOWS)
  assert.deepEqual(windows.map(w => w.duration), ['3h', '12h', '24h'])
  assert.deepEqual(windows.map(w => w.scope), ['key', 'key', 'user'])
  assert.deepEqual(warnings, [])
})

test('mergeWindows：同档且上限一致、key 侧缺用量时，用用户侧补上', () => {
  const key = windowAt('24h', 100, null, '2026-10-04T16:00:00.000Z')
  const user = windowAt('24h', 100, 12.5, '2026-10-04T16:00:00.000Z', 'user')
  const { windows, warnings } = mergeWindows([key], [user])
  assert.equal(windows.length, 1)
  const [merged] = windows
  assert.equal(merged.scope, 'key', '仍保留 key 级那一档（上限/重置时间以它为准）')
  assert.equal(merged.usedKnown, true)
  assert.equal(merged.windowSpend, 12.5)
  assert.equal(merged.remaining, 87.5)
  assert.deepEqual(warnings, [])
})

test('mergeWindows：同档两侧用量都已知时取较大者', () => {
  // 单 Key 无轮换：两侧相等，合并后与 key 侧一致，无告警。
  const equal = mergeWindows([windowAt('3h', 30, 5, null)], [windowAt('3h', 30, 5, null, 'user')])
  assert.equal(equal.windows.length, 1)
  assert.equal(equal.windows[0].windowSpend, 5)
  assert.equal(equal.windows[0].remaining, 25)
  assert.deepEqual(equal.warnings, [])
  // 两侧统计不同，合并行表示较小的可用余额。
  const different = mergeWindows([windowAt('3h', 30, 1, null)], [windowAt('3h', 30, 12.5, null, 'user')])
  assert.equal(different.windows.length, 1)
  assert.equal(different.windows[0].windowSpend, 12.5)
  assert.equal(different.windows[0].remaining, 17.5)
  assert.deepEqual(different.warnings, [])
})

test('mergeWindows：同档但上限不一致时是两份预算，分列两行并告警', () => {
  const key = windowAt('3h', 30, 1, '2026-10-04T04:00:00.000Z')
  const user = windowAt('3h', 99, 40, '2026-10-04T05:00:00.000Z', 'user')
  const { windows, warnings } = mergeWindows([key], [user])
  assert.equal(windows.length, 2)
  assert.deepEqual(windows.map(w => w.limit), [30, 99], '按上限升序分列')
  assert.deepEqual(windows.map(w => w.scope), ['key', 'user'])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /分列/)
})

test('mergeWindows：key 侧同档预算合并，用量取较大值', () => {
  const { windows, warnings } = mergeWindows([windowAt('24h', 100, 5, '2026-10-04T16:00:00.000Z'), windowAt('1d', 100, 7, '2026-10-04T16:00:00.000Z')], [])
  assert.equal(windows.length, 1, "归一后同档只留一行，不重复显示")
  assert.equal(windows[0].duration, '24h', '保留主窗口的时长写法')
  assert.equal(windows[0].windowSpend, 7)
  assert.deepEqual(warnings, [])
})

test('mergeWindows：同档上限一致但重置时间不同，保留各自窗口', () => {
  const key = windowAt('3h', 30, 1, '2026-10-04T04:00:00.000Z')
  const user = windowAt('3h', 30, 25, '2026-10-04T05:00:00.000Z', 'user')
  const { windows, warnings } = mergeWindows([key], [user])
  assert.deepEqual(windows, [key, user])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /重置时间/)
  assert.equal(bindingWindow(windows), user)
})

test('mergeWindows：key 侧同档上限不同，保留各档预算', () => {
  const main = windowAt('3h', 100, 1, null)
  const extra = windowAt('3h', 30, 25, null)
  const { windows } = mergeWindows([main, extra], [])
  assert.deepEqual(windows, [extra, main])
  assert.equal(bindingWindow(windows), extra)
})

test('mergeWindows：duration 归一后同档（24h 与 1d 是同一档的两种写法）', () => {
  const key = windowAt('1d', 100, null, null)
  const user = windowAt('24h', 100, 8, null, 'user')
  const { windows } = mergeWindows([key], [user])
  assert.equal(windows.length, 1)
  assert.equal(windows[0].duration, '1d', '合并后保留 key 侧写法')
  assert.equal(windows[0].windowSpend, 8)
  // 无法识别的时长按原字符串匹配。
  const odd = mergeWindows([windowAt('1h30m', 10, null, null)], [windowAt('90m', 10, 3, null, 'user')])
  assert.equal(odd.windows.length, 2, "认不出的写法不强行归一")
})

test('mergeWindows：合并行缺重置时间时借用用户侧的', () => {
  const { windows } = mergeWindows([windowAt('24h', 100, null, null)], [windowAt('24h', 100, 2, '2026-10-04T16:00:00.000Z', 'user')])
  assert.equal(windows[0].resetAt, '2026-10-04T16:00:00.000Z')
})

test('assembleUsage：窗口数量限制为 wire 上限', () => {
  const windows = Array.from({ length: MAX_WINDOWS + 12 }, (_, index) => windowAt(`${index + 1}h`, index + 1, null, null))
  const usage = assembleUsage({ ...KEY_INFO, windows }, [])
  assert.equal(usage.windows.length, MAX_WINDOWS)
  assert.equal(usage.windows[0].limit, 1, '按上限升序，截掉的是上限最大的档')
})

test('assembleUsage：超出窗口上限时保留剩余最少的约束档', () => {
  const windows = Array.from({ length: MAX_WINDOWS }, (_, index) => windowAt(`${index + 1}h`, index + 1, null, null))
  const binding = windowAt('100h', 100, 100, null)
  const usage = assembleUsage({ ...KEY_INFO, windows: [...windows, binding] }, [])
  assert.equal(usage.windows.length, MAX_WINDOWS)
  assert.equal(bindingWindow(usage.windows), binding)
})

test('assembleUsage：完整快照的窗口顺序、限额与警告透传', () => {
  const usage = assembleUsage(KEY_INFO, USER_WINDOWS)
  assert.deepEqual(usage.windows.map(w => w.duration), ['3h', '12h', '24h'])
  assert.equal(usage.limits.rpm.value, 20)
  assert.equal(usage.limits.tpm.unlimited, true)
  assert.equal(usage.alias, 'ustc-test')
  assert.deepEqual(usage.warnings, [])
  const diverged = assembleUsage(KEY_INFO, [windowAt('3h', 31, 9, null, 'user')])
  assert.equal(diverged.warnings.length, 1, '同档限额不同时警告随快照带出')
})

test('bindingWindow：取剩余最少的已知窗口；全未知则没有约束档', () => {
  const usage = assembleUsage(KEY_INFO, USER_WINDOWS)
  assert.equal(bindingWindow(usage.windows).duration, '3h', '3h 档剩余 29.6 最少')
  const unknownOnly = bindingWindow([windowAt('1h', 10, null, null)])
  assert.equal(unknownOnly, null)
})

// ── 重置前的可达用量 ──────────────────────────────────────────────────

const NOW = Date.parse('2026-10-04T10:00:00Z')
const inHours = hours => new Date(NOW + hours * 3_600_000).toISOString()

test('durationMs：认上游的时长写法，认不出来返回 null', () => {
  assert.equal(durationMs('3h'), 3 * 3_600_000)
  assert.equal(durationMs('30m'), 30 * 60_000)
  assert.equal(durationMs('1d'), 86_400_000)
  assert.equal(durationMs('1mo'), 30 * 86_400_000)
  assert.equal(durationMs('90s'), 90_000)
  assert.equal(durationMs(' 12H '), 12 * 3_600_000)
  for (const raw of ['', '0h', '-3h', '3', 'h', '3 hours', '1h30m', 'abc']) {
    assert.equal(durationMs(raw), null, `raw=${raw}`)
  }
  // 时长溢出时返回 null。
  assert.equal(durationMs(`${'9'.repeat(303)}h`), null)
})

test('windowReach：短档把长档的剩余卡住，用不完的部分重置即作废', () => {
  // 24h 档剩 70、2h 后重置；3h 档剩 30，3h 后重置。
  const three = windowAt('3h', 30, 0, inHours(3))
  const day = windowAt('24h', 100, 30, inHours(2))
  const reach = windowReach(day, [three, day], NOW)
  assert.equal(reach.reachable, 30, '2h 里最多只能用掉 3h 档剩下的 30')
  assert.equal(reach.unreachable, 40, '另外 40 等不到用')
  assert.equal(reach.limitedBy, three)
  // 此例中，较小余额所在档位的估算作废金额为零。
  assert.equal(windowReach(three, [three, day], NOW).unreachable, 0)
})

test('windowReach：短档在区间内还会重置，就还能再花一整档', () => {
  // 3h 档 1h 后就回满，24h 档 2h 后重置：这 2h 里能用 30 + 30
  const three = windowAt('3h', 30, 0, inHours(1))
  const day = windowAt('24h', 100, 30, inHours(2))
  const reach = windowReach(day, [three, day], NOW)
  assert.equal(reach.reachable, 60)
  assert.equal(reach.unreachable, 10)
})

test('windowReach：短档的重置恰好落在长档重置那一刻时，不额外多算一次', () => {
  // 窗口对齐时的常态：短档的重置时刻正好是长档重置时刻的整倍数
  const three = windowAt('3h', 30, 0, inHours(1))
  const day = windowAt('24h', 100, 30, inHours(4))
  const reach = windowReach(day, [three, day], NOW)
  // 4h 里只赶得上 1h 后那次回满：30 + 30 = 60；第 4h 那次与 24h 档同时重置，来不及花
  assert.equal(reach.reachable, 60)
  assert.equal(reach.unreachable, 10)
})

test('windowReach：缺少有效重置信息时跳过该档位', () => {
  const day = windowAt('24h', 100, 30, inHours(2))
  // 目标档位缺少用量、重置时间，以及超支、已过重置时刻的情况。
  assert.equal(windowReach(windowAt('24h', 100, null, inHours(2)), [day], NOW), null)
  assert.equal(windowReach(windowAt('24h', 100, 30, null), [day], NOW), null)
  assert.equal(windowReach(windowAt('24h', 100, 120, inHours(2)), [day], NOW).unreachable, 0, '已超支')
  assert.equal(windowReach(windowAt('24h', 100, 30, inHours(-1)), [day], NOW).unreachable, 0, '即将重置')
  // 其它档缺信息：时长认不出来、没有重置时刻、重置时刻已过 —— 一律跳过
  const unknownDuration = windowAt('1h30m', 30, 0, inHours(1))
  const noReset = windowAt('3h', 5, 0, null)
  const staleReset = windowAt('3h', 5, 0, inHours(-0.1))
  for (const other of [unknownDuration, noReset, staleReset]) {
    assert.equal(windowReach(day, [other, day], NOW).unreachable, 0, `other=${other.duration}/${other.resetAt}`)
  }
})

test('windowReach：窗口用量未知时按上限估算', () => {
  // 3h 档用量未知，但它的上限只有 30 → 2h 里最多也只能花 30
  const three = windowAt('3h', 30, null, inHours(3))
  const day = windowAt('24h', 100, 30, inHours(2))
  const reach = windowReach(day, [three, day], NOW)
  assert.equal(reach.reachable, 30)
  assert.equal(reach.unreachable, 40)
})
