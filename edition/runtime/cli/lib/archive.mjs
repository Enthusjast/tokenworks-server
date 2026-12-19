// 安全解包（§8.1）：流式读 tar（可套 zstd），边解边核对，只写普通文件和目录。
//
// 压缩包在按包内清单核对之前就能往磁盘上写东西，所以限制必须在解包时生效，不能解完再查：
// - 条目类型只接受普通文件与目录：符号链接、硬链接、设备、FIFO 一律拒绝（越界的链接一个都不放进来）；
// - 路径必须是相对路径，去掉前导 `./` 之后每一段都不能是 `..`，也不能有反斜杠、盘符或 NUL；
// - 顶层只能是 Runtime 的目录结构（bin、lib、runtime、share、media-browser、install.sh）；
// - 同名条目第二次出现就拒绝（排他创建保证）；
// - 文件数与总字节数有上限，超过立即中止；
// - 写文件时按头部声明的大小计数，对不上（截断或超长）就删掉这个文件并中止。
import { createReadStream } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import path from 'node:path'
import { createZstdDecompress } from 'node:zlib'
import { MAX_PACKAGE_BYTES, MAX_PACKAGE_FILES } from './verify-package.mjs'

const BLOCK = 512
const ZERO_BLOCK = Buffer.alloc(BLOCK)
const TOP_LEVEL = new Set(['bin', 'lib', 'runtime', 'share', 'media-browser', 'install.sh'])

const failure = (code, message) => Object.assign(new Error(message), { code })

/** 头部里的大小：八进制，或 GNU 的 base-256（大文件）。 */
function parseSize(field) {
  if ((field[0] & 0x80) !== 0) {
    let value = 0
    for (let index = 1; index < field.length; index++) value = value * 256 + field[index]
    return value
  }
  const text = field.toString('ascii').replace(/\0.*$/s, '').trim()
  if (text.length === 0) return 0
  if (!/^[0-7]+$/.test(text)) throw failure('archive-header', '条目的大小不是八进制数')
  return Number.parseInt(text, 8)
}

function parseOctal(field, fallback) {
  const text = field.toString('ascii').replace(/\0.*$/s, '').trim()
  return /^[0-7]+$/.test(text) ? Number.parseInt(text, 8) : fallback
}

/** 头部的校验和：除校验和字段本身（按空格计）之外全部字节之和，有符号与无符号两种算法都认。 */
function checksumMatches(header) {
  const stored = parseOctal(header.subarray(148, 156), NaN)
  let unsigned = 0
  let signed = 0
  for (let index = 0; index < BLOCK; index++) {
    const byte = index >= 148 && index < 156 ? 0x20 : header[index]
    unsigned += byte
    signed += byte > 127 ? byte - 256 : byte
  }
  return stored === unsigned || stored === signed
}

const text = field => field.toString('utf8').replace(/\0.*$/s, '')

function headerName(header) {
  const name = text(header.subarray(0, 100))
  // ustar 的前缀字段（长路径分两段）；GNU 格式这一段全是 NUL。
  const prefix = header.subarray(257, 262).toString('ascii') === 'ustar' ? text(header.subarray(345, 500)) : ''
  return prefix.length > 0 ? `${prefix}/${name}` : name
}

/** pax 扩展头里的 path 记录：`长度 键=值\n`，长度按字节算。 */
function paxPath(data) {
  let offset = 0
  let found
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space < 0) break
    const length = Number.parseInt(data.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isInteger(length) || length <= space - offset + 1 || offset + length > data.length) break
    const record = data.subarray(space + 1, offset + length - 1)
    const equal = record.indexOf(0x3d)
    if (equal > 0 && record.subarray(0, equal).toString('ascii') === 'path') found = record.subarray(equal + 1).toString('utf8')
    offset += length
  }
  return found
}

/** 条目的相对路径；根目录条目（`.`、`./`）返回空串。 */
function relativeEntry(name) {
  if (name.length === 0 || name.length > 1024 || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    throw failure('archive-entry', `条目的路径不合法：${JSON.stringify(name)}`)
  }
  const parts = name.split('/').filter(part => part.length > 0 && part !== '.')
  if (parts.includes('..')) throw failure('archive-entry', `条目的路径里有 ..：${name}`)
  return parts.join('/')
}

/** 顺序读一个字节流：头部整块取，文件内容分块流式交给写入方，不整块读进内存。 */
class Reader {
  #iterator
  #buffer = Buffer.alloc(0)
  #ended = false

  constructor(stream) {
    this.#iterator = stream[Symbol.asyncIterator]()
  }

  async #next() {
    if (this.#ended) return false
    const { value, done } = await this.#iterator.next()
    if (done) { this.#ended = true; return false }
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk])
    return true
  }

  async take(size) {
    while (this.#buffer.length < size && await this.#next());
    if (this.#buffer.length < size) throw failure('archive-truncated', '压缩包在不该结束的地方结束了')
    const out = this.#buffer.subarray(0, size)
    this.#buffer = this.#buffer.subarray(size)
    return out
  }

  async pipe(size, write) {
    let remaining = size
    while (remaining > 0) {
      if (this.#buffer.length === 0 && !await this.#next()) throw failure('archive-truncated', '压缩包在文件中间截断了')
      const chunk = this.#buffer.subarray(0, Math.min(remaining, this.#buffer.length))
      this.#buffer = this.#buffer.subarray(chunk.length)
      remaining -= chunk.length
      await write(chunk)
    }
  }
}

/**
 * @param {string} archive 压缩包路径（`.zst` 结尾的用内置 zstd 解压，其余按纯 tar 读）
 * @param {string} directory 目标目录（必须已经存在）
 * @param {{maxFiles?: number, maxBytes?: number, allowedTopLevel?: Iterable<string>|null, allowedPrefixes?: string[]}} [limits]
 *   allowedTopLevel：允许的顶层名字，null 表示不限（插件包、组件包用）；allowedPrefixes：只允许这几个相对路径之下的条目
 *   （组件包用：解压出来的必须正好落在组件登记的路径里）。路径安全（相对路径、无 `..`、无链接）与大小上限不受这两个选项影响。
 * @returns {Promise<{files: number, bytes: number}>}
 */
export async function extractArchive(archive, directory, {
  maxFiles = MAX_PACKAGE_FILES, maxBytes = MAX_PACKAGE_BYTES, allowedTopLevel = TOP_LEVEL, allowedPrefixes,
} = {}) {
  const root = path.resolve(directory)
  const source = createReadStream(archive)
  const stream = archive.endsWith('.zst') ? createZstdDecompress() : source
  if (stream !== source) {
    source.on('error', error => stream.destroy(error))
    source.pipe(stream)
  }
  const reader = new Reader(stream)
  let files = 0
  let bytes = 0
  const tally = chunk => {
    bytes += chunk.length
    if (bytes > maxBytes) throw failure('archive-limit', `解压后的总大小超过上限（${maxBytes} 字节）`)
  }
  let longName
  let paxName
  try {
    for (;;) {
      const header = await reader.take(BLOCK)
      if (header.equals(ZERO_BLOCK)) break
      if (!checksumMatches(header)) throw failure('archive-header', '条目头部的校验和对不上')
      const type = header[156] === 0 ? '0' : String.fromCharCode(header[156])
      const size = parseSize(header.subarray(124, 136))
      if (size > maxBytes) throw failure('archive-limit', `单个条目的大小超过上限（${maxBytes} 字节）`)
      const padding = (BLOCK - size % BLOCK) % BLOCK
      // GNU 的长文件名（内容在数据块里）与 pax 扩展头：只取路径，其余键不看。路径本身不会超过几百字节。
      if (type === 'L' || type === 'x' || type === 'g') {
        if (size > 64 * 1024) throw failure('archive-entry', '扩展头条目超过 64 KiB')
        const data = await reader.take(size)
        if (type === 'L') longName = text(data)
        else {
          const found = paxPath(data)
          if (found !== undefined) paxName = found
        }
        await reader.take(padding)
        continue
      }
      const name = longName ?? paxName ?? headerName(header)
      longName = undefined
      paxName = undefined
      const relative = relativeEntry(name)
      if (relative === '') {
        if (type !== '5' || size !== 0) throw failure('archive-entry', '根目录位置上有非目录条目')
        continue
      }
      const allowed = allowedPrefixes === undefined
        ? allowedTopLevel === null || allowedTopLevel.has(relative.split('/')[0])
        : allowedPrefixes.some(prefix => relative === prefix || relative.startsWith(`${prefix}/`))
      if (!allowed) throw failure('archive-entry', `压缩包里有允许范围之外的内容：${relative}`)
      const full = path.join(root, relative)
      if (!full.startsWith(root + path.sep)) throw failure('archive-entry', `条目的路径越出目标目录：${relative}`)
      if (type === '5') {
        if (size !== 0) throw failure('archive-entry', `目录条目带着数据：${relative}`)
        await mkdir(full, { recursive: true, mode: parseOctal(header.subarray(100, 108), 0o755) & 0o777 })
        continue
      }
      if (type !== '0' && type !== '7') throw failure('archive-entry', `不支持的条目类型 ${JSON.stringify(type)}：${relative}`)
      if (++files > maxFiles) throw failure('archive-limit', `文件数超过上限（${maxFiles}）`)
      await mkdir(path.dirname(full), { recursive: true, mode: 0o755 })
      const handle = await open(full, 'wx', parseOctal(header.subarray(100, 108), 0o644) & 0o777).catch(error => {
        if (error?.code === 'EEXIST') throw failure('archive-entry', `路径重复：${relative}`)
        throw error
      })
      try {
        await reader.pipe(size, async chunk => { tally(chunk); await handle.write(chunk) })
      } catch (error) {
        await handle.close().catch(() => {})
        await rm(full, { force: true }).catch(() => {})
        throw error
      }
      await handle.close()
      await reader.take(padding)
    }
  } catch (error) {
    // 解压流自己的错误（不是 zstd、损坏）没有 code：统一成 archive-corrupt，调用方按 code 分类。
    if (typeof error?.code === 'string' && error.code.startsWith('archive-')) throw error
    throw failure('archive-corrupt', `压缩包读不了：${error?.message ?? error}`)
  } finally {
    stream.destroy()
    if (stream !== source) source.destroy()
  }
  return { files, bytes }
}
