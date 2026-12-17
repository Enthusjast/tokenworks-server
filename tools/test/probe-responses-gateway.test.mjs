import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  analyzeResponsesStream,
  evaluateProbeResults,
  formatProbeReport,
  parseProbeArgs,
  parseSseEvents,
  redactSecrets,
  runResponsesGatewayProbe,
} from '../probes/probe-responses-gateway.mjs'

const probeScriptPath = fileURLToPath(new URL('../probes/probe-responses-gateway.mjs', import.meta.url))

function sseFrame(event) {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

function completedTextSse(text = 'OK') {
  return [
    sseFrame({ type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } }),
    sseFrame({ type: 'response.output_text.delta', output_index: 0, delta: text }),
    sseFrame({
      type: 'response.completed',
      response: {
        id: 'resp_1',
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      },
    }),
    'data: [DONE]\n\n',
  ].join('')
}

function completedFunctionCallSse({ name, callId, itemId, args = '{"value":"ping"}' }) {
  const item = { type: 'function_call', id: itemId, call_id: callId, name, arguments: args }
  return [
    sseFrame({ type: 'response.created', response: { id: 'resp_fc', status: 'in_progress' } }),
    sseFrame({ type: 'response.output_item.added', output_index: 0, item }),
    sseFrame({ type: 'response.output_item.done', output_index: 0, item }),
    sseFrame({
      type: 'response.completed',
      response: { id: 'resp_fc', status: 'completed', output: [item] },
    }),
  ].join('')
}

async function startMockGateway(t, handler) {
  const requests = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk.toString('utf8') })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      requests.push({ method: req.method, url: req.url, headers: req.headers, body })
      handler(req, res, body, requests)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests }
}

test('parseProbeArgs reads CLI and environment variables and rejects invalid input', () => {
  const fromEnv = parseProbeArgs([], {
    TOKENWORKS_PROBE_BASE_URL: 'https://gateway.example.edu/v1/',
    TOKENWORKS_PROBE_API_KEY: 'sk-test-env-key',
    TOKENWORKS_PROBE_MODEL: 'gpt-5',
  })
  assert.equal(fromEnv.baseUrl, 'https://gateway.example.edu/v1')
  assert.equal(fromEnv.apiKey, 'sk-test-env-key')
  assert.equal(fromEnv.model, 'gpt-5')
  assert.equal(fromEnv.reasoningEffort, 'low')
  assert.equal(fromEnv.timeoutMs, 30_000)

  const fromCli = parseProbeArgs([
    '--base-url', 'http://127.0.0.1:4000/v1',
    '--api-key', 'sk-cli-key',
    '--model', 'resp-1',
    '--reasoning-effort', 'medium',
    '--timeout-ms', '5000',
    '--json',
  ], {})
  assert.equal(fromCli.baseUrl, 'http://127.0.0.1:4000/v1')
  assert.equal(fromCli.reasoningEffort, 'medium')
  assert.equal(fromCli.timeoutMs, 5000)
  assert.equal(fromCli.jsonOnly, true)

  assert.equal(parseProbeArgs(['--help'], {}).help, true)
  assert.throws(() => parseProbeArgs([], {}), /Missing --base-url/)
  assert.throws(() => parseProbeArgs(['--base-url', 'https://a.example/v1'], {}), /Missing --api-key/)
  assert.throws(() => parseProbeArgs(['--base-url', 'https://a.example/v1', '--api-key', 'k'], {}), /Missing --model/)
  assert.throws(() => parseProbeArgs(['--base-url', 'https://a.example/v1', '--api-key', 'k', '--model', 'm', '--timeout-ms', '0'], {}), /positive integer/)
})

test('redactSecrets masks raw keys and Bearer tokens', () => {
  const secret = 'tw_probe_secret_987654321'
  const bearerToken = ['synthetic', 'token12345678'].join('')
  const input = `failed for ${secret} with ${'Authorization'}: ${'Bearer'} ${bearerToken}`
  const redacted = redactSecrets(input, secret)
  assert.equal(redacted.includes(secret), false)
  assert.equal(redacted.includes(bearerToken), false)
  assert.match(redacted, /\[REDACTED\]/)
})

test('parseSseEvents and analyzeResponsesStream handle completed, reasoning, and failed streams', () => {
  const events = parseSseEvents([
    sseFrame({ type: 'response.created', response: { id: 'resp_r1' } }),
    sseFrame({ type: 'response.reasoning_summary_text.delta', output_index: 0, delta: 'Thinking...' }),
    sseFrame({
      type: 'response.completed',
      response: {
        id: 'resp_r1',
        status: 'completed',
        output: [{ type: 'reasoning', id: 'rs_1', summary: [{ text: 'Thinking...' }], encrypted_content: 'enc_blob' }],
      },
    }),
  ].join(''))
  const summary = analyzeResponsesStream(events)
  assert.equal(summary.terminalEvent, 'response.completed')
  assert.equal(summary.reasoningSummarySeen, true)
  assert.equal(summary.encryptedReasoningSeen, true)

  const failed = analyzeResponsesStream(parseSseEvents(sseFrame({
    type: 'response.failed',
    response: { status: 'failed', error: { code: 'server_error', message: 'backend down' } },
  })))
  assert.equal(failed.terminalEvent, 'response.failed')
  assert.match(failed.error, /server_error: backend down/)
})

test('runResponsesGatewayProbe evaluates Phase 1A GO + Phase 1B tool_search GO without leaking API key or injecting top-level tool_search', async t => {
  const secretKey = 'probe-secret-key-never-leak-001'
  const gateway = await startMockGateway(t, (req, res, body) => {
    assert.equal(req.url, '/v1/responses')
    assert.equal(req.headers.authorization, `Bearer ${secretKey}`)
    assert.equal(body.store, false)
    assert.equal(body.stream, true)
    // Never allow top-level { type: "tool_search" } in tools
    if (Array.isArray(body.tools)) {
      assert.equal(body.tools.some(tool => tool.type === 'tool_search'), false)
    }

    // Reject reasoning.effort="none" and echo the secret in error body to test redaction
    if (body.reasoning?.effort === 'none') {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `effort none unsupported for key ${secretKey}` } }))
      return
    }
    // Reject additional_tools path so tool_search path is selected
    if (Array.isArray(body.input) && body.input.some(item => item.type === 'additional_tools')) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'additional_tools not supported' } }))
      return
    }
    // Respond with dynamic_probe_tool call for tool_search_output probe
    if (Array.isArray(body.input) && body.input.some(item => item.type === 'tool_search_output')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(completedFunctionCallSse({ name: 'dynamic_probe_tool', callId: 'call_ts1', itemId: 'fc_ts1', args: '{"token":"phase1b"}' }))
      return
    }
    // Respond with echo_probe call for function_call prefix probe
    if (Array.isArray(body.tools) && body.tools.some(tool => tool.name === 'echo_probe')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(completedFunctionCallSse({ name: 'echo_probe', callId: 'call_echo1', itemId: 'fc_echo1' }))
      return
    }
    // Reasoning probes return summary + encrypted_content
    if (body.reasoning?.summary === 'auto' || (Array.isArray(body.include) && body.include.includes('reasoning.encrypted_content'))) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end([
        sseFrame({ type: 'response.created', response: { id: 'resp_reason' } }),
        sseFrame({ type: 'response.reasoning_summary_text.delta', output_index: 0, delta: 'step' }),
        sseFrame({
          type: 'response.completed',
          response: {
            id: 'resp_reason',
            status: 'completed',
            output: [
              { type: 'reasoning', id: 'rs_1', summary: [{ text: 'step' }], encrypted_content: 'cipher_1' },
              { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '323', annotations: [] }] },
            ],
          },
        }),
      ].join(''))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(completedTextSse('OK'))
  })

  const report = await runResponsesGatewayProbe({
    baseUrl: gateway.baseUrl,
    apiKey: secretKey,
    model: 'gpt-5',
  })

  assert.equal(report.evaluation.phase1A.verdict, 'GO')
  assert.equal(report.evaluation.phase1B.verdict, 'GO')
  assert.equal(report.evaluation.phase1B.preferredPath, 'tool_search')
  assert.equal(report.probes.functionCallItemIdPrefix.allStartWithFc, true)
  assert.equal(report.probes.toolSearchHistoryItems.calledDynamicTool, true)
  assert.equal(report.probes.additionalToolsItem.ok, false)

  assert.deepEqual(report.evaluation.recommendedCompat, {
    supportsDeveloperRole: true,
    supportsMaxOutputTokens: true,
    supportsStrictMode: false,
    supportsLongCacheRetention: false,
    supportsMidConvoSystemMessages: true,
    supportsToolSearch: true,
    supportsAdditionalTools: false,
    omitReasoningWhenOff: true,
    supportsReasoningSummary: true,
    supportsEncryptedReasoning: true,
    sendPromptCacheKey: true,
  })

  const rendered = formatProbeReport(report)
  const serialized = JSON.stringify(report)
  assert.equal(rendered.includes(secretKey), false, 'formatted report must never contain apiKey')
  assert.equal(serialized.includes(secretKey), false, 'JSON report must never contain apiKey')
  assert.match(rendered, /Phase 1A \(Responses API\): GO/)
  assert.match(rendered, /Phase 1B \(Tool Search\):\s+GO \(preferredPath=tool_search\)/)
})

test('runResponsesGatewayProbe downgrades compat safely when optional capabilities are rejected', async t => {
  const gateway = await startMockGateway(t, (_req, res, body) => {
    const input = Array.isArray(body.input) ? body.input : []
    if (input.some(item => item.role === 'developer')) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'developer role not supported' } }))
      return
    }
    if (input.filter(item => item.role === 'system').length > 1) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'mid-convo system rejected' } }))
      return
    }
    if (body.reasoning?.summary !== undefined || body.reasoning?.effort === 'none') {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'unsupported reasoning option' } }))
      return
    }
    if (Array.isArray(body.include)) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'include unsupported' } }))
      return
    }
    if (body.prompt_cache_key !== undefined) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'prompt_cache_key unsupported' } }))
      return
    }
    if (Array.isArray(body.tools) && body.tools.some(tool => tool.name === 'echo_probe')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(completedFunctionCallSse({ name: 'echo_probe', callId: 'call_1', itemId: 'item_non_fc' }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(completedTextSse('OK'))
  })

  const report = await runResponsesGatewayProbe({
    baseUrl: gateway.baseUrl,
    apiKey: 'probe-key-2',
    model: 'compat-model',
  })

  assert.equal(report.evaluation.phase1A.verdict, 'GO')
  assert.equal(report.evaluation.phase1B.verdict, 'NO-GO')
  assert.equal(report.probes.functionCallItemIdPrefix.allStartWithFc, false)
  assert.deepEqual(report.evaluation.recommendedCompat, {
    supportsDeveloperRole: false,
    supportsMaxOutputTokens: true,
    supportsStrictMode: false,
    supportsLongCacheRetention: false,
    supportsMidConvoSystemMessages: false,
    supportsToolSearch: false,
    supportsAdditionalTools: false,
    omitReasoningWhenOff: true,
    supportsReasoningSummary: false,
    supportsEncryptedReasoning: false,
    sendPromptCacheKey: false,
  })
})

function runCli(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [probeScriptPath, ...args], { encoding: 'utf8', env }, (error, stdout, stderr) => {
      resolve({ status: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })
    })
  })
}

test('CLI execution returns exit 0 on GO, exit 2 on NO-GO, and never prints API key', async t => {
  const secretKey = 'cli-secret-token-xyz-999'
  const okGateway = await startMockGateway(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(completedTextSse('OK'))
  })
  const okRun = await runCli(
    ['--base-url', okGateway.baseUrl, '--model', 'gpt-5', '--json'],
    { ...process.env, TOKENWORKS_PROBE_API_KEY: secretKey },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.equal(okRun.stdout.includes(secretKey), false)
  assert.equal(okRun.stderr.includes(secretKey), false)
  const parsedOk = JSON.parse(okRun.stdout)
  assert.equal(parsedOk.evaluation.phase1A.verdict, 'GO')

  const failGateway = await startMockGateway(t, (_req, res) => {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: `not found (${secretKey})` } }))
  })
  const failRun = await runCli(
    ['--base-url', failGateway.baseUrl, '--model', 'gpt-5', '--json'],
    { ...process.env, TOKENWORKS_PROBE_API_KEY: secretKey },
  )
  assert.equal(failRun.status, 2)
  assert.equal(failRun.stdout.includes(secretKey), false)
  assert.equal(failRun.stderr.includes(secretKey), false)
  const parsedFail = JSON.parse(failRun.stdout)
  assert.equal(parsedFail.evaluation.phase1A.verdict, 'NO-GO')
  assert.equal(parsedFail.evaluation.phase1B.verdict, 'NO-GO')
})

test('evaluateProbeResults prefers additional_tools when it triggers dynamic tool call', () => {
  const evaluated = evaluateProbeResults({
    basicStreaming: { ok: true },
    developerRole: { ok: true },
    functionCallItemIdPrefix: { ok: true, observedItemIds: ['fc_1'], allStartWithFc: true },
    omitReasoning: { ok: true },
    reasoningEffortNone: { ok: true },
    reasoningSummaryAuto: { ok: true },
    encryptedReasoningInclude: { ok: true },
    tokenworksSessionHeader: { ok: true },
    promptCacheKey: { ok: true },
    midConvoDeveloper: { ok: true },
    toolSearchHistoryItems: { ok: true, calledDynamicTool: false },
    additionalToolsItem: { ok: true, calledDynamicTool: true },
  })
  assert.equal(evaluated.phase1A.verdict, 'GO')
  assert.equal(evaluated.phase1B.verdict, 'GO')
  assert.equal(evaluated.phase1B.preferredPath, 'additional_tools')
  assert.equal(evaluated.recommendedCompat.supportsAdditionalTools, true)
  assert.equal(evaluated.recommendedCompat.supportsToolSearch, false)
})

test('evaluateProbeResults marks verdict INCONCLUSIVE when HTTP 429 rate limit occurs', () => {
  const evaluated = evaluateProbeResults({
    basicStreaming: { ok: true, httpStatus: 200 },
    developerRole: { ok: true, httpStatus: 200 },
    functionCallItemIdPrefix: { ok: true, httpStatus: 200, observedItemIds: ['fc_1'], allStartWithFc: true },
    omitReasoning: { ok: true, httpStatus: 200 },
    reasoningEffortNone: { ok: true, httpStatus: 200 },
    reasoningSummaryAuto: { ok: true, httpStatus: 200 },
    encryptedReasoningInclude: { ok: false, httpStatus: 429, error: 'HTTP 429: Rate limit exceeded' },
    tokenworksSessionHeader: { ok: false, httpStatus: 429, error: 'HTTP 429: Rate limit exceeded' },
    promptCacheKey: { ok: false, httpStatus: 429, error: 'HTTP 429: Rate limit exceeded' },
    midConvoDeveloper: { ok: false, httpStatus: 429, error: 'HTTP 429: Rate limit exceeded' },
    toolSearchHistoryItems: { ok: false, httpStatus: 429, error: 'HTTP 429: Rate limit exceeded', calledDynamicTool: false },
    additionalToolsItem: { ok: false, httpStatus: 429, error: 'HTTP 429: Rate limit exceeded', calledDynamicTool: false },
  })
  assert.equal(evaluated.rateLimited, true)
  assert.equal(evaluated.phase1A.verdict, 'INCONCLUSIVE')
  assert.equal(evaluated.phase1B.verdict, 'INCONCLUSIVE')
})

test('evaluateProbeResults rejects Phase 1B when gateway returns HTTP 200 but silently ignores dynamic tools', () => {
  const evaluated = evaluateProbeResults({
    basicStreaming: { ok: true, httpStatus: 200 },
    developerRole: { ok: true, httpStatus: 200 },
    functionCallItemIdPrefix: { ok: true, httpStatus: 200, observedItemIds: ['fc_1'], allStartWithFc: true },
    omitReasoning: { ok: true, httpStatus: 200 },
    reasoningEffortNone: { ok: true, httpStatus: 200 },
    reasoningSummaryAuto: { ok: true, httpStatus: 200 },
    encryptedReasoningInclude: { ok: true, httpStatus: 200 },
    tokenworksSessionHeader: { ok: true, httpStatus: 200 },
    promptCacheKey: { ok: true, httpStatus: 200 },
    midConvoDeveloper: { ok: true, httpStatus: 200 },
    toolSearchHistoryItems: { ok: true, httpStatus: 200, calledDynamicTool: false },
    additionalToolsItem: { ok: false, httpStatus: 400 },
  })
  assert.equal(evaluated.phase1A.verdict, 'GO')
  assert.equal(evaluated.phase1B.verdict, 'NO-GO')
  assert.equal(evaluated.phase1B.preferredPath, 'none')
  assert.equal(evaluated.recommendedCompat.supportsToolSearch, false)
})
