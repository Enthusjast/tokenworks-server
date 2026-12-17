import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, writeFile, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { loadNativeToolRoot, mountSessionLayer, nestedPipelineSource, nestedToolParent, sessionFactory } from './probe-host-compat.mjs'

const { values } = parseArgs({ options: { runtime: { type: 'string' }, output: { type: 'string' }, upstream: { type: 'string' } } })
if (!values.runtime || !values.output || !values.upstream) throw new Error('Use --runtime <campus> --upstream <official source> --output <new synthetic directory>')
const runtime = resolve(values.runtime)
const lock = JSON.parse(await readFile(new URL('../../desktop.lock.json', import.meta.url)))
assert.equal(execFileSync('git', ['-C', values.upstream, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim(), lock.commit, 'Official source differs from desktop.lock.json')
const officialManifest = JSON.parse(await readFile(join(values.upstream, 'packages/core/tools/package.json')))
assert.equal(officialManifest.version, lock.version)
await mkdir(resolve(values.output))
// 运行时报回的是解析后的真实路径（Windows 上 TEMP 常是 ADMINI~1 这类 8.3 短路径，运行时给的是长路径；macOS 的 /var 是 /private/var），
// 期望值也从真实路径派生，谁传什么样的 --output 都对得上。
const output = await realpath(resolve(values.output))
const require = createRequire(join(runtime, 'node_modules/@chatecnu-work/dsh-tool-artifact-publish/package.json'))
const load = name => import(pathToFileURL(require.resolve(name)).href)
const { Context } = await load('@deepseek-ai/cordis')
const { default: Tools, defineTool } = await load('@deepseek-ai/dsh-tools')
const { default: Agents } = await load('@deepseek-ai/dsh-agent')
const { default: Fs } = await load('@deepseek-ai/dsh-fs-local')
const { default: SystemPrompt } = await load('@deepseek-ai/dsh-system-prompt')
const { ToolExecutionPipeline } = await load('@deepseek-ai/dsh-tools/pipeline')
const productDeliveries = await load('@chatecnu-work/dsh-tool-artifact-publish')
const { createScope } = await load('@deepseek-ai/dsh-scope')
const { SESSION_FORMAT_VERSION } = await load('@deepseek-ai/dsh-session')
const ctx = new Context(), root = join(output, 'workspace')
await mkdir(root)
await writeFile(join(root, '报告.txt'), 'Synthetic product output')
await writeFile(join(root, 'empty.txt'), '')
await writeFile(join(output, 'outside.txt'), 'Must not be published')
await symlink(output, join(root, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
const report = { success: false, scope: 'real DSH tools, filesystem, scopes and sessions; synthetic generator', checks: [] }
try {
  // sessionData (and the projections over it) must exist before the prompt service.
  await mountSessionLayer(ctx, load)
  for (const plugin of [SystemPrompt, Tools, Agents]) await ctx.plugin(plugin)
  await ctx.plugin(Fs, { cwd: root })
  await ctx.plugin(await loadNativeToolRoot(load))
  await ctx.plugin((await load('@deepseek-ai/dsh-working-directory')).default)
  await ctx.plugin(productDeliveries)
  // Session.fromData over ctx.sessionData data.
  const createSession = await sessionFactory(ctx, load)
  let sequence = 0
  const makeOwner = async () => {
    const id = 'synthetic-' + ++sequence
    const session = await createSession({ version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: root, isSeeded: false })
    let scope
    const owner = { id, session, options: {}, status: 'idle', get ctx() { return scope.ctx },
      send() {}, followup() {}, inject() {}, cancel() {}, whenIdle: async () => {},
      runMaintenance: task => task(new AbortController().signal) }
    await ctx.plugin(Object.assign(inner => { scope = createScope(inner, owner) }, { inject: ['tools'] }))
    await ctx.agents.register(owner)
    session.append('turn/start', { turn: 1 })
    return owner
  }
  const owner = await makeOwner(), other = await makeOwner()
  const outputContract = { schema: { type: 'object', additionalProperties: false, properties: { relativePath: { type: 'string', required: true } } }, render: () => [] }
  ctx.tools.register(defineTool({ name: 'image_generate', description: 'Synthetic generator contract',
    parameters: { path: { type: 'string', required: true }, fail: { type: 'boolean' } }, output: outputContract,
    execute: async args => { if (args.fail) throw new Error('Synthetic generation failure'); return { relativePath: args.path } } }))
  const execute = async (name, args, agent = owner, signal = new AbortController().signal) => (await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: 'call-' + ++sequence, name, arguments: JSON.stringify(args) }], agent, signal })).results[0].result
  const deliveries = agent => agent.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')
  const first = await execute('image_generate', { path: '报告.txt' })
  assert.equal(first.isError, false, JSON.stringify(first))
  assert.equal(deliveries(owner).length, 1)
  assert.deepEqual(deliveries(owner)[0].data.files, [{ path: join(root, '报告.txt') }])
  assert.equal(deliveries(other).length, 0)
  report.checks.push('successful files use the owning session; no cross-session publication')
  for (const args of [{ path: '报告.txt', fail: true }, { path: 'missing.txt' }, { path: 'empty.txt' },
    { path: '../outside.txt' }, { path: 'outside/outside.txt' }, { path: root + '/报告.txt' }]) await execute('image_generate', args)
  const aborted = new AbortController(); aborted.abort()
  await execute('image_generate', { path: '报告.txt' }, owner, aborted.signal)
  assert.equal(deliveries(owner).length, 1)
  report.checks.push('failed, cancelled, missing, empty, absolute and escaping files produce no delivery')
  const block = ctx.on('tools/post-execute', async (_exec, _result, next) => {
    await next(); return { kind: 'block', feedback: [{ type: 'text', text: 'Synthetic policy denial' }] }
  })
  assert.equal((await execute('image_generate', { path: '报告.txt' })).isError, true)
  block(); assert.equal(deliveries(owner).length, 1)
  report.checks.push('final policy rejection cannot publish a prepared file')
  ctx.tools.register(defineTool({ name: 'synthetic_batch', description: 'Synthetic nested transport',
    parameters: { fail: { type: 'boolean' } }, output: outputContract,
    execute: async (args, exec) => {
      const pipeline = new ToolExecutionPipeline(ctx, nestedPipelineSource(ctx.tools))
      const prepared = await pipeline.prepare({callId:'nested-' + ++sequence, rootCallId:exec.rootCallId, parent:nestedToolParent(ctx.tools, exec),
        name:'image_generate', arguments:{path:'报告.txt'}, agent:exec.agent, signal:exec.signal})
      const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
      assert.equal((await pipeline.complete(prepared.exec, outcome)).isError, false)
      assert.equal(deliveries(owner).length, 1, 'Nested delivery committed before its transport')
      if (args.fail) throw new Error('Synthetic outer failure')
      return { relativePath: '报告.txt' }
    } }))
  assert.equal((await execute('synthetic_batch', { fail: true })).isError, true)
  assert.equal(deliveries(owner).length, 1)
  assert.equal((await execute('synthetic_batch', {})).isError, false)
  assert.equal(deliveries(owner).length, 2)
  report.checks.push('nested output waits for the final successful transport')
  const replay = await createSession(owner.session.header, owner.session.snapshotEvents())
  assert.equal(replay.snapshotEvents().filter(event => event.type === 'deliverables/presented').length, 2)
  report.checks.push('native delivery events survive session replay')
  const replace = ctx.on('tools/post-execute', async (_exec, _result, next) => {
    await next(); return { kind: 'accept', value: { relativePath: 'empty.txt' } }
  }, { prepend: true })
  assert.equal((await execute('image_generate', { path: '报告.txt' })).isError, false)
  replace(); assert.equal(deliveries(owner).length, 2)
  report.checks.push('a final replaced result cannot publish the original prepared file')
  const cancelledOuter = new AbortController()
  // The original nested assertion deliberately owns the first two calls only.
  ctx.tools.register(defineTool({ name: 'cancel_batch', parameters: {}, output: outputContract,
    execute: async (_args, exec) => {
      const pipeline = new ToolExecutionPipeline(ctx, nestedPipelineSource(ctx.tools))
      const prepared = await pipeline.prepare({callId:'cancel-child', rootCallId:exec.rootCallId, parent:nestedToolParent(ctx.tools, exec),
        name:'image_generate', arguments:{path:'报告.txt'}, agent:exec.agent, signal:exec.signal})
      const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
      assert.equal((await pipeline.complete(prepared.exec, outcome)).isError, false)
      assert.equal(deliveries(owner).length, 2)
      cancelledOuter.abort()
      return {relativePath:'报告.txt'}
    } }))
  assert.equal((await execute('cancel_batch', {}, owner, cancelledOuter.signal)).isError, true)
  assert.equal(deliveries(owner).length, 2)
  report.checks.push('cancelling the outer call discards its successful child output')
  owner.session.append('turn/end', {turn:1, reason:{kind:'completed'}})
  await execute('image_generate', {path:'报告.txt'})
  assert.equal(deliveries(owner).length, 2)
  const changed = join(root, 'changed')
  await mkdir(changed); await writeFile(join(changed, '报告.txt'), 'New working directory')
  owner.session.append('working-directory/change', {cwd:changed})
  owner.session.append('turn/start', {turn:2})
  assert.equal((await execute('image_generate', {path:'报告.txt'})).isError, false)
  assert.equal(deliveries(owner).length, 3)
  assert.deepEqual(deliveries(owner)[2].data.files, [{path:join(root,'报告.txt')}])
  assert.equal(deliveries(owner)[2].data.turn, 2)
  report.checks.push('closed turns never publish; changing cwd never redirects a project-relative generated result to a same-named file')
  const substitute = ctx.on('tools/post-execute', async (_exec, _result, next) => {
    await next(); return {kind:'accept', value:{relativePath:'changed/报告.txt'}}
  })
  assert.equal((await execute('image_generate', {path:'报告.txt'})).isError, false)
  substitute()
  assert.equal(deliveries(owner).length, 4)
  assert.deepEqual(deliveries(owner)[3].data.files, [{path:join(changed,'报告.txt')}])
  ctx.tools.register(defineTool({name:'image_edit', parameters:{}, output:outputContract,
    execute:async()=>({relativePath:'报告.txt'})}))
  assert.equal((await execute('image_edit', {})).isError, false)
  assert.equal(deliveries(owner).length, 5)
  report.checks.push('accepted replacement files are validated and image edits publish through the same event')
  ctx.tools.register(defineTool({name:'large_batch', parameters:{}, output:outputContract,
    execute:async(_args,exec)=>{
      const pipeline=new ToolExecutionPipeline(ctx, nestedPipelineSource(ctx.tools))
      for(let i=0;i<70;i++){
        const path=`batch-${i}.txt`
        await writeFile(join(root,path),'Synthetic batch output')
        const prepared=await pipeline.prepare({callId:'batch-'+i,rootCallId:exec.rootCallId,parent:nestedToolParent(ctx.tools, exec),
          name:'image_generate',arguments:{path},agent:exec.agent,signal:exec.signal})
        const outcome=prepared.kind==='dispatch'?await pipeline.dispatch(prepared.exec):prepared
        assert.equal((await pipeline.complete(prepared.exec,outcome)).isError,false)
      }
      return {relativePath:'报告.txt'}
    }}))
  assert.equal((await execute('large_batch',{})).isError,false)
  assert.deepEqual(deliveries(owner).at(-1).data.files,Array.from({length:64},(_,i)=>({path:join(root,`batch-${i}.txt`)})))
  report.checks.push('a nested batch publishes at most 64 distinct files')
  report.success = true
} finally {
  await ctx.fiber.dispose()
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
}
console.log(JSON.stringify(report, null, 2))
