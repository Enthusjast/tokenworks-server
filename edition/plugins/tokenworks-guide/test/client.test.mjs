import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const seenForm = { getSnapshot: () => ({ value: { tourSeen: true } }), subscribe: () => () => {}, set: async () => {} }

function fakeDom() {
  const listeners = new Map()
  const body = { children: [], append(node) { this.children.push(node); node.parent = this } }
  const make = tag => ({ tag, style: {}, attrs: {}, children: [], listeners: {}, set innerHTML(v) { this.html = v },
    setAttribute(k, v) { this.attrs[k] = v }, append(...nodes) { this.children.push(...nodes) },
    addEventListener(t, fn) { this.listeners[t] = fn }, focus() {}, remove() { body.children = body.children.filter(n => n !== this) } })
  globalThis.document = {
    body, documentElement: { lang: 'zh-CN' }, activeElement: null,
    createElement: make,
    getElementById: id => body.children.find(n => n.id === id) ?? null,
    querySelector: () => null,
    addEventListener: (t, fn) => listeners.set(fn, t), removeEventListener: (_t, fn) => listeners.delete(fn),
    dispatchEvent: event => { for (const [fn, t] of listeners) if (t === event.type) fn(event) },
  }
  const winListeners = new Map()
  globalThis.window = { addEventListener: (t, fn) => winListeners.set(t, fn), removeEventListener: (t) => winListeners.delete(t), fire: t => winListeners.get(t)?.() }
  globalThis.MutationObserver = class { observe() {} disconnect() {} }
  globalThis.KeyboardEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init) } preventDefault() { this.prevented = true } stopPropagation() { this.stopped = true } }
  return { body, listeners }
}

const Prim = { Button: 'Button', MenuItemButton: 'MenuItemButton', Modal: 'Modal' }
function load() {
  let loaded
  const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }), useSyncExternalStore: (_sub, get) => get() }
  new Function('window', source)(Object.assign(globalThis.window, { __ModuleLoader__: { load: e => { loaded = e.factory(n => {
    if (n === 'react') return react
    if (n === '@deepseek-ai/dsh-client-ui-primitives') return Prim
    throw new Error(n)
  }) } } }))
  return loaded
}

function applyWith(mod, effects = []) {
  const entries = [], overlays = []
  const scope = {
    accountMenuEntries: { register: e => { entries.push(e); return () => {} } },
    slots: { inject: (_name, fn) => fn(), register: (opts, C) => { overlays.push({ opts, C }); return () => {} } },
  }
  const disposers = []
  mod.apply({ configForms: { get: () => seenForm }, effect: fn => effects.push(fn()), inject: (_deps, fn) => { const d = fn(scope); if (typeof d === 'function') disposers.push(d) } })
  return { entries, overlays, dispose: () => disposers.forEach(d => d()) }
}

test('registers one account menu entry (DSH MenuItemButton) that closes the menu and opens the guide', () => {
  fakeDom()
  const mod = load()
  const { entries, overlays } = applyWith(mod)
  assert.deepEqual(entries.map(e => e.id), ['tokenworks-guide'])
  assert.deepEqual(overlays.map(o => o.opts), [{ name: 'shell.overlay', id: 'tokenworks-guide-panel' }])
  let closed = 0
  const row = entries[0].Component({ closeMenu: () => { closed++ } })
  assert.equal(row.type, 'MenuItemButton')
  assert.deepEqual(row.children, ['使用教程'])
  assert.equal(overlays[0].C(), null, 'nothing renders while closed')
  row.props.onSelect()
  assert.equal(closed, 1)
  assert.equal(mod.guideOpen(), true)
  const modal = overlays[0].C()
  assert.equal(modal.type, 'Modal')
  assert.equal(modal.props.title, '词元工坊使用教程')
  assert.equal(modal.props.footer.type, 'Button')
  const frame = modal.children.find(c => c.type === 'iframe')
  assert.equal(frame.props.src, '/eduwork-user-guide/?theme=light')
  assert.equal(frame.props.style.background, 'var(--dsw-alias-bg-base)')
  modal.props.onClose()
  assert.equal(mod.guideOpen(), false, 'Escape / mask / close button go through onClose')
})

test('the guide follows the app dark theme, not the system', () => {
  const dom = fakeDom()
  dom.body.hasAttribute = name => name === 'data-ds-dark-theme'
  const mod = load()
  mod.openGuide()
  const frame = mod.GuidePanel().children.find(c => c.type === 'iframe')
  assert.equal(frame.props.src, '/eduwork-user-guide/?theme=dark')
  mod.closeGuide()
})

test('unloading the plugin closes an open guide', () => {
  fakeDom()
  const mod = load()
  const { dispose } = applyWith(mod)
  mod.openGuide()
  dispose()
  assert.equal(mod.guideOpen(), false)
})

test('the application menu event opens the guide; unloading stops listening', () => {
  fakeDom()
  const mod = load()
  const effects = []
  applyWith(mod, effects)
  window.fire('eduwork:open-user-guide')
  assert.equal(mod.guideOpen(), true)
  for (const dispose of effects) dispose()
  assert.equal(mod.guideOpen(), false)
  window.fire('eduwork:open-user-guide')
  assert.equal(mod.guideOpen(), false)
})

test('watchFirstRun skips or disconnects the DOM observer once tourSeen is true', () => {
  fakeDom()
  const mod = load()
  let observed = 0
  let disconnected = 0
  let listener
  const alreadySeen = mod.watchFirstRun(seenForm, {
    observe: () => { observed++; return () => { disconnected++ } },
  })
  assert.equal(observed, 0, 'returning user with tourSeen=true should not mount MutationObserver')
  alreadySeen()

  let value = { tourSeen: false }
  const dynamicForm = {
    getSnapshot: () => ({ value }),
    subscribe: fn => { listener = fn; return () => { listener = null } },
    set: async () => {},
  }
  mod.watchFirstRun(dynamicForm, {
    observe: () => { observed++; return () => { disconnected++ } },
  })
  assert.equal(observed, 1)
  assert.equal(disconnected, 0)
  value = { tourSeen: true }
  listener()
  assert.equal(disconnected, 1, 'observer must disconnect immediately once tourSeen becomes true')
  assert.equal(listener, null, 'form subscription must unsubscribe immediately once tourSeen becomes true')
})
