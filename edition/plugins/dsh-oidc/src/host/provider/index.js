import { AsyncLocalStorage } from 'node:async_hooks'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { LlmError, resolveImageAttachmentAccess, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { Config as PiAiConfig, PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
// The package root re-exports TypeBox; keep startup imports on lazy API subpaths.
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import {
  configurableEntries, ENTERPRISE_DEFAULT_MAX_REQUEST_IMAGE_BYTES, ENTERPRISE_DEFAULT_REQUEST_IMAGE_MAX_BYTES,
  ENTERPRISE_DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, ENTERPRISE_DEFAULT_RETRY_POLICY, ENTERPRISE_SETTINGS_NAMESPACE,
  RESPONSES_COMPAT_DEFAULTS, RESPONSES_COMPAT_KEYS, resolveEnterpriseProfiles, settingsBase, SUPPORTED_MODEL_APIS,
} from './core.js'
import { assertUsableApiKey } from './api-key.js'
import { TransformingEnterpriseAdapter } from './transform-adapter.js'
import { EnterpriseModelTransforms } from './transforms.js'
import { AuthorizationScopedAdapter } from './authorization-scope.js'

export const name = 'dsh-oidc-provider'
export const inject = ['llm']
export const SETTINGS_NAMESPACE = ENTERPRISE_SETTINGS_NAMESPACE
export const Config = PiAiConfig

function installEnterpriseSettings(ctx, rawConfig, hooks) {
  ctx.inject(['settings'], (settingsCtx) => {
    if (typeof settingsCtx.settings.installSection !== 'function') {
      // Account-managed routes come from the organization profile and its
      // authorization lease. Never project them into editable API-key forms.
      if (rawConfig.settingsEnabled !== true) return
      if (typeof rawConfig.providers?.get !== 'function' || !ctx.fiber.entry) {
        throw new Error('Editable enterprise providers require a DSH profile entry with live Config')
      }
      settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber))
      hooks.setSource(() => settingsBase(rawConfig))
      ctx.on('loader/volatile-update', () => hooks.onChange())
      return
    }
    settingsCtx.settings.installSection(
      ctx,
      SETTINGS_NAMESPACE,
      PiAiConfig,
      settingsBase(rawConfig),
      {
        ...hooks,
        validate(value) {
          assertServiceableEnterpriseProviders(value)
          hooks.validate?.(value)
        },
      },
    )
  })
}

function apiKeyAuth(displayName) {
  return {
    name: displayName,
    resolve: ({ credential }) => Promise.resolve({
      auth: credential?.key === undefined ? {} : { apiKey: credential.key },
      source: displayName,
    }),
  }
}

const RESPONSES_MAX_ID_LENGTH = 64

function sanitizeResponsesCallId(rawPart, nextFallback) {
  const sanitized = rawPart.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, RESPONSES_MAX_ID_LENGTH).replace(/_+$/, '')
  return sanitized.length > 0 ? sanitized : `call_${nextFallback()}`
}

/**
 * Strip foreign `callId|itemId` suffixes before pi-ai runs `convertResponsesMessages`.
 * pi-ai only preserves `callId|fc_...` normalization for its built-in OpenAI provider IDs;
 * for custom enterprise routes, foreign pipe-joined IDs would otherwise collapse into a
 * single oversized or `fc_`-polluted `call_id`. Same-model messages remain untouched.
 */
export function sanitizeForeignResponsesToolCalls(model, context) {
  if (!context || !Array.isArray(context.messages) || context.messages.length === 0) return context
  const remapped = new Map()
  const usedIds = new Set()
  let fallbackCounter = 0
  const nextFallback = () => ++fallbackCounter
  let changed = false

  const nextMessages = context.messages.map((message) => {
    if (message?.role === 'assistant' && Array.isArray(message.content)) {
      const isSameModel = message.provider === model?.provider
        && message.api === model?.api
        && message.model === model?.id
      if (isSameModel) return message

      let contentChanged = false
      const nextContent = message.content.map((block) => {
        if (block?.type !== 'toolCall' || typeof block.id !== 'string' || !block.id.includes('|')) return block
        let cleanId = remapped.get(block.id)
        if (cleanId === undefined) {
          const rawCallId = block.id.slice(0, block.id.indexOf('|'))
          let candidate = sanitizeResponsesCallId(rawCallId, nextFallback)
          while (usedIds.has(candidate)) {
            const suffix = `_${nextFallback()}`
            candidate = `${candidate.slice(0, RESPONSES_MAX_ID_LENGTH - suffix.length)}${suffix}`
          }
          cleanId = candidate
          remapped.set(block.id, cleanId)
          usedIds.add(cleanId)
        }
        contentChanged = true
        return { ...block, id: cleanId }
      })
      if (!contentChanged) return message
      changed = true
      return { ...message, content: nextContent }
    }

    if (message?.role === 'toolResult' && typeof message.toolCallId === 'string' && remapped.has(message.toolCallId)) {
      changed = true
      return { ...message, toolCallId: remapped.get(message.toolCallId) }
    }
    return message
  })

  return changed ? { ...context, messages: nextMessages } : context
}

const TOOL_OUTPUT_TYPES = new Set(['function_call_output', 'custom_tool_call_output'])

/**
 * Move images out of tool outputs into a user message placed right after the
 * run of tool outputs, the same layout pi-ai uses for Chat Completions.
 * Some gateways reject `function_call_output` whose `output` is an array.
 */
export function moveToolOutputImages(input) {
  if (!Array.isArray(input)) return input
  let changed = false
  const next = []
  let pending = []
  const flush = () => {
    if (pending.length === 0) return
    next.push({
      role: 'user',
      content: [{ type: 'input_text', text: 'Attached image(s) from tool result:' }, ...pending],
    })
    pending = []
  }
  for (const item of input) {
    const isToolOutput = TOOL_OUTPUT_TYPES.has(item?.type)
    if (!isToolOutput) flush()
    if (!isToolOutput || !Array.isArray(item.output)) {
      next.push(item)
      continue
    }
    const images = item.output.filter(part => part?.type === 'input_image')
    if (images.length === 0) {
      next.push(item)
      continue
    }
    changed = true
    const text = item.output
      .filter(part => part?.type === 'input_text' && typeof part.text === 'string')
      .map(part => part.text)
      .join('\n')
    next.push({ ...item, output: text.length > 0 ? text : '(see attached image)' })
    pending.push(...images)
  }
  flush()
  return changed ? next : input
}

/**
 * Trim Responses API payloads according to enterprise per-model compat flags.
 * Never injects top-level `{ type: "tool_search" }` into `params.tools`.
 */
export function filterResponsesPayload(params, model, control = {}) {
  if (typeof params !== 'object' || params === null) return params
  const compat = model?.compat ?? {}
  const next = { ...params }

  const thinkingOff = control.thinkingOff === true
  if (thinkingOff && compat.omitReasoningWhenOff !== false) {
    delete next.reasoning
  }
  if (compat.supportsReasoningSummary === false && typeof next.reasoning === 'object' && next.reasoning !== null) {
    const reasoning = { ...next.reasoning }
    delete reasoning.summary
    next.reasoning = reasoning
  }

  if (compat.supportsEncryptedReasoning === false && Array.isArray(next.include)) {
    const filtered = next.include.filter(item => item !== 'reasoning.encrypted_content')
    if (filtered.length === 0) delete next.include
    else next.include = filtered
  }

  if (compat.supportsImagesInToolOutput !== true && Array.isArray(next.input)) {
    next.input = moveToolOutputImages(next.input)
  }

  const rawSessionId = typeof control.sessionId === 'string' && control.sessionId.length > 0
    ? control.sessionId
    : undefined
  if (compat.sendPromptCacheKey === true && control.cacheRetention !== 'none' && rawSessionId !== undefined) {
    next.prompt_cache_key = rawSessionId.slice(0, RESPONSES_MAX_ID_LENGTH)
  } else {
    delete next.prompt_cache_key
  }

  return next
}

/**
 * Prepare Responses API stream options:
 * - suppress pi-ai's redundant `session_id` / `x-client-request-id` headers by clearing `sessionId`;
 * - compose `filterResponsesPayload` with any caller-supplied `onPayload`.
 */
export function prepareResponsesStreamOptions(model, options) {
  const rawOptions = options ?? {}
  const { sessionId: originalSessionId, onPayload: callerOnPayload, ...rest } = rawOptions
  const thinkingOff = (rawOptions.reasoning === undefined || rawOptions.reasoning === 'off')
    && (rawOptions.reasoningEffort === undefined || rawOptions.reasoningEffort === 'off')
  return {
    ...rest,
    sessionId: undefined,
    async onPayload(params, currentModel = model) {
      const trimmed = filterResponsesPayload(params, currentModel, {
        thinkingOff,
        sessionId: originalSessionId,
        cacheRetention: rawOptions.cacheRetention,
      })
      if (typeof callerOnPayload !== 'function') return trimmed
      const next = await callerOnPayload(trimmed, currentModel)
      return next === undefined ? trimmed : next
    },
  }
}

function resolveApiStreams(apiOrFactory) {
  let cached
  return () => {
    if (cached !== undefined) return cached
    cached = typeof apiOrFactory === 'function' ? apiOrFactory() : apiOrFactory
    return cached
  }
}

export function wrapResponsesApi(responsesApi) {
  const getApi = resolveApiStreams(responsesApi)
  return {
    stream(model, context, options) {
      return getApi().stream(
        model,
        sanitizeForeignResponsesToolCalls(model, context),
        prepareResponsesStreamOptions(model, options),
      )
    },
    streamSimple(model, context, options) {
      return getApi().streamSimple(
        model,
        sanitizeForeignResponsesToolCalls(model, context),
        prepareResponsesStreamOptions(model, options),
      )
    },
  }
}

export function createMultiProtocolProvider({ id, name, baseUrl, auth, models, completionsApi, responsesApi }) {
  const getCompletions = resolveApiStreams(completionsApi)
  const wrappedResponses = wrapResponsesApi(responsesApi)
  const apiFor = model => (model?.api === 'openai-responses' ? wrappedResponses : getCompletions())
  return {
    id,
    name,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    auth,
    getModels: () => models,
    stream: (model, context, options) => apiFor(model).stream(model, context, options),
    streamSimple: (model, context, options) => apiFor(model).streamSimple(model, context, options),
  }
}

export function profilesFrom(rawConfig) {
  const profiles = new Map()
  for (const route of resolveEnterpriseProfiles(rawConfig)) {
    profiles.set(route.provider, {
      provider: route.provider,
      displayName: route.displayName,
      apiKeyEnv: route.credentialRef,
      maxRequestImageBytes: route.maxRequestImageBytes,
      requestImagePixelBudget: route.requestImagePixelBudget,
      requestImageMaxBytes: route.requestImageMaxBytes,
      // DSH 0.3 pi-ai reads the per-image cap as the internal maxImageBytes and divides the request budget by
      // requestImageBudgetCount; a hand-built profile without them yields NaN and every image request fails
      // ("Image request maxImageBytes must be a positive integer"). Defaults match llm-pi-ai's own resolution.
      // 0.2.2 ignores these fields and keeps reading requestImageMaxBytes.
      maxImageBytes: route.requestImageMaxBytes,
      requestImageBudgetCount: route.requestImageBudgetCount,
      maxRequestImages: route.maxRequestImages,
      imageOffloadCountQuantum: route.imageOffloadCountQuantum,
      streamIdleTimeoutMs: route.streamIdleTimeoutMs,
      retryPolicy: resolveRetryPolicy(route.retryPolicy, `${name}: ${route.provider}.retryPolicy`),
      configuredMaxTokens: route.configuredMaxTokens,
      modelPolicies: route.modelPolicies,
      // DSH 0.1.5-rc.1 reads per-model configuration errors before resolution.
      // Our declarative profiles validate eagerly, so a successfully constructed
      // provider has no deferred errors. Earlier adapters ignore this field.
      modelErrors: new Map(),
      piProvider: createMultiProtocolProvider({
        id: route.provider,
        name: route.displayName,
        baseUrl: route.baseURL,
        auth: { apiKey: apiKeyAuth(route.displayName) },
        models: route.models,
        completionsApi: openAICompletionsApi,
        responsesApi: openAIResponsesApi,
      }),
    })
  }
  return profiles
}

export function assertServiceableEnterpriseProviders(rawConfig) {
  profilesFrom(rawConfig)
}

function isolatedPiAiAuth() {
  const stored = new Map()
  return {
    credentials: {
      read: id => Promise.resolve(stored.get(id)),
      list: () => Promise.resolve([]),
      async modify(id, mutate) {
        const next = await mutate(stored.get(id))
        if (next === undefined) stored.delete(id)
        else stored.set(id, next)
        return next
      },
      delete: id => { stored.delete(id); return Promise.resolve() },
    },
    authContext: {
      env: () => Promise.resolve(undefined),
      fileExists: () => Promise.resolve(false),
    },
  }
}

export function resolveEnterpriseImageAccess(ctx, attachments, ref) {
  return resolveImageAttachmentAccess(
    attachments,
    hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath),
    ref,
  )
}

export function apply(ctx, rawConfig = {}) {
  const callAuthorization = new AsyncLocalStorage()
  const transforms = new EnterpriseModelTransforms(ctx)
  let current = () => settingsBase(rawConfig)
  let profiles = profilesFrom(current())

  const baseAdapter = new PiAiAdapter({
    profiles: () => profiles,
    auth: isolatedPiAiAuth(),
    resolveApiKey: async (provider, profile) => {
      if (await rawConfig.beforeResolveCredential?.(provider) === false) {
        throw new LlmError(`${name}: organization sign-in is required for provider route "${provider}"`, 'MISSING_CREDENTIAL')
      }
      const ref = profile.apiKeyEnv
      const credentials = ctx.get('credentials')
      const lease = callAuthorization.getStore()
      const hit = lease
        ? (await lease.resolveCredential(provider))?.value
        : typeof rawConfig.resolveCredential === 'function'
        ? (await rawConfig.resolveCredential(provider))?.value
        : credentials === undefined
        ? launchEnvironmentOf(ctx).get(ref)?.value
        : (await credentials.resolve(ref))?.value
      if (typeof hit === 'string' && hit.length > 0) return assertUsableApiKey(hit, name, ref, LlmError)
      throw new LlmError(`${name}: no credential for provider route "${provider}" (${ref})`, 'MISSING_CREDENTIAL')
    },
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveEnterpriseImageAccess(ctx, attachments, ref),
  })

  const transforming = new TransformingEnterpriseAdapter(baseAdapter, transforms, (provider, model) => (
    profiles.get(provider)?.modelPolicies.get(model) ?? { reasoning: true, supportsReasoningEffort: true }
  ), (provider, model) => {
    // Fixed marker read by distribution error reports; only the route and model ids, never the request.
    ctx.logger.warn(`dsh-oidc-provider: [llm] stream idle timeout: ${provider}/${model}`)
  })
  const adapter = typeof rawConfig.createAuthorizationScope === 'function'
    ? new AuthorizationScopedAdapter(transforming, callAuthorization, rawConfig.createAuthorizationScope)
    : transforming
  let registration
  let directory
  const nativeSettings = typeof ctx.get('settings')?.installSection !== 'function'
  const editableDirectory = !nativeSettings || rawConfig.settingsEnabled === true
  const settingsNs = nativeSettings ? ctx.fiber.entry?.options.id ?? SETTINGS_NAMESPACE : SETTINGS_NAMESPACE
  const replaceProfiles = next => {
    const previous = profiles
    profiles = next
    try {
      if (registration) registration.replace([...next.keys()])
      else if (next.size) registration = ctx.llm.registerAdapter([...next.keys()], adapter)
      if (directory) directory.replace(configurableEntries(next, settingsNs))
      else if (next.size && editableDirectory) directory = ctx.llm.registerConfigurableProviders(configurableEntries(next, settingsNs))
    } catch (error) {
      profiles = previous
      registration?.replace([...previous.keys()])
      throw error
    }
  }
  if (profiles.size) replaceProfiles(profiles)
  const controller = { replaceConfig(config) { replaceProfiles(profilesFrom(config)) } }

  if (rawConfig.settingsEnabled !== true) {
    installEnterpriseSettings(ctx, rawConfig, { setSource() {}, onChange() {} })
    return controller
  }

  const refresh = () => {
    const next = profilesFrom(current())
    replaceProfiles(next)
  }

  installEnterpriseSettings(ctx, rawConfig, {
    setSource(source) { current = source },
    onChange() {
      try { refresh() }
      catch (error) {
        ctx.logger.error('dsh-oidc-provider: keeping previous routes after a refused settings update')
        ctx.logger.error(error)
      }
    },
  })
  return controller
}

export { resolveEnterpriseProfiles } from './core.js'
export { TransformingEnterpriseAdapter } from './transform-adapter.js'
export { EnterpriseModelTransforms } from './transforms.js'
export {
  configurableEntries, ENTERPRISE_DEFAULT_MAX_REQUEST_IMAGE_BYTES, ENTERPRISE_DEFAULT_REQUEST_IMAGE_MAX_BYTES,
  ENTERPRISE_DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, ENTERPRISE_DEFAULT_RETRY_POLICY,
  ENTERPRISE_SETTINGS_NAMESPACE, RESPONSES_COMPAT_DEFAULTS, RESPONSES_COMPAT_KEYS,
  settingsBase, SUPPORTED_MODEL_APIS,
}
