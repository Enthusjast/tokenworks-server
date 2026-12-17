import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { decode, reference } from '../src/client/reference.js'
import { projectAnnotations } from '../src/protocol.js'

const t = key => ({ notePrefix: '批注：', noted: '批注', invalid: 'invalid' })[key] ?? key

test('long quotations survive reference serialization without truncation', () => {
  const quote = '完整原文🙂'.repeat(1000) + '\n末尾标记'
  const value = reference(quote, '备注', t)
  assert.equal(decode(value.ref).quote, quote)
  assert.ok(value.clipboardText.includes('末尾标记'))
})

test('live selection preserves its captured source context through draft and model serialization', async () => {
  const context = { before: 'before', after: 'after', snapshot: 'partial reply plus surrounding generated text' }
  const value = reference('partial reply', '', t, undefined, context)
  assert.deepEqual(decode(value.ref).context, context)
  const { fragment, prepareMessage } = await import('../src/protocol.js')
  const encoded = fragment(decode(value.ref))
  assert.equal(projectAnnotations(encoded).items[0].context.snapshot, context.snapshot)
  const message = { id: 'fixture', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: encoded }] }
  assert.ok(JSON.stringify(prepareMessage(message)).includes('surrounding generated text'))
  const tooLong = reference('quote', '', t, undefined, { before: '', after: '', snapshot: 'x'.repeat(100_001) })
  assert.equal(decode(tooLong.ref).context.snapshot, undefined)
})

test('bundle only registers the display of sent annotations; no selection, composer or reply-tail UI', async () => {
  let factory
  const window = { __ModuleLoader__: { load: entry => { factory = entry.factory } } }
  vm.runInNewContext(await readFile(new URL('../lib/client.js', import.meta.url), 'utf8'), { window })
  const React = { createElement: () => null, useState() {} }
  const plugin = factory(name => ({ react: { default: React, ...React } })[name])
  const rules = [], slots = [], injected = []
  const scope = {
    effect: run => run(),
    uiConversation: { userText: { register: rule => { rules.push(rule.id) } } },
    slots: { inject: (name, run) => { injected.push(name); run() }, register: seat => { slots.push(seat.name) } },
  }
  const provided = []
  plugin.apply({
    effect: run => run(), provide: name => { provided.push(name) },
    locale: { register() {}, bind: () => key => key },
    inject: (names, run) => { assert.equal([...names].join(), 'uiConversation,slots'); run(scope) },
  })
  assert.deepEqual(rules, ['eduwork.annotation.sent'])
  assert.deepEqual(injected, ['conversation.user.text.node'])
  assert.deepEqual(slots, ['conversation.user.text.node'])
  assert.deepEqual(provided, [])
  assert.equal([...plugin.inject].join(), 'locale')
})
