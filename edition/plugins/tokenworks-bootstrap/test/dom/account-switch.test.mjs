// 换账号提示：账号与上次不同时挡住界面；「继续使用」记下已读，「退出登录」回到登录页且提示留到下次登录。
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

async function renderNotice(t, props, lang = 'zh-CN') {
  const dom = new JSDOM(`<!doctype html><html lang="${lang}"><body><div id="root"></div></body></html>`, { url: 'https://app.example/' })
  const previous = Object.fromEntries(['window', 'document', 'localStorage', 'MutationObserver', 'Event', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, MutationObserver: dom.window.MutationObserver, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true })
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
  await act(async () => { root.render(React.createElement(loaded.AccountSwitchNotice, props)) })
  return { container, window: dom.window }
}

const ok = value => ({ ok: true, value })

test('账号没变：什么都不显示', async t => {
  const { container } = await renderNotice(t, { account: {}, feed: feed(null), shared: { accounts: null } })
  assert.equal(container.querySelector('[data-tokenworks-account-switch]'), null)
})

test('换了账号：说明本机留着别人的数据和已清理的内容；继续使用后记下已读并消失', async t => {
  const calls = []
  const state = feed('switched')
  const account = { dismissAccountSwitch: async () => { calls.push('dismiss'); return ok({ switched: false }) } }
  const { container } = await renderNotice(t, { account, feed: state, shared: { accounts: null } })
  const notice = container.querySelector('[data-tokenworks-account-switch]')
  assert.ok(notice)
  assert.ok(notice.querySelector('[role="alertdialog"]'))
  assert.match(notice.textContent, /其他账号的使用记录/)
  assert.match(notice.textContent, /微信绑定和邮箱授权码已自动清除/)
  assert.match(notice.textContent, /独立的系统账户/)
  await act(async () => notice.querySelector('[data-tokenworks-account-switch-continue]').click())
  assert.deepEqual(calls, ['dismiss'])
  assert.equal(state.get(), null)
  assert.equal(container.querySelector('[data-tokenworks-account-switch]'), null)
})

test('没保存上：提示留着并说明重试', async t => {
  const state = feed('switched')
  const account = { dismissAccountSwitch: async () => ({ ok: false, error: { code: 'gateway/internal', message: 'x' } }) }
  const { container } = await renderNotice(t, { account, feed: state, shared: { accounts: null } })
  await act(async () => container.querySelector('[data-tokenworks-account-switch-continue]').click())
  assert.equal(state.get(), 'switched')
  assert.match(container.querySelector('[role="alert"]').textContent, /没有保存/)
})

test('退出登录：不记已读（下次登录还提示），调用登录服务退出并通知登录页', async t => {
  const calls = [], events = []
  const state = feed('switched')
  const account = { dismissAccountSwitch: async () => { calls.push('dismiss'); return ok({ switched: false }) } }
  const accounts = { logout: async profile => { calls.push(`logout:${profile}`); return ok(null) } }
  const { container, window } = await renderNotice(t, { account, feed: state, shared: { accounts } })
  window.addEventListener('tokenworks:signed-out', () => events.push('signed-out'))
  await act(async () => container.querySelector('[data-tokenworks-account-switch-signout]').click())
  assert.deepEqual(calls, ['logout:ustc'])
  assert.deepEqual(events, ['signed-out'])
  assert.equal(container.querySelector('[data-tokenworks-account-switch]'), null)
})

test('英文界面', async t => {
  const { container } = await renderNotice(t, { account: {}, feed: feed('switched'), shared: { accounts: null } }, 'en')
  assert.match(container.textContent, /another account's history/)
  assert.match(container.textContent, /Continue/)
})
