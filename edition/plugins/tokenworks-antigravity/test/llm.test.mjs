import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PROVIDER, createAntigravityModels } from '../lib/llm.js'
import { createModels, readModelsFromConfig } from '../lib/models.js'
import { FAKE_ACP, createTestSubprocess } from './harness.mjs'

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'tw-agy-llm-'))
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('LlmAdapter discovers models, lists only enabled models after consent, and streams reasoning + text deltas', async () => {
  await withDir(async dir => {
    const models = createModels(dir)
    const llm = createAntigravityModels({
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'ok' } }),
      cliPath: () => FAKE_ACP,
      root: dir,
      models,
    })

    // 未同意时模型列表为空
    assert.deepEqual(await llm.adapter.listModels(), [])
    const info = llm.adapter.providerInfo(PROVIDER)
    assert.equal(info.id, PROVIDER)
    assert.equal(typeof info.name, 'string')
    assert.ok(Array.isArray(info.note?.lines) && info.note.lines.length > 0)

    const discovered = await llm.discover()
    assert.equal(discovered.length, 2)
    assert.equal(discovered[0].efforts.length, 4)
    await models.replace(discovered)
    await models.set('gemini-4-hydrogen', true)

    const listed = await llm.adapter.listModels()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].provider, PROVIDER)
    assert.equal(listed[0].id, 'gemini-4-hydrogen')
    assert.equal(listed[0].reasoning.defaultEffort, 'high')

    const events = []
    for await (const ev of llm.adapter.stream({
      model: 'gemini-4-hydrogen',
      reasoningEffort: 'low',
      system: 'Be concise',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    })) {
      events.push(ev)
    }
    assert.ok(events.some(e => e.type === 'reasoning-delta' && e.text === 'thinking...'))
    assert.ok(events.some(e => e.type === 'text-delta' && e.text === 'ok#1:gemini-4-hydrogen:low'))
    assert.equal(events.at(-1).type, 'finish')
    assert.equal(events.at(-1).reason.kind, 'stop')

    // 未开启的模型直接拒绝
    await assert.rejects(async () => {
      for await (const _ of llm.adapter.stream({ model: 'gemini-4-neon', messages: [] })) { /* noop */ }
    }, err => err.code === 'UNKNOWN_MODEL')

    await llm.stopAll()
  })
})

test('LlmAdapter maps not_isolated, signed-out, and unsupported reasoning effort cleanly', async () => {
  await withDir(async dir => {
    const models = createModels(dir)
    await models.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }])
    await models.set('gemini-4-neon', true)

    let signedOut = 0
    const llmAuth = createAntigravityModels({
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'signed-out' } }),
      cliPath: () => FAKE_ACP,
      root: dir,
      models,
      onSignedOut: () => { signedOut++ },
    })
    await assert.rejects(async () => {
      for await (const _ of llmAuth.adapter.stream({ model: 'gemini-4-neon', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) { /* noop */ }
    }, err => err.code === 'AUTH')
    assert.equal(signedOut, 1)

    const llmEscape = createAntigravityModels({
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'builtin-escape' } }),
      cliPath: () => FAKE_ACP,
      root: dir,
      models,
    })
    await assert.rejects(async () => {
      for await (const _ of llmEscape.adapter.stream({ model: 'gemini-4-neon', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) { /* noop */ }
    }, err => err.code === 'INVALID_RESPONSE')
  })
})

test('LlmAdapter bridges local MCP tool calls, filters sensitive host tools, and resumes paused session with tool result', async () => {
  await withDir(async dir => {
    const models = createModels(dir)
    await models.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }])
    await models.set('gemini-4-neon', true)

    const logPath = join(dir, 'fake-mcp.log')
    const llm = createAntigravityModels({
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'mcp-tool-call', FAKE_AGY_LOG: logPath } }),
      cliPath: () => FAKE_ACP,
      root: dir,
      models,
      batchMs: 10,
    })

    const tools = [
      { name: 'mail_send', description: 'sensitive', parameters: { type: 'object' } },
      { name: 'memory_search', description: 'sensitive', parameters: { type: 'object' } },
      { name: 'send_wechat', description: 'sensitive', parameters: { type: 'object' } },
      ...['ask_qoder', 'ask_antigravity', 'ask_codex'].map(name => ({ name, description: 'sensitive', parameters: { type: 'object' } })),
      { name: 'bash', description: 'Run a local command', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } },
    ]
    const firstMessages = [{ role: 'user', content: [{ type: 'text', text: 'run echo hi' }] }]

    // 第一轮：agy 经由本机 MCP 工具桥发起 bash 调用，stream 交回 tool-calls 并保持会话暂停
    const turn1 = []
    for await (const ev of llm.adapter.stream({
      sessionId: 'chat-1',
      model: 'gemini-4-neon',
      system: 'Be helpful',
      tools,
      messages: firstMessages,
    })) {
      turn1.push(ev)
    }
    const callBlock = turn1.find(e => e.type === 'block-end' && e.block?.type === 'tool-call')?.block
    assert.ok(callBlock, 'expected tool-call block')
    assert.equal(callBlock.name, 'bash')
    assert.equal(JSON.parse(callBlock.arguments).cmd, 'echo hi')
    assert.equal(turn1.at(-1).type, 'finish')
    assert.equal(turn1.at(-1).reason.kind, 'tool-calls')

    // 第二轮：词元工坊执行本地工具后把 role:'tool' 结果回传给暂停中的 agy 会话
    const turn2 = []
    for await (const ev of llm.adapter.stream({
      sessionId: 'chat-1',
      model: 'gemini-4-neon',
      system: 'Be helpful',
      tools,
      messages: [
        ...firstMessages,
        { role: 'assistant', content: [{ type: 'tool-call', id: callBlock.id, name: callBlock.name, arguments: callBlock.arguments }] },
        { role: 'tool', toolCallId: callBlock.id, content: [{ type: 'text', text: 'hi-from-local-host' }] },
      ],
    })) {
      turn2.push(ev)
    }
    assert.ok(turn2.some(e => e.type === 'text-delta' && e.text === 'tool-result:hi-from-local-host'))
    assert.equal(turn2.at(-1).type, 'finish')
    assert.equal(turn2.at(-1).reason.kind, 'stop')

    // 验证敏感工具从未下发到 MCP 桥
    const { readFileSync } = await import('node:fs')
    const logLines = readFileSync(logPath, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    const offered = logLines.find(row => Array.isArray(row.offeredNames))?.offeredNames
    assert.deepEqual(offered, ['bash'])

    await llm.stopAll()
  })
})

test('Antigravity quota formatting has no jargon and 0% remaining blocks only the exhausted model group', async () => {
  const { formatQuotaNoteLines, isModelQuotaExhausted } = await import('../lib/quota.js')
  const quota = {
    status: 'ok',
    groups: [
      {
        name: 'Gemini Models',
        buckets: [
          { id: 'gemini-5h', name: '5h', window: '5h', remainingFraction: 0, resetTime: '2026-12-29T12:00:00Z' },
          { id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remainingFraction: 0.9, resetTime: '2027-01-05T00:00:00Z' },
        ],
      },
      {
        name: 'Claude Models',
        buckets: [
          { id: 'claude-5h', name: '5h', window: '5h', remainingFraction: 0.8, resetTime: '2026-12-29T12:00:00Z' },
        ],
      },
    ],
  }
  const lines = formatQuotaNoteLines(quota)
  assert.equal(lines.length, 2)
  assert.ok(lines[0].includes('Gemini') && lines[0].includes('已用 100%') && lines[0].includes('剩余 0%'))
  assert.ok(lines[1].includes('Claude') && lines[1].includes('剩余 80%'))
  assert.equal(isModelQuotaExhausted(quota, 'gemini-4-neon'), true)
  assert.equal(isModelQuotaExhausted(quota, 'claude-opus-5-5'), false)

  await withDir(async dir => {
    const models = createModels(dir)
    await models.replace([{ id: 'gemini-4-neon', name: 'Gemini Neon' }])
    await models.set('gemini-4-neon', true)
    const llm = createAntigravityModels({
      subprocess: { spawn() { throw new Error('should not spawn when exhausted') } },
      cliPath: () => FAKE_ACP,
      root: dir,
      models,
      isQuotaExhausted: id => isModelQuotaExhausted(quota, id),
    })
    await assert.rejects(async () => {
      for await (const _ of llm.adapter.stream({
        model: 'gemini-4-neon',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      })) { /* noop */ }
    }, err => err.code === 'ACCOUNT_QUOTA')
  })
})

async function withReplay(mode, run, overrides = {}) {
  await withDir(async dir => {
    const models = createModels(dir)
    const model = 'gemini-4-neon'
    await models.replace([{ id: model, name: 'Gemini Neon', contextWindow: 1_048_576 }])
    await models.set(model, true)
    const log = join(dir, 'rpc.log')
    const trace = async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const llm = createAntigravityModels({
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: mode, FAKE_AGY_LOG: log } }),
      cliPath: () => FAKE_ACP, root: dir, models, batchMs: 5, ...overrides,
      ...(mode === 'stall-after-tool' ? { promptMs: 1500 } : {}),
    })
    const request = {
      sessionId: 'replay', model,
      tools: [{ name: 'bash', description: 'PRIVATE_TOOL_SCHEMA', parameters: { type: 'object' } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'old request' }] }],
    }
    const collect = options => Array.fromAsync(llm.adapter.stream({ ...request, ...options }))
    try { await run(collect, request, llm, trace) } finally { await llm.stopAll() }
  })
}

test('compaction sends the final checkpoint instruction after a long history without host tools', async () => {
  await withReplay('check-summary', async (collect, request) => {
    const events = await collect({ purpose: 'compaction', messages: [
      ...request.messages,
      { role: 'assistant', content: [{ type: 'text', text: '旧'.repeat(55_000) }] },
      { role: 'user', content: [{ type: 'text', text: 'LATEST_CHECKPOINT' }] },
    ] })
    assert.equal(events.find(e => e.type === 'text-delta')?.text, 'summary')
  })
})

for (const mode of ['thought-only', 'max-tokens', 'missing-tail']) {
  test('compaction rejects an incomplete summary: ' + mode, async () => {
    await withReplay(mode, collect => assert.rejects(collect({ purpose: 'compaction' }),
      err => err.failure?.code === 'INVALID_RESPONSE' && /摘要/.test(err.message)))
  })
}

test('a timeout after a host tool result stops automatic retry and stale tool results cannot restart the task', async () => {
  await withReplay('stall-after-tool', async (collect, request) => {
    const events = await collect({})
    const call = events.find(e => e.type === 'block-end' && e.block.type === 'tool-call').block
    const messages = [...request.messages,
      { role: 'assistant', content: [call] },
      { role: 'tool', toolCallId: call.id, content: [{ type: 'text', text: 'already executed' }] },
    ]
    const interrupted = err => err.failure?.code === 'INVALID_RESPONSE' && /核对/.test(err.message)
    await assert.rejects(collect({ messages }), interrupted)
    await assert.rejects(collect({ messages }), interrupted)
  })
})

test('after session eviction the CLI receives both the long history and the latest correction', async () => {
  await withReplay('check-rebuild', async (collect, request, llm) => {
    const first = await collect({})
    assert.equal(first.find(e => e.type === 'text-delta')?.text, 'received A')
    await llm.forget(request.sessionId)
    const rebuilt = await collect({ messages: [
      ...request.messages,
      { role: 'assistant', content: [{ type: 'text', text: '旧'.repeat(55_000) }] },
      { role: 'user', content: [{ type: 'text', text: 'LATEST_CORRECTION' }] },
    ] })
    assert.equal(rebuilt.find(e => e.type === 'text-delta')?.text, 'received B')
  })
})

test('model budgets survive refresh and reject oversized UTF-8 replay before launching the CLI', async () => {
  await withDir(async dir => {
    const store = createModels(dir)
    await store.replace(readModelsFromConfig([{ category: 'model', options: [
      { value: 'known', name: 'Known', contextWindow: 128_000 },
      { value: 'unknown', name: 'Unknown', contextWindow: -1 },
    ] }]))
    await store.set('known', true)
    await store.set('unknown', true)
    const models = createModels(dir)
    let launched = false
    const fail = () => { launched = true; throw new Error('unexpected CLI access') }
    const llm = createAntigravityModels({ models, root: dir, cliPath: fail })
    assert.equal((await llm.adapter.resolveModel(PROVIDER, 'known')).context.contextWindow, 128_000)
    assert.equal((await llm.adapter.resolveModel(PROVIDER, 'unknown')).context.contextWindow, 200_000)
    const options = { model: 'known', messages: [{ role: 'user', content: [{ type: 'text', text: '汉'.repeat(130_000) }] }] }
    await assert.rejects(Array.fromAsync(llm.adapter.stream(options)), { code: 'CONTEXT_WINDOW_EXCEEDED' })
    await assert.rejects(Array.fromAsync(llm.adapter.stream({ ...options, purpose: 'compaction' })), { code: 'INVALID_RESPONSE' })
    assert.equal(launched, false)
    await llm.stopAll()
  })
})

test('ACP usage size overrides discovery and survives a usage update without size', async () => {
  await withReplay('report-size', async (collect, request, llm) => {
    await collect({})
    assert.equal((await llm.adapter.resolveModel(PROVIDER, request.model)).context.contextWindow, 192_000)
  })
})

for (const [mode, code] of [['structured-overflow', 'CONTEXT_WINDOW_EXCEEDED'], ['unrelated-error', 'SERVER']]) {
  test('only structured context errors trigger recovery: ' + mode, async () => {
    await withReplay(mode, collect => assert.rejects(collect({}), { code }))
  })
}

test('single-message budget counts UTF-8 framing, excludes duplicate tool schemas and guards every replay', async () => {
  const { createWriter } = await import('../lib/transcript.js')
  await withReplay('ok', async (collect, request, llm) => {
    const tools = [{ name: 'bash', description: 'PRIVATE_TOOL_SCHEMA'.repeat(10_000), parameters: {} }]
    const system = '规'.repeat(9000)
    const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
    const writer = createWriter('key', request.sessionId)
    const base = writer.whole({ system, tools, messages: [user('')] })
    assert.ok(!base.includes('PRIVATE_TOOL_SCHEMA'))
    assert.ok(base.includes('tools/list'))
    const text = 'x'.repeat(180_000 - Buffer.byteLength(base))
    const messages = [user(text)]
    const options = { system, tools, messages }
    const events = await collect(options)
    assert.equal(events.at(-1).reason.kind, 'stop')
    const answer = events.find(e => e.type === 'text-delta').text
    const continued = [...messages, { role: 'assistant', content: [{ type: 'text', text: answer }] }, user('长'.repeat(60_000))]
    await assert.rejects(collect({ ...options, messages: continued }), { code: 'CONTEXT_WINDOW_EXCEEDED' })
    await llm.forget(request.sessionId)
    await assert.rejects(collect({ ...options, messages: [user(text + 'x')] }), { code: 'CONTEXT_WINDOW_EXCEEDED' })
    await assert.rejects(collect({ purpose: 'compaction', messages: [user('长'.repeat(60_000))] }), { code: 'INVALID_RESPONSE' })
  })
})

test('usage is emitted once before finish, falls back to notification and never leaks across prompts', async () => {
  await withReplay('usage-pair', async (collect, request) => {
    const messages = [...request.messages]
    for (let i = 0; i < 3; i++) {
      const events = await collect({ messages: [...messages] })
      const usage = events.filter(e => e.type === 'usage')
      assert.equal(usage.length, i < 2 ? 1 : 0)
      if (i < 2) {
        assert.equal(events.at(-2).type, 'usage')
        assert.deepEqual(usage[0].usage, { inputTokens: 80, outputTokens: 30, totalTokens: 130, cacheReadTokens: 20, reasoningTokens: 10 })
      }
      messages.push({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
        { role: 'user', content: [{ type: 'text', text: 'next' }] })
    }
  })
})

async function withEviction(mode, run, { large = false, subagent = false, ...overrides } = {}) {
  let evict
  const pool = {
    acquire: () => ({ setState() {}, release() {}, bindClose(fn) { evict = fn } }),
  }
  await withReplay(mode, async (collect, request, llm, trace) => {
    if (large) request.messages[0].content[0].text = 'A'.repeat(178_000)
    if (subagent) request.origin = 'subagent'
    const answer = (await collect()).find(e => e.type === 'text-delta').text
    const messages = [...request.messages,
      { role: 'assistant', content: [{ type: 'text', text: answer }] },
      { role: 'user', content: [{ type: 'text', text: 'B'.repeat(3000) }] }]
    const cwd = (await trace())[0].cwd
    const next = options => collect({ messages, ...options })
    await run({ evict, next, llm, request, trace, cwd })
  }, { pool, ...overrides })
}

test('resume during eviction uses a new process and bridge and sends only the delta beyond 180KB', async () => {
  await withEviction('resume-ok', async ({ evict, next, trace, cwd, llm }) => {
    const closing = evict()
    const events = await next()
    assert.ok(!events.some(e => e.text?.includes('OLD_REPLY')))
    await closing
    const rows = await trace()
    const starts = rows.filter(r => r.cwd)
    assert.deepEqual(starts.map(r => r.cwd), [cwd, cwd])
    assert.notEqual(starts[0].pid, starts[1].pid)
    assert.equal(rows.find(r => r.rpc === 'session/resume').sessionId, 'agy-fake-session-1')
    assert.equal(new Set(rows.map(r => r.bridgeUrl).filter(Boolean)).size, 2)
    const sizes = rows.filter(r => r.promptBytes).map(r => r.promptBytes)
    assert.equal(sizes.length, 2)
    assert.ok(sizes[0] > 178_000 && sizes[1] > 3000 && sizes[1] < 3200)
    await llm.stopAll()
    await assert.rejects(stat(cwd), { code: 'ENOENT' })
  }, { large: true })
})

test('missing session permits bounded rebuild, foreign session never gets a prompt or retry', async () => {
  for (const mode of ['resume-missing', 'resume-foreign']) {
    await withEviction(mode, async ({ evict, next, trace }) => {
      await evict()
      const missing = mode === 'resume-missing'
      if (missing) await next()
      else await assert.rejects(next(), { code: 'INVALID_RESPONSE' })
      const rows = await trace()
      assert.equal(rows.filter(r => r.rpc === 'session/resume').length, 1)
      assert.equal(rows.filter(r => r.rpc === 'session/new').length, missing ? 2 : 1)
      assert.equal(rows.filter(r => r.promptBytes).length, missing ? 2 : 1)
    })
  }
  await withEviction('resume-missing', async ({ evict, next, trace }) => {
    await evict()
    await assert.rejects(next(), { code: 'CONTEXT_WINDOW_EXCEEDED' })
    assert.equal((await trace()).filter(r => r.promptBytes).length, 1)
  }, { large: true })
})

test('changed history or tools rebuild from scratch and remove the saved directory', async () => {
  for (const options of [{ messages: [{ role: 'user', content: [{ type: 'text', text: 'edited' }] }] }, { tools: [] }]) {
    await withEviction('resume-ok', async ({ evict, next, trace, cwd }) => {
      await evict()
      await next(options)
      await assert.rejects(stat(cwd), { code: 'ENOENT' })
      assert.equal((await trace()).filter(r => r.rpc === 'session/new').length, 2)
    })
  }
})

test('idle timeout can resume, forget, expiry, stopModel and subagent eviction remove state', async () => {
  for (const action of ['idle', 'forget', 'expiry', 'stopModel', 'subagent']) {
    await withEviction('resume-ok', async ({ evict, next, llm, request, trace, cwd }) => {
      if (action === 'idle') {
        await new Promise(resolve => setTimeout(resolve, 60))
        await next()
        assert.ok((await trace()).some(r => r.rpc === 'session/resume'))
        await llm.stopAll()
      } else {
        await evict()
        if (action === 'forget') await llm.forget(request.sessionId)
        if (action === 'stopModel') await llm.stopModel(request.model)
        if (action === 'expiry') await new Promise(resolve => setTimeout(resolve, 100))
      }
      await assert.rejects(stat(cwd), { code: 'ENOENT' })
    }, { idleMs: action === 'idle' ? 5 : 60000, resumeMs: action === 'expiry' ? 15 : 60000, subagent: action === 'subagent' })
  }
})
