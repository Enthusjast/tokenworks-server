// 中英文分词与加权打分检索（纯只读，Stage 1 预过滤核心）。

import {
  CATEGORY_KEYWORDS,
  TOOL_KEYWORDS,
  normalizeCategoryFilter,
} from './catalog.js'

export const DEFAULT_SEARCH_LIMIT = 8
export const MAX_SEARCH_LIMIT = 20

const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff]+/g
const ASCII_WORD_RE = /[a-z0-9]+/gi

/**
 * 中英文混合分词：
 * - 英文：拆 camelCase、下划线、连字符与标点，转小写；
 * - 中文：保留完整连续片段，并切出 2-gram（单字片段保留自身）。
 *
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  return [...tokenSet(text)]
}

function tokenSet(text) {
  const tokens = new Set()
  if (typeof text !== 'string' || !text.trim()) return tokens

  // 先按 camelCase 插入空格，再提取英文/数字词元
  const decamelized = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  for (const match of decamelized.matchAll(ASCII_WORD_RE)) {
    const word = match[0].toLowerCase()
    if (word.length >= 2 || /^\d+$/.test(word)) {
      tokens.add(word)
    }
  }

  // 提取中文连续词段与 2-gram
  for (const match of text.matchAll(CJK_RUN_RE)) {
    const run = match[0]
    if (run.length === 1) {
      tokens.add(run)
    } else {
      tokens.add(run)
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2))
      }
    }
  }

  return tokens
}

/** 抽取工具参数名与参数简述文本，用于低权重兜底匹配。 */
function extractParameterText(parameters) {
  if (!parameters || typeof parameters !== 'object') return ''
  const props = parameters.properties && typeof parameters.properties === 'object'
    ? parameters.properties
    : parameters
  const parts = []
  for (const [key, spec] of Object.entries(props)) {
    if (key === 'type' || key === 'required' || key === 'additionalProperties') continue
    parts.push(key)
    if (spec && typeof spec === 'object') {
      if (typeof spec.description === 'string') parts.push(spec.description)
      if (Array.isArray(spec.enum)) {
        for (const v of spec.enum) {
          if (typeof v === 'string') parts.push(v)
        }
      }
    }
  }
  return parts.join(' ')
}

/** 判断工具的逻辑分类是否匹配用户的 category 筛选条件。 */
export function matchesCategory(toolCategory, toolGroup, filter) {
  if (!filter) return true
  const normCat = String(toolCategory || '').toLowerCase()
  const normGroup = String(toolGroup || '').toLowerCase()
  if (filter === normCat || filter === normGroup) return true
  // mcp 匹配所有 mcp:<server>
  if (filter === 'mcp' && (normGroup === 'mcp' || normCat.startsWith('mcp:'))) return true
  return false
}

// 驼峰分词只切开单词，中文分词只截取连续片段。字段里没有查询词时，
// 不必分词。命中后仍用原文分词以保留大小写边界，结果只在本次打分内复用。
function scoreField(queryTokens, text, lower, exactWeight, partialWeight = 0, minPartialLength = 2) {
  let tokens
  let score = 0
  for (const token of queryTokens) {
    if (!tokens && !lower.includes(token)) continue
    tokens ??= tokenSet(text)
    if (tokens.has(token)) score += exactWeight
    else if (partialWeight && token.length >= minPartialLength && lower.includes(token)) score += partialWeight
  }
  return score
}

/**
 * 为单个候选工具计算检索相关度得分（>= 0；0 表示不匹配）。
 */
export function scoreTool(tool, query, queryTokens, meta) {
  const rawQuery = String(query ?? '').trim().toLowerCase()
  const name = String(tool?.name ?? '')
  const nameLower = name.toLowerCase()
  const description = String(tool?.description ?? '')
  const descLower = description.toLowerCase()
  const category = String(meta.category ?? '').toLowerCase()
  const group = String(meta.group ?? '').toLowerCase()
  const server = typeof meta.server === 'string' ? meta.server.toLowerCase() : ''

  // 通配浏览（query === '*' 或在指定了 category 时留空）
  if (rawQuery === '*' || (rawQuery === '' && meta.hasCategoryFilter)) {
    return 1
  }
  if (!rawQuery) return 0

  let score = 0

  // 1. 名称直接命中（最高权重）
  if (nameLower === rawQuery) score += 120
  else if (nameLower.startsWith(rawQuery)) score += 70
  else if (nameLower.includes(rawQuery)) score += 50

  // 2. 分类 / MCP 服务名直接命中
  if (category === rawQuery || group === rawQuery || (server && server === rawQuery)) {
    score += 45
  } else if (category.includes(rawQuery) || (server && server.includes(rawQuery))) {
    score += 25
  }

  // 3. 描述直接子串命中
  if (rawQuery.length >= 2 && descLower.includes(rawQuery)) {
    score += 22
  }

  // 4. 分词加权打分
  const categoryText = [category, group, server].join(' ')
  const tagList = [
    ...(CATEGORY_KEYWORDS[group] ?? []),
    ...(TOOL_KEYWORDS[name] ?? []),
  ]
  const tagLowerText = tagList.join(' ').toLowerCase()
  const paramText = extractParameterText(tool?.parameters)
  const terms = Array.isArray(queryTokens) ? queryTokens : [...queryTokens]
  score += scoreField(terms, name, nameLower, 32, 18)
  score += scoreField(terms, categoryText, categoryText, 24)
  score += scoreField(terms, tagLowerText, tagLowerText, 20, 20)
  score += scoreField(terms, description, descLower, 12, 7)
  score += scoreField(terms, paramText, paramText.toLowerCase(), 6, 3, 3)

  return score
}

/** 限制检索返回数量在 [1, MAX_SEARCH_LIMIT]，默认 DEFAULT_SEARCH_LIMIT。 */
export function clampLimit(limit) {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT
  const int = Math.trunc(limit)
  if (int < 1) return 1
  if (int > MAX_SEARCH_LIMIT) return MAX_SEARCH_LIMIT
  return int
}

/**
 * 在只读候选集合上执行 Stage 1 检索与排序。
 *
 * @param {readonly object[]} candidates - 已经过 parentVisible ∩ deferredPolicy \ activatedSet 过滤的工具定义
 * @param {{ query?: string, category?: string, limit?: number }} params
 * @param {{ categoryOf(name: string): string, groupOf(name: string): string, classifyTool(name: string): { server: string | null } }} policy
 * @returns {{ matches: Array<{ tool: object, category: string, group: string, score: number }>, totalCandidates: number, normalizedCategory: string | null }}
 */
export function searchToolCandidates(candidates, params, policy) {
  const query = typeof params?.query === 'string' ? params.query : ''
  const normalizedCategory = normalizeCategoryFilter(params?.category)
  const limit = clampLimit(params?.limit)
  const queryTokens = tokenize(query)

  const eligible = []
  for (const tool of candidates) {
    if (!tool || typeof tool.name !== 'string') continue
    const category = policy.categoryOf(tool.name)
    const group = policy.groupOf(tool.name)
    if (!matchesCategory(category, group, normalizedCategory)) continue
    const info = policy.classifyTool(tool.name)
    eligible.push({ tool, category, group, server: info.server })
  }

  const rawLower = query.trim().toLowerCase()
  const exactMatches = rawLower
    ? eligible.filter(entry => entry.tool.name.toLowerCase() === rawLower)
    : []
  if (exactMatches.length > 0) {
    return {
      matches: exactMatches.slice(0, limit).map(entry => ({
        tool: entry.tool,
        category: entry.category,
        group: entry.group,
        score: 1000,
      })),
      totalCandidates: eligible.length,
      normalizedCategory,
    }
  }

  const scored = []
  for (const entry of eligible) {
    const score = scoreTool(entry.tool, query, queryTokens, {
      category: entry.category,
      group: entry.group,
      server: entry.server,
      hasCategoryFilter: normalizedCategory !== null,
    })
    if (score > 0) {
      scored.push({
        tool: entry.tool,
        category: entry.category,
        group: entry.group,
        score,
      })
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.tool.name.localeCompare(b.tool.name)
  })

  return {
    matches: scored.slice(0, limit),
    totalCandidates: eligible.length,
    normalizedCategory,
  }
}
