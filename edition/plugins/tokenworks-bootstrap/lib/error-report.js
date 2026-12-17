// 错误上报：默认开启，「设置 → 通用」可关闭；只发到学校服务器（ai-bootstrap 的 /report）。
//
// 不改核心，只读本机已有的记录，从中提取「事件类型 + 原因码」：
//   - 日志目录里崩溃报告的文件名（crash-<时间>-<host|web-boot|renderer|main>.log），以及报告开头
//     「exited with <退出码> (<固定说明>」这一处：只取退出码和外部结束/原生崩溃/内存不足三个固定词；
//     没有退出说明的（主进程、界面报错）取 error 段第一行，同样只留错误码或指纹；
//   - 更新器的 update-trace.jsonl（Windows 在线更新的失败、回退、增量更新回落）；
//   - 外壳写的 Host 输出（0.2.109 外壳是 desktop-host.log，现只读新外壳的 tokenworks-host.log）里的启动阶段记录
//     （启动失败、启动慢、启动中途被关掉）和几类已知错误行
//     （GPU 进程退出、界面无响应、界面内存过高/系统内存不足、后台更新失败）。
// 模型平台超时由 gateway-failures 在进程内交给 note()，不读日志。
// DSH 新底座（0.2.201 起）没有上面后两类日志，改读外壳写在 Electron 日志目录里的两份固定字段记录：
//   - campus-diagnostics/：启动开始/就绪/失败、GPU 进程退出、界面无响应、界面内存档位、后台服务不可用
//     （0.2.204 起：会话控制器起不来时，只带它缺的服务名，如 sessionController:agents/sessionQuery）；
//   - campus-updates/：软件更新状态，出错时只有失败环节和固定错误分类。
// Windows 安装程序（手动安装和应用内更新都走它）失败时在 %LOCALAPPDATA%\tokenworks-desktop-updater\installer-logs
// 留一份报告：只取文件名里的失败环节（解压 extract / 替换目录 directory）和时间，以及报告开头的 Windows 错误码或解压结果码；解压失败再从 7-Zip 输出里认出固定的原因词（占用、拒绝访问、磁盘满、安装包损坏等）。
// 新底座的崩溃报告头带 phase，启动途中（Host 还没就绪）的记为启动失败；必需插件没起来时另报是哪些插件
// （startup-plugin 事件，只有随包和官方作用域的包名、版本和条目 id，用户自装的记 user-plugin，见 startupPluginEvents）。
// 认不出的报错只发「other-」加 6 位指纹：去掉路径、数字和非 ASCII 字符后取 SHA-256 前缀，
// 同一种报错指纹相同，便于归类，原文不外发；去掉后什么也不剩的纯中文报错记为 other-zh。
// 发出去的只有类型、原因码、次数、时间、版本、系统及版本、架构和随机安装 ID。原因码只取阶段名、
// 系统错误码（如 ECONNRESET、0xC0000005）和固定词，日志原文、路径、用户名、对话都不会进入上报。
// 登录后经 dsh-oidc 带令牌，服务端只换成 sub_hash；未登录也照样上报。

import { createHash, randomUUID } from 'node:crypto'
import { open, readFile, readdir, stat } from 'node:fs/promises'
import { arch, release } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from './atomic-write.mjs'

/** 外壳写 Host 输出的文件名，与补丁 apps/desktop/src/host-log.ts 的 HOST_LOG_NAME 一致。 */
const HOST_LOG_NAME = 'tokenworks-host.log'

export const FIRST_REPORT_DELAY_MS = 60_000
export const REPORT_INTERVAL_MS = 30 * 60_000
// 首次开启时只补报一周内有时间戳的记录（崩溃、更新），日志从当前末尾开始读。
export const BACKFILL_MS = 7 * 86_400_000
export const SLOW_START_MS = 60_000
const MAX_BATCH = 20, MAX_PENDING = 100, DAILY_LIMIT = 50, MAX_READ = 1 << 20
// Host 与界面的崩溃报告读到的长度：启动诊断的插件清单在 error 段里，等服务的插件可能上百行；
// Host 退出时 error 段带最多 64K 字符的 stderr 尾部（中文按 UTF-8 至多 3 字节），致命输出在它的最后。
const CRASH_HEAD_BYTES = 256 * 1024

const LABEL = /^[A-Za-z0-9_.:/-]{1,64}$/
const VERSION = /^[0-9A-Za-z.+-]{1,64}$/
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const label = value => typeof value === 'string' && LABEL.test(value) ? value : 'other'
const version = value => typeof value === 'string' && VERSION.test(value) ? value : undefined
const time = value => typeof value === 'string' && TIME.test(value) ? value : undefined

// 系统错误码白名单：大写单词也可能是路径里的用户名，不能按形状猜。
const ERRNO = new Set(['ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'EPIPE', 'ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'EEXIST', 'ENOSPC', 'EMFILE', 'EROFS', 'EXDEV', 'EISDIR', 'ENOTDIR', 'ENOTEMPTY', 'EIO',
  'EADDRINUSE', 'ENOMEM', 'ENFILE', 'ELOOP', 'ENAMETOOLONG', 'EINVAL', 'EFBIG', 'ETXTBSY', 'EAGAIN', 'ENOTSUP', 'ENOTCONN', 'EDQUOT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'])

// 更新模块已知的中文报错 → 固定词。只做匹配，原文不外发。
const PHRASES = [
  [/更新清单|appcast/i, 'manifest'],
  [/不是本发行版|不一致/, 'mismatch'],
  [/更新地址/, 'feed-url'],
  [/未配置软件更新|更新组件不可用|native bridge/i, 'unavailable'],
  [/正在处理|busy/i, 'busy'],
  [/unknown error/i, 'unknown'],
  // Windows 更新器、外壳的固定中文提示与系统中文报错。
  [/找不到|不存在|缺少/, 'missing'],
  [/正在使用|占用|另一个程序/, 'in-use'],
  [/已退出/, 'exited'],
  [/渠道|版本线/, 'channel'],
  [/无效|格式/, 'invalid'],
  [/过大|超出大小/, 'too-large'],
  // 启动失败的英文报错（新底座的崩溃报告）：只归到固定词，原文不外发。排在中文提示之后，越具体的越靠前。
  [/cannot find (?:module|package)|module not found/i, 'module-missing'],
  [/unexpected token|unexpected end of|is not valid json|json\.parse|invalid json/i, 'bad-json'],
  [/database is locked|database disk image|not a database|sqlite/i, 'database'],
  [/already (?:running|in use)|address in use|lock ?file|is locked|could not acquire/i, 'locked'],
  [/failed to (?:load|install|enable) (?:plugin|bundle)|incompatible (?:plugin|bundle|version)/i, 'plugin'],
  [/schema|migrat/i, 'schema'],
  [/\bspawn\b|child process|failed to (?:start|launch)/i, 'spawn'],
]
// 标准错误类型名是固定词表，放进认不出的指纹里，至少能看出是哪一类。
const ERROR_CLASS = /^(?:Uncaught )?(TypeError|RangeError|ReferenceError|SyntaxError|AggregateError|AssertionError|AbortError|TimeoutError|DOMException)\b/

// Mac 更新由 Sparkle 报错，原文为「描述: 原因 (错误域 代码: 底层描述)」；中文系统里描述都是中文，
// 只有错误域和代码可用，如 SUSparkleErrorDomain 2001（下载失败）、NSURLErrorDomain -1009（未联网）。
const APPLE_DOMAINS = { SUSparkleErrorDomain: 'sparkle', NSURLErrorDomain: 'url', NSPOSIXErrorDomain: 'posix',
  NSCocoaErrorDomain: 'cocoa', kCFErrorDomainCFNetwork: 'cfnetwork', NSOSStatusErrorDomain: 'osstatus' }

/** 从错误信息里只取可公开的错误码；取不到时用固定词，绝不回传原文。 */
export function errorCode(message) {
  const text = String(message ?? '')
  const known = text.match(/\b[A-Z][A-Z0-9_]{2,}\b/g)?.find(word => ERRNO.has(word))
  if (known) return known
  const apple = /\b(SUSparkleErrorDomain|NSURLErrorDomain|NSPOSIXErrorDomain|NSCocoaErrorDomain|kCFErrorDomainCFNetwork|NSOSStatusErrorDomain) (-?\d{1,6})\b/.exec(text)
  if (apple) return `${APPLE_DOMAINS[apple[1]]}:${apple[2]}`
  // SQLITE_ 前缀后面只会是 SQLite 自己的结果码，不是路径或用户名。
  const node = /\b(ERR_[A-Z0-9_]{2,60})\b/.exec(text) ?? /\b(SQLITE_[A-Z_]{2,40})\b/.exec(text) ?? /\b(0x[0-9A-Fa-f]{8})\b/.exec(text)
  if (node) return node[1]
  // 更新与启动的报错多是中文，状态码写在全角括号里，如「更新清单下载失败（404）」。
  const status = /\b(?:HTTP|status)\s*(\d{3})\b/i.exec(text) ?? /[(（](\d{3})[)）]/.exec(text)
  if (status) return `http-${status[1]}`
  if (/timed? ?out|超时/i.test(text)) return 'timeout'
  if (/access is denied|permission denied|operation not permitted|拒绝访问|没有权限/i.test(text)) return 'access-denied'
  if (/signature|integrity|checksum|sha256|签名|校验/i.test(text)) return 'integrity'
  if (/no space|disk full|磁盘空间/i.test(text)) return 'disk-full'
  if (/fetch failed|network|socket|dns|网络|连接/i.test(text)) return 'network'
  // Go 写的 Windows 更新器报 net/http 原文，如 `Get "…": dial tcp: lookup id.ustc.edu.cn: no such host`。
  if (/no such host|getaddrinfo|server misbehaving/i.test(text)) return 'dns'
  if (/proxyconnect/i.test(text)) return 'proxy'
  if (/\bEOF\b|wsarecv|wsasend|connectex|connection reset|forcibly closed|connection (?:was )?aborted/i.test(text)) return 'network'
  // 启动途中用户关了窗口，不是故障。
  if (/shutting down/i.test(text)) return 'shutdown'
  if (/deadline exceeded/i.test(text)) return 'timeout'
  for (const [pattern, code] of PHRASES) if (pattern.test(text)) return code
  if (!text.trim()) return 'other'
  // 去掉中文后什么也不剩的报错，指纹都一样，直接标成中文报错。
  const kind = ERROR_CLASS.exec(text.trim())?.[1]
  return shape(text) ? `other-${kind ? `${kind}-` : ''}${fingerprint(text)}` : 'other-zh'
}

const shape = text => String(text).replace(/(?:[A-Za-z]:)?[\\/][^\s'"]*/g, ' ').replace(/[^A-Za-z ]+/g, ' ')
  .replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 200)

/** 报错的形状指纹：路径、数字、非 ASCII（中文用户名、文件名）都先去掉，只剩英文措辞。 */
export function fingerprint(text) {
  return createHash('sha256').update(shape(text)).digest('hex').slice(0, 6)
}

// Chromium 的内存不足异常（kOomExceptionCode）和 Windows 的 STATUS_NO_MEMORY。
const OOM_STATUS = new Set(['0xE0000008', '0xC0000017'])
// crashpad 没连上崩溃处理程序时结束进程用的码（kTerminationCodeCrashNoDump / SnapshotFailed / NotConnectedToHandler）。
// Host 是 Electron 以 Node 模式跑的（ELECTRON_RUN_AS_NODE），底座没有启动 crashReporter，Host 里的原生致命错误
// （V8 内存耗尽、断言失败、访问违例）在 Windows 上常以 0xFFFF7003 退出，退出码看不出是哪种：再看 stderr 末尾的致命输出。
const CRASHPAD_STATUS = new Set(['0xFFFF7001', '0xFFFF7002', '0xFFFF7003'])
// V8/Node 致命错误的固定措辞：内存类（堆或进程内存耗尽、数组/表大小超限）与其余致命错误（V8 断言、FATAL ERROR、Node 断言）。
const V8_OOM = /Reached heap limit|JavaScript heap out of memory|Fatal (?:process|JavaScript) out of memory|process out of memory|Fatal JavaScript invalid size error|invalid table size Allocation failed|invalid array length Allocation failed/i
const V8_FATAL = /^#\s*Fatal error in |^#?\s*(?:Debug )?[Cc]heck failed: |^\s*FATAL ERROR: |Assertion failed: |^\s*# ?node::Assert/m
/** 致命输出在 stderr 的最后：只看 error 段末尾 16K 字符，前面插件的普通输出不算。 */
const ERROR_TAIL_CHARS = 16 * 1024
function errorTail(text) {
  const start = text.search(/^--- error ---$/m)
  if (start < 0) return text.slice(-ERROR_TAIL_CHARS)
  const section = text.slice(start)
  const end = section.slice(1).search(/^--- .* ---$/m)
  return (end < 0 ? section : section.slice(0, end + 1)).slice(-ERROR_TAIL_CHARS)
}

/**
 * 崩溃报告开头的退出说明 → 「外部结束/原生崩溃/内存不足/退出」与退出码（Windows 状态码按十六进制）。
 * 没有退出说明的（主进程、界面报错）取 error 段第一行，按 errorCode 只留错误码或指纹。
 */
export function crashDetail(head) {
  const text = String(head ?? '')
  // 新底座：界面进程退出写成「Desktop renderer exited: <Electron 的固定原因词>」；Host 被信号结束时没有退出码。
  const renderer = /Desktop renderer exited: ([a-z-]{1,32})/.exec(text)
  if (renderer) return renderer[1]
  if (/dsh desktop host stopped/.test(text)) return 'stopped'
  const exit = /exited with (?:code )?(-?\d+)/.exec(text), signal = /\b(SIG[A-Z]{2,8})\b/.exec(text)
  const n = exit ? Number(exit[1]) : NaN
  const code = signal ? signal[1] : Number.isSafeInteger(n) ? (n > 0xFFFF || n < 0 ? `0x${(n >>> 0).toString(16).toUpperCase().padStart(8, '0')}` : String(n)) : ''
  // 退出码在报告里是十进制（3758096392），换成十六进制后再认内存不足的两个状态码。
  const tail = exit || signal ? errorTail(text) : ''
  const kind = /heap out of memory|out of memory|\boom\b|0xE0000008|0xC0000017/i.test(text) || OOM_STATUS.has(code) || V8_OOM.test(tail) ? 'oom'
    : /ended from outside the app/.test(text) ? 'external'
    : V8_FATAL.test(tail) ? 'v8-fatal'
    : /native crash/.test(text) || CRASHPAD_STATUS.has(code) ? 'native' : exit || signal ? 'exit' : ''
  if (!kind) {
    const error = /^--- error ---\r?\n(.*)$/m.exec(text)?.[1]?.trim()
    return error ? errorCode(error) : ''
  }
  return code ? `${kind}/${code}` : kind
}

// 启动失败时是哪个插件：Host 的启动诊断（app-boot startupDiagnostic）和界面的 web boot 诊断都写进崩溃报告的 error 段，
// 补丁 startup-error.ts 又在第二行补上因不兼容被停用的插件。这里只认这几种固定格式的行，取包名（被停用的带版本）
// 和条目 id，失败原因、堆栈、路径一概不读。另发成 startup-plugin 事件，原因码形如：
//   host/failed/<包名>        Failed plugins 段里的插件（必需与否都报：必需插件往往是在等它提供的服务）
//   host/waiting/<条目 id>     等服务而没起来的必需插件（诊断里只有条目 id，没有包名）
//   host/incompatible/<包名>:<版本>   因与这一版底座不兼容被停用的插件
//   web-boot/failed/<包名>、web-boot/waiting/<包名>   界面里没起来的必需条目
// 原因码不能有 @：带作用域的包名去掉开头的 @（剩下的部分含 / 就是带作用域的）；版本去掉 + 之后的构建号。
// 用户自装、自写的插件名是用户起的，与 service-unavailable 一样记成 user-plugin：只有随包的包和官方作用域
// （@deepseek-ai、@ustc）的包报名字；条目 id 在用户自装条目里的也记 user-plugin。每类至多 3 个，总共至多 8 个，
// 放不下的记一条 <来源>/more。
const DIAG_FAILED = /^Failed plugins \(\d+\):$/
const DIAG_WAITING = /^Plugins waiting for services \(\d+\):$/
const DIAG_PACKAGE = /^ {4}Package: (\S+)$/
const DIAG_ENTRY = /^ {2}(\S+)( \(required\))?(?: {2,}\S.*)?$/
const DIAG_INCOMPATIBLE = /^Plugins disabled as incompatible with this version \((\d+)\): (.*)$/
const WEB_ENTRY = /^(\S+?)( \(required\))?: (pending \(waiting for |.)/
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const OFFICIAL_SCOPE = /^@(?:deepseek-ai|ustc)\//
const ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/
const PLUGIN_REASON = /^[A-Za-z0-9_.:/-]{1,80}$/
const PER_KIND = 3, PER_FAILURE = 8

/** 包名能不能报：随包的、官方作用域的报原名，其余（用户自装、本地路径、地址）一律 user-plugin。 */
function packageLabel(name, bundled) {
  if (typeof name !== 'string' || name.length > 64 || !PACKAGE.test(name)) return 'user-plugin'
  if (!bundled.has(name) && !OFFICIAL_SCOPE.test(name)) return 'user-plugin'
  return name.replace(/^@/, '')
}

/** web boot 的条目名是包名，可能带子路径（@scope/pkg/client）：只取包名部分。 */
function packageOf(spec) {
  const parts = String(spec).split('/')
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/**
 * 启动失败的崩溃报告 → startup-plugin 事件。
 * @param {string} head 崩溃报告开头（含 error 段）。
 * @param {'host'|'web-boot'} source 报告来源。
 * @param {{ userEntries?: Set<string>, bundled?: Set<string> }} [names] 用户自装条目 id、随包包名。
 * @returns {{ type: 'startup-plugin', reason: string }[]}
 */
export function startupPluginEvents(head, source, { userEntries = new Set(), bundled = new Set() } = {}) {
  const text = String(head ?? '')
  const start = text.search(/^--- error ---$/m)
  if (start < 0) return []
  const lines = text.slice(start).split(/\r?\n/).slice(1)
  const end = lines.findIndex(line => /^--- .* ---$/.test(line))
  const error = end < 0 ? lines : lines.slice(0, end)
  const found = { failed: [], waiting: [], incompatible: [] }
  const extra = { failed: 0, waiting: 0, incompatible: 0 }
  const add = (kind, value) => { if (!found[kind].includes(value)) found[kind].push(value) }
  if (source === 'host' && /required plugins? did not activate/.test(error[0] ?? '')) {
    let section = ''
    for (const line of error) {
      const incompatible = DIAG_INCOMPATIBLE.exec(line)
      if (incompatible) {
        const listed = incompatible[2].replace(/, \+\d+ more$/, '').split(', ')
        for (const item of listed) {
          const at = item.lastIndexOf('@')
          if (at <= 0) continue
          const name = packageLabel(item.slice(0, at), bundled)
          const ver = item.slice(at + 1).split('+')[0]
          add('incompatible', name === 'user-plugin' || !/^[0-9A-Za-z.-]{1,32}$/.test(ver) ? name : `${name}:${ver}`)
        }
        extra.incompatible += Math.max(0, Number(incompatible[1]) - listed.length)
        continue
      }
      if (DIAG_FAILED.test(line)) { section = 'failed'; continue }
      if (DIAG_WAITING.test(line)) { section = 'waiting'; continue }
      // 诊断之后是这条报错自己的堆栈；失败原因里的堆栈多缩进 4 格，不会在这里截断。
      if (/^ {4}at /.test(line)) break
      if (line === '' && section === 'waiting') { section = ''; continue }
      if (section === 'failed') {
        const pkg = DIAG_PACKAGE.exec(line)
        if (pkg) add('failed', packageLabel(pkg[1], bundled))
      } else if (section === 'waiting') {
        const entry = DIAG_ENTRY.exec(line)
        if (!entry || entry[1] === 'Plugin' || !entry[2]) continue
        add('waiting', userEntries.has(entry[1]) ? 'user-plugin' : ENTRY_ID.test(entry[1]) ? entry[1] : 'other')
      }
    }
  } else if (source === 'web-boot' && /^(?:\w*Error: )?web boot: \d+ required entr(?:y|ies) did not activate/.test(error[0] ?? '')) {
    for (const line of error.slice(1)) {
      if (/^\s+at /.test(line)) break
      const entry = WEB_ENTRY.exec(line)
      if (!entry || !entry[2]) continue
      add(entry[3] === 'pending (waiting for ' ? 'waiting' : 'failed', packageLabel(packageOf(entry[1]), bundled))
    }
  }
  const events = []
  let dropped = 0
  for (const kind of ['failed', 'waiting', 'incompatible']) {
    found[kind].forEach((value, index) => {
      const reason = `${source}/${kind}/${value}`
      if (index < PER_KIND && events.length < PER_FAILURE && PLUGIN_REASON.test(reason)) events.push({ type: 'startup-plugin', reason })
      else dropped++
    })
    dropped += extra[kind]
  }
  if (dropped > 0) events.push({ type: 'startup-plugin', reason: `${source}/more` })
  return events
}

const CRASH = /^crash-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-(host|web-boot|renderer|main)\.log$/

/** 崩溃报告：只看文件名（时间与进程类型）。 */
export function crashEvents(names, after = '') {
  return names.filter(name => CRASH.test(name) && name > after).sort().map(name => {
    const [, day, h, m, s, ms, kind] = CRASH.exec(name)
    return { type: 'crash', reason: kind, time: `${day}T${h}:${m}:${s}.${ms}Z`, name }
  })
}

const INSTALLER = /^(extract|directory)-failure-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.log$/

/**
 * 安装程序的失败报告：文件名里是本机时间，换成 UTC。游标为「时间 文件名」，同一秒的两份报告也分得开；
 * 只存了时间的游标（首次开启时的回溯起点）比同一秒的任何报告都小。
 */
export function installerEvents(names, after = '') {
  const events = []
  for (const name of names) {
    const match = INSTALLER.exec(name)
    if (!match) continue
    const [, kind, y, mo, d, h, mi, sec] = match
    const at = new Date(+y, +mo - 1, +d, +h, +mi, +sec)
    if (Number.isNaN(at.getTime())) continue
    const time = at.toISOString(), cursor = `${time} ${name}`
    if (cursor > after) events.push({ type: 'install-failed', reason: kind, time, name, cursor })
  }
  return events.sort((a, b) => a.cursor.localeCompare(b.cursor))
}

/**
 * 报告开头的固定行，路径等其他内容不读。替换目录取「Windows error: 32」→ 32；解压的「Result:」有三种写法
 * （extract-report.h DescribeResult）：7-Zip 退出码 → exit-2，启动 7-Zip 的 Windows 错误 → win-5，异常状态 → 0xC0000005。
 */
export function installerDetail(kind, head) {
  if (kind === 'directory') return /^Windows error: (\d{1,10})\b/m.exec(head)?.[1] ?? ''
  // 行尾是 \r\n；Windows 错误的说明文字可能很长，只看开头。
  const result = /^Result: ([^\r\n]*)/m.exec(head)?.[1] ?? ''
  let match
  if ((match = /^7-Zip exit code (\d{1,3})\b/.exec(result))) {
    const cause = sevenZipCause(head)
    return cause ? `exit-${match[1]}/${cause}` : `exit-${match[1]}`
  }
  if ((match = /^Windows error (\d{1,10}) while running 7-Zip/.exec(result))) return `win-${match[1]}`
  if ((match = /^7-Zip terminated with status (0x[0-9A-Fa-f]{1,8})\b/.exec(result))) return match[1]
  return ''
}

// 7-Zip 的固定提示（英文）和它转述的 Windows 系统错误（随系统语言，中英文都认）→ 固定词。
// 越具体的越靠前：系统原因先于「打不开输出文件」这类笼统的说法。
const SEVEN_ZIP_CAUSES = [
  [/being used by another process|正在使用此文件|另一个程序正在使用/i, 'in-use'],
  [/access is denied|拒绝访问/i, 'access-denied'],
  [/not enough space on the disk|disk is full|磁盘空间不足|磁盘已满/i, 'disk-full'],
  [/filename or extension is too long|path is too long|文件名或扩展名太长|路径太长/i, 'path-too-long'],
  [/can'?t allocate required memory|not enough memory|内存不足/i, 'memory'],
  [/virus|potentially unwanted software|病毒|潜在的垃圾软件/i, 'antivirus'],
  [/can ?not open (?:the )?file as .*archive|is not archive/i, 'not-archive'],
  [/unexpected end of (?:data|archive)|headers error|data error|crc failed|unsupported method|there are some data after the end/i, 'corrupt'],
  [/can ?not open output file|cannot create|can ?not open (?:the )?file/i, 'open-file'],
]

/** 只看「7-Zip output:」之后的内容（前面是安装包和目标目录的路径），只回固定词，原文不外发。 */
export function sevenZipCause(text) {
  const marker = String(text ?? '').indexOf('7-Zip output:')
  if (marker < 0) return ''
  const output = String(text).slice(marker)
  for (const [pattern, cause] of SEVEN_ZIP_CAUSES) if (pattern.test(output)) return cause
  return ''
}

const TRACE_TYPES = {
  'apply-failed': 'update-failed', 'health-failed': 'update-failed', 'stop-failed': 'update-failed',
  'runtime-access-denied': 'update-failed', 'rollback-failed': 'update-failed',
  'rollback-complete': 'update-rolled-back', 'delta-fallback': 'update-delta-fallback',
}

/** update-trace.jsonl：只取失败、回退和增量回落几类阶段。 */
export function traceEvents(text, after = '') {
  const events = []
  for (const line of text.split(/\r?\n/)) {
    let record
    try { record = JSON.parse(line) } catch { continue }
    const type = TRACE_TYPES[record?.stage], at = time(record?.time)
    if (!type || !at || at <= after) continue
    const reason = type === 'update-failed' ? `${record.stage}/${errorCode(record.detail)}`
      : type === 'update-delta-fallback' ? errorCode(record.detail) : record.stage
    events.push({ type, reason, time: at, version: version(record.version) })
  }
  return events
}

// 新底座 campus-updates 的固定错误分类（见 DSH update-journal.ts）→ 与旧版一致的原因词。
const UPDATE_CODES = {
  ERR_NAME_NOT_RESOLVED: 'dns', ETIMEDOUT: 'timeout', ERR_INTERNET_DISCONNECTED: 'network', ERR_CONNECTION_RESET: 'network',
  ERR_CONNECTION_CLOSED: 'network', ERR_UPDATER_INVALID_SIGNATURE: 'integrity', ERR_UPDATER_CHECKSUM_MISMATCH: 'integrity', ENOSPC: 'disk-full',
}
const UPDATE_OPERATIONS = new Set(['check', 'download', 'install', 'configuration'])
// 0.2.203 起外壳还记下其他 Chromium/更新器错误名（ERR_*）、HTTP 状态码和几种系统错误码，都是固定标识，照原样上报。
const UPDATE_CODE_SHAPE = /^(?:ERR_[A-Z0-9_]{2,48}|HTTP_[1-5]\d\d)$/
// 0.2.208 起外壳把更新流程自己的报错（如安装前「task inspection timed out」）也记成固定码，原来都是 UNCLASSIFIED，上报成 other。
const UPDATE_FLOW_CODES = new Set(['TASK_INSPECTION_TIMEOUT', 'TASK_LOCK_SUPERSEDED', 'TASK_SERVICES_UNAVAILABLE', 'HOST_STOPPING',
  'HOST_CONTROL_MISMATCH', 'MAC_PREPARATION_TIMEOUT', 'PREPARATION_NOT_READY', 'ALREADY_STAGED', 'SCHOOL_INSTALLER_MISSING',
  'SCHOOL_INSTALLER_CHANGED', 'NO_CHECKED_UPDATE', 'STALE_CONFIRMATION', 'INSTALLATION_IN_PROGRESS', 'FEED_VERSION_INVALID', 'REDIRECT_REFUSED'])
// 0.3.3 起学校更新源自己的报错（School software update: <code>）记成 SCHOOL_<CODE>，原来也都是 UNCLASSIFIED。
// 名单与 tokenworks-desktop 的 software-update-*.mjs 抛出的错误码一一对应（测试核对），名单外的照旧报 other。
export const SCHOOL_UPDATE_CODES = new Set(['SCHOOL_EXPIRED', 'SCHOOL_INVALID_ARTIFACT', 'SCHOOL_INVALID_CHANNEL',
  'SCHOOL_INVALID_CHECKSUM_SIDECAR', 'SCHOOL_INVALID_EXPIRY', 'SCHOOL_INVALID_INSTALLER', 'SCHOOL_INVALID_KEY',
  'SCHOOL_INVALID_MANIFEST', 'SCHOOL_INVALID_QUALIFICATION_SOURCE', 'SCHOOL_INVALID_REDIRECT', 'SCHOOL_INVALID_SIGNATURE',
  'SCHOOL_INVALID_SOURCE', 'SCHOOL_INVALID_UPDATE_STATE', 'SCHOOL_INVALID_URL', 'SCHOOL_INVALID_VERSION', 'SCHOOL_LEGACY_INSTALLER',
  'SCHOOL_METADATA_UNAVAILABLE', 'SCHOOL_OVERSIZED_MANIFEST', 'SCHOOL_PRERELEASE_ON_STABLE', 'SCHOOL_ROLLBACK',
  'SCHOOL_STALE_RELEASE', 'SCHOOL_UNTRUSTED_ARTIFACT', 'SCHOOL_UNTRUSTED_PUBLISHER', 'SCHOOL_VERSION_REUSED', 'SCHOOL_WRONG_EDITION'])
const updateCode = code => UPDATE_CODES[code] ?? (typeof code === 'string' && (UPDATE_CODE_SHAPE.test(code) || ERRNO.has(code) ||
  UPDATE_FLOW_CODES.has(code) || SCHOOL_UPDATE_CODES.has(code)) ? code : 'other')

const records = text => text.split(/\r?\n/).flatMap(line => {
  try { const record = JSON.parse(line); return record && typeof record === 'object' ? [record] : [] } catch { return [] }
})

/**
 * campus-updates：只取出错的状态，同一错误连续重发只算一次。
 * @returns {{ events: object[], cursor: string }} cursor 为读到的最后一条记录的时间。
 */
export function updateHistoryEvents(text, after = '') {
  const events = []
  let cursor = after, previous = ''
  for (const record of records(text)) {
    const at = time(record.time)
    const key = record.phase === 'error'
      ? `${UPDATE_OPERATIONS.has(record.failedOperation) ? record.failedOperation : 'other'}/${updateCode(record.errorCode)}` : String(record.phase)
    const repeated = key === previous
    previous = key
    if (!at || at <= after) continue
    if (at > cursor) cursor = at
    if (record.phase === 'error' && !repeated) events.push({ type: 'update-failed', reason: key, time: at, version: version(record.version) })
  }
  return { events, cursor }
}

const MEMORY_BUCKETS = [[3072, '3gb'], [2048, '2gb'], [0, '1.5gb']]

const ms = value => Number.isFinite(value) && value >= 0 ? value : undefined

/**
 * 慢启动：总用时取窗口打开（没有时取 Host 就绪），超过 60 秒按档位上报，并带上最慢的阶段：
 * app（Electron 就绪）、prepare（套用版本与读取登录环境）、host（Host 启动到就绪）、window（就绪到工作区打开）。
 */
function slowStartup(startup, windowMs, at) {
  const total = windowMs ?? startup.ready
  if (!(total >= SLOW_START_MS)) return []
  const app = startup.app ?? 0, prepare = startup.prepare ?? 0
  const stages = { app, prepare, host: Math.max(0, startup.ready - app - prepare), ...windowMs === undefined ? {} : { window: Math.max(0, windowMs - startup.ready) } }
  const slowest = Object.entries(stages).reduce((best, entry) => entry[1] > best[1] ? entry : best)[0]
  return [{ type: 'startup-slow', reason: `${slowBucket(total)}/${slowest}`, time: at, version: startup.version }]
}

/**
 * campus-diagnostics。startup 是上一段读到的、还没有结果的启动（pid 与各阶段用时）：
 * 下一次启动开始时它仍没有就绪或失败，说明启动中途被关掉了；已就绪但没等到工作区打开的，按就绪时间算慢启动。
 * @returns {{ events: object[], startup: object | null, cursor: string }}
 */
export function diagnosticEvents(text, after = '', startup = null, userEntries = new Set()) {
  const events = []
  let cursor = after
  for (const record of records(text)) {
    const at = time(record.time)
    if (!at || at <= after) continue
    if (at > cursor) cursor = at
    const v = version(record.version), pid = Number.isSafeInteger(record.pid) ? record.pid : null
    if (record.event === 'startup-begin') {
      if (startup && startup.pid !== pid) {
        if (startup.ready === undefined) events.push({ type: 'startup-abandoned', reason: 'host-start', time: startup.time, version: startup.version })
        else events.push(...slowStartup(startup, undefined, startup.readyAt ?? startup.time))
      }
      startup = pid === null ? null : { pid, time: at, version: v, ...ms(record.elapsedMs) === undefined ? {} : { app: record.elapsedMs } }
    } else if (record.event === 'startup-ready') {
      if (ms(record.elapsedMs) === undefined) { if (startup?.pid === pid) startup = null; continue }
      const base = startup?.pid === pid ? startup : { pid, time: at, version: v }
      startup = pid === null ? null : { ...base, ready: record.elapsedMs, readyAt: at, ...ms(record.prepareMs) === undefined ? {} : { prepare: record.prepareMs } }
      // 记录里没有 pid（不应出现）：无法与工作区打开配对，就按就绪时间算。
      if (pid === null) events.push(...slowStartup({ ...base, ready: record.elapsedMs, prepare: ms(record.prepareMs) }, undefined, at))
    } else if (record.event === 'startup-window') {
      if (startup?.pid === pid && startup.ready !== undefined) events.push(...slowStartup(startup, ms(record.elapsedMs), at))
      if (startup?.pid === pid) startup = null
    } else if (record.event === 'startup-failed') {
      if (startup?.pid === pid) startup = null
    } else if (record.event === 'gpu-gone') {
      events.push({ type: 'gpu-gone', reason: `${label(record.reason)}/${Number.isSafeInteger(record.exitCode) ? record.exitCode : 0}`, time: at, version: v })
    } else if (record.event === 'gpu-disabled') {
      // Linux 虚拟机、WSL、容器默认关掉硬件加速，原因为 wsl / vm / no-render-node。
      events.push({ type: 'gpu-disabled', reason: label(record.reason), time: at, version: v })
    } else if (record.event === 'credentials-reset') {
      // 凭据文件断电后成了全零字节，外壳已把它挪开、让用户重新登录（campus-credentials.ts）。
      events.push({ type: 'credentials-reset', reason: '', time: at, version: v })
    } else if (record.event === 'page-unresponsive') {
      events.push({ type: 'page-unresponsive', reason: '', time: at, version: v })
    } else if (record.event === 'service-unavailable') {
      events.push({ type: 'service-unavailable', reason: serviceReason(record.service, record.missing, record.failed, userEntries), time: at, version: v })
    } else if (record.event === 'memory-high' && Number.isFinite(record.megabytes)) {
      events.push({ type: 'memory-high', reason: MEMORY_BUCKETS.find(([limit]) => record.megabytes >= limit)[1], time: at, version: v })
    }
  }
  return { events, startup, cursor }
}

const SERVICE = /^[A-Za-z][A-Za-z0-9]{0,47}$/

const FAILED_ENTRY = /^[A-Za-z][A-Za-z0-9_-]{0,23}\.[A-Za-z][A-Za-z0-9_-]{0,22}$/

/**
 * 服务名加上缺的依赖，在 64 字符内：sessionController:agents/sessionQuery；什么都不缺（它自己没起来）记 self，放不下的记 more。
 * 有启动失败的插件时再接一段「:插件.失败类别」，如 sessionController:workspaceRegistry:workspace.EPERM——缺哪个服务说不出原因，
 * 启动失败的那个插件才是。放不下时先保住第一个失败的插件，缺的服务名让位给 more。
 */
export function serviceReason(service, missing, failed, userEntries = new Set()) {
  if (typeof service !== 'string' || !SERVICE.test(service)) return 'other'
  const names = Array.isArray(missing) ? missing.filter(name => typeof name === 'string' && SERVICE.test(name)).sort() : []
  // 用户自装插件的条目名是用户自己起的，不上报：统一成 user-plugin，失败类别照留。
  const anonymous = name => { const dot = name.indexOf('.'); return userEntries.has(name.slice(0, dot)) ? `user-plugin${name.slice(dot)}` : name }
  const causes = Array.isArray(failed) ? [...new Set(failed.filter(name => typeof name === 'string' && FAILED_ENTRY.test(name)).map(anonymous))].sort() : []
  const join = (head, pieces, limit) => {
    let text = head
    for (const [index, name] of pieces.entries()) {
      const piece = `${index ? '/' : ''}${name}`, last = index === pieces.length - 1
      // 后面还有名字时给 /more 留位置。
      if ((text + piece).length > (last ? limit : limit - '/more'.length)) return `${text}${index ? '/' : ''}more`
      text += piece
    }
    return text
  }
  if (!causes.length) return names.length ? join(`${service}:`, names, 64) : `${service}:self`
  // 第一个失败的插件最长 47 字符，加冒号后其余留给服务名和缺的依赖。
  const head = names.length ? join(`${service}:`, names, 64 - 1 - causes[0].length) : `${service}:self`
  return join(`${head}:`, causes, 64)
}

const slowBucket = ms => ms >= 300_000 ? '300s' : ms >= 120_000 ? '120s' : '60s'

/**
 * tokenworks-host.log 新增部分。startup 是上一段读到的、还没结束的启动（pid、阶段）：
 * 下一次启动开始时它仍没有 ready/failed，说明启动中途被关掉了。
 * @returns {{ events: object[], startup: object | null }}
 */
export function logEvents(text, startup = null) {
  const events = []
  for (const line of text.split(/\r?\n/)) {
    const offset = line.indexOf('{"component":"desktop-startup"')
    if (offset >= 0) {
      let record
      try { record = JSON.parse(line.slice(offset)) } catch { continue }
      const at = time(record.time), v = version(record.version)
      if (startup && record.pid !== startup.pid) {
        events.push({ type: 'startup-abandoned', reason: label(startup.phase), time: startup.time, version: startup.version })
        startup = null
      }
      if (record.event === 'failed') {
        events.push({ type: 'startup-failed', reason: `${label(record.phase)}/${errorCode(record.message)}`, time: at, version: v })
        startup = null
      } else if (record.event === 'ready') {
        if (record.elapsedMs >= SLOW_START_MS) events.push({ type: 'startup-slow', reason: slowBucket(record.elapsedMs), time: at, version: v })
        startup = null
      } else if (record.event === 'phase' && Number.isInteger(record.pid)) {
        startup = { pid: record.pid, phase: label(record.phase), time: at, version: v }
      }
      continue
    }
    let match
    if ((match = /\[desktop\] GPU process gone: ([\w-]+) \(exit (-?\d+)\)/.exec(line))) events.push({ type: 'gpu-gone', reason: `${label(match[1])}/${match[2]}` })
    else if (/\[desktop\] Desktop page unresponsive/.test(line)) events.push({ type: 'page-unresponsive', reason: '' })
    else if ((match = /\[desktop:memory\] Desktop page uses (\d+)/.exec(line))) events.push({ type: 'memory-high', reason: Number(match[1]) >= 3000 ? '3gb' : Number(match[1]) >= 2000 ? '2gb' : '1.5gb' })
    else if (/\[desktop:memory\] System memory low/.test(line)) events.push({ type: 'memory-low', reason: '' })
    else if (/\[desktop\] Reloading the unresponsive desktop page/.test(line)) events.push({ type: 'page-reloaded', reason: '' })
    else if ((match = /\[updates\] background (?:update stopped|download failed|update failed): (.*)/.exec(line))) events.push({ type: 'update-failed', reason: `background/${errorCode(match[1])}` })
    // 安装更新前，宿主要等已接收的界面请求全部结束；8 秒还没结束时官方补丁记下第一个还在等的接口路径（不含参数）。
    // 0.2.207 及以前超过 10 秒更新就以「task inspection timed out」失败：这里报出卡住的是哪个接口。
    // 0.2.208 起宿主到 8 秒不再等，记的是「not waiting for … long-running request(s)」，不是失败，不上报。
    else if ((match = /desktop update: waiting for \d+ admitted request\(s\): [A-Z]+ \/([^\s(]*)/.exec(line))) events.push({ type: 'update-failed', reason: `drain/${label(match[1])}` })
    // 模型平台超时不再从日志读：由 gateway-failures 在进程内交给 note()，见那里的说明。
  }
  return { events, startup }
}

// 后台检查更新时的网络类失败（刚唤醒、网络未就绪）下次检查会重试，用户感觉不到：
// 同一原因累计到 3 次才上报，避免淹没真正装不上的更新。
const TRANSIENT_UPDATE_REASONS = new Set(['background/dns', 'background/network', 'background/timeout', 'background/proxy',
  'check/dns', 'check/network', 'check/timeout', 'download/dns', 'download/network', 'download/timeout'])
export const TRANSIENT_UPDATE_THRESHOLD = 3
const held = event => event.type === 'update-failed' && TRANSIENT_UPDATE_REASONS.has(event.reason) && event.count < TRANSIENT_UPDATE_THRESHOLD

// 事件的附加上下文（目前只有模型超时用）：固定的键，值是短的分档词，最多 8 项。
const DETAIL_KEYS = new Set(['wait', 'phase', 'effort', 'input', 'attempt', 'tools', 'network'])
const DETAIL_VALUE = /^[a-z0-9+-]{1,16}$/

/** 只留白名单里的键和合规的值；没有可留的返回 undefined。 */
export function cleanDetail(detail) {
  if (!detail || typeof detail !== 'object') return undefined
  const entries = Object.entries(detail).filter(([key, value]) => DETAIL_KEYS.has(key) && typeof value === 'string' && DETAIL_VALUE.test(value)).sort(([a], [b]) => a.localeCompare(b))
  return entries.length ? Object.fromEntries(entries) : undefined
}

const detailKey = detail => detail ? JSON.stringify(detail) : ''

/** 同类事件（类型、原因、版本、附加上下文都相同）合并计数，保留最近一次的时间。 */
export function mergeEvents(pending, events, fallbackVersion) {
  const merged = pending.map(event => ({ ...event }))
  for (const { type, reason = '', time: at, version: v = fallbackVersion, detail } of events) {
    const same = merged.find(event => event.type === type && event.reason === reason && event.version === v && detailKey(event.detail) === detailKey(detail))
    if (same) {
      same.count = Math.min(1000, same.count + 1)
      if (at && (!same.time || at > same.time)) same.time = at
    } else merged.push({ type, reason, count: 1, version: v, ...(at ? { time: at } : {}), ...(detail ? { detail } : {}) })
  }
  return merged.slice(-MAX_PENDING)
}

const iso = ms => new Date(ms).toISOString()
const crashCursor = ms => `crash-${iso(ms).replace(/:/g, '-').replace('.', '-')}`

export class ErrorReporter {
  /**
   * @param {{
   *   stateFile: string, logsDir: string, traceFiles?: string[], installerLogs?: string,
   *   diagnosticFiles?: string[], updateFiles?: string[], appVersion?: string,
   *   send: (body: string) => Promise<{ status: number }>,
   *   now?: () => number, setTimer?: Function, clearTimer?: Function,
   *   system?: { os: string, osVersion: string, arch: string },
   *   log?: { warn?: (msg: string) => void },
   *   userEntries?: () => Promise<Iterable<string>>, bundledPackages?: () => Promise<Iterable<string>>,
   * }} options diagnosticFiles、updateFiles 按先旧后新排列；appVersion 是外壳给的应用版本，没有时读 desktop-start.json。
   */
  constructor({ stateFile, logsDir, traceFiles = [], diagnosticFiles = [], updateFiles = [], installerLogs, appVersion, send, now = Date.now,
    setTimer = setTimeout, clearTimer = clearTimeout, system, log = {}, userEntries = async () => new Set(), bundledPackages = async () => new Set() }) {
    Object.assign(this, { stateFile, logsDir, traceFiles, diagnosticFiles, updateFiles, installerLogs, appVersion: version(appVersion), send, now, setTimer, clearTimer, log, userEntries, bundledPackages })
    this.system = system ?? { os: process.platform, osVersion: /^[0-9A-Za-z._-]{1,64}$/.test(release()) ? release() : '',
      arch: /^[a-z0-9_]{1,16}$/.test(arch()) ? arch() : 'other' }
    this.state = null
    this.persistedState = null
    this.timer = null
    this.stopped = false
    this.queue = Promise.resolve()
  }

  /** 串行执行，避免采集与开关同时改状态文件。 */
  serial(task) {
    const run = this.queue.then(task)
    this.queue = run.catch(() => {})
    return run
  }

  async load() {
    if (this.state) return this.state
    let saved = null
    try { saved = JSON.parse(await readFile(this.stateFile, 'utf8')) } catch {}
    // 旧版留下的状态没有新底座的两个游标：同首次开启，补报一周内的。
    const since = iso(this.now() - BACKFILL_MS)
    if (saved?.schemaVersion === 1 && typeof saved.installId === 'string') {
      const migrated = ['pending', 'sent', 'diag', 'updates', 'installer', 'diagStartup'].every(key => key in saved)
      this.state = { pending: [], sent: {}, diag: since, updates: since, installer: since, diagStartup: null, ...saved }
      this.persistedState = migrated ? JSON.stringify(this.state) : null
    } else {
      this.state = await this.fresh({ installId: randomUUID(), enabled: true }, this.now() - BACKFILL_MS)
      this.persistedState = null
    }
    return this.state
  }

  /**
   * 外壳写的 Host 输出：tokenworks-host.log（补丁 apps/desktop/src/host-log.ts 的 HOST_LOG_NAME）。
   * 0.2.109 外壳的 desktop-host.log 在这一版的插件下限（DSH >=0.3.0-rc.2）上不会出现，不再回落去读。
   */
  async hostLogFile() {
    const name = HOST_LOG_NAME, path = join(this.logsDir, name)
    try { return { name, path, size: (await stat(path)).size } } catch { return null }
  }

  /** 从现在起读：日志从末尾开始，崩溃与更新记录只看 since 之后的。 */
  async fresh(base, since) {
    const hostLog = await this.hostLogFile()
    return { schemaVersion: 1, ...base, log: hostLog ? { file: hostLog.name, offset: hostLog.size } : { offset: 0 }, crash: crashCursor(since), trace: iso(since), startup: null,
      diag: iso(since), updates: iso(since), installer: iso(since), diagStartup: null, pending: [], sent: {} }
  }

  // 原子写在 edition/shared/atomic-write.mjs（临时文件 0o600、fsync、改名，失败时删临时文件）；保存失败只记 warn，下一轮再存。
  async save() {
    const serialized = JSON.stringify(this.state)
    try {
      await writeFileAtomic(this.stateFile, serialized + '\n')
      this.persistedState = serialized
    } catch (error) {
      this.log.warn?.(`tokenworks-bootstrap: 错误上报状态未保存：${error?.code ?? error?.message ?? error}`)
    }
  }

  status() { return this.serial(async () => ({ enabled: (await this.load()).enabled !== false })) }

  setEnabled(enabled) {
    return this.serial(async () => {
      const state = await this.load()
      if (state.enabled === enabled) return { enabled }
      // 关闭时丢掉未发的；重新开启时从现在起记，不补报关闭期间的。
      this.state = enabled ? await this.fresh({ installId: state.installId, enabled: true }, this.now()) : { ...state, enabled: false, pending: [], startup: null, diagStartup: null }
      await this.save()
      return { enabled }
    })
  }

  async productVersion() {
    if (this.appVersion) return this.appVersion
    try { return version(JSON.parse(await readFile(join(this.logsDir, 'desktop-start.json'), 'utf8')).productVersion) ?? 'unknown' }
    catch { return 'unknown' }
  }

  async readLog(state) {
    const hostLog = await this.hostLogFile()
    if (!hostLog) return ''
    const { name, path, size } = hostLog
    // 记的不是这个文件（含旧版只记数字偏移的状态）、文件变短 = 从头读。
    const offset = state.log?.file === name ? state.log.offset : undefined
    const prevOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0
    let start = size < prevOffset ? 0 : prevOffset
    if (size - start > MAX_READ) start = size - MAX_READ
    if (size === start) { state.log = { file: name, offset: size }; return '' }
    const file = await open(path, 'r')
    try {
      const bytes = Buffer.alloc(size - start)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, start)
      let text = bytes.subarray(0, bytesRead).toString('utf8')
      // 只处理完整的行，没写完的最后一行留到下次。
      const end = text.lastIndexOf('\n')
      text = end < 0 ? '' : text.slice(0, end + 1)
      state.log = { file: name, offset: start + Buffer.byteLength(text) }
      return text
    } finally { await file.close() }
  }

  /** 用户自装条目 id 与随包包名，判断启动失败的插件名能不能报；取不到时为空集（插件名都记 user-plugin）。 */
  async pluginNames() {
    const safe = async read => { try { return new Set(await read()) } catch { return new Set() } }
    return { userEntries: await safe(this.userEntries), bundled: await safe(this.bundledPackages) }
  }

  /** 崩溃报告只读开头 2 KB，退出说明就在 error 段第一行；安装报告的 7-Zip 输出在路径之后，多读一些。 */
  async readHead(path, size = 2048) {
    let file
    try {
      file = await open(path, 'r')
      const buffer = Buffer.alloc(size)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      return buffer.subarray(0, bytesRead).toString('utf8')
    } catch { return '' } finally { await file?.close() }
  }

  /** 读本机记录，把新事件并入待发队列。 */
  collect() {
    return this.serial(async () => {
      const state = await this.load()
      if (state.enabled === false) return 0
      const events = []
      const crashes = crashEvents(await readdir(this.logsDir).catch(() => []), state.crash)
      let names
      for (const crash of crashes) {
        // 启动诊断里的插件清单可能在 error 段较后的位置，Host 与界面的报告多读一些。
        const startupSource = crash.reason === 'host' || crash.reason === 'web-boot' ? crash.reason : undefined
        const head = await this.readHead(join(this.logsDir, crash.name), startupSource ? CRASH_HEAD_BYTES : undefined)
        const detail = crashDetail(head)
        if (startupSource) {
          names ??= await this.pluginNames()
          crash.plugins = startupPluginEvents(head, startupSource, names).map(event => ({ ...event, time: crash.time }))
        }
        if (detail) crash.reason = `${crash.reason}/${detail}`
        if (/^phase: startup$/m.test(head)) crash.type = 'startup-failed'
      }
      if (crashes.length) { events.push(...crashes.flatMap(({ plugins = [], ...crash }) => [crash, ...plugins])); state.crash = crashes.at(-1).name }
      if (this.installerLogs) {
        const failures = installerEvents(await readdir(this.installerLogs).catch(() => []), state.installer)
        for (const failure of failures) {
          const detail = installerDetail(failure.reason, await this.readHead(join(this.installerLogs, failure.name), 32 * 1024))
          if (detail) failure.reason = `${failure.reason}/${detail}`
        }
        if (failures.length) { events.push(...failures.map(({ cursor, ...event }) => event)); state.installer = failures.at(-1).cursor }
      }
      let trace = state.trace
      for (const file of this.traceFiles) {
        const found = traceEvents(await readFile(file, 'utf8').catch(() => ''), state.trace)
        events.push(...found)
        for (const event of found) if (event.time > trace) trace = event.time
      }
      state.trace = trace
      // 两份记录各自轮转（先旧后新），拼起来读，启动的开始与结果可能跨在两个文件里。
      const joined = async files => (await Promise.all(files.map(file => readFile(file, 'utf8').catch(() => '')))).join('\n')
      if (this.diagnosticFiles.length) {
        // 当前用户自装插件的条目 id；取不到时为空集（条目名照原样报，与以前一样）。
        let users
        try { users = new Set(await this.userEntries()) } catch { users = new Set() }
        const diag = diagnosticEvents(await joined(this.diagnosticFiles), state.diag, state.diagStartup, users)
        events.push(...diag.events)
        Object.assign(state, { diag: diag.cursor, diagStartup: diag.startup })
      }
      if (this.updateFiles.length) {
        const updates = updateHistoryEvents(await joined(this.updateFiles), state.updates)
        events.push(...updates.events)
        state.updates = updates.cursor
      }
      const log = logEvents(await this.readLog(state), state.startup)
      events.push(...log.events)
      state.startup = log.startup
      state.pending = mergeEvents(state.pending, events.map(({ name, ...event }) => event), await this.productVersion())
      if (JSON.stringify(state) !== this.persistedState) await this.save()
      return events.length
    })
  }

  /**
   * 进程内直接记一条事件（不经日志），下一次发送时一起发出。关闭上报时丢弃。
   * @param {{ type: string, reason?: string, detail?: object }} event 类型须是固定词；原因码按白名单清洗，认不出记 other；
   *   detail 只留白名单键和分档词（cleanDetail）。
   */
  note({ type, reason = '', detail }) {
    return this.serial(async () => {
      const state = await this.load()
      if (state.enabled === false || !/^[a-z][a-z0-9-]{0,47}$/.test(type)) return
      const clean = cleanDetail(detail)
      state.pending = mergeEvents(state.pending, [{ type, reason: reason ? label(reason) : '', time: iso(this.now()), ...(clean ? { detail: clean } : {}) }], await this.productVersion())
      await this.save()
    })
  }

  /** 发送待发事件；网络失败、限流、服务端错误留到下次，其余答复（含 400）都算处理完。 */
  flush() {
    return this.serial(async () => {
      const state = await this.load()
      if (state.enabled === false || state.pending.length === 0) return 0
      const day = iso(this.now()).slice(0, 10)
      const sent = state.sent.day === day ? state.sent.count : 0
      const batch = state.pending.filter(event => !held(event)).slice(0, Math.min(MAX_BATCH, DAILY_LIMIT - sent))
      if (batch.length === 0) return 0
      const body = JSON.stringify({ schemaVersion: 1, installId: state.installId, version: await this.productVersion(), ...this.system, events: batch })
      let status
      try {
        const response = await this.send(body)
        status = response.status
        await response.body?.cancel?.()?.catch?.(() => {})
      }
      catch (error) { this.log.warn?.(`tokenworks-bootstrap: 错误上报未发出：${error?.code ?? error?.name ?? 'error'}`); return 0 }
      if (status === 429 || status >= 500) return 0
      if (status === 400) this.log.warn?.('tokenworks-bootstrap: 错误上报被服务端拒绝（400），已丢弃这一批')
      state.pending = state.pending.filter(event => !batch.includes(event))
      state.sent = { day, count: sent + batch.length }
      await this.save()
      return batch.length
    })
  }

  async tick() {
    if (this.stopped) return
    try { await this.collect(); await this.flush() }
    catch (error) { this.log.warn?.(`tokenworks-bootstrap: 错误上报失败：${error?.code ?? error?.message ?? error}`) }
    if (!this.stopped) this.timer = this.setTimer(() => void this.tick(), REPORT_INTERVAL_MS)
  }

  start() { this.timer = this.setTimer(() => void this.tick(), FIRST_REPORT_DELAY_MS) }

  stop() {
    this.stopped = true
    if (this.timer) this.clearTimer(this.timer)
    this.timer = null
  }
}
