// 个人模型的底部提示：没有可用模型时提示去添加并能打开「设置 → 模型」；这次运行中有了默认模型时提示一次已设好。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'

const feed = initial => {
  let value = initial
  const listeners = new Set()
  return { get: () => value, set(next) { value = next; for (const listener of listeners) listener(next) }, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) } }
}

async function renderBanner(t, personal) {
  const dom = new JSDOM('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>', { url: 'https://app.example/' })
  const previous = Object.fromEntries(['window', 'document', 'localStorage', 'MutationObserver', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'localStorage', { value: dom.window.localStorage, configurable: true })
  let loaded
  dom.window.__ModuleLoader__ = { load: entry => { loaded = entry.factory(name => { if (name === 'react') return React; throw Error(name) }) } }
  new Function('window', readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8'))(dom.window)
  const container = document.getElementById('root'), root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key] }
    dom.window.close()
  })
  await act(async () => { root.render(React.createElement(loaded.OrgBanner, { banners: feed(null), issues: feed(null), personal })) })
  return container
}

test('个人模型还没有可用模型：底部提示去添加，按钮打开「设置 → 模型」', async t => {
  const opened = []
  const personal = Object.assign(feed({ available: true, active: true, model: null }), { openSettings: page => opened.push(page) })
  const container = await renderBanner(t, personal)
  const strip = container.querySelector('[data-tokenworks-personal-banner="no-model"]')
  assert.ok(strip)
  assert.match(strip.textContent, /还没有可用的模型/)
  await act(async () => strip.querySelector('button').click())
  assert.deepEqual(opened, ['models'])
})

test('有了默认模型后提示一次已设好，8 秒后消失；学校模式和一开始就有模型时都不提示', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const personal = feed({ available: true, active: true, model: null })
  const container = await renderBanner(t, personal)
  await act(async () => personal.set({ available: true, active: true, model: 'deepseek-chat' }))
  const strip = container.querySelector('[data-tokenworks-personal-banner="adopted"]')
  assert.ok(strip)
  assert.match(strip.textContent, /已把 deepseek-chat 设为默认模型/)
  assert.equal(container.querySelector('[data-tokenworks-personal-banner="no-model"]'), null)
  await act(async () => t.mock.timers.tick(8_000))
  assert.equal(container.querySelector('[data-tokenworks-personal-banner]'), null)
  await act(async () => personal.set({ available: true, active: false }))
  assert.equal(container.querySelector('[data-tokenworks-personal-banner]'), null)
})

test('启动时已经有个人默认模型：不提示「已设为默认」', async t => {
  const container = await renderBanner(t, feed({ available: true, active: true, model: 'kimi-k2' }))
  assert.equal(container.querySelector('[data-tokenworks-personal-banner]'), null)
})
