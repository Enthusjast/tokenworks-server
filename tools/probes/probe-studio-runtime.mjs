// Synthetic document and Agent; real official tool policy, Python and file output.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadNativeToolRoot, mountSessionLayer, toolParentToken } from './probe-host-compat.mjs'

if (!process.argv[2] || !process.env.DSH_OFFICE_PYTHON) throw Error('Provide the campus build and bundled DSH_OFFICE_PYTHON')
if (process.argv[3]) {
  const requireDesktop = createRequire(resolve(process.argv[3], 'apps/desktop/package.json'))
  execFileSync(requireDesktop('electron'), [fileURLToPath(import.meta.url), process.argv[2]], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', windowsHide: true, timeout: 60000,
  })
  process.exit(0)
}
const studio = resolve(process.argv[2], 'node_modules/@eduwork/dsh-knowledge-studio')
const require = createRequire(join(studio, 'package.json'))
const load = name => import(pathToFileURL(require.resolve(name)).href)
const { Context } = await load('@deepseek-ai/cordis')
const { defineTool } = await load('@deepseek-ai/dsh-tools')
const { exportWithOfficeTools } = await import(pathToFileURL(join(studio, 'lib/office-tools.js')))
const { apply: officeTools } = await load('@eduwork/dsh-artifact-services/office-tools')
const directory = await mkdtemp(join(tmpdir(), 'tokenworks-studio-'))
const workspace = join(directory, 'workspace')
await mkdir(workspace)
const ctx = new Context()
const owner = new Context()
try {
  const { WorkspaceKnowledgeStore } = await import(pathToFileURL(join(studio, 'lib/store.js')))
  const database = new WorkspaceKnowledgeStore(join(directory, 'index.lbug'))
  try {
    await database.syncDocuments({ id: 'probe', title: 'Synthetic knowledge', rootPath: workspace },
      [{ path: 'source.md', version: '1', text: 'Synthetic knowledge source.' }])
    assert.equal((await database.status()).files, 1)
  } finally { await database.close() }
  await mountSessionLayer(ctx, load)
  for (const name of ['@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools']) await ctx.plugin((await load(name)).default)
  await ctx.plugin(await loadNativeToolRoot(load))
  await ctx.plugin((await load('@deepseek-ai/dsh-fs-local')).default, { cwd: workspace })
  ctx.provide('permissionPresets', { current: () => 'workspace-write' })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workspace }) })
  officeTools(ctx)
  let reject = false
  const subcalls = []
  ctx.on('tools/pre-execute', (exec, next) => {
    if (!exec.name.startsWith('office_')) return next()
    subcalls.push(exec)
    return reject ? { kind: 'deny', reason: 'probe permission denial' } : next()
  }, true)
  const agent = { id: 'studio-probe', ctx: owner, session: { header: { cwd: workspace } } }
  let outer
  ctx.tools.register(defineTool({
    name: 'studio_export_probe', parameters: {},
    output: { schema: { type: 'object', additionalProperties: true }, render: () => [{ type: 'text', text: 'Synthetic Studio export' }] },
    async execute(_args, execution) {
      outer = execution
      return exportWithOfficeTools(ctx, { id: 'probe', kind: 'report', title: 'Migration check', citations: [],
        content: { sections: [{ heading: 'Synthetic source', body: 'TokenWorks document integration.', evidenceIds: [] }] } },
      join(workspace, 'exports'), 'docx', { execution, signal: execution.signal })
    },
  }))
  const execute = () => ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'studio-probe', name: 'studio_export_probe', arguments: '{}' }],
    agent, signal: new AbortController().signal })
  const success = (await execute()).results[0].result
  assert.equal(success.isError, false, JSON.stringify(success))
  assert.equal((await readFile(success.value.path)).subarray(0, 2).toString(), 'PK')
  const { renderOfficePreview } = await load('@eduwork/dsh-artifact-services/office-preview')
  const preview = await renderOfficePreview(success.value.path)
  assert.match(preview.html, /TokenWorks document integration/)
  assert.deepEqual(subcalls.map(call => call.arguments.action), ['create', 'validate', 'inspect'])
  for (const call of subcalls) {
    assert.equal(call.agent, agent)
    assert.equal(toolParentToken(call.parent), outer.token)
    assert.equal(call.rootCallId, outer.rootCallId)
  }
  const files = await readdir(join(workspace, '.studio/office'))
  reject = true
  const denied = (await execute()).results[0].result
  assert.equal(denied.isError, true)
  assert.match(denied.error.message, /probe permission denial/)
  assert.deepEqual(await readdir(join(workspace, '.studio/office')), files)
  console.log('Studio official runtime: native database worker, real DOCX create/validate/inspect/preview, nested ownership and denied-write preservation passed; no model or account used.')
} finally {
  await owner.fiber.dispose()
  await ctx.fiber.dispose()
  await rm(directory, { recursive: true, force: true })
}
