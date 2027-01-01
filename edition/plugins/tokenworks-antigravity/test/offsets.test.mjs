// 偏移账本与 CI 校验闸：
// - 闸 A（方法名闸）：所有发出/处理的 JSON-RPC 方法名必须在标准表或偏移账本中登记
// - 闸 B（结构化断言）：CLI 隔离参数快照、settings.json 规则快照、degraded 能力声明与安全过滤
import assert from 'node:assert/strict'
import test from 'node:test'
import { ISOLATED_SETTINGS, acpArgs, childEnvironment } from '../lib/acp.js'
import { CAPABILITIES, OFFSET_LEDGER, verifyMethodGate } from '../lib/offsets.js'
import { isOffered, validateTask } from '../lib/transcript.js'

test('Gate A: every outbound and inbound ACP method is registered in standard v1 or OFFSET_LEDGER', () => {
  const gate = verifyMethodGate()
  assert.deepEqual(gate, { ok: true, unknownOutbound: [], unknownInbound: [] })
  for (const row of OFFSET_LEDGER) {
    assert.ok(row.id && row.kind && row.item && row.reason && row.evidence && row.reviewCondition, `incomplete offset ledger entry: ${row.id}`)
  }
})

test('Gate B: acpArgs() snapshot always includes all isolation flags and rejects invalid paths', () => {
  const args = acpArgs({ geminiDir: '/tmp/tw-iso/gemini', appDataDir: 'tw-session' })
  assert.deepEqual(args, [
    'acp',
    '--disable-telemetry',
    '--gemini-dir', '/tmp/tw-iso/gemini',
    '--app-data-dir', 'tw-session',
    '--include-default-customizations=false',
  ])
  assert.throws(() => acpArgs({ geminiDir: 'relative/gemini' }), /invalid_config/)
  assert.throws(() => acpArgs({ geminiDir: '/tmp/g', appDataDir: '/abs/app' }), /invalid_config/)
  assert.throws(() => acpArgs({ geminiDir: '/tmp/g', appDataDir: '../escape' }), /invalid_config/)
})

test('Gate B: ISOLATED_SETTINGS denies 6 built-in action families and puts mcp(*) in ask (never deny)', () => {
  assert.deepEqual(ISOLATED_SETTINGS.permissions.deny, [
    'command(*)',
    'read_file(*)',
    'write_file(*)',
    'read_url(*)',
    'execute_url(*)',
    'download_url(*)',
  ])
  assert.ok(!ISOLATED_SETTINGS.permissions.deny.some(rule => rule.startsWith('mcp(')), 'deny mcp(*) violates Deny > Ask > Allow precedence')
  assert.deepEqual(ISOLATED_SETTINGS.permissions.ask, ['mcp(*)'])
})

test('Gate B: capabilities honestly declare degraded isolation with local MCP tool bridge and no direct workspace', () => {
  assert.equal(CAPABILITIES.isolation, 'degraded')
  assert.equal(CAPABILITIES.allowedMode, 'model-with-local-tool-bridge')
  assert.equal(CAPABILITIES.mcpToolBridge, true)
  assert.equal(CAPABILITIES.workspaceAccess, false)
  assert.equal(CAPABILITIES.facts.builtinToolsDisabled, 'no')
})

test('Gate B: childEnvironment disables auto-update and scrubs credential/override variables', () => {
  const env = childEnvironment('/tmp/t', {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/alice',
    GEMINI_API_KEY: 'secret',
    GOOGLE_CLOUD_PROJECT: 'proj',
    ANTIGRAVITY_TOKEN: 'tok',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'false',
  })
  assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true')
  assert.equal(env.HOME, '/Users/alice')
  assert.equal(env.GEMINI_API_KEY, undefined)
  assert.equal(env.GOOGLE_CLOUD_PROJECT, undefined)
  assert.equal(env.ANTIGRAVITY_TOKEN, undefined)
})

test('Gate B: sensitive host tools are never offered and hidden unicode characters are rejected', () => {
  for (const name of ['mail_send', 'memory_search', 'send_wechat', 'ask_qoder', 'ask_antigravity', 'ask_codex']) {
    assert.equal(isOffered({ name }), false)
  }
  assert.equal(isOffered({ name: 'read_file' }), true)
  assert.equal(validateTask('normal question').ok, true)
  assert.equal(validateTask('bad\u202Ertl').reason, 'hidden_chars')
  assert.equal(validateTask('bad\u200Bzwsp').reason, 'hidden_chars')
  assert.equal(validateTask('   ').reason, 'empty')
})
