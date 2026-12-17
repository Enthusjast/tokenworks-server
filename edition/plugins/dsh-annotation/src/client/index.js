import React, { useState } from 'react'
import { SENT_ANNOTATION, sentAnnotationRule } from './sent.js'

// 词元工坊 201 起不再提供新建批注（官方「引用文本」已覆盖选段引用）。
// 这里只保留已发送批注的显示：旧会话里的批注消息仍按编号卡片呈现，而不是露出协议文本。
export const inject = ['locale']
const h = React.createElement
const NS = 'eduwork.annotation'

const copy = {
  zh: { expandQuote: '展开原文', collapseQuote: '收起原文', number: '批注' },
  en: { expandQuote: 'Expand quote', collapseQuote: 'Collapse quote', number: 'Annotation' },
}

const border = 'var(--dsw-alias-border-l2, #e6e6e6)'
const layer = 'var(--dsw-alias-bg-layer-3, #fff)'
const primary = 'var(--dsw-alias-label-primary, #191919)'
const secondary = 'var(--dsw-alias-label-secondary, #666)'
const button = { border: `1px solid ${border}`, borderRadius: 7, padding: '5px 10px', background: 'transparent', color: primary, cursor: 'pointer', fontSize: 12 }

// Preserve display of messages already sent by the earlier test client.
// Render only a display projection via DSH's public user-text node slot. React
// escapes quote/note strings; no Markdown/HTML parsing or transcript mutation.
// Inline-only elements also fit the official Queue and compact text surfaces.
function SentAnnotation({ node, interactive, t }) {
  const { index, quote, note } = node.data
  const [expanded, setExpanded] = useState(false)
  const collapsible = interactive && (quote.length > 240 || quote.split('\n').length > 4)
  const collapsed = collapsible && !expanded
  return h('span', {
    'data-eduwork-sent-annotation': index,
    style: { display: 'inline-block', verticalAlign: 'top', boxSizing: 'border-box', width: '100%', minWidth: 0,
      margin: '4px 0', padding: '10px 12px', border: `1px solid ${border}`, borderRadius: 10,
      background: layer, color: primary, whiteSpace: 'normal', lineHeight: 1.55, overflowWrap: 'anywhere' },
  },
  h('span', { style: { display: 'block', marginBottom: 6, fontSize: 12, color: secondary, fontWeight: 600 } }, `${t('number')} ${index}`),
  h('span', { 'data-annotation-quote': '', style: {
    display: collapsed ? '-webkit-box' : 'block', paddingLeft: 10, borderLeft: `2px solid ${border}`,
    color: secondary, whiteSpace: 'pre-wrap', ...(collapsed ? { WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' } : {}),
  } }, quote),
  collapsible ? h('button', { type: 'button', 'aria-expanded': expanded, onClick: () => setExpanded(value => !value),
    style: { ...button, marginTop: 6 },
  }, t(expanded ? 'collapseQuote' : 'expandQuote')) : null,
  note === '' ? null : h('span', { 'data-annotation-note': '', style: { display: 'block', marginTop: 8, whiteSpace: 'pre-wrap' } }, note))
}

function SentAnnotations(props) {
  const items = props.node.data.items
  return items ? h(React.Fragment, null, ...items.map(item => h(SentAnnotation, {
    ...props, key: item.index, node: { ...props.node, data: item },
  }))) : h(SentAnnotation, props)
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, copy), 'annotation: dictionaries')
  ctx.inject(['uiConversation', 'slots'], scope => {
    scope.effect(() => scope.uiConversation.userText.register(sentAnnotationRule), 'annotation: sent text projection')
    scope.slots.inject('conversation.user.text.node', () => scope.slots.register({
      name: 'conversation.user.text.node', key: SENT_ANNOTATION, priority: 100, locale: NS,
    }, SentAnnotations))
  })
}
