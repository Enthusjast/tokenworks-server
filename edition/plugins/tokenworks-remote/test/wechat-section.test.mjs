import test from 'node:test'
import assert from 'node:assert/strict'
import { wechatSectionSource } from '../lib/wechat-section.js'

function ledger() {
  let entries = []
  const listeners = new Set()
  return {
    entries: key => key === 'settings.section' ? entries : [],
    subscribe(key, listener) { assert.equal(key, 'settings.section'); listeners.add(listener); return () => listeners.delete(listener) },
    set(next) { entries = next; for (const listener of [...listeners]) listener() },
  }
}
const locale = { bind: ns => key => `${ns}:${key}` }

test('the WeChat settings page is picked from the settings ledger, bound to its own dictionary, and the snapshot stays stable', () => {
  const slots = ledger()
  const source = wechatSectionSource(slots, locale)
  assert.equal(source.current(), undefined, '微信停用时没有')
  let calls = 0
  const off = source.subscribe(() => { calls += 1 })
  const WechatSection = () => null
  slots.set([{ options: { id: 'general' }, component: () => null }, { options: { id: 'wechat' }, component: WechatSection, locale: 'eduwork.wechat' }])
  assert.equal(calls, 1)
  const first = source.current()
  assert.equal(first.component, WechatSection)
  assert.equal(first.t('nav'), 'eduwork.wechat:nav')
  assert.equal(source.current(), first, 'useSyncExternalStore 要求快照不变时是同一个对象')
  slots.set([])
  assert.equal(source.current(), undefined, '微信被停用后消失')
  off()
  slots.set([{ options: { id: 'wechat' }, component: WechatSection }])
  assert.equal(calls, 2, '取消订阅后不再通知')
  assert.equal(source.current().t('x'), 'x', '没有词典时原样返回')
})
