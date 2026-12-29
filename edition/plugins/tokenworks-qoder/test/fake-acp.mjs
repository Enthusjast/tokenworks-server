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
  log({ start: argv, cwd: process.cwd(), timeout: config?.timeout, url: config?.url, env: Object.keys(process.env).filter(key => /^QODER/i.test(key)) })
  if (how === 'hang-once' && !existsSync(join(dir, 'hung'))) { writeFileSync(join(dir, 'hung'), ''); await new Promise(() => setInterval(() => {}, 1000)) }
  const write = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  const update = value => write({ method: 'session/update', params: { sessionId: 's1', update: value } })
  const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  const think = text => update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } })
  let rpc = 0
  const mcp = async (method, params) => (await (await fetch(config.url, { method: 'POST', headers: { ...config.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method, params }) })).json()).result
  const tool = (name, args) => { update({ sessionUpdate: 'tool_call', toolCallId: `c${rpc}`, status: 'pending', title: 'mcp_call', _meta: { qoder: { toolName: 'mcp_call' } } }); return mcp('tools/call', { name, arguments: args }) }
  let prompts = 0, model, effort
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
    const done = (stopReason = 'end_turn', credits = 0.05) => write({ id, result: { stopReason, _meta: { quota: { total_credits: credits * prompts } } } })
    prompts++
    if (how === 'hang') { say('partial'); return }
    if (how === 'builtin') { update({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'Bash', _meta: { qoder: { toolName: 'Bash' } } }); say('SECRET-DETAIL'); return done() }
    if (how === 'quota') return write({ id, error: { code: -32603, message: 'SECRET-DETAIL', data: { error_code: 118 } } })
    if (how === 'expired') return write({ id, error: { code: -32000, message: 'Authentication required SECRET-DETAIL' } })
    if (how === 'refusal') return done('refusal')
    if (how === 'empty') return done()
    if (how === 'exit') process.exit(1)
    if (how === 'tools' && prompts === 1) {
      think('need files'); say('Let me look. ')
      const both = await Promise.all([tool('read_file', { path: '数据/a.txt' }), tool('read_file', { path: 'b.txt' })])
      const ran = await tool('bash', { command: 'ls' })
      say(`got ${both.map(row => row.content[0].text).join('+')} then ${ran.content[0].text}${ran.isError ? ' (failed)' : ''}`)
      return done()
    }
    if (how === 'unknown-tool') { const row = await tool('mail_send', {}); say(row.content[0].text); return done() }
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
    } else if (method === 'session/prompt') { leaveTraces(dir, params.prompt[0].text); void answer(id) }
    else if (method === 'session/delete') write({ id, result: {} })
  }
  process.exit(0)
}
