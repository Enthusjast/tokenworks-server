// DSH 0.3 删了 sessionProjectionCache.coldSnapshot；导入的会话改为经 agents.resume 打开一次再释放，
// 缓存在释放时写入标题等列表行。0.2.2-rc.5 仍走 coldSnapshot。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { indexImportedSession } from '../lib/index.js'

const services = map => ({ get: name => map[name], ...map })

test('DSH 0.2.2-rc.5: folds the stored log through coldSnapshot', async () => {
  const calls = []
  const read = { header: { id: 's' }, inheritedEventCount: 0, read: async () => ({ events: ['e'] }), close: async () => calls.push('close') }
  const ctx = services({
    sessionProjectionCache: { coldSnapshot: (...args) => calls.push(['cold', ...args]) },
    sessionPersistence: { open: async () => read },
  })
  assert.equal(await indexImportedSession(ctx, 's'), true)
  assert.deepEqual(calls, [['cold', { id: 's' }, 0, ['e']], 'close'])
})

test('DSH 0.3: resumes the imported session once and disposes it', async () => {
  const calls = []
  const ctx = services({
    sessionProjectionCache: {},
    agents: { get: () => undefined, resume: async options => { calls.push(options); return { dispose: async () => calls.push('dispose') } } },
  })
  assert.equal(await indexImportedSession(ctx, 's'), true)
  assert.deepEqual(calls, [{ resumeSessionId: 's' }, 'dispose'])
})

test('DSH 0.3: a live session or a host without the cache is left alone', async () => {
  const resume = async () => { throw new Error('must not resume') }
  assert.equal(await indexImportedSession(services({ sessionProjectionCache: {}, agents: { get: () => ({}), resume } }), 's'), false)
  assert.equal(await indexImportedSession(services({ agents: { get: () => undefined, resume } }), 's'), false)
  assert.equal(await indexImportedSession(services({ sessionProjectionCache: {} }), 's'), false)
})
