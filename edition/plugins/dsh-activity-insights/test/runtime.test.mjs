import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Activity from '../lib/index.js'
import ProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { activityModel } from '../src/client/model.js'

async function fixture(t, query, persistence) {
  const home = await mkdtemp(join(tmpdir(), 'tw-activity-'))
  const ctx = new Context()
  ctx.provide('profileContext', { home })
  ctx.provide('sessionQuery', query)
  // The projection registry injects sessionData and stays inactive without a provider
  // (upgrade guide session-state-map). Mount the official in-memory one.
  const { MemorySessionDataService } = await import('@deepseek-ai/dsh-agent-loop-testkit')
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(ProjectionRegistry)
  if (persistence) ctx.provide('sessionPersistence', persistence)
  const fiber = await ctx.plugin(Activity)
  t.after(() => ctx.fiber.dispose())
  return { ctx, fiber, home, service: ctx.activityInsights }
}
const request = JSON.stringify({ timeZone: 'Asia/Shanghai', refresh: true })
const header = { id: 'synthetic', createdAt: Date.now() }
const secret = 'TW-ACTIVITY-PRIVATE-CONTENT'
const event = seq => ({ seq, type: 'user/message', time: Date.now(), data: { source: { kind: 'user' }, content: secret } })
const projections = { values: { tokenworksActivityRuntime: { llmMs: 0, toolMs: 0 } } }

test('new observation inherited counts, revision reuse and append tails preserve read-only totals', async t => {
  let revision = '1', events = [event(0), event(1)], reads = 0, released = 0
  const { service } = await fixture(t, {
    listSessions: async () => [{ header, live: false }],
    observeSession: async () => { reads++; return { header, inheritedEventCount: 1, revision,
      cursor: events.at(-1).seq, events, projections, [Symbol.dispose]() { released++ } } },
  }, { list: async () => [{ header, revision }] })
  const first = await service.snapshot(request)
  assert.equal(first.totals.userMessages, 1)
  assert.equal(first.totals.chats, 1)
  assert.equal(JSON.stringify(first).includes(secret), false)
  assert.equal(JSON.stringify(await readFile(service.store.filename, 'utf8')).includes(secret), false)
  await service.snapshot(request)
  assert.equal(reads, 1)
  revision = '2'; events.push(event(2))
  assert.equal((await service.snapshot(request)).totals.userMessages, 2)
  assert.equal(reads, 2); assert.equal(released, reads)
  events = [event(0)]; revision = '3'
  assert.equal((await service.snapshot(request)).totals.userMessages, 0)
})

test('malformed or content-bearing cache entries are rebuilt, never propagated', async t => {
  let reads = 0
  const { service } = await fixture(t, {
    listSessions: async () => [{ header, live: false }],
    observeSession: async () => { reads++; return { header, inheritedEventCount: 0, revision: '1', cursor: 0,
      events: [event(0)], projections, [Symbol.dispose]() {} } },
  }, { list: async () => [{ header, revision: '1' }] })
  await service.snapshot(request)
  const cached = JSON.parse(await readFile(service.store.filename, 'utf8'))
  cached.sessions[0].summary.content = secret
  await writeFile(service.store.filename, JSON.stringify(cached))
  assert.equal((await service.snapshot(request)).totals.userMessages, 1)
  assert.equal(reads, 2)
  assert.equal((await readFile(service.store.filename, 'utf8')).includes(secret), false)
  cached.sessions[0].summary.days = 'malformed'
  await writeFile(service.store.filename, JSON.stringify(cached))
  assert.equal((await service.snapshot(request)).skippedSessions, 0)
})

test('disposal cancels a scan, waits for it, and never caches a partial success', async t => {
  let entered, signal
  const started = new Promise(resolve => { entered = resolve })
  const { service, fiber } = await fixture(t, {
    listSessions: async () => [{ header, live: false }],
    observeSession: async (_id, options) => {
      signal = options.signal; entered()
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    },
  })
  const scanning = service.snapshot(request)
  const rejected = assert.rejects(scanning, { name: 'AbortError' })
  await started
  await fiber.dispose()
  await rejected
  assert.equal(signal.aborted, true)
  assert.equal(service.cache.size, 0)
  assert.equal((await service.progress()).state, 'error')
  await assert.rejects(readFile(service.store.filename), { code: 'ENOENT' })
})

test('an unreadable session is reported as skipped without exposing its failure details', async t => {
  const { service } = await fixture(t, {
    listSessions: async () => [{ header, live: false }],
    observeSession: async () => { throw new Error(secret) },
  })
  const result = await service.snapshot(request)
  assert.equal(result.skippedSessions, 1)
  assert.equal(result.totals.chats, 0)
  assert.equal(JSON.stringify(result).includes(secret), false)
})

test('closing the client lifetime aborts its request and ignores a late reply', async () => {
  let finish, signal
  const model = activityModel({
    progress: async () => ({ ok: true, value: {} }),
    snapshot: (_request, value) => { signal = value; return new Promise(resolve => { finish = resolve }) },
  }, 'UTC')
  const pending = model.load()
  model.dispose()
  assert.equal(signal.aborted, true)
  finish({ ok: true, value: { synthetic: true } })
  await pending
  assert.equal(model.state.getSnapshot().value, null)
})

test('a failed refresh stays visible and supports an explicit retry', async () => {
  let fail = true
  const model = activityModel({
    progress: async () => ({ ok: true, value: {} }),
    snapshot: async () => fail ? { ok: false } : { ok: true, value: { synthetic: true } },
  }, 'UTC')
  try {
    await model.load()
    assert.equal(model.state.getSnapshot().status, 'error')
    fail = false
    await model.load(true)
    assert.equal(model.state.getSnapshot().status, 'ready')
  } finally { model.dispose() }
})

test('one caller cancelling does not cancel another caller sharing the scan', async t => {
  let finish, reached, scanSignal
  const entered = new Promise(resolve => { reached = resolve })
  const { service } = await fixture(t, {
    listSessions: async signal => { scanSignal = signal; reached(); return new Promise(resolve => { finish = resolve }) },
  })
  const first = new AbortController(), second = new AbortController()
  const firstWait = service.snapshot(request, first.signal)
  const rejected = assert.rejects(firstWait, { name: 'AbortError' })
  await entered
  const secondWait = service.snapshot(request, second.signal)
  first.abort(); await rejected
  assert.equal(scanSignal.aborted, false)
  finish([])
  assert.equal((await secondWait).totals.chats, 0)
})

test('an account change during a scan clears identity and refreshes after the stale result', async () => {
  const replies = []
  const model = activityModel({
    progress: async () => ({ ok: true, value: {} }),
    snapshot: () => new Promise(resolve => { replies.push(resolve) }),
  }, 'UTC')
  try {
    const first = model.load()
    const changing = model.accountChanged()
    replies[0]({ ok: true, value: { profile: { displayName: 'Old synthetic identity' } } })
    await first
    assert.equal(model.state.getSnapshot().value, null)
    assert.equal(replies.length, 2)
    replies[1]({ ok: true, value: { profile: { displayName: null, connected: false } } })
    await changing
    assert.equal(model.state.getSnapshot().value.profile.displayName, null)
  } finally { model.dispose() }
})

test('a new caller waits for a cancelled scan to release before starting its own scan', async t => {
  let calls = 0, release
  const { service } = await fixture(t, {
    listSessions: async signal => {
      if (++calls === 2) return []
      return new Promise((_, reject) => { release = () => reject(signal.reason) })
    },
  })
  const controller = new AbortController()
  const first = service.snapshot(request, controller.signal)
  const rejected = assert.rejects(first, { name: 'AbortError' })
  controller.abort(); await rejected
  const next = service.snapshot(request)
  assert.equal(calls, 1)
  release()
  assert.equal((await next).totals.chats, 0)
  assert.equal(calls, 2)
})

test('zero-change calculate skips rewriting the summary cache file', async t => {
  const { service } = await fixture(t, { listSessions: async () => [] })
  let saves = 0
  const originalSave = service.store.save.bind(service.store)
  service.store.save = async (...args) => { saves += 1; return originalSave(...args) }
  await service.snapshot(JSON.stringify({ timeZone: 'UTC', refresh: true }))
  assert.equal(saves, 0, 'empty unchanged scan must not rewrite summary cache')
})

test('clearProfile resets cached identity without triggering a remote snapshot scan', async () => {
  let calls = 0
  const model = activityModel({
    progress: async () => ({ ok: true, value: {} }),
    snapshot: async () => { calls += 1; return { ok: true, value: { profile: { displayName: 'Alice', connected: true } } } },
  }, 'UTC')
  try {
    await model.load()
    assert.equal(calls, 1)
    assert.equal(model.state.getSnapshot().value.profile.displayName, 'Alice')
    model.clearProfile()
    assert.equal(calls, 1)
    assert.equal(model.state.getSnapshot().value.profile.displayName, null)
    assert.equal(model.state.getSnapshot().value.profile.connected, false)
  } finally { model.dispose() }
})
