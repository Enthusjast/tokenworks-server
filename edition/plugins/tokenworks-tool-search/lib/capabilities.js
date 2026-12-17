// 同步 O(1) 模型能力缓存：异步监听 llm/adapters-updated 刷新，
// agent/created 路径只做同步 Map 查询，绝不 await 错过 tools.resolve()。

/**
 * 构造 `${provider}/${model}` 缓存键。
 * @param {{ provider?: string, model?: string } | null | undefined} selection
 * @returns {string | null}
 */
export function modelCapabilityKey(selection) {
  if (!selection || typeof selection !== 'object') return null
  const provider = typeof selection.provider === 'string' ? selection.provider.trim() : ''
  const model = typeof selection.model === 'string' ? selection.model.trim() : ''
  if (!provider || !model) return null
  return `${provider}/${model}`
}

/**
 * 创建同步 O(1) 查询的模型 `toolUpdate` 能力缓存。
 * 容错跳过单个 provider 或 model 解析失败，且按 generation 防止慢请求回写旧数据。
 *
 * @param {object} llm - ctx.llm 服务（支持 listProviders / listModels / resolveModelInfo 或 resolveModel）
 * @param {object} [logger] - ctx.logger
 */
export function createModelCapabilityCache(llm, logger = null) {
  /** @type {Map<string, 'addition-only' | 'in-history' | undefined>} */
  let table = new Map()
  let generation = 0
  let inflight = null

  function resolveModelFn() {
    if (!llm || typeof llm !== 'object') return null
    if (typeof llm.resolveModelInfo === 'function') return (provider, model) => llm.resolveModelInfo(provider, model)
    if (typeof llm.resolveModel === 'function') return (provider, model) => llm.resolveModel(provider, model)
    return null
  }

  async function refresh() {
    const myGen = ++generation
    const next = new Map()
    const run = (async () => {
      if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
        if (myGen === generation) table = next
        return table
      }
      const resolveFn = resolveModelFn()
      if (!resolveFn) {
        if (myGen === generation) table = next
        return table
      }

      let providers
      try {
        providers = await Promise.resolve(llm.listProviders())
      } catch (error) {
        logger?.warn?.(`tokenworks-tool-search: listProviders failed: ${error?.message ?? error}`)
        return table
      }
      if (!Array.isArray(providers)) return table

      for (const providerEntry of providers) {
        const providerId = typeof providerEntry === 'string' ? providerEntry : providerEntry?.id
        if (typeof providerId !== 'string' || !providerId) continue

        let models
        try {
          models = await Promise.resolve(llm.listModels(providerId))
        } catch (error) {
          logger?.warn?.(`tokenworks-tool-search: listModels("${providerId}") failed: ${error?.message ?? error}`)
          continue
        }
        if (!Array.isArray(models)) continue

        for (const modelEntry of models) {
          const modelId = typeof modelEntry === 'string' ? modelEntry : modelEntry?.id
          if (typeof modelId !== 'string' || !modelId) continue
          try {
            const info = await Promise.resolve(resolveFn(providerId, modelId))
            const toolUpdate = info?.toolUpdate
            next.set(`${providerId}/${modelId}`, toolUpdate)
          } catch (error) {
            logger?.warn?.(`tokenworks-tool-search: resolveModel("${providerId}/${modelId}") failed: ${error?.message ?? error}`)
          }
        }
      }

      if (myGen === generation) {
        table = next
      }
      return table
    })()

    inflight = run
    try {
      return await run
    } finally {
      if (inflight === run) inflight = null
    }
  }

  /** 同步 O(1) 查询给定模型选择的 toolUpdate 能力。 */
  function getToolUpdate(selection) {
    const key = modelCapabilityKey(selection)
    if (!key) return undefined
    return table.get(key)
  }

  /** 仅用于诊断与单测查看当前缓存快照。 */
  function snapshot() {
    return new Map(table)
  }

  return Object.freeze({
    refresh,
    getToolUpdate,
    snapshot,
    get inflight() { return inflight },
  })
}
