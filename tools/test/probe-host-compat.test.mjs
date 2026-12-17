// Fake-context coverage of the probe helpers for the DSH 0.3 host shapes (locked 0.3.0-rc.2).
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  authenticatedEntryUrl, loadNativeToolRoot, mountSessionLayer, nestedPipelineSource,
  nestedToolParent, sessionFactory, toolParentToken,
} from '../probes/probe-host-compat.mjs'

const notFound = name => Object.assign(Error(`Cannot find module '${name}'\nRequire stack:\n- probe`), { code: 'MODULE_NOT_FOUND' })
const loader = modules => async name => {
  if (!(name in modules)) throw notFound(name)
  return modules[name]
}

test('login URL: webserver/entry-url emitted with the WebServer as thisArg', () => {
  const webServer = { name: 'webServer' }
  const calls = []
  const ctx = {
    connection: { authenticatedUrl: () => { throw Error('the removed 0.2.2 connection API must not be used') } },
    webServer,
    emit(thisArg, name, base, entries) {
      calls.push([thisArg, name, base])
      // Isolated listeners only see the event when it carries the WebServer.
      if (thisArg !== webServer) return
      entries.push({ label: 'other', url: 'http://wrong.invalid/', open: false })
      entries.push({ label: 'dsh web', url: base + '?token=new', open: true })
    },
  }
  assert.equal(authenticatedEntryUrl(ctx, 'http://127.0.0.1:2/'), 'http://127.0.0.1:2/?token=new')
  assert.deepEqual(calls, [[webServer, 'webserver/entry-url', 'http://127.0.0.1:2/']])
})

test('login URL: without the Token plugin fails loudly', () => {
  const ctx = { connection: {}, webServer: {}, emit() {} }
  assert.throws(() => authenticatedEntryUrl(ctx, 'http://127.0.0.1:3/'), /no authenticated "dsh web" entry URL/)
  assert.throws(() => authenticatedEntryUrl({ emit() {} }, 'http://x/'), /no webServer/)
})

test('native tool root: loads registry-native and fails when it is missing', async () => {
  const registry = { name: 'native-tool-registry' }
  assert.equal(await loadNativeToolRoot(loader({ '@deepseek-ai/dsh-tool-registry-native': registry })), registry)
  await assert.rejects(loadNativeToolRoot(loader({ '@deepseek-ai/dsh-tool-executor-native': {} })), /dsh-tool-registry-native/)
})

test('nested parent and pipeline source: root registry shape', () => {
  const token = Symbol('outer'), host = { id: 'ssh-1', cwd: '/w' }
  const tool = { name: 'image_generate' }, scope = { id: 'agent' }
  const tools = { setRoot() {}, get: (name, key) => name === 'image_generate' && key === scope ? tool : undefined }
  assert.deepEqual(nestedToolParent(tools, { token, host }), { token, host })
  assert.deepEqual(nestedToolParent(tools, { token }), { token, host: undefined })
  assert.equal(toolParentToken({ token, host: undefined }), token)
  assert.equal(toolParentToken(undefined), undefined)
  const source = nestedPipelineSource(tools)
  assert.equal(source.get('image_generate', scope, undefined), tool)
  assert.equal(source.get('missing', scope, undefined), undefined)
  assert.equal(source.get('image_generate', scope, { declares: entry => entry !== tool }), undefined)
  assert.equal(source.get('image_generate', scope, { declares: entry => entry === tool }), tool)
})

test('session layer: mounts in-memory sessionData, then projections, once; fails without dsh-session-data', async () => {
  class SessionDataService {
    live = true
    assertLive(id) { if (!this.live) throw Error('expired ' + id) }
  }
  class ArraySessionData { constructor(log, service) { this.log = log; this.service = service } }
  const markers = []
  const Projections = { name: 'session-projection' }
  const services = new Map(), plugins = []
  const ctx = {
    get: name => services.get(name),
    async plugin(plugin) {
      plugins.push(plugin)
      if (plugin === Projections) services.set('sessionProjections', {})
      else services.set('sessionData', new plugin())
    },
  }
  const modules = {
    '@deepseek-ai/dsh-session-data': { SessionDataService, ArraySessionData, appendInheritedSeedMarker: log => markers.push(log) },
    '@deepseek-ai/dsh-session': { checkSessionLog: (id, header, seed, inherited, mode) => ({ id, header, seed, inherited, mode }) },
    '@deepseek-ai/dsh-session-projection': { default: Projections },
  }
  const load = loader(modules)
  assert.equal(await mountSessionLayer(ctx, load), true)
  assert.equal(plugins.length, 2)
  assert.equal(plugins[1], Projections)
  const service = services.get('sessionData')
  const header = { id: 's1', cwd: '/w' }
  const data = await service.createData(header, { seed: [] })
  assert.ok(data instanceof ArraySessionData)
  assert.equal(data.service, service)
  assert.deepEqual(data.log, { id: 's1', header, seed: [], inherited: undefined, mode: 'snapshot' })
  assert.deepEqual(markers, [])
  await service.createData(header, { seed: [], parentSource: {} })
  assert.equal(markers.length, 1)
  await assert.rejects(service.open('s1', { mode: 'write' }), /no stored Session/)
  // A second call leaves the mounted services alone.
  assert.equal(await mountSessionLayer(ctx, load), true)
  assert.equal(plugins.length, 2)
  // The 0.2.2 runtime without dsh-session-data is no longer supported: fail instead of mounting nothing.
  const { '@deepseek-ai/dsh-session-data': _, ...withoutData } = modules
  await assert.rejects(mountSessionLayer({ get: () => undefined, plugin: async () => {} }, loader(withoutData)), /dsh-session-data/)
})

test('session factory: Session.fromData over ctx.sessionData', async () => {
  const header = { version: 4, id: 'deliverable', createdAt: 0, cwd: '/w', isSeeded: false }
  const made = []
  const ctx = { sessionData: { create: async (h, options) => (made.push([h, options]), { header: h }) } }
  const current = await sessionFactory(ctx, loader({
    '@deepseek-ai/dsh-session-store': { Session: { fromData: (data, options) => ({ data, options }) } },
  }))
  assert.deepEqual(await current(header), { data: { header }, options: { mode: 'create' } })
  const events = [{ seq: 0, type: 'turn/start' }]
  assert.deepEqual(await current(header, events), { data: { header }, options: { mode: 'restore' } })
  assert.deepEqual(made, [[header, {}], [header, { seed: events }]])
})
