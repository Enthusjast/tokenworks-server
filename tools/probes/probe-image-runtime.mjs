// Synthetic HTTP provider; actual official tool policy, nested execution and bundled Python.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { loadNativeToolRoot, mountSessionLayer, toolParentToken } from './probe-host-compat.mjs'

if (!process.argv[2] || !process.env.DSH_OFFICE_PYTHON) throw Error('Provide campus output and bundled DSH_OFFICE_PYTHON')
if (process.argv[3]) {
  const require = createRequire(resolve(process.argv[3], 'apps/desktop/package.json'))
  execFileSync(require('electron'), [fileURLToPath(import.meta.url), process.argv[2]], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', windowsHide: true, timeout: 60000,
  })
  process.exit(0)
}
const campus = resolve(process.argv[2])
const require = createRequire(join(campus, 'node_modules/@eduwork/dsh-artifact-services/package.json'))
const load = name => import(pathToFileURL(require.resolve(name)))
const { Context } = await load('@deepseek-ai/cordis')
const { defineTool } = await load('@deepseek-ai/dsh-tools')
const { ImageService } = await import(pathToFileURL(join(campus, 'node_modules/@eduwork/dsh-artifact-services/lib/images.js')))
const { installImageTools } = await import(pathToFileURL(join(campus, 'node_modules/@eduwork/dsh-artifact-services/lib/image-tools.js')))
const { apply } = await import(pathToFileURL(join(campus, 'node_modules/@eduwork/dsh-media-openai/lib/index.js')))
const workspace = await mkdtemp(join(tmpdir(), 'tokenworks-images-'))
const ctx = new Context(), owner = new Context()
const requests = [], subcalls = []
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
const server = createServer(async (request, response) => {
  let body = ''; for await (const chunk of request) body += chunk
  requests.push({ url: request.url, auth: request.headers.authorization, body: JSON.parse(body) })
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
try {
  await mountSessionLayer(ctx, load)
  for (const name of ['@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools']) await ctx.plugin((await load(name)).default)
  await ctx.plugin(await loadNativeToolRoot(load))
  await ctx.plugin((await load('@deepseek-ai/dsh-fs-local')).default, { cwd: workspace })
  ctx.provide('permissionPresets', { current: () => 'workspace-write' })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workspace }) })
  const images = new ImageService({ enabled: true })
  ctx.provide('artifactServices', { images, registerImageProvider: provider => images.register(provider) })
  installImageTools(ctx, ctx.artifactServices)
  apply(ctx)
  let deny = true, keyReads = 0, outer
  const dispose = ctx.mediaImageProviders.register({ id: 'synthetic', title: 'Synthetic image service',
    baseURL: `http://127.0.0.1:${server.address().port}/v1`, model: 'test-image', nativeSizes: ['64x64'],
    responseFormat: 'b64_json', count: 1, resolveApiKey: async () => { keyReads++; return 'synthetic-key' },
  })
  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec.name !== 'image_generate') return next()
    subcalls.push(exec)
    return deny ? { kind: 'deny', reason: 'image probe permission denial' } : next()
  }, true)
  const agent = { id: 'image-probe', ctx: owner, session: { id: 'image-probe', header: { cwd: workspace } } }
  ctx.tools.register(defineTool({ name: 'image_consumer_probe', parameters: {},
    output: { schema: { type: 'json' }, render: () => [{ type: 'text', text: 'Synthetic image consumer' }] },
    async execute(_args, execution) {
      outer = execution
      return images.generate({ prompt: 'Synthetic fixture', size: '80x64', fit: 'pad', provider: 'synthetic',
        projectPath: workspace, execution, sessionId: agent.session.id, signal: execution.signal })
    },
  }))
  const execute = () => ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'image-probe-call', name: 'image_consumer_probe', arguments: '{}' }],
    agent, signal: new AbortController().signal })
  const denied = (await execute()).results[0].result
  assert.equal(denied.isError, true)
  assert.match(denied.error.message, /image probe permission denial/)
  assert.equal(keyReads, 0)
  assert.equal(requests.length, 0)
  assert.deepEqual(await readdir(workspace), [])
  deny = false
  const success = (await execute()).results[0].result
  assert.equal(success.isError, false, JSON.stringify(success))
  assert.equal(success.value.size, '80x64')
  assert.equal(success.value.resized, true)
  assert.equal((await readFile(success.value.path)).subarray(1, 4).toString(), 'PNG')
  assert.equal(keyReads, 1)
  assert.deepEqual(requests, [{ url: '/v1/images/generations', auth: 'Bearer synthetic-key',
    body: { model: 'test-image', prompt: 'Synthetic fixture', size: '64x64', response_format: 'b64_json', n: 1 } }])
  // The token is nested in parent ({ token, host }).
  assert.equal(toolParentToken(subcalls.at(-1).parent), outer.token)
  assert.equal(subcalls.at(-1).rootCallId, outer.rootCallId)
  assert.equal(subcalls.at(-1).agent, agent)
  dispose()
  assert.deepEqual(await images.list(), [])
  console.log('Image runtime: actual official permission denial before key access, nested ownership, HTTP generation, bundled Python resizing and provider withdrawal passed; synthetic provider only.')
} finally {
  server.closeAllConnections(); server.close()
  await owner.fiber.dispose()
  await ctx.fiber.dispose()
  await rm(workspace, { recursive: true, force: true })
}
