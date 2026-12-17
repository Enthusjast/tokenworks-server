// 词元工坊（TokenWorks）客户端可控 Tool Search 独立主机插件。
//
// 核心不变量：
// 1. 默认 enabled: false（安全开关，支持一键关闭回滚）；requireAdditionOnly 默认 true；
// 2. 向 systemPrompt 注入的引导段文本完全静态、字节恒定（不枚举动态 MCP 或已激活列表，不依赖 toolSet）；
// 3. 异步缓存模型 toolUpdate 能力，agent/created 路径只做同步 O(1) 查表，绝不 await 错过 tools.resolve()；
// 4. 统一会话状态机（0 tool-removal）：老会话/Completions 隐藏 search_tools 并旁路，
//    恢复/fork//btw 的延迟会话保留 header.tools 中的延迟工具，dsh-rewind/compaction 随 contentGeneration 同步重算；
// 5. 两阶段精确可见性算法：Stage 1 通过 scopeParentOf(agent) 只读预过滤（尊重 Preset 禁令，0 tools/change），
//    Stage 2 加重入锁原子先装新 restrict 再 dispose 旧 restrict，并逐项复验 ctx.tools.get(name, agent) !== undefined。

import {
  STATIC_CATALOG_PROMPT,
  STATIC_CATALOG_SECTION_NAME,
  STATIC_CATALOG_SECTION_ORDER,
  createCatalogPolicy,
  sanitizeStringList,
} from './catalog.js'
import { createModelCapabilityCache } from './capabilities.js'
import { canListTools, createSessionStateManager } from './state.js'
import { createSearchToolsDefinition, fallbackDefineTool } from './tool.js'

export const name = 'tokenworks-tool-search'
export const inject = ['tools', 'systemPrompt', 'llm']

export const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  requireAdditionOnly: true,
  extraAlwaysOn: Object.freeze([]),
  extraDeferred: Object.freeze([]),
})

/** 使用 @deepseek-ai/schemastery 构造配置 schema（若提供 z）。 */
export function createConfigSchema(z) {
  return z.object({
    enabled: z.boolean().default(false),
    requireAdditionOnly: z.boolean().default(true),
    extraAlwaysOn: z.array(String).default([]),
    extraDeferred: z.array(String).default([]),
  })
}

/** 纯 JS 兜底配置解析，与 schemastery schema 默认值和类型语义完全一致。 */
export function normalizeConfig(raw = {}, z = null) {
  const input = raw && typeof raw === 'object' ? raw : {}
  let parsed
  if (z && typeof z.object === 'function') {
    const schema = createConfigSchema(z)
    parsed = schema(input)
  } else {
    parsed = {
      enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_CONFIG.enabled,
      requireAdditionOnly: typeof input.requireAdditionOnly === 'boolean'
        ? input.requireAdditionOnly
        : DEFAULT_CONFIG.requireAdditionOnly,
      extraAlwaysOn: Array.isArray(input.extraAlwaysOn) ? input.extraAlwaysOn : [],
      extraDeferred: Array.isArray(input.extraDeferred) ? input.extraDeferred : [],
    }
  }
  return Object.freeze({
    enabled: Boolean(parsed.enabled),
    requireAdditionOnly: Boolean(parsed.requireAdditionOnly),
    extraAlwaysOn: Object.freeze(sanitizeStringList(parsed.extraAlwaysOn)),
    extraDeferred: Object.freeze(sanitizeStringList(parsed.extraDeferred)),
  })
}

async function tryImport(specifier) {
  try {
    return await import(specifier)
  } catch {
    return null
  }
}

function waitBounded(promise, maxMs = 200) {
  let timer
  return Promise.race([
    promise.catch(() => undefined),
    new Promise((resolve) => {
      timer = setTimeout(resolve, maxMs)
      timer.unref?.()
    }),
  ]).finally(() => {
    clearTimeout(timer)
  })
}

/**
 * Cordis 插件入口。
 * 第 3 参数 deps 仅用于单测注入（可覆盖 schemastery / scopeParentOf / defineTool）。
 */
export async function apply(ctx, rawConfig = {}, deps = {}) {
  const schemasteryMod = deps.schemastery !== undefined
    ? { default: deps.schemastery }
    : await tryImport('@deepseek-ai/schemastery')
  const config = normalizeConfig(rawConfig, schemasteryMod?.default ?? null)

  // 安全默认开关关闭时完全旁路：不注册 search_tools、不注入 systemPrompt、不挂载监听。
  if (!config.enabled) return

  // 宿主列不出可见工具时整体旁路并报一次警告：继续挂上去只会让 search_tools 什么都搜不到（DSH 0.3 删掉了 0.2.2 的
  // definitions()，换成 getAll()；以后再换名也一样），旁路则所有工具照常可用，只是不省提示词。
  if (!canListTools(ctx.tools)) {
    ctx.logger?.warn?.('tokenworks-tool-search: ctx.tools cannot list visible tools (no getAll()); deferred tool loading is off')
    return
  }

  const scopeMod = deps.scopeParentOf !== undefined
    ? { scopeParentOf: deps.scopeParentOf }
    : await tryImport('@deepseek-ai/dsh-scope')
  const toolsMod = deps.defineTool !== undefined
    ? { defineTool: deps.defineTool }
    : await tryImport('@deepseek-ai/dsh-tools')

  const scopeParentOf = typeof scopeMod?.scopeParentOf === 'function'
    ? scopeMod.scopeParentOf
    : () => undefined
  const defineTool = typeof toolsMod?.defineTool === 'function'
    ? toolsMod.defineTool
    : fallbackDefineTool

  const policy = createCatalogPolicy(config)
  const capabilityCache = createModelCapabilityCache(ctx.llm, ctx.logger)
  const stateManager = createSessionStateManager({
    ctx,
    config,
    policy,
    capabilityCache,
    scopeParentOf,
    logger: ctx.logger,
  })

  // 1. 注册全局 search_tools 工具
  const searchTool = createSearchToolsDefinition({
    ctx,
    policy,
    stateManager,
    scopeParentOf,
    defineTool,
  })
  ctx.tools.register(searchTool)

  // 2. 注入严格静态、字节恒定的 systemPrompt 引导段（order: 178）：
  //    - 全局检查或延迟模式会话返回恒定 STATIC_CATALOG_PROMPT（与 toolSet / MCP 列表 / 已激活集合无关）；
  //    - 非延迟会话（老会话 Resume / Completions / PTC / 被 Preset 屏蔽）返回空串，避免破坏原会话缓存。
  ctx.systemPrompt.section({
    name: STATIC_CATALOG_SECTION_NAME,
    order: STATIC_CATALOG_SECTION_ORDER,
    text: (assembleCtx) => {
      const scope = assembleCtx?.scope
      if (scope === undefined) return STATIC_CATALOG_PROMPT
      return stateManager.isDeferredAgent(scope) ? STATIC_CATALOG_PROMPT : ''
    },
  })

  // 3. 挂载生命周期与同步事件监听器
  let disposed = false
  const refreshCapabilities = () => capabilityCache.refresh().then(
    () => {
      if (!disposed) stateManager.onCapabilitiesUpdated()
    },
    () => undefined,
  )

  ctx.on('llm/adapters-updated', () => {
    void refreshCapabilities()
  })
  ctx.on('agent/created', payload => stateManager.onAgentCreated(payload))
  ctx.on('agent/disposed', payload => stateManager.onAgentDisposed(payload))
  ctx.on('agent-preset/selected', payload => stateManager.onAgentPresetSelected(payload))
  ctx.on('tools/change', () => stateManager.onToolsChange())
  ctx.on('session/event', (sessionOrPayload, event) => stateManager.onSessionEvent(sessionOrPayload, event))

  // 插件卸载时清理所有活跃会话的 restrict 句柄
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      disposed = true
      stateManager.disposeAll()
    }, 'tokenworks-tool-search: cleanup')
  }

  // 4. 启动时异步刷新模型能力缓存（有界等待，本地适配器毫秒级就绪，慢适配器不阻塞启动）
  await waitBounded(refreshCapabilities(), 200)
  // Cordis 4.x 的 safeCollect 要求 apply() 只能返回 undefined/null 或清理函数，绝不返回普通对象。
}

export * from './catalog.js'
export * from './capabilities.js'
export * from './search.js'
export * from './state.js'
export * from './tool.js'

export default { name, inject, apply }
