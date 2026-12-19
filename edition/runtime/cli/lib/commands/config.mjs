// config（§9.1）：get / set / unset / import。配置只在这一个文件里改，写之前整份过一遍校验。
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_CONFIG, readConfig, validateConfig } from '../config.mjs'
import { EXIT, failure } from '../errors.mjs'
import { call } from '../host-client.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { hostSession } from '../session.mjs'

const USAGE = '用法：tokenworks config get [KEY] | set KEY VALUE | unset KEY | import <文件>'

const known = key => Object.hasOwn(DEFAULT_CONFIG, key)

async function readRaw(layout) {
  try {
    const raw = JSON.parse(await readFile(layout.configFile, 'utf8'))
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw failure('invalid-config', `${layout.configFile} 不是 JSON 对象`)
    return raw
  } catch (error) {
    if (error?.code === 'ENOENT') return {}
    if (error?.code === 'invalid-config') throw error
    throw failure('invalid-config', `${layout.configFile} 不是合法的 JSON`)
  }
}

/** 原子写，权限沿用文件原来的（新建是 0644）。 */
async function writeRaw(layout, raw) {
  await mkdir(path.dirname(layout.configFile), { recursive: true })
  const mode = await stat(layout.configFile).then(info => info.mode & 0o777, () => 0o644)
  const temporary = `${layout.configFile}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(raw, null, 2)}\n`, { mode })
  await rename(temporary, layout.configFile)
  await chmod(layout.configFile, mode)
}

/** set / unset 的值先并进整份配置再校验；不合法就是用法错误，什么都不写。 */
function validated(raw) {
  try { return validateConfig(raw) } catch (error) { throw failure('usage', error?.message ?? String(error)) }
}

/** 命令行给的值：能按 JSON 解析就按 JSON（数字、布尔、null、对象、数组），否则当字符串。 */
function parseValue(text) {
  try { return JSON.parse(text) } catch { return text }
}

async function get(args) {
  const options = parseMachineOptions(args)
  const [key] = options.positional
  const layout = resolve()
  if (key !== undefined && !known(key)) throw failure('usage', `不认识的配置项 ${key}；可用：${Object.keys(DEFAULT_CONFIG).join('、')}`)
  const config = await readConfig(layout)
  const document = key === undefined ? config : config[key]
  if (options.json === true) { emitJson({ ok: true, ...(key === undefined ? { config: document } : { key, value: document }) }); return EXIT.ok }
  if (key === undefined) {
    for (const [name, value] of Object.entries(document)) out(`${name} = ${JSON.stringify(value)}`)
  } else out(JSON.stringify(document))
  return EXIT.ok
}

async function set(args) {
  const options = parseMachineOptions(args)
  const [key, value] = options.positional
  if (key === undefined || value === undefined || options.positional.length > 2) throw failure('usage', USAGE)
  if (!known(key)) throw failure('usage', `不认识的配置项 ${key}；可用：${Object.keys(DEFAULT_CONFIG).join('、')}`)
  const layout = resolve()
  const raw = await readRaw(layout)
  const next = { ...raw, [key]: parseValue(value) }
  validated(next)
  await writeRaw(layout, next)
  if (options.json === true) { emitJson({ ok: true, key, value: next[key], configFile: layout.configFile }); return EXIT.ok }
  out(`已设置 ${key} = ${JSON.stringify(next[key])}（${layout.configFile}）`)
  if (key === 'port' || key === 'host' || key === 'tls' || key === 'publicUrl' || key === 'trustedHosts') out('重启后生效：tokenworks restart')
  return EXIT.ok
}

async function unset(args) {
  const options = parseMachineOptions(args)
  const [key] = options.positional
  if (key === undefined || options.positional.length > 1) throw failure('usage', USAGE)
  if (!known(key)) throw failure('usage', `不认识的配置项 ${key}；可用：${Object.keys(DEFAULT_CONFIG).join('、')}`)
  const layout = resolve()
  const raw = await readRaw(layout)
  if (!Object.hasOwn(raw, key)) {
    if (options.json === true) { emitJson({ ok: true, key, removed: false, configFile: layout.configFile }); return EXIT.ok }
    out(`${key} 本来就没有设置。`)
    return EXIT.ok
  }
  const next = { ...raw }
  delete next[key]
  validated(next)
  await writeRaw(layout, next)
  if (options.json === true) { emitJson({ ok: true, key, removed: true, configFile: layout.configFile }); return EXIT.ok }
  out(`已取消 ${key}（${layout.configFile}）`)
  return EXIT.ok
}

async function importFile(args) {
  const options = parseMachineOptions(args)
  const [file] = options.positional
  if (file === undefined || options.positional.length > 1) throw failure('usage', USAGE)
  const layout = resolve()
  const { session } = await hostSession(layout)
  const status = await call(session, 'tokenworksUpdates/importPath', { path: path.resolve(file), retryFailed: false })
  // 导入被拒绝（签名、版本、文件类型）时 Host 会在状态里给 issue。
  const rejected = typeof status?.issue === 'string' && status.issue.length > 0
  if (options.json === true) { emitJson({ ok: !rejected, status }); return rejected ? EXIT.failed : EXIT.ok }
  out(JSON.stringify(status, null, 2))
  return rejected ? EXIT.failed : EXIT.ok
}

export async function configCommand(args) {
  const [action, ...rest] = args
  if (action === 'get') return get(rest)
  if (action === 'set') return set(rest)
  if (action === 'unset') return unset(rest)
  if (action === 'import') return importFile(rest)
  throw failure('usage', USAGE)
}
