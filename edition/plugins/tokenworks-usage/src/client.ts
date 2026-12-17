// 通过 bootstrap 的 accountMenuEntries 注册折叠条目，从 tokenworksUsage 读取用量。

import { createElement, useCallback, useEffect, useRef, useState } from 'react'
import { Button, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives'
import remoteClient from '../lib/typert.remote-client.js'
import { bindingWindow, durationKey, windowReach } from '../lib/upstream.js'

export const inject = ['remote']

/** 测试使用产物内联的 wire codec 校验宿主快照。 */
export const wire = remoteClient

const h = createElement

// ── 文案与格式 ────────────────────────────────────────────────────────

/** 与 bootstrap 的菜单一致：跟随 <html lang>。 */
const uiZh = () => String(document.documentElement.lang || navigator.language || 'zh').toLowerCase().startsWith('zh')

const TEXT = {
  zh: {
    title: '剩余用量', loading: '正在获取…', failed: '获取失败', connected: '已连接', blocked: 'API Key 已停用',
    noWindows: '平台没有返回预算窗口', unavailable: '暂时无法连接学校服务',
    limit: '上限', resetSoon: '即将重置', reset: '重置时间', resetIn: '{time}后重置',
    spent: '超出', limits: '限额', rpm: 'RPM', parallel: '并发', tpm: 'TPM',
    unprovided: '未提供', unprovidedHint: '平台暂未提供这档的已用金额（同步中或待更新）', syncing: '同步中',
    fetchedAt: '更新于', neverFetched: '尚无数据',
    snapshotNote: '金额为平台用量快照（约一分钟同步一次），不是实时计费',
    binding: '当前剩余金额最少的档位', keyScope: 'API Key', accountScope: '账户',
    deadTitle: '重置前最多可用 {reachable}{by}；其余 {unreachable} 重置时作废', deadBy: '（受 {duration} 档限制）',
    resetQuota: '重置今日额度', resetLeft: '本周还剩 {count} 次', resetConfirm: '确认后今日额度恢复，本周还能再重置 {count} 次。',
    resetSoonHint: '额度将在 {time}后自动刷新，可以先等一等。', resetNext: '{time} 起可再次重置',
    confirm: '确认重置', cancel: '取消', resetting: '正在重置…',
  },
  en: {
    title: 'Remaining quota', loading: 'Loading…', failed: 'Failed', connected: 'Connected', blocked: 'API key disabled',
    noWindows: 'The platform returned no budget windows', unavailable: 'Campus service is unavailable',
    limit: 'limit', resetSoon: 'resetting soon', reset: 'Resets at', resetIn: 'resets in {time}',
    spent: 'Over', limits: 'Limits', rpm: 'RPM', parallel: 'parallel', tpm: 'TPM',
    unprovided: 'not provided', unprovidedHint: 'The platform has not reported spend for this tier yet (syncing or awaiting update)', syncing: 'Syncing',
    fetchedAt: 'Updated', neverFetched: 'No data yet',
    snapshotNote: 'Amounts are the platform usage snapshot (synced about once a minute), not real-time billing',
    binding: 'Tier with the least remaining quota', keyScope: 'API key', accountScope: 'account',
    deadTitle: 'Up to {reachable} usable before reset{by}; the other {unreachable} expires at reset', deadBy: ' (capped by the {duration} tier)',
    resetQuota: 'Reset today\'s quota', resetLeft: '{count} left this week', resetConfirm: 'Confirm to restore today\'s quota. {count} more left this week afterwards.',
    resetSoonHint: 'Your quota refreshes automatically in {time}; you may want to wait.', resetNext: 'Available again from {time}',
    confirm: 'Reset', cancel: 'Cancel', resetting: 'Resetting…',
  },
}
const text = () => TEXT[uiZh() ? 'zh' : 'en']

function unwrap(result: any): any {
  if (result?.ok === true) return result.value
  const message = result?.error?.message ?? result?.error ?? text().unavailable
  throw new Error(typeof message === 'string' ? message : text().unavailable)
}

function formatReset(iso: string | null): string | null {
  if (iso === null) return null
  const at = new Date(iso).getTime()
  if (!Number.isFinite(at)) return null
  const ms = at - Date.now()
  if (ms <= 0) return text().resetSoon
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) {
    const rest = minutes % 60
    return rest > 0 ? `${hours}h${rest}m` : `${hours}h`
  }
  return `${Math.floor(hours / 24)}d`
}

/** The absolute time answers "does it reset at midnight?" without arithmetic. */
function formatResetClock(iso: string): string {
  const at = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * 只显示数字，不带货币符号：平台用量接口没有声明货币单位（同一个数值在网关报错里写成 `$`，
 * 面板原来写死的 `¥` 是客户端自己加的），在单位明确之前不替平台声明货币。
 */
function formatAmount(value: number): string {
  return value.toFixed(2)
}

/** 负余额显示为「超出 X/Y」。 */
function remainingText(remaining: number, limit: number): string {
  const prefix = remaining < 0 ? `${text().spent} ` : ''
  return `${prefix}${formatAmount(Math.abs(remaining))} / ${formatAmount(limit)}`
}

function limitText(limit: any): string {
  if (limit?.unlimited === true) return '∞'
  if (limit?.known === true && typeof limit.value === 'number') return String(limit.value)
  return '—'
}

function formatFetchedAt(iso: string | null): string | null {
  if (iso === null) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 已用 75% 起显示提醒色，90% 起显示告警色。 */
function usageColor(percent: number): string {
  if (percent >= 90) return 'var(--dsw-alias-state-error-primary)'
  if (percent >= 75) return 'var(--dsw-alias-state-warn-primary)'
  return 'var(--dsw-alias-brand-primary)'
}

/** 重置前受其他窗口限制的额度，以斜纹标记。 */
const DEAD_COLOR = 'var(--dsw-alias-state-error-primary)'
const DEAD_STRIPES = `repeating-linear-gradient(45deg, ${DEAD_COLOR} 0 2px, transparent 2px 4px)`
const DEAD_MIN_AMOUNT = 0.01

function deadReach(item: any, windows: any[], now: number) {
  const reach = item.usedKnown === true ? windowReach(item, windows, now) : null
  return reach !== null && reach.unreachable >= DEAD_MIN_AMOUNT ? reach : null
}

/** 按各语言的模板替换占位符。 */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in values ? values[key] : match))
}

export function deadTitle(reach: any): string {
  const by = reach.limitedBy
  return fill(text().deadTitle, {
    reachable: formatAmount(reach.reachable),
    unreachable: formatAmount(reach.unreachable),
    by: by === null ? '' : fill(text().deadBy, { duration: by.duration }),
  })
}

/** 同档分列时标注 Key 或账户口径。 */
function duplicatedKeys(windows: any[]): Set<string> {
  const counts = new Map<string, number>()
  for (const item of windows) {
    const key = durationKey(item.duration)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return new Set([...counts].filter(([, count]) => count > 1).map(([key]) => key))
}

// ── 折叠条目 ──────────────────────────────────────────────────────────

/** 收起时的一行摘要：约束档（剩余最少的一档）的剩余。 */
export function summaryText(view: any): string {
  if (view.state === 'error' && (view.windows?.length ?? 0) === 0) return text().failed
  if (view.blocked === true) return text().blocked
  const windows = Array.isArray(view.windows) ? view.windows : []
  if (windows.length === 0) {
    if (typeof view.notice === 'string') return text().syncing
    return view.state === 'ok' ? text().connected : text().loading
  }
  // 同档可能分列，直接从各行的剩余金额确定约束档。
  const binding = bindingWindow(windows) ?? windows[0]
  if (binding.usedKnown !== true || typeof binding.remaining !== 'number') return `${binding.duration} ${text().limit} ${formatAmount(binding.limit)}`
  const prefix = binding.remaining < 0 ? `${text().spent} ` : ''
  return `${binding.duration} ${prefix}${formatAmount(Math.abs(binding.remaining))}`
}

/** 每档显示剩余金额、进度条和重置倒计时，受限部分用斜纹标记。 */
function windowRow(item: any, windows: any[], index: number, options: { binding: boolean; distinguish: boolean }) {
  const used = item.usedKnown === true
  const percent = used ? Math.max(0, Math.min(100, item.usedPercent ?? 0)) : 0
  const remaining = used && typeof item.remaining === 'number' ? item.remaining : null
  const resetText = typeof item.resetAt === 'string' ? formatReset(item.resetAt) : null
  const remainingPercent = Math.max(0, 100 - percent)
  const reach = deadReach(item, windows, Date.now())
  const deadPercent = reach === null ? 0 : Math.min(remainingPercent, (reach.unreachable / item.limit) * 100)
  const label = options.distinguish
    ? `${item.duration} · ${item.scope === 'user' ? text().accountScope : text().keyScope}`
    : item.duration
  const amountText = remaining === null ? `${formatAmount(item.limit)} ${text().limit}` : remainingText(remaining, item.limit)
  return h(
    'div',
    { key: `w-${item.duration}-${item.scope}-${index}`, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, lineHeight: '18px' } },
      h('span', {
        title: options.binding ? text().binding : undefined,
        style: {
          whiteSpace: 'nowrap', minWidth: 24,
          color: options.binding ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)',
          fontWeight: options.binding ? 600 : 'inherit',
        },
      }, label),
      used
        ? h(
            'span',
            {
              role: 'img',
              'aria-label': `${label} ${amountText}`,
              title: reach === null ? undefined : deadTitle(reach),
              style: {
                display: 'flex', flex: 1, minWidth: 0, height: 6, borderRadius: 3,
                background: 'var(--dsw-alias-bg-skeleton)', overflow: 'hidden',
              },
            },
            [
              h('span', {
                key: 'left',
                style: {
                  display: 'block', flex: 'none', width: `${remainingPercent - deadPercent}%`, height: '100%',
                  borderRadius: deadPercent > 0 ? '3px 0 0 3px' : 3, background: usageColor(percent),
                },
              }),
              deadPercent > 0
                ? h('span', { key: 'dead', style: { display: 'block', flex: 'none', width: `${deadPercent}%`, height: '100%', background: DEAD_STRIPES } })
                : null,
            ],
          )
        : h('span', {
            title: text().unprovidedHint,
            style: { flex: 1, color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '18px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
          }, text().unprovided),
    ),
    h(
      'div',
      { style: { display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12, lineHeight: '18px' } },
      h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, amountText),
      h('span', { style: { flex: 1 } }),
      resetText !== null
        ? h('span', { title: `${text().reset}: ${formatResetClock(item.resetAt as string)}`, style: { color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' } },
          resetText === text().resetSoon ? resetText : fill(text().resetIn, { time: resetText }))
        : null,
    ),
  )
}

// ── 重置今日额度 ──────────────────────────────────────────────────────

/** 离自动刷新不到这么久时提示用户先等等，免得浪费一次重置。 */
const RESET_SOON_MS = 60 * 60_000

export function resetSection(reset: any, ui: { confirming: boolean; resetting: boolean; message: string | null; ask: () => void; cancel: () => void; confirm: () => void }) {
  if (reset?.visible !== true) return null
  const lines: any[] = []
  const left = typeof reset.remainingWeek === 'number' ? fill(text().resetLeft, { count: String(reset.remainingWeek) }) : null
  if (reset.available === true && ui.confirming) {
    const soon = typeof reset.windowResetAt === 'string' ? new Date(reset.windowResetAt).getTime() - Date.now() : Infinity
    lines.push(h('div', { key: 'ask', style: { fontSize: 12, lineHeight: '18px' } },
      fill(text().resetConfirm, { count: String(Math.max((reset.remainingWeek ?? 1) - 1, 0)) })))
    if (soon > 0 && soon < RESET_SOON_MS) {
      lines.push(h('div', { key: 'soon', style: { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-warn-label)' } },
        fill(text().resetSoonHint, { time: formatReset(reset.windowResetAt) ?? '' })))
    }
    lines.push(h('div', { key: 'actions', style: { display: 'flex', gap: 8 } },
      h(Button, { type: 'button', variant: 'primary', size: 'sm', disabled: ui.resetting, onClick: ui.confirm },
        ui.resetting ? text().resetting : text().confirm),
      h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: ui.resetting, onClick: ui.cancel }, text().cancel)))
  } else if (reset.available === true) {
    lines.push(h('div', { key: 'btn', style: { display: 'flex', alignItems: 'center', gap: 8 } },
      h(Button, { type: 'button', variant: 'primary', size: 'sm', onClick: ui.ask }, text().resetQuota),
      left !== null ? h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '18px' } }, left) : null))
  } else {
    const next = typeof reset.nextAvailableAt === 'string' ? fill(text().resetNext, { time: formatResetClock(reset.nextAvailableAt) }) : null
    lines.push(h('div', { key: 'why', style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '18px' } },
      [text().resetQuota, reset.message, next ?? left].filter(Boolean).join(' · ')))
  }
  // 结果放在按钮下方，出现时不挪动按钮。
  if (ui.message !== null) {
    lines.push(h('div', { key: 'msg', role: 'status', style: { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' } }, ui.message))
  }
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, ...lines)
}

/** 展开后的详情；导出供测试核对金额格式与口径说明。 */
export function details(view: any, reset: any = null, resetUi: any = null) {
  const windows = Array.isArray(view?.windows) ? view.windows : []
  const limits = view?.limits ?? {}
  const alias = typeof view?.alias === 'string' && view.alias !== '' ? view.alias : null
  const fetched = formatFetchedAt(view?.fetchedAt ?? null)
  const duplicated = duplicatedKeys(windows)
  // 按行对象确定高亮，支持同档分列。
  const binding = bindingWindow(windows)
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 10, padding: '2px 10px 8px 34px' } },
    view?.error !== null && view?.error !== undefined
      ? h('div', { style: { color: 'var(--dsw-alias-state-warn-label)', fontSize: 12, lineHeight: '18px' } }, view.error)
      : null,
    typeof view?.notice === 'string'
      ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' } }, view.notice)
      : null,
    windows.length === 0 && view?.error === null && typeof view?.notice !== 'string'
      ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' } }, text().noWindows)
      : null,
    ...windows.map((item: any, index: number) =>
      windowRow(item, windows, index, {
        binding: item === binding,
        distinguish: duplicated.has(durationKey(item.duration)),
      })),
    resetUi !== null ? resetSection(reset, resetUi) : null,
    h('div', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '18px' } },
      h('div', null, `${text().limits} ${text().rpm} ${limitText(limits.rpm)} · ${text().parallel} ${limitText(limits.parallel)} · ${text().tpm} ${limitText(limits.tpm)}`),
      alias !== null ? h('div', { title: `API Key ${alias}`, style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `API Key ${alias}`) : null,
      h('div', { style: { whiteSpace: 'nowrap' } },
        fetched !== null ? `${text().fetchedAt} ${fetched}` : text().neverFetched),
      // 数字的来源必须写明：平台快照约每分钟同步一次，网关拒请求用的是实时计数，两者可以不一致。
      h('div', null, text().snapshotNote)),
  )
}

/** 账户菜单中的用量摘要和展开详情。 */
export function UsageEntry(props: any) {
  const usageRef = props?.usageRef
  const language = uiZh() ? 'zh' : 'en'
  const [view, setView] = useState<any>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reset, setReset] = useState<any>(null)
  const [confirming, setConfirming] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [resetMessage, setResetMessage] = useState<string | null>(null)
  const requestId = useRef(0)

  const load = useCallback(
    async () => {
      const remote = usageRef?.current
      if (remote === null || remote === undefined) return
      const id = ++requestId.current
      setBusy(true)
      try {
        const request = JSON.stringify({ language })
        const [next, status] = await Promise.all([
          remote.snapshot(request).then(unwrap),
          // 重置状态查不到时不显示按钮，不影响用量
          typeof remote.resetStatus === 'function' ? remote.resetStatus(request).then(unwrap).catch(() => null) : null,
        ])
        if (requestId.current === id) {
          setView(next)
          setReset(status)
        }
      } catch (error) {
        if (requestId.current === id) setView({ ready: true, state: 'error', error: error instanceof Error ? error.message : String(error), notice: null, windows: [], limits: {}, fetchedAt: null })
      } finally {
        if (requestId.current === id) setBusy(false)
      }
    },
    [usageRef, language],
  )

  // 弹窗打开时读取一次快照，登录配置变化时重新读取。保持打开不再定时刷新：
  // 平台快照约每 60 秒才更新，定时刷新只会增加学校服务器的请求。
  useEffect(() => {
    const unsubscribe = usageRef?.subscribe(() => {
      setView(null)
      void load()
    })
    void load()
    return () => {
      requestId.current += 1
      unsubscribe?.()
    }
  }, [load, usageRef])

  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next) void load()
  }

  const resetUi = {
    confirming,
    resetting,
    message: resetMessage,
    ask: () => { setResetMessage(null); setConfirming(true) },
    cancel: () => setConfirming(false),
    confirm: async () => {
      const remote = usageRef?.current
      if (remote === null || remote === undefined || resetting) return
      setResetting(true)
      try {
        const outcome = unwrap(await remote.resetQuota(JSON.stringify({ language })))
        setResetMessage(outcome.message)
        setReset(outcome.status)
      } catch (error) {
        setResetMessage(error instanceof Error ? error.message : String(error))
      } finally {
        setResetting(false)
        setConfirming(false)
      }
      void load()
    },
  }

  if (view !== null && view.ready !== true) return null

  const summary = view === null ? text().loading : summaryText(view)
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column' } },
    // 账户菜单是 DSH Menu：这一行用 MenuItemButton，选中只展开详情，不收起菜单。
    h(
      MenuItemButton as any,
      {
        icon: h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true },
          h('path', { d: 'M4 19V10M10 19V5M16 19v-6M21 19H3' })),
        onSelect: toggle,
      },
      h('span', { style: { display: 'flex', alignItems: 'center', gap: 8, width: '100%', minWidth: 0 } },
        h('span', { style: { flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
          view?.error !== null && view?.error !== undefined && (view?.windows?.length ?? 0) === 0 ? text().failed : text().title),
        h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } },
          busy ? text().loading : summary),
        h('span', { 'aria-hidden': true, style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 10, flex: 'none' } }, open ? '▾' : '▸')),
    ),
    open && view !== null ? details(view, reset, resetUi) : null,
  )
}

// ── 装配 ──────────────────────────────────────────────────────────────

export async function apply(ctx: any): Promise<void> {
  const disposeRemote = await ctx.remote.$mount(remoteClient)
  ctx.effect(() => disposeRemote, 'tokenworks-usage: remote descriptors')

  ctx.inject(['remote.tokenworksUsage', 'accountMenuEntries'], (scope: any) => {
    const listeners = new Set<() => void>()
    const changed = () => { for (const listener of listeners) listener() }
    const usageRef = {
      current: scope.remote.tokenworksUsage,
      subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener) },
    }
    scope.effect(() => scope.remote.$on('llm/adapters-updated', changed), 'tokenworks-usage: gateway changes')
    scope.effect(() => scope.remote.$on('credentials/reference-updated', changed), 'tokenworks-usage: account changes')
    scope.on('connection/reset', changed)
    const unregister = scope.accountMenuEntries.register({
      id: 'tokenworks-usage',
      Component: () => h(UsageEntry, { usageRef }),
    })
    return () => {
      unregister()
      usageRef.current = null
    }
  })
}
