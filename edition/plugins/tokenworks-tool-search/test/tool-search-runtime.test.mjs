import test from 'node:test'
import assert from 'node:assert/strict'

// 宿主工具接口按 DSH 0.3：ctx.tools.getAll(scope)，没有 0.2.2 的 definitions/schemas。

import {
  STATIC_CATALOG_PROMPT,
  STATIC_CATALOG_SECTION_NAME,
  STATIC_CATALOG_SECTION_ORDER,
  apply,
} from '../lib/index.js'

/**
 * 构建贴近真实 DSH ToolsService / Scope / SystemPrompt / Llm / Session 语义的测试环境。
 * - 支持两级 scope 继承：presetScope（父） -> agent（子）；
 * - restrict() 与 DSH 源码一致：拒绝空 filter、拒绝 run_code、拒绝未知全局工具，并在变更时同步触发 tools/change；
 * - 记录每一次 restrict / dispose 调用顺序，用于验证原子替换与重入锁；
 * - 支持同层其他插件向 agent.ctx 施加独立 restrict（用于复验 Stage 2）。
 */
function createMockHarness(options = {}) {
  const listeners = new Map()
  const warnings = []
  const promptSections = []
  const globalTools = new Map()
  const scopeParents = new WeakMap()
  const scopeRestrictions = new WeakMap() // scope -> Set<{ allow?: Set, deny?: Set }>
  const restrictOps = []
  let toolsChangeCount = 0
  let presetLookup = options.presetForSession ?? (() => null)

  function emit(eventName, ...args) {
    const list = listeners.get(eventName) ?? []
    for (const fn of [...list]) {
      fn(...args)
    }
  }

  function on(eventName, fn) {
    if (!listeners.has(eventName)) listeners.set(eventName, [])
    listeners.get(eventName).push(fn)
    return () => {
      const arr = listeners.get(eventName)
      if (!arr) return
      const idx = arr.indexOf(fn)
      if (idx >= 0) arr.splice(idx, 1)
    }
  }

  function chainOf(scope) {
    const chain = []
    for (let cur = scope; cur !== undefined; cur = scopeParents.get(cur)) chain.push(cur)
    return chain
  }

  function layerAdmits(scope, name) {
    const set = scopeRestrictions.get(scope)
    if (!set) return true
    for (const filter of set) {
      if ((filter.allow && !filter.allow.has(name)) || (filter.deny && filter.deny.has(name))) {
        return false
      }
    }
    return true
  }

  function visibleToolsFor(scope) {
    const chain = chainOf(scope)
    const out = []
    for (const [name, def] of globalTools) {
      if (chain.every(s => layerAdmits(s, name))) {
        out.push(def)
      }
    }
    return out
  }

  function addScopeRestriction(scope, filter, tag = 'plugin') {
    if (scope === undefined) {
      throw new Error('tools.restrict() requires a scoped context')
    }
    if (filter.allow === undefined && filter.deny === undefined) {
      throw new Error('tools.restrict({}) is a no-op')
    }
    const named = [...(filter.allow ?? []), ...(filter.deny ?? [])]
    if (named.includes('run_code')) {
      throw new Error('tools.restrict() cannot name reserved PTC mode presentation transport "run_code"')
    }
    const unknown = named.filter(n => !globalTools.has(n))
    if (unknown.length > 0) {
      throw new Error(`tools.restrict() names unknown global tools: ${unknown.join(', ')}`)
    }
    const compiled = {
      ...(filter.allow ? { allow: new Set(filter.allow) } : {}),
      ...(filter.deny ? { deny: new Set(filter.deny) } : {}),
    }
    if (!scopeRestrictions.has(scope)) scopeRestrictions.set(scope, new Set())
    scopeRestrictions.get(scope).add(compiled)
    const opId = restrictOps.length + 1
    restrictOps.push({ op: 'restrict', id: opId, scope, tag, filter: { ...filter } })
    toolsChangeCount++
    emit('tools/change')

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      scopeRestrictions.get(scope)?.delete(compiled)
      restrictOps.push({ op: 'dispose', id: opId, scope, tag })
      toolsChangeCount++
      emit('tools/change')
    }
  }

  const tools = {
    register(def) {
      globalTools.set(def.name, def)
      toolsChangeCount++
      emit('tools/change')
      return () => {
        globalTools.delete(def.name)
        toolsChangeCount++
        emit('tools/change')
      }
    },
    getAll: scope => visibleToolsFor(scope),
    get(name, scope) {
      return visibleToolsFor(scope).find(d => d.name === name)
    },
    restrict() {
      throw new Error('tools.restrict() must be called on agent.ctx.tools')
    },
  }

  // 预注册典型校园工具集
  const defaultTools = [
    { name: 'read_file', description: 'Read a file from workspace.' },
    { name: 'write_file', description: 'Write a file to workspace.' },
    { name: 'bash', description: 'Execute a shell command.' },
    { name: 'mail_send', description: 'Send school email.' },
    { name: 'memory_recall', description: 'Recall local memories.' },
    { name: 'job_status', description: 'Inspect background job.' },
    { name: 'send_wechat', description: 'Send WeChat message.' },
    { name: 'literature_search', description: 'Search academic papers on arXiv and DBLP.' },
    { name: 'literature_bibtex', description: 'Fetch BibTeX entries for academic papers.' },
    { name: 'knowledge_studio_search', description: 'Search Knowledge Studio graph.' },
    { name: 'office_document', description: 'Create or edit DOCX Word documents.' },
    { name: 'office_spreadsheet', description: 'Create or edit XLSX Excel spreadsheets.' },
    { name: 'office_presentation', description: 'Create PPTX presentations.' },
    { name: 'office_pdf', description: 'Create, merge, or extract PDF pages.' },
    { name: 'image_generate', description: 'Generate images from prompt.' },
    { name: 'speech_synthesize', description: 'Synthesize speech audio from text.' },
    { name: 'browser', description: 'Control managed web browser to navigate and screenshot.' },
    { name: 'mcp__github__list_issues', description: 'List GitHub issues.' },
    { name: 'mcp__notion__query', description: 'Query Notion database.' },
  ]
  for (const def of options.initialTools ?? defaultTools) {
    globalTools.set(def.name, {
      ...def,
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object', additionalProperties: true }, render: () => [] },
      execute: async () => ({}),
    })
  }

  const providers = options.providers ?? [
    {
      id: 'ustc-llm',
      models: [
        { id: 'deepseek-responses', toolUpdate: 'addition-only' },
        { id: 'deepseek-completions', toolUpdate: undefined },
      ],
    },
  ]

  const llm = {
    listProviders: () => providers.map(p => ({ id: p.id, name: p.id })),
    listModels: async (pid) => {
      const p = providers.find(x => x.id === pid)
      return p ? p.models.map(m => ({ provider: pid, id: m.id, name: m.id })) : []
    },
    resolveModelInfo: async (pid, mid) => {
      const p = providers.find(x => x.id === pid)
      const m = p?.models.find(x => x.id === mid)
      return {
        provider: pid,
        id: mid,
        name: mid,
        ...(m?.toolUpdate !== undefined ? { toolUpdate: m.toolUpdate } : {}),
      }
    },
  }

  const systemPrompt = {
    section(spec) {
      promptSections.push(spec)
      return () => {
        const idx = promptSections.indexOf(spec)
        if (idx >= 0) promptSections.splice(idx, 1)
      }
    },
    render(assembleCtx = {}) {
      return promptSections
        .slice()
        .sort((a, b) => a.order - b.order)
        .map(s => (typeof s.text === 'function' ? s.text(assembleCtx) : s.text))
        .filter(Boolean)
        .join('\n\n')
    },
  }

  const effects = []
  const ctx = {
    tools,
    llm,
    systemPrompt,
    logger: { warn: msg => warnings.push(msg), info: () => {} },
    on,
    emit,
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
    get(serviceName) {
      if (serviceName === 'agentPresets') {
        return { presetForSession: session => presetLookup(session) }
      }
      return undefined
    },
  }

  function createAgent({
    id = 'agent-1',
    model = { provider: 'ustc-llm', model: 'deepseek-responses' },
    header = undefined,
    events = [],
    surfaceNodes = [],
    surfaceGeneration = 0,
    presetScope = undefined,
    presetId = null,
    agentOptions = {},
    restrictOverride = null,
  } = {}) {
    let currentModel = model
    let currentHeader = header
    const session = {
      id,
      header: { id, ...(presetId ? { agentPreset: presetId } : {}) },
      surface: {
        contentGeneration: surfaceGeneration,
        nodes: [...surfaceNodes],
      },
      events: [...events],
      snapshotEvents() { return [...this.events] },
      requestHeader() { return currentHeader },
      setRequestHeader(next) { currentHeader = next },
    }
    const agent = {
      id,
      options: { ...agentOptions, ...(presetId ? { agentPreset: presetId } : {}) },
      session,
      model: {
        current: () => currentModel,
        select: (next) => { currentModel = next },
      },
      ctx: {
        tools: {
          restrict(filter) {
            if (restrictOverride) return restrictOverride(filter)
            return addScopeRestriction(agent, filter, 'tool-search')
          },
        },
      },
    }
    if (presetScope) scopeParents.set(agent, presetScope)
    return agent
  }

  return {
    ctx,
    warnings,
    promptSections,
    restrictOps,
    scopeParentOf: key => scopeParents.get(key),
    addScopeRestriction,
    createAgent,
    setPresetLookup: fn => { presetLookup = fn },
    getToolsChangeCount: () => toolsChangeCount,
    resetToolsChangeCount: () => { toolsChangeCount = 0 },
    visibleNames: agent => visibleToolsFor(agent).map(t => t.name).sort(),
    requestTools: agent => visibleToolsFor(agent).map(d => ({ name: d.name, description: d.description })),
    disposeAll: () => { for (const fn of effects) fn() },
  }
}

test('disabled by default: enabled=false registers nothing and applies no restrictions', async () => {
  const h = createMockHarness()
  const handle = await apply(h.ctx, {}, { scopeParentOf: h.scopeParentOf })
  assert.equal(handle, undefined)
  assert.equal(h.ctx.tools.get('search_tools'), undefined)
  assert.equal(h.promptSections.length, 0)

  const agent = h.createAgent()
  h.ctx.emit('agent/created', { agent })
  assert.equal(h.restrictOps.length, 0)
  assert.ok(h.visibleNames(agent).includes('browser'))
})

test('static systemPrompt is byte-identical before and after search_tools activation and MCP hot-connect', async () => {
  const h = createMockHarness()
  const result = await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })
  // Cordis 4.x safeCollect rejects non-function, non-nullish return values with TypeError("Invalid effect").
  assert.equal(result, undefined)

  assert.equal(h.promptSections.length, 1)
  assert.equal(h.promptSections[0].name, STATIC_CATALOG_SECTION_NAME)
  assert.equal(h.promptSections[0].order, STATIC_CATALOG_SECTION_ORDER)

  const agent = h.createAgent()
  h.ctx.emit('agent/created', { agent })

  const before = h.ctx.systemPrompt.render({ scope: agent, toolSet: { step: 1 } })
  assert.equal(before, STATIC_CATALOG_PROMPT)

  // 激活多个工具
  const searchTool = h.ctx.tools.get('search_tools', agent)
  assert.equal(searchTool.isConcurrencySafe({ query: 'pdf' }), false)
  const res = await searchTool.execute({ query: 'office pdf word', category: 'office' }, { agent })
  assert.ok(res.activated.some(t => t.name === 'office_pdf'))
  assert.deepEqual(
    searchTool.output.presentationMeta({ query: 'office pdf word' }, res),
    { activatedTools: res.activated.map(t => t.name) },
  )

  // 热接入外部 MCP 工具
  h.ctx.tools.register({
    name: 'mcp__linear__list_tasks',
    description: 'List Linear tasks.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: () => [] },
    execute: async () => ({}),
  })

  // 新接入的 MCP 工具立刻被隐藏（不泄漏进当步）
  assert.equal(h.ctx.tools.get('mcp__linear__list_tasks', agent), undefined)

  // 激活后与热接入后 systemPrompt 字节完全一致，且与 toolSet 无关
  const after = h.ctx.systemPrompt.render({ scope: agent, toolSet: { step: 2, tools: ['office_pdf'] } })
  assert.equal(after, before)
  assert.equal(Buffer.compare(Buffer.from(after, 'utf8'), Buffer.from(before, 'utf8')), 0)
})

test('scopeParentOf enforces Preset restrictions with 0 tools/change in Stage 1 and Stage 2 filters same-layer denies', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  // Preset 禁止 browser 与 mcp__notion__query
  const presetScope = { kind: 'preset', id: 'restricted-preset' }
  h.addScopeRestriction(presetScope, { deny: ['browser', 'mcp__notion__query'] }, 'preset')

  const agent = h.createAgent({ presetScope })
  h.ctx.emit('agent/created', { agent })

  // 同层其他插件在 agent.ctx 上禁止 office_presentation
  h.addScopeRestriction(agent, { deny: ['office_presentation'] }, 'sibling-plugin')

  const searchTool = h.ctx.tools.get('search_tools', agent)

  // 1. 搜索被 Preset 禁止的 browser：Stage 1 过滤掉，0 tools/change，0 激活
  h.resetToolsChangeCount()
  const browserRes = await searchTool.execute({ query: 'browser 浏览器' }, { agent })
  assert.deepEqual(browserRes.activated, [])
  assert.equal(h.getToolsChangeCount(), 0, 'Stage 1 miss must emit 0 tools/change')
  assert.equal(h.ctx.tools.get('browser', agent), undefined)

  // 2. 搜索 office：Stage 2 复验过滤掉被同层插件禁止的 office_presentation，仅保留真正可见的 office 工具
  const officeRes = await searchTool.execute({ query: '*', category: 'office' }, { agent })
  const activatedNames = officeRes.activated.map(t => t.name).sort()
  assert.deepEqual(activatedNames, ['office_document', 'office_pdf', 'office_spreadsheet'])
  assert.equal(activatedNames.includes('office_presentation'), false)
  assert.equal(h.ctx.tools.get('office_presentation', agent), undefined)
  assert.ok(h.ctx.tools.get('office_pdf', agent))

  // 3. Preset 屏蔽 search_tools 本身时直接旁路，不施加任何延迟限制
  const noSearchPreset = { kind: 'preset', id: 'minimal' }
  h.addScopeRestriction(noSearchPreset, { allow: ['read_file', 'office_pdf'] }, 'preset')
  const agentNoSearch = h.createAgent({ id: 'agent-no-search', presetScope: noSearchPreset })
  const opsBefore = h.restrictOps.length
  h.ctx.emit('agent/created', { agent: agentNoSearch })
  assert.equal(h.restrictOps.length, opsBefore, 'must not restrict when Preset hides search_tools')
  assert.deepEqual(h.visibleNames(agentNoSearch), ['office_pdf', 'read_file'])
})

test('reentrancy lock prevents infinite loop, installs new restrict before disposing old, and never calls restrict({})', async () => {
  const h = createMockHarness({
    initialTools: [
      { name: 'read_file', description: 'Read file.' },
      { name: 'office_pdf', description: 'PDF operations.' },
      { name: 'browser', description: 'Browser automation.' },
    ],
  })
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  const agent = h.createAgent()
  h.ctx.emit('agent/created', { agent })

  // 初始安装了 1 条 restrict（deny: ['browser', 'office_pdf']），且没有递归调用
  assert.equal(h.restrictOps.length, 1)
  assert.equal(h.restrictOps[0].op, 'restrict')
  assert.deepEqual(h.restrictOps[0].filter.deny, ['browser', 'office_pdf'])

  // 激活 office_pdf：必须先安装新 restrict({ deny: ['browser'] })，再 dispose 旧 restrict #1
  const searchTool = h.ctx.tools.get('search_tools', agent)
  const r1 = await searchTool.execute({ query: 'pdf' }, { agent })
  assert.deepEqual(r1.activated.map(t => t.name), ['office_pdf'])
  assert.equal(h.restrictOps.length, 3)
  assert.equal(h.restrictOps[1].op, 'restrict')
  assert.deepEqual(h.restrictOps[1].filter.deny, ['browser'])
  assert.equal(h.restrictOps[2].op, 'dispose')
  assert.equal(h.restrictOps[2].id, 1)

  // 再次触发无关 tools/change（deny 集合未变）：no-op
  const opsBefore = h.restrictOps.length
  h.ctx.emit('tools/change')
  assert.equal(h.restrictOps.length, opsBefore)

  // 激活最后一个延迟工具 browser（nextDeny 变空）：只 dispose 旧 restrict #2，绝不调 restrict({})
  const r2 = await searchTool.execute({ query: 'browser' }, { agent })
  assert.deepEqual(r2.activated.map(t => t.name), ['browser'])
  assert.equal(h.restrictOps.length, opsBefore + 1)
  assert.equal(h.restrictOps[opsBefore].op, 'dispose')
  assert.equal(h.restrictOps[opsBefore].id, 2)
  assert.ok(h.ctx.tools.get('browser', agent))
  assert.ok(h.ctx.tools.get('office_pdf', agent))
})

test('legacy session resume guarantees 0 tool-removal and hides search_tools', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  // 1. 老会话：requestHeader().tools 不含 search_tools，含全量工具
  const legacyHeaderTools = [
    { name: 'read_file' }, { name: 'write_file' }, { name: 'office_pdf' }, { name: 'browser' }, { name: 'literature_search' },
  ]
  const legacyAgent = h.createAgent({
    id: 'legacy-1',
    header: { tools: legacyHeaderTools },
  })
  h.ctx.emit('agent/created', { agent: legacyAgent })

  // search_tools 必须被隐藏，所有原工具保持可见（0 tool-removal），systemPrompt 不注入延迟提示
  assert.equal(h.ctx.tools.get('search_tools', legacyAgent), undefined)
  for (const t of legacyHeaderTools) {
    assert.ok(h.ctx.tools.get(t.name, legacyAgent), `legacy tool ${t.name} must stay visible`)
  }
  assert.equal(h.ctx.systemPrompt.render({ scope: legacyAgent }), '')

  // 2. 恢复的延迟会话：requestHeader().tools 含 search_tools 与先前激活的 office_pdf
  const resumedDeferred = h.createAgent({
    id: 'deferred-resume-1',
    header: {
      tools: [
        { name: 'read_file' },
        { name: 'search_tools' },
        { name: 'office_pdf' },
      ],
    },
  })
  h.ctx.emit('agent/created', { agent: resumedDeferred })
  assert.ok(h.ctx.tools.get('search_tools', resumedDeferred))
  assert.ok(h.ctx.tools.get('office_pdf', resumedDeferred), 'previously activated tool stays visible (0 tool-removal)')
  assert.equal(h.ctx.tools.get('browser', resumedDeferred), undefined, 'unactivated deferred tool stays hidden')
  assert.equal(h.ctx.systemPrompt.render({ scope: resumedDeferred }), STATIC_CATALOG_PROMPT)
})

test('/btw and fork children match parent tool set and systemPrompt 100%', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  // Case A: 从延迟父会话（已激活 office_pdf 与 mcp__github__list_issues）派生的 /btw
  const deferredParentHeader = {
    tools: [
      { name: 'read_file' },
      { name: 'write_file' },
      { name: 'search_tools' },
      { name: 'office_pdf' },
      { name: 'mcp__github__list_issues' },
    ],
  }
  const btwFromDeferred = h.createAgent({
    id: 'btw-deferred',
    header: deferredParentHeader,
  })
  h.ctx.emit('agent/created', { agent: btwFromDeferred })

  assert.ok(h.ctx.tools.get('search_tools', btwFromDeferred))
  assert.ok(h.ctx.tools.get('office_pdf', btwFromDeferred))
  assert.ok(h.ctx.tools.get('mcp__github__list_issues', btwFromDeferred))
  assert.equal(h.ctx.tools.get('browser', btwFromDeferred), undefined)
  assert.equal(h.ctx.tools.get('office_spreadsheet', btwFromDeferred), undefined)
  assert.equal(h.ctx.systemPrompt.render({ scope: btwFromDeferred }), STATIC_CATALOG_PROMPT)

  // Case B: 从老会话 / Completions 父会话派生的 /btw（header.tools 不含 search_tools）
  const legacyParentHeader = {
    tools: [
      { name: 'read_file' },
      { name: 'browser' },
      { name: 'office_pdf' },
    ],
  }
  const btwFromLegacy = h.createAgent({
    id: 'btw-legacy',
    header: legacyParentHeader,
  })
  h.ctx.emit('agent/created', { agent: btwFromLegacy })

  assert.equal(h.ctx.tools.get('search_tools', btwFromLegacy), undefined)
  assert.ok(h.ctx.tools.get('browser', btwFromLegacy))
  assert.ok(h.ctx.tools.get('office_pdf', btwFromLegacy))
  assert.equal(h.ctx.systemPrompt.render({ scope: btwFromLegacy }), '')
})

test('dsh-rewind surfaceOp: replace recomputes activatedSet from surviving surface nodes', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  const agent = h.createAgent({
    id: 'rewind-agent',
    surfaceGeneration: 1,
    surfaceNodes: [2, 3],
    events: [
      { seq: 1, type: 'request/header', data: { reason: 'initial', header: { tools: [{ name: 'read_file' }, { name: 'search_tools' }] } } },
      { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'turn 1' }] } },
      { seq: 3, type: 'assistant/message', data: {} },
    ],
  })
  h.ctx.emit('agent/created', { agent })

  const searchTool = h.ctx.tools.get('search_tools', agent)

  // Turn 1 激活 office_pdf（写入存活 tool/result + developer/message）
  await searchTool.execute({ query: 'office_pdf' }, { agent })
  agent.session.events.push(
    { seq: 4, type: 'tool/result', data: { name: 'search_tools', meta: { activatedTools: ['office_pdf'] } } },
    { seq: 5, type: 'request/header', data: { reason: 'change', header: { tools: [{ name: 'read_file' }, { name: 'search_tools' }, { name: 'office_pdf' }] } } },
    { seq: 6, type: 'developer/message', data: { message: { content: [{ type: 'tool-addition', toolName: 'office_pdf' }] } } },
  )
  agent.session.surface.nodes.push(4, 6)

  // Turn 2 激活 browser 与 literature_search
  await searchTool.execute({ query: 'browser' }, { agent })
  await searchTool.execute({ query: 'literature_search' }, { agent })
  agent.session.events.push(
    { seq: 7, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'turn 2' }] } },
    { seq: 8, type: 'tool/result', data: { name: 'search_tools', meta: { activatedTools: ['browser'] } } },
    { seq: 9, type: 'developer/message', data: { message: { content: [{ type: 'tool-addition', toolName: 'literature_search' }] } } },
  )
  agent.session.surface.nodes.push(7, 8, 9)

  assert.ok(h.ctx.tools.get('office_pdf', agent))
  assert.ok(h.ctx.tools.get('browser', agent))
  assert.ok(h.ctx.tools.get('literature_search', agent))

  // 模拟 dsh-rewind（surfaceOp: { op: 'replace', startSeq: 7, endSeq: 9 }）：
  // 撤回 Turn 2，surface.nodes 只保留 [2, 3, 4, 6, 10]，contentGeneration 递增为 2
  const rewindMarkerEvent = {
    seq: 10,
    type: 'user/message',
    surfaceOp: { op: 'replace', startSeq: 7, endSeq: 9 },
    data: { source: { kind: 'dsh-rewind' }, content: [{ type: 'text', text: '(empty message)' }] },
  }
  agent.session.events.push(rewindMarkerEvent)
  agent.session.surface.nodes = [2, 3, 4, 6, 10]
  agent.session.surface.contentGeneration = 2
  h.ctx.emit('session/event', agent.session, rewindMarkerEvent)

  // Turn 1 存活的 office_pdf 保留，Turn 2 被撤回的 browser 与 literature_search 重新隐藏！
  assert.ok(h.ctx.tools.get('office_pdf', agent), 'surviving tool must remain active')
  assert.equal(h.ctx.tools.get('browser', agent), undefined, 'rewound tool must be re-deferred')
  assert.equal(h.ctx.tools.get('literature_search', agent), undefined, 'rewound developer/message tool must be re-deferred')

  // 进一步全量回退到 Turn 1 之前（compaction / 全撤回）：仅剩 marker seq 11
  const rewindAllEvent = {
    seq: 11,
    type: 'user/message',
    surfaceOp: { op: 'replace', startSeq: 2, endSeq: 10 },
    data: { source: { kind: 'dsh-rewind' }, content: [{ type: 'text', text: '(empty message)' }] },
  }
  agent.session.events.push(rewindAllEvent)
  agent.session.surface.nodes = [11]
  agent.session.surface.contentGeneration = 3
  h.ctx.emit('session/event', agent.session, rewindAllEvent)

  assert.equal(h.ctx.tools.get('office_pdf', agent), undefined, 'all rewound tools must be re-deferred')
})

test('PTC (run_code) mode is completely bypassed', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  // 1. presetId === 'ptc'
  const ptcByPreset = h.createAgent({ id: 'ptc-1', presetId: 'ptc' })
  h.ctx.emit('agent/created', { agent: ptcByPreset })
  assert.equal(h.restrictOps.length, 0)
  assert.ok(h.ctx.tools.get('browser', ptcByPreset))
  assert.equal(h.ctx.systemPrompt.render({ scope: ptcByPreset }), '')

  // 2. header.tools 包含 run_code
  const ptcByHeader = h.createAgent({
    id: 'ptc-2',
    header: { tools: [{ name: 'run_code' }] },
  })
  h.ctx.emit('agent/created', { agent: ptcByHeader })
  assert.equal(h.restrictOps.length, 0)

  // 3. agent.options.mode === 'ptc'
  const ptcByOpt = h.createAgent({
    id: 'ptc-3',
    agentOptions: { mode: 'ptc' },
  })
  h.ctx.emit('agent/created', { agent: ptcByOpt })
  assert.equal(h.restrictOps.length, 0)
})

test('bidirectional model switching maintains session-level stickiness', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true, requireAdditionOnly: true }, { scopeParentOf: h.scopeParentOf })

  // 方向 1：Responses (addition-only) 首轮 -> 中途切到 Completions (undefined)
  const respAgent = h.createAgent({
    id: 'resp-to-comp',
    model: { provider: 'ustc-llm', model: 'deepseek-responses' },
  })
  h.ctx.emit('agent/created', { agent: respAgent })
  assert.ok(h.ctx.tools.get('search_tools', respAgent))
  assert.equal(h.ctx.tools.get('browser', respAgent), undefined)

  const searchTool = h.ctx.tools.get('search_tools', respAgent)
  await searchTool.execute({ query: 'office_pdf' }, { agent: respAgent })
  assert.ok(h.ctx.tools.get('office_pdf', respAgent))

  // 中途切换模型到 Completions，甚至触发 llm/adapters-updated 与 tools/change
  respAgent.model.select({ provider: 'ustc-llm', model: 'deepseek-completions' })
  h.ctx.emit('llm/adapters-updated')
  h.ctx.emit('tools/change')

  // 会话级粘性：仍处于延迟模式，office_pdf 与 search_tools 保留，browser 仍隐藏
  assert.ok(h.ctx.tools.get('search_tools', respAgent))
  assert.ok(h.ctx.tools.get('office_pdf', respAgent))
  assert.equal(h.ctx.tools.get('browser', respAgent), undefined)
  assert.equal(h.ctx.systemPrompt.render({ scope: respAgent }), STATIC_CATALOG_PROMPT)

  // 方向 2：Completions (undefined) 首轮 -> 中途切到 Responses (addition-only)
  const compAgent = h.createAgent({
    id: 'comp-to-resp',
    model: { provider: 'ustc-llm', model: 'deepseek-completions' },
  })
  h.ctx.emit('agent/created', { agent: compAgent })
  assert.equal(h.ctx.tools.get('search_tools', compAgent), undefined, 'Completions hides search_tools')
  assert.ok(h.ctx.tools.get('browser', compAgent), 'Completions keeps all deferred tools visible')
  assert.equal(h.ctx.systemPrompt.render({ scope: compAgent }), '')

  // 中途切到 Responses
  compAgent.model.select({ provider: 'ustc-llm', model: 'deepseek-responses' })
  h.ctx.emit('llm/adapters-updated')
  h.ctx.emit('tools/change')

  // 粘性：不会突然打开延迟模式或注入 search_tools，保证 0 tool-removal
  assert.equal(h.ctx.tools.get('search_tools', compAgent), undefined)
  assert.ok(h.ctx.tools.get('browser', compAgent))
  assert.equal(h.ctx.systemPrompt.render({ scope: compAgent }), '')
})

test('requireAdditionOnly=false allows deferred mode on non-addition-only models and research preset pre-enables literature', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true, requireAdditionOnly: false }, { scopeParentOf: h.scopeParentOf })

  const agent = h.createAgent({
    id: 'research-comp',
    model: { provider: 'ustc-llm', model: 'deepseek-completions' },
    presetId: 'tw-research',
  })
  h.ctx.emit('agent/created', { agent })

  assert.ok(h.ctx.tools.get('search_tools', agent))
  assert.ok(h.ctx.tools.get('literature_search', agent), 'tw-research pre-enables literature_*')
  assert.ok(h.ctx.tools.get('literature_bibtex', agent))
  assert.equal(h.ctx.tools.get('browser', agent), undefined)
  assert.equal(h.ctx.tools.get('office_pdf', agent), undefined)
})

test('error boundary catches unexpected failures in agent/created and never crashes session creation', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  // 1. agent.ctx.tools.restrict 抛错
  const brokenRestrictAgent = h.createAgent({
    id: 'broken-restrict',
    restrictOverride: () => { throw new Error('boom restrict') },
  })
  assert.doesNotThrow(() => h.ctx.emit('agent/created', { agent: brokenRestrictAgent }))

  // 2. session.requestHeader 抛错
  const brokenHeaderAgent = h.createAgent({ id: 'broken-header' })
  brokenHeaderAgent.session.requestHeader = () => { throw new Error('boom header') }
  assert.doesNotThrow(() => h.ctx.emit('agent/created', { agent: brokenHeaderAgent }))

  // 3. agent.model.current 抛错
  const brokenModelAgent = h.createAgent({ id: 'broken-model' })
  brokenModelAgent.model.current = () => { throw new Error('boom model') }
  assert.doesNotThrow(() => h.ctx.emit('agent/created', { agent: brokenModelAgent }))

  assert.ok(h.warnings.length >= 3, 'all caught errors must be logged via ctx.logger.warn')
})

test('agent/disposed and MCP tool unregister clean up restrictions cleanly', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  const unregisterDynamic = h.ctx.tools.register({
    name: 'mcp__temp__ping',
    description: 'Temporary MCP ping tool.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: () => [] },
    execute: async () => ({}),
  })

  const agent = h.createAgent({ id: 'dispose-test' })
  h.ctx.emit('agent/created', { agent })
  assert.equal(h.ctx.tools.get('mcp__temp__ping', agent), undefined)

  // MCP 断开卸载：tools/change 自动从 deny 集合移除已卸载工具，不抛 unknown global tool
  assert.doesNotThrow(() => unregisterDynamic())
  assert.equal(h.warnings.length, 0)

  // 会话销毁时释放 restrict
  const opsBefore = h.restrictOps.length
  h.ctx.emit('agent/disposed', { agent })
  assert.equal(h.restrictOps.length, opsBefore + 1)
  assert.equal(h.restrictOps[opsBefore].op, 'dispose')

  h.disposeAll()
})

test('search_tools presenters, render, alreadyActive, and blank-session preset switch', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })

  let activePreset = 'ustc-standard'
  h.setPresetLookup(() => activePreset)

  const agent = h.createAgent({ id: 'preset-switch-agent' })
  h.ctx.emit('agent/created', { agent })
  assert.equal(h.ctx.tools.get('literature_search', agent), undefined)

  // 空白会话（无 requestHeader）切到 ustc-research：literature_* 立刻变为预置常驻
  activePreset = 'ustc-research'
  h.ctx.emit('agent-preset/selected', { agent })
  assert.ok(h.ctx.tools.get('literature_search', agent))
  assert.equal(h.ctx.tools.get('office_pdf', agent), undefined)

  const searchTool = h.ctx.tools.get('search_tools', agent)
  assert.deepEqual(searchTool.presentCall({ query: 'pdf', category: 'office' }), {
    card: 'generic',
    title: 'Search tools · office',
    kind: 'read',
    rawInput: 'pdf',
  })

  // 首次激活 office_pdf
  const first = await searchTool.execute({ query: 'office_pdf', category: 'office' }, { agent })
  assert.deepEqual(first.activated.map(t => t.name), ['office_pdf'])
  assert.deepEqual(first.alreadyActive, [])
  const rendered = searchTool.output.render({ query: 'office_pdf', category: 'office' }, first)
  assert.equal(rendered[0].type, 'text')
  assert.ok(rendered[0].text.includes('office_pdf'))
  const meta = searchTool.output.presentationMeta({ query: 'office_pdf' }, first)
  assert.deepEqual(meta, { activatedTools: ['office_pdf'] })
  assert.deepEqual(searchTool.presentResult({ query: 'office_pdf' }, { isError: false, content: rendered, meta }), {
    card: 'generic',
    title: 'Activated 1 tool',
  })
  assert.equal(searchTool.presentResult({ query: 'office_pdf' }, { isError: true, content: [] }), undefined)

  // 重复搜索已激活工具：不重复激活，在 alreadyActive 中提示
  const second = await searchTool.execute({ query: 'office_pdf', category: 'office' }, { agent })
  assert.deepEqual(second.activated, [])
  assert.deepEqual(second.alreadyActive, ['office_pdf'])
  assert.deepEqual(
    searchTool.presentResult({ query: 'office_pdf' }, { isError: false, content: [], meta: { activatedTools: [] } }),
    { card: 'generic', title: 'No new tools activated' },
  )
})

test('blank session re-evaluates on pre-first-turn model/selection and stays sticky after request/header', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true, requireAdditionOnly: true }, { scopeParentOf: h.scopeParentOf })

  // 1. 空白会话以 Completions 模型创建 -> 初始走 bypass-hide-search
  const agent = h.createAgent({
    id: 'pre-first-turn-switch',
    model: { provider: 'ustc-llm', model: 'deepseek-completions' },
  })
  h.ctx.emit('agent/created', { agent })
  assert.equal(h.ctx.tools.get('search_tools', agent), undefined)
  assert.ok(h.ctx.tools.get('browser', agent))
  assert.equal(h.ctx.systemPrompt.render({ scope: agent }), '')

  // 2. 首轮前切到 Responses 模型（即使 event 先于 projection 到达，也应凭 event.data 立即切入 deferred）
  const opsBefore = h.restrictOps.length
  const responsesModel = { provider: 'ustc-llm', model: 'deepseek-responses' }
  h.ctx.emit('session/event', agent.session, { type: 'model/selection', data: responsesModel })
  agent.model.select(responsesModel)

  assert.ok(h.ctx.tools.get('search_tools', agent))
  assert.equal(h.ctx.tools.get('browser', agent), undefined)
  assert.equal(h.ctx.systemPrompt.render({ scope: agent }), STATIC_CATALOG_PROMPT)
  // 原子替换：先装新 restrict 再 dispose 旧 restrict
  const switchOps = h.restrictOps.slice(opsBefore)
  assert.equal(switchOps.length, 2)
  assert.equal(switchOps[0].op, 'restrict')
  assert.equal(switchOps[1].op, 'dispose')

  // 3. 重复选择相同模型应为 no-op，不产生多余 restrict
  const opsAfterDeferred = h.restrictOps.length
  h.ctx.emit('session/event', agent.session, { type: 'model/selection', data: responsesModel })
  assert.equal(h.restrictOps.length, opsAfterDeferred)

  // 4. 首轮前再切回 Completions 模型 -> 安全回退 bypass-hide-search
  const completionsModel = { provider: 'ustc-llm', model: 'deepseek-completions' }
  agent.model.select(completionsModel)
  h.ctx.emit('session/event', agent.session, { type: 'model/selection', data: completionsModel })
  assert.equal(h.ctx.tools.get('search_tools', agent), undefined)
  assert.ok(h.ctx.tools.get('browser', agent))
  assert.equal(h.ctx.systemPrompt.render({ scope: agent }), '')

  // 5. 切回 Responses 并模拟已发出首轮（写入 requestHeader）
  agent.model.select(responsesModel)
  h.ctx.emit('session/event', agent.session, { type: 'model/selection', data: responsesModel })
  assert.ok(h.ctx.tools.get('search_tools', agent))
  assert.equal(h.ctx.tools.get('browser', agent), undefined)

  agent.session.setRequestHeader({ tools: h.requestTools(agent) })
  const opsAfterHeader = h.restrictOps.length

  // 6. 首轮之后切到 Completions：必须严格保持会话粘性，不改变模式和工具可见性
  agent.model.select(completionsModel)
  h.ctx.emit('session/event', agent.session, { type: 'model/selection', data: completionsModel })
  assert.equal(h.restrictOps.length, opsAfterHeader)
  assert.ok(h.ctx.tools.get('search_tools', agent))
  assert.equal(h.ctx.tools.get('browser', agent), undefined)
  assert.equal(h.ctx.systemPrompt.render({ scope: agent }), STATIC_CATALOG_PROMPT)
})

test('blank session respects parent Preset and sibling search_tools blocks on model/selection', async () => {
  const h = createMockHarness()
  await apply(h.ctx, { enabled: true, requireAdditionOnly: true }, { scopeParentOf: h.scopeParentOf })

  // A. 父级 Preset 屏蔽 search_tools：切到 Responses 仍保持 bypass，不隐藏业务工具
  const presetScope = { kind: 'preset', id: 'no-search' }
  h.addScopeRestriction(presetScope, { deny: ['search_tools'] }, 'preset')
  const presetBlockedAgent = h.createAgent({
    id: 'preset-blocked',
    model: { provider: 'ustc-llm', model: 'deepseek-completions' },
    presetScope,
  })
  h.ctx.emit('agent/created', { agent: presetBlockedAgent })
  h.ctx.emit('session/event', presetBlockedAgent.session, {
    type: 'model/selection',
    data: { provider: 'ustc-llm', model: 'deepseek-responses' },
  })
  assert.equal(h.ctx.tools.get('search_tools', presetBlockedAgent), undefined)
  assert.ok(h.ctx.tools.get('browser', presetBlockedAgent))
  assert.equal(h.ctx.systemPrompt.render({ scope: presetBlockedAgent }), '')

  // B. 同层其他插件在 agent/created 后屏蔽了 search_tools：从 bypass-hide-search 切到 Responses 时复验退回 bypass
  const siblingBlockedAgent = h.createAgent({
    id: 'sibling-blocked',
    model: { provider: 'ustc-llm', model: 'deepseek-completions' },
  })
  h.ctx.emit('agent/created', { agent: siblingBlockedAgent })
  h.addScopeRestriction(siblingBlockedAgent, { deny: ['search_tools'] }, 'sibling')
  h.ctx.emit('session/event', siblingBlockedAgent.session, {
    type: 'model/selection',
    data: { provider: 'ustc-llm', model: 'deepseek-responses' },
  })
  assert.equal(h.ctx.tools.get('search_tools', siblingBlockedAgent), undefined)
  assert.ok(h.ctx.tools.get('browser', siblingBlockedAgent))
  assert.equal(h.ctx.systemPrompt.render({ scope: siblingBlockedAgent }), '')
})

test('llm/adapters-updated re-evaluates blank sessions created before bootstrap/login finishes', async () => {
  const providers = []
  const h = createMockHarness({ providers })
  await apply(h.ctx, { enabled: true, requireAdditionOnly: true }, { scopeParentOf: h.scopeParentOf })

  // 1. 登录后下发模型前先创建两个会话：一个空白会话，一个已发出首轮的会话
  const blankAgent = h.createAgent({
    id: 'blank-before-login',
    model: { provider: 'ustc-llm', model: 'deepseek-responses' },
  })
  h.ctx.emit('agent/created', { agent: blankAgent })
  assert.equal(h.ctx.tools.get('search_tools', blankAgent), undefined)
  assert.ok(h.ctx.tools.get('browser', blankAgent))
  assert.equal(h.ctx.systemPrompt.render({ scope: blankAgent }), '')

  const startedAgent = h.createAgent({
    id: 'started-before-login',
    model: { provider: 'ustc-llm', model: 'deepseek-responses' },
  })
  h.ctx.emit('agent/created', { agent: startedAgent })
  startedAgent.session.setRequestHeader({ tools: h.requestTools(startedAgent) })

  // 2. 模拟 tokenworks-bootstrap 登录完成后应用模型配置并触发 llm/adapters-updated
  providers.push({
    id: 'ustc-llm',
    models: [
      { id: 'deepseek-responses', toolUpdate: 'addition-only' },
      { id: 'deepseek-completions', toolUpdate: undefined },
    ],
  })
  h.ctx.emit('llm/adapters-updated')
  await new Promise(resolve => setTimeout(resolve, 20))

  // 空白会话自动升级为 deferred 模式
  assert.ok(h.ctx.tools.get('search_tools', blankAgent))
  assert.equal(h.ctx.tools.get('browser', blankAgent), undefined)
  assert.equal(h.ctx.systemPrompt.render({ scope: blankAgent }), STATIC_CATALOG_PROMPT)

  // 已发出首轮的会话保持粘性不变
  assert.equal(h.ctx.tools.get('search_tools', startedAgent), undefined)
  assert.ok(h.ctx.tools.get('browser', startedAgent))
  assert.equal(h.ctx.systemPrompt.render({ scope: startedAgent }), '')

  // 3. 插件卸载后挂起的异步刷新不再触碰已清理状态
  const opsBeforeDispose = h.restrictOps.length
  h.disposeAll()
  const opsAfterDispose = h.restrictOps.length
  assert.ok(opsAfterDispose > opsBeforeDispose)
  h.ctx.emit('llm/adapters-updated')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(h.restrictOps.length, opsAfterDispose)
})

test('host without getAll(): plugin stays off with one warning instead of searching an empty set', async () => {
  const h = createMockHarness()
  const warnings = []
  const tools = { ...h.ctx.tools }
  delete tools.getAll
  let registered = 0
  tools.register = () => { registered++; return () => {} }
  const ctx = { ...h.ctx, tools, logger: { ...h.ctx.logger, warn: message => warnings.push(String(message)) } }
  await apply(ctx, { enabled: true }, { scopeParentOf: h.scopeParentOf })
  assert.equal(registered, 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /cannot list visible tools/)
})
