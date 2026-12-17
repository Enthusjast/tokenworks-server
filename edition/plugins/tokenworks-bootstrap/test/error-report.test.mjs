import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, appendFile, readFile, mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { ErrorReporter, errorCode, crashDetail, fingerprint, crashEvents, traceEvents, logEvents, mergeEvents, diagnosticEvents, updateHistoryEvents, serviceReason, installerEvents, installerDetail, cleanDetail, startupPluginEvents,
  FIRST_REPORT_DELAY_MS, REPORT_INTERVAL_MS, SCHOOL_UPDATE_CODES } from '../lib/error-report.js'

const T0 = Date.parse('2026-10-20T08:00:00.000Z')
const system = { os: 'win32', osVersion: '10.0.26100', arch: 'x64' }
const startup = (pid, event, fields = {}) => JSON.stringify({ component: 'desktop-startup', event, version: '0.2.102', pid, time: '2026-10-20T08:01:00.000Z', phase: 'host-start', elapsedMs: 900, ...fields })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tw-report-'))
  const logs = join(root, 'logs'), updates = join(root, 'data/state/updates'), home = join(root, 'dsh')
  await mkdir(logs, { recursive: true }); await mkdir(updates, { recursive: true }); await mkdir(home, { recursive: true })
  await writeFile(join(logs, 'desktop-start.json'), JSON.stringify({ productVersion: '0.2.102' }))
  await writeFile(join(logs, 'tokenworks-host.log'), '[desktop] GPU process gone: crashed (exit 1)\n') // 首次开启前的旧记录
  const sent = []
  const clock = { now: T0, statuses: [] }
  const reporter = new ErrorReporter({
    stateFile: join(home, 'tokenworks-report.json'), logsDir: logs, traceFiles: [join(updates, 'update-trace.jsonl')], system,
    now: () => clock.now,
    send: async body => { sent.push(JSON.parse(body)); return { status: clock.statuses.shift() ?? 204 } },
  })
  return { root, logs, updates, home, reporter, sent, clock }
}

test('原因码只取白名单错误码和固定词，不带原文', () => {
  assert.equal(errorCode('fetch failed\n原因：read ECONNRESET'), 'ECONNRESET')
  assert.equal(errorCode('Cannot open D:\\Profiles\\EMILY\\AppData\\x: Access is denied.'), 'access-denied')
  assert.equal(errorCode('exit code 0xC0000005 in renderer'), '0xC0000005')
  assert.equal(errorCode('TypeError [ERR_INVALID_URL]: Invalid URL'), 'ERR_INVALID_URL')
  assert.equal(errorCode('download failed (503)'), 'http-503')
  assert.equal(errorCode('startup health stopped making progress after 5m timeout'), 'timeout')
  // 认不出的报错只发指纹：路径、数字、中文都不参与，同一种报错在不同机器上指纹一致。
  assert.match(errorCode('cannot open 张三 的文件 /srv/zhangsan/秘密.txt'), /^other-[0-9a-f]{6}$/)
  // 去掉中文后什么也不剩，不再给所有中文报错同一个「空」指纹。
  assert.equal(errorCode('张三 的文件 /srv/zhangsan/秘密.txt 打不开'), 'other-zh')
  assert.equal(errorCode('EMILY cannot rename D:\\Profiles\\EMILY\\a.tmp 3 times'), `other-${fingerprint('EMILY cannot rename times')}`)
  assert.equal(fingerprint('rename /srv/a/x failed 12'), fingerprint('rename D:\\李四\\y failed 7'))
  assert.equal(errorCode(''), 'other')
  assert.equal(errorCode('read release manifest: context deadline exceeded'), 'timeout')
  assert.equal(errorCode('更新清单下载失败（404）'), 'http-404')
  assert.equal(errorCode('更新清单不是本发行版'), 'manifest')
  assert.equal(errorCode('Linux 更新清单签名无效'), 'integrity')
  assert.equal(errorCode('未配置软件更新'), 'unavailable')
  assert.equal(errorCode('unknown error'), 'unknown')
  assert.equal(errorCode('请求超时'), 'timeout')
  assert.equal(errorCode('stable: read release manifest: Get \"https://id.ustc.edu.cn/x/latest-windows-amd64.json\": dial tcp: lookup id.ustc.edu.cn: no such host'), 'dns')
  assert.equal(errorCode('stable: read release manifest: Get \"https://id.ustc.edu.cn/x/latest-windows-amd64.json\": proxyconnect tcp: dial tcp 127.0.0.1:7890: connectex: No connection could be made'), 'proxy')
  assert.equal(errorCode('stable: read release manifest: Get \"https://id.ustc.edu.cn/x/latest-windows-amd64.json\": EOF'), 'network')
  assert.equal(errorCode('stable: read release manifest: Get \"https://id.ustc.edu.cn/x/latest-windows-amd64.json\": read tcp 1.2.3.4:5->6.7.8.9:443: wsarecv: An established connection was aborted'), 'network')
  assert.equal(errorCode('Desktop is shutting down'), 'shutdown')
  assert.equal(errorCode('更新服务已退出'), 'exited')
  assert.equal(errorCode('系统找不到指定的文件。'), 'missing')
  assert.equal(errorCode('另一个程序正在使用此文件，进程无法访问。'), 'in-use')
})

test('Mac 的 Sparkle 报错取错误域与代码，中文系统也能归类', () => {
  assert.equal(errorCode('更新出错: 获取更新信息时出错。 (SUSparkleErrorDomain 2001: 下载更新时出错。)'), 'sparkle:2001')
  assert.equal(errorCode('An error occurred in retrieving update information. Please try again later. (NSURLErrorDomain -1009: The Internet connection appears to be offline.)'), 'url:-1009')
})

test('崩溃报告开头只取退出说明与退出码', () => {
  const tail = 'Cannot load D:\\Profiles\\zhangsan\\x'
  assert.equal(crashDetail(`--- error ---\nError: dsh desktop host exited with 1073807364 (ended from outside the app; last output: ${tail})`), 'external/0x40010004')
  assert.equal(crashDetail('dsh desktop host exited with 3221226505 (native crash 0xC0000409; last output, possibly unrelated: x)'), 'native/0xC0000409')
  assert.equal(crashDetail('exited with 134: FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'), 'oom/134')
  // 报告里的退出码是十进制：Chromium 内存不足 0xE0000008、STATUS_NO_MEMORY 0xC0000017 也算 oom。
  assert.equal(crashDetail('--- error ---\nError: dsh desktop host exited with 3758096392'), 'oom/0xE0000008')
  assert.equal(crashDetail('dsh desktop host exited with 3221225495'), 'oom/0xC0000017')
  assert.equal(crashDetail('dsh desktop host exited with 3221225477'), 'exit/0xC0000005')
  assert.equal(crashDetail('host exited with signal SIGKILL'), 'exit/SIGKILL')
  assert.equal(crashDetail('secret stack /srv/zhangsan/x'), '')
  // 主进程、界面的崩溃报告没有退出说明：取 error 段第一行，只留错误码或指纹，堆栈不参与。
  const head = 'time: 2026-10-31T01:02:03.004Z\nsource: main\napp: TokenWorks 0.2.106\n\n--- error ---\n'
  assert.equal(crashDetail(`${head}Error: ENOENT: no such file or directory, open 'C:\\Users\\张三\\x.json'\n    at y`), 'ENOENT')
  assert.equal(crashDetail(`${head}TypeError: Cannot read properties of undefined (reading 'webContents')\n    at /srv/zhangsan/a.js:1`),
    `other-TypeError-${fingerprint("TypeError: Cannot read properties of undefined (reading 'webContents')")}`)
  // 启动失败常见的英文报错归到固定词；SQLite 结果码照原样；用户名形状的大写词仍不外发。
  assert.equal(crashDetail(`${head}Error: Cannot find module 'C:\\Users\\张三\\app\\x.js'\n    at y`), 'module-missing')
  assert.equal(crashDetail(`${head}SyntaxError: Unexpected token } in JSON at position 12\n    at y`), 'bad-json')
  assert.equal(crashDetail(`${head}SqliteError: SQLITE_BUSY: database is locked\n    at y`), 'SQLITE_BUSY')
  assert.equal(crashDetail(`${head}Error: listen EADDRINUSE: address already in use 127.0.0.1:4096`), 'EADDRINUSE')
  assert.equal(crashDetail(`${head}Error: storage schema version 9 is newer than this build`), 'schema')
  assert.match(crashDetail(`${head}Error: WANG_FENG broke D:\\Profiles\\WANG_FENG\\a 3 times`), /^other-[0-9a-f]{6}$/)
  assert.equal(crashDetail(`${head}\n`), '')
})

test('崩溃报告只看文件名；更新记录只取失败、回退、增量回落', () => {
  const names = ['crash-2026-10-19T01-02-03-004Z-renderer.log', 'crash-2026-10-20T01-02-03-004Z-host.log', 'notes.txt', 'crash-bad.log']
  assert.deepEqual(crashEvents(names, 'crash-2026-10-19T09').map(e => [e.reason, e.time]), [['host', '2026-10-20T01:02:03.004Z']])
  const trace = [
    { time: '2026-10-20T01:00:00Z', version: '0.2.102', stage: 'waiting' },
    { time: '2026-10-20T01:00:01Z', version: '0.2.102', stage: 'health-failed', detail: 'startup health stopped making progress <root>\\x' },
    { time: '2026-10-20T01:00:02Z', version: '0.2.102', stage: 'rollback-complete' },
    { time: '2026-10-20T01:00:03Z', version: '0.2.102', stage: 'delta-fallback', detail: 'sha256 mismatch for app/x.js' },
  ].map(r => JSON.stringify(r)).join('\n') + '\nnot json\n'
  assert.deepEqual(traceEvents(trace, '2026-10-20T01:00:00Z').map(e => [e.type, e.reason, e.version]), [
    ['update-failed', 'health-failed/other-ce1858', '0.2.102'], ['update-rolled-back', 'rollback-complete', '0.2.102'], ['update-delta-fallback', 'integrity', '0.2.102']])
})

test('日志：启动失败、启动慢、中途被关掉，以及 GPU、无响应、后台更新失败；模型平台超时的旧标记不再计数', () => {
  const text = [
    startup(1, 'phase', { phase: 'window-load' }),
    startup(2, 'phase', { phase: 'host-start' }),                                // pid 1 没等到 ready/failed
    'prefix ' + startup(2, 'failed', { message: 'fetch failed\n原因：read ECONNRESET' }),
    startup(3, 'phase'), startup(3, 'ready', { elapsedMs: 130_000 }),
    startup(4, 'phase', { phase: 'publisher-configuration' }),                   // 正在启动，留给下一段
    '[desktop] GPU process gone: crashed (exit -1073741819)',
    '[desktop] Desktop page unresponsive',
    '[desktop:memory] Desktop page uses 2150MB (all processes 3000MB, system free 400MB of 8000MB)',
    '[desktop:memory] System memory low: free 400MB of 8000MB (page 2150MB, all processes 3000MB)',
    '[updates] background download failed: getaddrinfo ENOTFOUND updates.example',
    '[updates] background update stopped: 更新清单下载失败（502）',
    'desktop update: waiting for 2 admitted request(s): POST /api/rpc/skillManager.catalog (9s), GET /api/:id (8s)',
    '2026-10-21 21:40:00 [warn] dsh-oidc-provider: [llm] stream idle timeout: ustc-llm/model-a',
  ].join('\n')
  const { events, startup: open } = logEvents(text)
  assert.deepEqual(events.map(e => [e.type, e.reason]), [
    ['startup-abandoned', 'window-load'], ['startup-failed', 'host-start/ECONNRESET'], ['startup-slow', '120s'],
    ['gpu-gone', 'crashed/-1073741819'], ['page-unresponsive', ''], ['memory-high', '2gb'], ['memory-low', ''], ['update-failed', 'background/ENOTFOUND'],
    ['update-failed', 'background/http-502'], ['update-failed', 'drain/api/rpc/skillManager.catalog']])
  assert.equal(open.pid, 4)
  // 下一段日志里 pid 4 结束了：不算中途关掉
  assert.deepEqual(logEvents(startup(4, 'ready'), open).events, [])
})

test('同类事件合并计数', () => {
  const merged = mergeEvents([], [{ type: 'crash', reason: 'host', time: '2026-10-20T01:00:00.000Z' }, { type: 'crash', reason: 'host', time: '2026-10-20T02:00:00.000Z' }, { type: 'gpu-gone', reason: 'x' }], '0.2.102')
  assert.deepEqual(merged, [{ type: 'crash', reason: 'host', count: 2, version: '0.2.102', time: '2026-10-20T02:00:00.000Z' }, { type: 'gpu-gone', reason: 'x', count: 1, version: '0.2.102' }])
})

test('首次开启：补报一周内的崩溃和更新失败，日志从末尾读；发送内容只有白名单字段', async () => {
  const { logs, updates, reporter, sent, home } = await fixture()
  await writeFile(join(logs, 'crash-2026-10-01T00-00-00-000Z-host.log'), 'old')          // 超过一周
  await writeFile(join(logs, 'crash-2026-10-19T00-00-00-000Z-renderer.log'), 'secret stack /srv/zhangsan/x')
  await writeFile(join(logs, 'crash-2026-10-19T01-00-00-000Z-host.log'), 'Error: dsh desktop host exited with 1073807364 (ended from outside the app; last output: /srv/zhangsan/secret)')
  await writeFile(join(updates, 'update-trace.jsonl'), JSON.stringify({ time: '2026-10-19T00:00:00Z', version: '0.2.102', stage: 'apply-failed', detail: 'Access is denied' }) + '\n')
  assert.equal((await reporter.status()).enabled, true)
  await reporter.collect()
  assert.equal(await reporter.flush(), 3)
  assert.equal(sent.length, 1)
  const [report] = sent
  assert.deepEqual(Object.keys(report).sort(), ['arch', 'events', 'installId', 'os', 'osVersion', 'schemaVersion', 'version'])
  assert.match(report.installId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(report.events.map(e => [e.type, e.reason]), [['crash', 'renderer'], ['crash', 'host/external/0x40010004'], ['update-failed', 'apply-failed/access-denied']])
  assert.doesNotMatch(JSON.stringify(report), /zhangsan|secret|GPU/)
  // 再次采集不重复
  await reporter.collect()
  assert.equal(await reporter.flush(), 0)
  const state = JSON.parse(await readFile(join(home, 'tokenworks-report.json'), 'utf8'))
  assert.equal(state.installId, report.installId)
})

test('新日志行被采集；网络失败和 5xx 留到下次，400 丢弃', async () => {
  const { logs, reporter, sent, clock } = await fixture()
  await reporter.collect()
  await appendFile(join(logs, 'tokenworks-host.log'), '[desktop] Desktop page unresponsive\n[desktop] Desktop page unres')
  await reporter.collect()
  clock.statuses.push(503)
  assert.equal(await reporter.flush(), 0)
  assert.equal(await reporter.flush(), 1)
  assert.deepEqual(sent.at(-1).events.map(e => e.type), ['page-unresponsive'])
  // 写了一半的行等写完再读
  await appendFile(join(logs, 'tokenworks-host.log'), 'ponsive\n')
  await reporter.collect()
  clock.statuses.push(400)
  assert.equal(await reporter.flush(), 1)
  assert.equal(await reporter.flush(), 0)
})

test('关闭后不采集不发送；重新开启只记开启之后的', async () => {
  const { logs, reporter, sent } = await fixture()
  await reporter.collect()
  await appendFile(join(logs, 'tokenworks-host.log'), '[desktop] Desktop page unresponsive\n')
  await reporter.collect()
  assert.deepEqual(await reporter.setEnabled(false), { enabled: false })
  assert.equal(await reporter.flush(), 0)
  await appendFile(join(logs, 'tokenworks-host.log'), '[desktop] Desktop page unresponsive\n')
  await reporter.collect()
  await reporter.setEnabled(true)
  await reporter.collect()
  assert.equal(await reporter.flush(), 0)
  assert.equal(sent.length, 0)
  await appendFile(join(logs, 'tokenworks-host.log'), '[desktop] GPU process gone: oom (exit 0)\n')
  await reporter.collect()
  assert.equal(await reporter.flush(), 1)
  assert.deepEqual(sent[0].events.map(e => e.reason), ['oom/0'])
})

test('每天至多发 50 条', async () => {
  const { logs, reporter, sent } = await fixture()
  await reporter.collect()
  await appendFile(join(logs, 'tokenworks-host.log'), Array.from({ length: 70 }, (_, i) => `[desktop] GPU process gone: crashed (exit ${i})`).join('\n') + '\n')
  await reporter.collect()
  let total = 0, n
  while ((n = await reporter.flush())) total += n
  assert.equal(total, 50)
  assert.ok(sent.every(report => report.events.length <= 20))
})

test('定时：启动 1 分钟后第一次，之后每 30 分钟；stop 后不再排期', async () => {
  const timers = []
  const reporter = new ErrorReporter({ stateFile: '/nonexistent/x.json', logsDir: '/nonexistent', send: async () => ({ status: 204 }), system,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t }, clearTimer: t => { t.cleared = true } })
  reporter.start()
  assert.equal(timers[0].ms, FIRST_REPORT_DELAY_MS)
  await timers[0].fn()
  await reporter.queue
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(timers[1]?.ms, REPORT_INTERVAL_MS)
  reporter.stop()
  assert.equal(timers[1].cleared, true)
})

test('后台检查更新的网络类失败累计 3 次才上报，其他更新失败照常上报', async () => {
  const { logs, reporter, sent } = await fixture()
  await reporter.collect()
  const dns = '[updates] background update failed: Get "https://id.ustc.edu.cn/x": dial tcp: lookup id.ustc.edu.cn: no such host\n'
  await appendFile(join(logs, 'tokenworks-host.log'), dns + dns + '[updates] background update failed: verify signature: Access is denied\n')
  await reporter.collect()
  assert.equal(await reporter.flush(), 1)
  assert.deepEqual(sent.at(-1).events.map(e => e.reason), ['background/access-denied'])
  assert.equal(await reporter.flush(), 0, 'dns 只有 2 次，继续留着')
  await appendFile(join(logs, 'tokenworks-host.log'), dns)
  await reporter.collect()
  assert.equal(await reporter.flush(), 1)
  assert.deepEqual(sent.at(-1).events.map(e => [e.reason, e.count]), [['background/dns', 3]])
})

// ---- DSH 新底座（0.2.201 起）----

const at = (s) => `2026-11-12T08:00:${String(s).padStart(2, '0')}.000Z`
const diag = (s, pid, event, fields = {}) => JSON.stringify({ time: at(s), version: '0.2.201', pid, event, ...fields })
const update = (s, phase, fields = {}) => JSON.stringify({ time: at(s), version: '0.2.201', phase, ...fields })

test('新底座崩溃报告：界面退出取 Electron 原因词，Host 被信号结束记 stopped，启动途中的记为启动失败', async () => {
  const head = (source, phase, error) => `time: 2026-11-12T08:00:00.000Z\nsource: ${source}\nphase: ${phase}\napp: 词元工坊 0.2.201\n\n--- error ---\n${error}\n    at /srv/zhangsan/x.js:1\n`
  assert.equal(crashDetail(head('renderer', 'running', 'Error: Desktop renderer exited: oom')), 'oom')
  assert.equal(crashDetail(head('renderer', 'running', 'Error: Desktop renderer exited: crashed')), 'crashed')
  assert.equal(crashDetail(head('host', 'running', 'Error: dsh desktop host exited with 1073807364: last words /srv/zhangsan')), 'exit/0x40010004')
  assert.equal(crashDetail(head('host', 'running', 'Error: dsh desktop host stopped: bye')), 'stopped')
  const { logs, reporter, sent } = await fixture()
  await writeFile(join(logs, 'crash-2026-10-19T01-00-00-000Z-host.log'), head('host', 'startup', 'Error: dsh desktop host exited with 3221225477'))
  await writeFile(join(logs, 'crash-2026-10-19T02-00-00-000Z-renderer.log'), head('renderer', 'running', 'Error: Desktop renderer exited: oom'))
  await reporter.collect()
  await reporter.flush()
  assert.deepEqual(sent[0].events.map(e => [e.type, e.reason]), [['startup-failed', 'host/exit/0xC0000005'], ['crash', 'renderer/oom']])
})

test('campus-diagnostics：启动慢（带最慢阶段）、中途关掉、GPU、无响应、内存档位', () => {
  const text = [
    diag(1, 10, 'startup-begin'),
    diag(2, 11, 'startup-begin'),                         // pid 10 没有结果：中途被关掉
    diag(3, 11, 'startup-ready', { elapsedMs: 130_000 }),
    diag(4, 11, 'gpu-gone', { reason: 'crashed', exitCode: 34 }),
    diag(4, 11, 'gpu-disabled', { reason: 'wsl' }),
    diag(5, 11, 'credentials-reset'),
    diag(5, 11, 'page-unresponsive'),
    diag(6, 11, 'memory-high', { megabytes: 1600 }), diag(7, 11, 'memory-high', { megabytes: 2100 }), diag(8, 11, 'memory-high', { megabytes: 3300 }),
    diag(9, 12, 'startup-begin'), diag(10, 12, 'startup-failed'),
    diag(11, 13, 'startup-begin'),                        // 还在启动，留给下一段
    'not json', JSON.stringify({ time: 'bad', event: 'gpu-gone' }),
  ].join('\n')
  const { events, startup, cursor } = diagnosticEvents(text)
  assert.deepEqual(events.map(e => [e.type, e.reason]), [
    ['startup-abandoned', 'host-start'], ['gpu-gone', 'crashed/34'], ['gpu-disabled', 'wsl'], ['credentials-reset', ''], ['page-unresponsive', ''],
    ['memory-high', '1.5gb'], ['memory-high', '2gb'], ['memory-high', '3gb'],
    ['startup-slow', '120s/host']])                       // pid 11 就绪后没等到工作区打开，下一次启动时按就绪时间算
  assert.equal(events[0].time, at(1))
  assert.equal(events.at(-1).time, at(3))
  assert.deepEqual(startup, { pid: 13, time: at(11), version: '0.2.201' })
  assert.equal(cursor, at(11))
  // 下一段：pid 13 就绪并打开了工作区，不算中途关掉；已读过的不再算
  assert.deepEqual(diagnosticEvents(`${text}\n${diag(12, 13, 'startup-ready', { elapsedMs: 5000 })}\n${diag(13, 13, 'startup-window', { elapsedMs: 6000 })}`, cursor, startup),
    { events: [], startup: null, cursor: at(13) })
})

test('campus-updates：只取出错，同一错误连续重发只算一次，错误分类换成旧版原因词', () => {
  const text = [
    update(1, 'checking'), update(2, 'error', { failedOperation: 'check', errorCode: 'ERR_NAME_NOT_RESOLVED' }),
    update(3, 'error', { failedOperation: 'check', errorCode: 'ERR_NAME_NOT_RESOLVED' }),
    update(4, 'downloading', { targetVersion: '0.2.202', percent: 10 }),
    update(5, 'error', { failedOperation: 'download', errorCode: 'ERR_UPDATER_CHECKSUM_MISMATCH' }),
    update(6, 'error', { failedOperation: 'install', errorCode: 'UNCLASSIFIED' }),
    update(7, 'error', { failedOperation: 'weird', errorCode: 'C:\\Users\\zhangsan' }),
    update(8, 'error', { failedOperation: 'download', errorCode: 'ERR_NETWORK_CHANGED' }),
    update(9, 'error', { failedOperation: 'download', errorCode: 'HTTP_404' }),
    update(10, 'error', { failedOperation: 'install', errorCode: 'EPERM' }),
    update(11, 'error', { failedOperation: 'download', errorCode: 'ERR_zhangsan' }),
    update(12, 'error', { failedOperation: 'install', errorCode: 'TASK_INSPECTION_TIMEOUT' }),
    update(13, 'error', { failedOperation: 'install', errorCode: 'TASK_ZHANGSAN' }),
  ].join('\n')
  const { events, cursor } = updateHistoryEvents(text, at(1))
  assert.deepEqual(events.map(e => [e.type, e.reason]), [['update-failed', 'check/dns'], ['update-failed', 'download/integrity'],
    ['update-failed', 'install/other'], ['update-failed', 'other/other'], ['update-failed', 'download/ERR_NETWORK_CHANGED'],
    ['update-failed', 'download/HTTP_404'], ['update-failed', 'install/EPERM'], ['update-failed', 'download/other'],
    ['update-failed', 'install/TASK_INSPECTION_TIMEOUT'], ['update-failed', 'install/other']])
  assert.equal(cursor, at(13))
  assert.deepEqual(updateHistoryEvents(text, cursor).events, [])
})

test('campus-updates：学校更新源的报错按 SCHOOL_<CODE> 单独上报，名单外的仍是 other', () => {
  const text = [
    update(1, 'checking'),
    update(2, 'error', { failedOperation: 'download', errorCode: 'SCHOOL_STALE_RELEASE' }),
    update(3, 'downloading', { targetVersion: '0.3.3', percent: 0 }),
    update(4, 'error', { failedOperation: 'download', errorCode: 'SCHOOL_INVALID_CHECKSUM_SIDECAR' }),
    update(5, 'error', { failedOperation: 'install', errorCode: 'SCHOOL_UNTRUSTED_PUBLISHER' }),
    update(6, 'error', { failedOperation: 'download', errorCode: 'SCHOOL_ZHANGSAN' }),
  ].join('\n')
  assert.deepEqual(updateHistoryEvents(text, at(1)).events.map(e => e.reason), ['download/SCHOOL_STALE_RELEASE',
    'download/SCHOOL_INVALID_CHECKSUM_SIDECAR', 'install/SCHOOL_UNTRUSTED_PUBLISHER', 'download/other'])
})

test('学校更新源的错误码名单与 tokenworks-desktop 实际抛出的一致', () => {
  const thrown = new Set(['../../tokenworks-desktop/lib/software-update-feed.mjs', '../../../shared/software-update-protocol.mjs'].flatMap(name =>
    [...readFileSync(new URL(name, import.meta.url), 'utf8').matchAll(/(?:SoftwareUpdateError|fail)\('([a-z-]+)'\)/g)]
      .map(([, code]) => `SCHOOL_${code.toUpperCase().replaceAll('-', '_')}`)))
  assert.deepEqual([...thrown].sort(), [...SCHOOL_UPDATE_CODES].sort())
})

test('新底座：读外壳日志目录下的两份记录，版本取外壳给的；检查更新的网络类失败同样累计 3 次才报', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tw-report-201-'))
  const logs = join(root, 'logs'), home = join(root, 'dsh')
  await mkdir(join(logs, 'campus-diagnostics'), { recursive: true }); await mkdir(join(logs, 'campus-updates'), { recursive: true }); await mkdir(home)
  const journal = name => [join(logs, name, 'operations.previous.jsonl'), join(logs, name, 'operations.jsonl')]
  // 轮转：启动开始在旧文件，结果在新文件
  await writeFile(join(logs, 'campus-diagnostics', 'operations.previous.jsonl'), diag(1, 20, 'startup-begin') + '\n')
  await writeFile(join(logs, 'campus-diagnostics', 'operations.jsonl'), diag(2, 20, 'startup-ready', { elapsedMs: 70_000 }) + '\n')
  await appendFile(join(logs, 'campus-diagnostics', 'operations.jsonl'), diag(3, 20, 'startup-window', { elapsedMs: 72_000 }) + '\n')
  const dns = n => update(n, 'error', { failedOperation: 'check', errorCode: 'ERR_NAME_NOT_RESOLVED' })
  await writeFile(join(logs, 'campus-updates', 'operations.jsonl'), [dns(3), update(4, 'idle'), dns(5)].join('\n') + '\n')
  const sent = []
  const reporter = new ErrorReporter({ stateFile: join(home, 'tokenworks-report.json'), logsDir: logs, diagnosticFiles: journal('campus-diagnostics'),
    updateFiles: journal('campus-updates'), appVersion: '0.2.201', system, now: () => Date.parse('2026-11-12T09:00:00.000Z'),
    send: async body => { sent.push(JSON.parse(body)); return { status: 204 } } })
  await reporter.collect()
  assert.equal(await reporter.flush(), 1)
  assert.equal(sent[0].version, '0.2.201')
  assert.deepEqual(sent[0].events.map(e => [e.type, e.reason, e.version]), [['startup-slow', '60s/host', '0.2.201']])
  await appendFile(join(logs, 'campus-updates', 'operations.jsonl'), [update(6, 'idle'), dns(7)].join('\n') + '\n')
  await reporter.collect()
  assert.equal(await reporter.flush(), 1)
  assert.deepEqual(sent[1].events.map(e => [e.reason, e.count]), [['check/dns', 3]])
  await reporter.collect()
  assert.equal(await reporter.flush(), 0)
})

test('进程内 note()：合并计数、原因码清洗、下次发送；关闭上报时丢弃', async () => {
  const { reporter, sent } = await fixture()
  await reporter.collect()
  await reporter.note({ type: 'llm-timeout', reason: 'ustc-llm/deepseek-flash' })
  await reporter.note({ type: 'llm-timeout', reason: 'ustc-llm/deepseek-flash' })
  await reporter.note({ type: 'llm-request-timeout', reason: 'ustc-llm/模型 名' })
  await reporter.note({ type: 'Bad Type', reason: 'x' })
  assert.equal(await reporter.flush(), 2)
  assert.deepEqual(sent[0].events.map(e => [e.type, e.reason, e.count, e.version]),
    [['llm-timeout', 'ustc-llm/deepseek-flash', 2, '0.2.102'], ['llm-request-timeout', 'other', 1, '0.2.102']])
  await reporter.setEnabled(false)
  await reporter.note({ type: 'llm-timeout', reason: 'ustc-llm/deepseek-flash' })
  await reporter.setEnabled(true)
  assert.equal(await reporter.flush(), 0)
})

test('超时的附加上下文：只留白名单键和分档词；上下文相同才合并', async () => {
  assert.deepEqual(cleanDetail({ wait: '1-3m', phase: 'tool-args', path: '/Users/me', effort: 'High Effort', network: 'campus' }),
    { network: 'campus', phase: 'tool-args', wait: '1-3m' })
  assert.equal(cleanDetail({ path: 'x' }), undefined)
  const { reporter, sent } = await fixture()
  await reporter.collect()
  const a = { wait: '3-5m', phase: 'no-output', network: 'off-campus' }
  await reporter.note({ type: 'llm-timeout', reason: 'ustc-llm/deepseek-flash', detail: a })
  await reporter.note({ type: 'llm-timeout', reason: 'ustc-llm/deepseek-flash', detail: { ...a } })
  await reporter.note({ type: 'llm-timeout', reason: 'ustc-llm/deepseek-flash', detail: { ...a, phase: 'text' } })
  assert.equal(await reporter.flush(), 2)
  assert.deepEqual(sent[0].events.map(e => [e.count, e.detail.phase]), [[2, 'no-output'], [1, 'text']])
})

test('慢启动按阶段找出最慢的一段：Electron、准备、Host、打开工作区', () => {
  const run = (...lines) => diagnosticEvents(lines.join('\n')).events.map(e => e.reason)
  assert.deepEqual(run(diag(1, 30, 'startup-begin', { elapsedMs: 2_000 }), diag(2, 30, 'startup-ready', { elapsedMs: 70_000, prepareMs: 55_000 }),
    diag(3, 30, 'startup-window', { elapsedMs: 75_000 })), ['60s/prepare'])
  assert.deepEqual(run(diag(1, 31, 'startup-begin', { elapsedMs: 65_000 }), diag(2, 31, 'startup-ready', { elapsedMs: 66_000, prepareMs: 500 }),
    diag(3, 31, 'startup-window', { elapsedMs: 67_000 })), ['60s/app'])
  assert.deepEqual(run(diag(1, 32, 'startup-begin', { elapsedMs: 1_000 }), diag(2, 32, 'startup-ready', { elapsedMs: 3_000 }),
    diag(3, 32, 'startup-window', { elapsedMs: 130_000 })), ['120s/window'])
  // 不慢的不报；没有阶段字段的旧记录照样能算
  assert.deepEqual(run(diag(1, 33, 'startup-begin'), diag(2, 33, 'startup-ready', { elapsedMs: 3_000 }), diag(3, 33, 'startup-window', { elapsedMs: 4_000 })), [])
  assert.deepEqual(run(diag(1, 34, 'startup-begin'), diag(2, 34, 'startup-ready', { elapsedMs: 61_000 }), diag(3, 34, 'startup-window', { elapsedMs: 62_000 })), ['60s/host'])
})

test('后台服务不可用：带上启动失败的插件和失败类别，仍在 64 字符内，格式不对的不报', () => {
  const { events } = diagnosticEvents([
    diag(1, 40, 'service-unavailable', { service: 'sessionController', missing: ['workspaceRegistry'], failed: ['workspace.EPERM'] }),
    diag(2, 40, 'service-unavailable', { service: 'sessionController', missing: [], failed: ['api-session.TypeError'] }),
    diag(3, 40, 'service-unavailable', { service: 'sessionController', missing: ['workspaceRegistry'], failed: ['C:\\Users\\someone', 7] }),
  ].join('\n'))
  assert.deepEqual(events.map(e => e.reason), ['sessionController:workspaceRegistry:workspace.EPERM',
    'sessionController:self:api-session.TypeError', 'sessionController:workspaceRegistry'])
  const all = ['agentDefaultModel', 'agents', 'attachments', 'fileUploads', 'fs', 'llm', 'remoteAccess', 'sessions']
  const long = serviceReason('sessionController', all, ['storage.malformed-medium', 'workspace.inconsistent'])
  assert.ok(long.length <= 64 && /^[A-Za-z0-9_.:/-]+$/.test(long), long)
  // 放不下时缺的服务名让位，失败的插件保住第一个。
  assert.equal(long, 'sessionController:more:storage.malformed-medium/more')
  const longest = serviceReason('s'.repeat(48), ['m'.repeat(48)], [`${'e'.repeat(24)}.${'c'.repeat(23)}`, 'workspace.EPERM'])
  assert.ok(longest.length <= 64, longest)
})

test('后台服务不可用：只报服务名和它缺的服务，64 字符内，路径之类的不报', () => {
  const { events } = diagnosticEvents([
    diag(1, 40, 'service-unavailable', { service: 'sessionController', missing: ['sessionQuery', 'agents'] }),
    diag(2, 40, 'service-recovered', { service: 'sessionController' }),
    diag(3, 40, 'service-unavailable', { service: 'sessionController', missing: [] }),
  ].join('\n'))
  assert.deepEqual(events.map(e => [e.type, e.reason]), [
    ['service-unavailable', 'sessionController:agents/sessionQuery'], ['service-unavailable', 'sessionController:self']])
  const all = ['agentDefaultModel', 'agents', 'attachments', 'fileUploads', 'fs', 'llm', 'remoteAccess', 'sessions']
  const long = serviceReason('sessionController', all)
  assert.ok(long.length <= 64 && long.endsWith('/more') && long.startsWith('sessionController:agentDefaultModel/agents'), long)
  assert.match(long, /^[A-Za-z0-9_.:/-]{0,80}$/, '服务端的原因格式')
  assert.equal(serviceReason('sessionController', ['/Users/someone', 'agents']), 'sessionController:agents')
  assert.equal(serviceReason('../x', ['agents']), 'other')
  assert.equal(serviceReason('sessionController', [`a${'b'.repeat(47)}`, `c${'d'.repeat(47)}`]), 'sessionController:more')
})

test('Windows 安装失败报告：文件名取环节和本机时间，开头只取错误码，路径不读', async () => {
  const local = (y, mo, d, h, mi, sec) => new Date(y, mo - 1, d, h, mi, sec).toISOString()
  assert.deepEqual(installerEvents(['directory-failure-20261115-101500.log', 'extract-failure-20261114-090000.log', 'crash-x.log',
    'directory-failure-2026111-101500.log'], `${local(2026, 11, 14, 9, 0, 0)} extract-failure-20261114-090000.log`).map(e => [e.type, e.reason, e.time]),
  [['install-failed', 'directory', local(2026, 11, 15, 10, 15, 0)]])
  assert.equal(installerDetail('directory', '\ufeffOperation: MoveFileExW\r\nWindows error: 32 (The process cannot access the file)\r\nSource: C:\\Users\\someone\r\n'), '32')
  assert.equal(installerDetail('extract', 'DeepSeek Harness installer: extraction failed\r\nTime: 2026\r\nResult: 7-Zip exit code 2 (fatal error)\r\n'), 'exit-2')
  // 7-Zip 输出里的固定提示 → 原因词；路径在「7-Zip output:」之前，不参与匹配。
  const extract = (output, archive = 'C:\\Users\\someone\\AppData\\Local\\Temp\\nsa1.tmp\\app-64.7z') =>
    `DeepSeek Harness installer: extraction failed\r\nTime: 2026\r\nResult: 7-Zip exit code 2 (fatal error)\r\nArchive: ${archive}\r\nDestination: C:\\Apps\\x\r\nWindows: 10.0.19045\r\n\r\n7-Zip output:\r\n${output}\r\n`
  assert.equal(installerDetail('extract', extract('ERROR: C:\\Apps\\x\\resources\\app.asar\r\nCan not open output file : The process cannot access the file because it is being used by another process.')), 'exit-2/in-use')
  assert.equal(installerDetail('extract', extract('ERROR: C:\\Apps\\x\\a.dll\r\nCan not open output file : 拒绝访问。')), 'exit-2/access-denied')
  assert.equal(installerDetail('extract', extract('ERROR: There is not enough space on the disk. : C:\\Apps\\x\\a.dll')), 'exit-2/disk-full')
  assert.equal(installerDetail('extract', extract('ERROR: C:\\Apps\\x\\a.js\r\nCan not open output file : 文件名或扩展名太长。')), 'exit-2/path-too-long')
  assert.equal(installerDetail('extract', extract('ERROR: app-64.7z\r\nOpen ERROR: Cannot open the file as [7z] archive\r\n\r\nERRORS:\r\nIs not archive')), 'exit-2/not-archive')
  assert.equal(installerDetail('extract', extract('ERROR: Data Error : resources\\app.asar\r\nERRORS:\r\nUnexpected end of data')), 'exit-2/corrupt')
  assert.equal(installerDetail('extract', extract('ERROR: Can not open output file : 操作无法成功完成，因为文件包含病毒或潜在的垃圾软件。')), 'exit-2/antivirus')
  assert.equal(installerDetail('extract', extract('ERROR: Can not open output file : 某种别的原因')), 'exit-2/open-file')
  assert.equal(installerDetail('extract', extract('(none)')), 'exit-2')
  // 只在路径里出现的词不算：用户名叫 Data Error 也不会被认成 corrupt。
  assert.equal(installerDetail('extract', extract('(none)', 'C:\\Users\\Data Error\\a.7z')), 'exit-2')
  assert.equal(installerDetail('extract', 'Result: Windows error 5 while running 7-Zip (Access is denied.)\r\n'), 'win-5')
  assert.equal(installerDetail('extract', 'Result: Windows error 32 while running 7-Zip (The process cannot access the file because it is being used by another process.)\r\nArchive: x\r\n'), 'win-32')
  // 同一秒的两份报告：只存了时间的游标比两份都小，存了第一份的游标后第二份照样报。
  const same = ['extract-failure-20261115-101500.log', 'directory-failure-20261115-101500.log']
  assert.equal(installerEvents(same, local(2026, 11, 15, 10, 15, 0)).length, 2)
  assert.deepEqual(installerEvents(same, `${local(2026, 11, 15, 10, 15, 0)} directory-failure-20261115-101500.log`).map(e => e.name), ['extract-failure-20261115-101500.log'])
  assert.equal(installerDetail('extract', 'Result: 7-Zip terminated with status 0xC0000005\r\n'), '0xC0000005')
  assert.equal(installerDetail('extract', 'Result: something else 2\r\n'), '')
  assert.equal(installerDetail('directory', 'Source: C:\\Users\\u32\r\n'), '')

  const root = await mkdtemp(join(tmpdir(), 'tw-installer-'))
  const logs = join(root, 'logs'), installer = join(root, 'installer-logs'), home = join(root, 'dsh')
  for (const dir of [logs, installer, home]) await mkdir(dir, { recursive: true })
  const now = new Date(2026, 10, 15, 12, 0, 0).getTime()
  await writeFile(join(installer, 'directory-failure-20261115-101500.log'), 'Operation: MoveFileExW\r\nWindows error: 5 (Access is denied.)\r\nSource: C:\\secret\r\n')
  await writeFile(join(installer, 'extract-failure-20261001-101500.log'), 'Result: exit code 2\r\n') // 一周以前的不补报
  const sent = []
  const reporter = new ErrorReporter({ stateFile: join(home, 'tokenworks-report.json'), logsDir: logs, installerLogs: installer, appVersion: '0.2.204',
    system, now: () => now, send: async body => { sent.push(JSON.parse(body)); return { status: 204 } } })
  await reporter.collect()
  assert.equal(await reporter.flush(), 1)
  assert.deepEqual(sent[0].events.map(e => [e.type, e.reason]), [['install-failed', 'directory/5']])
  assert.equal(JSON.stringify(sent).includes('secret'), false)
  await reporter.collect()
  assert.equal(await reporter.flush(), 0, '同一份报告不重复上报')
})

test('读取 tokenworks-host.log 采集 drain 事件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tw-host-log-'))
  const logs = join(root, 'logs'), home = join(root, 'dsh')
  await mkdir(logs, { recursive: true }); await mkdir(home, { recursive: true })
  await writeFile(join(logs, 'tokenworks-host.log'), '[desktop] initial line\n')
  const sent = []
  const reporter = new ErrorReporter({
    stateFile: join(home, 'tokenworks-report.json'), logsDir: logs, appVersion: '0.2.205', system,
    now: () => T0,
    send: async body => { sent.push(JSON.parse(body)); return { status: 204 } },
  })
  await reporter.collect()
  await appendFile(join(logs, 'tokenworks-host.log'), 'desktop update: waiting for 1 admitted request(s): POST /api/rpc/skillManager.catalog (12s)\n')
  await reporter.collect()
  assert.equal(await reporter.flush(), 1)
  assert.deepEqual(sent[0].events.map(e => [e.type, e.reason]), [['update-failed', 'drain/api/rpc/skillManager.catalog']])
  await reporter.collect()
  assert.equal(await reporter.flush(), 0)
})

test('旧版无 file 字段的 log 游标不套用到 tokenworks-host.log，从头读取', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tw-host-migrate-'))
  const logs = join(root, 'logs'), home = join(root, 'dsh')
  await mkdir(logs, { recursive: true }); await mkdir(home, { recursive: true })
  const stateFile = join(home, 'tokenworks-report.json')
  const drainLine = 'desktop update: waiting for 1 admitted request(s): POST /api/rpc/skillManager.catalog (12s)\n'
  // 写入带 legacy { offset: 500 }（无 file 字段）的状态
  await writeFile(stateFile, JSON.stringify({
    schemaVersion: 1, installId: '00000000-0000-4000-8000-000000000001', enabled: true,
    log: { offset: 500 }, crash: 'crash-9999', trace: '2099-01-01T00:00:00.000Z',
    diag: '2099-01-01T00:00:00.000Z', updates: '2099-01-01T00:00:00.000Z', installer: '2099-01-01T00:00:00.000Z',
    startup: null, diagStartup: null, pending: [], sent: {},
  }))
  // tokenworks-host.log 总长 > 500，但事件在前 500 字节内：若错把旧 offset 500 套在新文件上会漏报
  await writeFile(join(logs, 'tokenworks-host.log'), drainLine + 'y'.repeat(600) + '\n')
  const sent = []
  const reporter = new ErrorReporter({
    stateFile, logsDir: logs, appVersion: '0.2.205', system, now: () => T0,
    send: async body => { sent.push(JSON.parse(body)); return { status: 204 } },
  })
  await reporter.collect()
  assert.equal(await reporter.flush(), 1)
  assert.deepEqual(sent[0].events.map(e => [e.type, e.reason]), [['update-failed', 'drain/api/rpc/skillManager.catalog']])
})

test('collect 首次运行必落盘，无新增且游标不变时跳过重复落盘，flush 消费或取消响应体', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tw-report-dirty-'))
  const logs = join(root, 'logs'), home = join(root, 'dsh')
  await mkdir(logs, { recursive: true }); await mkdir(home, { recursive: true })
  const stateFile = join(home, 'tokenworks-report.json')
  let cancelled = 0
  const reporter = new ErrorReporter({
    stateFile, logsDir: logs, appVersion: '0.3.2', system, now: () => T0,
    send: async () => ({ status: 204, body: { cancel: async () => { cancelled++ } } }),
  })
  assert.equal(await reporter.collect(), 0)
  const created = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.equal(created.schemaVersion, 1)
  assert.equal(typeof created.installId, 'string')
  let saves = 0
  const origSave = reporter.save.bind(reporter)
  reporter.save = async (...args) => { saves++; return origSave(...args) }
  assert.equal(await reporter.collect(), 0)
  assert.equal(saves, 0, 'no-op collect after persisted state must not rewrite tokenworks-report.json')
  await reporter.note({ type: 'crash', reason: 'renderer/oom' })
  assert.equal(await reporter.flush(), 1)
  assert.equal(cancelled, 1, 'flush must cancel unused response body')
})

// 与外壳一样，用 util.inspect 渲染报错写进崩溃报告的 error 段（crash-report.ts renderCrashReport）。
class DesktopHostFatalError extends Error { name = 'DesktopHostFatalError' }
const crashFile = (source, phase, error) => [`time: 2026-12-14T07:16:00.000Z`, `source: ${source}`, `phase: ${phase}`, 'app: 词元工坊 0.3.1', '',
  '--- error ---', inspect(error, { depth: 6, maxStringLength: 64 * 1024, breakLength: 120 }), '',
  '--- renderer console (error level, oldest first) ---', '(no error-level renderer console output was captured)', ''].join('\n')
const hostStartupError = () => new DesktopHostFatalError([
  'dsh: startup failed: 1 required plugin did not activate',
  'Plugins disabled as incompatible with this version (6): @deepseek-ai/dsh-session@0.2.0-rc.2+build.7, dsh-wechat@0.17.2, '
    + 'my-secret-tool@1.0.0, @deepseek-ai/dsh-agent@0.2.0-rc.2, +2 more',
  '',
  'Failed plugins (3):',
  '  campus-bootstrap (required)',
  '    Package: @ustc/tokenworks-bootstrap',
  '    TypeError: Cannot read properties of undefined (reading \'x\') at C:\\Users\\张三\\AppData\\x.js',
  '',
  '        at activate (C:\\Users\\张三\\x.js:1:1)',
  '    Package: not-a-section-line',
  '  my-row',
  '    Package: file:///srv/zhangsan/plugins/mine/index.js',
  '  zhangsan-notes',
  '    Package: zhangsan-private-notes',
  '',
  'Plugins waiting for services (4):',
  '  Plugin                      Missing services',
  '  session (required)          workspaceRegistry',
  '  zhangsan-entry (required)   sessions',
  '  C:\\Users\\张三 (required)    sessions',
  '  optional-thing              sessions',
].join('\n'))

test('启动失败带出是哪些插件：随包和官方作用域的报包名与版本，用户自装的记 user-plugin，路径和原因不读', () => {
  const names = { userEntries: new Set(['zhangsan-entry']), bundled: new Set(['@ustc/tokenworks-bootstrap', 'dsh-wechat']) }
  const events = startupPluginEvents(crashFile('host', 'startup', hostStartupError()), 'host', names)
  assert.deepEqual(events.map(e => e.reason), [
    'host/failed/ustc/tokenworks-bootstrap', 'host/failed/user-plugin',
    'host/waiting/session', 'host/waiting/user-plugin', 'host/waiting/other',
    'host/incompatible/deepseek-ai/dsh-session:0.2.0-rc.2', 'host/incompatible/dsh-wechat:0.17.2', 'host/incompatible/user-plugin',
    'host/more',
  ])
  for (const { type, reason } of events) {
    // 与 ai-bootstrap reports.py 的白名单一致，不合格整批会被拒。
    assert.match(type, /^[a-z][a-z0-9-]{0,47}$/)
    assert.match(reason, /^[A-Za-z0-9_.:/-]{0,80}$/)
    assert.doesNotMatch(reason, /zhangsan|secret|Users|张三|file|TypeError/)
  }
  // 名单取不到时，非官方作用域的包都记 user-plugin。
  assert.deepEqual(startupPluginEvents(crashFile('host', 'startup', hostStartupError()), 'host').slice(0, 2).map(e => e.reason),
    ['host/failed/ustc/tokenworks-bootstrap', 'host/failed/user-plugin'])
})

test('启动失败带出插件：每类至多 3 个、总共至多 8 个，其余记一条 more；别的报错不出插件事件', () => {
  const many = n => Array.from({ length: n }, (_, i) => `  entry-${i} (required)   sessions`)
  const error = new DesktopHostFatalError(['dsh: startup failed: 5 required plugins did not activate', '',
    'Plugins waiting for services (5):', '  Plugin   Missing services', ...many(5)].join('\n'))
  assert.deepEqual(startupPluginEvents(crashFile('host', 'startup', error), 'host').map(e => e.reason),
    ['host/waiting/entry-0', 'host/waiting/entry-1', 'host/waiting/entry-2', 'host/more'])
  assert.deepEqual(startupPluginEvents(crashFile('host', 'startup', new Error('dsh desktop host exited with 1')), 'host'), [])
  assert.deepEqual(startupPluginEvents('no error section', 'host'), [])
  // 指纹不变：仍按第一行算，840e35 与以前的上报可对照。
  assert.equal(crashDetail(crashFile('host', 'startup', hostStartupError())), 'other-840e35')
})

test('界面启动失败（web boot）：必需条目取包名（去掉子路径），等服务和失败分开报', () => {
  const error = new Error(['web boot: 2 required entries did not activate',
    '@deepseek-ai/dsh-client-ui-session (required): pending (waiting for services: sessionStatus)',
    '@deepseek-ai/dsh-api-session-controller/client (required): TypeError: x is not a function',
    'zhangsan-widget/client: failed at C:\\Users\\张三',
    'my-own-panel (required): boom'].join('\n'))
  const events = startupPluginEvents(crashFile('web-boot', 'running', error), 'web-boot')
  assert.deepEqual(events.map(e => e.reason), ['web-boot/failed/deepseek-ai/dsh-api-session-controller', 'web-boot/failed/user-plugin',
    'web-boot/waiting/deepseek-ai/dsh-client-ui-session'])
  assert.equal(crashDetail(crashFile('web-boot', 'running', error)), 'other-fc590b')
})

test('采集：启动失败的崩溃报告后面跟着 startup-plugin 事件，时间相同，同一插件反复失败合并计数', async () => {
  const { logs, home, updates } = await fixture()
  const sent = []
  const reporter = new ErrorReporter({
    stateFile: join(home, 'tokenworks-report.json'), logsDir: logs, traceFiles: [join(updates, 'update-trace.jsonl')], system,
    now: () => T0, send: async body => { sent.push(JSON.parse(body)); return { status: 204 } },
    userEntries: async () => ['zhangsan-entry'], bundledPackages: async () => ['@ustc/tokenworks-bootstrap', 'dsh-wechat'],
  })
  // 插件清单放在 2 KB 之后，也要读到。
  const padded = new DesktopHostFatalError(hostStartupError().message.replace('Failed plugins (3):', `${'x'.repeat(3000)}\n\nFailed plugins (3):`))
  await writeFile(join(logs, 'crash-2026-10-19T01-00-00-000Z-host.log'), crashFile('host', 'startup', padded))
  await writeFile(join(logs, 'crash-2026-10-19T02-00-00-000Z-host.log'), crashFile('host', 'startup', hostStartupError()))
  await writeFile(join(logs, 'crash-2026-10-19T03-00-00-000Z-renderer.log'), crashFile('renderer', 'running', new Error('Desktop renderer exited: oom')))
  await reporter.collect()
  await reporter.flush()
  const events = sent[0].events
  assert.deepEqual(events.slice(0, 2).map(e => [e.type, e.reason, e.count, e.time]), [
    ['startup-failed', 'host/other-840e35', 2, '2026-10-19T02:00:00.000Z'],
    ['startup-plugin', 'host/failed/ustc/tokenworks-bootstrap', 2, '2026-10-19T02:00:00.000Z'],
  ])
  assert.ok(events.some(e => e.type === 'startup-plugin' && e.reason === 'host/waiting/user-plugin' && e.count === 2))
  assert.deepEqual(events.at(-1).reason, 'renderer/oom')
  assert.doesNotMatch(JSON.stringify(sent), /zhangsan|张三|Users|secret/)
})

test('Host 以 crashpad 的 0xFFFF7003 等码退出时，从 stderr 末尾认出 V8 内存耗尽或其他致命错误，认不出记 native', () => {
  const report = stderr => `time: 2026-12-16T00:18:00.000Z\nsource: host\nphase: running\n\n--- error ---\n`
    + `Error: dsh desktop host exited with 4294930435: ${stderr}\n    at ChildProcess.<anonymous> (/srv/zhangsan/app.asar/main.js:1:1)\n\n`
    + '--- renderer console (error level, oldest first) ---\n(no error-level renderer console output was captured)\n'
  const chatter = '[dsh-wechat] session/event listener attached\n'.repeat(2000)
  assert.equal(crashDetail(report(`${chatter}\n<--- Last few GCs --->\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`)), 'oom/0xFFFF7003')
  assert.equal(crashDetail(report(`${chatter}\n#\n# Fatal JavaScript invalid size error 169220804\n#`)), 'oom/0xFFFF7003')
  assert.equal(crashDetail(report(`${chatter}\n#\n# Fatal error in , line 0\n# Check failed: !IsFreeSpaceOrFiller(*object).\n#`)), 'v8-fatal/0xFFFF7003')
  assert.equal(crashDetail(report(`${chatter}\n  # node[4242]: void node::fs::Close() at ../src/node_file.cc:1\n  # Assertion failed: (fd) >= (0)`)), 'v8-fatal/0xFFFF7003')
  assert.equal(crashDetail(report(chatter)), 'native/0xFFFF7003')
  assert.equal(crashDetail(report('')), 'native/0xFFFF7003')
  // 致命措辞只认 stderr 末尾：前面插件打出的同样字样不算。
  assert.equal(crashDetail(report(`Check failed: config ok (plugin log)\n${chatter}`)), 'native/0xFFFF7003')
  // 别的退出码照旧；没有退出说明的报错不看致命措辞。
  assert.equal(crashDetail(report('').replace('4294930435', '3221225477')), 'exit/0xC0000005')
  assert.equal(crashDetail('--- error ---\nError: Check failed: x\n'), errorCode('Error: Check failed: x'))
})

test('Host 崩溃报告读到 256 KB：stderr 很长时末尾的致命输出也能认出', async () => {
  const { logs, reporter, sent } = await fixture()
  // 外壳只留 stderr 最后 64K 字符（host-process.ts MAX_HOST_DIAGNOSTIC_CHARS），中文约 180 KB。
  const chatter = '插件输出，'.repeat(12_000)
  await writeFile(join(logs, 'crash-2026-10-19T01-00-00-000Z-host.log'), `source: host\nphase: running\n\n--- error ---\n`
    + `Error: dsh desktop host exited with 4294930435: ${chatter}\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n\n--- renderer console (error level, oldest first) ---\n`)
  await reporter.collect()
  await reporter.flush()
  assert.deepEqual(sent[0].events.map(e => [e.type, e.reason]), [['crash', 'host/oom/0xFFFF7003']])
})
