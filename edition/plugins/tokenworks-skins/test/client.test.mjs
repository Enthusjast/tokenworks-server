// 客户端产物：设置行接线、切换属性、设置未加载时不覆盖首屏属性。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

function setup(initial) {
  const attrs = { 'data-tw-skin': 'sakura' }
  globalThis.document = { documentElement: { lang: 'zh-CN', setAttribute: (k, v) => { attrs[k] = v } } }
  let loaded
  const react = { createElement: (...args) => ({ args }), useSyncExternalStore: (_subscribe, get) => get() }
  new Function('window', source)({ __ModuleLoader__: { load: entry => { loaded = entry.factory(name => { if (name === 'react') return react; throw new Error(name) }) } } })
  let value = initial
  const listeners = new Set()
  const writes = []
  const form = {
    getSnapshot: () => ({ value }),
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
    set: async (field, next) => { writes.push([field, next]); value = { ...value, [field]: next }; listeners.forEach(fn => fn()) },
  }
  const effects = []
  const slots = []
  const ctx = {
    configForms: { get: id => { assert.equal(id, 'tokenworks-skins'); return form } },
    effect: (fn) => effects.push(fn()),
    slots: { inject: (_name, fn) => fn(), register: (entry, component) => { slots.push({ entry, component }); return () => {} } },
  }
  loaded.apply(ctx)
  return { attrs, form, writes, slots, effects, setValue: v => { value = v; listeners.forEach(fn => fn()) } }
}

test('keeps the boot attribute until settings load, then follows the saved skin', () => {
  const s = setup(undefined)
  assert.equal(s.attrs['data-tw-skin'], 'sakura')
  s.setValue({ skin: 'lake-teal' })
  assert.equal(s.attrs['data-tw-skin'], 'lake-teal')
})

test('registers one General row whose buttons switch and save the skin', async () => {
  const s = setup({ skin: 'default' })
  assert.equal(s.slots.length, 1)
  const { entry, component } = s.slots[0]
  assert.equal(entry.name, 'settings.general.item')
  const tree = component(entry.inject())
  const buttons = tree.args[3].args.slice(2)
  assert.deepEqual(buttons.map(b => b.args[1].key), ['default', 'ustc-blue', 'lake-teal', 'sakura'])
  assert.equal(buttons[0].args[1]['aria-pressed'], true)
  buttons[1].args[1].onClick()
  assert.equal(s.attrs['data-tw-skin'], 'ustc-blue')
  await new Promise(r => setImmediate(r))
  assert.deepEqual(s.writes, [['skin', 'ustc-blue']])
})

test('an unknown saved value falls back to the default palette', () => {
  const s = setup({ skin: 'neon' })
  assert.equal(s.attrs['data-tw-skin'], 'ustc-blue')
})

test('unloading the plugin restores the DSH palette', () => {
  const s = setup({ skin: 'sakura' })
  for (const dispose of s.effects) dispose?.()
  assert.equal(s.attrs['data-tw-skin'], 'default')
})
