#!/usr/bin/env node
/**
 * Gate 0 probe for OpenAI Responses API enterprise gateways.
 *
 * Zero third-party dependencies (Node built-ins only). Reads connection settings
 * from CLI arguments or environment variables (`TOKENWORKS_PROBE_BASE_URL`,
 * `TOKENWORKS_PROBE_API_KEY`, `TOKENWORKS_PROBE_MODEL`) and NEVER prints or
 * serializes the API key.
 */

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_REASONING_EFFORT = 'low'
const MAX_SNIPPET_LENGTH = 400
const MAX_CACHE_KEY_LENGTH = 64

export function redactSecrets(text, apiKey = '') {
  if (typeof text !== 'string' || text.length === 0) return ''
  let clean = text
  if (typeof apiKey === 'string' && apiKey.length > 0) {
    clean = clean.split(apiKey).join('[REDACTED]')
  }
  return clean.replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]{8,}\b/gi, '$1[REDACTED]')
}

export function parseProbeArgs(argv = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'base-url': { type: 'string' },
      'api-key': { type: 'string' },
      model: { type: 'string' },
      'reasoning-effort': { type: 'string' },
      'timeout-ms': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  })

  if (values.help) {
    return { help: true }
  }

  const baseUrl = (values['base-url'] ?? env.TOKENWORKS_PROBE_BASE_URL ?? '').trim().replace(/\/+$/, '')
  const apiKey = (values['api-key'] ?? env.TOKENWORKS_PROBE_API_KEY ?? '').trim()
  const model = (values.model ?? env.TOKENWORKS_PROBE_MODEL ?? '').trim()
  const reasoningEffort = (values['reasoning-effort'] ?? env.TOKENWORKS_PROBE_REASONING_EFFORT ?? DEFAULT_REASONING_EFFORT).trim()
  const timeoutRaw = values['timeout-ms'] ?? env.TOKENWORKS_PROBE_TIMEOUT_MS
  const timeoutMs = timeoutRaw === undefined ? DEFAULT_TIMEOUT_MS : Number(timeoutRaw)

  if (!baseUrl) throw new Error('Missing --base-url or TOKENWORKS_PROBE_BASE_URL')
  const parsedUrl = new URL(baseUrl)
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new Error('baseUrl must use http:// or https://')
  }
  if (!apiKey) throw new Error('Missing --api-key or TOKENWORKS_PROBE_API_KEY')
  if (!model) throw new Error('Missing --model or TOKENWORKS_PROBE_MODEL')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error('timeoutMs must be a positive integer')
  }

  return {
    help: false,
    baseUrl,
    apiKey,
    model,
    reasoningEffort,
    timeoutMs,
    jsonOnly: values.json === true,
  }
}

export function parseSseEvents(rawText) {
  const events = []
  const chunks = rawText.replace(/\r\n/g, '\n').split('\n\n')
  for (const chunk of chunks) {
    const dataLines = []
    for (const line of chunk.split('\n')) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart())
      }
    }
    if (dataLines.length === 0) continue
    const payload = dataLines.join('\n').trim()
    if (!payload || payload === '[DONE]') continue
    try {
      events.push(JSON.parse(payload))
    } catch {
      events.push({ type: '__unparsed_sse_data__', raw: payload.slice(0, MAX_SNIPPET_LENGTH) })
    }
  }
  return events
}

function collectOutputArtifacts(items, state) {
  if (!Array.isArray(items)) return
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'function_call') {
      const key = `${item.call_id ?? ''}|${item.id ?? ''}|${item.name ?? ''}`
      if (!state.functionCallKeys.has(key)) {
        state.functionCallKeys.add(key)
        state.functionCalls.push({
          name: typeof item.name === 'string' ? item.name : null,
          callId: typeof item.call_id === 'string' ? item.call_id : null,
          itemId: typeof item.id === 'string' ? item.id : null,
          hasFcPrefix: typeof item.id === 'string' && item.id.startsWith('fc_'),
        })
      }
    } else if (item.type === 'reasoning') {
      if (Array.isArray(item.summary) && item.summary.some(part => typeof part?.text === 'string' && part.text.length > 0)) {
        state.reasoningSummarySeen = true
      }
      if (typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0) {
        state.encryptedReasoningSeen = true
      }
    } else if (item.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type === 'output_text' && typeof part.text === 'string' && part.text.length > 0 && state.text.length === 0) {
          state.text += part.text
        }
      }
    }
  }
}

export function analyzeResponsesStream(events, apiKey = '') {
  const state = {
    eventTypes: [],
    eventTypeSet: new Set(),
    responseId: null,
    terminalEvent: null,
    status: null,
    error: null,
    text: '',
    reasoningSummarySeen: false,
    encryptedReasoningSeen: false,
    functionCalls: [],
    functionCallKeys: new Set(),
    usage: null,
  }

  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    if (typeof event.type === 'string' && !state.eventTypeSet.has(event.type)) {
      state.eventTypeSet.add(event.type)
      state.eventTypes.push(event.type)
    }
    if (event.type === 'response.created' && typeof event.response?.id === 'string') {
      state.responseId = event.response.id
    } else if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
      state.text += event.delta
    } else if (event.type === 'response.reasoning_summary_text.delta' && typeof event.delta === 'string' && event.delta.length > 0) {
      state.reasoningSummarySeen = true
    } else if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done') {
      collectOutputArtifacts([event.item], state)
    } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
      state.terminalEvent = event.type
      state.status = event.response?.status ?? null
      if (typeof event.response?.id === 'string') state.responseId = event.response.id
      if (event.response?.usage && typeof event.response.usage === 'object') state.usage = event.response.usage
      collectOutputArtifacts(event.response?.output, state)
    } else if (event.type === 'response.failed') {
      state.terminalEvent = 'response.failed'
      state.status = event.response?.status ?? 'failed'
      const err = event.response?.error
      const message = err
        ? `${err.code ?? 'failed'}: ${err.message ?? 'response.failed'}`
        : 'response.failed'
      state.error = redactSecrets(message, apiKey)
    } else if (event.type === 'error') {
      state.terminalEvent = 'error'
      const message = `${event.code ?? 'error'}: ${event.message ?? 'stream error'}`
      state.error = redactSecrets(message, apiKey)
    }
  }

  return {
    eventTypes: state.eventTypes,
    responseId: state.responseId,
    terminalEvent: state.terminalEvent,
    status: state.status,
    error: state.error,
    textPreview: redactSecrets(state.text, apiKey).slice(0, 120),
    reasoningSummarySeen: state.reasoningSummarySeen,
    encryptedReasoningSeen: state.encryptedReasoningSeen,
    functionCalls: state.functionCalls,
    usage: state.usage,
  }
}

export async function sendResponsesProbe({
  baseUrl,
  apiKey,
  body,
  headers = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/responses`
  const startedAt = Date.now()
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        authorization: `Bearer ${apiKey}`,
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })

    const durationMs = Date.now() - startedAt
    const contentType = response.headers.get('content-type') ?? ''
    const requestId = response.headers.get('x-request-id') ?? response.headers.get('openai-request-id') ?? null
    const rawBody = await response.text()
    const safeSnippet = redactSecrets(rawBody, apiKey).slice(0, MAX_SNIPPET_LENGTH)

    if (!response.ok) {
      let errorDetail = safeSnippet
      try {
        const parsed = JSON.parse(rawBody)
        const msg = parsed?.error?.message ?? parsed?.message
        if (typeof msg === 'string' && msg.length > 0) {
          errorDetail = redactSecrets(msg, apiKey).slice(0, MAX_SNIPPET_LENGTH)
        }
      } catch {
        // Keep safeSnippet.
      }
      return {
        ok: false,
        httpStatus: response.status,
        durationMs,
        contentType,
        requestId,
        error: `HTTP ${response.status}: ${errorDetail || response.statusText}`,
        stream: null,
      }
    }

    if (contentType.toLowerCase().includes('text/event-stream') || rawBody.includes('data:')) {
      const events = parseSseEvents(rawBody)
      const stream = analyzeResponsesStream(events, apiKey)
      const ok = stream.error === null && (stream.terminalEvent === 'response.completed' || stream.terminalEvent === 'response.incomplete')
      return {
        ok,
        httpStatus: response.status,
        durationMs,
        contentType,
        requestId,
        error: stream.error ?? (ok ? null : `Stream ended without terminal completed event (${stream.terminalEvent ?? 'none'})`),
        stream,
      }
    }

    // Fallback: some proxies return a JSON response object even with stream: true.
    try {
      const parsed = JSON.parse(rawBody)
      const stream = analyzeResponsesStream([{ type: 'response.completed', response: parsed }], apiKey)
      const ok = parsed?.error == null && (parsed?.status === 'completed' || parsed?.status === 'incomplete' || Array.isArray(parsed?.output))
      return {
        ok,
        httpStatus: response.status,
        durationMs,
        contentType,
        requestId,
        error: ok ? null : redactSecrets(parsed?.error?.message ?? 'Non-SSE response without completed output', apiKey),
        stream,
      }
    } catch {
      return {
        ok: false,
        httpStatus: response.status,
        durationMs,
        contentType,
        requestId,
        error: `Unparseable response body: ${safeSnippet}`,
        stream: null,
      }
    }
  } catch (error) {
    return {
      ok: false,
      httpStatus: null,
      durationMs: Date.now() - startedAt,
      contentType: null,
      requestId: null,
      error: redactSecrets(error instanceof Error ? error.message : String(error), apiKey),
      stream: null,
    }
  }
}

export function evaluateProbeResults(probes) {
  const basicOk = probes.basicStreaming?.ok === true
  const developerRoleOk = probes.developerRole?.ok === true
  const omitReasoningOk = probes.omitReasoning?.ok === true
  const effortNoneOk = probes.reasoningEffortNone?.ok === true
  const summaryOk = probes.reasoningSummaryAuto?.ok === true
  const encryptedOk = probes.encryptedReasoningInclude?.ok === true
  const sessionHeaderOk = probes.tokenworksSessionHeader?.ok === true
  const promptCacheKeyOk = probes.promptCacheKey?.ok === true
  const midConvoDevOk = probes.midConvoDeveloper?.ok === true
  const toolSearchOk = probes.toolSearchHistoryItems?.ok === true
  const additionalToolsOk = probes.additionalToolsItem?.ok === true

  const toolSearchCalled = probes.toolSearchHistoryItems?.calledDynamicTool === true
  const additionalToolsCalled = probes.additionalToolsItem?.calledDynamicTool === true

  const rateLimitedProbes = Object.entries(probes)
    .filter(([, result]) => result?.httpStatus === 429)
    .map(([name]) => name)

  const phase1AReasons = []
  const phase1ACautions = []
  if (rateLimitedProbes.length > 0) {
    phase1ACautions.push(`探测过程触发网关 HTTP 429 限流（${rateLimitedProbes.join(', ')}），请在限流重置后重跑，切勿将限流误判为不支持`)
  }
  if (!basicOk) phase1AReasons.push(`基础 /responses 流式连通性失败：${probes.basicStreaming?.error ?? 'unknown'}`)
  if (!omitReasoningOk && !effortNoneOk) phase1AReasons.push('省略 reasoning 与 reasoning.effort="none" 均失败')
  if (!sessionHeaderOk) phase1AReasons.push(`x-tokenworks-session-id 请求失败：${probes.tokenworksSessionHeader?.error ?? 'unknown'}`)

  if (!developerRoleOk) phase1ACautions.push('网关拒绝 developer 角色，需将 supportsDeveloperRole 设为 false')
  if (!effortNoneOk && omitReasoningOk) phase1ACautions.push('网关拒绝 reasoning.effort="none"，必须保持 omitReasoningWhenOff: true')
  if (!summaryOk) phase1ACautions.push('网关拒绝 reasoning.summary="auto"，需设 supportsReasoningSummary: false')
  if (!encryptedOk) phase1ACautions.push('网关拒绝 include=["reasoning.encrypted_content"]，需设 supportsEncryptedReasoning: false')
  if (probes.functionCallItemIdPrefix?.ok) {
    const fc = probes.functionCallItemIdPrefix
    if (fc.observedItemIds.length === 0) {
      phase1ACautions.push('function_call 探测未触发工具调用，无法实测 item.id 前缀（请结合真实工具对话复核）')
    } else if (!fc.allStartWithFc) {
      phase1ACautions.push(`检测到非 fc_ 前缀的 function_call item.id（${fc.observedItemIds.join(', ')}），依赖薄包装层清洗跨模型 ID`)
    }
  } else {
    phase1ACautions.push(`function_call 探测失败：${probes.functionCallItemIdPrefix?.error ?? 'unknown'}`)
  }

  const phase1AGo = phase1AReasons.length === 0

  const phase1BReasons = []
  const phase1BCautions = []
  if (!phase1AGo) phase1BReasons.push('Phase 1A 未通过，不满足 Phase 1B 前置条件')
  if (!midConvoDevOk) phase1BReasons.push(`中盘 developer/system 消息被拒绝：${probes.midConvoDeveloper?.error ?? 'unknown'}`)
  if (!toolSearchOk && !additionalToolsOk) {
    phase1BReasons.push('tool_search_call/output 与 additional_tools 双路径均被网关拒绝')
  }

  let preferredPath = 'none'
  if (phase1AGo && midConvoDevOk) {
    if (additionalToolsOk && additionalToolsCalled && !toolSearchCalled) preferredPath = 'additional_tools'
    else if (toolSearchOk && toolSearchCalled) preferredPath = 'tool_search'
    else if (additionalToolsOk && additionalToolsCalled) preferredPath = 'additional_tools'
  }

  if (phase1AGo && midConvoDevOk && preferredPath === 'none' && (toolSearchOk || additionalToolsOk)) {
    phase1BReasons.push('网关虽返回 HTTP 200，但模型未调用动态注入的探测工具（后端可能静默忽略了 tool_search_output / additional_tools），判定 Phase 1B NO-GO')
  }

  const phase1BGo = phase1BReasons.length === 0 && preferredPath !== 'none'

  const recommendedCompat = {
    supportsDeveloperRole: developerRoleOk,
    supportsMaxOutputTokens: true,
    supportsStrictMode: false,
    supportsLongCacheRetention: false,
    supportsMidConvoSystemMessages: phase1BGo,
    supportsToolSearch: phase1BGo && preferredPath === 'tool_search',
    supportsAdditionalTools: phase1BGo && preferredPath === 'additional_tools',
    omitReasoningWhenOff: omitReasoningOk || !effortNoneOk,
    supportsReasoningSummary: summaryOk,
    supportsEncryptedReasoning: encryptedOk,
    sendPromptCacheKey: promptCacheKeyOk,
  }

  return {
    rateLimited: rateLimitedProbes.length > 0,
    rateLimitedProbes,
    phase1A: {
      verdict: rateLimitedProbes.length > 0 && !phase1AGo ? 'INCONCLUSIVE' : (phase1AGo ? 'GO' : 'NO-GO'),
      reasons: phase1AReasons,
      cautions: phase1ACautions,
    },
    phase1B: {
      verdict: rateLimitedProbes.length > 0 && !phase1BGo ? 'INCONCLUSIVE' : (phase1BGo ? 'GO' : 'NO-GO'),
      preferredPath,
      reasons: phase1BReasons,
      cautions: phase1BCautions,
    },
    recommendedCompat,
  }
}

export async function runResponsesGatewayProbe({
  baseUrl,
  apiKey,
  model,
  reasoningEffort = DEFAULT_REASONING_EFFORT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  const sessionId = `tw-probe-${randomUUID()}`
  const cacheKey = sessionId.slice(0, MAX_CACHE_KEY_LENGTH)
  const call = (body, headers = {}) => sendResponsesProbe({ baseUrl, apiKey, body, headers, timeoutMs, fetchImpl })

  // 1a. Basic /responses streaming connectivity
  const basicStreaming = await call({
    model,
    store: false,
    stream: true,
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK only.' }] }],
    max_output_tokens: 32,
  })

  // 1b. Leading developer role check
  const developerRole = await call({
    model,
    store: false,
    stream: true,
    input: [
      { role: 'developer', content: 'Be maximally concise.' },
      { role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] },
    ],
    max_output_tokens: 32,
  })

  // 1c. function_call item.id prefix check
  const functionCallRaw = await call({
    model,
    store: false,
    stream: true,
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Call the echo_probe tool with value "ping". Do not answer without calling the tool.' }] }],
    tools: [{
      type: 'function',
      name: 'echo_probe',
      description: 'Echo back the probe value.',
      parameters: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
        additionalProperties: false,
      },
    }],
    tool_choice: 'auto',
    max_output_tokens: 128,
  })
  const fcList = functionCallRaw.stream?.functionCalls ?? []
  const observedItemIds = fcList.map(fc => fc.itemId).filter(id => typeof id === 'string' && id.length > 0)
  const functionCallItemIdPrefix = {
    ...functionCallRaw,
    functionCallCount: fcList.length,
    observedItemIds,
    allStartWithFc: observedItemIds.length > 0 && observedItemIds.every(id => id.startsWith('fc_')),
  }

  // 2. Reasoning parameter matrix
  const omitReasoning = await call({
    model,
    store: false,
    stream: true,
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
    max_output_tokens: 32,
  })

  const reasoningEffortNone = await call({
    model,
    store: false,
    stream: true,
    reasoning: { effort: 'none' },
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
    max_output_tokens: 32,
  })

  const reasoningSummaryAuto = await call({
    model,
    store: false,
    stream: true,
    reasoning: { effort: reasoningEffort, summary: 'auto' },
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'What is 17 * 19? Reply concisely.' }] }],
    max_output_tokens: 128,
  })

  const encryptedReasoningInclude = await call({
    model,
    store: false,
    stream: true,
    reasoning: { effort: reasoningEffort },
    include: ['reasoning.encrypted_content'],
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'What is 13 + 29? Reply concisely.' }] }],
    max_output_tokens: 128,
  })

  // 3. Session affinity and prompt_cache_key
  const tokenworksSessionHeader = await call(
    {
      model,
      store: false,
      stream: true,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
      max_output_tokens: 32,
    },
    { 'x-tokenworks-session-id': sessionId },
  )

  const promptCacheKey = await call(
    {
      model,
      store: false,
      stream: true,
      prompt_cache_key: cacheKey,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
      max_output_tokens: 32,
    },
    { 'x-tokenworks-session-id': sessionId },
  )

  // 4a. Mid-conversation developer message
  const instructionRole = developerRole.ok ? 'developer' : 'system'
  const midConvoDeveloper = await call({
    model,
    store: false,
    stream: true,
    input: [
      { role: instructionRole, content: 'You are a concise probe assistant.' },
      { role: 'user', content: [{ type: 'input_text', text: 'Say ready.' }] },
      {
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'ready', annotations: [] }],
      },
      { role: instructionRole, content: 'Mid-conversation update: reply with MID_OK.' },
      { role: 'user', content: [{ type: 'input_text', text: 'Confirm update.' }] },
    ],
    max_output_tokens: 64,
  })

  // 4b. Phase 1B Path 1: completed tool_search_call (execution: "client") + tool_search_output WITHOUT top-level { type: "tool_search" }
  const toolSearchCallId = `pi_tool_load_probe_${randomUUID().slice(0, 8)}`
  const toolSearchRaw = await call({
    model,
    store: false,
    stream: true,
    tools: [{
      type: 'function',
      name: 'base_ping',
      description: 'Base tool always present.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    }],
    input: [
      { role: instructionRole, content: 'You have dynamically loaded tools available.' },
      { role: 'user', content: [{ type: 'input_text', text: 'We will load a probe tool.' }] },
      {
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'Understood.', annotations: [] }],
      },
      {
        type: 'tool_search_call',
        call_id: toolSearchCallId,
        execution: 'client',
        status: 'completed',
        arguments: { query: 'dynamic_probe_tool', limit: 1 },
      },
      {
        type: 'tool_search_output',
        call_id: toolSearchCallId,
        execution: 'client',
        status: 'completed',
        tools: [{
          type: 'function',
          name: 'dynamic_probe_tool',
          description: 'Dynamically loaded probe tool via tool_search_output.',
          parameters: {
            type: 'object',
            properties: { token: { type: 'string' } },
            required: ['token'],
            additionalProperties: false,
          },
          defer_loading: true,
        }],
      },
      { role: 'user', content: [{ type: 'input_text', text: 'Call dynamic_probe_tool with token "phase1b".' }] },
    ],
    tool_choice: 'auto',
    max_output_tokens: 512,
  })
  const toolSearchHistoryItems = {
    ...toolSearchRaw,
    calledDynamicTool: (toolSearchRaw.stream?.functionCalls ?? []).some(fc => fc.name === 'dynamic_probe_tool'),
  }

  // 4c. Phase 1B Path 2: { type: "additional_tools", role: "developer", tools: [...] }
  const additionalToolsRaw = await call({
    model,
    store: false,
    stream: true,
    tools: [{
      type: 'function',
      name: 'base_ping',
      description: 'Base tool always present.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    }],
    input: [
      { role: instructionRole, content: 'You have dynamically loaded tools available.' },
      { role: 'user', content: [{ type: 'input_text', text: 'We will attach an additional tool.' }] },
      {
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'Understood.', annotations: [] }],
      },
      {
        type: 'additional_tools',
        role: 'developer',
        tools: [{
          type: 'function',
          name: 'additional_probe_tool',
          description: 'Dynamically attached probe tool via additional_tools.',
          parameters: {
            type: 'object',
            properties: { token: { type: 'string' } },
            required: ['token'],
            additionalProperties: false,
          },
        }],
      },
      { role: 'user', content: [{ type: 'input_text', text: 'Call additional_probe_tool with token "phase1b".' }] },
    ],
    tool_choice: 'auto',
    max_output_tokens: 512,
  })
  const additionalToolsItem = {
    ...additionalToolsRaw,
    calledDynamicTool: (additionalToolsRaw.stream?.functionCalls ?? []).some(fc => fc.name === 'additional_probe_tool'),
  }

  const probes = {
    basicStreaming,
    developerRole,
    functionCallItemIdPrefix,
    omitReasoning,
    reasoningEffortNone,
    reasoningSummaryAuto,
    encryptedReasoningInclude,
    tokenworksSessionHeader,
    promptCacheKey,
    midConvoDeveloper,
    toolSearchHistoryItems,
    additionalToolsItem,
  }

  const evaluation = evaluateProbeResults(probes)

  return {
    timestamp: new Date().toISOString(),
    target: {
      baseUrl: baseUrl.replace(/\/+$/, ''),
      model,
      reasoningEffort,
    },
    probes,
    evaluation,
    recommendedBootstrapModel: {
      id: model,
      api: 'openai-responses',
      compat: evaluation.recommendedCompat,
    },
  }
}

export function formatProbeReport(report) {
  const { target, probes, evaluation, recommendedBootstrapModel } = report
  const mark = probe => (probe?.ok ? 'PASS' : `FAIL (${probe?.error ?? 'unknown'})`)
  const lines = [
    '=== TokenWorks Gate 0 Responses API Gateway Probe ===',
    `Target: ${target.baseUrl}/responses | Model: ${target.model}`,
    '',
    '[1] Connectivity & function_call item.id',
    `  - basicStreaming (store:false, stream:true): ${mark(probes.basicStreaming)}`,
    `  - developerRole: ${mark(probes.developerRole)}`,
    `  - functionCallItemIdPrefix: ${mark(probes.functionCallItemIdPrefix)} | calls=${probes.functionCallItemIdPrefix?.functionCallCount ?? 0}, allStartWithFc=${String(probes.functionCallItemIdPrefix?.allStartWithFc ?? false)}`,
    '',
    '[2] Reasoning Parameter Matrix',
    `  - omitReasoning: ${mark(probes.omitReasoning)}`,
    `  - reasoning.effort="none": ${mark(probes.reasoningEffortNone)}`,
    `  - reasoning.summary="auto": ${mark(probes.reasoningSummaryAuto)} | summarySeen=${String(probes.reasoningSummaryAuto?.stream?.reasoningSummarySeen ?? false)}`,
    `  - include=["reasoning.encrypted_content"]: ${mark(probes.encryptedReasoningInclude)} | encryptedSeen=${String(probes.encryptedReasoningInclude?.stream?.encryptedReasoningSeen ?? false)}`,
    '',
    '[3] Session Affinity & Cache Key',
    `  - x-tokenworks-session-id: ${mark(probes.tokenworksSessionHeader)}`,
    `  - prompt_cache_key: ${mark(probes.promptCacheKey)}`,
    '',
    '[4] Mid-Convo Developer & Phase 1B Dual-Path Probes',
    `  - midConvoDeveloper: ${mark(probes.midConvoDeveloper)}`,
    `  - tool_search_call/output (no top-level tool_search): ${mark(probes.toolSearchHistoryItems)} | calledDynamicTool=${String(probes.toolSearchHistoryItems?.calledDynamicTool ?? false)}`,
    `  - additional_tools (developer): ${mark(probes.additionalToolsItem)} | calledDynamicTool=${String(probes.additionalToolsItem?.calledDynamicTool ?? false)}`,
    '',
    '[5] Go / No-Go Verdict',
    `  - Phase 1A (Responses API): ${evaluation.phase1A.verdict}`,
    ...evaluation.phase1A.reasons.map(r => `      [BLOCK] ${r}`),
    ...evaluation.phase1A.cautions.map(c => `      [NOTE]  ${c}`),
    `  - Phase 1B (Tool Search):   ${evaluation.phase1B.verdict} (preferredPath=${evaluation.phase1B.preferredPath})`,
    ...evaluation.phase1B.reasons.map(r => `      [BLOCK] ${r}`),
    ...evaluation.phase1B.cautions.map(c => `      [NOTE]  ${c}`),
    '',
    '[6] Recommended ai-bootstrap compat JSON',
    JSON.stringify(recommendedBootstrapModel, null, 2),
  ]
  return lines.join('\n')
}

function usageText() {
  return [
    'Usage: node tools/probes/probe-responses-gateway.mjs [options]',
    '',
    'Options:',
    '  --base-url <url>          Gateway base URL (or env TOKENWORKS_PROBE_BASE_URL)',
    '  --api-key <key>           Bearer API key (or env TOKENWORKS_PROBE_API_KEY; never printed)',
    '  --model <id>              Target model ID (or env TOKENWORKS_PROBE_MODEL)',
    '  --reasoning-effort <lvl>  Effort used for summary/encrypted checks (default: low)',
    '  --timeout-ms <ms>         Per-probe request timeout in ms (default: 30000)',
    '  --json                    Print structured JSON only',
    '  -h, --help                Show help',
  ].join('\n')
}

async function main() {
  const options = parseProbeArgs()
  if (options.help) {
    console.log(usageText())
    return
  }
  const report = await runResponsesGatewayProbe(options)
  if (options.jsonOnly) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatProbeReport(report))
    console.log('\n--- JSON REPORT ---')
    console.log(JSON.stringify(report, null, 2))
  }
  if (report.evaluation.phase1A.verdict !== 'GO') {
    process.exitCode = 2
  }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isEntrypoint) {
  main().catch((error) => {
    const safe = redactSecrets(error instanceof Error ? error.message : String(error), process.env.TOKENWORKS_PROBE_API_KEY)
    console.error(`probe-responses-gateway error: ${safe}`)
    process.exitCode = 1
  })
}
