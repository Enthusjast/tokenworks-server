// search_tools 工具定义与两阶段精确可见性执行逻辑。

import { RUN_CODE_NAME, SEARCH_TOOL_NAME } from './catalog.js'
import { DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT, searchToolCandidates } from './search.js'
import { listVisibleTools } from './state.js'

/**
 * 纯 JS 兜底的 defineTool（仅在无 @deepseek-ai/dsh-tools 依赖的纯 Node 单测环境使用），
 * 行为与 @deepseek-ai/dsh-tools 的 defineTool 保持结构一致。
 */
export function fallbackDefineTool(options) {
  function compileSchema(spec) {
    if (!spec || typeof spec !== 'object') return {}
    const node = {}
    if (spec.type !== undefined) node.type = spec.type
    if (spec.description !== undefined) node.description = spec.description
    if (spec.enum !== undefined) node.enum = [...spec.enum]
    if (spec.const !== undefined) node.const = spec.const
    if (spec.additionalProperties !== undefined) node.additionalProperties = spec.additionalProperties
    if (spec.items !== undefined) node.items = compileSchema(spec.items)
    if (spec.properties && typeof spec.properties === 'object') {
      const properties = {}
      const required = []
      for (const [k, v] of Object.entries(spec.properties)) {
        if (v && v.required === true) required.push(k)
        properties[k] = compileSchema(v)
      }
      node.properties = properties
      if (required.length > 0) node.required = required
    }
    return node
  }

  const parameters = compileSchema({ type: 'object', properties: options.parameters })
  const outputSchema = compileSchema(options.output.schema)

  const tool = {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: outputSchema,
      render: options.output.render,
      ...(options.output.presentationMeta ? { presentationMeta: options.output.presentationMeta } : {}),
    },
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    execute: options.execute,
  }
  if (options.isConcurrencySafe) tool.isConcurrencySafe = options.isConcurrencySafe
  if (options.presentCall) tool.presentCall = options.presentCall
  if (options.presentResult) tool.presentResult = options.presentResult
  return tool
}

/** 将多行/冗长工具描述压成单行简述，避免 search_tools 结果挤占过多上下文。 */
function summarizeDescription(text, maxChars = 180) {
  const compact = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (compact.length <= maxChars) return compact
  return `${compact.slice(0, maxChars - 1)}…`
}

/** 构造 search_tools 返回给模型的紧凑可读文本。 */
export function renderSearchResult(value) {
  const lines = []
  if (value.activated.length > 0) {
    lines.push(`Activated ${value.activated.length} tool(s) for query "${value.query}"${value.category ? ` (category: ${value.category})` : ''}:`)
    for (const item of value.activated) {
      lines.push(`- ${item.name} [${item.category}]: ${item.description}`)
    }
    lines.push('These tools are now enabled and directly callable on the next step.')
  } else {
    lines.push(`No new deferred tools activated for query "${value.query}"${value.category ? ` (category: ${value.category})` : ''}.`)
  }

  if (value.alreadyActive.length > 0) {
    lines.push(`Already active matching tool(s): ${value.alreadyActive.join(', ')}.`)
  }
  if (value.note) {
    lines.push(value.note)
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * 构造 search_tools 工具定义。
 *
 * 两阶段精确可见性算法：
 * - Stage 1（只读检索预过滤，0 tools/change）：
 *   通过 scopeParentOf(agent) 取父作用域可见集合 parentVisible = listVisibleTools(ctx.tools, parentScope)（ctx.tools.getAll），
 *   只在 parentVisible ∩ deferredPolicy \ activatedSet 中做中英文加权检索，天然尊重 Preset 禁令。
 * - Stage 2（原子提交 + 复验）：
 *   原子提交 deny 变更并逐项复验 ctx.tools.get(name, agent) !== undefined，
 *   仅保留确认可见的工具，并通过 output.presentationMeta 写入 { activatedTools: [...] }。
 */
export function createSearchToolsDefinition({
  ctx,
  policy,
  stateManager,
  scopeParentOf = () => undefined,
  defineTool = fallbackDefineTool,
}) {
  return defineTool({
    name: SEARCH_TOOL_NAME,
    description: 'Discover and activate on-demand deferred tools (literature, knowledge_studio, office, media, browser, mcp, or custom) by keyword and optional category. Activated tools become callable on the next step.',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Keywords or phrase describing the needed capability (English or Chinese). Pass "*" with a category to browse that category.',
      },
      category: {
        type: 'string',
        description: 'Optional category filter: literature, knowledge_studio, office, media, browser, mcp, mcp:<server>, or custom.',
      },
      limit: {
        type: 'integer',
        description: `Maximum number of tools to activate (default ${DEFAULT_SEARCH_LIMIT}, max ${MAX_SEARCH_LIMIT}).`,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', required: true },
          category: { type: 'string' },
          activated: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                category: { type: 'string', required: true },
                description: { type: 'string', required: true },
              },
            },
          },
          alreadyActive: {
            type: 'array',
            required: true,
            items: { type: 'string' },
          },
          totalCandidates: { type: 'integer', required: true },
          note: { type: 'string' },
        },
      },
      render: (_args, value) => renderSearchResult(value),
      presentationMeta: (_args, value) => ({
        activatedTools: value.activated.map(item => item.name),
      }),
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const query = typeof args?.query === 'string' ? args.query.trim() : ''
      const rawCategory = typeof args?.category === 'string' ? args.category.trim() : ''
      const limit = args?.limit
      const agent = exec?.agent

      if (!agent) {
        return {
          query,
          ...(rawCategory ? { category: rawCategory } : {}),
          activated: [],
          alreadyActive: [],
          totalCandidates: 0,
          note: 'search_tools requires an active agent session.',
        }
      }

      const state = stateManager.getState(agent)
      if (!state || state.mode !== 'deferred') {
        return {
          query,
          ...(rawCategory ? { category: rawCategory } : {}),
          activated: [],
          alreadyActive: [],
          totalCandidates: 0,
          note: 'Deferred tool loading is not active for this session; all permitted tools are already loaded.',
        }
      }

      // Stage 1：只读检索预过滤（0 tools/change）
      let parentScope
      try {
        parentScope = typeof scopeParentOf === 'function' ? scopeParentOf(agent) : undefined
      } catch {
        parentScope = undefined
      }

      const parentVisible = listVisibleTools(ctx?.tools, parentScope)
      const deferredCandidates = []
      const alreadyActivePool = []

      for (const tool of parentVisible) {
        if (!tool || typeof tool.name !== 'string') continue
        if (tool.name === SEARCH_TOOL_NAME || tool.name === RUN_CODE_NAME) continue
        if (!policy.isDeferred(tool.name, state.presetId)) continue
        if (state.activatedSet.has(tool.name)) {
          alreadyActivePool.push(tool)
        } else {
          deferredCandidates.push(tool)
        }
      }

      // 若查询恰好精确命中已激活工具名，直接告知已激活，避免因前缀分词误激活同前缀其他工具
      const rawLower = query.toLowerCase()
      const exactAlreadyActive = rawLower
        ? alreadyActivePool.find(t => t.name.toLowerCase() === rawLower && ctx?.tools?.get?.(t.name, agent) !== undefined)
        : undefined
      if (exactAlreadyActive) {
        return {
          query,
          ...(rawCategory ? { category: rawCategory } : {}),
          activated: [],
          alreadyActive: [exactAlreadyActive.name],
          totalCandidates: deferredCandidates.length,
        }
      }

      const { matches, totalCandidates, normalizedCategory } = searchToolCandidates(
        deferredCandidates,
        { query, category: rawCategory || undefined, limit },
        policy,
      )

      const alreadyActiveMatches = searchToolCandidates(
        alreadyActivePool,
        { query, category: rawCategory || undefined, limit },
        policy,
      ).matches
        .map(m => m.tool.name)
        .filter(name => ctx?.tools?.get?.(name, agent) !== undefined)

      if (matches.length === 0) {
        return {
          query,
          ...(normalizedCategory ? { category: normalizedCategory } : rawCategory ? { category: rawCategory } : {}),
          activated: [],
          alreadyActive: alreadyActiveMatches,
          totalCandidates,
          ...(totalCandidates === 0 && alreadyActiveMatches.length === 0
            ? { note: 'No unactivated deferred tools are available in the requested scope/category.' }
            : {}),
        }
      }

      // Stage 2：原子提交 + 逐项复验 ctx.tools.get(name, agent) !== undefined
      const matchByName = new Map(matches.map(m => [m.tool.name, m]))
      const confirmedNames = stateManager.activateTools(agent, matches.map(m => m.tool.name))
      const activated = []
      for (const name of confirmedNames) {
        const entry = matchByName.get(name)
        if (!entry) continue
        activated.push({
          name,
          category: entry.category,
          description: summarizeDescription(entry.tool.description),
        })
      }

      return {
        query,
        ...(normalizedCategory ? { category: normalizedCategory } : rawCategory ? { category: rawCategory } : {}),
        activated,
        alreadyActive: alreadyActiveMatches,
        totalCandidates,
      }
    },
    presentCall(args) {
      const category = typeof args?.category === 'string' && args.category.trim() ? args.category.trim() : ''
      const query = typeof args?.query === 'string' ? args.query.trim() : ''
      return {
        card: 'generic',
        title: category ? `Search tools · ${category}` : 'Search tools',
        kind: 'read',
        rawInput: query,
      }
    },
    presentResult(_args, result) {
      if (result?.isError) return undefined
      const activatedTools = Array.isArray(result?.meta?.activatedTools) ? result.meta.activatedTools : []
      const count = activatedTools.length
      return {
        card: 'generic',
        title: count > 0
          ? `Activated ${count} tool${count === 1 ? '' : 's'}`
          : 'No new tools activated',
      }
    },
  })
}
