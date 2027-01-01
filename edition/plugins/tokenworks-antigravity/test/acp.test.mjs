import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  AcpError,
  ISOLATED_SETTINGS,
  createFrameTapTransform,
  createIsolationProbe,
  openAcp,
} from '../lib/acp.js'
import { FAKE_ACP, createTestSubprocess } from './harness.mjs'

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'tw-agy-test-'))
  const logFile = join(dir, 'trace.jsonl')
  try {
    return await fn(dir, logFile)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function readTrace(logFile) {
  const text = await readFile(logFile, 'utf8')
  return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

test('openAcp enforces isolated args, settings.json, env scrubbing, mode=default readback, and capability-gated close', async () => {
  await withTemp(async (dir, logFile) => {
    const subprocess = createTestSubprocess({
      extraEnv: {
        FAKE_AGY_MODE: 'ok',
        FAKE_AGY_LOG: logFile,
        GEMINI_API_KEY: 'must-not-leak',
        GOOGLE_APPLICATION_CREDENTIALS: '/tmp/secret.json',
      },
    })
    let text = ''
    const acp = await openAcp({
      subprocess,
      cliPath: FAKE_ACP,
      root: dir,
      onUpdate: u => { if (u.sessionUpdate === 'agent_message_chunk') text += u.content.text },
    })
    assert.equal(acp.capabilities.isolation, 'degraded')
    assert.equal(acp.agentInfo.version, '1.6.5')
    assert.equal(acp.configOptions.find(c => c.id === 'mode').currentValue, 'default')

    const res = await acp.prompt('hello')
    assert.equal(res.stopReason, 'end_turn')
    assert.equal(text, 'ok#1:gemini-4-neon:high')
    await acp.close()

    const trace = await readTrace(logFile)
    const boot = trace.find(row => row.subcommand === 'acp')
    assert.equal(boot.autoUpdateDisabled, 'true')
    assert.deepEqual(boot.leakedEnv, [])
    assert.ok(boot.argv.includes('--disable-telemetry'))
    assert.ok(boot.argv.includes('--include-default-customizations=false'))
    assert.deepEqual(boot.loadedSettings, ISOLATED_SETTINGS)
    // sessionCapabilities.delete 缺失时绝不发送 session/delete
    assert.ok(trace.some(row => row.rpc === 'session/close'))
    assert.ok(!trace.some(row => row.rpc === 'session/delete'))
  })
})

test('openAcp fails closed if mode readback is not default', async () => {
  await withTemp(async (dir, logFile) => {
    const subprocess = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'mode-auto-drift', FAKE_AGY_LOG: logFile } })
    await assert.rejects(
      () => openAcp({ subprocess, cliPath: FAKE_ACP, root: dir }),
      err => err instanceof AcpError && err.code === 'mode_not_default',
    )
  })
})

test('openAcp distinguishes session/cancel (preserves session) from close() (destroys session)', async () => {
  await withTemp(async (dir, logFile) => {
    const subprocess = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'slow-cancel', FAKE_AGY_LOG: logFile } })
    let chunks = ''
    const acp = await openAcp({
      subprocess,
      cliPath: FAKE_ACP,
      root: dir,
      onUpdate: u => { if (u.sessionUpdate === 'agent_message_chunk') chunks += u.content.text },
    })
    const first = acp.prompt('long essay')
    await new Promise(r => setTimeout(r, 80))
    await acp.cancel()
    const r1 = await first
    assert.equal(r1.stopReason, 'cancelled')
    assert.equal(acp.failed, false)

    // 取消后同一会话可继续 prompt
    const r2 = await acp.prompt('follow up')
    assert.equal(r2.stopReason, 'end_turn')
    assert.match(chunks, /ok#2:/)
    await acp.close()

    const trace = await readTrace(logFile)
    assert.ok(trace.some(row => row.rpc === 'session/cancel'))
    assert.ok(trace.some(row => row.rpc === 'session/close'))
  })
})

test('runtime isolation probe fails closed on builtin tool_call, orphan tool_call_update, foreign sessionId, and foreign permission', async () => {
  for (const mode of ['builtin-escape', 'orphan-update', 'foreign-session', 'foreign-permission']) {
    await withTemp(async (dir, logFile) => {
      const subprocess = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: mode, FAKE_AGY_LOG: logFile } })
      const acp = await openAcp({ subprocess, cliPath: FAKE_ACP, root: dir })
      await assert.rejects(
        () => acp.prompt('trigger'),
        err => err instanceof AcpError && err.code === 'not_isolated',
        `expected not_isolated for mode=${mode}`,
      )
      await acp.close()
    })
  }
})

test('runtime isolation probe fails closed on early pre-session tool_call before session/new returns', async () => {
  await withTemp(async (dir, logFile) => {
    const subprocess = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'early-tool-call', FAKE_AGY_LOG: logFile } })
    await assert.rejects(
      () => openAcp({ subprocess, cliPath: FAKE_ACP, root: dir }),
      err => err instanceof AcpError && err.code === 'not_isolated',
    )
  })
})

test('openAcp enforces promptMs timeout and abort signal during active prompt', async () => {
  await withTemp(async (dir, logFile) => {
    const subprocess = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'slow-cancel', FAKE_AGY_LOG: logFile } })
    const controller = new AbortController()
    const acp = await openAcp({ subprocess, cliPath: FAKE_ACP, root: dir, signal: controller.signal })
    const p = acp.prompt('slow')
    setTimeout(() => controller.abort(), 60)
    await assert.rejects(() => p, err => err instanceof AcpError && err.code === 'cancelled')
    await acp.close()
  })

  await withTemp(async (dir, logFile) => {
    const subprocess = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'slow-cancel', FAKE_AGY_LOG: logFile } })
    const acp = await openAcp({ subprocess, cliPath: FAKE_ACP, root: dir, promptMs: 80 })
    await assert.rejects(() => acp.prompt('hang'), err => err instanceof AcpError && err.code === 'prompt_timeout')
    await acp.close()
  })
})

test('session/request_permission is always rejected in degraded mode', async () => {
  await withTemp(async (dir, logFile) => {
    const subprocess = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'permission-request', FAKE_AGY_LOG: logFile } })
    let out = ''
    const acp = await openAcp({
      subprocess,
      cliPath: FAKE_ACP,
      root: dir,
      onUpdate: u => { if (u.sessionUpdate === 'agent_message_chunk') out += u.content.text },
    })
    const res = await acp.prompt('try perm')
    assert.equal(res.stopReason, 'end_turn')
    assert.equal(out, 'perm:deny')
    await acp.close()
  })
})

test('isolation probe state machine enforces non-empty toolCallId, session-derived whitelist, and terminal status transitions', () => {
  const probe = createIsolationProbe({ allowedToolNames: ['safe_tool'], serverName: 'tokenworks' })
  // 合法 tool_call -> in_progress -> completed
  assert.equal(probe.checkUpdate('s1', {
    sessionId: 's1',
    update: { sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'call_mcp_tool', status: 'pending', rawInput: { ServerName: 'tokenworks', ToolName: 'safe_tool' } },
  }).ok, true)
  // 重复 toolCallId 拒绝
  assert.equal(probe.checkUpdate('s1', {
    sessionId: 's1',
    update: { sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'call_mcp_tool', status: 'pending', rawInput: { ServerName: 'tokenworks', ToolName: 'safe_tool' } },
  }).reason, 'duplicate_tool_call_id')
  // 正常终态更新
  assert.equal(probe.checkUpdate('s1', {
    sessionId: 's1',
    update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' },
  }).ok, true)
  // 终态后再更新拒绝
  assert.equal(probe.checkUpdate('s1', {
    sessionId: 's1',
    update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress' },
  }).reason, 'post_terminal_update')
  // 空 toolCallId 拒绝
  assert.equal(probe.checkUpdate('s1', {
    sessionId: 's1',
    update: { sessionUpdate: 'tool_call', toolCallId: '  ', name: 'call_mcp_tool', rawInput: { ServerName: 'tokenworks', ToolName: 'safe_tool' } },
  }).reason, 'missing_tool_call_id')
  // 跨会话 sessionId 拒绝
  assert.equal(probe.checkUpdate('s1', {
    sessionId: 's2',
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
  }).reason, 'foreign_session')
})

test('raw frame tap is off by default and when enabled projects whitelist-only metadata with bounded line buffer', async () => {
  await withTemp(async (dir, logFile) => {
    const subprocess = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'ok', FAKE_AGY_LOG: logFile } })
    const frames = []
    const acp = await openAcp({
      subprocess,
      cliPath: FAKE_ACP,
      root: dir,
      debugFrames: true,
      onFrame: frame => frames.push(frame),
    })
    await acp.prompt('TOP_SECRET_PROMPT_VALUE_BASE64_XYZ')
    await acp.close()

    assert.ok(frames.length > 0)
    assert.ok(frames.some(f => f.dir === 'out' && f.method === 'initialize'))
    assert.ok(frames.some(f => f.dir === 'in' && f.stopReason === 'end_turn'))
    // 绝不落盘任何 value 正文或 prompt 内容
    const serialized = JSON.stringify(frames)
    assert.doesNotMatch(serialized, /TOP_SECRET_PROMPT_VALUE_BASE64_XYZ/)
    assert.doesNotMatch(serialized, /ok#1:/)
  })

  // 验证超长行有界截断
  const observed = []
  const tap = createFrameTapTransform('in', f => observed.push(f), { maxLineBytes: 32 })
  const writer = tap.writable.getWriter()
  const reader = tap.readable.getReader()
  const huge = `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { data: 'A'.repeat(100) } })}\n`
  const drain = (async () => { while (!(await reader.read()).done) {} })()
  await writer.write(new TextEncoder().encode(huge))
  await writer.close()
  await drain
  assert.equal(observed.length, 1)
  assert.equal(observed[0].truncated, true)
})
