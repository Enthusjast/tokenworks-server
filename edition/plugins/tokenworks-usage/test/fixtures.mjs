// ai-bootstrap GET /usage 的响应样例（平台 /users/{staff_id}/usage 的白名单子集）。

export const window = (duration, limit, spend, resetAt, over = {}) => ({
  budget_duration: duration,
  max_budget: limit,
  current_spend: spend,
  remaining_budget: spend === null ? null : limit - spend,
  reset_at: resetAt,
  resets_in_seconds: 3600,
  status: 'ok',
  limit_status: 'limited',
  ...over,
})

/** 3h / 12h 两档 Key 窗口，24h 用户共享账户。 */
export function usagePayload(over = {}) {
  const { key: keyOver = {}, ...rest } = over
  return {
    status: 'ok',
    as_of: '2026-10-04T10:00:05+08:00',
    data_updated_at: '2026-10-04T10:00:00+08:00',
    age_seconds: 5,
    freshness: 'fresh',
    key: {
      name: 'ustc-test',
      status: 'active',
      usage_status: 'ok',
      error_code: null,
      data_updated_at: '2026-10-04T10:00:00+08:00',
      freshness: 'fresh',
      key_spend: { spend: 26.1, budget_duration: '24h', reset_at: null, status: 'ok' },
      budget_windows: [
        window('3h', 30, 0.3907, '2026-10-04T12:00:00+08:00'),
        window('12h', 70, 0.3907, '2026-10-04T21:00:00+08:00'),
      ],
      rate_limits: { rpm_limit: 20, tpm_limit: null, max_parallel_requests: 20, unknown_fields: [] },
      ...keyOver,
    },
    account: {
      scope: 'user', shared: true, spend: 0.390654, max_budget: 100, remaining_budget: 99.609346,
      budget_duration: '24h', reset_at: '2026-10-04T16:00:00Z', status: 'ok', limit_status: 'limited',
    },
    ...rest,
  }
}
