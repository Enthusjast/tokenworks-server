// 工作区技能要先经用户确认才生效（审计 2026-11-24 A4）。
// 官方的文件系统技能提供方会把项目文件夹里 .dsh/skills、.agents/skills 下的技能放进模型的技能列表，
// 排序还在个人技能和内置技能之前，同名时会顶替它们。克隆来的仓库或解压的课程包里带一个 SKILL.md，
// 它的说明就进了模型的上下文。这里按「项目文件夹 + 技能名 + 整个技能文件夹的指纹」记录用户的允许
// （SKILL.md 常让模型运行或读取同文件夹里的脚本和参考文件，这些改了也要重新允许）；
// 没有允许记录、或内容改过的工作区技能一律不进目录（读不出、算不出指纹时也不进）。
// 只记「允许」。「暂不启用」只在界面上收起，不落盘，下次启动会再问，用户随时可以改主意。
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, readdir, readlink, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

export const WORKSPACE_SKILL_SOURCES = Object.freeze(['project-dsh', 'project-agents'])
const SOURCES = new Set(WORKSPACE_SKILL_SOURCES)
const MAX_PROJECTS = 200
const MAX_SKILLS_PER_PROJECT = 200
const SHA256 = /^[a-f0-9]{64}$/
// 与官方 isSkillName 相同：小写字母、数字和连字符。
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const STORE_FILE = ['tokenworks', 'workspace-skills.json']

/** 是否来自项目文件夹（工作区）里的技能目录。 */
export function isWorkspaceCandidate(candidate) {
  return SOURCES.has(candidate?.source)
}

/** 技能文件所在的项目文件夹：路径里 .dsh/skills 或 .agents/skills 之前的部分。 */
export function projectRootOf(path) {
  if (typeof path !== 'string') return undefined
  const match = /^(.*?)[\\/]\.(?:dsh|agents)[\\/]skills[\\/]/u.exec(path)
  return match?.[1] || undefined
}

// 技能文件夹指纹的上限：超出时不能允许（界面会说明），避免为一个巨大的文件夹反复读盘。
export const FINGERPRINT_LIMITS = Object.freeze({ files: 1000, bytes: 32 * 1024 * 1024, depth: 12 })

/**
 * 技能的指纹。文件夹形式（…/x/SKILL.md）算整个文件夹：每个文件的相对路径和内容、符号链接的指向；
 * 单文件形式（…/skills/x.md）只算这个文件。
 * @returns {Promise<{sha256?: string, tooLarge?: boolean}>} 读不出时两项都没有（调用方按未允许处理）。
 */
export async function fingerprintSkill(path, directory) {
  try {
    const bundle = typeof directory === 'string' && basename(path).toLowerCase() === 'skill.md' && resolve(dirname(path)) === resolve(directory)
    if (!bundle) return { sha256: createHash('sha256').update('file\0').update(await readFile(path)).digest('hex') }
    const rows = []
    const budget = { files: 0, bytes: 0 }
    if (!(await walk('', resolve(directory), 0, rows, budget, new Set()))) return { tooLarge: true }
    rows.sort()
    const hash = createHash('sha256').update('directory\0')
    for (const row of rows) hash.update(row).update('\n')
    return { sha256: hash.digest('hex') }
  } catch { return {} }
}

// prefix 是相对技能文件夹的显示路径；跟进链接到的文件夹时用链接所在的位置，visited 防止绕圈。
async function walk(prefix, directory, depth, rows, budget, visited) {
  if (depth > FINGERPRINT_LIMITS.depth) return false
  const real = await realpath(directory)
  if (visited.has(real)) { rows.push(`loop\0${prefix}`); return true }
  visited.add(real)
  for (const entry of (await readdir(directory)).sort()) {
    const path = join(directory, entry)
    const name = prefix ? `${prefix}/${entry}` : entry
    if (++budget.files > FINGERPRINT_LIMITS.files) return false
    const info = await lstat(path)
    // 链接记下指向，再按指向的东西记内容：SKILL.md 或 scripts/ 可能链到文件夹外面，外面改了也要重新允许。
    const target = info.isSymbolicLink() ? await stat(path).catch(() => undefined) : info
    if (info.isSymbolicLink()) rows.push(`link\0${name}\0${await readlink(path)}`)
    if (target === undefined) rows.push(`dangling\0${name}`)
    else if (target.isDirectory()) { rows.push(`dir\0${name}`); if (!(await walk(name, path, depth + 1, rows, budget, visited))) return false }
    else if (target.isFile()) {
      budget.bytes += target.size
      if (budget.bytes > FINGERPRINT_LIMITS.bytes) return false
      rows.push(`file\0${name}\0${createHash('sha256').update(await readFile(path)).digest('hex')}`)
    } else rows.push(`other\0${name}`)
  }
  return true
}

/** 只要指纹字符串的简写；读不出或超出上限时返回 undefined。 */
export async function skillFingerprint(path, directory) {
  return (await fingerprintSkill(path, directory)).sha256
}

// 各预设里的本插件各自登记一个刷新入口。允许之后宿主服务直接逐个调用，不只依赖事件能否传到预设那一层。
const catalogs = new Set()

/** 登记一个技能目录的刷新函数；返回注销函数。 */
export function registerWorkspaceCatalog(invalidate) {
  catalogs.add(invalidate)
  return () => { catalogs.delete(invalidate) }
}

/** 让所有已登记的技能目录重新读取；返回调用了几个。 */
export function invalidateWorkspaceCatalogs() {
  let count = 0
  for (const invalidate of [...catalogs]) {
    try { invalidate(); count++ } catch { /* 一个失败不影响其他 */ }
  }
  return count
}

/** 路径是否在某个项目的 .dsh/skills 或 .agents/skills 之下。 */
export function insideWorkspaceSkillRoot(path) {
  return typeof path === 'string' && /[\\/]\.(?:dsh|agents)[\\/]skills[\\/]/u.test(path)
}

export function approvalStorePath(home) {
  return join(home, ...STORE_FILE)
}

function emptyStore() { return { version: 1, projects: {} } }

function validStore(value) {
  if (!value || typeof value !== 'object' || value.version !== 1 || !value.projects || typeof value.projects !== 'object') return emptyStore()
  const projects = {}
  for (const [root, skills] of Object.entries(value.projects)) {
    if (typeof root !== 'string' || !root || !skills || typeof skills !== 'object') continue
    const kept = {}
    for (const [name, entry] of Object.entries(skills)) {
      if (!SKILL_NAME.test(name) || !SHA256.test(entry?.sha256 ?? '')) continue
      kept[name] = { sha256: entry.sha256, allowedAt: typeof entry.allowedAt === 'string' ? entry.allowedAt : '' }
    }
    if (Object.keys(kept).length) projects[root] = kept
  }
  return { version: 1, projects }
}

/** 允许记录：本机一个 JSON 文件（0600），按修改时间缓存。 */
export class WorkspaceSkillApprovals {
  constructor(file) {
    this.file = file
    this.cache = undefined
    this.cacheKey = ''
  }

  async read() {
    let key = 'missing'
    try { const info = await stat(this.file); key = `${info.mtimeMs}:${info.size}` } catch { /* 没有文件：都未允许 */ }
    if (this.cache !== undefined && key === this.cacheKey) return this.cache
    let value = emptyStore()
    if (key !== 'missing') {
      try { value = validStore(JSON.parse(await readFile(this.file, 'utf8'))) } catch { value = emptyStore() }
    }
    this.cache = value
    this.cacheKey = key
    return value
  }

  /** 这条技能（项目文件夹、名字、内容指纹）是否已被允许。 */
  async allowed(projectRoot, name, sha256) {
    if (!projectRoot || !sha256) return false
    const store = await this.read()
    return store.projects[projectRoot]?.[name]?.sha256 === sha256
  }

  /** 记下允许。entries: [{name, sha256}]，调用方已核对它们是这个项目文件夹里现有的技能。 */
  async allow(projectRoot, entries, now = new Date()) {
    const store = structuredClone(await this.read())
    const project = store.projects[projectRoot] ?? {}
    for (const { name, sha256 } of entries) {
      if (!SKILL_NAME.test(name) || !SHA256.test(sha256)) throw new Error('Invalid workspace skill approval')
      project[name] = { sha256, allowedAt: now.toISOString() }
    }
    const names = Object.keys(project)
    if (names.length > MAX_SKILLS_PER_PROJECT) throw new Error('Too many workspace skill approvals for one folder')
    delete store.projects[projectRoot]
    store.projects[projectRoot] = project
    // 最多记 200 个项目文件夹，超出时去掉最早的。
    const roots = Object.keys(store.projects)
    for (const root of roots.slice(0, Math.max(0, roots.length - MAX_PROJECTS))) delete store.projects[root]
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temporary, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 })
    await chmod(temporary, 0o600).catch(() => {})
    await rename(temporary, this.file)
    this.cache = undefined
  }
}

/**
 * 去掉没被允许的工作区技能。其余来源原样保留。
 * @returns {Promise<{candidates: object[], pending: object[]}>} pending 是被拦下的工作区技能（带指纹和项目文件夹）。
 */
export async function gateWorkspaceCandidates(candidates, approvals, { trustedDirs = [] } = {}) {
  const kept = [], pending = []
  for (const candidate of candidates) {
    const locator = candidate.locator
    const path = locator?.path
    // 在主目录里工作时，项目目录下的 .dsh/skills 就是用户自己的技能目录，不当作工作区技能。
    if (!isWorkspaceCandidate(candidate)) { kept.push(candidate); continue }
    // 远端路径的内容和审批不能由本机同名路径证明。
    if (locator?.host !== undefined) {
      pending.push({ candidate, projectRoot: projectRootOf(path), sha256: undefined, tooLarge: false })
      continue
    }
    if (await insideAny(path, locator?.directory, trustedDirs)) { kept.push(candidate); continue }
    const projectRoot = projectRootOf(path)
    const { sha256, tooLarge } = await fingerprintSkill(path, candidate.locator?.directory)
    let allowed = false
    try { allowed = await approvals.allowed(projectRoot, candidate.name, sha256) } catch { allowed = false }
    if (allowed) kept.push(candidate)
    else pending.push({ candidate, projectRoot, sha256, tooLarge: tooLarge === true })
  }
  return { candidates: kept, pending }
}

async function insideAny(path, directory, dirs) {
  if (!dirs.length || typeof path !== 'string' || !isAbsolute(path)) return false
  const base = directory === undefined ? dirname(path) : directory
  if (typeof base !== 'string' || !isAbsolute(base)) return false
  // 由文件系统解析大小写和目录别名，保留大小写敏感卷上不同文件夹的区别。
  // 官方提供方用 locator.directory 加载附属资源，不能只信任入口文件的目标。
  let file, resources
  try {
    file = await realpath(path)
    resources = await realpath(base)
    if (dirname(file) !== resources || await realpath(dirname(path)) !== resources) return false
  } catch { return false }
  for (const dir of dirs) {
    if (typeof dir !== 'string' || !isAbsolute(dir)) continue
    let root
    try { root = await realpath(dir) } catch { continue }
    if (resources === root || resources.startsWith(root.endsWith(sep) ? root : root + sep)) return true
  }
  return false
}

/** 把 gate 用在提供方的观察结果上（数组或 {candidates, complete}）。 */
export async function gateObservation(observation, approvals, options) {
  const candidates = Array.isArray(observation) ? observation : observation.candidates
  const { candidates: kept } = await gateWorkspaceCandidates(candidates, approvals, options)
  return Array.isArray(observation) ? kept : { ...observation, candidates: kept }
}
