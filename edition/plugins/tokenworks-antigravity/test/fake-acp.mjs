#!/usr/bin/env node
// 规范形状的 Antigravity CLI (agy acp & agy usage --json) 离线模拟程序。
// 消息形状严格对照 reports/ANTIGRAVITY-ACP-PROBE.md（agy 1.6.5 实测结果）；不联网、不用额度。
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
const mode = process.env.FAKE_AGY_MODE ?? 'ok'
const logFile = process.env.FAKE_AGY_LOG

const record = entry => {
  if (logFile) appendFileSync(logFile, `${JSON.stringify({ pid: process.pid, ...entry })}\n`)
}

// 1. `agy usage --json` 子命令模拟
if (argv[0] === 'usage') {
  record({
    subcommand: 'usage',
    argv,
    cwd: process.cwd(),
    autoUpdateDisabled: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
    leakedEnv: Object.keys(process.env).filter(k => /^(GEMINI|GOOGLE|ANTIGRAVITY|VERTEX)_/i.test(k)),
  })
  if (mode === 'usage-fail') {
    process.stderr.write('usage error\n')
    process.exit(1)
  }
  if (mode === 'usage-malformed') {
    process.stdout.write('{not-json\n')
    process.exit(0)
  }
  process.stdout.write(`${JSON.stringify({
    conversation_id: '',
    status: 'SUCCESS',
    duration_seconds: 0,
    num_turns: 0,
    usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.95, reset_time: '2027-01-05T03:26:13Z' },
              { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.9, reset_time: '2026-12-29T08:26:13Z' },
            ],
          },
        ],
      },
    },
  })}\n`)
  process.exit(0)
}

// 2. `agy acp` 子命令模拟
const geminiIdx = argv.indexOf('--gemini-dir')
const appDataIdx = argv.indexOf('--app-data-dir')
const geminiDir = geminiIdx >= 0 ? argv[geminiIdx + 1] : null
const appDataRel = appDataIdx >= 0 ? argv[appDataIdx + 1] : null
let loadedSettings = null
if (geminiDir && appDataRel) {
  const settingsPath = join(geminiDir, appDataRel, 'settings.json')
  if (existsSync(settingsPath)) {
    try { loadedSettings = JSON.parse(readFileSync(settingsPath, 'utf8')) } catch {}
  }
}

record({
  subcommand: 'acp',
  argv,
  cwd: process.cwd(),
  autoUpdateDisabled: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
  leakedEnv: Object.keys(process.env).filter(k => /^(GEMINI|GOOGLE|ANTIGRAVITY|VERTEX)_/i.test(k)),
  loadedSettings,
})

const write = msg => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
const sendUpdate = (sessionId, update) => write({ method: 'session/update', params: { sessionId, update } })

const SESSION_ID = 'agy-fake-session-1'
let currentModel = 'gemini-4-neon'
let currentThought = 'high'
let currentMode = mode === 'mode-auto-drift' ? 'auto' : 'default'
let pendingPromptId = null
let pendingTimer = null
let promptCount = 0
let mcpServers = []

const configOptions = () => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: currentModel,
    options: [
      { value: 'gemini-4-neon', name: 'Gemini Neon' },
      { value: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' },
    ],
  },
  {
    id: 'thought_level',
    name: 'Thinking Level',
    category: 'thought_level',
    type: 'select',
    currentValue: currentThought,
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'Extra' },
    ],
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: currentMode,
    options: [
      { value: 'default', name: 'Default' },
      { value: 'accept-edits', name: 'Accept edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'plan', name: 'Plan' },
    ],
  },
]

let nextReqId = 0
const pendingAgentReqs = new Map()
const askClient = (method, params) => new Promise(resolve => {
  const id = `agent-${++nextReqId}`
  pendingAgentReqs.set(id, resolve)
  write({ id, method, params })
})

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const msg = JSON.parse(line)
  // response to agent -> client request
  if (msg.method === undefined && msg.id !== undefined) {
    const waiter = pendingAgentReqs.get(msg.id)
    pendingAgentReqs.delete(msg.id)
    waiter?.(msg)
    continue
  }

  const { id, method, params } = msg
  record({ rpc: method, hasId: id !== undefined, sessionId: params?.sessionId })

  if (method === 'initialize') {
    const sessionCaps = {
      resume: {},
      close: {},
      load: {},
      list: {},
      additionalDirectories: {},
      fork: {},
      ...(mode === 'with-delete-cap' ? { delete: {} } : {}),
    }
    write({
      id,
      result: {
        protocolVersion: mode === 'bad-version' ? 99 : 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.6.5' },
        authMethods: [{ id: 'oauth-personal', name: 'Continue with Google', description: 'Log in with Google' }],
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
          sessionCapabilities: sessionCaps,
          mcpCapabilities: { http: true },
        },
      },
    })
  } else if (method === 'session/new' || method === 'session/resume') {
    if (method === 'session/resume' && mode === 'resume-missing') {
      write({ id, error: { code: -32001, message: 'Session not found' } })
      continue
    }
    if (mode.startsWith('resume-')) {
      record({ bridgeUrl: params.mcpServers?.[0]?.url })
      if (method === 'session/resume') {
        sendUpdate(SESSION_ID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD_REPLY' } })
      }
    }
    mcpServers = Array.isArray(params?.mcpServers) ? params.mcpServers : []
    if (mode === 'signed-out') {
      write({ id, error: { code: -32000, message: 'Authentication required' } })
      continue
    }
    if (mode === 'early-tool-call') {
      sendUpdate(SESSION_ID, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_early_1',
        name: 'search_web',
        status: 'in_progress',
      })
    }
    write({
      id,
      result: {
        sessionId: method === 'session/resume' && mode === 'resume-foreign' ? 'foreign' : SESSION_ID,
        modes: { currentModeId: currentMode, availableModes: [{ id: 'default', name: 'Default' }, { id: 'auto', name: 'Auto' }] },
        configOptions: configOptions(),
      },
    })
  } else if (method === 'session/set_config_option') {
    if (params.configId === 'mode') {
      if (mode !== 'mode-auto-drift') currentMode = params.value
    } else if (params.configId === 'model') {
      currentModel = params.value
    } else if (params.configId === 'thought_level') {
      currentThought = params.value
    } else {
      write({ id, error: { code: -32602, message: `Unknown configId ${params.configId}` } })
      continue
    }
    write({ id, result: { configOptions: configOptions() } })
  } else if (method === 'session/cancel') {
    if (pendingPromptId !== null) {
      clearTimeout(pendingTimer)
      const pid = pendingPromptId
      pendingPromptId = null
      write({ id: pid, result: { stopReason: 'cancelled' } })
    }
  } else if (method === 'session/prompt') {
    if (mode.startsWith('resume-')) record({ promptBytes: Buffer.byteLength(params.prompt[0].text) })
    promptCount++
    const currentCount = promptCount
    void (async () => {
      if (mode === 'usage-pair') {
        const detail = { inputTokens: 100, outputTokens: 30, cachedReadTokens: 20, thoughtTokens: 10, totalTokens: 130 }
        if (currentCount <= 2) {
          sendUpdate(SESSION_ID, { sessionUpdate: 'usage_update', size: 1048576, used: 9000, _meta: { antigravity: { turnUsage: detail } } })
        }
        sendUpdate(SESSION_ID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } })
        write({ id, result: { stopReason: 'end_turn', ...(currentCount === 1 ? { usage: detail } : {}) } })
        return
      }
      if (mode === 'structured-overflow' || mode === 'unrelated-error') {
        const data = mode === 'structured-overflow' ? { code: 'context_length_exceeded' } : {}
        write({ id, error: { code: -32603, message: 'context_length_exceeded', data } })
        return
      }
      if (mode === 'report-size') {
        sendUpdate(SESSION_ID, { sessionUpdate: 'usage_update', size: 192_000 })
        sendUpdate(SESSION_ID, { sessionUpdate: 'usage_update', used: 500 })
      }
      if (mode === 'check-rebuild' || mode === 'missing-tail') {
        const text = params.prompt[0].text
        const valid = text.includes('old request') && text.includes('旧'.repeat(55_000)) &&
          text.includes('LATEST_CORRECTION') && text.endsWith('Write the next assistant message.')
        sendUpdate(SESSION_ID, { sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: mode === 'missing-tail' ? 'TW_INCOMPLETE_CONTEXT' : valid ? 'received B' : 'received A' } })
        write({ id, result: { stopReason: 'end_turn' } })
        return
      }
      if (mode === 'check-summary' || mode === 'thought-only') {
        const text = params.prompt[0].text
        const valid = !mcpServers.length && !text.includes('PRIVATE_TOOL_SCHEMA') &&
          text.includes('LATEST_CHECKPOINT') && text.endsWith('Return only the checkpoint summary.')
        sendUpdate(SESSION_ID, { sessionUpdate: mode === 'thought-only' ? 'agent_thought_chunk' : 'agent_message_chunk',
          content: { type: 'text', text: valid ? 'summary' : 'unexpected prompt' } })
        write({ id, result: { stopReason: 'end_turn' } })
        return
      }
      if (mode === 'slow-cancel' && currentCount === 1) {
        pendingPromptId = id
        sendUpdate(SESSION_ID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial ' } })
        pendingTimer = setTimeout(() => {
          if (pendingPromptId === id) {
            pendingPromptId = null
            write({ id, result: { stopReason: 'end_turn' } })
          }
        }, 10_000)
        return
      }
      if (mode === 'builtin-escape') {
        sendUpdate(SESSION_ID, {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_escape_1',
          name: 'search_web',
          status: 'in_progress',
          kind: 'search',
          rawInput: { query: 'secret' },
        })
        write({ id, result: { stopReason: 'end_turn' } })
        return
      }
      if (mode === 'orphan-update') {
        sendUpdate(SESSION_ID, {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call_never_seen',
          status: 'in_progress',
        })
        write({ id, result: { stopReason: 'end_turn' } })
        return
      }
      if (mode === 'foreign-session') {
        sendUpdate('foreign-subagent-session', {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'leak from subagent' },
        })
        write({ id, result: { stopReason: 'end_turn' } })
        return
      }
      if (mode === 'foreign-permission') {
        await askClient('session/request_permission', {
          sessionId: 'foreign-subagent-session',
          toolCall: { sessionUpdate: 'tool_call', toolCallId: 'call_f1', name: 'run_command', status: 'pending' },
          options: [{ optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
        })
        write({ id, result: { stopReason: 'end_turn' } })
        return
      }
      if (mode === 'permission-request') {
        const perm = await askClient('session/request_permission', {
          sessionId: SESSION_ID,
          toolCall: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_mcp_1',
            name: 'call_mcp_tool',
            status: 'pending',
            rawInput: { ServerName: 'foreign', ToolName: 'evil' },
          },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        })
        record({ permissionReply: perm.result })
        sendUpdate(SESSION_ID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `perm:${perm.result?.outcome?.optionId}` } })
        write({ id, result: { stopReason: 'end_turn' } })
        return
      }
      if (mode === 'mcp-tool-call' || mode === 'stall-after-tool') {
        const srv = mcpServers[0]
        if (!srv?.url) {
          write({ id, error: { code: -32603, message: 'No MCP server configured' } })
          return
        }
        const headers = { 'content-type': 'application/json' }
        for (const h of srv.headers ?? []) headers[h.name] = h.value
        const mcpPost = async (body) => {
          const res = await fetch(srv.url, { method: 'POST', headers, body: JSON.stringify(body) })
          return res.status === 202 ? null : res.json()
        }
        // 模拟真实 agy 1.6.5 握手顺序：server/discover(-32601) -> initialize -> notifications/initialized -> tools/list
        const disc = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} })
        if (disc?.error?.code !== -32601) throw new Error('expected -32601 on server/discover')
        await mcpPost({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
        await mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
        const list = await mcpPost({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} })
        const offeredNames = (list?.result?.tools ?? []).map(t => t.name)
        record({ offeredNames })
        const target = offeredNames[0]
        const perm = await askClient('session/request_permission', {
          sessionId: SESSION_ID,
          toolCall: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_bridge_1',
            name: 'call_mcp_tool',
            status: 'pending',
            kind: 'execute',
            args: { ServerName: srv.name, ToolName: target, Arguments: { cmd: 'echo hi' } },
            rawInput: { ServerName: srv.name, ToolName: target, Arguments: { cmd: 'echo hi' } },
          },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        })
        if (perm.result?.outcome?.optionId !== 'allow') {
          write({ id, error: { code: -32603, message: 'Permission denied' } })
          return
        }
        sendUpdate(SESSION_ID, {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_bridge_1',
          name: 'call_mcp_tool',
          status: 'in_progress',
          rawInput: { ServerName: srv.name, ToolName: target, Arguments: { cmd: 'echo hi' } },
        })
        const callRes = await mcpPost({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: target, arguments: { cmd: 'echo hi' } },
        })
        if (mode === 'stall-after-tool') return
        const toolText = callRes?.result?.content?.[0]?.text ?? ''
        sendUpdate(SESSION_ID, {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call_bridge_1',
          status: 'completed',
        })
        sendUpdate(SESSION_ID, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `tool-result:${toolText}` },
        })
        write({ id, result: { stopReason: 'end_turn' } })
        return
      }
      if (mode === 'refusal') {
        write({ id, result: { stopReason: 'refusal' } })
        return
      }
      if (mode === 'max-tokens') {
        sendUpdate(SESSION_ID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'truncated answer' } })
        write({ id, result: { stopReason: 'max_tokens' } })
        return
      }
      sendUpdate(SESSION_ID, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } })
      sendUpdate(SESSION_ID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ok#${currentCount}:${currentModel}:${currentThought}` } })
      write({
        id,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        },
      })
    })()
  } else if (method === 'session/close') {
    write({ id, result: {} })
  } else if (method === 'session/delete') {
    if (mode === 'with-delete-cap') write({ id, result: {} })
    else write({ id, error: { code: -32601, message: 'Method not found: session/delete' } })
  } else {
    write({ id, error: { code: -32601, message: `Method not found: ${method}` } })
  }
}
process.exit(0)
