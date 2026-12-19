// 插件静态检查（计划 §11.1 第 3 步）：只看文件，不执行任何插件代码。
// - 包形状：名字、精确版本、dsh.bundle.patch 指向的文件、engines.dsh；
// - 声明的安装脚本（preinstall / install / postinstall）只报告，绝不执行；
// - 能力检测：native 模块、网络、凭据、子进程、文件写入范围；
// - 与插件自己的 tokenworks.permissions 声明对比：检测到而没声明的算「未声明能力」，安装时要额外确认。
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { failure } from '../errors.mjs'
import { redact } from '../redact.mjs'
import { isExactSemver, isValidPackageName } from './registry.mjs'

/** 文件数与总字节数的上限：和解包时的上限一致。 */
export const MAX_SCAN_FILES = 20_000
export const MAX_SCAN_BYTES = 256 * 1024 * 1024
/** 只扫这么大的文本文件；再大的（打包产物）只算哈希。 */
const MAX_TEXT_BYTES = 2 * 1024 * 1024
/** 每一类命中最多记这么多条，报告里够用就行。 */
const MAX_HITS = 20

export const PERMISSION_KEYS = Object.freeze(['network', 'credentials', 'native', 'childProcess'])
export const LIFECYCLE_SCRIPTS = Object.freeze(['preinstall', 'install', 'postinstall'])

/** 文件写入范围的等级：false 不写；plugin 只在插件目录里写；data 写数据目录；any 写任意路径。 */
export function filesystemRank(value) {
  if (value === false) return 0
  if (value === 'plugin') return 1
  if (value === 'data') return 2
  if (value === 'any') return 3
  return -1
}

const PERMISSION_LABEL = Object.freeze({
  network: '访问网络',
  credentials: '访问凭据',
  native: 'native 模块',
  childProcess: '拉起子进程',
})

/** 声明的权限给人看：没声明就是「未声明」。 */
export function describeDeclared(declared) {
  if (declared === null || declared === undefined) return '未声明'
  const parts = PERMISSION_KEYS.filter(key => declared[key] === true).map(key => PERMISSION_LABEL[key])
  if (declared.filesystem !== undefined && declared.filesystem !== false) parts.push(`写文件（${declared.filesystem}）`)
  return parts.length === 0 ? '无' : parts.join('、')
}

/** 检测到的能力给人看。 */
export function describeDetected(detected) {
  const parts = PERMISSION_KEYS.filter(key => detected[key] === true).map(key => PERMISSION_LABEL[key])
  if (detected.filesystem !== null && detected.filesystem !== undefined) parts.push(`写文件（${detected.filesystem}）`)
  return parts.length === 0 ? '无' : parts.join('、')
}

/**
 * 校验并整理 tokenworks.permissions。
 * @param {unknown} raw
 * @returns {{ok: true, value: Record<string, unknown>}|{ok: false, message: string}}
 */
export function normalizeDeclaredPermissions(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'tokenworks.permissions 必须是一个对象' }
  }
  const value = {}
  for (const [key, entry] of Object.entries(raw)) {
    if (PERMISSION_KEYS.includes(key)) {
      if (typeof entry !== 'boolean') return { ok: false, message: `tokenworks.permissions.${key} 必须是布尔值` }
      value[key] = entry
      continue
    }
    if (key === 'filesystem') {
      if (filesystemRank(entry) < 0) return { ok: false, message: "tokenworks.permissions.filesystem 必须是 false、'plugin'、'data' 或 'any'" }
      value.filesystem = entry
      continue
    }
    return { ok: false, message: `tokenworks.permissions 里有不认识的字段：${key}` }
  }
  return { ok: true, value }
}

const NETWORK_PATTERNS = Object.freeze([
  { pattern: /\bnode:(?:http|https|net|dgram|tls)\b/, kind: 'node: 网络模块' },
  { pattern: /(?:from|import)\s*\(?\s*['"](?:node:)?(?:http|https|net|dgram|tls)['"]/, kind: '网络模块' },
  { pattern: /\brequire\s*\(\s*['"](?:node:)?(?:http|https|net|dgram|tls)['"]\s*\)/, kind: '网络模块' },
  { pattern: /\bWebSocket\b/, kind: 'WebSocket' },
  { pattern: /\bfetch\s*\(/, kind: 'fetch(' },
])
const CREDENTIAL_PATTERNS = Object.freeze([
  { pattern: /\bctx\.credentials\b/, kind: 'ctx.credentials' },
  { pattern: /\bauthorizedFetch\b/, kind: 'authorizedFetch' },
])
const CHILD_PROCESS_PATTERNS = Object.freeze([
  { pattern: /\bnode:child_process\b/, kind: 'node:child_process' },
  { pattern: /(?:from|import)\s*\(?\s*['"](?:node:)?child_process['"]/, kind: 'child_process' },
  { pattern: /\brequire\s*\(\s*['"](?:node:)?child_process['"]\s*\)/, kind: 'child_process' },
])
const ENV_READ = /process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"]([^'"]+)['"]\s*\])/g
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSWORD/i
const WRITE_CALL = /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|rm|rmSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync)\s*\(/
const WRITE_TARGET = /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|rm|rmSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync)\s*\(\s*(['"`])([^'"`]{1,200})\1/
const DATA_MARKER = /homedir|DSH_HOME|XDG_(?:DATA|STATE|CONFIG)_HOME|dataHome|stateHome|profileDir|tmpdir/

const isFile = file => lstat(file).then(info => info.isFile(), () => false)

async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** 目录里的普通文件（符号链接等特殊文件不看内容），按相对路径排序。 */
export async function collectFiles(root) {
  const files = []
  const stack = ['']
  while (stack.length > 0) {
    const relative = stack.pop()
    const directory = relative === '' ? root : path.join(root, relative)
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) { stack.push(child); continue }
      if (!entry.isFile()) continue
      const info = await lstat(path.join(root, child))
      files.push({ path: child, bytes: info.size, full: path.join(root, child) })
      if (files.length > MAX_SCAN_FILES) throw failure('plugin-too-large', `文件数超过上限（${MAX_SCAN_FILES}）`)
    }
  }
  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  return files
}

async function readManifest(root) {
  try {
    const parsed = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch { return null }
}

/** 一条命中：文件、行号、命中的是什么、涂改过并截短的原文。 */
function hit(file, line, kind, text) {
  return { file, line, kind, text: redact(text.trim().slice(0, 160)) }
}

function push(bucket, entry) {
  if (bucket.length < MAX_HITS) bucket.push(entry)
}

/** 写文件的范围：绝对路径、~ 或带 .. 的算 any；碰到数据目录的算 data；其余算 plugin。 */
function classifyWrite(line) {
  const target = WRITE_TARGET.exec(line)?.[2] ?? null
  if (target !== null && (target.startsWith('/') || target.startsWith('~') || target.split(/[\\/]/).includes('..'))) return 'any'
  if (DATA_MARKER.test(line)) return 'data'
  return 'plugin'
}

function scanText(relative, text, found) {
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const number = index + 1
    for (const { pattern, kind } of NETWORK_PATTERNS) {
      if (pattern.test(line)) push(found.network, hit(relative, number, kind, line))
    }
    for (const { pattern, kind } of CREDENTIAL_PATTERNS) {
      if (pattern.test(line)) push(found.credentials, hit(relative, number, kind, line))
    }
    for (const match of line.matchAll(ENV_READ)) {
      const name = match[1] ?? match[2]
      if (CREDENTIAL_NAME.test(name)) push(found.credentials, hit(relative, number, `process.env.${name}`, line))
    }
    for (const { pattern, kind } of CHILD_PROCESS_PATTERNS) {
      if (pattern.test(line)) push(found.childProcess, hit(relative, number, kind, line))
    }
    if (WRITE_CALL.test(line)) {
      const level = classifyWrite(line)
      if (filesystemRank(level) > filesystemRank(found.filesystem.level)) found.filesystem.level = level
      push(found.filesystem.hits, hit(relative, number, `写文件（${level}）`, line))
    }
  }
}

/** 整棵树的摘要：按路径排序的 `路径 sha256` 逐行再算一次 sha256。 */
export function aggregateHash(files) {
  const hash = createHash('sha256')
  for (const file of files) hash.update(`${file.path} ${file.sha256}\n`)
  return hash.digest('hex')
}

/**
 * 检查一棵插件树。
 * @param {string} root 包根目录（含 package.json）
 * @param {{expectedName?: string|null, expectedVersion?: string|null}} [expected]
 */
export async function inspectTree(root, { expectedName = null, expectedVersion = null } = {}) {
  const problems = []
  const warnings = []
  const manifest = await readManifest(root)
  let declared = null
  const lifecycleScripts = []
  if (manifest === null) {
    problems.push({ id: 'package-json', message: `读不了 ${path.join(root, 'package.json')}` })
  } else {
    if (!isValidPackageName(manifest.name)) problems.push({ id: 'name-invalid', message: `package.json 里的 name 不合法：${String(manifest.name)}` })
    else if (expectedName !== null && manifest.name !== expectedName) problems.push({ id: 'name-mismatch', message: `包名对不上：包里是 ${manifest.name}，要装的是 ${expectedName}` })
    if (!isExactSemver(manifest.version)) problems.push({ id: 'version-invalid', message: `package.json 里的 version 不是精确的 semver：${String(manifest.version)}` })
    else if (expectedVersion !== null && manifest.version !== expectedVersion) problems.push({ id: 'version-mismatch', message: `版本对不上：包里是 ${manifest.version}，要装的是 ${expectedVersion}` })

    const patch = manifest.dsh?.bundle?.patch
    const patches = typeof patch === 'string' ? [patch] : Array.isArray(patch) ? patch : null
    if (patches === null || patches.length === 0 || !patches.every(entry => typeof entry === 'string' && entry.length > 0)) {
      problems.push({ id: 'bundle-patch', message: 'package.json 里没有 dsh.bundle.patch；DSH 不会加载这个插件' })
    } else {
      const base = path.resolve(root)
      for (const entry of patches) {
        const file = path.resolve(base, entry)
        if (!file.startsWith(base + path.sep) || !(await isFile(file))) {
          problems.push({ id: 'bundle-patch', message: `dsh.bundle.patch 指向的文件不存在：${entry}` })
        }
      }
    }

    if (manifest.engines !== undefined) {
      if (manifest.engines === null || typeof manifest.engines !== 'object' || Array.isArray(manifest.engines)) {
        problems.push({ id: 'engines', message: 'engines 必须是对象' })
      } else if (manifest.engines.dsh !== undefined && (typeof manifest.engines.dsh !== 'string' || manifest.engines.dsh.length === 0)) {
        problems.push({ id: 'engines-dsh', message: 'engines.dsh 必须是非空字符串' })
      }
    }

    const rawPermissions = manifest.tokenworks?.permissions
    if (rawPermissions !== undefined) {
      const normalized = normalizeDeclaredPermissions(rawPermissions)
      if (normalized.ok) declared = normalized.value
      else problems.push({ id: 'permissions', message: normalized.message })
    }

    const scripts = manifest.scripts !== null && typeof manifest.scripts === 'object' && !Array.isArray(manifest.scripts) ? manifest.scripts : {}
    for (const name of LIFECYCLE_SCRIPTS) {
      if (typeof scripts[name] === 'string' && scripts[name].length > 0) {
        lifecycleScripts.push(name)
        warnings.push({ id: 'lifecycle-script', message: `声明了 ${name} 脚本；安装时不会执行（pnpm --ignore-scripts）` })
      }
    }
  }

  const collected = await collectFiles(root)
  let totalBytes = 0
  const files = []
  const nativeFiles = []
  const found = { network: [], credentials: [], childProcess: [], filesystem: { level: null, hits: [] } }
  for (const file of collected) {
    totalBytes += file.bytes
    if (totalBytes > MAX_SCAN_BYTES) throw failure('plugin-too-large', `总大小超过上限（${MAX_SCAN_BYTES} 字节）`)
    const sha256 = await hashFile(file.full)
    files.push({ path: file.path, bytes: file.bytes, sha256 })
    if (file.path.endsWith('.node') || file.path.endsWith('/binding.gyp') || file.path === 'binding.gyp' || file.path.split('/').includes('prebuilds')) {
      nativeFiles.push(file.path)
    }
    if (file.bytes > MAX_TEXT_BYTES) continue
    const buffer = await readFile(file.full)
    if (buffer.includes(0)) continue
    scanText(file.path, buffer.toString('utf8'), found)
  }

  const detected = {
    network: found.network.length > 0,
    credentials: found.credentials.length > 0,
    native: nativeFiles.length > 0,
    childProcess: found.childProcess.length > 0,
    filesystem: found.filesystem.level,
  }
  const undeclared = []
  for (const key of PERMISSION_KEYS) {
    if (detected[key] && declared?.[key] !== true) {
      undeclared.push({ id: key, message: `检测到${PERMISSION_LABEL[key]}，插件没有声明` })
    }
  }
  if (detected.filesystem !== null && (declared?.filesystem === undefined || filesystemRank(declared.filesystem) < filesystemRank(detected.filesystem))) {
    undeclared.push({
      id: 'filesystem',
      message: `检测到 ${detected.filesystem} 级别的写文件，插件声明的是 ${declared?.filesystem === undefined ? '未声明' : String(declared.filesystem)}`,
    })
  }

  return {
    root,
    manifest,
    ok: problems.length === 0,
    problems,
    warnings,
    lifecycleScripts,
    files,
    fileCount: files.length,
    totalBytes,
    treeSha256: aggregateHash(files),
    native: { detected: detected.native, files: nativeFiles.slice(0, MAX_HITS) },
    network: { detected: detected.network, hits: found.network },
    credentials: { detected: detected.credentials, hits: found.credentials },
    childProcess: { detected: detected.childProcess, hits: found.childProcess },
    filesystem: { detected: detected.filesystem, hits: found.filesystem.hits },
    permissions: { declared, detected },
    undeclared,
  }
}
