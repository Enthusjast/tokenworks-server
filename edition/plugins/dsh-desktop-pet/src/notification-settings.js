import React, { useState, useSyncExternalStore } from 'react'
import {Switch} from '@deepseek-ai/dsh-client-ui-primitives'
const h = React.createElement
const keys = ['enabled','attention','completed','failed','sound','preview']
const note = { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '16px 0', fontSize: 14, lineHeight: '20px', borderBottom: '.5px solid var(--dsw-alias-border-l2)' }

export function NotificationSettings({ scope, pluginScope, status, t }) {
  const snapshot = useSyncExternalStore(listener => scope.subscribe(listener), () => scope.getSnapshot(), () => scope.getSnapshot())
  const plugins = useSyncExternalStore(listener => pluginScope.subscribe(listener), () => pluginScope.getSnapshot(), () => pluginScope.getSnapshot())
  const native = useSyncExternalStore(status.subscribe, status.getSnapshot, status.getSnapshot)
  // 只锁正在保存的那一项；整组一起置灰再恢复，看起来像所有选项都在动。
  const [saving, setSaving] = useState(new Set()), [error, setError] = useState('')
  const started = key => setSaving(current => new Set([...current,key]))
  const finished = key => setSaving(current => { const next=new Set(current);next.delete(key);return next })
  if (!native.desktop) return null
  const save = async (key, value) => {
    started(key); setError('')
    try {
      if (!await scope.set(key, value)) throw Error(t('saveFailed'))
    } catch (cause) { setError(cause.message) }
    finally { finished(key) }
  }
  const savePlugin = async (key, value) => {
    started(key); setError('')
    try {
      if (!await pluginScope.mutate([{op:'set',path:['events',key],value}])) throw Error(t('saveFailed'))
    } catch (cause) { setError(cause.message) }
    finally { finished(key) }
  }
  return h('section', { 'data-eduwork-notifications': true, style: { padding: '16px 0', borderBottom: '.5px solid var(--dsw-alias-border-l2)' } },
    h('div', { style: { fontSize: 14, lineHeight: '20px' } }, t('notifications')),
    h('p', { style: note }, t('notificationIntro')),
    h('div', null,
      ...keys.map(key => h('label', { key, style: { ...row, ...(key === 'preview' ? { borderBottom: 'none' } : {}) } }, t('notification_'+key),
        h(Switch, { label: t('notification_'+key), checked: snapshot.value?.[key] === true, disabled: saving.has(key) || snapshot.writable !== true,
          onChange: next => { void save(key, next) } })))),
    h('p', { style: note }, t('notificationNotes')),
    ...(native.sources ?? []).map(source => h('fieldset', { key: source.id, style: { margin: 0, border: 0, padding: '8px 0 0', minWidth: 0 } },
      h('legend', { style: { padding: 0, marginBottom: 4, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' } }, t('sourceNotifications').replace('{source}',source.label)),
      h('div', null,
      ...[{ id: '*', label: t('receiveSource').replace('{source}',source.label), enabled: source.enabled }, ...source.events].map(event => {
        const key = source.id + '/' + event.id
        return h('label', { key, style: { ...row, ...(event.id === (source.events.at(-1)?.id ?? '*') ? { borderBottom: 'none' } : {}) } }, event.label,
          h(Switch, { label: event.label, checked: plugins.value?.events?.[key] ?? event.enabled,
            disabled: saving.has(key) || plugins.writable !== true,
            onChange: next => { void savePlugin(key, next) } }))
      })))),
    native.pluginProtocol === 0 && h('p', { role: 'status', style: note }, t('notificationProtocol')),
    native.delivery === 'unavailable' && h('p', { role: 'status', style: note }, t('notificationUnavailable')),
    error && h('p', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' } }, error))
}
