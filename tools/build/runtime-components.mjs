// 按需组件的划分（docs/planning/TOKENWORKS-RUNTIME.md §12.3）。
//
// edition/runtime/components.json 声明组件与它们在版本目录里的路径。打包时按这份声明把整棵树切成两半：
// 核心包不含组件路径，组件包恰好只含自己的路径，随核心包发出的 share/components.json 登记每个组件的
// 归档与逐文件哈希（edition/runtime/cli/lib/verify-package.mjs 按这个格式核对）。
//
// 路径一律是版本目录里的 POSIX 相对路径：文件或目录，不带通配符、不带 `..`。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 核心必须保留的路径：CLI、自带 Node、DSH 宿主、校园包与 share/。组件路径既不能是它们，也不能落在它们里面或包含它们。 */
export const CORE_RESERVED = Object.freeze([
  'share',
  'bin',
  'lib',
  'install.sh',
  'runtime/node',
  'runtime/dsh/package.json',
  'runtime/dsh/node_modules/@deepseek-ai/dsh',
  'runtime/dsh/node_modules/@ustc',
])

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/

/** 版本目录里的相对路径：POSIX 分隔、每段非空且不是 `.` 或 `..`、没有通配符与控制字符。 */
export function isRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false
  if (value.includes('\\') || value.includes('\0') || value.startsWith('/')) return false
  if (/[*?[\]{}]/.test(value) || /[\u0000-\u001f]/.test(value)) return false
  return value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..')
}

/** 两个路径是否互相包含（相等、或者一个是另一个的上级目录）。 */
export function pathsOverlap(left, right) {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

/**
 * 读组件声明并检查格式：id 合法且不重复，标题、说明、default、paths 齐全，路径合法且互不重叠、不碰核心保留路径。
 * @param {unknown} document edition/runtime/components.json 的内容
 * @returns {{schemaVersion: number, components: {id: string, title: string, description: string, default: boolean, paths: string[]}[]}}
 */
export function parseComponentPlan(document) {
  if (document === null || typeof document !== 'object' || document.schemaVersion !== 1 || !Array.isArray(document.components)) {
    throw Error('edition/runtime/components.json 的格式不对')
  }
  const ids = new Set()
  const components = document.components.map(entry => {
    const id = entry?.id
    if (typeof id !== 'string' || !ID.test(id)) throw Error(`组件 id 不合法：${JSON.stringify(id ?? null)}`)
    if (ids.has(id)) throw Error(`组件 id 重复：${id}`)
    ids.add(id)
    if (typeof entry.title !== 'string' || entry.title.length === 0) throw Error(`组件 ${id} 缺少标题`)
    if (typeof entry.description !== 'string' || entry.description.length === 0) throw Error(`组件 ${id} 缺少说明`)
    if (typeof entry.default !== 'boolean') throw Error(`组件 ${id} 的 default 必须是布尔值`)
    if (!Array.isArray(entry.paths) || entry.paths.length === 0) throw Error(`组件 ${id} 没有路径`)
    for (const path of entry.paths) {
      if (!isRelativePath(path)) throw Error(`组件 ${id} 的路径不合法：${JSON.stringify(path ?? null)}`)
      const reserved = CORE_RESERVED.find(core => pathsOverlap(path, core))
      if (reserved !== undefined) throw Error(`组件 ${id} 的路径 ${path} 碰到了核心必须保留的 ${reserved}`)
    }
    return { id, title: entry.title, description: entry.description, default: entry.default, paths: [...entry.paths] }
  })
  for (let left = 0; left < components.length; left++) {
    for (let right = left + 1; right < components.length; right++) {
      for (const path of components[left].paths) {
        const clash = components[right].paths.find(other => pathsOverlap(path, other))
        if (clash !== undefined) throw Error(`组件 ${components[left].id} 的 ${path} 与组件 ${components[right].id} 的 ${clash} 重叠`)
      }
    }
  }
  return { schemaVersion: 1, components }
}

/** @param {string} file edition/runtime/components.json */
export function loadComponentPlan(file) {
  return parseComponentPlan(JSON.parse(readFileSync(file, 'utf8')))
}

/**
 * 这棵树里实际带着哪些组件：一条路径都不在的组件说明这棵树本来就不带它（不打包、不进组件清单）；
 * 只缺一部分就是声明写错了，直接让构建失败。
 * @param {{components: {id: string, paths: string[]}[]}} plan
 * @param {string} stagedRoot 版本目录
 * @returns {{id: string, title: string, description: string, default: boolean, paths: string[]}[]}
 */
export function componentPresence(plan, stagedRoot) {
  const present = []
  for (const component of plan.components) {
    const missing = component.paths.filter(path => !existsSync(join(stagedRoot, path)))
    if (missing.length === component.paths.length) continue
    if (missing.length > 0) throw Error(`组件 ${component.id} 的路径在版本目录里缺一部分：${missing.join('、')}`)
    present.push(component)
  }
  return present
}

/** 某个相对路径属于哪个组件（没有就是核心）。 */
export function componentOf(plan, path) {
  for (const component of plan.components) {
    if (component.paths.some(root => path === root || path.startsWith(`${root}/`))) return component.id
  }
  return null
}

/**
 * 把版本目录里的条目（相对路径，文件或目录）切成核心与各组件两份，两份都按路径排序。
 * @param {{components: {id: string, paths: string[]}[]}} plan
 * @param {string[]} entries
 * @returns {{core: string[], components: Record<string, string[]>}}
 */
export function partitionEntries(plan, entries) {
  const core = []
  const components = Object.fromEntries(plan.components.map(component => [component.id, []]))
  for (const path of [...entries].sort()) {
    const id = componentOf(plan, path)
    if (id === null) core.push(path)
    else components[id].push(path)
  }
  return { core, components }
}

/** 组件归档的文件名：tokenworks-runtime-<版本>-linux-x64.<id>.tar.zst（与核心包同一套命名）。 */
export function componentArchiveName(version, target, id) {
  return `tokenworks-runtime-${version}-${target}.${id}.tar.zst`
}

/**
 * share/components.json（随核心包发出，verify-package.mjs 按这个格式核对）。
 * @param {{version: string, target: string, plan: object, files: Record<string, {path: string, bytes: number, sha256: string}[]>,
 *          archives: Record<string, {bytes: number, sha256: string, sha512: string}>}} input
 */
export function buildComponentsDocument({ version, target, plan, files, archives }) {
  return {
    schemaVersion: 1,
    version,
    target,
    components: plan.components.map(component => {
      const archive = archives[component.id]
      if (archive === undefined) throw Error(`组件 ${component.id} 没有归档`)
      const list = files[component.id]
      if (list === undefined) throw Error(`组件 ${component.id} 没有文件表`)
      return {
        id: component.id,
        title: component.title,
        description: component.description,
        default: component.default,
        archive: componentArchiveName(version, target, component.id),
        bytes: archive.bytes,
        sha256: archive.sha256,
        sha512: archive.sha512,
        files: list,
      }
    }),
  }
}

/** components-digests.json：签名作业按它核对组件包（不进包）。 */
export function buildComponentsDigests(entries) {
  return entries.map(entry => ({ id: entry.id, fileName: entry.fileName, bytes: entry.bytes, sha256: entry.sha256, sha512: entry.sha512 }))
}
