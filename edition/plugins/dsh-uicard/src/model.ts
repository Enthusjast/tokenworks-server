/** Validation and readable Markdown fallback for the public uicard JSON contract. */

export const ICON_NAMES = [
  'chip', 'cpu', 'database', 'image', 'code', 'search', 'shield', 'box', 'users',
  'git-branch', 'file', 'clock', 'arrow-right', 'check', 'alert', 'info',
  'trending-up', 'trending-down', 'calendar', 'table', 'chart', 'star', 'flag',
] as const
export const TONES = ['neutral', 'info', 'success', 'warn', 'danger'] as const
export const DENSITIES = ['compact', 'comfortable'] as const

export type IconName = typeof ICON_NAMES[number]
export type Tone = typeof TONES[number]
export type Density = typeof DENSITIES[number]
export interface Item { t: string; s?: string; icon?: IconName }
export interface Point { t: string; s?: string }
export interface Envelope {
  title?: string
  cap?: string
  tone: Tone
  icon?: IconName
  badge?: string
  density: Density
}
export interface ChartSeries { name: string; data: number[]; tone?: Tone }
export type TableCell = string | number
export interface TimelineEvent { time: string; t: string; s?: string; icon?: IconName; tone: Tone }
export interface MetricItem { label: string; value: TableCell; delta?: string; tone: Tone; icon?: IconName }
export type Card =
  | (Envelope & { type: 'flow-h'; steps: Item[] })
  | (Envelope & { type: 'flow-v'; steps: Item[] })
  | (Envelope & { type: 'tree'; root: { t: string; icon?: IconName }; children: Item[] })
  | (Envelope & { type: 'compare'; left: Column; right: Column })
  | (Envelope & { type: 'kv'; items: { k: string; v: string; s?: string }[] })
  | (Envelope & { type: 'chart'; kind: 'bar' | 'line'; labels: string[]; series: ChartSeries[]; unit?: string })
  | (Envelope & { type: 'table'; headers: string[]; rows: TableCell[][] })
  | (Envelope & { type: 'timeline'; events: TimelineEvent[] })
  | (Envelope & { type: 'metric'; items: MetricItem[] })
  | (Envelope & { type: 'callout'; text: string })
export interface Column { t: string; s?: string; icon?: IconName; points: Point[] }
export interface UicardError { code: 'invalid-json' | 'unknown-type' | 'invalid-schema'; message: string }
export type ParseResult =
  | { ok: true; value: Card }
  | { ok: false; error: UicardError; markdown: string }

const iconSet: ReadonlySet<string> = new Set(ICON_NAMES)
const toneSet: ReadonlySet<string> = new Set(TONES)
const densitySet: ReadonlySet<string> = new Set(DENSITIES)
const types: ReadonlySet<string> = new Set([
  'flow-h', 'flow-v', 'tree', 'compare', 'kv', 'chart', 'table', 'timeline', 'metric', 'callout',
])

function isCardType(value: unknown): value is Card['type'] {
  return typeof value === 'string' && types.has(value)
}

/** Unknown icons degrade locally instead of invalidating an otherwise useful card. */
export function normalizeIcon(value: unknown): IconName | undefined {
  if (value === undefined) return undefined
  return typeof value === 'string' && iconSet.has(value) ? value as IconName : 'box'
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('应为 JSON 对象')
  return value as Record<string, unknown>
}

function text(value: unknown, path: string, allowEmpty = false, maxLength = 200): string {
  if (typeof value !== 'string' || (!allowEmpty && value.trim() === '')) throw new Error(`${path} 应为${allowEmpty ? '' : '非空'}字符串`)
  if (value.length > maxLength) throw new Error(`${path} 长度不能超过 ${maxLength}`)
  return value
}

function optionalText(value: unknown, path: string, maxLength = 500): string | undefined {
  return value === undefined ? undefined : text(value, path, true, maxLength)
}

function semanticTone(value: unknown, path: string): Tone {
  if (value === undefined) return 'neutral'
  if (typeof value !== 'string' || !toneSet.has(value)) throw new Error(`${path} 应为 ${TONES.join(' / ')}`)
  return value as Tone
}

function density(value: unknown): Density {
  if (value === undefined) return 'comfortable'
  if (typeof value !== 'string' || !densitySet.has(value)) throw new Error(`density 应为 ${DENSITIES.join(' / ')}`)
  return value as Density
}

function envelope(raw: Record<string, unknown>): Envelope {
  const title = optionalText(raw.title, 'title', 200)
  const cap = optionalText(raw.cap, 'cap', 500)
  const icon = normalizeIcon(raw.icon)
  const badge = raw.badge === undefined ? undefined : text(raw.badge, 'badge', false, 40)
  return {
    ...(title === undefined ? {} : { title }),
    ...(cap === undefined ? {} : { cap }),
    tone: semanticTone(raw.tone, 'tone'),
    ...(icon === undefined ? {} : { icon }),
    ...(badge === undefined ? {} : { badge }),
    density: density(raw.density),
  }
}

function item(value: unknown, path: string): Item {
  const raw = record(value)
  const t = text(raw.t, `${path}.t`)
  const s = optionalText(raw.s, `${path}.s`)
  const icon = normalizeIcon(raw.icon)
  return { t, ...(s === undefined ? {} : { s }), ...(icon === undefined ? {} : { icon }) }
}

function point(value: unknown, path: string): Point {
  if (typeof value === 'string') return { t: text(value, path) }
  const raw = record(value)
  const t = text(raw.t, `${path}.t`)
  const s = optionalText(raw.s, `${path}.s`)
  return { t, ...(s === undefined ? {} : { s }) }
}

function array(value: unknown, path: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw new Error(`${path} 应包含 ${min}–${max} 项`)
  return value
}

function points(value: unknown, path: string): Point[] {
  return array(value, path, 1, 4).map((entry, index) => point(entry, `${path}[${index}]`))
}

function column(value: unknown, path: string): Column {
  const raw = record(value)
  const t = text(raw.t, `${path}.t`)
  const s = optionalText(raw.s, `${path}.s`)
  const icon = normalizeIcon(raw.icon)
  return {
    t,
    ...(s === undefined ? {} : { s }),
    ...(icon === undefined ? {} : { icon }),
    points: points(raw.points, `${path}.points`),
  }
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${path} 应为有限数值`)
  if (Math.abs(value) > 1e12) throw new Error(`${path} 绝对值不能超过 1e12`)
  return value
}

function tableCell(value: unknown, path: string, allowEmpty = true): TableCell {
  if (typeof value === 'number') return finiteNumber(value, path)
  return text(value, path, allowEmpty, 500)
}

function chart(value: Record<string, unknown>, base: Envelope): Card {
  if (value.kind !== 'bar' && value.kind !== 'line') throw new Error('chart.kind 应为 bar / line')
  const labels = array(value.labels, 'chart.labels', 1, 12).map((entry, index) => text(entry, `labels[${index}]`, false, 80))
  const series = array(value.series, 'chart.series', 1, 4).map((entry, seriesIndex) => {
    const raw = record(entry)
    const path = `series[${seriesIndex}]`
    const tone = raw.tone === undefined ? undefined : semanticTone(raw.tone, `${path}.tone`)
    const data = array(raw.data, `${path}.data`, labels.length, labels.length).map((number, dataIndex) => finiteNumber(number, `${path}.data[${dataIndex}]`))
    return {
      name: text(raw.name, `${path}.name`, false, 80),
      data,
      ...(tone === undefined ? {} : { tone }),
    }
  })
  const unit = optionalText(value.unit, 'chart.unit', 24)
  return { ...base, type: 'chart', kind: value.kind, labels, series, ...(unit === undefined ? {} : { unit }) }
}

function table(value: Record<string, unknown>, base: Envelope): Card {
  const headers = array(value.headers, 'table.headers', 1, 8).map((entry, index) => text(entry, `headers[${index}]`, false, 80))
  const rows = array(value.rows, 'table.rows', 1, 50).map((entry, rowIndex) => {
    return array(entry, `rows[${rowIndex}]`, headers.length, headers.length).map((cell, columnIndex) => tableCell(cell, `rows[${rowIndex}][${columnIndex}]`))
  })
  return { ...base, type: 'table', headers, rows }
}

function timeline(value: Record<string, unknown>, base: Envelope): Card {
  const events = array(value.events, 'timeline.events', 1, 20).map((entry, index) => {
    const raw = record(entry)
    const path = `events[${index}]`
    const s = optionalText(raw.s, `${path}.s`)
    const icon = normalizeIcon(raw.icon)
    return {
      time: text(raw.time, `${path}.time`, false, 80),
      t: text(raw.t, `${path}.t`),
      ...(s === undefined ? {} : { s }),
      ...(icon === undefined ? {} : { icon }),
      tone: semanticTone(raw.tone, `${path}.tone`),
    }
  })
  return { ...base, type: 'timeline', events }
}

function metric(value: Record<string, unknown>, base: Envelope): Card {
  const items = array(value.items, 'metric.items', 1, 8).map((entry, index) => {
    const raw = record(entry)
    const path = `items[${index}]`
    const delta = raw.delta === undefined ? undefined : text(raw.delta, `${path}.delta`, false, 40)
    const icon = normalizeIcon(raw.icon)
    return {
      label: text(raw.label, `${path}.label`, false, 80),
      value: tableCell(raw.value, `${path}.value`, false),
      ...(delta === undefined ? {} : { delta }),
      tone: semanticTone(raw.tone, `${path}.tone`),
      ...(icon === undefined ? {} : { icon }),
    }
  })
  return { ...base, type: 'metric', items }
}

function validate(rawValue: unknown): Card {
  const raw = record(rawValue)
  const type = text(raw.type, 'type')
  if (!isCardType(type)) throw new Error(`未知 type：${type}`)
  const base = envelope(raw)
  if (type === 'flow-h' || type === 'flow-v') {
    const steps = array(raw.steps, 'steps', 1, 6).map((entry, index) => item(entry, `steps[${index}]`))
    return { ...base, type, steps }
  }
  if (type === 'tree') {
    const root = record(raw.root)
    const children = array(raw.children, 'tree.children', 1, 24).map((entry, index) => {
      const child = record(entry)
      if (child.children !== undefined) throw new Error(`children[${index}] 不允许再含 children：tree 严格两层`)
      return item(child, `children[${index}]`)
    })
    const icon = normalizeIcon(root.icon)
    return { ...base, type, root: { t: text(root.t, 'root.t'), ...(icon === undefined ? {} : { icon }) }, children }
  }
  if (type === 'compare') {
    return { ...base, type, left: column(raw.left, 'left'), right: column(raw.right, 'right') }
  }
  if (type === 'kv') {
    if (Array.isArray(raw.items) && raw.items.length === 0) throw new Error('kv.items 不应为空')
    const items = array(raw.items, 'kv.items', 1, 32).map((entry, index) => {
      const row = record(entry)
      const s = optionalText(row.s, `items[${index}].s`)
      return { k: text(row.k, `items[${index}].k`), v: text(row.v, `items[${index}].v`, true), ...(s === undefined ? {} : { s }) }
    })
    return { ...base, type, items }
  }
  if (type === 'chart') return chart(raw, base)
  if (type === 'table') return table(raw, base)
  if (type === 'timeline') return timeline(raw, base)
  if (type === 'metric') return metric(raw, base)
  return { ...base, type, text: text(raw.text, 'callout.text', false, 1000) }
}

// Keep invalid fences cheap as well. In particular, never form an unbounded
// labels × series table after rejecting the chart's dimensions.
const MAX_SOURCE = 262144
const MAX_FALLBACK = 8192
function preview(source: string): string {
  return source.length > MAX_FALLBACK ? source.slice(0, MAX_FALLBACK - 1) + '…' : source
}

function inline(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string'
    ? preview(value).replaceAll('\\', '\\\\').replaceAll('|', '\\|').replaceAll('*', '\\*').replaceAll('`', '\\`').replace(/[\r\n]+/g, ' ')
    : ''
}

function itemLabel(value: unknown): string {
  if (typeof value === 'string') return inline(value)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return ''
  const row = value as Record<string, unknown>
  const title = inline(row.t)
  const subtitle = inline(row.s)
  return subtitle ? `${title}${title ? ' — ' : ''}${subtitle}` : title
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function rows(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  if (value.length > 50) throw new RangeError('fallback row limit')
  return value
}

function gfm(headers: string[], body: string[][]): string {
  return `| ${headers.join(' | ')} |\n| ${headers.map(() => '---').join(' | ')} |\n${body.map(row => `| ${row.join(' | ')} |`).join('\n')}`
}

/** Best-effort GFM projection; it deliberately retains usable rows from invalid input. */
export function fallbackMarkdown(source: string, parsed?: unknown): string {
  if (source.length > MAX_SOURCE) return preview(source)
  try {
    return preview(projectMarkdown(source, parsed))
  } catch {
    return preview(source)
  }
}

function projectMarkdown(source: string, parsed?: unknown): string {
  if (parsed === undefined) return `~~~text\n${source}\n~~~`
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return `~~~json\n${source}\n~~~`
  const raw = parsed as Record<string, unknown>
  if (raw.type === 'flow-h' || raw.type === 'flow-v') {
    const steps = rows(raw.steps)
    return steps.map((step, index) => `${index + 1}. ${itemLabel(step) || '（无效步骤）'}`).join('\n') || '1. （无可用步骤）'
  }
  if (raw.type === 'tree') {
    const root = inline(object(raw.root).t)
    return [`- ${root || '（无效根节点）'}`, ...rows(raw.children).map(child => `  - ${itemLabel(child) || '（无效子节点）'}`)].join('\n')
  }
  if (raw.type === 'compare') {
    const left = object(raw.left)
    const right = object(raw.right)
    const leftPoints = rows(left.points)
    const rightPoints = rows(right.points)
    const count = Math.max(leftPoints.length, rightPoints.length, 1)
    const body = Array.from({ length: count }, (_, index) => [itemLabel(leftPoints[index]), itemLabel(rightPoints[index])])
    return gfm([inline(left.t) || '左列', inline(right.t) || '右列'], body)
  }
  if (raw.type === 'kv') {
    const body = rows(raw.items).map(value => {
      const row = object(value)
      const subtitle = inline(row.s)
      return [inline(row.k), `${inline(row.v)}${subtitle ? ` — ${subtitle}` : ''}`]
    })
    return gfm(['键', '值'], body.length ? body : [['（无可用项）', '']])
  }
  if (raw.type === 'chart') {
    if (rows(raw.labels).length > 12 || rows(raw.series).length > 4) return preview(source)
    const series = rows(raw.series).map(object)
    const unit = inline(raw.unit)
    const headers = [unit ? `标签（${unit}）` : '标签', ...series.map((entry, index) => inline(entry.name) || `序列 ${index + 1}`)]
    const body = rows(raw.labels).map((label, labelIndex) => [inline(label), ...series.map(entry => inline(rows(entry.data)[labelIndex]))])
    return gfm(headers, body.length ? body : [['（无可用数据）', ...series.map(() => '')]])
  }
  if (raw.type === 'table') {
    if (rows(raw.headers).length > 8 || rows(raw.rows).some(row => rows(row).length > 8)) return preview(source)
    const headers = rows(raw.headers).map(inline)
    const body = rows(raw.rows).map(row => rows(row).map(inline))
    return headers.length ? gfm(headers, body) : `~~~json\n${source}\n~~~`
  }
  if (raw.type === 'timeline') {
    return rows(raw.events).map(entry => {
      const event = object(entry)
      return `- ${[inline(event.time), itemLabel(event)].filter(Boolean).join(' — ') || '（无效事件）'}`
    }).join('\n') || '- （无可用事件）'
  }
  if (raw.type === 'metric') {
    const body = rows(raw.items).map(entry => {
      const item = object(entry)
      return [inline(item.label), inline(item.value), inline(item.delta)]
    })
    return gfm(['指标', '值', '变化'], body.length ? body : [['（无可用指标）', '', '']])
  }
  if (raw.type === 'callout') {
    const title = inline(raw.title)
    return `${title ? `> ${title}\n` : ''}> ${inline(raw.text) || '（无可用内容）'}`
  }
  return `~~~json\n${source}\n~~~`
}

/** Parse every fence without throwing; diagnostics stay visible to the renderer. */
export function parseUicard(source: string): ParseResult {
  if (source.length > MAX_SOURCE) {
    return { ok: false, error: { code: 'invalid-schema', message: '围栏过长，仅显示源码开头' }, markdown: preview(source) }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    return {
      ok: false,
      error: { code: 'invalid-json', message: `JSON 解析失败：${error instanceof Error ? error.message.slice(0, 200) : '输入无效'}` },
      markdown: fallbackMarkdown(source),
    }
  }
  const type = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>).type : undefined
  if (typeof type !== 'string' || !isCardType(type)) {
    return {
      ok: false,
      error: { code: 'unknown-type', message: `未知 type：${typeof type === 'string' ? type.slice(0, 80) : '应为字符串'}` },
      markdown: fallbackMarkdown(source, parsed),
    }
  }
  try {
    return { ok: true, value: validate(parsed) }
  } catch (error) {
    return {
      ok: false,
      error: { code: 'invalid-schema', message: error instanceof Error ? error.message : String(error) },
      markdown: fallbackMarkdown(source, parsed),
    }
  }
}
