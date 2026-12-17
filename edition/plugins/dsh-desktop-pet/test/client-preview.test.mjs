import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { readSkin, readActionPreview } from '../lib/skin-files.js'

// The Gateway, registry and cordis come from the product runtime, like the other Host tests.
const runtime = process.env.EDUWORK_TEST_RUNTIME || fileURLToPath(new URL('../', import.meta.url))

test('the built settings client previews actions through the real Gateway without saving a selection', async t => {
  const req = createRequire(join(runtime, 'package.json')), load = name => import(pathToFileURL(req.resolve(name)))
  const { Context, Service } = await load('@deepseek-ai/cordis')
  const { default: Typert } = await load('@deepseek-ai/dsh-typert-registry')
  const Gateway = await load('@deepseek-ai/dsh-api-gateway/client')
  const directory = fileURLToPath(new URL('../skins/dafeiyu/', import.meta.url))
  const skin = await readSkin(directory), calls = [], ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const connection = new Service(ctx, 'connection')
  connection.interactions = 'none'
  connection.isLoopback = true
  connection.generation = { getSnapshot: () => undefined }
  connection.rpc = {
    open: async function* () {},
    async call(path, endpoint, payload) {
      // Notification navigation polls the desktop bridge; that is not this test's concern.
      if (path !== '/api') return { ok: false, error: { code: 'unavailable', message: 'not in this test' } }
      calls.push({ path, endpoint, payload })
      assert.equal(endpoint, 'desktopPet/previewAction', 'preview must not invoke a settings mutation')
      assert.equal(payload.args.skinId, skin.id)
      assert.deepEqual(Object.keys(payload.args).sort(), ['action', 'skinId'])
      try { return { ok: true, value: await readActionPreview(directory, skin, payload.args.action) } }
      catch { return { ok: false, error: { code: 'unknown_action', message: 'Unknown pet action' } } }
    },
  }
  await ctx.plugin(Typert)
  await ctx.plugin(Gateway)

  // Execute the shipped client entry and take the service actually passed to the settings
  // page and the picker. A direct Host call would miss argument mapping bugs.
  let client, service
  const local = createRequire(import.meta.url)
  // The settings controls are never rendered here; React comes from the product runtime.
  const require = name => name === '@deepseek-ai/dsh-client-ui-primitives' ? { Button() {}, Switch() {}, Tag() {} }
    : name === 'react' || name.startsWith('react/') ? req(name) : local(name)
  const window = { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
    __ModuleLoader__: { load(entry) { client = entry.factory(require) } } }
  runInNewContext(await readFile(new URL('../lib/client.js', import.meta.url), 'utf8'), { window, console })
  const selection = { getSnapshot: () => ({ props: {} }), subscribe: () => () => {} }
  const disposers = []
  const surface = {
    remote: ctx.remote,
    connection: ctx.connection,
    uiSession: { adapter: { current: selection } },
    uiWorkspace: { openSession() {} },
    provide() {}, get() {},
    locale: { register: () => () => {}, bind: () => key => key },
    configForms: { get: () => ({ set: () => assert.fail('Preview must not save settings') }), whileServed: () => () => {} },
    effect: callback => { const dispose = callback(); if (typeof dispose === 'function') disposers.push(dispose) },
    inject: (_names, callback) => callback(surface),
    slots: { inject: (_name, callback) => callback(), register(entry) { service = entry.inject().service } },
  }
  const unmount = await client.apply(surface)
  t.after(async () => { for (const dispose of disposers.reverse()) dispose(); await unmount() })
  assert.ok(service, 'the actual settings section must register')
  const preview = await service.previewAction(skin.id, 'work')
  assert.ok(preview.animation.frames.length > 1)
  assert.equal(preview.images.length, 1)
  assert.match(preview.images[0].src, /^data:image\/png;base64,/)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].payload)), { args: { skinId: skin.id, action: 'work' } })
  await assert.rejects(service.previewAction(skin.id, 'missing-action'), /Unknown pet action/)
  assert.equal(calls.length, 2)
})
