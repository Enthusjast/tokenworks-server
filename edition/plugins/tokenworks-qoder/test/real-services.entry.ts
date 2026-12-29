import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import ApprovalService, { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import CommandRegistry from '@deepseek-ai/dsh-commands'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
// @ts-expect-error alias
import { MockAdapter, textResponse, toolCallResponse } from '#mock-adapter'
import Pilot from '../lib/index.js'

const home = process.env.DSH_HOME!
const root = join(home, 'plugins/tokenworks-qoder')
const record = () => JSON.parse(readFileSync(join(home, 'plugins/record.json'), 'utf8'))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (check: () => unknown) => { for (let i = 0; i < 400; i++) { try { if (check()) return } catch {} await new Promise(r => setTimeout(r, 25)) } throw new Error('timeout') }
const TASK = '比较两种排序\nwhich is faster?'
let count = 0

async function run(t: any, { scenario = 'ok', answer = async () => 'allowed-once', never = false, jobs = true, signedIn = true, autoAllow = false, timeoutMs = 20_000 }: any = {}) {
  mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'scenario'), scenario)
  const marker = join(root, '.tokenworks-signed-in')
  if (signedIn) writeFileSync(marker, ''); else rmSync(marker, { force: true })
  writeFileSync(join(home, 'plugins/record.json'), '')
  const ctx: any = new Context()
  t.after(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(CommandRegistry)
  if (jobs) { await ctx.plugin(LocalJobRegistry, {}); await ctx.plugin(ToolJobs, {}) }
  const pilot = await ctx.plugin(Pilot, { cliPath: process.env.QODER_PILOT_FAKE, timeoutMs })
  const harness = await mountAgentLoopTestHarness(ctx)
  const adapter = new MockAdapter([toolCallResponse('call-1', 'ask_qoder', { task: TASK }), textResponse('school model carries on'), textResponse('extra')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const asked: any[] = [], events: any[] = []
  ctx.on('approval/request', (request: any) => { asked.push(request); return answer(request) })
  if (jobs) ctx.jobs.events.subscribe({ owners: 'all' }, (event: any) => events.push(event))
  const agent: any = await harness.create(`qoder-pilot-${++count}` as any, { provider: 'mock', model: 'mock' } as any)
  // 与官方“自动审查”相同的位置：排在最前面的 pre-execute 规则直接放行。
  if (autoAllow) ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }), { prepend: true })
  if (never) setApprovalPolicy(agent.session, 'never')
  const idle = new Promise<void>(resolve => { ctx.on('agent/status', ({ agent: who, status }: any) => { if (who === agent && status === 'idle') resolve() }) })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
  const log = () => agent.session.snapshotEvents()
  const result = () => JSON.stringify(log().filter((e: any) => e.type === 'tool/result').map((e: any) => e.data))
  return { ctx, agent, adapter, asked, events, idle, log, result, pilot }
}

test('school model proposes, user confirms, answer comes back, school model carries on', async t => {
  const h = await run(t)
  await h.idle
  assert.equal(h.asked.length, 1)
  assert.ok(h.asked[0].displayReason.zh.endsWith(TASK.replace('\n', '⏎\n')))
  assert.equal(h.asked[0].callId, 'call-1')
  assert.match(h.result(), /答案 42/)
  assert.equal(h.adapter.requests.length, 2) // 没有多余的完成通知再唤醒模型
  const seen = record()
  assert.equal(seen.stdin, TASK)
  assert.deepEqual(Object.keys(seen.env).filter(key => /^QODER/i.test(key) && key !== 'QODER_PILOT_FAKE'), ['QODERCN_CONFIG_DIR'])
  assert.equal(seen.env.QODERCN_CONFIG_DIR, root)
  assert.ok(!existsSync(seen.cwd))
  assert.deepEqual(h.events.filter(e => e.type === 'progress').map(e => e.job.progress), ['Starting Qoder', 'Qoder is working', 'Receiving the answer'])
  assert.equal(h.events.find(e => e.type === 'settled').job.status, 'completed')
  assert.equal(h.ctx.jobs.list(h.agent.id).length, 0)
  assert.doesNotMatch(JSON.stringify(h.log()), /user-pat|SECRET-DETAIL/)
})

for (const outcome of ['rejected', 'unavailable']) test(`${outcome}: nothing is sent and the school model carries on`, async t => {
  const h = await run(t, { answer: async () => outcome })
  await h.idle
  assert.match(h.result(), /Nothing was sent to Qoder/)
  assert.equal(readFileSync(join(home, 'plugins/record.json'), 'utf8'), '')
  assert.equal(h.adapter.requests.length, 2)
})

test('a rule that allows every tool, as Auto review does, cannot skip the confirmation', async t => {
  const h = await run(t, { autoAllow: true, answer: async () => 'rejected' })
  await h.idle
  assert.equal(h.asked.length, 1)
  assert.match(h.result(), /Nothing was sent to Qoder/)
})

test('confirmation turned off (Full Access): refuses without asking', async t => {
  const h = await run(t, { never: true })
  await h.idle
  assert.match(h.result(), /confirmation turned off/)
  assert.equal(h.asked.length, 0)
  assert.equal(h.adapter.requests.length, 2)
})

test('no credits and time limit: clear error, school model carries on', async t => {
  for (const [scenario, text] of [['code:118', /credits or usage limit/], ['stubborn', /time limit/]] as const) {
    const h = await run(t, { scenario, timeoutMs: scenario === 'stubborn' ? 1_500 : 20_000 })
    await h.idle
    assert.match(h.result(), text)
    assert.doesNotMatch(JSON.stringify(h.log()), /SECRET-DETAIL/)
    assert.equal(h.adapter.requests.length, 2)
    assert.ok(!alive(record().pid))
  }
})

test('the stop button in the jobs panel stops Qoder, and the school model carries on', async t => {
  const h = await run(t, { scenario: 'hang' })
  await until(() => record().pid)
  const [job] = h.ctx.jobs.list(h.agent.id)
  assert.equal(job.kind, 'qoder')
  h.ctx.jobs.kill(job.id, h.agent.id)
  await h.idle
  assert.match(h.result(), /was stopped/)
  assert.ok(!alive(record().pid))
  assert.equal(h.adapter.requests.length, 2)
})

test('cancelling the turn stops Qoder', async t => {
  const h = await run(t, { scenario: 'grandchild' })
  await until(() => record().pid)
  const { pid, grandchild } = record()
  h.agent.cancel({ kind: 'user' })
  await h.idle
  await until(() => !alive(pid) && !alive(grandchild))
  assert.equal(h.adapter.requests.length, 1)
})

test('cancelling while the confirmation is open sends nothing', async t => {
  const h = await run(t, { answer: () => new Promise(() => {}) })
  await until(() => h.asked.length)
  h.agent.cancel({ kind: 'user' })
  await h.idle
  assert.equal(readFileSync(join(home, 'plugins/record.json'), 'utf8'), '')
})

test('works without a jobs panel', async t => {
  const h = await run(t, { jobs: false })
  await h.idle
  assert.match(h.result(), /答案 42/)
})

test('unloading removes the tool and command and stops the call; not signed in means no tool', async t => {
  const h = await run(t, { scenario: 'hang' })
  await until(() => record().pid)
  await h.pilot.dispose()
  assert.ok(!alive(record().pid))
  assert.equal(h.ctx.tools.get('ask_qoder', h.agent), undefined)
  await h.idle
  const off = await run(t, { signedIn: false })
  assert.equal(off.ctx.tools.get('ask_qoder', off.agent), undefined)
  await off.idle
})

test('an expired sign-in withdraws the tool after the turn carries on', async t => {
  const h = await run(t, { scenario: 'code:105' })
  await h.idle
  assert.match(h.result(), /type \/qoder on, to sign in again/)
  assert.equal(h.adapter.requests.length, 2)
  await until(() => h.ctx.tools.get('ask_qoder', h.agent) === undefined)
  // 重新登录后，同一个对话里工具又出现。
  writeFileSync(join(root, '.tokenworks-signed-in'), '')
  await h.ctx.commands.execute(h.agent, '/qoder', [], new AbortController().signal)
  assert.ok(h.ctx.tools.get('ask_qoder', h.agent))
})

test('the page calls reach the plugin and return only a state', async t => {
  const h = await run(t)
  await h.idle
  assert.equal((await h.ctx.tokenworksQoder.status()).state, 'on')
  assert.deepEqual(await h.ctx.tokenworksQoder.turnOff(), { state: 'off', incomplete: false, terminal: true })
  assert.ok(!existsSync(root))
  assert.equal(h.ctx.tools.get('ask_qoder', h.agent), undefined)
})

test('browser sign-in runs through the real process service', async t => {
  const h = await run(t, { signedIn: false })
  await h.idle
  writeFileSync(join(root, 'login'), 'hang')
  assert.deepEqual(await h.ctx.tokenworksQoder.signIn(), { state: 'signing', via: 'browser', link: true, terminal: true })
  await h.ctx.tokenworksQoder.turnOff()
  assert.ok(!existsSync(root))
  await h.ctx.tokenworksQoder.signIn()
  await until(() => h.ctx.tools.get('ask_qoder', h.agent))
  assert.equal((await h.ctx.tokenworksQoder.status()).state, 'on')
  assert.equal(readFileSync(join(root, 'auth'), 'utf8'), '')
  assert.doesNotMatch(JSON.stringify(h.log()), /ONE-TIME-SECRET/)
})

test('/qoder off through the real command registry leaves nothing behind', async t => {
  const h = await run(t)
  await h.idle
  const { result } = await h.ctx.commands.execute(h.agent, '/qoder off', [], new AbortController().signal)
  assert.equal(result.kind, 'success')
  assert.ok(!existsSync(root))
})

test('a Qoder model drives a whole turn: TokenWorks asks, runs the tools and keeps the history', async t => {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, '.tokenworks-signed-in'), ''); writeFileSync(join(root, 'acp'), 'tools')
  writeFileSync(join(root, '.tokenworks-models.json'), JSON.stringify({ agreed: true, enabled: ['qfmodel'], models: [{ id: 'qfmodel', name: 'Qwen', rate: 0.04 }] }))
  rmSync(join(home, 'plugins/acp.jsonl'), { force: true })
  t.after(() => { rmSync(join(root, 'acp'), { force: true }); rmSync(join(root, '.tokenworks-models.json'), { force: true }) })
  const ctx: any = new Context()
  t.after(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(CommandRegistry)
  await ctx.plugin(Pilot, { cliPath: process.env.QODER_PILOT_FAKE })
  const harness = await mountAgentLoopTestHarness(ctx)
  const ran: string[] = []
  const tool = (name: string, run: (args: any) => string) => ctx.tools.register({
    name, description: name, parameters: { type: 'object', properties: { path: { type: 'string' }, command: { type: 'string' } } },
    output: { schema: { type: 'string' }, render: (_: any, value: string) => [{ type: 'text', text: value }] },
    execute: async (args: any) => { ran.push(name); return run(args) },
  })
  tool('read_file', args => `<${args.path}>`)
  tool('bash', () => 'never')
  ctx.on('tools/pre-execute', async (event: any) => /bash/.test(JSON.stringify(event?.name ?? event?.toolName ?? event?.call?.name ?? '')) ? { kind: 'deny', reason: 'user said no' } : { kind: 'allow' }, { prepend: true })
  const catalog = await ctx.llm.listModels('tokenworks-qoder')
  assert.deepEqual(catalog.map((row: any) => row.id), ['qfmodel'])
  const agent: any = await harness.create('qoder-model' as any, { provider: 'tokenworks-qoder', model: 'qfmodel' } as any)
  const settle = () => new Promise<void>(resolve => { const stop = ctx.on('agent/status', ({ agent: who, status }: any) => { if (who === agent && status === 'idle') { stop(); resolve() } }) })
  let idle = settle()
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'look' }], source: { kind: 'user' } }))
  await idle
  const log = JSON.stringify(agent.session.snapshotEvents())
  assert.deepEqual(ran, ['read_file', 'read_file'])
  assert.match(log, /got <数据\/a.txt>\+<b.txt> then [^"]*user said no/)
  idle = settle()
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'again' }], source: { kind: 'user' } }))
  await idle
  assert.match(JSON.stringify(agent.session.snapshotEvents()), /answer 2 from qfmodel/)
  const seen = readFileSync(join(home, 'plugins/acp.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const started = seen.filter(row => row.start) // 启动时重读模型也会启动一次，那次不带工具
  assert.equal(started.filter(row => row.start.includes('--mcp-config')).length, 1) // 两轮共用一个 Qoder 会话
  assert.equal((await ctx.tokenworksQoder.sessionUsage(agent.session.id)).total, 0.1)
  await ctx.tokenworksQoder.turnOff()
  assert.ok(started.every(row => !alive(row.pid)))
  assert.deepEqual(await ctx.llm.listProviders().map((row: any) => row.id).filter((id: string) => id === 'tokenworks-qoder'), [])
})

test('Qoder models leave the model list when the plugin is turned off, the sign-in expires or is deleted', async t => {
  const signedIn = (how: string) => {
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, '.tokenworks-signed-in'), ''); writeFileSync(join(root, 'acp'), how)
    writeFileSync(join(root, '.tokenworks-models.json'), JSON.stringify({ agreed: true, enabled: ['qfmodel'], models: [{ id: 'qfmodel', name: 'Qwen', rate: 0.04 }] }))
  }
  signedIn('ok')
  rmSync(join(home, 'plugins/acp.jsonl'), { force: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const ctx: any = new Context()
  t.after(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(CommandRegistry)
  let updates = 0
  ctx.on('llm/adapters-updated', () => { updates++ }) // 模型选择器听到这个事件就重读列表
  const listed = () => ctx.llm.listProviders().some((row: any) => row.id === 'tokenworks-qoder')
  const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 25)); assert.ok(check()) }
  const mount = async () => { const fiber = ctx.plugin(Pilot, { cliPath: process.env.QODER_PILOT_FAKE }); await fiber; await until(listed); return fiber }
  const ask = async () => { const chunks: any[] = []; for await (const chunk of ctx.llm.stream({ provider: 'tokenworks-qoder', model: 'qfmodel', sessionId: 'left', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [] })) chunks.push(chunk); return chunks.at(-1).reason }

  // 停用插件：马上消失，进程也结束；之后没有晚到的重新登记
  let pilot = await mount()
  assert.equal((await ask()).kind, 'stop')
  const before = updates
  await pilot.dispose()
  assert.ok(!listed() && updates > before)
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.ok(!listed())
  const started = readFileSync(join(home, 'plugins/acp.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.start)
  assert.ok(started.every(row => !alive(row.pid)))
  assert.equal((await ask()).failure.code, 'NO_ADAPTER') // 还选着它的对话发不出去，不会悄悄换成别的模型
  // 再启用：登录还在，模型回来
  pilot = await mount()
  // 登录过期：下一次请求失败后消失
  writeFileSync(join(root, 'acp'), 'expired')
  assert.equal((await ask()).failure.code, 'AUTH')
  await until(() => !listed())
  await pilot.dispose()
  // 删除登录
  signedIn('ok')
  await mount()
  await ctx.tokenworksQoder.turnOff()
  assert.ok(!listed() && !existsSync(root))
})
