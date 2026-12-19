// 核对一个解包后的版本目录是否符合 share/manifest.json（包内安装脚本、update、doctor --verify 共用）。
//
// 清单由打包时对整个版本目录逐文件算出（tools/build/build-runtime.mjs），所以「清单里的每个文件都在、
// 内容一致」加上「目录里没有清单外的文件、符号链接或别的特殊文件」等于整棵树与打包时逐字节相同。
// 路径一律按相对路径处理：绝对路径、`..`、反斜杠、重复路径都拒绝。
//
//   node verify-package.mjs <版本目录>        # 成功打印一行 JSON，失败退出码 1
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

/** 清单文件数与总字节数的上限：超过就不再看内容，直接判为无效。 */
export const MAX_PACKAGE_FILES = 200_000
export const MAX_PACKAGE_BYTES = 8 * 1024 * 1024 * 1024
const MANIFEST_RELATIVE = 'share/manifest.json'
const HASH_CONCURRENCY = 8

const failure = (code, message, details) => Object.assign(new Error(message), { code, ...(details === undefined ? {} : { details }) })

/** 清单里的路径：相对、POSIX 分隔、每一段都非空且不是 `.` 或 `..`。 */
export function packageRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false
  if (value.includes('\\') || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false
  return value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..')
}

export async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function walk(root, directory = root, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) await walk(root, full, found)
    else found.push({ path: path.relative(root, full).split(path.sep).join('/'), full, entry })
  }
  return found
}

async function mapLimit(items, limit, worker) {
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      await worker(items[index])
    }
  })
  await Promise.all(runners)
}

/**
 * @param {string} root 版本目录（已解包）
 * @param {{manifestFile?: string, manifest?: object}} [options]
 * @returns {Promise<{files: number, bytes: number, version?: string, target?: string}>}
 */
export async function verifyPackageTree(root, { manifestFile = path.join(root, 'share', 'manifest.json'), manifest } = {}) {
  let document = manifest
  if (document === undefined) {
    try { document = JSON.parse(await readFile(manifestFile, 'utf8')) } catch { throw failure('package-invalid', `读不了安装清单：${manifestFile}`) }
  }
  if (document === null || typeof document !== 'object' || document.schemaVersion !== 1 || !Array.isArray(document.files)) {
    throw failure('package-invalid', '安装清单的格式不对')
  }
  if (document.files.length > MAX_PACKAGE_FILES) throw failure('package-invalid', `安装清单里的文件数超过上限（${MAX_PACKAGE_FILES}）`)

  const listed = new Map()
  for (const entry of document.files) {
    const where = JSON.stringify(entry?.path ?? null)
    if (entry === null || typeof entry !== 'object' || !packageRelativePath(entry.path)
      || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw failure('package-invalid', `安装清单里的条目不合法：${where}`)
    }
    if (listed.has(entry.path)) throw failure('package-invalid', `安装清单里重复出现：${entry.path}`)
    listed.set(entry.path, entry)
  }

  const own = path.relative(root, manifestFile).split(path.sep).join('/')
  const found = await walk(root)
  const problems = []
  const seen = new Set()
  let total = 0
  const hashed = []
  for (const item of found) {
    if (item.path === own) continue
    if (item.entry.isSymbolicLink()) { problems.push(`${item.path}（符号链接）`); continue }
    if (!item.entry.isFile()) { problems.push(`${item.path}（不是普通文件）`); continue }
    const entry = listed.get(item.path)
    if (entry === undefined) { problems.push(`${item.path}（清单外）`); continue }
    seen.add(item.path)
    const info = await lstat(item.full)
    if (info.size !== entry.bytes) { problems.push(`${item.path}（大小 ${info.size} ≠ ${entry.bytes}）`); continue }
    total += info.size
    if (total > MAX_PACKAGE_BYTES) throw failure('package-invalid', `包的大小超过上限（${MAX_PACKAGE_BYTES} 字节）`)
    hashed.push({ item, entry })
  }
  for (const entry of listed.keys()) if (!seen.has(entry)) problems.push(`${entry}（缺失）`)

  await mapLimit(hashed, HASH_CONCURRENCY, async ({ item, entry }) => {
    if (await hashFile(item.full) !== entry.sha256) problems.push(`${item.path}（内容不一致）`)
  })

  if (problems.length > 0) {
    const shown = problems.slice(0, 10).join('、')
    throw failure('package-invalid', `包与安装清单不一致：${shown}${problems.length > 10 ? ` 等 ${problems.length} 处` : ''}`, { problems })
  }
  return {
    files: listed.size, bytes: total,
    ...(typeof document.version === 'string' ? { version: document.version } : {}),
    ...(typeof document.target === 'string' ? { target: document.target } : {}),
  }
}

// 直接运行：包内安装脚本用自带 Node 调它。
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = process.argv[2]
  if (root === undefined) {
    process.stderr.write('用法：node verify-package.mjs <版本目录>\n')
    process.exit(2)
  }
  try {
    process.stdout.write(`${JSON.stringify(await verifyPackageTree(path.resolve(root)))}\n`)
  } catch (error) {
    process.stderr.write(`verify-package: ${error?.message ?? error}\n`)
    process.exit(1)
  }
}
