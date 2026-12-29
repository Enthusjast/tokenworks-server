import type { ReactNode } from 'react'
import type { Card, ChartSeries, Column, IconName, Item, MetricItem, Point, Tone } from '../model.ts'
import { normalizeIcon, parseUicard } from '../model.ts'

export interface UicardFenceProps {
  code: string
  streaming: boolean
  children?: ReactNode
}

function Icon({ name }: { name?: IconName | undefined }): ReactNode {
  const resolved = normalizeIcon(name) ?? 'box'
  const shapes: Record<IconName, ReactNode> = {
    chip: <><rect x="5" y="5" width="14" height="14" rx="2" /><path d="M9 1v4m6-4v4M9 19v4m6-4v4M1 9h4m-4 6h4m14-6h4m-4 6h4" /></>,
    cpu: <><rect x="6" y="6" width="12" height="12" rx="2" /><rect x="9" y="9" width="6" height="6" /><path d="M9 1v5m6-5v5M9 18v5m6-5v5M1 9h5m-5 6h5m12-6h5m-5 6h5" /></>,
    database: <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5m-16 7v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7" /></>,
    image: <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m3 17 5-5 4 4 3-3 6 6" /></>,
    code: <path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 20" />,
    search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></>,
    shield: <path d="M12 2 4 5v6c0 5 3.4 9.2 8 11 4.6-1.8 8-6 8-11V5l-8-3Zm-4 10 2.5 2.5L16 9" />,
    box: <><path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 7 9 5 9-5v10l-9 5-9-5V7Zm9 5v10" /></>,
    users: <><circle cx="9" cy="8" r="4" /><path d="M2 22v-3c0-4 3-7 7-7s7 3 7 7v3m1-17c3 0 5 2 5 5s-2 5-5 5m1 2c2 1 4 3 4 6" /></>,
    'git-branch': <><circle cx="6" cy="4" r="2" /><circle cx="18" cy="6" r="2" /><circle cx="6" cy="20" r="2" /><path d="M6 6v12m0-8c0-3 3-4 6-4h4M18 8v3c0 3-3 4-6 4H6" /></>,
    file: <><path d="M5 2h9l5 5v15H5V2Z" /><path d="M14 2v6h5M8 13h8m-8 4h6" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 6v6l4 2" /></>,
    'arrow-right': <path d="M3 12h17m-6-6 6 6-6 6" />,
    check: <path d="m4 12 5 5L20 6" />,
    alert: <><path d="M12 3 2 21h20L12 3Z" /><path d="M12 9v5m0 3v.1" /></>,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6m0-10v.1" /></>,
    'trending-up': <path d="m3 17 6-6 4 4 8-9m-6 0h6v6" />,
    'trending-down': <path d="m3 7 6 6 4-4 8 9m-6 0h6v-6" />,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 2v6m10-6v6M3 10h18" /></>,
    table: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M9 4v16m6-16v16" /></>,
    chart: <><path d="M4 20V10m6 10V4m6 16v-7m5 7H2" /></>,
    star: <path d="m12 2 3 6 7 .9-5 4.8 1.3 7-6.3-3.4-6.3 3.4 1.3-7-5-4.8L9 8l3-6Z" />,
    flag: <><path d="M5 22V3m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0" /></>,
  }
  return <svg className="ustc-uicard__icon" data-icon={resolved} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{shapes[resolved]}</svg>
}

function Badge({ children, tone = 'neutral' }: { children: string; tone?: Tone }): ReactNode {
  return <span className={`ustc-uicard__badge ustc-uicard__badge--${tone}`} data-tone={tone}>{children}</span>
}

function Header({ card }: { card: Card }): ReactNode {
  if (card.title === undefined && card.cap === undefined && card.icon === undefined && card.badge === undefined) return null
  return <header className="ustc-uicard__header">
    <div className="ustc-uicard__heading">
      {card.type !== 'callout' && card.icon !== undefined && <Icon name={card.icon} />}
      <div className="ustc-uicard__heading-text">
        {card.title !== undefined && <h3 className="ustc-uicard__title">{card.title}</h3>}
        {card.cap !== undefined && <p className="ustc-uicard__cap">{card.cap}</p>}
      </div>
    </div>
    {card.badge !== undefined && <Badge tone={card.tone}>{card.badge}</Badge>}
  </header>
}

function ItemBody({ value }: { value: Item | Point }): ReactNode {
  return <><span className="ustc-uicard__text">{value.t}</span>{value.s !== undefined && <span className="ustc-uicard__sub">{value.s}</span>}</>
}

function Flow({ card }: { card: Extract<Card, { type: 'flow-h' | 'flow-v' }> }): ReactNode {
  return <ol className={`ustc-uicard__steps ustc-uicard__steps--${card.type === 'flow-h' ? 'horizontal' : 'vertical'}`}>
    {card.steps.map((step, index) => <li className="ustc-uicard__step" key={`${index}-${step.t}`}>
      <span className="ustc-uicard__step-top"><Icon name={step.icon} /><span className="ustc-uicard__index">{index + 1}</span></span>
      <ItemBody value={step} />
    </li>)}
  </ol>
}

function Tree({ card }: { card: Extract<Card, { type: 'tree' }> }): ReactNode {
  return <div className="ustc-uicard__tree">
    <div className="ustc-uicard__tree-root"><Icon name={card.root.icon} /><span className="ustc-uicard__text">{card.root.t}</span></div>
    <ul className="ustc-uicard__tree-children">{card.children.map((child, index) => <li key={`${index}-${child.t}`}>
      <Icon name={child.icon} /><ItemBody value={child} />
    </li>)}</ul>
  </div>
}

function CompareColumn({ value, side }: { value: Column; side: 'left' | 'right' }): ReactNode {
  return <section className={`ustc-uicard__column ustc-uicard__column--${side}`} aria-label={value.t}>
    <div className="ustc-uicard__column-title"><Icon name={value.icon} /><ItemBody value={value} /></div>
    <ul className="ustc-uicard__points">{value.points.map((point, index) => <li key={`${index}-${point.t}`}><ItemBody value={point} /></li>)}</ul>
  </section>
}

function Compare({ card }: { card: Extract<Card, { type: 'compare' }> }): ReactNode {
  return <div className="ustc-uicard__compare"><CompareColumn value={card.left} side="left" /><CompareColumn value={card.right} side="right" /></div>
}

function KeyValues({ card }: { card: Extract<Card, { type: 'kv' }> }): ReactNode {
  return <dl className="ustc-uicard__kv">{card.items.map((row, index) => <div className="ustc-uicard__kv-row" key={`${index}-${row.k}`}>
    <dt>{row.k}</dt><dd><span>{row.v}</span>{row.s !== undefined && <span className="ustc-uicard__sub">{row.s}</span>}</dd>
  </div>)}</dl>
}

const SERIES_TONES: Tone[] = ['info', 'success', 'warn', 'danger']

function seriesTone(series: ChartSeries, index: number): Tone {
  return series.tone ?? SERIES_TONES[index % SERIES_TONES.length] ?? 'neutral'
}

function shortLabel(value: string): string {
  const characters = Array.from(value)
  return characters.length > 10 ? `${characters.slice(0, 9).join('')}…` : value
}

function formatNumber(value: number): string {
  return String(Number(value.toPrecision(5)))
}

function Chart({ card }: { card: Extract<Card, { type: 'chart' }> }): ReactNode {
  const width = 640
  const height = 270
  const left = 52
  const top = 18
  const plotWidth = 568
  const plotHeight = 196
  const values = card.series.flatMap(series => series.data)
  const maximum = Math.max(...values, 0)
  const minimum = Math.min(...values, 0)
  const range = maximum - minimum || 1
  const yFor = (value: number) => top + ((maximum - value) / range) * plotHeight
  const xFor = (index: number) => left + ((index + 0.5) / card.labels.length) * plotWidth
  const zeroY = yFor(0)
  const groupWidth = plotWidth / card.labels.length
  const barGroupWidth = groupWidth * 0.72
  const barWidth = barGroupWidth / card.series.length
  return <figure className="ustc-uicard__chart">
    {card.series.length > 1 && <div className="ustc-uicard__legend">{card.series.map((series, index) => <span className={`ustc-uicard__series--${seriesTone(series, index)}`} key={`${index}-${series.name}`}><i aria-hidden="true" />{series.name}</span>)}</div>}
    <svg className="ustc-uicard__chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={card.title ?? '数据图表'}>
      <title>{card.title ?? '数据图表'}</title>
      {Array.from({ length: 5 }, (_, tick) => {
        const y = top + (tick / 4) * plotHeight
        const value = maximum - (tick / 4) * range
        return <g className="ustc-uicard__grid" key={tick}><line x1={left} x2={left + plotWidth} y1={y} y2={y} /><text x={left - 8} y={y + 3} textAnchor="end">{formatNumber(value)}</text></g>
      })}
      {card.kind === 'bar' && <line className="ustc-uicard__axis" x1={left} x2={left + plotWidth} y1={zeroY} y2={zeroY} />}
      {card.labels.map((label, index) => <text className="ustc-uicard__chart-label" key={`${index}-${label}`} x={xFor(index)} y={top + plotHeight + 25} textAnchor="middle"><title>{label}</title>{shortLabel(label)}</text>)}
      {card.series.map((series, seriesIndex) => {
        const tone = seriesTone(series, seriesIndex)
        if (card.kind === 'line') {
          const points = series.data.map((value, index) => ({ x: xFor(index), y: yFor(value) }))
          const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`).join(' ')
          return <g className={`ustc-uicard__chart-series ustc-uicard__series--${tone}`} data-series={series.name} key={`${seriesIndex}-${series.name}`}>
            <path className="ustc-uicard__line" d={path} />
            {points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r="3" fill="currentColor" />)}
          </g>
        }
        return <g className={`ustc-uicard__chart-series ustc-uicard__series--${tone}`} data-series={series.name} key={`${seriesIndex}-${series.name}`}>{series.data.map((value, index) => {
          const x = left + index * groupWidth + (groupWidth - barGroupWidth) / 2 + seriesIndex * barWidth
          const y = yFor(value)
          return <rect key={index} x={x} y={Math.min(y, zeroY)} width={Math.max(1, barWidth - 2)} height={Math.max(1, Math.abs(zeroY - y))} rx="2" fill="currentColor"><title>{`${card.labels[index] ?? ''} · ${series.name}: ${value}${card.unit ?? ''}`}</title></rect>
        })}</g>
      })}
    </svg>
    {card.unit !== undefined && <figcaption className="ustc-uicard__chart-cap">单位：{card.unit}</figcaption>}
  </figure>
}

function DataTable({ card }: { card: Extract<Card, { type: 'table' }> }): ReactNode {
  return <div className="ustc-uicard__table-scroll" role="region" aria-label={card.title ?? '数据表'} tabIndex={0}>
    <table className="ustc-uicard__table">
      <caption className="ustc-uicard__sr-only">{card.title ?? '数据表'}</caption>
      <thead><tr>{card.headers.map((header, index) => <th scope="col" key={`${index}-${header}`}>{header}</th>)}</tr></thead>
      <tbody>{card.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, columnIndex) => <td key={columnIndex}>{cell}</td>)}</tr>)}</tbody>
    </table>
  </div>
}

function Timeline({ card }: { card: Extract<Card, { type: 'timeline' }> }): ReactNode {
  return <ol className="ustc-uicard__timeline">{card.events.map((event, index) => <li className={`ustc-uicard__timeline-event ustc-uicard__series--${event.tone}`} key={`${index}-${event.time}-${event.t}`}>
    <span className="ustc-uicard__timeline-dot" aria-hidden="true" />
    <div className="ustc-uicard__timeline-content"><div className="ustc-uicard__timeline-heading"><time>{event.time}</time><Icon name={event.icon} /><span className="ustc-uicard__text">{event.t}</span></div>{event.s !== undefined && <span className="ustc-uicard__sub">{event.s}</span>}</div>
  </li>)}</ol>
}

function MetricTile({ item, index }: { item: MetricItem; index: number }): ReactNode {
  return <section className={`ustc-uicard__metric ustc-uicard__metric--${item.tone}`} aria-label={item.label} key={`${index}-${item.label}`}>
    <div className="ustc-uicard__metric-label"><Icon name={item.icon} /><span>{item.label}</span></div>
    <strong className="ustc-uicard__metric-value">{item.value}</strong>
    {item.delta !== undefined && <Badge tone={item.tone}>{item.delta}</Badge>}
  </section>
}

function Metrics({ card }: { card: Extract<Card, { type: 'metric' }> }): ReactNode {
  return <div className="ustc-uicard__metrics">{card.items.map((item, index) => <MetricTile item={item} index={index} key={`${index}-${item.label}`} />)}</div>
}

function Callout({ card }: { card: Extract<Card, { type: 'callout' }> }): ReactNode {
  return <div className="ustc-uicard__callout"><Icon name={card.icon ?? 'info'} /><p>{card.text}</p></div>
}

const CSS = `
.ustc-uicard{--uicard-accent:var(--dsw-alias-label-secondary);--uicard-soft:var(--dsw-alias-bg-layer-3);--uicard-padding:14px 16px;--uicard-gap:10px;box-sizing:border-box;max-width:100%;min-width:0;padding:var(--uicard-padding);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.ustc-uicard--tone-info{--uicard-accent:var(--dsw-alias-brand-primary);--uicard-soft:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent)}.ustc-uicard--tone-success{--uicard-accent:var(--dsw-alias-state-success-primary);--uicard-soft:color-mix(in srgb,var(--dsw-alias-state-success-primary) 9%,transparent)}.ustc-uicard--tone-warn{--uicard-accent:var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary));--uicard-soft:color-mix(in srgb,var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary)) 10%,transparent)}.ustc-uicard--tone-danger{--uicard-accent:var(--dsw-alias-state-error-primary);--uicard-soft:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent)}
.ustc-uicard--density-compact{--uicard-padding:10px 12px;--uicard-gap:7px;font-size:12px}.ustc-uicard *{box-sizing:border-box}.ustc-uicard__header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin:0 0 var(--uicard-gap)}.ustc-uicard__heading{display:flex;align-items:flex-start;gap:8px;min-width:0}.ustc-uicard__heading-text{min-width:0}.ustc-uicard__title{margin:0;font-size:14px;font-weight:600}.ustc-uicard__cap{margin:3px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px}
.ustc-uicard__badge{display:inline-flex;align-items:center;flex:0 0 auto;max-width:100%;padding:1px 7px;border:1px solid color-mix(in srgb,currentColor 24%,transparent);border-radius:999px;background:color-mix(in srgb,currentColor 9%,transparent);font-size:11px;font-weight:600;line-height:1.6;overflow-wrap:anywhere}.ustc-uicard__badge--neutral{color:var(--dsw-alias-label-secondary)}.ustc-uicard__badge--info,.ustc-uicard__series--info{color:var(--dsw-alias-brand-primary)}.ustc-uicard__badge--success,.ustc-uicard__series--success{color:var(--dsw-alias-state-success-primary)}.ustc-uicard__badge--warn,.ustc-uicard__series--warn{color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary))}.ustc-uicard__badge--danger,.ustc-uicard__series--danger{color:var(--dsw-alias-state-error-primary)}.ustc-uicard__series--neutral{color:var(--dsw-alias-label-secondary)}
.ustc-uicard__icon{width:18px;height:18px;flex:0 0 auto;color:var(--uicard-accent)}.ustc-uicard__text{display:block;min-width:0;font-weight:500}.ustc-uicard__sub{display:block;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:400}
.ustc-uicard__steps{list-style:none;margin:0;padding:0;gap:var(--uicard-gap)}.ustc-uicard__steps--horizontal{display:flex;max-width:100%;overflow-x:auto;padding-bottom:6px;scrollbar-gutter:stable}.ustc-uicard__steps--vertical{display:grid}.ustc-uicard__step{position:relative;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-3)}
.ustc-uicard__steps--horizontal .ustc-uicard__step{flex:1 0 132px;max-width:220px}.ustc-uicard__step-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}.ustc-uicard__index{color:var(--dsw-alias-label-tertiary);font-size:11px}
.ustc-uicard__tree-root{display:flex;align-items:center;gap:8px}.ustc-uicard__tree-children{list-style:none;margin:8px 0 0 8px;padding:0 0 0 20px;border-left:1px solid var(--dsw-alias-border-l2)}.ustc-uicard__tree-children li{display:grid;grid-template-columns:18px minmax(0,1fr);gap:8px;padding:5px 0}
.ustc-uicard__compare{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.ustc-uicard__column{min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg)}.ustc-uicard__column-title{display:flex;align-items:flex-start;gap:8px}.ustc-uicard__points{margin:8px 0 0;padding:0 0 0 18px;color:var(--dsw-alias-label-secondary)}.ustc-uicard__points li{padding:3px 0}.ustc-uicard__points .ustc-uicard__text{color:var(--dsw-alias-label-primary)}
.ustc-uicard__kv{margin:0}.ustc-uicard__kv-row{display:grid;grid-template-columns:minmax(72px,1fr) minmax(0,2fr);gap:12px;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.ustc-uicard__kv-row:last-child{border-bottom:0}.ustc-uicard__kv dt{color:var(--dsw-alias-label-secondary)}.ustc-uicard__kv dd{min-width:0;margin:0}
.ustc-uicard__chart{min-width:0;max-width:100%;margin:0}.ustc-uicard__chart-svg{display:block;width:100%;max-width:100%;height:auto;min-width:0;overflow:hidden}.ustc-uicard__grid line{stroke:var(--dsw-alias-border-l2);stroke-width:1}.ustc-uicard__grid text,.ustc-uicard__chart-label{fill:var(--dsw-alias-label-secondary);font-size:10px}.ustc-uicard__axis{stroke:var(--dsw-alias-label-tertiary);stroke-width:1}.ustc-uicard__line{fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}.ustc-uicard__legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin:0 0 6px;font-size:11px}.ustc-uicard__legend span{display:inline-flex;align-items:center;gap:5px}.ustc-uicard__legend i{width:8px;height:8px;border-radius:2px;background:currentColor}.ustc-uicard__chart-cap{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:11px;text-align:right}
.ustc-uicard__table-scroll{width:100%;max-width:100%;min-width:0;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);overscroll-behavior:contain}.ustc-uicard__table{width:max-content;min-width:100%;border-collapse:collapse;text-align:left}.ustc-uicard__table th,.ustc-uicard__table td{min-width:88px;max-width:280px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);vertical-align:top;white-space:normal;overflow-wrap:anywhere}.ustc-uicard__table th{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}.ustc-uicard__table tr:last-child td{border-bottom:0}.ustc-uicard__sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.ustc-uicard__timeline{list-style:none;margin:0;padding:0}.ustc-uicard__timeline-event{position:relative;display:grid;grid-template-columns:14px minmax(0,1fr);gap:9px;padding:0 0 14px}.ustc-uicard__timeline-event:last-child{padding-bottom:0}.ustc-uicard__timeline-event:not(:last-child):before{content:"";position:absolute;left:5px;top:13px;bottom:0;width:1px;background:var(--dsw-alias-border-l2)}.ustc-uicard__timeline-dot{position:relative;z-index:1;width:11px;height:11px;margin-top:4px;border:2px solid var(--dsw-alias-bg-layer-2);border-radius:50%;background:currentColor;box-shadow:0 0 0 1px currentColor}.ustc-uicard__timeline-content{min-width:0}.ustc-uicard__timeline-heading{display:flex;align-items:center;flex-wrap:wrap;gap:6px}.ustc-uicard__timeline-heading time{color:var(--dsw-alias-label-secondary);font-size:11px}.ustc-uicard__timeline-heading .ustc-uicard__icon{width:15px;height:15px;color:currentColor}
.ustc-uicard__metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr));gap:var(--uicard-gap)}.ustc-uicard__metric{display:flex;align-items:flex-start;flex-direction:column;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-3)}.ustc-uicard__metric-label{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px}.ustc-uicard__metric-label .ustc-uicard__icon{width:16px;height:16px}.ustc-uicard__metric-value{max-width:100%;margin:4px 0;font-size:22px;line-height:1.25;overflow-wrap:anywhere}.ustc-uicard__metric--info{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 30%,var(--dsw-alias-border-l2))}.ustc-uicard__metric--success{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 30%,var(--dsw-alias-border-l2))}.ustc-uicard__metric--warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary)) 30%,var(--dsw-alias-border-l2))}.ustc-uicard__metric--danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 30%,var(--dsw-alias-border-l2))}
.ustc-uicard--callout{border-left:3px solid var(--uicard-accent);background:var(--uicard-soft)}.ustc-uicard__callout{display:flex;align-items:flex-start;gap:9px}.ustc-uicard__callout .ustc-uicard__icon{margin-top:1px}.ustc-uicard__callout p{min-width:0;margin:0;white-space:pre-wrap}
.ustc-uicard--fallback{border-color:var(--dsw-alias-border-l1)}.ustc-uicard__diagnostic{margin:0 0 8px;color:var(--dsw-alias-label-secondary);font-size:12px}.ustc-uicard__markdown{max-width:100%;margin:0;overflow-x:auto;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary);font:12px/1.55 var(--dsw-font-mono)}
@media(max-width:480px){.ustc-uicard{--uicard-padding:12px}.ustc-uicard--density-compact{--uicard-padding:9px 10px}.ustc-uicard__header{gap:8px}.ustc-uicard__compare{grid-template-columns:minmax(0,1fr)}.ustc-uicard__kv-row{grid-template-columns:minmax(0,1fr);gap:2px}.ustc-uicard__steps--horizontal .ustc-uicard__step{flex-basis:124px}.ustc-uicard__metrics{grid-template-columns:repeat(auto-fit,minmax(min(120px,100%),1fr))}}
`

function CardBody({ card }: { card: Card }): ReactNode {
  if (card.type === 'flow-h' || card.type === 'flow-v') return <Flow card={card} />
  if (card.type === 'tree') return <Tree card={card} />
  if (card.type === 'compare') return <Compare card={card} />
  if (card.type === 'kv') return <KeyValues card={card} />
  if (card.type === 'chart') return <Chart card={card} />
  if (card.type === 'table') return <DataTable card={card} />
  if (card.type === 'timeline') return <Timeline card={card} />
  if (card.type === 'metric') return <Metrics card={card} />
  return <Callout card={card} />
}

/** Streaming preserves DSH's original code block; a settled fence renders exactly once per props update. */
export function UicardFenceLayer({ code, streaming, children }: UicardFenceProps): ReactNode {
  if (streaming) return children
  const result = parseUicard(code)
  if (!result.ok) return <section className="ustc-uicard ustc-uicard--fallback" data-uicard-error={result.error.code}>
    <style>{CSS}</style>
    <p className="ustc-uicard__diagnostic" role="alert">uicard 已回退为 Markdown：{result.error.message}</p>
    <pre className="ustc-uicard__markdown">{result.markdown}</pre>
  </section>
  return <section className={`ustc-uicard ustc-uicard--${result.value.type} ustc-uicard--tone-${result.value.tone} ustc-uicard--density-${result.value.density}`} data-uicard={result.value.type} data-tone={result.value.tone} data-density={result.value.density}>
    <style>{CSS}</style>
    <Header card={result.value} />
    <CardBody card={result.value} />
  </section>
}
