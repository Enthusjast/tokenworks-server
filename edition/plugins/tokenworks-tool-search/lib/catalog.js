// 工具分组策略、静态系统提示词与工具命名分类规则。
//
// 所有工具名均经本仓插件源码核实：
// - literature: literature_search / literature_bibtex / literature_fulltext（dsh-literature）
// - knowledge_studio: knowledge_studio_*（dsh-knowledge-studio/lib/tools.js）
// - office: office_document / office_spreadsheet / office_presentation / office_pdf（artifact-services/lib/office-tools.js）
// - media: image_providers / image_generate / image_edit / speech_voices / speech_synthesize /
//          media_render / video_project / speech_transcription_providers / speech_transcribe
//          （artifact-services/lib/image-tools.js, media-tools.js, transcription-tools.js）
// - browser: browser（dsh-tool-browser/lib/index.js）
// - mcp: 外部 MCP 工具（前缀 mcp__，逻辑分类 mcp:<server>）

export const SEARCH_TOOL_NAME = 'search_tools'
export const RUN_CODE_NAME = 'run_code'

/** 科研模式预设 ID（规范 ID 与历史别名）：文献类工具预置常驻。 */
export const RESEARCH_PRESET_IDS = Object.freeze(new Set(['ustc-research', 'tw-research']))

/** 首期常驻组的受保护工具前缀与精确名称（带强提示词或后台依赖）。 */
export const ALWAYS_ON_PREFIXES = Object.freeze(['mail_', 'memory_', 'job_'])
export const ALWAYS_ON_EXACT = Object.freeze(new Set([
  SEARCH_TOOL_NAME,
  RUN_CODE_NAME,
  'send_wechat',
]))

/** 首期延迟组：零全局 systemPrompt.section 耦合的扩展工具。 */
export const OFFICE_TOOL_NAMES = Object.freeze(new Set([
  'office_document',
  'office_spreadsheet',
  'office_presentation',
  'office_pdf',
]))

export const MEDIA_TOOL_NAMES = Object.freeze(new Set([
  'image_providers',
  'image_generate',
  'image_edit',
  'speech_voices',
  'speech_synthesize',
  'media_render',
  'video_project',
  'speech_transcription_providers',
  'speech_transcribe',
]))

export const BROWSER_TOOL_NAMES = Object.freeze(new Set([
  'browser',
]))

/** 静态系统提示词引导段（字节恒定，绝不随 MCP 列表、已激活工具或 toolSet 变化）。 */
export const STATIC_CATALOG_SECTION_NAME = 'tokenworks-tool-search:catalog'
export const STATIC_CATALOG_SECTION_ORDER = 178
export const STATIC_CATALOG_PROMPT = [
  'Specialized extension tools are loaded on demand to keep context compact.',
  'Available deferred categories: literature (academic search, BibTeX, full text), knowledge_studio (Studio workspace & artifacts), office (Word/DOCX, Excel/XLSX, PowerPoint/PPTX, PDF), media (image generation/editing, speech synthesis/transcription, video/media rendering), browser (managed web browser), and mcp (connected external MCP server tools, filterable as mcp or mcp:<server>).',
  'When a task needs a specialized or MCP tool that is not currently declared, call search_tools with relevant keywords (and optional category) to discover and activate matching tools; activated tools become directly callable on the next step.',
].join('\n')

/** 分组与工具级中英文检索同义词标签，提高中文/英文自然语言召回率。 */
export const CATEGORY_KEYWORDS = Object.freeze({
  literature: ['literature', 'paper', 'papers', 'academic', 'scholar', 'arxiv', 'dblp', 'bibtex', 'citation', 'doi', 'fulltext', '文献', '论文', '学术', '引用', '检索', '全文', '期刊'],
  knowledge_studio: ['knowledge', 'studio', 'artifact', 'graph', 'note', 'workspace', 'neighbor', '知识库', '知识工作台', '工作室', '图谱', '笔记', '产物'],
  office: ['office', 'document', 'docx', 'doc', 'word', 'spreadsheet', 'xlsx', 'xls', 'excel', 'presentation', 'pptx', 'ppt', 'slides', 'pdf', 'libreoffice', '文档', '表格', '演示', '幻灯片', '办公', '转换', '合并'],
  media: ['media', 'image', 'picture', 'photo', 'draw', 'paint', 'edit', 'speech', 'tts', 'voice', 'audio', 'transcribe', 'transcription', 'asr', 'video', 'render', '图片', '图像', '生图', '画图', '绘图', '修图', '语音', '朗读', '配音', '合成', '转写', '转文字', '音频', '视频', '渲染', '媒体'],
  browser: ['browser', 'web', 'webpage', 'page', 'navigate', 'click', 'screenshot', 'playwright', 'tab', '浏览器', '网页', '访问', '点击', '截图', '打开网页'],
  mcp: ['mcp', 'server', 'external', 'integration', 'plugin', '外部', '服务'],
  custom: ['custom', 'extension', 'tool', '自定义', '扩展'],
})

export const TOOL_KEYWORDS = Object.freeze({
  literature_search: ['search', 'query', 'paper', 'arxiv', 'dblp', '搜论文', '查文献'],
  literature_bibtex: ['bibtex', 'bib', 'cite', 'citation', '参考文献', '引用格式'],
  literature_fulltext: ['fulltext', 'pdf', 'read', 'download', '全文', '下载论文'],
  office_document: ['word', 'docx', 'doc', 'document', '文字文档'],
  office_spreadsheet: ['excel', 'xlsx', 'xls', 'sheet', 'spreadsheet', 'formula', '电子表格', '表格'],
  office_presentation: ['ppt', 'pptx', 'powerpoint', 'slides', 'deck', '演示文稿', '幻灯片'],
  office_pdf: ['pdf', 'merge', 'extract', 'split', '合并pdf', '提取页面'],
  image_providers: ['image', 'provider', 'model', '画图模型', '生图服务'],
  image_generate: ['generate', 'create', 'draw', 'paint', 'image', '生图', '画图', '生成图片'],
  image_edit: ['edit', 'inpaint', 'modify', 'image', '改图', '修图', '编辑图片'],
  speech_voices: ['voice', 'voices', 'speaker', '音色', '声音列表'],
  speech_synthesize: ['tts', 'speak', 'synthesize', 'audio', '语音合成', '朗读', '文字转语音'],
  speech_transcription_providers: ['asr', 'stt', 'transcription', 'provider', '语音识别服务'],
  speech_transcribe: ['transcribe', 'stt', 'asr', 'speech', 'audio', '语音转文字', '音频转写'],
  media_render: ['render', 'media', 'remotion', 'video', '视频渲染', '媒体渲染'],
  video_project: ['video', 'timeline', 'project', '视频项目', '剪辑'],
  browser: ['browser', 'navigate', 'click', 'type', 'screenshot', 'tabs', '浏览器', '打开网页', '网页操作', '截图'],
})

/** 类别别名归一化（支持常见中文/简写类别名）。 */
const CATEGORY_ALIASES = Object.freeze({
  literature: 'literature',
  lit: 'literature',
  paper: 'literature',
  papers: 'literature',
  '文献': 'literature',
  '论文': 'literature',
  knowledge_studio: 'knowledge_studio',
  studio: 'knowledge_studio',
  knowledge: 'knowledge_studio',
  '知识库': 'knowledge_studio',
  '知识工作台': 'knowledge_studio',
  office: 'office',
  doc: 'office',
  docs: 'office',
  '办公': 'office',
  '文档': 'office',
  media: 'media',
  image: 'media',
  audio: 'media',
  speech: 'media',
  video: 'media',
  '媒体': 'media',
  '图片': 'media',
  '语音': 'media',
  '视频': 'media',
  browser: 'browser',
  web: 'browser',
  '浏览器': 'browser',
  mcp: 'mcp',
  custom: 'custom',
})

/** 规范化字符串数组配置项：去空白、去重、过滤非法值。 */
export function sanitizeStringList(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/** 匹配单条工具名/前缀规则（支持精确名、`prefix*` 以及以 `_`/`:`/`.`/`/` 结尾的前缀）。 */
export function matchesToolRule(name, rule) {
  if (typeof name !== 'string' || typeof rule !== 'string' || !rule) return false
  if (rule.endsWith('*')) {
    const prefix = rule.slice(0, -1)
    return prefix.length > 0 && name.startsWith(prefix)
  }
  if (rule.endsWith('_') || rule.endsWith(':') || rule.endsWith('.') || rule.endsWith('/')) {
    return name.startsWith(rule)
  }
  return name === rule
}

/** 解析外部 MCP 工具名（mcp__<server>__<tool> 或 mcp__<tool>）。 */
export function parseMcpToolName(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null
  const rest = name.slice('mcp__'.length)
  if (!rest) return null
  const sep = rest.indexOf('__')
  if (sep > 0) {
    const server = rest.slice(0, sep)
    const tool = rest.slice(sep + 2)
    return { server, tool, category: `mcp:${server}` }
  }
  return { server: null, tool: rest, category: 'mcp' }
}

/** 将用户传入的 category 参数归一化。 */
export function normalizeCategoryFilter(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return null
  if (trimmed.startsWith('mcp:')) {
    const server = trimmed.slice('mcp:'.length).trim()
    return server ? `mcp:${server}` : 'mcp'
  }
  return CATEGORY_ALIASES[trimmed] ?? trimmed
}

/**
 * 对单个工具名进行分组归类（不修改工具名本身）。
 * @param {string} name
 * @returns {{ group: string, category: string, server: string | null, builtinDeferred: boolean, builtinAlwaysOn: boolean }}
 */
export function classifyTool(name) {
  if (typeof name !== 'string' || !name) {
    return { group: 'core', category: 'core', server: null, builtinDeferred: false, builtinAlwaysOn: true }
  }
  if (ALWAYS_ON_EXACT.has(name) || ALWAYS_ON_PREFIXES.some(prefix => name.startsWith(prefix))) {
    return { group: 'core', category: 'core', server: null, builtinDeferred: false, builtinAlwaysOn: true }
  }
  if (name.startsWith('literature_')) {
    return { group: 'literature', category: 'literature', server: null, builtinDeferred: true, builtinAlwaysOn: false }
  }
  if (name.startsWith('knowledge_studio_')) {
    return { group: 'knowledge_studio', category: 'knowledge_studio', server: null, builtinDeferred: true, builtinAlwaysOn: false }
  }
  if (OFFICE_TOOL_NAMES.has(name) || name.startsWith('office_')) {
    return { group: 'office', category: 'office', server: null, builtinDeferred: true, builtinAlwaysOn: false }
  }
  if (MEDIA_TOOL_NAMES.has(name)) {
    return { group: 'media', category: 'media', server: null, builtinDeferred: true, builtinAlwaysOn: false }
  }
  if (BROWSER_TOOL_NAMES.has(name) || name.startsWith('browser_')) {
    return { group: 'browser', category: 'browser', server: null, builtinDeferred: true, builtinAlwaysOn: false }
  }
  const mcp = parseMcpToolName(name)
  if (mcp) {
    return { group: 'mcp', category: mcp.category, server: mcp.server, builtinDeferred: true, builtinAlwaysOn: false }
  }
  return { group: 'core', category: 'core', server: null, builtinDeferred: false, builtinAlwaysOn: false }
}

/**
 * 构建工具延迟策略判定器。
 * 优先级：
 * 1. search_tools / run_code 永远常驻（不可延迟）；
 * 2. config.extraAlwaysOn 优先于一切延迟规则；
 * 3. ustc-research / tw-research 预设将 literature 视为预置常驻；
 * 4. 内置延迟分组 或 config.extraDeferred 命中则延迟；
 * 5. 其余基础核心工具默认常驻。
 */
export function createCatalogPolicy(config = {}) {
  const extraAlwaysOn = sanitizeStringList(config.extraAlwaysOn)
  const extraDeferred = sanitizeStringList(config.extraDeferred)

  function isDeferred(name, presetId = null) {
    if (typeof name !== 'string' || !name) return false
    if (name === SEARCH_TOOL_NAME || name === RUN_CODE_NAME) return false
    if (extraAlwaysOn.some(rule => matchesToolRule(name, rule))) return false

    const info = classifyTool(name)
    if (info.group === 'literature' && typeof presetId === 'string' && RESEARCH_PRESET_IDS.has(presetId)) {
      return false
    }
    if (info.builtinDeferred) return true
    if (extraDeferred.some(rule => matchesToolRule(name, rule))) return true
    return false
  }

  function categoryOf(name) {
    const info = classifyTool(name)
    if (info.builtinDeferred) return info.category
    if (extraDeferred.some(rule => matchesToolRule(name, rule))) return 'custom'
    return info.category
  }

  function groupOf(name) {
    const info = classifyTool(name)
    if (info.builtinDeferred) return info.group
    if (extraDeferred.some(rule => matchesToolRule(name, rule))) return 'custom'
    return info.group
  }

  return Object.freeze({
    extraAlwaysOn,
    extraDeferred,
    isDeferred,
    categoryOf,
    groupOf,
    classifyTool,
  })
}
