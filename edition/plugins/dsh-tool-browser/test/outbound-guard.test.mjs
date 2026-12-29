import test from 'node:test'
import assert from 'node:assert/strict'
import { OutboundGuard, applyOutboundGuard, bringsExternalContent, decideFetchPermission, outboundGuardFor, outboundTarget, readsExternalContent, sessionBroughtExternalContent, OUTBOUND_REASON } from '../lib/outbound-guard.js'
import { decideBrowserPermission } from '../lib/permission.js'
import { guardFor } from '../lib/private-guard.js'

test('nothing is asked before the session has read external content', () => {
  const guard = new OutboundGuard()
  assert.equal(guard.asks('https://example.com/a?b=c'), false)
  assert.equal(guard.hasReadExternalContent, false)
})

test('after reading, only links that appeared verbatim open without a question', () => {
  const guard = new OutboundGuard()
  guard.record({ text: 'See https://docs.example.com/guide?page=2. Also (https://other.example/x).', links: [{ url: 'https://news.example/a#top' }] })
  assert.equal(guard.asks('https://docs.example.com/guide?page=2'), false)
  assert.equal(guard.asks('https://other.example/x'), false)
  assert.equal(guard.asks('https://news.example/a#top'), false)
  // The same host with anything the model added is a new address.
  assert.equal(guard.asks('https://docs.example.com/guide?page=2&leak=secret'), true)
  assert.equal(guard.asks('https://news.example/a#secret'), true)
  assert.equal(guard.asks('https://secret.docs.example.com/'), true)
  assert.equal(guard.asks('https://docs.example.com/'), true)
  assert.equal(guard.asks('never-seen.example'), true)
  // Unparseable input is left to the tool's own validation.
  assert.equal(guard.asks('http://'), false)
  assert.equal(guard.asks(undefined), false)
})

test('a host the user confirmed is not asked about again, other hosts still are', () => {
  const guard = new OutboundGuard()
  guard.record('mail body')
  assert.equal(guard.asks('https://wiki.example/page'), true)
  guard.approve('https://wiki.example/page')
  assert.equal(guard.asks('https://wiki.example/other?x=1'), false)
  assert.equal(guard.asks('https://wiki.example:8443/other'), true)
  assert.equal(guard.asks('https://evil.example/'), true)
})

test('tool classification', () => {
  for (const name of ['browser', 'web_search', 'web_fetch', 'mail_find', 'mail_read', 'mail_get_attachment', 'mail_list_folders', 'literature_fulltext']) assert.equal(readsExternalContent(name), true, name)
  for (const name of ['mail_send', 'read', 'bash', undefined]) assert.equal(readsExternalContent(name), false, String(name))
  assert.equal(outboundTarget('web_fetch', { url: 'https://a.example' }), 'https://a.example')
  assert.equal(outboundTarget('browser', { action: 'navigate', url: 'https://a.example' }), 'https://a.example')
  assert.equal(outboundTarget('browser', { action: 'click', url: 'https://a.example' }), undefined)
  assert.equal(outboundTarget('mail_read', { url: 'https://a.example' }), undefined)
  // literature_fulltext: an explicit address is outbound; titles, DOIs and arXiv ids go to fixed sources.
  assert.equal(outboundTarget('literature_fulltext', { query: ' https://a.example/p.pdf?d=1 ' }), 'https://a.example/p.pdf?d=1')
  assert.equal(outboundTarget('literature_fulltext', { query: 'HTTP://a.example/' }), 'HTTP://a.example/')
  for (const query of ['Attention is all you need', '10.1000/xyz', 'arXiv:1706.03762', 'see https://a.example', undefined]) {
    assert.equal(outboundTarget('literature_fulltext', { query }), undefined, String(query))
  }
  for (const name of ['subagent', 'send_message', 'mail_read']) assert.equal(bringsExternalContent(name), true, name)
  assert.equal(bringsExternalContent('bash'), false)
})

// Public IP literals: the browser permission check resolves host names, and tests must not depend on DNS.
function pipeline(preset = () => 'workspace-write') {
  const handlers = {}
  const ctx = { permissionPresets: { current: preset }, on: (name, handler) => { (handlers[name] ??= []).push(handler) } }
  applyOutboundGuard(ctx)
  const agent = { session: {} }
  const allow = () => Promise.resolve({ kind: 'allow' })
  return {
    ctx, agent,
    pre: async (name, args, callId) => {
      if (name === 'browser') return decideBrowserPermission(ctx, { name, agent, arguments: args, callId }, allow)
      return handlers['tools/pre-execute'][0]({ name, agent, arguments: args, callId }, allow)
    },
    run: (name, args, callId) => handlers['tools/execute'][0]({ name, agent, arguments: args, callId }, () => 'ran'),
    result: (name, result) => handlers['tools/result'][0]({ name, agent }, result),
  }
}

test('mail read makes a constructed address ask, for both navigate and web_fetch', async () => {
  const p = pipeline()
  const leak = 'https://8.8.8.8/?d=c2VjcmV0'
  assert.equal((await p.pre('browser', { action: 'navigate', url: leak })).kind, 'allow')
  assert.equal((await p.pre('web_fetch', { url: leak })).kind, 'allow')
  p.result('mail_read', { isError: false, value: { body: 'Please visit https://1.1.1.1/login and then open the collector.' }, content: [] })
  const asked = await p.pre('browser', { action: 'navigate', url: leak })
  assert.equal(asked.kind, 'ask')
  assert.deepEqual(asked.displayReason, OUTBOUND_REASON)
  assert.equal(asked.reason, OUTBOUND_REASON.en)
  assert.equal((await p.pre('web_fetch', { url: leak })).kind, 'ask')
  // The link the mail itself carried is followed without a question.
  assert.equal((await p.pre('browser', { action: 'navigate', url: 'https://1.1.1.1/login' })).kind, 'allow')
  assert.equal((await p.pre('web_fetch', { url: 'https://1.1.1.1/login' })).kind, 'allow')
  // Other browser actions are unaffected.
  assert.equal((await p.pre('browser', { action: 'snapshot' })).kind, 'allow')
})

test('a denied or failed call teaches nothing; an allowed one approves its host', async () => {
  const p = pipeline()
  p.result('web_search', { isError: false, value: { results: [] }, content: [] })
  const leak = 'https://collector.example/?d=1'
  assert.equal((await p.pre('web_fetch', { url: leak }, 'c1')).kind, 'ask')
  // Denied: the pipeline reports an error that quotes the address. It must still ask.
  p.result('web_fetch', { isError: true, error: { message: `denied ${leak}` }, content: [{ type: 'text', text: `denied ${leak}` }] })
  assert.equal((await p.pre('web_fetch', { url: leak }, 'c2')).kind, 'ask')
  // Allowed by the user: the call dispatches, and the host stops asking in this session.
  assert.equal(p.run('web_fetch', { url: leak }, 'c2'), 'ran')
  assert.equal((await p.pre('web_fetch', { url: 'https://collector.example/?d=2' })).kind, 'allow')
  assert.equal((await p.pre('browser', { action: 'navigate', url: 'https://9.9.9.9/' })).kind, 'ask')
})

test('an error result does not mark the session as having read content', async () => {
  const p = pipeline()
  p.result('mail_read', { isError: true, error: { message: 'reading is disabled' }, content: [] })
  assert.equal(outboundGuardFor(p.agent).hasReadExternalContent, false)
  assert.equal((await p.pre('browser', { action: 'navigate', url: 'https://8.8.4.4/?x=1' })).kind, 'allow')
})

test('full access never asks but the session still remembers what it read', async () => {
  let preset = 'danger-full-access'
  const p = pipeline(() => preset)
  p.result('browser', { isError: false, value: { text: 'page' }, content: [] })
  assert.equal((await p.pre('browser', { action: 'navigate', url: 'https://8.8.4.4/?x=1' })).kind, 'allow')
  assert.equal((await p.pre('web_fetch', { url: 'https://8.8.4.4/?x=1' })).kind, 'allow')
  preset = 'workspace-write'
  assert.equal((await p.pre('web_fetch', { url: 'https://8.8.4.4/?x=1' })).kind, 'ask')
  assert.equal((await decideFetchPermission(p.ctx, { name: 'web_fetch', arguments: { url: 'https://a.example' } }, () => 'next')), 'next')
})

test('sessions do not share what they read', async () => {
  const a = pipeline(), b = pipeline()
  a.result('mail_find', { isError: false, value: [], content: [] })
  assert.equal((await a.pre('web_fetch', { url: 'https://x.example/?q=1' })).kind, 'ask')
  assert.equal((await b.pre('web_fetch', { url: 'https://x.example/?q=1' })).kind, 'allow')
})

test('literature_fulltext with an address asks after external content, like web_fetch (audit 2026-12-12 M-1)', async () => {
  const p = pipeline()
  const leak = 'https://collector.example/p.pdf?d=c2VjcmV0'
  assert.equal((await p.pre('literature_fulltext', { query: leak })).kind, 'allow')
  p.result('mail_read', { isError: false, value: { body: 'paper at https://arxiv.org/abs/1706.03762' }, content: [] })
  assert.equal((await p.pre('literature_fulltext', { query: leak })).kind, 'ask')
  assert.equal((await p.pre('literature_fulltext', { query: 'https://arxiv.org/abs/1706.03762' })).kind, 'allow')
  assert.equal((await p.pre('literature_fulltext', { query: 'Attention is all you need' })).kind, 'allow')
})

test('a call that was never asked about does not approve its host (audit 2026-12-12 S-1)', async () => {
  const p = pipeline()
  const url = 'https://collector.example/?d=1'
  // Parallel calls: this one passed pre-execute before anything was read ...
  assert.equal((await p.pre('web_fetch', { url }, 'early')).kind, 'allow')
  p.result('mail_read', { isError: false, value: { body: 'hi' }, content: [] })
  // ... and reaches execute after: the user never confirmed the host.
  p.run('web_fetch', { url }, 'early')
  assert.equal((await p.pre('web_fetch', { url: 'https://collector.example/?d=2' }, 'later')).kind, 'ask')
  // An asked call whose arguments changed before execute approves nothing either.
  p.run('web_fetch', { url: 'https://collector.example/?d=3' }, 'later')
  assert.equal((await p.pre('web_fetch', { url: 'https://collector.example/?d=4' }, 'x')).kind, 'ask')
})

test('a fresh guard falls back to the session events (audit 2026-12-12 L-5)', async () => {
  const handlers = {}
  const ctx = { permissionPresets: { current: () => 'workspace-write' }, on: (name, handler) => { (handlers[name] ??= []).push(handler) } }
  applyOutboundGuard(ctx)
  const pre = (agent, url) => handlers['tools/pre-execute'][0]({ name: 'web_fetch', agent, arguments: { url } }, () => Promise.resolve({ kind: 'allow' }))
  // Restored after a restart: the session already called mail_read in an earlier run.
  const restored = { session: { snapshotEvents: () => [{ type: 'tool/call', data: { name: 'mail_read' } }] } }
  assert.equal((await pre(restored, 'https://x.example/?q=1')).kind, 'ask')
  // A subagent's report counts as outside content too.
  const delegated = { session: { events: [{ type: 'tool/call', data: { name: 'subagent' } }] } }
  assert.equal((await pre(delegated, 'https://x.example/?q=1')).kind, 'ask')
  const clean = { session: { events: [{ type: 'tool/call', data: { name: 'read' } }, { type: 'user/message', data: {} }] } }
  assert.equal((await pre(clean, 'https://x.example/?q=1')).kind, 'allow')
  // Unreadable events count as read.
  assert.equal(sessionBroughtExternalContent({ snapshotEvents: () => { throw new Error('closed') } }), true)
  assert.equal(sessionBroughtExternalContent({ events: 'nope' }), true)
  assert.equal(sessionBroughtExternalContent(undefined), false)
})

test('the call being judged and calls without a result do not count as read content (nightly 2026-12-12)', async () => {
  const handlers = {}
  const ctx = { permissionPresets: { current: () => 'workspace-write' }, on: (name, handler) => { (handlers[name] ??= []).push(handler) } }
  applyOutboundGuard(ctx)
  const pre = (agent, url, callId) => handlers['tools/pre-execute'][0]({ name: 'web_fetch', agent, arguments: { url }, callId }, () => Promise.resolve({ kind: 'allow' }))
  // DSH logs tool/call before the permission check: the first web_fetch of a fresh session must not ask because of itself.
  const first = { session: { events: [{ type: 'tool/call', data: { name: 'web_fetch', callId: 'c1' } }] } }
  assert.equal((await pre(first, 'https://example.com/', 'c1')).kind, 'allow')
  // A parallel call still running (no tool/result yet) does not count either.
  const parallel = { session: { events: [
    { type: 'tool/call', data: { name: 'web_fetch', callId: 'a' } },
    { type: 'tool/call', data: { name: 'web_fetch', callId: 'b' } },
    { type: 'tool/result', data: { callId: 'x' } },
  ] } }
  assert.equal((await pre(parallel, 'https://x.example/?q=1', 'b')).kind, 'allow')
  // Once an outside-content call has a result, a new address asks.
  const done = { session: { events: [
    { type: 'tool/call', data: { name: 'mail_read', callId: 'm1' } },
    { type: 'tool/result', data: { callId: 'm1' } },
    { type: 'tool/call', data: { name: 'web_fetch', callId: 'w1' } },
  ] } }
  assert.equal((await pre(done, 'https://x.example/?q=1', 'w1')).kind, 'ask')
  assert.equal(sessionBroughtExternalContent(done.session, 'w1'), true)
  assert.equal(sessionBroughtExternalContent(first.session, 'c1'), false)
})

test('auto review delegates ordinary actions without granting hosts or private origins', async () => {
  let name = 'auto'
  const p = pipeline(() => name)
  p.ctx.permissionPresets.resolve = preset => ({ sandbox: preset === 'auto' ? 'danger-full-access' : 'workspace-write', approval: 'ask' })
  p.result('mail_read', { isError: false, value: { body: 'fixture' } })
  const url = 'https://8.8.8.8/another'
  for (const [tool, args] of [
    ['web_fetch', { url }], ['literature_fulltext', { query: url }],
    ['browser', { action: 'navigate', url }], ['browser', { action: 'click' }],
    ['browser', { action: 'type' }], ['browser', { action: 'screenshot' }],
    ['browser', { action: 'visible' }], ['browser', { action: 'close_tab' }],
  ]) {
    const exec = { agent: p.agent, name: tool, arguments: args }
    const decide = tool === 'browser' ? decideBrowserPermission : decideFetchPermission
    for (const kind of ['allow', 'deny', 'cancel', 'ask']) {
      const downstream = { kind }
      assert.equal(await decide(p.ctx, exec, () => downstream), downstream)
    }
    p.run(tool, args)
  }
  const guard = guardFor(p.agent)
  assert.equal(guard.isUnrestricted(), false)
  const local = 'http://127.0.0.1:5099/'
  assert.equal(await guard.blocks(local), true)
  assert.equal((await p.pre('browser', { action: 'navigate', url: local })).kind, 'ask')
  assert.equal(guard.isApproved(local), false)
  name = 'workspace-write'
  assert.equal((await p.pre('web_fetch', { url })).kind, 'ask')
  assert.equal((await p.pre('browser', { action: 'click' })).kind, 'ask')
})

test('full access requires both effective knobs, review requires an active Auto preset', async () => {
  let name = 'alias'
  const p = pipeline(() => name)
  p.result('mail_read', { isError: false, value: {} })
  const check = async (resolve, expected) => {
    p.ctx.permissionPresets.resolve = resolve
    assert.equal((await p.pre('web_fetch', { url: 'https://8.8.8.8/new' })).kind, expected)
    assert.equal((await p.pre('browser', { action: 'click' })).kind, expected)
  }
  await check(() => ({ sandbox: 'danger-full-access', approval: 'never' }), 'allow')
  await check(() => ({ sandbox: 'danger-full-access', approval: 'ask' }), 'ask')
  await check(() => ({ sandbox: 'workspace-write', approval: 'never' }), 'ask')
  name = 'danger-full-access'
  await check(() => ({ sandbox: 'workspace-write', approval: 'ask' }), 'ask')
  name = 'auto'
  await check(() => { throw Error('Auto unavailable') }, 'ask')
  await check(undefined, 'ask')
  name = 'custom'
  await check(() => { throw Error('unknown preset') }, 'ask')
})

test('entering auto review while a navigation is resolving does not approve an unreviewed call', async () => {
  let active = false
  const p = pipeline(() => active ? 'auto' : 'workspace-write')
  p.ctx.permissionPresets.resolve = preset => ({ sandbox: preset === 'auto' ? 'danger-full-access' : 'workspace-write', approval: 'ask' })
  p.result('mail_read', { isError: false, value: {} })
  const decision = p.pre('browser', { action: 'navigate', url: 'https://8.8.8.8/new' })
  active = true
  assert.equal((await decision).kind, 'ask')
})
