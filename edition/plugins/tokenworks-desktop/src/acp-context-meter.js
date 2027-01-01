import { createElement as h, useId } from 'react'
import { estimateContext, formatTokens, parts } from './acp-context-model.js'

const NS = 'tokenworks.acpContext'
const messages = {
  zh: { used: '上下文已用（估算）', system: '系统提示词', tools: '工具定义', message: '对话消息',
    note: '本地估算，外部模型的实际占用可能不同。' },
  en: { used: 'Context used (estimate)', system: 'System prompt', tools: 'Tool definitions', message: 'Messages',
    note: 'Estimated from local context. Actual usage by the external model may differ.' },
}
const row = { display: 'flex', alignItems: 'center', gap: 6, lineHeight: '22px' }
const trigger = {
  ...row, display: 'inline-flex', flex: 'none', padding: '0 8px', border: 0, borderRadius: 'var(--dsw-radius-sm)',
  background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', fontFamily: 'inherit', fontSize: 12,
  cursor: 'pointer', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
}
const panel = {
  position: 'fixed', positionArea: 'none', inset: 'auto', margin: 0, boxSizing: 'border-box', width: 'min(264px, 100vw - 24px)',
  left: 'clamp(12px, anchor(left), 100vw - 276px)', bottom: 'calc(anchor(top) + 8px)',
  maxHeight: 'calc(100dvh - 24px)', overflow: 'auto', padding: 12, border: 0, borderRadius: 'var(--dsw-radius-lg)',
  background: 'var(--dsw-specific-menu)', backdropFilter: 'var(--dsw-menu-backdrop-filter)',
  boxShadow: 'var(--dsw-elevation-prominent)', color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'normal',
}
const color = key => 'var(--dsw-alias-chart-' + (key === 'message' ? 'messages' : key) + ')'

function AcpContextMeter({ sessionId, useProjection, t }) {
  const id = useId()
  const anchorName = '--tw-acp-' + id.replace(/[^a-zA-Z0-9_-]/g, '')
  const selection = useProjection('modelSelection')
  const pressure = useProjection('contextPressure')
  const breakdown = useProjection('contextBreakdown')
  const estimate = estimateContext(selection, pressure, breakdown)
  if (!estimate) return null
  const { used, capacity, counts, ratio, percent } = estimate
  const label = t('used') + ' ' + percent
  // 原生 popover 以按钮为锚点，在顶层绘制，支持点外部和 Esc 关闭。
  return h('span', { key: sessionId, style: { display: 'inline-flex', flex: 'none' } },
    h('button', { type: 'button', popoverTarget: id, style: { ...trigger, anchorName }, 'aria-label': label, 'aria-haspopup': 'dialog', title: label },
      h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', strokeWidth: 2, 'aria-hidden': true },
        h('circle', { cx: 7, cy: 7, r: 5.5, stroke: 'var(--dsw-alias-border-l3)' }),
        h('circle', { cx: 7, cy: 7, r: 5.5, stroke: 'currentColor', pathLength: 100,
          strokeDasharray: ratio * 100 + ' 100', strokeLinecap: 'round', transform: 'rotate(-90 7 7)' })),
      percent.startsWith('<') ? percent : '≈' + percent),
    h('div', { popover: 'auto', id, role: 'dialog', 'aria-label': t('used'), style: { ...panel, positionAnchor: anchorName } },
      h('div', { style: row }, t('used'), h('strong', null, percent),
        h('span', { style: { marginLeft: 'auto' } }, '~' + formatTokens(used) + ' / ' + formatTokens(capacity))),
      h('div', { style: { display: 'flex', height: 4, background: 'var(--dsw-alias-border-l3)', margin: '9px 0', borderRadius: 3, overflow: 'hidden' } },
        parts.map((key, i) => h('span', { key, style: { width: ratio * counts[i] / used * 100 + '%', background: color(key) } }))),
      parts.map((key, i) => h('div', { key, style: row },
        h('span', { style: { width: 8, height: 8, borderRadius: 2, background: color(key) } }), t(key),
        h('span', { style: { marginLeft: 'auto' } }, '~' + formatTokens(counts[i])))),
      h('div', { style: { marginTop: 6, fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)' } }, t('note'))))
}

export function registerAcpContextMeter(ctx) {
  ctx.effect(() => ctx.locale.register(NS, messages))
  const name = 'conversation.composer.dock'
  ctx.slots.inject(name, () => ctx.slots.register({
    name, id: 'tokenworks-acp-context', order: 100, locale: NS, inject: () => ({}),
  }, AcpContextMeter))
}
