// 客户端产物：模块 id、注入清单、命令行、状态槽位与中英字典。
//
// 产物是给 DSH 客户端模块加载器的闭包工厂（`window.__ModuleLoader__.load`），
// 不能直接 import，所以这里按加载器的方式执行它：替换 __ModuleLoader__ 拿到
// factory，再用假 require 提供加载器会注入的模块。断言的都是“接线”而不是渲染：
// 渲染和打印流程由 dev 包里的实机验收负责。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

/** 加载器为这个包注入的模块，顺序无关。 */
const EXPECTED_REQUIRES = [
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-primitives',
  'react/jsx-runtime',
]

/**
 * DSH 平台模块（`packages/client/web/src/platform.ts` 的 PLATFORM_MODULES）：
 * 加载器对每个动态包无条件提供，不需要写进 `dsh.client.inject`。清单跟着
 * DSH 升级复查：多写会把不存在的客户端模块拉进依赖边，少写则 require 落空。
 */
const PLATFORM_MODULES = new Set([
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
  'zod', '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
])

/** 假快照仓库：控制器只用到 set，其余留给槽位读取。 */
function fakeStore(initial) {
  let value = initial
  return {
    getSnapshot: () => value,
    subscribe: () => () => {},
    set: next => { value = next },
    update: mutator => { value = mutator(value) },
  }
}

/**
 * 执行产物，返回模块 id 与导出的半部。
 * @returns {{ id: string, module: Record<string, unknown> }}
 */
function loadBundle() {
  let loaded = null
  const requireStub = name => {
    if (name === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: initial => fakeStore(initial) }
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { Toast: () => null }
    if (name === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'Fragment' }
    throw new Error(`unexpected require: ${name}`)
  }
  const window = {
    __ModuleLoader__: {
      load: entry => { loaded = { id: entry.id, module: entry.factory(requireStub) } },
    },
  }
  new Function('window', source)(window)
  if (loaded === null) throw new Error('ModuleLoader.load 未被调用')
  return loaded
}

/** 浏览器上下文的最小替身：只实现 apply 真正读到的服务。 */
function fakeContext({ binding } = {}) {
  const commands = []
  const slots = []
  const locales = new Map()
  const ctx = {
    effect: run => { run() },
    locale: {
      register: (namespace, dictionaries) => { locales.set(namespace, dictionaries) },
      bind: namespace => key => {
        const dictionaries = locales.get(namespace)
        if (dictionaries === undefined || !(key in dictionaries.zh)) throw new Error(`缺少文案：${namespace}.${key}`)
        return dictionaries.zh[key]
      },
    },
    commandUi: { register: entry => { commands.push(entry) } },
    slots: {
      inject: (name, contribute) => { contribute() },
      register: (entry, component) => { slots.push({ entry, component }) },
    },
    sessions: {
      binding: sessionId => (binding !== undefined && binding.sessionId === sessionId ? binding : undefined),
    },
  }
  return { ctx, commands, slots, locales }
}

test('产物是 ModuleLoader 闭包工厂，id 与包名一致', () => {
  const { id, module } = loadBundle()
  assert.equal(id, '@ustc/dsh-export-pdf')
  assert.equal(id, manifest.name)
  assert.equal(module.name, 'export-pdf')
  assert.equal(typeof module.apply, 'function')
  assert.deepEqual(module.inject, ['commandUi', 'locale', 'sessions', 'slots'])
})

test('外部依赖只有加载器注入的三个模块', () => {
  const required = [...new Set([...source.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1]))].sort()
  assert.deepEqual(required, [...EXPECTED_REQUIRES].sort())
  // 非平台模块必须写进清单，否则加载器不会提供它。
  for (const specifier of required) {
    if (PLATFORM_MODULES.has(specifier)) continue
    assert.ok(manifest.dsh.client.inject.includes(specifier), `清单缺少注入：${specifier}`)
  }
})

test('apply 注册中英字典，并让命令文案走翻译', () => {
  const { ctx, locales } = fakeContext()
  const { module } = loadBundle()
  module.apply(ctx)
  const dictionaries = locales.get('exportPdf')
  assert.ok(dictionaries !== undefined, '未注册 exportPdf 字典')
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort())
  assert.ok(dictionaries.zh['command.label'].length > 0)
  assert.ok(dictionaries.en['command.label'].length > 0)
  assert.notEqual(dictionaries.zh['command.label'], dictionaries.en['command.label'])
})

test('apply 注册唯一的 printpdf 命令行，并按会话绑定门控', () => {
  const binding = { sessionId: 'session-1', session: {}, eventSource: {}, ctx: {} }
  const { ctx, commands } = fakeContext({ binding })
  loadBundle().module.apply(ctx)
  assert.equal(commands.length, 1)
  const [command] = commands
  assert.equal(command.name, 'printpdf')
  assert.equal(command.label(), '打印 PDF')
  assert.equal(typeof command.description(), 'string')
  assert.ok(command.description().length > 0)
  assert.notEqual(command.icon, undefined)
  assert.equal(command.ui.kind, 'action')
  assert.equal(typeof command.ui.run, 'function')
  assert.equal(command.available({ sessionId: 'session-1' }), true)
  assert.equal(command.available({ sessionId: 'session-2' }), false)
})

test('apply 注册一个状态槽位，暴露进度快照与关闭动作', () => {
  const { ctx, slots } = fakeContext()
  loadBundle().module.apply(ctx)
  assert.equal(slots.length, 1)
  const [{ entry, component }] = slots
  assert.equal(entry.name, 'shell.overlay')
  assert.equal(entry.id, 'export-pdf-status')
  assert.equal(entry.locale, 'exportPdf')
  assert.equal(typeof component, 'function')
  const injected = entry.inject()
  assert.equal(injected.hooks.status.getSnapshot().phase, 'idle')
  assert.equal(typeof injected.dismiss, 'function')
})

/** 轻量 DOM 替身，覆盖 printRegion 克隆、SVG id 命名空间改写与会话切换中止。 */
function createMiniDom() {
  class MiniElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase()
      this._attrs = new Map()
      this.children = []
      this.parentElement = null
      this.textContent = ''
      this.style = {}
      this.inert = false
      this.complete = true
      this._listeners = new Map()
    }
    get id() { return this._attrs.get('id')?.value ?? '' }
    set id(v) { this.setAttribute('id', v) }
    get className() { return this._attrs.get('class')?.value ?? '' }
    set className(v) { this.setAttribute('class', v) }
    get attributes() { return [...this._attrs.values()] }
    setAttribute(name, value) { this._attrs.set(name, { name, value: String(value), namespaceURI: null }) }
    setAttributeNS(ns, name, value) { this._attrs.set(name, { name, value: String(value), namespaceURI: ns }) }
    getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name).value : null }
    hasAttribute(name) { return this._attrs.has(name) }
    removeAttribute(name) { this._attrs.delete(name) }
    appendChild(child) {
      child.parentElement = this
      this.children.push(child)
      return child
    }
    remove() {
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this)
        if (idx >= 0) this.parentElement.children.splice(idx, 1)
        this.parentElement = null
      }
    }
    contains(node) {
      for (let cur = node; cur !== null; cur = cur.parentElement) if (cur === this) return true
      return false
    }
    cloneNode(deep = false) {
      const copy = new MiniElement(this.tagName)
      for (const [k, v] of this._attrs) copy._attrs.set(k, { ...v })
      copy.textContent = this.textContent
      copy.complete = this.complete
      if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true))
      return copy
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set())
      this._listeners.get(type).add(fn)
    }
    removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn) }
    _matches(selector) {
      if (selector === '*') return true
      if (selector === '[id]') return this.hasAttribute('id')
      if (selector === '[data-chat-flow]') return this.hasAttribute('data-chat-flow')
      if (selector === '[data-conversation-region="chat"]') return this.getAttribute('data-conversation-region') === 'chat'
      if (selector === 'img') return this.tagName === 'IMG'
      if (selector === 'button') return this.tagName === 'BUTTON'
      if (selector === 'svg') return this.tagName === 'SVG'
      if (selector.includes(',')) return selector.split(',').some(part => this._matches(part.trim()))
      if (selector === '[role="tooltip"]') return this.getAttribute('role') === 'tooltip'
      if (selector === '[role="menu"]') return this.getAttribute('role') === 'menu'
      if (selector === '[data-chat-turn-spacer]') return this.hasAttribute('data-chat-turn-spacer')
      return false
    }
    querySelectorAll(selector) {
      const out = []
      const walk = (node) => {
        for (const child of node.children) {
          if (child._matches(selector)) out.push(child)
          walk(child)
        }
      }
      walk(this)
      return out
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  }
  const head = new MiniElement('head')
  const body = new MiniElement('body')
  const doc = {
    head,
    body,
    images: [],
    fonts: { ready: Promise.resolve() },
    createElement: tag => new MiniElement(tag),
    querySelector: sel => body.querySelector(sel),
  }
  const winListeners = new Map()
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    requestAnimationFrame: cb => setTimeout(cb, 0),
    setTimeout,
    clearTimeout,
  }
  return { MiniElement, doc, win }
}

function loadBundleWithEnv(win, doc) {
  let loaded = null
  const requireStub = name => {
    if (name === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: initial => fakeStore(initial) }
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { Toast: () => null }
    if (name === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'Fragment' }
    throw new Error(`unexpected require: ${name}`)
  }
  win.__ModuleLoader__ = {
    load: entry => { loaded = { id: entry.id, module: entry.factory(requireStub) } },
  }
  new Function('window', 'document', source)(win, doc)
  return loaded
}

test('桌面原生 PDF 导出会为克隆 SVG 重命名 ID 与引用，避免命中隐藏原节点', async () => {
  const { doc, win } = createMiniDom()
  const region = doc.createElement('div')
  region.setAttribute('data-conversation-region', 'chat')
  const flow = doc.createElement('div')
  flow.setAttribute('data-chat-flow', '')
  const svg = doc.createElement('svg')
  svg.setAttribute('id', 'dsh-mermaid-1')
  const styleEl = doc.createElement('style')
  styleEl.textContent = '#dsh-mermaid-1 .edge { stroke: #ff00aa; marker-end: url(#arrow); }'
  const marker = doc.createElement('marker')
  marker.setAttribute('id', 'arrow')
  const path = doc.createElement('path')
  path.setAttribute('marker-end', 'URL( #arrow )')
  const useEl = doc.createElement('use')
  useEl.setAttribute('href', '#arrow')
  svg.appendChild(styleEl)
  svg.appendChild(marker)
  svg.appendChild(path)
  svg.appendChild(useEl)
  flow.appendChild(svg)
  region.appendChild(flow)
  doc.body.appendChild(region)

  let capturedClone = null
  win.dshDesktop = {
    async saveConversationPdf() {
      capturedClone = doc.body.children.find(el => el.className === 'dsh-export-doc')
      return true
    },
  }

  let currentSession = 'session-1'
  const binding = {
    sessionId: 'session-1',
    session: { getSnapshot: () => ({ running: false, hasMore: false }), loadOlder: async () => {} },
    eventSource: { getSnapshot: () => ({ entries: [] }) },
    ctx: {},
  }
  const { ctx, commands, slots } = fakeContext({ binding })
  ctx.sessions.list = { getSnapshot: () => ({ current: currentSession }) }
  loadBundleWithEnv(win, doc).module.apply(ctx)

  commands[0].ui.run({ sessionId: 'session-1' })
  await new Promise(resolve => setTimeout(resolve, 60))

  assert.ok(capturedClone !== null, '应插入克隆容器并调用 saveConversationPdf')
  const clonedSvg = capturedClone.querySelector('svg')
  assert.match(clonedSvg.getAttribute('id'), /^dsh-pdf-\d+-dsh-mermaid-1$/)
  const prefix = clonedSvg.getAttribute('id').replace('dsh-mermaid-1', '')
  const clonedMarker = clonedSvg.children[1]
  const clonedPath = clonedSvg.children[2]
  const clonedUse = clonedSvg.children[3]
  const clonedStyle = clonedSvg.children[0]
  assert.equal(clonedMarker.getAttribute('id'), `${prefix}arrow`)
  assert.equal(clonedPath.getAttribute('marker-end'), `url(#${prefix}arrow)`)
  assert.equal(clonedUse.getAttribute('href'), `#${prefix}arrow`)
  assert.ok(clonedStyle.textContent.includes(`#${prefix}dsh-mermaid-1`), '应改写 <style> 中的 SVG ID 选择器')
  assert.ok(clonedStyle.textContent.includes(`url(#${prefix}arrow)`), '应改写 <style> 中的 url(#id)')
  assert.ok(clonedStyle.textContent.includes('#ff00aa'), '不应误伤十六进制颜色')
  assert.equal(svg.getAttribute('id'), 'dsh-mermaid-1', '原节点 ID 保持不变')
  assert.equal(slots[0].entry.inject().hooks.status.getSnapshot().phase, 'done')
})

test('回填历史期间切换会话时立即中止导出，不会误导出新会话', async () => {
  const { doc, win } = createMiniDom()
  const region = doc.createElement('div')
  region.setAttribute('data-conversation-region', 'chat')
  const flow = doc.createElement('div')
  flow.setAttribute('data-chat-flow', '')
  region.appendChild(flow)
  doc.body.appendChild(region)

  let pdfSaved = false
  win.dshDesktop = {
    async saveConversationPdf() {
      pdfSaved = true
      return true
    },
  }

  let currentSession = 'session-1'
  let hasMore = true
  const entries = [1]
  const binding = {
    sessionId: 'session-1',
    session: {
      getSnapshot: () => ({ running: false, hasMore }),
      loadOlder: async () => {
        entries.push(2)
        hasMore = false
        currentSession = 'session-2'
      },
    },
    eventSource: { getSnapshot: () => ({ entries }) },
    ctx: {},
  }
  const { ctx, commands, slots } = fakeContext({ binding })
  ctx.sessions.list = { getSnapshot: () => ({ current: currentSession }) }
  loadBundleWithEnv(win, doc).module.apply(ctx)

  commands[0].ui.run({ sessionId: 'session-1' })
  await new Promise(resolve => setTimeout(resolve, 60))

  assert.equal(pdfSaved, false, '切换会话后不得继续调用打印/导出')
  const snap = slots[0].entry.inject().hooks.status.getSnapshot()
  assert.equal(snap.phase, 'error')
  assert.equal(snap.key, 'error.noSession')
})

test('官方 DSH retainedBy.mainView 降为 0 时即使 binding 仍保留也中止导出', async () => {
  const { doc, win } = createMiniDom()
  const region = doc.createElement('div')
  region.setAttribute('data-conversation-region', 'chat')
  const flow = doc.createElement('div')
  flow.setAttribute('data-chat-flow', '')
  region.appendChild(flow)
  doc.body.appendChild(region)

  let pdfSaved = false
  win.dshDesktop = {
    async saveConversationPdf() {
      pdfSaved = true
      return true
    },
  }

  let mainViewCount = 1
  let hasMore = true
  const entries = [1]
  const binding = {
    sessionId: 'session-1',
    session: {
      getSnapshot: () => ({ running: false, hasMore }),
      loadOlder: async () => {
        entries.push(2)
        hasMore = false
        mainViewCount = 0
      },
    },
    eventSource: { getSnapshot: () => ({ entries }) },
    ctx: {},
  }
  const { ctx, commands, slots } = fakeContext({ binding })
  ctx.sessions.list = {
    getSnapshot: () => ({ byId: { 'session-1': { retainedBy: { mainView: mainViewCount } } } }),
  }
  loadBundleWithEnv(win, doc).module.apply(ctx)

  commands[0].ui.run({ sessionId: 'session-1' })
  await new Promise(resolve => setTimeout(resolve, 60))

  assert.equal(pdfSaved, false, '主视图切换后不得继续导出')
  const snap = slots[0].entry.inject().hooks.status.getSnapshot()
  assert.equal(snap.phase, 'error')
  assert.equal(snap.key, 'error.noSession')
})
