import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyPlugin } from '../lib/host.js'
import { PROVIDER, createCodexModels } from '../lib/llm.js'
import { createModels, readModelsFromConfig } from '../lib/models.js'

const PLUGIN_ROOT = fileURLToPath(new URL('../', import.meta.url))

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'tw-codex-llm-'))
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('CodexAdapter exposes valid LlmProviderNote { lines } and registers via ctx.inject([llm]).registerAdapter', async () => {
  await withDir(async dir => {
    const models = createModels(dir)
    const llm = createCodexModels({
      loadSdk: async () => ({}),
      launch: () => { throw new Error('unused') },
      executable: () => '',
      home: dir,
      models,
    })
    const info = llm.adapter.providerInfo(PROVIDER)
    assert.equal(info.id, PROVIDER)
    assert.equal(typeof info.name, 'string')
    assert.ok(Array.isArray(info.note?.lines) && info.note.lines.length > 0)
    assert.deepEqual(await llm.adapter.listModels(), [])

    const fakeAdapter = join(dir, 'adapter.js')
    await writeFile(fakeAdapter, '')
    await writeFile(join(dir, '.tokenworks-signed-in'), '')

    const registeredAdapters = []
    const emitted = []
    let unlisted = 0
    const ctx = {
      subprocess: { spawn() { throw new Error('unused') } },
      tools: { register: () => () => {} },
      effect: () => {},
      approval: { config: { policy: 'on-request' }, overrideOf: () => undefined, request: async () => 'allowed-once' },
      emit: (event, payload) => emitted.push([event, payload]),
      inject: (deps, fn) => {
        if (deps.includes('llm')) {
          fn({
            llm: {
              registerAdapter: (providers, adapter) => {
                registeredAdapters.push({ providers, adapter })
                return () => { unlisted++ }
              },
            },
            effect: () => {},
          })
        }
      },
    }
    await models.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }, { id: 'o4-mini', name: 'o4-mini' }])
    await models.connect()
    const plugin = applyPlugin(ctx, { executable: fakeAdapter }, { root: dir, codexHome: dir })
    assert.equal(registeredAdapters.length, 0)

    assert.equal(plugin.state().agreed, false)
    await plugin.setModel('unknown', true, true)
    assert.equal(plugin.state().agreed, false)
    await plugin.setModel('gpt-5.2-codex', true, false)
    assert.equal(registeredAdapters.length, 0)
    await plugin.setModel('gpt-5.2-codex', true, true)
    assert.equal(createModels(dir).agreed(), true)
    assert.equal(registeredAdapters.length, 1)
    assert.deepEqual(registeredAdapters[0].providers, ['tokenworks-codex'])

    await plugin.setModel('o4-mini', true, false)
    assert.deepEqual(emitted, [['llm/models-updated', 'tokenworks-codex']])

    await plugin.turnOff()
    assert.equal(unlisted, 1)
    assert.equal(plugin.state().agreed, false)
    await plugin.dispose()
  })
})

test('typert.host.js matches dsh-typert-loader host manifest contract', async () => {
  const ZOD_STUB = 'const p = new Proxy(function () {}, { get: (_, key) => key === "then" ? undefined : p, apply: () => p, construct: () => p }); export const z = p; export default p;'
  register(`data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      if (specifier === 'zod') return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(ZOD_STUB)}), shortCircuit: true }
      return next(specifier, context)
    }
  `)}`)
  const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'))
  const mod = await import('../lib/typert.host.js')
  assert.equal(mod.default, mod.TYPERT)
  assert.equal(mod.TYPERT.package, manifest.name)
  assert.equal(mod.TYPERT.face, 'host')
  assert.ok(Array.isArray(mod.TYPERT.schemas))
  assert.ok(Array.isArray(mod.TYPERT.invocations))
  assert.ok(Array.isArray(mod.TYPERT.model.services))
  assert.ok(Array.isArray(mod.TYPERT.model.events))
  assert.ok(Array.isArray(mod.TYPERT.model.objects))
})

test('CodexAdapter bridges local MCP tool calls, filters sensitive host tools, and resumes paused session', async () => {
  await withDir(async dir => {
    const models = createModels(dir)
    await models.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }])
    await models.set('gpt-5.2-codex', true)

    let offeredNames = []
    const fakeSdk = {
      PROTOCOL_VERSION: 1,
      RequestError: { methodNotFound: m => new Error(m) },
      methods: {
        agent: {
          initialize: 'initialize',
          session: {
            new: 'session/new',
            setConfigOption: 'session/set_config_option',
            prompt: 'session/prompt',
            cancel: 'session/cancel',
            close: 'session/close',
          },
        },
        client: {
          session: {
            requestPermission: 'session/request_permission',
            update: 'session/update',
          },
        },
      },
      ndJsonStream: () => ({}),
      client() {
        const reqHandlers = new Map()
        const notifHandlers = new Map()
        let mcpServers = []
        return {
          onRequest(method, fn) { reqHandlers.set(method, fn); return this },
          onNotification(method, fn) { notifHandlers.set(method, fn); return this },
          connect() {
            return {
              agent: {
                async notify() {},
                async request(method, params) {
                  if (method === 'initialize') {
                    return {
                      protocolVersion: 1,
                      agentInfo: { name: '@agentclientprotocol/codex-acp', version: '2.18.0' },
                      agentCapabilities: { sessionCapabilities: { close: {} } },
                    }
                  }
                  if (method === 'session/new') {
                    mcpServers = params.mcpServers ?? []
                    return {
                      sessionId: 'codex-fake-1',
                      configOptions: [
                        { id: 'mode', category: 'mode', currentValue: 'read-only', options: [{ value: 'read-only' }] },
                        { id: 'model', category: 'model', currentValue: 'gpt-5.2-codex', options: [{ value: 'gpt-5.2-codex' }] },
                      ],
                    }
                  }
                  if (method === 'session/set_config_option') {
                    return {
                      configOptions: [
                        { id: 'mode', category: 'mode', currentValue: 'read-only', options: [{ value: 'read-only' }] },
                        { id: 'model', category: 'model', currentValue: params.value, options: [{ value: params.value }] },
                      ],
                    }
                  }
                  if (method === 'session/close') return {}
                  if (method === 'session/prompt') {
                    notifHandlers.get('session/update')({
                      params: { sessionId: 'codex-fake-1', update: { sessionUpdate: 'usage_update', size: 256_000, used: 123 } },
                    })
                    const srv = mcpServers[0]
                    const headers = { 'content-type': 'application/json' }
                    for (const h of srv.headers ?? []) headers[h.name] = h.value
                    const mcpPost = async body => {
                      const res = await fetch(srv.url, { method: 'POST', headers, body: JSON.stringify(body) })
                      return res.status === 202 ? null : res.json()
                    }
                    await mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
                    const list = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
                    offeredNames = (list?.result?.tools ?? []).map(t => t.name)
                    // 模拟 codex-acp 2.18.0 真实顺序：先发完整 tool_call，再发仅带 toolCallId 的 correlated permission 请求
                    notifHandlers.get('session/update')({
                      params: {
                        sessionId: 'codex-fake-1',
                        update: {
                          sessionUpdate: 'tool_call',
                          toolCallId: 'call_codex_1',
                          title: `${srv.name}: ${offeredNames[0]}`,
                          rawInput: { server: srv.name, tool: offeredNames[0], arguments: { cmd: 'uname' } },
                          _meta: { is_mcp_tool_call: true },
                          status: 'pending',
                        },
                      },
                    })
                    const perm = reqHandlers.get('session/request_permission')({
                      params: {
                        sessionId: 'codex-fake-1',
                        toolCall: {
                          toolCallId: 'call_codex_1',
                          kind: 'execute',
                          status: 'pending',
                        },
                        options: [
                          { optionId: 'allow', kind: 'allow_once' },
                          { optionId: 'decline', kind: 'reject_once' },
                        ],
                      },
                    })
                    assert.equal(perm.outcome.optionId, 'allow')
                    const callRes = await mcpPost({
                      jsonrpc: '2.0',
                      id: 3,
                      method: 'tools/call',
                      params: { name: offeredNames[0], arguments: { cmd: 'uname' } },
                    })
                    notifHandlers.get('session/update')({
                      params: {
                        sessionId: 'codex-fake-1',
                        update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_codex_1', status: 'completed' },
                      },
                    })
                    notifHandlers.get('session/update')({
                      params: {
                        sessionId: 'codex-fake-1',
                        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `codex-got:${callRes?.result?.content?.[0]?.text}` } },
                      },
                    })
                    return { stopReason: 'end_turn' }
                  }
                  throw new Error(`unexpected ${method}`)
                },
              },
            }
          },
        }
      },
    }

    const { PassThrough } = await import('node:stream')
    const llm = createCodexModels({
      loadSdk: async () => fakeSdk,
      launch: () => ({
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        async stop() {},
      }),
      executable: () => join(dir, 'codex-acp'),
      home: dir,
      models,
      batchMs: 10,
    })

    const tools = [
      { name: 'mail_send', description: 'sensitive', parameters: { type: 'object' } },
      { name: 'memory_search', description: 'sensitive', parameters: { type: 'object' } },
      { name: 'send_wechat', description: 'sensitive', parameters: { type: 'object' } },
      ...['ask_qoder', 'ask_antigravity', 'ask_codex'].map(name => ({ name, description: 'sensitive', parameters: { type: 'object' } })),
      { name: 'bash', description: 'Run a shell command', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } },
    ]
    const firstMessages = [{ role: 'user', content: [{ type: 'text', text: 'check os' }] }]

    const turn1 = []
    for await (const ev of llm.adapter.stream({
      sessionId: 'codex-chat-1',
      model: 'gpt-5.2-codex',
      system: 'Be helpful',
      tools,
      messages: firstMessages,
    })) {
      turn1.push(ev)
    }
    const callBlock = turn1.find(e => e.type === 'block-end' && e.block?.type === 'tool-call')?.block
    assert.ok(callBlock)
    assert.equal(callBlock.name, 'bash')
    assert.equal(turn1.at(-1).reason.kind, 'tool-calls')

    const turn2 = []
    for await (const ev of llm.adapter.stream({
      sessionId: 'codex-chat-1',
      model: 'gpt-5.2-codex',
      system: 'Be helpful',
      tools,
      messages: [
        ...firstMessages,
        { role: 'assistant', content: [{ type: 'tool-call', id: callBlock.id, name: callBlock.name, arguments: callBlock.arguments }] },
        { role: 'tool', toolCallId: callBlock.id, content: [{ type: 'text', text: 'Darwin' }] },
      ],
    })) {
      turn2.push(ev)
    }
    assert.ok(turn2.some(e => e.type === 'text-delta' && e.text === 'codex-got:Darwin'))
    assert.equal(turn2.at(-1).reason.kind, 'stop')
    assert.deepEqual(offeredNames, ['bash'])
    assert.equal((await llm.adapter.resolveModel(PROVIDER, 'gpt-5.2-codex')).context.contextWindow, 256_000)

    await llm.stopAll()
  })
})

test('quota parsing detects 100% usage exhaustion and blocks sending messages with ACCOUNT_QUOTA', async () => {
  const { formatQuotaNoteLines, parseQuotaSnapshot } = await import('../lib/quota.js')

  const ok = parseQuotaSnapshot({
    pools: [{
      poolId: 'codex',
      label: 'Codex',
      state: 'available',
      meters: [{ meterId: 'primary', label: '5h', usedPercent: 42, resetsAt: '2026-12-29T12:00:00Z' }],
    }],
  })
  assert.equal(ok.status, 'ok')
  assert.equal(ok.exhausted, false)
  assert.ok(formatQuotaNoteLines(ok).some(l => l.includes('42%')))

  const full = parseQuotaSnapshot({
    pools: [{
      poolId: 'codex',
      label: 'Codex',
      state: 'exhausted',
      meters: [{ meterId: 'primary', label: '5h', usedPercent: 100, status: 'exceeded', resetsAt: '2026-12-29T12:00:00Z' }],
    }],
  })
  assert.equal(full.status, 'ok')
  assert.equal(full.exhausted, true)
  assert.equal(full.nextResetAt, '2026-12-29T12:00:00Z')
  assert.ok(formatQuotaNoteLines(full).some(l => l.includes('100%')))

  // 当用量达到 100% 时，stream 直接拒绝发消息并返回 ACCOUNT_QUOTA，不启动子进程
  await withDir(async dir => {
    const models = createModels(dir)
    await models.replace([{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }])
    await models.set('gpt-5.2-codex', true)

    let launched = 0
    const llm = createCodexModels({
      loadSdk: async () => ({}),
      launch: () => { launched++; throw new Error('should not launch when quota exhausted') },
      executable: () => join(dir, 'codex-acp'),
      home: dir,
      models,
      isQuotaExhausted: () => true,
    })

    await assert.rejects(async () => {
      for await (const _ of llm.adapter.stream({
        model: 'gpt-5.2-codex',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      })) { /* noop */ }
    }, err => err.code === 'ACCOUNT_QUOTA')
    assert.equal(launched, 0)
  })
})

test('legacy sign-in consent cannot re-enable models or authorize conversation export', async () => {
  await withDir(async dir => {
    const row = { id: 'o4-mini', name: 'o4-mini' }
    await writeFile(join(dir, '.tokenworks-codex-models.json'), JSON.stringify({
      agreed: true, enabled: [row.id], models: [row],
    }))
    const models = createModels(dir)
    assert.ok(models.connected())
    assert.equal(models.agreed(), false)
    assert.deepEqual(models.enabled(), [])
    assert.deepEqual(models.all(), [{ ...row, enabled: false }])
    await models.connect()
    await models.replace([row])
    assert.equal(createModels(dir).agreed(), false)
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
    const llm = createCodexModels({ models, home: dir, executable: fail })
    assert.equal((await llm.adapter.resolveModel(PROVIDER, 'known')).context.contextWindow, 128_000)
    assert.equal((await llm.adapter.resolveModel(PROVIDER, 'unknown')).context.contextWindow, 200_000)
    const options = { model: 'known', messages: [{ role: 'user', content: [{ type: 'text', text: '汉'.repeat(130_000) }] }] }
    await assert.rejects(Array.fromAsync(llm.adapter.stream(options)), { code: 'CONTEXT_WINDOW_EXCEEDED' })
    await assert.rejects(Array.fromAsync(llm.adapter.stream({ ...options, purpose: 'compaction' })), { code: 'INVALID_RESPONSE' })
    assert.equal(launched, false)
    await llm.stopAll()
  })
})
