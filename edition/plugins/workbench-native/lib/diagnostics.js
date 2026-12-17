import { open, lstat, realpath, readdir } from 'node:fs/promises'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'
import { arch, platform, release, homedir } from 'node:os'
import { deflateRawSync, crc32 } from 'node:zlib'

const MAX_FILE = 512 * 1024, MAX_TOTAL = 3 * 1024 * 1024
const secretKey = /^(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|client.?id|client.?secret|.*(?:api.?key|token|credential|nonce)|code|state)$/iu
const contentKey = /^(?:messages|prompt|input|output|requestBody|responseBody|body|content|arguments|bootstrap)$/iu

// JSON, Node's inspected objects and plain headers all occur in crash reports.
// Consume complete quoted/container values, including multiline bodies.
function redactFields(text) {
  const fields = /(?<![\w.-])(["']?(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|client[_-]?id|client[_-]?secret|[\w.-]*(?:api[_-]?key|token|credential|nonce)|code|state|messages|prompt|input|output|requestBody|responseBody|body|content|arguments|bootstrap)["']?\s*[:=]\s*)/giu
  let result = '', cursor = 0, match
  while ((match = fields.exec(text))) {
    const start = fields.lastIndex, stack = []
    let end = start, quote = '', escaped = false
    const structured = ['"', "'", '`', '{', '['].includes(text[start])
    for (; end < text.length; end++) {
      const char = text[end]
      if (!structured) { if (/[\r\n,;}&]/u.test(char)) break; continue }
      if (quote) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === quote) {
          quote = ''
          if (!stack.length) {
            // util.inspect renders long multiline strings as quoted fragments.
            const continuation = text.slice(end + 1).match(/^\s*\+\s*(['"`])/u)
            if (continuation) { quote = continuation[1]; end += continuation[0].length }
            else { end++; break }
          }
        }
      } else if (['"', "'", '`'].includes(char)) quote = char
      else if (char === '{' || char === '[') stack.push(char)
      else if (char === '}' || char === ']') { stack.pop(); if (!stack.length) { end++; break } }
    }
    result += text.slice(cursor, match.index) + match[0] + '[REDACTED]'
    cursor = end; fields.lastIndex = end
  }
  return result + text.slice(cursor)
}

/** Local support data only; never read the credential vault or session bodies. */
export function redactDiagnostic(text, paths = {}) {
  let result = String(text)
  // Structured log records can contain complete request/response bodies.
  result = result.split(/\r?\n/u).map(line => {
    const offset = line.indexOf('{')
    if (offset < 0) return line
    try {
      const value = JSON.parse(line.slice(offset))
      return line.slice(0, offset) + JSON.stringify(value, (key, child) =>
        secretKey.test(key) || contentKey.test(key) ? '[REDACTED]' : child)
    } catch { return line }
  }).join('\n')
  // Covers plain headers, JSON (including multiline records), URLs and env syntax.
  result = redactFields(result)
    .replace(/([?&](?:client[_-]?id|code|state|key|secret|signature|sig|password|[^=&\s]*(?:token|credential))=)[^&#\s"']*/giu, '$1[REDACTED]')
    .replace(/\bBearer\s+[^\s,"';}]+/giu, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]+/gu, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gu, '[REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/giu, '$1[REDACTED]@')
    .replace(/(["']?(?:messages|prompt|requestBody|responseBody|bootstrap)["']?\s*[:=]\s*).*$/gimu, '$1[REDACTED]')
  for (const [label, path] of Object.entries({ ...paths, USERPROFILE: homedir() }).filter(([, path]) => path).sort((a, b) => b[1].length - a[1].length)) {
    for (const spelling of new Set([path, path.replaceAll('\\', '/'), path.replaceAll('\\', '\\\\')])) {
      result = result.replace(new RegExp(spelling.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'giu'), `<${label}>`)
    }
  }
  return result
}

const inside = (root, target) => { const rel = relative(root, target); return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) }
export async function boundedFile(root, name, limit, tail = true) {
  if (!root) return { status: 'unavailable' }
  const path = resolve(root, name)
  if (!inside(resolve(root), path)) return { status: 'outside-root' }
  try {
    const canonicalRoot = await realpath(root), canonical = await realpath(path), info = await lstat(path)
    if (!inside(canonicalRoot, canonical) || !info.isFile() || info.isSymbolicLink()) return { status: 'not-regular' }
    if (!tail && info.size > limit) return { status: 'too-large', bytes: info.size }
    const file = await open(path, 'r')
    try {
      const start = tail ? Math.max(0, info.size - limit) : 0
      const bytes = Buffer.alloc(Math.min(limit, info.size))
      const { bytesRead } = await file.read(bytes, 0, bytes.length, start)
      let body = bytes.subarray(0, bytesRead).toString('utf8')
      // Drop a partial first line rather than breaking Unicode or secret redaction.
      if (start) body = '[earlier log content omitted]\n' + body.slice(body.indexOf('\n') < 0 ? body.length : body.indexOf('\n') + 1)
      return { status: 'included', bytes: info.size, modifiedAt: info.mtime.toISOString(), truncated: start > 0, body }
    } finally { await file.close() }
  } catch (error) { return { status: error.code === 'ENOENT' ? 'missing' : 'unreadable', code: error.code || 'READ_ERROR' } }
}

/** Small, bounded standard ZIP; no shell, external archiver or extra dependency. */
export function diagnosticZip(entries) {
  const chunks = [], directory = []; let offset = 0
  for (const [name, body] of entries) {
    const filename = Buffer.from(name), bytes = Buffer.from(body), compressed = deflateRawSync(bytes), checksum = crc32(bytes)
    const local = Buffer.alloc(30), central = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(33, 12)
    local.writeUInt32LE(checksum, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(filename.length, 26)
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10); central.writeUInt16LE(33, 14)
    central.writeUInt32LE(checksum, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42)
    chunks.push(local, filename, compressed); directory.push(central, filename); offset += local.length + filename.length + compressed.length
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, central, end])
}

const select = (value, keys) => Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]))
const crashName = /^crash-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(?:host|web-boot|renderer|main)\.log$/u
const phases = new Set(['idle','checking','available','downloading','verifying','installing','ready','error'])
const version = /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|test|dev|nightly)(?:\.\d+)*)?$/u
const errorCodes = new Set(['ETIMEDOUT','ENOSPC','ERR_INTERNET_DISCONNECTED','ERR_CONNECTION_RESET',
  'ERR_CONNECTION_CLOSED','ERR_NAME_NOT_RESOLVED','ERR_UPDATER_INVALID_SIGNATURE','ERR_UPDATER_CHECKSUM_MISMATCH',
  'ECONNRESET','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','EACCES','EPERM','EBUSY','UNCLASSIFIED'])
const validErrorCode = code => typeof code === 'string' && (errorCodes.has(code) || /^ERR_[A-Z0-9_]{2,48}$/u.test(code) || /^HTTP_[1-5]\d\d$/u.test(code))

// Local files can be edited after an update. Export only the native writer's public fields.
function updateEvent(line) {
  let row
  try { row = JSON.parse(line) } catch { return }
  if (!row || !phases.has(row.phase) || typeof row.time !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(row.time) || typeof row.version !== 'string' || !version.test(row.version)) return
  const result = { time:row.time, version:row.version, phase:row.phase }
  if (typeof row.targetVersion === 'string' && version.test(row.targetVersion)) result.targetVersion = row.targetVersion
  if (Number.isInteger(row.percent) && row.percent >= 0 && row.percent <= 100) result.percent = row.percent
  if (['check','download','install','configuration'].includes(row.failedOperation)) result.failedOperation = row.failedOperation
  if (validErrorCode(row.errorCode)) result.errorCode = row.errorCode
  return result
}

/** Collect official crash reports and already-public runtime facts; never open configuration or session files. */
export async function exportDiagnostics({logs, home, inventory, importStatus, contentUpdate}) {
  const paths = {DSH_HOME:home, LOGS:logs}, entries = [], files = []
  const generatedAt = new Date().toISOString()
  let remaining = MAX_TOTAL
  const addJSON = (name, value) => {
    const text = JSON.stringify(value, (_key, child) => typeof child === 'string' ? redactDiagnostic(child, paths) : child, 2)
    entries.push([name, text]); return text
  }
  addJSON('components.json', {
    release:select(inventory.release, ['productVersion','dshVersion','dshCommit','nodeVersion','pnpmVersion','packageFlavor','distributionMode']),
    components:inventory.components.map(row => select(row, ['id','category','version','status','source'])),
  })
  addJSON('import-status.json', select(importStatus, ['state','total','completed','imported','skipped','conflicts','files','failed','excluded']))
  let crashes = []
  if (!logs) files.push({name:'logs',status:'unavailable'})
  else {
    try { crashes = (await readdir(logs)).filter(name => crashName.test(name)).sort().reverse().slice(0, 5) }
    catch (error) { files.push({name:'logs',status:error.code === 'ENOENT' ? 'missing' : 'unreadable',code:error.code || 'READ_ERROR'}) }
  }
  for (const name of crashes) {
    // Never tail an arbitrary multiline record: it could lose the field name
    // needed for redaction. Oversized reports are explicitly omitted.
    const {body, ...health} = await boundedFile(logs, name, Math.min(MAX_FILE, remaining), false)
    files.push({name:'logs/'+name,...health})
    if (body !== undefined) {
      remaining -= Buffer.byteLength(body)
      entries.push(['logs/'+name, redactDiagnostic(body, paths)])
    }
  }
  if (contentUpdate) addJSON('content-update-status.json', select(contentUpdate,
    ['state','policy','revision','availableRevision','highestRevision','downloadedBytes','totalBytes','awaitingConfirmation','restartRequired']))
  const events = []
  for (const name of ['operations.previous.jsonl','operations.jsonl']) {
    const { body, ...health } = await boundedFile(logs, 'campus-updates/' + name, 32 * 1024, false)
    const file = { name:'campus-updates/' + name, ...health }
    if (body !== undefined) {
      const lines = body.split(/\r?\n/u).filter(Boolean)
      const records = lines.map(updateEvent).filter(Boolean)
      events.push(...records)
      file.omittedRecords = lines.length - records.length
    }
    files.push(file)
  }
  addJSON('update-status.json', { currentVersion:inventory.release.productVersion, events })
  const report = addJSON('summary.json', {schemaVersion:1,generatedAt,product:'TokenWorks',shell:'electron',
    system:{platform:platform(),arch:arch(),release:release(),node:process.versions.node}, files,
    privacy:{includesRedactedCrashReports:true,includesCredentialStore:false,includesConfiguration:false,includesSessionBodies:false,includesProjectFiles:false},
  })
  entries.push(['README.txt', '词元工坊故障诊断包 / TokenWorks diagnostics\n\n包含公开版本、组件就绪状态、导入计数、更新阶段和至多五份脱敏崩溃报告。缺失、读取失败和过大文件见 summary.json。\n不读取签名配置、凭据、浏览器资料、会话、附件或项目文件；诊断包只下载到本机，不自动上传。分享前请检查日志中是否仍有需要隐藏的业务信息。\nIncludes public versions, component readiness, import counts, update phases and up to five redacted crash reports. See summary.json for omitted files. Configuration, credentials, browser data, conversations and project files are not read. No automatic upload. Review before sharing.\n'])
  return {filename:`TokenWorks-diagnostics-${generatedAt.replace(/[-:]/gu,'').replace(/\.\d+Z$/u,'Z')}.zip`,archive:diagnosticZip(entries).toString('base64'),report}
}
