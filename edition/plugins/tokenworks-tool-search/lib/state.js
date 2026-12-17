// 统一会话状态机：保证 0 tool-removal 不变量、原子两阶段 restrict 替换、
// 重入锁防死循环、MCP 热连接同步、以及 dsh-rewind / compaction 表面重算。

import { RUN_CODE_NAME, SEARCH_TOOL_NAME } from './catalog.js'

/** 读取会话当前表面内容代数（contentGeneration），不可用时返回 null。 */
export function readSurfaceGeneration(agent) {
  try {
    const gen = agent?.session?.surface?.contentGeneration
    return typeof gen === 'number' && Number.isFinite(gen) ? gen : null
  } catch {
    return null
  }
}

/** 从运行时或 agent 元数据中解析当前预设 ID（支持 ustc-research 与 tw-research）。 */
export function resolvePresetId(ctx, agent) {
  try {
    const presets = ctx?.get?.('agentPresets')
    if (presets && typeof presets.presetForSession === 'function' && agent?.session) {
      const id = presets.presetForSession(agent.session)
      if (typeof id === 'string' && id) return id
    }
  } catch {
    // 忽略可选服务异常，降级读本地字段
  }
  const candidates = [
    agent?.options?.agentPreset,
    agent?.options?.preset,
    agent?.preset,
    agent?.session?.header?.agentPreset,
    agent?.session?.header?.preset,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return null
}

/** 检测会话是否运行在 PTC（run_code）模式。 */
export function isPtcAgent(ctx, agent, header = null, presetId = null) {
  if (presetId === 'ptc') return true
  if (agent?.options?.mode === 'ptc' || agent?.options?.toolMode === 'ptc'
    || agent?.options?.executor === 'ptc' || agent?.mode === 'ptc') {
    return true
  }
  if (Array.isArray(header?.tools) && header.tools.some(t => t?.name === RUN_CODE_NAME)) {
    return true
  }
  try {
    if (ctx?.tools?.get?.(RUN_CODE_NAME, agent) !== undefined) return true
  } catch {}
  try {
    const defs = listVisibleTools(ctx?.tools, agent)
    if (defs.some(t => t?.name === RUN_CODE_NAME)) return true
  } catch {}
  return false
}

/** 比较两个已排序字符串数组是否完全相同。 */
function sortedArraysEqual(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * 宿主能否列出某作用域可见的工具（已应用限制）：ctx.tools.getAll(scope)。0.2.2 的 definitions()/schemas()
 * 在 DSH 0.3 已删（升级指南 tool-registry-roots），插件下限 >=0.3.0-rc.2，不再兼容。
 */
export function canListTools(tools) {
  return typeof tools?.getAll === 'function'
}

/**
 * 列出某作用域可见的工具定义。没有 getAll() 时抛错，不能当成空集：当成空集时延迟工具一个都搜不到，
 * 而且不报错（0.3.0-rc.1 上就是这样）。插件入口已用 canListTools 拦在前面，这里只防漏网。
 * @param {object | undefined} tools ctx.tools
 * @param {unknown} [scope] 作用域（agent 或父作用域），省略即全局
 * @returns {readonly object[]}
 */
export function listVisibleTools(tools, scope) {
  if (typeof tools?.getAll === 'function') return tools.getAll(scope)
  throw new Error('tokenworks-tool-search: ctx.tools has no getAll(); the host tool API changed')
}

/** 读取全局注册表中的所有工具名集合。 */
export function readGlobalToolNames(ctx) {
  const names = new Set()
  for (const def of listVisibleTools(ctx?.tools)) {
    if (def && typeof def.name === 'string' && def.name) names.add(def.name)
  }
  return names
}

/**
 * 依据当前 session.surface.nodes 重算存活的已激活延迟工具集合。
 * 收集来源（仅限存活表面内的事件）：
 *   1. 首个存活 request/header 中的延迟工具；
 *   2. 存活 developer/message 中的 tool-addition；
 *   3. 存活 tool/result 事件的 meta.activatedTools。
 *
 * @param {object} session
 * @param {(name: string) => boolean} isDeferred
 * @returns {Set<string>}
 */
export function recomputeActivatedFromSurface(session, isDeferred) {
  const activated = new Set()
  if (!session || typeof session !== 'object') return activated

  const rawNodes = session.surface?.nodes
  const surfaceSet = new Set(Array.isArray(rawNodes) ? rawNodes : [])
  const events = typeof session.snapshotEvents === 'function'
    ? session.snapshotEvents()
    : Array.isArray(session.events)
      ? session.events
      : []

  if (!Array.isArray(events) || events.length === 0) return activated

  // 1. 首个存活 request/header：
  //    优先取首个 seq 落在 surfaceSet 中的 request/header；
  //    在真实 DSH 中 request/header 无 surfaceOp（不进入 surface.nodes），
  //    此时只要表面仍有存活节点且日志中无显式带 surfaceOp 的 request/header，
  //    取日志中首个初始/恢复基线 request/header（不取后续 reason === 'change' 的变更头）。
  let baselineHeader = null
  let sawSurfaceTrackedHeader = false
  for (const event of events) {
    if (!event || event.type !== 'request/header') continue
    if (event.surfaceOp !== undefined) sawSurfaceTrackedHeader = true
    if (surfaceSet.has(event.seq)) {
      baselineHeader = event
      break
    }
  }
  if (baselineHeader === null && !sawSurfaceTrackedHeader && surfaceSet.size > 0) {
    for (const event of events) {
      if (event && event.type === 'request/header') {
        baselineHeader = event
        break
      }
    }
  }
  if (baselineHeader) {
    const tools = baselineHeader.data?.header?.tools ?? baselineHeader.data?.tools
    if (Array.isArray(tools)) {
      for (const tool of tools) {
        const name = typeof tool === 'string' ? tool : tool?.name
        if (typeof name === 'string' && isDeferred(name)) activated.add(name)
      }
    }
  }

  // 2 & 3. 存活的 developer/message (tool-addition) 与 tool/result (meta.activatedTools)
  for (const event of events) {
    if (!event || !surfaceSet.has(event.seq)) continue
    if (event.type === 'developer/message') {
      const blocks = event.data?.message?.content ?? event.data?.content
      if (Array.isArray(blocks)) {
        for (const block of blocks) {
          if (block?.type === 'tool-addition' && typeof block.toolName === 'string' && isDeferred(block.toolName)) {
            activated.add(block.toolName)
          }
        }
      }
    } else if (event.type === 'tool/result') {
      const meta = event.data?.meta ?? event.data?.result?.meta ?? event.data?.message?.meta
      const added = meta?.activatedTools
      if (Array.isArray(added)) {
        for (const name of added) {
          if (typeof name === 'string' && isDeferred(name)) {
            activated.add(name)
          }
        }
      }
    }
  }

  return activated
}

/**
 * 创建统一会话状态机管理器。
 */
export function createSessionStateManager({
  ctx,
  config,
  policy,
  capabilityCache,
  scopeParentOf = () => undefined,
  logger = ctx?.logger,
}) {
  /** @type {Map<object, object>} */
  const sessions = new Map()
  /** @type {Map<object, object>} */
  const sessionToAgent = new Map()

  function disposeRestrictSafely(disposeFn) {
    if (typeof disposeFn !== 'function') return
    try {
      disposeFn()
    } catch (error) {
      logger?.warn?.(`tokenworks-tool-search: failed to dispose previous tool restriction: ${error?.message ?? error}`)
    }
  }

  /**
   * 原子替换 agent.ctx 的工具 deny 集合：
   * - 使用 per-agent 重入锁 state.applying 屏蔽自身触发的 tools/change；
   * - 若 nextDeny 与上次完全相同则 no-op；
   * - nextDeny 非空时先安装新 restrict，再 dispose 旧 restrict；
   * - nextDeny 为空时只 dispose 旧 restrict，绝不调用 restrict({})。
   */
  function applyDenyList(agent, state, rawDeny) {
    const nextDeny = [...new Set(rawDeny)].filter(name => name && name !== RUN_CODE_NAME).sort()
    if (sortedArraysEqual(state.lastDeny, nextDeny)) return false

    const restrictFn = agent?.ctx?.tools?.restrict
    if (typeof restrictFn !== 'function') {
      throw new Error('agent.ctx.tools.restrict is unavailable')
    }

    state.applying = true
    try {
      const prevDispose = state.disposeRestrict
      if (nextDeny.length > 0) {
        const nextDispose = restrictFn.call(agent.ctx.tools, { deny: nextDeny })
        state.disposeRestrict = typeof nextDispose === 'function' ? nextDispose : null
        state.lastDeny = nextDeny
        disposeRestrictSafely(prevDispose)
      } else {
        state.disposeRestrict = null
        state.lastDeny = []
        disposeRestrictSafely(prevDispose)
      }
      return true
    } finally {
      state.applying = false
    }
  }

  /** 对延迟模式会话按当前全局工具表与 activatedSet 重算 deny 集合并原子提交。 */
  function syncDeferredDeny(agent, state) {
    const globalNames = readGlobalToolNames(ctx)
    const nextDeny = []
    for (const name of globalNames) {
      if (name === RUN_CODE_NAME || name === SEARCH_TOOL_NAME) continue
      if (policy.isDeferred(name, state.presetId) && !state.activatedSet.has(name)) {
        nextDeny.push(name)
      }
    }
    return applyDenyList(agent, state, nextDeny)
  }

  /** 对非延迟老会话 / 不支持 addition-only 的会话同步隐藏 search_tools（若在全局表中）。 */
  function applyHideSearchOnly(agent, state) {
    const globalNames = readGlobalToolNames(ctx)
    const nextDeny = globalNames.has(SEARCH_TOOL_NAME) ? [SEARCH_TOOL_NAME] : []
    return applyDenyList(agent, state, nextDeny)
  }

  /** 清理单个 agent 的登记与限制。 */
  function detachAgent(agent) {
    const state = sessions.get(agent)
    if (!state) return
    sessions.delete(agent)
    if (agent?.session && sessionToAgent.get(agent.session) === agent) {
      sessionToAgent.delete(agent.session)
    }
    state.applying = true
    try {
      disposeRestrictSafely(state.disposeRestrict)
      state.disposeRestrict = null
      state.lastDeny = []
    } finally {
      state.applying = false
    }
  }

  /**
   * agent/created 同步状态初始化（完整 try/catch 错误边界，绝不抛错导致新建会话失败）。
   */
  function onAgentCreated(payload) {
    const agent = payload?.agent ?? payload
    if (!config.enabled || !agent || typeof agent !== 'object') return

    try {
      if (sessions.has(agent)) detachAgent(agent)

      const presetId = resolvePresetId(ctx, agent)
      const header = typeof agent.session?.requestHeader === 'function'
        ? agent.session.requestHeader()
        : undefined
      const surfaceGen = readSurfaceGeneration(agent)

      const state = {
        mode: 'bypass',
        presetId,
        activatedSet: new Set(),
        lastDeny: [],
        disposeRestrict: null,
        applying: false,
        lastSurfaceGeneration: surfaceGen,
      }
      sessions.set(agent, state)
      if (agent.session && typeof agent.session === 'object') {
        sessionToAgent.set(agent.session, agent)
      }

      // 1. PTC (run_code) 模式旁路
      if (isPtcAgent(ctx, agent, header, presetId)) {
        state.mode = 'bypass'
        return
      }

      // 2. Preset 白名单已屏蔽 search_tools 时直接旁路
      if (ctx?.tools?.get?.(SEARCH_TOOL_NAME, agent) === undefined) {
        state.mode = 'bypass'
        return
      }

      // 3. 统一初始化：区分已有 requestHeader（Resume / fork / /btw / Completions→Responses）与全新会话
      if (Array.isArray(header?.tools)) {
        const headerNames = new Set()
        for (const tool of header.tools) {
          const name = typeof tool === 'string' ? tool : tool?.name
          if (typeof name === 'string' && name) headerNames.add(name)
        }

        if (!headerNames.has(SEARCH_TOOL_NAME)) {
          // 老会话 / Completions 首轮会话 / 它们的 /btw：隐藏 search_tools，保持与 header 100% 一致
          state.mode = 'legacy-hide-search'
          applyHideSearchOnly(agent, state)
          return
        }

        // 恢复的延迟会话 / 延迟父会话派生的 /btw 或 fork：把 header.tools 中已出现的延迟工具全部纳入 activatedSet
        state.mode = 'deferred'
        for (const name of headerNames) {
          if (policy.isDeferred(name, presetId)) {
            state.activatedSet.add(name)
          }
        }
        // 同时合并表面上可能已经写入但尚未发下一步 header 的存活 tool/result 激活记录
        for (const name of recomputeActivatedFromSurface(agent.session, n => policy.isDeferred(n, presetId))) {
          state.activatedSet.add(name)
        }
        syncDeferredDeny(agent, state)
        return
      }

      // 4. 全新会话：同步 O(1) 查首轮模型 toolUpdate 能力
      const selection = typeof agent.model?.current === 'function' ? agent.model.current() : undefined
      const toolUpdate = capabilityCache.getToolUpdate(selection)
      if (config.requireAdditionOnly && toolUpdate !== 'addition-only') {
        state.mode = 'bypass-hide-search'
        applyHideSearchOnly(agent, state)
        return
      }

      // 启动延迟模式（会话级粘性，后续切到 Completions 也不撤回）
      state.mode = 'deferred'
      syncDeferredDeny(agent, state)
    } catch (error) {
      logger?.warn?.(`tokenworks-tool-search: agent/created initialization failed (bypassed safely): ${error?.message ?? error}`)
    }
  }

  /** 判断 search_tools 是否被上层 Preset（或全局未注册）屏蔽，忽略本插件自身施加的 hide-search 限制。 */
  function isSearchToolBlocked(agent, state) {
    if (state && state.mode === 'bypass-hide-search' && state.lastDeny.includes(SEARCH_TOOL_NAME)) {
      const parent = typeof scopeParentOf === 'function' ? scopeParentOf(agent) : undefined
      return parent !== undefined
        ? ctx?.tools?.get?.(SEARCH_TOOL_NAME, parent) === undefined
        : !readGlobalToolNames(ctx).has(SEARCH_TOOL_NAME)
    }
    return ctx?.tools?.get?.(SEARCH_TOOL_NAME, agent) === undefined
  }

  /**
   * 空白会话在发出首轮请求（产生 request/header）前重新评估模式：
   * - 已有 requestHeader 的会话严格保持会话粘性，直接跳过；
   * - 目标 mode 与 deny 集合无变化时为 no-op，避免多余 tools/change 抖动；
   * - 切换时通过 applyDenyList 原子替换限制（先装新 restrict 再 dispose 旧 restrict）。
   */
  function reevaluatePreFirstTurn(agent, selectionOverride = undefined) {
    if (!config.enabled || !agent || typeof agent !== 'object') return false
    const state = sessions.get(agent)
    if (!state) return false

    const header = typeof agent.session?.requestHeader === 'function'
      ? agent.session.requestHeader()
      : undefined
    if (header !== undefined) return false

    const presetId = resolvePresetId(ctx, agent)

    if (isPtcAgent(ctx, agent, undefined, presetId)) {
      state.presetId = presetId
      state.mode = 'bypass'
      state.activatedSet.clear()
      return applyDenyList(agent, state, [])
    }

    if (isSearchToolBlocked(agent, state)) {
      state.presetId = presetId
      state.mode = 'bypass'
      state.activatedSet.clear()
      return applyDenyList(agent, state, [])
    }

    const selection = selectionOverride && typeof selectionOverride === 'object'
      ? selectionOverride
      : (typeof agent.model?.current === 'function' ? agent.model.current() : undefined)
    const toolUpdate = capabilityCache.getToolUpdate(selection)
    const nextMode = config.requireAdditionOnly && toolUpdate !== 'addition-only'
      ? 'bypass-hide-search'
      : 'deferred'

    state.presetId = presetId
    if (nextMode === 'bypass-hide-search') {
      state.mode = 'bypass-hide-search'
      state.activatedSet.clear()
      return applyHideSearchOnly(agent, state)
    }

    state.mode = 'deferred'
    const changed = syncDeferredDeny(agent, state)
    if (ctx?.tools?.get?.(SEARCH_TOOL_NAME, agent) === undefined) {
      state.mode = 'bypass'
      state.activatedSet.clear()
      return applyDenyList(agent, state, [])
    }
    return changed
  }

  /**
   * 空白会话在首轮前切换 Preset（agent-preset/selected）时重新评估初始策略；
   * 一旦已有 requestHeader 则保持会话粘性不再变更。
   */
  function onAgentPresetSelected(payload) {
    if (!config.enabled) return
    try {
      const agent = payload?.agent ?? (payload?.session ? sessionToAgent.get(payload.session) : null)
      if (!agent || !sessions.has(agent)) return
      reevaluatePreFirstTurn(agent)
    } catch (error) {
      logger?.warn?.(`tokenworks-tool-search: agent-preset/selected sync failed: ${error?.message ?? error}`)
    }
  }

  /**
   * 模型能力缓存刷新完成后（llm/adapters-updated 或启动慢适配器就绪），
   * 对尚未发出首轮请求的空白会话重新评估延迟模式；已有 requestHeader 的会话保持粘性不变。
   */
  function onCapabilitiesUpdated() {
    if (!config.enabled) return
    for (const agent of [...sessions.keys()]) {
      try {
        reevaluatePreFirstTurn(agent)
      } catch (error) {
        logger?.warn?.(`tokenworks-tool-search: capabilities update re-evaluation failed for agent "${agent?.id ?? 'unknown'}": ${error?.message ?? error}`)
      }
    }
  }

  /**
   * Stage 2 原子提交候选激活工具，并逐项复验 ctx.tools.get(name, agent) !== undefined。
   * 返回经复验确认真正对当前 agent 可见的新激活工具名数组。
   *
   * @param {object} agent
   * @param {readonly string[]} candidateNames
   * @returns {string[]}
   */
  function activateTools(agent, candidateNames) {
    const state = sessions.get(agent)
    if (!state || state.mode !== 'deferred') return []

    const toAdd = []
    for (const name of candidateNames) {
      if (typeof name !== 'string' || !name) continue
      if (name === RUN_CODE_NAME || name === SEARCH_TOOL_NAME) continue
      if (!policy.isDeferred(name, state.presetId)) continue
      if (!state.activatedSet.has(name)) toAdd.push(name)
    }
    if (toAdd.length === 0) return []

    // 先将候选纳入 activatedSet 并原子提交新 restrict
    for (const name of toAdd) state.activatedSet.add(name)
    syncDeferredDeny(agent, state)

    // 复验：过滤掉被同层其他插件 restrict 禁止（或已卸载）的工具
    const confirmed = []
    let pruned = false
    for (const name of toAdd) {
      if (ctx?.tools?.get?.(name, agent) !== undefined) {
        confirmed.push(name)
      } else {
        state.activatedSet.delete(name)
        pruned = true
      }
    }

    // 若有未通过复验的工具，保持 state.activatedSet 与 deny 集合一致
    if (pruned) {
      syncDeferredDeny(agent, state)
    }

    return confirmed
  }

  /**
   * 监听 tools/change（处理 MCP 热连接/断开）：
   * 重入锁内跳过；对活跃延迟会话增量重算 deny 集合，新接入的延迟工具立刻隐藏。
   */
  function onToolsChange() {
    if (!config.enabled) return
    for (const [agent, state] of sessions) {
      if (state.applying) continue
      try {
        if (state.mode === 'deferred') {
          syncDeferredDeny(agent, state)
        } else if (state.mode === 'legacy-hide-search' || state.mode === 'bypass-hide-search') {
          applyHideSearchOnly(agent, state)
        }
      } catch (error) {
        logger?.warn?.(`tokenworks-tool-search: tools/change sync failed for agent "${agent?.id ?? 'unknown'}": ${error?.message ?? error}`)
      }
    }
  }

  /**
   * 监听 session/event：
   * - 空白会话在首轮前收到 model/selection 时同步重评延迟模式；
   * - 延迟会话当 surface.contentGeneration 变化时（dsh-rewind / compaction）同步重算 activatedSet 并更新 restrict。
   */
  function onSessionEvent(sessionOrPayload, maybeEvent) {
    if (!config.enabled) return
    try {
      const session = maybeEvent !== undefined
        ? sessionOrPayload
        : (sessionOrPayload?.surface ? sessionOrPayload : sessionOrPayload?.session)
      const event = maybeEvent !== undefined ? maybeEvent : sessionOrPayload?.event
      if (!session || typeof session !== 'object') return
      const agent = sessionToAgent.get(session)
      if (!agent) return
      const state = sessions.get(agent)
      if (!state) return

      if (event?.type === 'model/selection') {
        reevaluatePreFirstTurn(agent, event.data)
        return
      }

      if (state.mode !== 'deferred') return

      const nextGen = readSurfaceGeneration(agent)
      if (nextGen === null || nextGen === state.lastSurfaceGeneration) return

      state.lastSurfaceGeneration = nextGen
      state.activatedSet = recomputeActivatedFromSurface(
        session,
        name => policy.isDeferred(name, state.presetId),
      )
      syncDeferredDeny(agent, state)
    } catch (error) {
      logger?.warn?.(`tokenworks-tool-search: session/event surface sync failed: ${error?.message ?? error}`)
    }
  }

  function onAgentDisposed(payload) {
    const agent = payload?.agent ?? payload
    if (!agent) return
    detachAgent(agent)
  }

  function disposeAll() {
    for (const agent of [...sessions.keys()]) {
      detachAgent(agent)
    }
  }

  function getState(agent) {
    return sessions.get(agent) ?? null
  }

  function isDeferredAgent(agent) {
    return sessions.get(agent)?.mode === 'deferred'
  }

  return Object.freeze({
    onAgentCreated,
    onAgentDisposed,
    onAgentPresetSelected,
    onCapabilitiesUpdated,
    onToolsChange,
    onSessionEvent,
    activateTools,
    getState,
    isDeferredAgent,
    disposeAll,
  })
}
