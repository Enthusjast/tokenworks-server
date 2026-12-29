// 模型列表：用模拟的 ACP CLI 走完整流程。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYSTEM, createWriter } from '../lib/transcript.js'
import { TOOL_WAIT_MS, openAcp } from '../lib/acp.js'
import { PROVIDER } from '../lib/llm.js'
import { createModels, readModel } from '../lib/models.js'
import { WORK_BASE, workPrefix } from '../lib/one-shot.js'
import { CLI, alive, setup, until } from './harness.mjs'

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const system = text => ({ role: 'system', content: [{ type: 'text', text }] })
const result = (toolCallId, text, isError) => ({ role: 'tool', toolCallId, content: [{ type: 'text', text }], ...(isError ? { isError } : {}) })
const TOOLS = ['read_file', 'bash', 'mail_send', 'ask_qoder', 'send_wechat', 'memory_search_threads', 'memory_open_thread', 'memory_recall'].map(name => ({ name, description: `does ${name}`, parameters: { type: 'object', properties: {} } }))
const traces = root => ['logs/runs', 'logs/sessions', 'projects'].flatMap(dir => { try { return readdirSync(join(root, dir)) } catch { return [] } })
const leftovers = root => readdirSync(WORK_BASE).filter(name => name.startsWith(workPrefix(root)))
const EFFORTS = {
  // Qoder 给的顺序是 xhigh、high、low、max、medium、none，插件按推理深度排好再交给模型列表。
  qfmodel: [{ id: 'none', name: 'None' }, { id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }, { id: 'xhigh', name: 'Extra High' }, { id: 'max', name: 'Max' }],
}

async function ready(t, options) {
  const host = setup(t, options)
  await host.actions.refreshModels()
  await host.actions.setModel('qfmodel', true, true)
  t.after(() => Promise.all(host.disposers.map(dispose => dispose?.())))
  const adapter = () => host.routes.get(PROVIDER)
  /** 像底座那样读完一次回答，返回内容块和可以放回对话的助手消息。 */
  host.step = async (messages, more = {}) => {
    const chunks = []
    for await (const chunk of adapter().stream({ provider: PROVIDER, model: 'qfmodel', sessionId: 's', messages, tools: TOOLS, ...more })) chunks.push(chunk)
    const content = chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block)
    return { chunks, content, finish: chunks.at(-1).reason, message: { role: 'assistant', content }, calls: content.filter(block => block.type === 'tool-call'), text: content.filter(block => block.type === 'text').map(block => block.text).join('') }
  }
  host.prompts = () => host.acp().filter(row => row.method === 'session/prompt').map(row => row.params.prompt[0].text)
  host.starts = () => host.acp().filter(row => row.start && row.start.includes('--mcp-config'))
  host.adapter = adapter
  return host
}
const failsWith = (promise, code) => assert.rejects(promise, error => {
  assert.equal(error.code, code); assert.deepEqual(error.failure, { code, message: error.message })
  assert.doesNotMatch(error.message, /SECRET-DETAIL/)
  return true
})

test('models come from the account, all off until the user agrees once', async t => {
  const host = setup(t)
  assert.equal(host.actions.state().models.length, 0)
  const { models, agreed } = await host.actions.refreshModels()
  assert.deepEqual(models, [
    { id: 'qfmodel', name: 'Qwen3.8-Flash', rate: 0.04, efforts: EFFORTS.qfmodel, defaultEffort: 'xhigh', enabled: false, context: 1_000_000 },
    { id: 'gmodel', name: 'GLM-5.3', rate: null, enabled: false, context: 1_000_000 }])
  assert.equal(agreed, false)
  assert.equal(host.acp().filter(row => row.method === 'session/prompt').length, 0) // 不发消息，不用额度
  assert.equal(host.routes.size, 0)
  assert.equal((await host.actions.setModel('qfmodel', true, false)).models[0].enabled, false) // 没同意就打不开
  assert.equal((await host.actions.setModel('nope', true, true)).agreed, false)
  await host.actions.setModel('qfmodel', true, true)
  assert.deepEqual(await host.routes.get(PROVIDER).listModels(PROVIDER), [{ provider: PROVIDER, id: 'qfmodel', name: 'Qwen3.8-Flash', inputModalities: ['text'], reasoning: { efforts: EFFORTS.qfmodel, defaultEffort: 'xhigh' }, badge: { text: '0.04x', tone: 'neutral' } }])
  await host.actions.setModel('gmodel', true, false) // 同意过一次就不再问
  const listed = await host.routes.get(PROVIDER).listModels(PROVIDER)
  assert.deepEqual(listed.map(row => row.id), ['qfmodel', 'gmodel'])
  assert.equal(listed[1].reasoning, undefined) // 没有档位的模型不出思考强度
  assert.ok(host.emitted.includes(`llm/models-updated ${PROVIDER}`))
  // 重启后记得；账号里没有了的模型自动关掉
  writeFileSync(join(host.root, 'acp'), 'fewer')
  assert.deepEqual((await host.actions.refreshModels()).models.map(row => row.id), ['qfmodel'])
  assert.deepEqual(JSON.parse(readFileSync(join(host.root, '.tokenworks-models.json'), 'utf8')).enabled, ['qfmodel'])
  await host.actions.setModel('qfmodel', false, false)
  assert.equal(host.routes.size, 0)
  assert.equal(readModel({ modelId: 'x' }), undefined)
  assert.deepEqual(leftovers(host.root), [])
})

test('starts isolated: no Qoder tools, no user settings, nothing private on the command line', async t => {
  const host = await ready(t)
  process.env.QODERCN_PERSONAL_ACCESS_TOKEN = 'from-user'; t.after(() => delete process.env.QODERCN_PERSONAL_ACCESS_TOKEN)
  await host.step([system('PRIVATE-SYSTEM'), user('PRIVATE-QUESTION')])
  const [{ start, timeout, env, url }] = host.starts()
  const value = flag => start[start.indexOf(flag) + 1]
  assert.deepEqual([value('--tools'), value('--disallowed-tools'), value('--setting-sources'), value('--allowed-tools'), value('--system-prompt')], ['', 'ImageUnderstand', '', 'mcp__tokenworks', SYSTEM])
  for (const flag of ['--acp', '--strict-mcp-config', '--disable-builtin-skills']) assert.ok(start.includes(flag))
  assert.doesNotMatch(start.join(' '), /PRIVATE|Bearer|127\.0\.0\.1/)
  assert.equal(timeout, TOOL_WAIT_MS)
  assert.match(url, /^http:\/\/127\.0\.0\.1:/)
  assert.deepEqual(env, ['QODERCN_CONFIG_DIR'])
  const bridge = host.acp().find(row => row.listed)
  assert.deepEqual(bridge.listed, ['read_file', 'bash']) // 邮件、微信、记忆和 ask_qoder 不提供
  assert.equal(bridge.denied, 401)
  assert.match(host.prompts()[0], /PRIVATE-SYSTEM[^]*mcp__tokenworks__read_file[^]*PRIVATE-QUESTION/)
  assert.doesNotMatch(host.prompts()[0], /mail_send|send_wechat|memory_/)
  assert.equal(host.acp().filter(row => row.method === 'session/set_config_option').length, 0) // 没选档位就不替用户设置
})

test('the chosen reasoning effort reaches Qoder, and a new level starts a new session', async t => {
  const host = await ready(t)
  const messages = [user('one')]
  const one = await host.step(messages, { reasoningEffort: 'high' })
  assert.equal(one.text, 'answer 1 from qfmodel')
  // 同一档位：继续用同一个会话，只发新增内容
  const two = await host.step([...messages, one.message, user('two')], { reasoningEffort: 'high' })
  assert.equal(two.text, 'answer 2 from qfmodel')
  assert.equal(host.starts().length, 1)
  // 换档位：重新开始，发送完整对话
  const three = await host.step([...messages, one.message, two.message, user('three')], { reasoningEffort: 'max' })
  assert.equal(three.text, 'answer 1 from qfmodel')
  assert.equal(host.starts().length, 2)
  assert.match(host.prompts()[2], /one[^]*answer 1[^]*answer 2[^]*three/)
  assert.deepEqual(host.acp().filter(row => row.method === 'session/set_config_option').map(row => row.params), [
    { sessionId: 's1', configId: 'reasoning_effort', value: 'high' },
    { sessionId: 's1', configId: 'reasoning_effort', value: 'max' },
  ])
})

test('an effort this model does not offer is refused before anything is sent', async t => {
  const host = await ready(t)
  await failsWith(host.step([user('hi')], { reasoningEffort: 'off' }), 'UNSUPPORTED_REASONING_EFFORT')
  assert.equal(host.prompts().length, 0)
  assert.equal(host.acp().filter(row => row.method === 'session/set_config_option').length, 0)
  await until(() => !alive(host.starts()[0].pid))
  assert.deepEqual(leftovers(host.root), [])
})

test('streams the answer, and the next message only sends what is new', async t => {
  const host = await ready(t)
  const first = [system('rules'), user('one')]
  const one = await host.step(first)
  assert.deepEqual(one.content, [{ type: 'reasoning', text: 'hm' }, { type: 'text', text: 'answer 1 from qfmodel' }])
  assert.equal(one.chunks.filter(chunk => chunk.type === 'text-delta').length, 2)
  assert.deepEqual(one.finish, { kind: 'stop' })
  const second = [...first, one.message, user('/rename two')]
  const two = await host.step(second)
  assert.equal(two.text, 'answer 2 from qfmodel')
  assert.equal(host.starts().length, 1)
  assert.doesNotMatch(host.prompts()[1], /rules|answer 1/)
  assert.ok(host.prompts().every(text => !text.startsWith('/'))) // 斜杠开头的消息不会被当成 Qoder 命令
  assert.deepEqual(host.actions.sessionUsage('s'), { total: 0.1, last: 0.05 })
  assert.equal(host.actions.state().used, 0.1)
  // 之前的内容变了（回退、编辑、压缩）：重新开始，发送完整对话
  const edited = await host.step([system('rules'), user('ONE'), one.message, user('three')])
  assert.equal(edited.text, 'answer 1 from qfmodel')
  assert.equal(host.starts().length, 2)
  assert.match(host.prompts()[2], /rules[^]*ONE[^]*answer 1[^]*three/)
  await until(() => !alive(host.starts()[0].pid))
  // 换系统提示、换工具、换模型也重新开始
  await host.step([system('rules'), user('ONE'), one.message, user('three'), edited.message, user('four')], { tools: TOOLS.slice(0, 1) })
  assert.equal(host.starts().length, 3)
})

test('tool calls pause Qoder, run in TokenWorks, and continue the same session', async t => {
  const host = await ready(t, { acp: 'tools' })
  const messages = [user('look')]
  const one = await host.step(messages)
  assert.deepEqual(one.finish, { kind: 'tool-calls' })
  assert.deepEqual(one.calls.map(({ name, arguments: args }) => [name, args]), [['read_file', '{"path":"数据/a.txt"}'], ['read_file', '{"path":"b.txt"}']])
  assert.equal(one.text, 'Let me look. ')
  messages.push(one.message, result(one.calls[0].id, 'A'), result(one.calls[1].id, 'B'))
  const two = await host.step(messages)
  assert.deepEqual(two.calls.map(call => call.name), ['bash'])
  // 用户拒绝了命令，又补充了一句话
  messages.push(two.message, result(two.calls[0].id, 'denied by the user', true), user('also this'))
  const three = await host.step(messages)
  assert.match(three.text, /^got A\+B then denied by the user\n\nNew in the conversation:[^]*also this[^]*\(failed\)$/)
  assert.deepEqual(three.finish, { kind: 'stop' })
  assert.equal(host.starts().length, 1)
  assert.equal(host.prompts().length, 1)
})

test('a hidden tool cannot be called even if Qoder tries', async t => {
  const host = await ready(t, { acp: 'unknown-tool' })
  const { text, calls } = await host.step([user('mail it')])
  assert.equal(text, 'This tool is not available.')
  assert.equal(calls.length, 0)
})

test('only this run is removed from Qoder logs', async t => {
  const host = await ready(t)
  await host.step([user('a')])
  assert.equal(traces(host.root).length, 3)
  await host.step([user('b')], { sessionId: 'other' })
  host.listeners.get('session/disposed')({ id: 's' })
  await until(() => traces(host.root).length === 3)
  const mine = readFileSync(join(host.root, 'logs/runs', readdirSync(join(host.root, 'logs/runs'))[0], 'qodercli.log'), 'utf8')
  assert.match(mine, />\nb\n</)
})

test('stopping: during the answer, and while Qoder waits for a tool result', async t => {
  const hang = await ready(t, { acp: 'hang' })
  const stop = new AbortController()
  const call = hang.step([user('hi')], { signal: stop.signal })
  call.catch(() => {})
  await until(() => hang.prompts().length === 1)
  stop.abort()
  await assert.rejects(call, { name: 'AbortError' })
  await until(() => !alive(hang.starts()[0].pid))
  assert.ok(hang.acp().some(row => row.method === 'session/cancel'))
  const tools = await ready(t, { acp: 'tools' })
  await tools.step([user('look')])
  assert.ok(alive(tools.starts()[0].pid))
  tools.listeners.get('agent/status')({ agent: { session: { id: 's' } }, status: 'idle' })
  await until(() => !alive(tools.starts()[0].pid))
})

test('ends idle sessions, closed conversations and background requests', async t => {
  const host = await ready(t, { modelOptions: { idleMs: 300 } })
  await host.step([user('a')])
  await until(() => !alive(host.starts()[0].pid))
  assert.ok(host.acp().some(row => row.method === 'session/delete')) // Qoder 自己存的那份也删掉
  await until(() => traces(host.root).length === 0)
  await host.step([user('title?')], { purpose: 'session-title', tools: undefined })
  assert.deepEqual(leftovers(host.root), [])
  const other = await ready(t)
  await other.step([user('a')])
  other.listeners.get('session/disposed')({ id: 's' })
  await until(() => !alive(other.starts()[0].pid))
  // 后台请求不打断正在进行的对话
  const one = await other.step([user('b')])
  await other.step([user('summarise')], { purpose: 'compaction', tools: undefined })
  await other.step([user('b'), one.message, user('c')])
  assert.equal(other.starts().length, 2)
})

for (const [acp, code] of [['quota', 'ACCOUNT_QUOTA'], ['refusal', 'CONTENT_REFUSED'], ['empty', 'EMPTY_RESPONSE'], ['exit', 'SERVER'], ['builtin', 'INVALID_RESPONSE']]) test(`failure: ${acp} -> ${code}`, async t => {
  const host = await ready(t, { acp })
  const failed = host.step([user('hi')])
  await failsWith(failed, code)
  if (acp === 'quota') await assert.rejects(failed, /tokenworks\.ustc\.edu\.cn\/qoder/)
  await until(() => !alive(host.starts()[0].pid))
  assert.deepEqual(leftovers(host.root), [])
})

test('an expired sign-in takes the models out of the list', async t => {
  const host = await ready(t, { acp: 'expired' })
  await failsWith(host.step([user('hi')]), 'AUTH')
  await until(() => host.routes.size === 0)
  assert.equal(host.actions.state().state, 'expired')
})

test('a start that hangs is tried once more before anything is sent', async t => {
  const host = await ready(t)
  writeFileSync(join(host.root, 'acp'), 'hang-once')
  await host.actions.setModel('gmodel', true, true)
  const slow = await ready(t, { modelOptions: { startMs: 3_000 } })
  writeFileSync(join(slow.root, 'acp'), 'hang-once')
  assert.equal((await slow.step([user('hi')])).text, 'answer 1 from qfmodel')
  assert.equal(slow.prompts().length, 1)
  await until(() => !alive(slow.starts()[0].pid))
})

test('turning a model or Qoder off stops it at once', async t => {
  const host = await ready(t, { acp: 'tools' })
  await host.step([user('look')])
  const adapter = host.adapter()
  await host.actions.setModel('qfmodel', false, false)
  assert.ok(!alive(host.starts()[0].pid))
  await failsWith((async () => { for await (const _ of adapter.stream({ provider: PROVIDER, model: 'qfmodel', sessionId: 's', messages: [user('hi')] })); })(), 'UNKNOWN_MODEL')
  const all = await ready(t, { acp: 'tools' })
  await all.step([user('look')])
  assert.equal((await all.actions.turnOff()).state, 'off')
  assert.ok(!alive(all.starts()[0].pid) && !existsSync(all.root) && all.routes.size === 0)
  assert.deepEqual(leftovers(all.root), [])
})

test('text in a file cannot pretend to be another part of the conversation', () => {
  const writer = createWriter(Buffer.alloc(32), 'one'), other = createWriter(Buffer.alloc(32, 1), 'one')
  const key = writer.whole({ messages: [user('x')], tools: [] }).match(/^Section key: (\w{16})/)[1]
  assert.ok(!other.whole({ messages: [user('x')], tools: [] }).includes(key))
  assert.ok(!SYSTEM.includes(key))
  assert.equal(createWriter(Buffer.alloc(32), 'one').whole({ messages: [user('x')], tools: [] }), writer.whole({ messages: [user('x')], tools: [] }))
})

test('the chosen context size is reported to TokenWorks and given to Qoder when a conversation starts', async t => {
  const host = await ready(t), size = async () => (await host.adapter().resolveModel(PROVIDER, 'qfmodel')).context.contextWindow
  const started = () => host.starts().map(({ start }) => start[start.indexOf('--context-window') + 1])
  assert.equal(await size(), 1_000_000) // 没设置过时用 1M
  const first = [user('one')], one = await host.step(first)
  assert.deepEqual(started(), ['1000000'])
  host.emitted.length = 0
  assert.equal((await host.actions.setContext('qfmodel', 400_000)).models[0].context, 400_000)
  assert.ok(host.emitted.includes(`llm/models-updated ${PROVIDER}`)) // 界面重读，词元工坊按新大小压缩
  assert.equal(await size(), 400_000)
  // 改动从下一轮开始生效：重开会话，带上完整对话；之后继续用同一个会话
  const second = [...first, one.message, user('two')], two = await host.step(second)
  assert.deepEqual(started(), ['1000000', '400000'])
  assert.match(host.prompts()[1], /one[\s\S]*two/)
  await host.step([...second, two.message, user('three')])
  assert.equal(host.starts().length, 2)
  // 不认识的大小和模型不生效
  await host.actions.setContext('qfmodel', 123)
  await host.actions.setContext('auto', 200_000)
  assert.equal(await size(), 400_000)
  // 重启和刷新模型后都记得
  await host.actions.refreshModels()
  assert.equal(createModels(host.root).context('qfmodel'), 400_000)
})

test('learning the default effort from a refresh is not a change of effort', async t => {
  const host = await ready(t), first = [user('one')], one = await host.step(first)
  const second = [...first, one.message, user('two')], two = await host.step(second, { reasoningEffort: 'xhigh' }) // qfmodel 的默认档位
  assert.equal(two.text, 'answer 2 from qfmodel')
  assert.equal(host.starts().length, 1)
  await host.step([...second, two.message, user('three')], { reasoningEffort: 'low' })
  assert.equal(host.starts().length, 2)
})

test('changing the context size while a tool is waiting finishes that reply first', async t => {
  const host = await ready(t, { acp: 'tools' }), first = [user('read')], one = await host.step(first)
  await host.actions.setContext('qfmodel', 200_000)
  const two = await host.step([...first, one.message, ...one.calls.map(call => result(call.id, 'ok'))])
  assert.equal(two.calls[0].name, 'bash')
  assert.equal(host.starts().length, 1)
})

test('Auto and Fast are never listed, even when an older version had turned them on', t => {
  const host = setup(t)
  writeFileSync(join(host.root, '.tokenworks-models.json'), JSON.stringify({ agreed: true, enabled: ['auto', 'qfmodel'], models: [{ id: 'auto', name: 'Auto', rate: 0.3 }, { id: 'fast', name: 'Fast', rate: 0.6 }, { id: 'qfmodel', name: 'Qwen3.8-Flash', rate: 0.1 }], contexts: { qfmodel: 7 } }))
  const models = createModels(host.root)
  assert.deepEqual(models.all().map(row => [row.id, row.context]), [['qfmodel', 1_000_000]])
  assert.deepEqual(models.enabled().map(row => row.id), ['qfmodel'])
})

test('the levels read after switching belong to that model, even if Qoder announces them late or never', async t => {
  const host = setup(t, { acp: 'late-config' })
  assert.deepEqual((await host.actions.refreshModels()).models.map(row => [row.id, row.efforts?.length ?? 0]), [['qfmodel', 6], ['gmodel', 0]])
  // 一直不通知：当作不知道，不拿上一个模型的档位来用
  const acp = await openAcp({ subprocess: host.subprocess, cliPath: CLI, configDir: host.root, configMs: 100 })
  await acp.setModel('qfmodel')
  writeFileSync(join(host.root, 'acp'), 'no-config')
  const silent = await openAcp({ subprocess: host.subprocess, cliPath: CLI, configDir: host.root, configMs: 100 })
  assert.deepEqual(await silent.setModel('qfmodel'), [])
  await Promise.all([acp.close(), silent.close()])
})
