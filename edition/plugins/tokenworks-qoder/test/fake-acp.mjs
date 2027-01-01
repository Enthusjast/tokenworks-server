// 模拟 qoderclicn --acp：消息形状照 CLI 1.2.6 的实测结果。不联网、不用额度。
// 每次收到的内容追加到 $QODERCN_CONFIG_DIR/../acp.jsonl；行为由 $QODERCN_CONFIG_DIR/acp 决定。
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { leaveTraces } from './traces.mjs'

export default async function run(dir, argv) {
  const how = existsSync(join(dir, 'acp')) ? readFileSync(join(dir, 'acp'), 'utf8') : 'ok'
  const log = row => appendFileSync(join(dirname(dir), 'acp.jsonl'), JSON.stringify({ pid: process.pid, ...row }) + '\n')
  const configAt = argv.indexOf('--mcp-config')
  const config = configAt < 0 ? undefined : JSON.parse(readFileSync(argv[configAt + 1], 'utf8')).mcpServers.tokenworks
  const promptAt = argv.indexOf('--system-prompt-file')
  log({ start: argv, cwd: process.cwd(), timeout: config?.timeout, url: config?.url, env: Object.keys(process.env).filter(key => /^QODER/i.test(key)), systemPrompt: promptAt < 0 ? undefined : readFileSync(argv[promptAt + 1], 'utf8') })
  // 旧版 CLI 不认识 --system-prompt-file：照实报错退出，插件应当换一种传法重试。
  if (how === 'old-cli' && promptAt >= 0) { process.stderr.write("error: unknown option '--system-prompt-file'\n"); process.exit(1) }
  if (how === 'hang-once' && !existsSync(join(dir, 'hung'))) { writeFileSync(join(dir, 'hung'), ''); await new Promise(() => setInterval(() => {}, 1000)) }
  const write = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  const update = value => write({ method: 'session/update', params: { sessionId: 's1', update: value } })
  const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  const think = text => update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } })
  const textOf = prompt => (Array.isArray(prompt) ? prompt : [prompt]).filter(block => block?.type === 'text').map(block => block.text).join('')
  let rpc = 0
  const mcp = async (method, params) => (await (await fetch(config.url, { method: 'POST', headers: { ...config.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method, params }) })).json()).result
  // 有的模型不经 mcp_call，直接用完整工具名调用；Qoder 照样转给同一个 MCP 服务（2026-12-27 用户日志，CLI 1.1.113，dfmodel）。
  const announce = toolName => update({ sessionUpdate: 'tool_call', toolCallId: `c${rpc}`, status: 'pending', title: toolName, _meta: { qoder: { toolName } } })
  const tool = (name, args, direct = how.startsWith('direct')) => { announce(direct ? `mcp__tokenworks__${name}` : 'mcp_call'); return mcp('tools/call', { name, arguments: args }) }
  let prompts = 0, model, effort, waiting
  // 思考强度按模型给出，没有列出档位的模型不支持。形状和顺序照 CLI 1.2.6 真实账号的返回：Auto 没有档位，档位顺序不固定，含 none。
  const MODELS = [
    { modelId: 'auto', name: 'Auto (default)', description: 'Reasoning · Vision · 0.30x Credit' },
    { modelId: 'fast', name: 'Fast', description: 'Vision · 0.60x Credit' },
    { modelId: 'qfmodel', name: 'Qwen3.8-Flash', description: 'Reasoning · Vision · New · 0.04x Credit' },
    ...(how === 'fewer' ? [] : [{ modelId: 'gmodel', name: 'GLM-5.3', description: 'Reasoning' }]),
  ]
  const EFFORTS = { qfmodel: ['xhigh', 'high', 'low', 'max', 'medium', 'none'] }
  const EFFORT_NAMES = { none: 'None', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max' }
  const configOptions = () => {
    const options = [
      { type: 'select', id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
      { type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: model ?? 'auto', options: MODELS.map(row => ({ value: row.modelId, name: row.name, description: row.description })) },
    ]
    const efforts = EFFORTS[model ?? 'auto'] ?? []
    if (efforts.length > 0) options.push({ type: 'select', id: 'reasoning_effort', name: 'Reasoning Effort', category: 'thought_level', currentValue: effort ?? efforts[0], options: efforts.map(value => ({ value, name: EFFORT_NAMES[value] })) })
    return options
  }
  const answer = async id => {
    const settle = message => { if (waiting === id) waiting = undefined; write(message) }
    const done = (stopReason = 'end_turn', credits = 0.05) => settle({ id, result: { stopReason, _meta: { quota: { total_credits: credits * prompts } } } })
    prompts++
    // 只卡住第一轮，等用户停止；之后（含重开的会话）照常回答。
    if (how === 'hang' && !existsSync(join(dir, 'hung'))) { writeFileSync(join(dir, 'hung'), ''); say('partial'); return }
    if (how === 'builtin') { update({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'Bash', _meta: { qoder: { toolName: 'Bash' } } }); say('SECRET-DETAIL'); return done() }
    if (how === 'quota') return settle({ id, error: { code: -32603, message: 'SECRET-DETAIL', data: { error_code: 118 } } })
    if (how === 'expired') return settle({ id, error: { code: -32000, message: 'Authentication required SECRET-DETAIL' } })
    if (how === 'refusal') return done('refusal')
    if (how === 'empty') return done()
    if (how === 'exit') process.exit(1)
    if (how === 'too-long') return settle({ id, error: { code: -32603, message: 'SECRET-DETAIL', data: { error_code: 80411 } } })
    if (how === 'max-turns') return done('max_turn_requests')
    if (how.startsWith('announce:')) { announce(how.slice(9)); say('SECRET-DETAIL'); return done() }
    if ((how === 'tools' || how === 'direct-tools') && prompts === 1) {
      think('need files'); say('Let me look. ')
      const both = await Promise.all([tool('read_file', { path: '数据/a.txt' }), tool('read_file', { path: 'b.txt' })])
      const ran = await tool('bash', { command: 'ls' })
      say(`got ${both.map(row => row.content[0].text).join('+')} then ${ran.content[0].text}${ran.isError ? ' (failed)' : ''}`)
      return done()
    }
    if (how === 'unknown-tool' || how === 'direct-unknown') { const row = await tool('mail_send', {}); say(row.content[0].text); return done() }
    think('hm'); say(`answer ${prompts}`); say(` from ${model}`)
    done()
  }
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    log({ method, params })
    if (method === 'initialize') write({ id, result: { protocolVersion: 1 } })
    else if (method === 'session/new') {
      if (how === 'signed-out') { write({ id, error: { code: -32000, message: 'Authentication required' } }); continue }
      if (config) { await mcp('initialize', { protocolVersion: '2025-06-18' }); log({ listed: (await mcp('tools/list')).tools.map(row => row.name), denied: (await fetch(config.url, { method: 'POST', body: '{}' })).status }) }
      write({ id, result: { sessionId: 's1', models: { currentModelId: 'auto', availableModels: MODELS }, configOptions: configOptions() } })
    } else if (method === 'session/set_model') {
      model = params.modelId; effort = undefined
      const notify = () => update({ sessionUpdate: 'config_option_update', configOptions: configOptions() })
      if (how !== 'late-config' && how !== 'no-config') notify()
      write({ id, result: {} })
      if (how === 'late-config') setTimeout(notify, 30)
    } else if (method === 'session/set_config_option') {
      const efforts = EFFORTS[model ?? 'auto'] ?? []
      if (params.configId !== 'reasoning_effort' || !efforts.includes(params.value)) { write({ id, error: { code: -32602, message: `Invalid value for config option ${params.configId}: ${params.value}` } }); continue }
      effort = params.value
      write({ id, result: { configOptions: configOptions() } })
    } else if (method === 'session/prompt') { waiting = id; leaveTraces(dir, textOf(params.prompt)); void answer(id) }
    // 取消只结束这一轮，会话和已经输出的内容都留着（实测 CLI 1.2.6）。
    else if (method === 'session/cancel') { if (waiting !== undefined) { write({ id: waiting, result: { stopReason: 'cancelled' } }); waiting = undefined } }
    else if (method === 'session/delete') write({ id, result: {} })
  }
  process.exit(0)
}
