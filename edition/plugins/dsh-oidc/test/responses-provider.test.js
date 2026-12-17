import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import {
  RESPONSES_COMPAT_DEFAULTS,
  RESPONSES_COMPAT_KEYS,
  SUPPORTED_MODEL_APIS,
  resolveEnterpriseProfiles,
} from '../src/host/provider/core.js'

const mockState = {
  completionsCalls: [],
  responsesCalls: [],
  completionsFactoryCount: 0,
  responsesFactoryCount: 0,
}

const mockModules = new Map([
  ['@deepseek-ai/dsh-launch-environment', 'export function launchEnvironmentOf() { return new Map() }\n'],
  ['@deepseek-ai/dsh-llm', `
export class LlmError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.code = code
  }
}
export function resolveImageAttachmentAccess() { return undefined }
export function resolveRetryPolicy(policy) { return policy }
`],
  ['@deepseek-ai/dsh-llm-pi-ai', `
export const Config = {}
export class PiAiAdapter {
  constructor(options) { this.options = options }
}
`],
  ['@deepseek-ai/cordis', `
export class Service {
  constructor(ctx, name) { this.ctx = ctx; this.name = name }
}
`],
  ['@earendil-works/pi-ai/api/openai-completions.lazy', `
export function openAICompletionsApi() {
  globalThis.__TW_RESPONSES_TEST_MOCK__.completionsFactoryCount++
  return {
    stream(model, context, options) {
      globalThis.__TW_RESPONSES_TEST_MOCK__.completionsCalls.push({ kind: 'stream', model, context, options })
      return { protocol: 'openai-completions', kind: 'stream', model, context, options }
    },
    streamSimple(model, context, options) {
      globalThis.__TW_RESPONSES_TEST_MOCK__.completionsCalls.push({ kind: 'streamSimple', model, context, options })
      return { protocol: 'openai-completions', kind: 'streamSimple', model, context, options }
    },
  }
}
`],
  ['@earendil-works/pi-ai/api/openai-responses.lazy', `
export function openAIResponsesApi() {
  globalThis.__TW_RESPONSES_TEST_MOCK__.responsesFactoryCount++
  return {
    stream(model, context, options) {
      globalThis.__TW_RESPONSES_TEST_MOCK__.responsesCalls.push({ kind: 'stream', model, context, options })
      return { protocol: 'openai-responses', kind: 'stream', model, context, options }
    },
    streamSimple(model, context, options) {
      globalThis.__TW_RESPONSES_TEST_MOCK__.responsesCalls.push({ kind: 'streamSimple', model, context, options })
      return { protocol: 'openai-responses', kind: 'streamSimple', model, context, options }
    },
  }
}
`],
])

globalThis.__TW_RESPONSES_TEST_MOCK__ = mockState

const loadedUrls = []
const mockHooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mockModules.has(specifier)) {
      return { shortCircuit: true, url: `tw-mock:///${encodeURIComponent(specifier)}` }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    loadedUrls.push(url)
    if (url.startsWith('tw-mock:///')) {
      const specifier = decodeURIComponent(url.slice('tw-mock:///'.length))
      return { shortCircuit: true, format: 'module', source: mockModules.get(specifier) }
    }
    return nextLoad(url, context)
  },
})

const {
  createMultiProtocolProvider,
  filterResponsesPayload,
  prepareResponsesStreamOptions,
  profilesFrom,
  sanitizeForeignResponsesToolCalls,
  wrapResponsesApi,
} = await import('../src/host/provider/index.js')

const {
  TransformingEnterpriseAdapter,
  canonicalReasoningReplay,
} = await import('../src/host/provider/transform-adapter.js')

mockHooks.deregister()

function resetMockState() {
  mockState.completionsCalls.length = 0
  mockState.responsesCalls.length = 0
  mockState.completionsFactoryCount = 0
  mockState.responsesFactoryCount = 0
}

test('startup import of src/host/provider/index.js stays lazy and never loads typebox', () => {
  assert.equal(loadedUrls.some(url => url.includes('typebox')), false)
  assert.equal(mockState.completionsFactoryCount, 0)
  assert.equal(mockState.responsesFactoryCount, 0)
  assert.deepEqual(SUPPORTED_MODEL_APIS, ['openai-completions', 'openai-responses'])
})

test('core.js validates model api and isolates compat defaults and route-level source.compat', () => {
  assert.throws(() => resolveEnterpriseProfiles({
    providers: {
      campus: {
        apiKeyEnv: 'CAMPUS_API_KEY',
        baseURL: 'https://ai.example.edu/v1',
        models: [{ id: 'bad-api', api: 'anthropic-messages' }],
      },
    },
  }), /must be one of openai-completions, openai-responses/)

  const [route] = resolveEnterpriseProfiles({
    providers: {
      campus: {
        displayName: 'Campus AI',
        apiKeyEnv: 'CAMPUS_API_KEY',
        baseURL: 'https://ai.example.edu/v1',
        compat: {
          thinkingFormat: 'qwen',
          maxTokensField: 'max_completion_tokens',
          requiresReasoningContentOnAssistantMessages: true,
          supportsReasoningEffort: false,
          supportsDeveloperRole: false,
          supportsStrictMode: true,
          supportsMidConvoEffort: true,
        },
        models: [
          { id: 'chat-model' },
          {
            id: 'resp-model',
            api: 'openai-responses',
            baseURL: 'https://responses.example.edu/v1/',
            reasoning: true,
            compat: {
              supportsDeveloperRole: true,
              omitReasoningWhenOff: false,
              supportsReasoningSummary: false,
              supportsEncryptedReasoning: false,
              sendPromptCacheKey: true,
              thinkingFormat: 'deepseek',
              supportsMidConvoEffort: true,
            },
          },
        ],
      },
    },
  })

  const chat = route.models.find(m => m.id === 'chat-model')
  const resp = route.models.find(m => m.id === 'resp-model')

  assert.equal(chat.api, 'openai-completions')
  assert.equal(chat.baseUrl, 'https://ai.example.edu/v1')
  assert.equal(chat.compat.thinkingFormat, 'qwen')
  assert.equal(chat.compat.maxTokensField, 'max_completion_tokens')
  assert.equal(chat.compat.supportsReasoningEffort, false)
  assert.equal(chat.compat.requiresReasoningContentOnAssistantMessages, true)
  assert.equal(route.modelPolicies.get('chat-model').api, 'openai-completions')
  assert.equal(route.modelPolicies.get('chat-model').requiresReasoningContent, true)

  assert.equal(resp.api, 'openai-responses')
  assert.equal(resp.baseUrl, 'https://responses.example.edu/v1')
  assert.deepEqual(resp.compat, {
    ...RESPONSES_COMPAT_DEFAULTS,
    supportsDeveloperRole: true,
    supportsStrictMode: true,
    omitReasoningWhenOff: false,
    supportsReasoningSummary: false,
    supportsEncryptedReasoning: false,
    sendPromptCacheKey: true,
  })
  for (const forbidden of [
    'thinkingFormat',
    'maxTokensField',
    'requiresReasoningContentOnAssistantMessages',
    'supportsReasoningEffort',
    'supportsMidConvoEffort',
  ]) {
    assert.equal(Object.hasOwn(resp.compat, forbidden), false, `must not leak ${forbidden}`)
  }
  assert.deepEqual(Object.keys(resp.compat).sort(), [...RESPONSES_COMPAT_KEYS].sort())

  assert.deepEqual(route.modelPolicies.get('resp-model'), {
    api: 'openai-responses',
    reasoning: true,
    supportsReasoningEffort: true,
    reasoningEfforts: ['off', 'high', 'max'],
    defaultReasoningEffort: 'high',
    requiresReasoningContent: false,
  })
})

test('core.js enforces safe reasoning defaults and Off UI option for openai-responses', () => {
  const [route] = resolveEnterpriseProfiles({
    providers: {
      gateway: {
        apiKeyEnv: 'GATEWAY_KEY',
        baseURL: 'https://gateway.example.edu/v1',
        reasoning: 'medium',
        models: [
          { id: 'resp-plain', api: 'openai-responses' },
          { id: 'resp-empty-efforts', api: 'openai-responses', reasoningEfforts: {} },
          { id: 'resp-disabled', api: 'openai-responses', reasoning: false, reasoningEfforts: { low: 'low' } },
          {
            id: 'resp-inferred',
            api: 'openai-responses',
            reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high' },
          },
          { id: 'resp-explicit', api: 'openai-responses', reasoning: true },
        ],
      },
    },
  })

  for (const id of ['resp-plain', 'resp-empty-efforts', 'resp-disabled']) {
    const model = route.models.find(m => m.id === id)
    const policy = route.modelPolicies.get(id)
    assert.equal(model.reasoning, false, `${id} should default to non-reasoning`)
    assert.deepEqual(model.thinkingLevelMap, { off: null })
    assert.deepEqual(policy, {
      api: 'openai-responses',
      reasoning: false,
      supportsReasoningEffort: false,
      reasoningEfforts: [],
      defaultReasoningEffort: undefined,
      requiresReasoningContent: false,
    })
  }

  const inferred = route.models.find(m => m.id === 'resp-inferred')
  assert.equal(inferred.reasoning, true)
  assert.equal(inferred.thinkingLevelMap.off, undefined)
  assert.equal(Object.hasOwn(inferred.thinkingLevelMap, 'off'), false)
  assert.equal(inferred.thinkingLevelMap.low, 'low')
  assert.equal(inferred.thinkingLevelMap.high, 'high')
  assert.equal(inferred.thinkingLevelMap.max, null)
  assert.deepEqual(route.modelPolicies.get('resp-inferred'), {
    api: 'openai-responses',
    reasoning: true,
    supportsReasoningEffort: true,
    reasoningEfforts: ['off', 'low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
    requiresReasoningContent: false,
  })

  const explicit = route.models.find(m => m.id === 'resp-explicit')
  assert.equal(explicit.reasoning, true)
  assert.equal(explicit.thinkingLevelMap.off, undefined)
  assert.equal(route.modelPolicies.get('resp-explicit').supportsReasoningEffort, true)
})

test('core.js validates model-level baseURL transport rules', () => {
  assert.throws(() => resolveEnterpriseProfiles({
    providers: {
      campus: {
        apiKeyEnv: 'CAMPUS_API_KEY',
        baseURL: 'https://ai.example.edu/v1',
        models: [{ id: 'm1', api: 'openai-responses', baseURL: 'http://192.0.2.10/v1' }],
      },
    },
  }), /explicitly allowed development HTTP/)

  const [allowed] = resolveEnterpriseProfiles({
    providers: {
      campus: {
        apiKeyEnv: 'CAMPUS_API_KEY',
        baseURL: 'http://127.0.0.1:4000/v1',
        allowInsecureDevelopment: true,
        models: [{ id: 'm1', api: 'openai-responses', baseURL: 'http://127.0.0.1:4001/v1/' }],
      },
    },
  })
  assert.equal(allowed.models[0].baseUrl, 'http://127.0.0.1:4001/v1')
})

test('transform-adapter skips internalThinkingEffort for openai-responses and preserves update fields', async () => {
  const streamed = []
  const inner = {
    resolveModel: async (provider, model) => ({
      provider,
      id: model,
      inputModalities: ['text'],
      systemPromptUpdate: 'in-history',
      toolUpdate: 'addition-only',
    }),
    async * stream(options) {
      streamed.push(options)
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
    async prepareCall(provider, model) {
      return { model: await this.resolveModel(provider, model), stream: options => this.stream(options) }
    },
  }
  const transforms = { capabilities: (_p, _m, modalities) => modalities, apply: async options => options }

  const policies = new Map([
    ['resp-think', { api: 'openai-responses', reasoning: true, supportsReasoningEffort: true, reasoningEfforts: ['off', 'high'], defaultReasoningEffort: 'high', requiresReasoningContent: false }],
    ['resp-no-effort', { api: 'openai-responses', reasoning: true, supportsReasoningEffort: false, internalThinkingEffort: 'high', requiresReasoningContent: false }],
    ['resp-plain', { api: 'openai-responses', reasoning: false, supportsReasoningEffort: false, requiresReasoningContent: false }],
    ['chat-no-effort', { api: 'openai-completions', reasoning: true, supportsReasoningEffort: false, internalThinkingEffort: 'high', requiresReasoningContent: true }],
  ])

  const adapter = new TransformingEnterpriseAdapter(inner, transforms, (_p, model) => policies.get(model))

  const decoratedReasoning = await adapter.resolveModel('campus', 'resp-think')
  assert.equal(decoratedReasoning.systemPromptUpdate, 'in-history')
  assert.equal(decoratedReasoning.toolUpdate, 'addition-only')
  assert.deepEqual(decoratedReasoning.reasoning, {
    efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }],
    defaultEffort: 'high',
  })

  const decoratedPlain = await adapter.resolveModel('campus', 'resp-plain')
  assert.equal(decoratedPlain.systemPromptUpdate, 'in-history')
  assert.equal(decoratedPlain.toolUpdate, 'addition-only')
  assert.equal(decoratedPlain.reasoning, undefined)

  for await (const _ of adapter.stream({ provider: 'campus', model: 'resp-no-effort', messages: [], reasoningEffort: 'high' })) {}
  assert.equal(Object.hasOwn(streamed.at(-1), 'reasoningEffort'), false)

  for await (const _ of adapter.stream({ provider: 'campus', model: 'chat-no-effort', messages: [], reasoningEffort: 'low' })) {}
  assert.equal(streamed.at(-1).reasoningEffort, 'high')

  const req = { provider: 'campus', model: 'resp-think', messages: [] }
  assert.equal(canonicalReasoningReplay(req, policies.get('resp-think')), req)
})

test('sanitizeForeignResponsesToolCalls cleans only !isSameModel pipe IDs and remaps toolResults', () => {
  const targetModel = { provider: 'campus', api: 'openai-responses', id: 'gpt-5' }
  const context = {
    messages: [
      { role: 'user', content: 'start' },
      {
        role: 'assistant',
        provider: 'campus',
        api: 'openai-responses',
        model: 'gpt-5',
        content: [{ type: 'toolCall', id: 'call_same|fc_keep123', name: 'read', arguments: {} }],
      },
      { role: 'toolResult', toolCallId: 'call_same|fc_keep123', toolName: 'read', content: [{ type: 'text', text: 'same' }], isError: false },
      {
        role: 'assistant',
        provider: 'campus',
        api: 'openai-responses',
        model: 'gpt-4.1',
        content: [
          { type: 'toolCall', id: 'call_diff|fc_drop1', name: 'bash', arguments: {} },
          { type: 'toolCall', id: 'call_plain', name: 'ls', arguments: {} },
        ],
      },
      { role: 'toolResult', toolCallId: 'call_diff|fc_drop1', toolName: 'bash', content: [{ type: 'text', text: 'diff' }], isError: false },
      { role: 'toolResult', toolCallId: 'call_plain', toolName: 'ls', content: [{ type: 'text', text: 'plain' }], isError: false },
      {
        role: 'assistant',
        provider: 'other-provider',
        api: 'openai-completions',
        model: 'deepseek-chat',
        content: [
          { type: 'toolCall', id: '|fc_empty_prefix', name: 'a', arguments: {} },
          { type: 'toolCall', id: '!!!|fc_symbol_prefix', name: 'b', arguments: {} },
          { type: 'toolCall', id: 'dup.id!|fc_1', name: 'c', arguments: {} },
          { type: 'toolCall', id: 'dup.id!|fc_2', name: 'd', arguments: {} },
          { type: 'toolCall', id: `${'x'.repeat(80)}|fc_long`, name: 'e', arguments: {} },
        ],
      },
      { role: 'toolResult', toolCallId: '|fc_empty_prefix', toolName: 'a', content: [{ type: 'text', text: 'a' }], isError: false },
      { role: 'toolResult', toolCallId: '!!!|fc_symbol_prefix', toolName: 'b', content: [{ type: 'text', text: 'b' }], isError: false },
      { role: 'toolResult', toolCallId: 'dup.id!|fc_1', toolName: 'c', content: [{ type: 'text', text: 'c' }], isError: false },
      { role: 'toolResult', toolCallId: 'dup.id!|fc_2', toolName: 'd', content: [{ type: 'text', text: 'd' }], isError: false },
      { role: 'toolResult', toolCallId: `${'x'.repeat(80)}|fc_long`, toolName: 'e', content: [{ type: 'text', text: 'e' }], isError: false },
    ],
  }

  const snapshot = JSON.stringify(context)
  const sanitized = sanitizeForeignResponsesToolCalls(targetModel, context)

  assert.equal(JSON.stringify(context), snapshot, 'input context must never be mutated')
  assert.equal(targetModel.provider, 'campus', 'model.provider must never be spoofed')

  // Same-model message and result remain untouched
  assert.equal(sanitized.messages[1].content[0].id, 'call_same|fc_keep123')
  assert.equal(sanitized.messages[2].toolCallId, 'call_same|fc_keep123')

  // Different-model pipe ID is truncated; non-pipe ID untouched
  assert.equal(sanitized.messages[3].content[0].id, 'call_diff')
  assert.equal(sanitized.messages[3].content[1].id, 'call_plain')
  assert.equal(sanitized.messages[4].toolCallId, 'call_diff')
  assert.equal(sanitized.messages[5].toolCallId, 'call_plain')

  // Foreign empty/unsafe/colliding/long IDs produce safe, non-empty, unique <=64 char IDs
  const foreignIds = sanitized.messages[6].content.map(b => b.id)
  const resultIds = sanitized.messages.slice(7).map(m => m.toolCallId)
  assert.deepEqual(resultIds, foreignIds)
  assert.equal(new Set(foreignIds).size, foreignIds.length)
  for (const id of foreignIds) {
    assert.ok(id.length > 0 && id.length <= 64, `invalid length for ${id}`)
    assert.match(id, /^[a-zA-Z0-9_-]+$/)
  }

  // Same-model-only context returns identical reference
  const sameOnly = { messages: [context.messages[1], context.messages[2]] }
  assert.equal(sanitizeForeignResponsesToolCalls(targetModel, sameOnly), sameOnly)
})

test('filterResponsesPayload trims reasoning, summary, encrypted_content, and prompt_cache_key safely', () => {
  const baseModel = {
    id: 'gpt-5',
    provider: 'campus',
    api: 'openai-responses',
    compat: { ...RESPONSES_COMPAT_DEFAULTS },
  }

  // 1. Thinking off with default omitReasoningWhenOff: true removes params.reasoning
  const offTrimmed = filterResponsesPayload(
    {
      model: 'gpt-5',
      input: [],
      reasoning: { effort: 'none' },
      prompt_cache_key: 'stale-key',
      tools: [{ type: 'function', name: 'read' }],
    },
    baseModel,
    { thinkingOff: true, sessionId: 'sess-123' },
  )
  assert.equal(Object.hasOwn(offTrimmed, 'reasoning'), false)
  assert.equal(Object.hasOwn(offTrimmed, 'prompt_cache_key'), false)
  assert.equal(offTrimmed.tools.some(t => t.type === 'tool_search'), false)

  // 2. Thinking off with omitReasoningWhenOff: false keeps params.reasoning
  const offKept = filterResponsesPayload(
    { model: 'gpt-5', reasoning: { effort: 'none' } },
    { ...baseModel, compat: { ...RESPONSES_COMPAT_DEFAULTS, omitReasoningWhenOff: false } },
    { thinkingOff: true },
  )
  assert.deepEqual(offKept.reasoning, { effort: 'none' })

  // 3. supportsReasoningSummary: false deletes reasoning.summary only
  const noSummary = filterResponsesPayload(
    { model: 'gpt-5', reasoning: { effort: 'high', summary: 'auto' }, include: ['reasoning.encrypted_content'] },
    { ...baseModel, compat: { ...RESPONSES_COMPAT_DEFAULTS, supportsReasoningSummary: false } },
    { thinkingOff: false },
  )
  assert.deepEqual(noSummary.reasoning, { effort: 'high' })
  assert.deepEqual(noSummary.include, ['reasoning.encrypted_content'])

  // 4. supportsEncryptedReasoning: false filters encrypted_content and drops empty include
  const noEncryptedEmpty = filterResponsesPayload(
    { model: 'gpt-5', include: ['reasoning.encrypted_content'] },
    { ...baseModel, compat: { ...RESPONSES_COMPAT_DEFAULTS, supportsEncryptedReasoning: false } },
    { thinkingOff: false },
  )
  assert.equal(Object.hasOwn(noEncryptedEmpty, 'include'), false)

  const noEncryptedMixed = filterResponsesPayload(
    { model: 'gpt-5', include: ['reasoning.encrypted_content', 'web_search_call.action.sources'] },
    { ...baseModel, compat: { ...RESPONSES_COMPAT_DEFAULTS, supportsEncryptedReasoning: false } },
    { thinkingOff: false },
  )
  assert.deepEqual(noEncryptedMixed.include, ['web_search_call.action.sources'])

  // 5. sendPromptCacheKey: true clamps sessionId to <=64 chars; respects cacheRetention: 'none'
  const longSession = 's'.repeat(90)
  const withCacheKey = filterResponsesPayload(
    { model: 'gpt-5' },
    { ...baseModel, compat: { ...RESPONSES_COMPAT_DEFAULTS, sendPromptCacheKey: true } },
    { thinkingOff: false, sessionId: longSession },
  )
  assert.equal(withCacheKey.prompt_cache_key, 's'.repeat(64))

  const cacheNone = filterResponsesPayload(
    { model: 'gpt-5', prompt_cache_key: 'old' },
    { ...baseModel, compat: { ...RESPONSES_COMPAT_DEFAULTS, sendPromptCacheKey: true } },
    { thinkingOff: false, sessionId: 'sess-1', cacheRetention: 'none' },
  )
  assert.equal(Object.hasOwn(cacheNone, 'prompt_cache_key'), false)

  // 6. Never injects { type: "tool_search" } into params.tools even when supportsToolSearch: true
  const toolSearchModel = { ...baseModel, compat: { ...RESPONSES_COMPAT_DEFAULTS, supportsMidConvoSystemMessages: true, supportsToolSearch: true } }
  const withTools = filterResponsesPayload(
    { model: 'gpt-5', tools: [{ type: 'function', name: 'base_tool' }] },
    toolSearchModel,
    { thinkingOff: false },
  )
  assert.deepEqual(withTools.tools, [{ type: 'function', name: 'base_tool' }])
})

test('filterResponsesPayload moves tool-output images into a following user message by default', () => {
  const model = { id: 'm', provider: 'campus', api: 'openai-responses', compat: { ...RESPONSES_COMPAT_DEFAULTS } }
  const img = (n) => ({ type: 'input_image', detail: 'auto', image_url: `data:image/png;base64,${n}` })
  const input = [
    { role: 'user', content: [{ type: 'input_text', text: 'look' }, img('U')] },
    { type: 'function_call', call_id: 'a', name: 'read_image', arguments: '{}' },
    { type: 'function_call', call_id: 'b', name: 'read_image', arguments: '{}' },
    { type: 'function_call_output', call_id: 'a', output: [{ type: 'input_text', text: 'meta a' }, img('A')] },
    { type: 'function_call_output', call_id: 'b', output: [img('B')] },
    { type: 'function_call_output', call_id: 'c', output: 'plain' },
    { role: 'assistant', content: [{ type: 'output_text', text: 'done' }] },
    { type: 'custom_tool_call_output', call_id: 'd', output: [img('D')] },
  ]
  const out = filterResponsesPayload({ model: 'm', input }, model, {})
  assert.deepEqual(out.input, [
    input[0],
    input[1],
    input[2],
    { type: 'function_call_output', call_id: 'a', output: 'meta a' },
    { type: 'function_call_output', call_id: 'b', output: '(see attached image)' },
    input[5],
    { role: 'user', content: [{ type: 'input_text', text: 'Attached image(s) from tool result:' }, img('A'), img('B')] },
    input[6],
    { type: 'custom_tool_call_output', call_id: 'd', output: '(see attached image)' },
    { role: 'user', content: [{ type: 'input_text', text: 'Attached image(s) from tool result:' }, img('D')] },
  ])
  // caller's array is not mutated
  assert.equal(Array.isArray(input[3].output), true)

  // no images: same array back
  const plain = [{ type: 'function_call_output', call_id: 'x', output: [{ type: 'input_text', text: 't' }] }]
  assert.equal(filterResponsesPayload({ input: plain }, model, {}).input, plain)

  // opt-in keeps native multimodal tool output
  const native = filterResponsesPayload(
    { input },
    { ...model, compat: { ...RESPONSES_COMPAT_DEFAULTS, supportsImagesInToolOutput: true } },
    {},
  )
  assert.equal(native.input, input)
})

test('prepareResponsesStreamOptions clears sessionId and chains caller onPayload', async () => {
  const model = {
    id: 'gpt-5',
    provider: 'campus',
    api: 'openai-responses',
    compat: { ...RESPONSES_COMPAT_DEFAULTS, sendPromptCacheKey: true, supportsReasoningSummary: false },
  }
  const seen = []
  const prepared = prepareResponsesStreamOptions(model, {
    sessionId: 'tw-session-42',
    reasoning: 'high',
    headers: { 'x-tokenworks-session-id': 'tw-session-42' },
    async onPayload(payload, receivedModel) {
      seen.push({ payload, receivedModel })
      return { ...payload, custom_tag: 'caller-kept' }
    },
  })

  assert.equal(prepared.sessionId, undefined)
  assert.deepEqual(prepared.headers, { 'x-tokenworks-session-id': 'tw-session-42' })

  const finalPayload = await prepared.onPayload(
    { model: 'gpt-5', reasoning: { effort: 'high', summary: 'auto' } },
    model,
  )
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].payload, {
    model: 'gpt-5',
    reasoning: { effort: 'high' },
    prompt_cache_key: 'tw-session-42',
  })
  assert.deepEqual(finalPayload, {
    model: 'gpt-5',
    reasoning: { effort: 'high' },
    prompt_cache_key: 'tw-session-42',
    custom_tag: 'caller-kept',
  })

  // Returning undefined from caller onPayload preserves the trimmed payload
  const preparedUndefined = prepareResponsesStreamOptions(model, {
    sessionId: 'tw-session-99',
    reasoning: 'off',
    onPayload() { return undefined },
  })
  const undefinedResult = await preparedUndefined.onPayload({ model: 'gpt-5', reasoning: { effort: 'none' } }, model)
  assert.deepEqual(undefinedResult, { model: 'gpt-5', prompt_cache_key: 'tw-session-99' })
})

test('profilesFrom and createMultiProtocolProvider dispatch completions vs responses on the same route', async () => {
  resetMockState()
  const profiles = profilesFrom({
    providers: {
      campus: {
        displayName: 'Campus AI',
        apiKeyEnv: 'CAMPUS_API_KEY',
        baseURL: 'https://ai.example.edu/v1',
        models: [
          { id: 'chat-v1', api: 'openai-completions' },
          { id: 'resp-v1', api: 'openai-responses', reasoning: true, compat: { sendPromptCacheKey: true } },
        ],
      },
    },
  })

  // Constructing profiles must not eagerly instantiate either lazy API
  assert.equal(mockState.completionsFactoryCount, 0)
  assert.equal(mockState.responsesFactoryCount, 0)

  const provider = profiles.get('campus').piProvider
  const models = provider.getModels()
  const chatModel = models.find(m => m.id === 'chat-v1')
  const respModel = models.find(m => m.id === 'resp-v1')

  const foreignContext = {
    messages: [
      {
        role: 'assistant',
        provider: 'other',
        api: 'openai-completions',
        model: 'old',
        content: [{ type: 'toolCall', id: 'call_x|fc_old', name: 'tool', arguments: {} }],
      },
      { role: 'toolResult', toolCallId: 'call_x|fc_old', toolName: 'tool', content: [{ type: 'text', text: 'ok' }], isError: false },
    ],
  }

  // Dispatch completions model -> completionsApi untouched
  provider.streamSimple(chatModel, foreignContext, {
    sessionId: 'sess-chat',
    headers: { 'x-tokenworks-session-id': 'sess-chat' },
  })
  assert.equal(mockState.completionsCalls.length, 1)
  assert.equal(mockState.responsesCalls.length, 0)
  assert.equal(mockState.completionsCalls[0].context, foreignContext)
  assert.equal(mockState.completionsCalls[0].options.sessionId, 'sess-chat')

  // Dispatch responses model -> responsesApi wrapped
  provider.streamSimple(respModel, foreignContext, {
    sessionId: 'sess-resp',
    reasoning: 'off',
    headers: { 'x-tokenworks-session-id': 'sess-resp' },
  })
  assert.equal(mockState.responsesCalls.length, 1)
  const respCall = mockState.responsesCalls[0]
  assert.equal(respCall.context.messages[0].content[0].id, 'call_x')
  assert.equal(respCall.context.messages[1].toolCallId, 'call_x')
  assert.equal(respCall.options.sessionId, undefined)
  assert.deepEqual(respCall.options.headers, { 'x-tokenworks-session-id': 'sess-resp' })
  const payload = await respCall.options.onPayload({ model: 'resp-v1', reasoning: { effort: 'none' } }, respModel)
  assert.deepEqual(payload, { model: 'resp-v1', prompt_cache_key: 'sess-resp' })

  // Direct createMultiProtocolProvider + wrapResponsesApi test with injected plain objects
  const seenDirect = []
  const direct = createMultiProtocolProvider({
    id: 'direct',
    name: 'Direct',
    baseUrl: 'https://direct.example/v1',
    auth: {},
    models: [respModel],
    completionsApi: { stream() { throw new Error('unexpected') }, streamSimple() { throw new Error('unexpected') } },
    responsesApi: {
      stream(m, ctx, opts) { seenDirect.push({ kind: 'stream', m, ctx, opts }); return 'stream-ok' },
      streamSimple(m, ctx, opts) { seenDirect.push({ kind: 'streamSimple', m, ctx, opts }); return 'simple-ok' },
    },
  })
  assert.equal(direct.stream(respModel, foreignContext, { sessionId: 'direct-sess' }), 'stream-ok')
  assert.equal(seenDirect[0].options ?? seenDirect[0].opts.sessionId, undefined)
  assert.equal(seenDirect[0].ctx.messages[0].content[0].id, 'call_x')
  assert.equal(typeof wrapResponsesApi({ stream() {}, streamSimple() {} }).streamSimple, 'function')
})
