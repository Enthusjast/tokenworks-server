import React, { useEffect, useState, useSyncExternalStore } from 'react'
import {Button, Switch} from '@deepseek-ai/dsh-client-ui-primitives'
import remote from '../lib/typert.remote-client.js'
import { DEFAULT_SKIN } from '../lib/skin.js'
import { PetSelector, Thumbnail, skinName } from './pet-selector.js'
import { NotificationActions } from '../lib/notification-actions.js'
import { installNotificationNavigation } from './notification-navigation.js'
import { NotificationSettings } from './notification-settings.js'

export const inject = ['slots', 'locale', 'remote', 'configForms', 'connection', 'uiSession', 'uiWorkspace']
const h = React.createElement
const NS = 'settings.desktopPet'
// The Loader entry inserted by the desktop product profile.
const ENTRY = 'eduwork-desktop-pet'
const zh = {
  locale: 'zh-CN', nav: '桌面宠物', title: '桌面宠物',
  intro: '桌宠显示在桌面上，随会话状态变化：工作中会思考，完成或需要你处理时头上出现标记，点击它打开对应会话。授权和回答仍在应用内完成。',
  unsupported: '当前客户端不支持桌面宠物。', loading: '正在读取桌宠设置…',
  enabled: '显示桌面宠物', reset: '重置位置', resetDone: '已移回默认位置。',
  skins: '形象', author: '作者：{author}', license: '许可：{license}', current: '当前使用', preview: '正在预览', change: '更换形象',
  close: '关闭', cancel: '取消', back: '← 返回形象列表', use: '使用此形象', saving: '正在保存…',
  actions: '动作', more: '更多动作',
  actionLoading: '正在加载动作…', actionError: '动作加载失败。', retry: '重试', play: '播放', pause: '暂停',
  actionNames: 'idle=待机|think=思考|work=工作中|busy=忙碌|attention=需要你|done=完成|failed=出错|sleep=打盹|drag=拖拽|react=点击反应|peek=收边|greet=问候|eat=吃东西|play=玩耍|stretch=伸懒腰|wag=摇尾巴|smile=微笑|hug=拥抱|desk-peek=桌边探头|yawn=打哈欠|blink=眨眼',
  size: '大小', sizeDown: '缩小', sizeUp: '放大', bubbles: '状态变化时显示简短气泡', sleep: '长时间空闲时打盹',
  notes: '托盘菜单和桌宠右键菜单里的“隐藏桌宠”与上面的开关相同；隐藏后可从托盘选择“显示桌宠”。气泡里是否显示会话标题，跟随“通用设置 → 桌面通知”里的“显示通知内容预览”。',
  saveFailed: '设置未保存，请重试。',
  notifications: '桌面通知', notificationIntro: '应用在后台运行时提醒；点击返回对应会话。关闭弹窗后，托盘仍保留待处理事项。',
  notificationNotes: '仅在应用仍运行时生效。系统通知权限或勿扰模式可能阻止弹窗；默认不显示内容预览。',
  notificationProtocol: '桌面端不支持插件通知，请更新配套版本；会话通知仍可使用。', notificationUnavailable: '系统通知暂不可用，可从托盘查看待处理事项。',
  notification_enabled: '桌面弹窗', notification_attention: '需求确认与授权', notification_completed: '任务完成', notification_failed: '任务失败或受阻', notification_sound: '通知声音', notification_preview: '显示通知内容预览',
  sourceNotifications: '{source} 通知', receiveSource: '接收 {source} 通知',
}
const en = {
  locale: 'en', nav: 'Desktop pet', title: 'Desktop pet',
  intro: 'The pet stays on your desktop and follows your conversations: it thinks while work runs and shows a mark when something is done or needs you. Click it to open that conversation. Approvals and answers still happen in the app.',
  unsupported: 'This client does not support the desktop pet.', loading: 'Loading pet settings…',
  enabled: 'Show desktop pet', reset: 'Reset position', resetDone: 'Moved back to the default position.',
  skins: 'Character', author: 'By {author}', license: 'License: {license}', current: 'In use', preview: 'Previewing', change: 'Change character',
  close: 'Close', cancel: 'Cancel', back: '← Back to characters', use: 'Use this character', saving: 'Saving…',
  actions: 'Actions', more: 'More actions',
  actionLoading: 'Loading action…', actionError: 'Could not load this action.', retry: 'Retry', play: 'Play', pause: 'Pause',
  actionNames: 'idle=Idle|think=Thinking|work=Working|busy=Busy|attention=Needs you|done=Done|failed=Error|sleep=Nap|drag=Drag|react=Click reaction|peek=Edge peek|greet=Greeting|eat=Eating|play=Playing|stretch=Stretching|wag=Tail wag|smile=Smile|hug=Hug|desk-peek=Desk peek|yawn=Yawn|blink=Blink',
  size: 'Size', sizeDown: 'Smaller', sizeUp: 'Larger', bubbles: 'Show short bubbles when the status changes', sleep: 'Nap after a long idle time',
  notes: '"Hide pet" in the tray menu and the pet\'s context menu is the same as the switch above; choose "Show pet" in the tray to bring it back. Conversation titles appear in bubbles only when "Show content previews" is on under General → Desktop notifications.',
  saveFailed: 'The setting was not saved. Please try again.',
  notifications: 'Desktop notifications', notificationIntro: 'Receive alerts while the app runs in the background. Click to return to the conversation. Pending items remain in the tray when popups are off.',
  notificationNotes: 'Available while the app is running. System permissions or do not disturb may suppress popups. Content previews are off by default.',
  notificationProtocol: 'Update the desktop app to receive plugin notifications. Conversation notifications remain available.', notificationUnavailable: 'System notifications are unavailable. Check pending items in the tray.',
  notification_enabled: 'Desktop popups', notification_attention: 'Questions and approvals', notification_completed: 'Task completed', notification_failed: 'Task failed or blocked', notification_sound: 'Notification sound', notification_preview: 'Show content previews',
  sourceNotifications: '{source} notifications', receiveSource: 'Receive {source} notifications',
}
const primary = 'var(--dsw-alias-label-primary)'
const secondary = 'var(--dsw-alias-label-secondary)'
const border = 'var(--dsw-alias-border-l2)'
const note = { margin: '4px 0 0', color: secondary, fontSize: 12, lineHeight: '18px' }
const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, padding: '16px 0', borderBottom: `.5px solid ${border}`, fontSize: 14, lineHeight: '22px' }

async function unwrap(operation) {
  const result = await operation
  if (result?.ok === true) return result.value
  throw new Error(result?.error?.message || result?.error?.code || 'desktop pet unavailable')
}

export function PetSettings({ scope, service, t }) {
  const snapshot = useSyncExternalStore(listener => scope.subscribe(listener), () => scope.getSnapshot(), () => scope.getSnapshot())
  const [state, setState] = useState(null), [pending, setPending] = useState({}), [message, setMessage] = useState(''), [error, setError] = useState('')
  const [choosing, setChoosing] = useState(false)
  useEffect(() => { service.catalog().then(setState, cause => setError(cause.message)) }, [service])
  const saved = snapshot.value ?? {}, locked = snapshot.status !== 'ready' || snapshot.writable !== true
  // Show a choice at once and keep it until the saved settings catch up, so
  // controls neither jump back nor gray out while a write is on its way.
  // The form queues writes in order; `set` reports whether the Host accepted one.
  const value = { ...saved, ...pending }
  useEffect(() => setPending(current => {
    const left = Object.fromEntries(Object.entries(current).filter(([key, next]) => saved[key] !== next))
    return Object.keys(left).length === Object.keys(current).length ? current : left
  }), [snapshot])
  const save = async (key, next) => {
    setPending(current => ({ ...current, [key]: next })); setError(''); setMessage('')
    let accepted = false
    try { accepted = await scope.set(key, next) } catch (error) { /* The localized save failure is shown below. */ }
    if (!accepted) {
      setPending(({ [key]: _, ...rest }) => rest)
      setError(t('saveFailed'))
    }
  }
  // 大小用加减按钮调，每次 10%，范围 50%–200%，点一下保存一次；不用浏览器自带的滑块（样式不跟主题）。
  const size = value.size ?? 100
  const resize = step => { const next = Math.min(200, Math.max(50, size + step)); if (next !== size) void save('size', next) }
  // The picker saves only on "Use this character" and stays open afterwards for further browsing.
  const saveSkin = async id => {
    try {
      if (!await scope.set('skin', id)) return false
      setPending(current => scope.getSnapshot().value?.skin === id ? current : { ...current, skin: id })
      return true
    } catch { return false }
  }
  const reset = async () => {
    setError(''); setMessage('')
    try { await service.reset(); setMessage(t('resetDone')) } catch (cause) { setError(cause.message) }
  }
  const check = (key, label, last = false) => h('label', { style: { ...row, ...(last ? { borderBottom: 'none' } : {}) } }, label,
    h(Switch, { label, checked: value[key] === true, disabled: locked || key in pending, onChange: next => { void save(key, next) } }))
  const header = h('p', { style: note }, t('intro'))
  if (!state) return h('div', null, header, h('p', { role: error ? 'alert' : 'status', style: note }, error || t('loading')))
  if (!state.supported) return h('div', null, header, h('p', { role: 'status', style: note }, t('unsupported')))
  const current = state.skins.find(skin => skin.id === value.skin) ?? state.skins.find(skin => skin.id === DEFAULT_SKIN) ?? state.skins[0]
  return h('div', { 'data-eduwork-desktop-pet': true, style: { color: primary } }, header,
    h('div', { style: row },
      h('span', null, t('enabled')),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 12 } },
        h(Button, { variant: 'outline', size: 'sm', disabled: value.enabled !== true, onClick: () => { void reset() } }, t('reset')),
        h(Switch, { label: t('enabled'), checked: value.enabled === true, disabled: locked || 'enabled' in pending, onChange: next => { void save('enabled', next) } }))),
    // 设置页只显示当前形象，「更换形象」打开选择器：浏览全部形象、预览动作，点「使用此形象」才保存。
    current && h('div', { style: row },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 } },
        h(Thumbnail, { preview: current.preview }),
        h('div', { style: { minWidth: 0, overflowWrap: 'anywhere' } },
          h('div', null, t('skins')),
          h('div', { style: { color: secondary, fontSize: 12, lineHeight: '18px' } }, `${t('current')} · ${skinName(current, t)}`))),
      h(Button, { variant: 'outline', size: 'sm', onClick: () => setChoosing(true) }, t('change')),
      choosing && h(PetSelector, { skins: state.skins, current, service, t, locked, onClose: () => setChoosing(false), onSave: saveSkin })),
    h('div', { style: row }, h('span', null, t('size')),
      h('div', { role: 'group', 'aria-label': t('size'), style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h(Button, { variant: 'outline', size: 'sm', 'aria-label': t('sizeDown'), title: t('sizeDown'), disabled: locked || 'size' in pending || size <= 50, onClick: () => resize(-10) }, '−'),
        h('span', { 'aria-live': 'polite', style: { minWidth: 44, textAlign: 'center', color: secondary, fontSize: 13, lineHeight: '20px' } }, `${size}%`),
        h(Button, { variant: 'outline', size: 'sm', 'aria-label': t('sizeUp'), title: t('sizeUp'), disabled: locked || 'size' in pending || size >= 200, onClick: () => resize(10) }, '+'))),
    check('bubbles', t('bubbles')), check('sleep', t('sleep'), true),
    h('p', { style: { ...note, marginTop: 12 } }, t('notes')),
    message && h('p', { role: 'status', style: note }, message),
    error && h('p', { role: 'alert', style: { ...note, color: 'var(--dsw-alias-state-error-primary)' } }, error))
}

export async function apply(ctx) {
  const actions = new NotificationActions()
  ctx.provide('notificationActions', {register: (...args) => actions.register(...args), dispatch: action => actions.dispatch(action), visible: () => actions.visible()})
  ctx.effect(() => () => actions.close())
  const navigation = installNotificationNavigation(ctx, async view => {
    const result = await ctx.connection.rpc.call('/tokenworks-desktop', 'notification-view', view)
    return unwrap(Promise.resolve(result))
  })
  ctx.effect(() => () => navigation.close())
  const unmount = await ctx.remote.$mount(remote)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'desktop-pet: dictionaries')
  ctx.effect(() => ctx.configForms.whileServed(['eduwork-desktop-services','eduwork-plugin-notifications'], () => ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item', id: 'desktop-notifications', order: 30, locale: NS,
    inject: () => ({scope:ctx.configForms.get('eduwork-desktop-services'),pluginScope:ctx.configForms.get('eduwork-plugin-notifications'),status:navigation.status,t:ctx.locale.bind(NS)}),
  }, NotificationSettings))))
  ctx.inject(['remote.desktopPet'], surface => {
    const t = surface.locale.bind(NS)
    const service = {
      catalog: () => unwrap(surface.remote.desktopPet.catalog()),
      // Gateway methods take their declared parameters positionally (skinId, action).
      previewAction: (skinId, action) => unwrap(surface.remote.desktopPet.previewAction(skinId, action)),
      reset: () => unwrap(surface.remote.desktopPet.resetPosition()),
    }
    const scope = surface.configForms.get(ENTRY)
    surface.slots.inject('settings.section', () => surface.slots.register({
      name: 'settings.section', id: 'desktop-pet', order: 15, label: () => t('nav'), locale: NS, inject: () => ({ scope, service, t }),
    }, PetSettings))
    // The desktop shell queues fixed actions from the pet's menus: open this
    // page through the settings shell's own store, or hide and show the pet by
    // saving the same setting as the switch above.
    const run = action => {
        if (action === 'settings') surface.slots.entries('sidebar.settings')[0]?.store?.create().actions.openSection('desktop-pet')
        if (action === 'show' || action === 'hide') void scope.set('enabled', action === 'show')
    }
    if (window.dshDesktop?.pet) surface.effect(() => window.dshDesktop.pet.subscribe(run))
  })
  return async () => { await unmount() }
}
