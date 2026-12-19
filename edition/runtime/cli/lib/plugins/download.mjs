// 插件包的下载与完整性核对（计划 §11.1 第 2 步）：
// 下载有字节上限，sha512 必须在解包之前对上 registry 的 dist.integrity；
// npm 的包是 gzip 的 tar，解压成纯 tar 之后交给安全解包（archive.mjs 只认纯 tar 与 zstd）。
import { createHash, timingSafeEqual } from 'node:crypto'
import { createReadStream, createWriteStream, openSync } from 'node:fs'
import { open, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { failure } from '../errors.mjs'

/** 压缩包字节上限：插件包不该超过 64 MiB。 */
export const MAX_TARBALL_BYTES = 64 * 1024 * 1024
/** 解包后的上限：20 000 个文件、256 MiB。 */
export const MAX_EXTRACT_FILES = 20_000
export const MAX_EXTRACT_BYTES = 256 * 1024 * 1024

const isFile = file => stat(file).then(info => info.isFile(), () => false)

/**
 * 流式下载：声明的长度与实际收到的字节数都不能超过上限，超过立即中止。
 * @param {string} url
 * @param {string} file 目标文件（必须不存在）
 * @param {{maxBytes?: number, fetchImpl?: typeof fetch, timeoutMs?: number}} [options]
 * @returns {Promise<{bytes: number, sha256: string, integrity: string}>}
 */
export async function downloadTarball(url, file, { maxBytes = MAX_TARBALL_BYTES, fetchImpl = fetch, timeoutMs = 10 * 60_000 } = {}) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (response?.ok !== true || response.body === null || response.body === undefined) {
    throw failure('download-failed', `下载失败：HTTP ${response?.status ?? '未知'}`)
  }
  const declared = Number(response.headers?.get?.('content-length') ?? NaN)
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw failure('download-too-large', `服务器声明的长度 ${declared} 字节超过上限 ${maxBytes} 字节`)
  }
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  let bytes = 0
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length
      if (bytes > maxBytes) { callback(failure('download-too-large', `下载的字节数超过上限（${maxBytes} 字节）`)); return }
      sha256.update(chunk)
      sha512.update(chunk)
      callback(null, chunk)
    },
  })
  const sink = createWriteStream(file, { fd: openSync(file, 'wx', 0o600) })
  try {
    // fetch 的 body 是 web 流；Readable.from 认异步可迭代对象，测试里的假 body 也走同一条路。
    await pipeline(Readable.from(response.body), meter, sink)
  } catch (error) {
    await rm(file, { force: true }).catch(() => {})
    throw error
  }
  return { bytes, sha256: sha256.digest('hex'), integrity: `sha512-${sha512.digest('base64')}` }
}

/** 下载到的摘要与 registry 声明的 SRI 是否一致（定长比较，不把差异泄给旁路）。 */
export function integrityMatches(received, expected) {
  if (typeof received !== 'string' || typeof expected !== 'string') return false
  const left = Buffer.from(received)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * gzip 的包解压成纯 tar（已经是不压缩的 tar 就原样返回）；解压后的字节数有上限。
 * @param {string} archive
 * @param {string} tar 目标文件（必须不存在）
 * @param {{maxBytes?: number}} [options]
 * @returns {Promise<string>} 要交给 extractArchive 的文件
 */
export async function toPlainTar(archive, tar, { maxBytes = MAX_EXTRACT_BYTES } = {}) {
  const handle = await open(archive, 'r')
  const magic = Buffer.alloc(2)
  try { await handle.read(magic, 0, 2, 0) } finally { await handle.close() }
  if (magic[0] !== 0x1f || magic[1] !== 0x8b) return archive
  let bytes = 0
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length
      if (bytes > maxBytes) { callback(failure('archive-limit', `解压后的总大小超过上限（${maxBytes} 字节）`)); return }
      callback(null, chunk)
    },
  })
  const sink = createWriteStream(tar, { fd: openSync(tar, 'wx', 0o600) })
  try {
    await pipeline(createReadStream(archive), createGunzip(), limiter, sink)
  } catch (error) {
    await rm(tar, { force: true }).catch(() => {})
    throw error
  }
  return tar
}

/** 解包目录里的包根：npm 的包都在 `package/` 下面，别的根目录名也认。 */
export async function findPackageRoot(tree) {
  if (await isFile(path.join(tree, 'package.json'))) return tree
  const entries = (await readdir(tree, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => entry.name)
  const candidates = entries.includes('package') ? ['package', ...entries.filter(name => name !== 'package')] : entries
  for (const name of candidates) {
    const directory = path.join(tree, name)
    if (await isFile(path.join(directory, 'package.json'))) return directory
  }
  throw failure('plugin-invalid', '压缩包里找不到 package.json')
}
