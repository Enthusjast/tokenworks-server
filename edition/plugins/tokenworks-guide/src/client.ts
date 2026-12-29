// 账户菜单与「应用」菜单中的「使用教程」：在应用内的 DSH Modal 里打开随包教程（宿主路由 /eduwork-user-guide/）。
// 账户菜单收起时会卸载条目，所以面板挂在 shell.overlay 槽位，打开状态由模块内的小 store 保存。

import { createElement, useSyncExternalStore } from 'react'
import { Button, MenuItemButton, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { startTour, stopTour, tourRunning } from './tour'

export const inject = ['accountMenuEntries', 'configForms', 'slots']

export const GUIDE_URL = '/eduwork-user-guide/'
/** 桌面外壳的「应用 → 使用教程」菜单项派发的窗口事件。 */
export const OPEN_EVENT = 'eduwork:open-user-guide'
const h = createElement

/** 与 bootstrap 的菜单一致：跟随 <html lang>。 */
const uiZh = () => String(document.documentElement.lang || navigator.language || 'zh').toLowerCase().startsWith('zh')

const BOOK = 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5M8 7h8M8 11h6'

let opened = false
const listeners = new Set<() => void>()
const setOpened = (value: boolean) => { if (opened === value) return; opened = value; for (const fn of [...listeners]) fn() }
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
let replayTour: (() => void) | null = null

export const guideOpen = (): boolean => opened
export function openGuide(): void { setOpened(true) }
export function closeGuide(): void { setOpened(false) }

/** DSH 的深浅色设置写在 <body data-ds-dark-theme> 上。 */
const appDark = () => document.body?.hasAttribute?.('data-ds-dark-theme') === true

// Modal 默认是 380px 的对话框；教程要大面板。外层已按窗口标题栏留白，卡片只用 100% 封顶。
const PANEL_CSS = '.tokenworks-guide-modal.tokenworks-guide-modal{width:min(1080px,100%);height:min(860px,100%);max-height:100%;padding-bottom:16px}'
  + '.tokenworks-guide-body.tokenworks-guide-body{flex:1;min-height:0;display:flex;flex-direction:column}'
  + '.tokenworks-guide-body>div:last-child{flex:1;min-height:0;display:flex;padding:0}'

export function GuidePanel() {
  const open = useSyncExternalStore(subscribe, guideOpen, guideOpen)
  if (!open) return null
  const zh = uiZh()
  const title = zh ? '词元工坊使用教程' : 'TokenWorks user guide'
  return h(Modal as any, {
    open, title, closeLabel: zh ? '关闭' : 'Close', onClose: closeGuide,
    className: 'tokenworks-guide-modal', contentClassName: 'tokenworks-guide-body',
    footer: h(Button as any, { variant: 'outline', size: 'sm', onClick: () => { closeGuide(); replayTour?.() } }, zh ? '重新播放引导' : 'Replay tour'),
  },
  h('style', null, PANEL_CSS),
  h('iframe', {
    src: `${GUIDE_URL}?theme=${appDark() ? 'dark' : 'light'}`, title,
    // 随包静态页，不需要脚本；只放行站外链接在新窗口打开。
    sandbox: 'allow-popups allow-popups-to-escape-sandbox',
    style: { flex: 1, width: '100%', border: 0, background: 'var(--dsw-alias-bg-base)' },
  }))
}

const icon = h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true }, h('path', { d: BOOK }))

export function GuideEntry({ closeMenu }: { closeMenu?: () => void }) {
  return h(MenuItemButton as any, { icon, onSelect: () => { closeMenu?.(); openGuide() } }, uiZh() ? '使用教程' : 'User guide')
}

interface GuideForm {
  getSnapshot(): { value?: { tourSeen?: unknown } }
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<unknown>
}

/** 登录后的界面就绪：账户入口显示已登录。 */
const accountSelector = '[data-tokenworks-account="signed-in"]'
const signedIn = () => document.querySelector(accountSelector) !== null

// 个人模型模式下可能一直等不到学校登录。对话每次追加内容时只检查新增的子树。
function observeSignIn(check: () => void) {
  let overlay = opened || tourRunning()
  const observer = new MutationObserver(records => {
    const wasOpen = overlay
    overlay = opened || tourRunning()
    if (wasOpen && !overlay) return check()
    for (const record of records) {
      if (record.type === 'attributes') return check()
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1 || !node.isConnected) continue
        const element = node as Element
        if (element.matches(accountSelector) || (element.firstElementChild && element.querySelector(accountSelector))) return check()
      }
    }
  })
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-tokenworks-account'] })
  return () => observer.disconnect()
}

/**
 * 首次登录成功后自动播放一次引导；看完或跳过都记为已看过。设置尚未加载、
 * 尚未登录、已有面板或引导时不启动。返回停止监听的函数。
 */
export function watchFirstRun(form: GuideForm, { delay = 1200, observe = observeSignIn } = {}): () => void {
  let started = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let unobserve = () => {}
  let unsubscribe = () => {}
  const stop = () => {
    if (stopped) return
    stopped = true
    unobserve()
    unsubscribe()
    if (timer) { clearTimeout(timer); timer = undefined }
  }
  const ready = () => {
    const value = form.getSnapshot().value
    return Boolean(value) && value!.tourSeen !== true && signedIn() && !tourRunning() && !opened
  }
  const check = () => {
    if (stopped || started) return
    if (form.getSnapshot().value?.tourSeen === true) { stop(); return }
    if (timer || !ready()) return
    timer = setTimeout(() => {
      timer = undefined
      if (stopped || started) return
      if (form.getSnapshot().value?.tourSeen === true) { stop(); return }
      if (!ready()) return
      started = true
      stop()
      runTour(form)
    }, delay)
  }
  if (form.getSnapshot().value?.tourSeen === true) return () => {}
  unobserve = observe(check)
  unsubscribe = form.subscribe(check)
  check()
  return stop
}

export function runTour(form: GuideForm): void {
  startTour({
    zh: uiZh(),
    onDone: () => { void form.set('tourSeen', true).catch(() => {}) },
    onOpenGuide: () => openGuide(),
  })
}

export function apply(ctx: any): void {
  const form: GuideForm = ctx.configForms.get('tokenworks-guide')
  replayTour = () => runTour(form)
  ctx.effect(() => watchFirstRun(form), 'tokenworks-guide: first-run tour')
  ctx.effect(() => () => { stopTour(); replayTour = null }, 'tokenworks-guide: stop tour on unload')
  const fromMenu = () => openGuide()
  window.addEventListener(OPEN_EVENT, fromMenu)
  ctx.effect(() => () => { window.removeEventListener(OPEN_EVENT, fromMenu); closeGuide() }, 'tokenworks-guide: application menu')
  ctx.inject(['slots'], (scope: any) => scope.slots.inject('shell.overlay', () => scope.slots.register({ name: 'shell.overlay', id: 'tokenworks-guide-panel' }, GuidePanel)))
  ctx.inject(['accountMenuEntries'], (scope: any) => {
    const unregister = scope.accountMenuEntries.register({ id: 'tokenworks-guide', Component: GuideEntry })
    return () => { unregister(); closeGuide() }
  })
}

export { STEPS, findByText, placeCard, startTour, stopTour } from './tour'
