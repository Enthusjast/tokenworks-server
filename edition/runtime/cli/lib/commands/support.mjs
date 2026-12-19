// support-bundle（§9.1）：把诊断需要的材料打成一个 tar.gz——doctor、status、health、版本、配置（口令类字段涂掉）、
// 状态文件（去掉启动地址）、日志（已涂改）、升级与迁移 journal、系统信息。不含启动地址里的 token。
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import { readConfig } from '../config.mjs'
import { freeBytes } from '../disk.mjs'
import { EXIT, failure } from '../errors.mjs'
import { parseOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { redact } from '../redact.mjs'

const run = promisify(execFile)
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE/i
const LOG_TAIL_BYTES = 1024 * 1024
/** 环境变量只留这些前缀，免得把不相干的密钥带进包里。 */
const ENV_PREFIX = /^(?:PATH|HOME|LANG|LC_|XDG_|DSH_|TOKENWORKS_|NODE_|SHELL|USER|TERM)/

/** ustar 头（512 字节）。 */
function tarHeader(name, size, mtime) {
  const header = Buffer.alloc(512)
  header.write(name.slice(0, 100), 0, 'utf8')
  header.write('0000644\0', 100, 'ascii')
  header.write('0000000\0', 108, 'ascii')
  header.write('0000000\0', 116, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii')
  header.write(`${Math.floor(mtime / 1000).toString(8).padStart(11, '0')}\0`, 136, 'ascii')
  header.write('        ', 148, 'ascii')
  header.write('0', 156, 'ascii')
  header.write('ustar\0', 257, 'ascii')
  header.write('00', 263, 'ascii')
  let sum = 0
  for (const byte of header) sum += byte
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  return header
}

/** 若干小文件打成一个 tar（ustar），再 gzip。 */
export function tarGzip(entries) {
  const blocks = []
  for (const { name, content } of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content)
    blocks.push(tarHeader(name, data.length, Date.now()), data)
    const padding = (512 - data.length % 512) % 512
    if (padding > 0) blocks.push(Buffer.alloc(padding))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks), { level: 9 })
}

/** 跑一遍本机的 tokenworks 取 JSON 文档；退出码非零时 stdout 里常常仍是文档，取不到就记下退出码。 */
async function cliDocument(entry, args) {
  try {
    const { stdout } = await run(process.execPath, [entry, ...args], { env: process.env, maxBuffer: 32 * 1024 * 1024, timeout: 120_000 })
    return stdout
  } catch (error) {
    if (typeof error?.stdout === 'string' && error.stdout.trim().startsWith('{')) return error.stdout
    return `${JSON.stringify({ ok: false, exitCode: error?.code ?? null, message: redact(error?.message ?? String(error)) }, null, 2)}\n`
  }
}

async function readMaybe(file) {
  return readFile(file, 'utf8').catch(() => null)
}

/** 日志只取末尾一段（从行首开始），免得包太大。 */
async function logTail(file) {
  const content = await readMaybe(file)
  if (content === null) return null
  if (content.length <= LOG_TAIL_BYTES) return content
  const cut = content.indexOf('\n', content.length - LOG_TAIL_BYTES)
  return `…（前面 ${cut < 0 ? content.length : cut} 字节已省略）\n${cut < 0 ? content.slice(-LOG_TAIL_BYTES) : content.slice(cut + 1)}`
}

/**
 * @param {string[]} args `--output <文件>`，缺省写到当前目录，`-` 写标准输出；
 *   `--json`（或 `--output json`，与其他命令一致）只在标准输出给文档，包照样落到文件。
 */
export async function supportBundle(args) {
  const options = parseOptions(args, { strings: ['output'], booleans: ['json'] })
  const json = options.json === true || options.output === 'json'
  const layout = resolve()
  const entry = path.join(layout.versionRoot ?? layout.current, 'bin', 'tokenworks.mjs')
  // 结构化文档原样放进包（按字段名处理过密钥）；只有日志这类自由文本才按行涂改——
  // 逐行涂改会把 JSON 里的 "code" 字段也涂掉。
  const entries = []
  const add = (name, content) => { if (content !== null && content !== undefined) entries.push({ name, content: String(content) }) }

  add('doctor.json', await cliDocument(entry, ['doctor', '--json']))
  add('status.json', await cliDocument(entry, ['status', '--json']))
  add('health.json', await cliDocument(entry, ['health', '--json']))
  add('version.json', await cliDocument(entry, ['version', '--json']))

  // 配置：env 里名字像密钥的值涂掉。
  const config = await readConfig(layout).catch(error => ({ error: error?.message ?? String(error) }))
  const safeConfig = {
    ...config,
    ...(config.env === undefined ? {} : { env: Object.fromEntries(Object.entries(config.env).map(([name, value]) => [name, SECRET_NAME.test(name) ? '***' : value])) }),
  }
  add('config.json', `${JSON.stringify(safeConfig, null, 2)}\n`)

  // 状态文件：启动地址带一次性登录凭据，不进包。
  const state = await readMaybe(layout.stateFile)
  if (state !== null) {
    try {
      const parsed = JSON.parse(state)
      delete parsed.launchURL
      add('state.json', `${JSON.stringify(parsed, null, 2)}\n`)
    } catch { add('state.json', state) }
  }
  const log = await logTail(layout.logFile)
  if (log !== null) add('logs/runtime.log', redact(log))
  add('update-journal.json', await readMaybe(path.join(layout.stateHome, 'update-journal.json')))
  add('migrations.json', await readMaybe(path.join(layout.stateHome, 'migrations.json')))
  add('update.json', await readMaybe(layout.updateFile))
  add('system.json', `${JSON.stringify({
    platform: process.platform, arch: process.arch, release: os.release(), node: process.version,
    uptime: os.uptime(), cpus: os.cpus().length, memory: { total: os.totalmem(), free: os.freemem() },
    diskFree: await freeBytes(layout.prefix).catch(() => null),
    env: Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => ENV_PREFIX.test(name))
      .map(([name, value]) => [name, SECRET_NAME.test(name) ? '***' : redact(value)])),
  }, null, 2)}\n`)

  const archive = tarGzip(entries)
  const target = options.output === undefined || options.output === 'json'
    ? `tokenworks-support-${new Date().toISOString().replace(/[:.]/g, '-')}.tar.gz`
    : options.output
  if (target === '-') {
    if (json) throw failure('usage', 'support-bundle --json 不能和 --output - 一起用：标准输出要留给文档。')
    process.stdout.write(archive)
    return EXIT.ok
  }
  await writeFile(target, archive, { mode: 0o600 })
  if (json) emitJson({ ok: true, file: path.resolve(target), entries: entries.map(entry => entry.name), bytes: archive.length })
  else out(`已写 ${path.resolve(target)}（${entries.length} 项，${archive.length} 字节）`)
  return EXIT.ok
}
