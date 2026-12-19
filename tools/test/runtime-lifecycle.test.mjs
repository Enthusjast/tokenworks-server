// 生命周期（§7）：假安装 + 假 Host 走一遍 start / status / stop / restart、崩溃与孤儿，
// 外加就绪握手、TLS 与 IPv6 传输、systemd 单元。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG, readConfig, trustedCa } from '../../edition/runtime/cli/lib/config.mjs'
import { requestOnce } from '../../edition/runtime/cli/lib/host-client.mjs'
import { lockFiles } from '../../edition/runtime/cli/lib/lock.mjs'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'
import { identityFields, pidIdentity } from '../../edition/runtime/cli/lib/pid-identity.mjs'
import { runReadiness } from '../../edition/runtime/cli/lib/readiness.mjs'
import { writeState } from '../../edition/runtime/cli/lib/state.mjs'
import { unit } from '../../edition/runtime/cli/lib/commands/service.mjs'
import { stageCli } from '../build/build-runtime.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const alive = pid => pidIdentity(pid) !== null

const write = (file, content, mode) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content, mode === undefined ? {} : { mode })
}

/**
 * 假 Host 的请求处理：/connect 换 cookie、带 token 的首页、首页本身、/api 远程方法。
 * 自包含（只用全局对象），脚本里的假 Host 也用它。
 */
function handle(request, response, mode) {
  const url = new URL(request.url, 'http://localhost')
  const cookie = name => ({ 'set-cookie': `${name}=session; Path=/; HttpOnly` })
  if (url.pathname === '/connect') { response.writeHead(302, { ...cookie('host-authentication-token'), location: '/' }); response.end(); return }
  if (url.pathname === '/' && url.searchParams.has('token')) { response.writeHead(303, { ...cookie('dsh-auth'), location: '/' }); response.end(); return }
  if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>ok</title>'); return }
  if (!url.pathname.startsWith('/api/')) { response.writeHead(404); response.end(); return }
  let body = ''
  request.on('data', chunk => { body += chunk })
  request.on('end', () => {
    const call = JSON.parse(body)
    const reply = result => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ type: 'server-response', rpcId: call.rpcId, result }))
    }
    const ok = value => reply({ ok: true, value })
    const bad = message => reply({ ok: false, error: { code: 'fake', message } })
    if (call.method === 'tokenworksUpdates/status') return ok({ active: mode !== 'no-configuration', awaitingConfirmation: false, consumersReady: true, busy: false, restartRequired: false })
    if (mode === 'no-oidc' && call.method.startsWith('oidcAccounts/')) return bad('学校登录 backend 还没起来')
    if (call.method === 'oidcAccounts/configuration') return ok({ profiles: [{ id: 'ustc' }] })
    if (call.method === 'oidcAccounts/status') return ok({ profileID: 'ustc', state: 'disconnected' })
    return bad(`unknown method ${call.method}`)
  })
}

// 假 dsh：打印带 token 的启动行，起一个只实现协议骨架的 Web 服务。
// Office / Chrome 的替身是两个子进程：一个留在 Host 的进程组里，一个自己 setsid 逃出去；Host 退出时都不带走它们。
const FAKE_HOST = `const handle = ${handle.toString()}
const { createServer } = require('node:http')
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const args = process.argv.slice(2)
const value = (name, fallback) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback }
const host = value('--host', '127.0.0.1')
const port = Number(value('--port', '3080'))
const mode = process.env.FAKE_HOST_MODE || 'normal'
const pidDir = process.env.FAKE_HOST_PID_DIR

const inGroup = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
const escaped = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true })
escaped.unref()
if (pidDir) {
  writeFileSync(join(pidDir, 'host.pid'), String(process.pid))
  writeFileSync(join(pidDir, 'in-group.pid'), String(inGroup.pid))
  writeFileSync(join(pidDir, 'escaped.pid'), String(escaped.pid))
}
if (mode === 'crash') { console.log('假 Host 立刻崩溃'); process.exit(7) }
const server = createServer((request, response) => {
  handle(request, response, mode)
  if (mode === 'no-oidc' && request.url.startsWith('/api/oidcAccounts/')) setTimeout(() => process.exit(3), 300)
})
server.listen(port, host, () => {
  console.log('Local: http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port + '/?token=token-' + process.pid)
})
process.on('SIGTERM', () => { server.close(); process.exit(0) })
`

const APP_BOOT = `import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
export function initProfile(directory, bundles) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'tokenworks', dsh: { profile: { bundles } } }, null, 2))
}
`

/** 一份假安装：按打包的方式摆好的真 CLI（bin/、lib/tokenworks/）与真监督进程，假 dsh。 */
function installation() {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-lifecycle-'))
  const prefix = join(root, 'prefix')
  const version = join(prefix, 'versions', '0.3.3')
  const pidDir = join(root, 'pids')
  mkdirSync(pidDir, { recursive: true })
  stageCli(version)
  write(join(version, 'runtime', 'dsh', 'package.json'), '{"name":"dsh-runtime"}\n')
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.3"}\n')
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), FAKE_HOST)
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'), '{"name":"@deepseek-ai/dsh-app-boot","type":"module","main":"index.js"}\n')
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'index.js'), APP_BOOT)
  write(join(version, 'runtime', 'dsh', 'node_modules', '@ustc', 'tokenworks-desktop', 'distribution-policy.json'), '[]\n')
  write(join(version, 'share', 'runtime.patch.yml'), '- id: runtime\n')
  write(join(version, 'share', 'build.json'), '{"schemaVersion":1,"version":"0.3.3","dshVersion":"0.3.0-rc.3"}\n')
  mkdirSync(join(version, 'runtime', 'node', 'bin'), { recursive: true })
  symlinkSync(process.execPath, join(version, 'runtime', 'node', 'bin', 'node'))
  symlinkSync(version, join(prefix, 'current'), 'dir')
  const env = {
    TOKENWORKS_PREFIX: prefix, XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'),
    XDG_CONFIG_HOME: join(root, 'config'), FAKE_HOST_PID_DIR: pidDir,
  }
  const pid = name => Number(readFileSync(join(pidDir, `${name}.pid`), 'utf8'))
  const kill = pid => { try { process.kill(pid, 'SIGKILL') } catch { /* 已经不在了。 */ } }
  return {
    root, prefix, version, pidDir, env, layout: resolve(env), entry: join(version, 'bin', 'tokenworks.mjs'), pid,
    pids: () => ['host', 'in-group', 'escaped'].map(pid),
    cleanup() {
      for (const name of readdirSync(pidDir)) kill(Number(readFileSync(join(pidDir, name), 'utf8')))
      for (const file of [resolve(env).stateFile, lockFiles(resolve(env)).instance]) {
        try { kill(JSON.parse(readFileSync(file, 'utf8')).pid) } catch { /* 没有状态或锁。 */ }
      }
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function cli(fixture, args, { mode = 'normal', timeout = 60_000 } = {}) {
  const result = spawnSync(process.execPath, [fixture.entry, ...args], {
    env: { ...process.env, ...fixture.env, FAKE_HOST_MODE: mode }, encoding: 'utf8', timeout,
  })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function cliAsync(fixture, args, { mode = 'normal' } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [fixture.entry, ...args], { env: { ...process.env, ...fixture.env, FAKE_HOST_MODE: mode }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('exit', code => resolve({ status: code, stdout, stderr }))
  })
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createHttpServer()
    server.once('error', reject)
    server.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitGone(pids, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (pids.some(alive) && Date.now() < deadline) await sleep(50)
  return pids.filter(alive)
}

test('start reaches ready, a second start is refused, and stop leaves no process behind', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    const started = cli(fixture, ['start', '--port', String(port)])
    assert.equal(started.status, 0, `${started.stdout}\n${started.stderr}`)
    assert.match(started.stdout, new RegExp(`已启动：http://127\\.0\\.0\\.1:${port}/`))

    const status = cli(fixture, ['status', '--json'])
    assert.equal(status.status, 0, status.stderr)
    const info = JSON.parse(status.stdout)
    assert.equal(info.running, true)
    assert.equal(info.instanceId, 'default')
    assert.equal(info.phase, 'ready')
    assert.deepEqual(info.checks, { http: true, rpc: true, oidc: true, configuration: true })
    assert.equal(info.hostPid, fixture.pid('host'))
    assert.equal(info.baseURL, `http://127.0.0.1:${port}/`)
    assert.equal(info.account, '未登录')

    // 实例锁在监督进程手里；操作锁已经放掉。
    const files = lockFiles(fixture.layout)
    const holder = JSON.parse(readFileSync(files.instance, 'utf8'))
    assert.equal(holder.pid, info.pid)
    assert.equal(holder.role, 'supervisor')
    assert.equal(existsSync(files.operation), false)

    // 启动地址里的 token 不进默认输出，显式要才给。
    const plain = cli(fixture, ['url'])
    assert.equal(plain.status, 0)
    assert.doesNotMatch(plain.stdout, /token=/)
    assert.match(cli(fixture, ['url', '--token']).stdout, /token=token-/)
    // 日志里也不留 token。
    assert.doesNotMatch(readFileSync(fixture.layout.logFile, 'utf8'), /token=token-/)

    const again = cli(fixture, ['start', '--port', String(port)])
    assert.equal(again.status, 3)
    assert.match(again.stderr, /已经在运行/)

    const stopped = cli(fixture, ['stop'])
    assert.equal(stopped.status, 0, stopped.stderr)
    assert.match(stopped.stdout, /已停止/)
    assert.deepEqual(await waitGone([info.pid, ...fixture.pids()]), [])
    assert.equal(existsSync(fixture.layout.stateFile), false)
    assert.equal(existsSync(files.instance), false)
    assert.equal(cli(fixture, ['status']).status, 2)
  } finally { fixture.cleanup() }
})

test('two concurrent starts on different ports leave exactly one instance', async () => {
  const fixture = installation()
  try {
    const [first, second] = await Promise.all([
      cliAsync(fixture, ['start', '--port', String(await freePort())]),
      cliAsync(fixture, ['start', '--port', String(await freePort())]),
    ])
    const loser = first.status === 0 ? second : first
    const winner = first.status === 0 ? first : second
    assert.equal(winner.status, 0, `${winner.stdout}\n${winner.stderr}`)
    assert.equal(loser.status, 3, `${loser.stdout}\n${loser.stderr}`)
    assert.match(loser.stderr, /另一个操作正在进行|已经在运行/)

    const state = JSON.parse(readFileSync(fixture.layout.stateFile, 'utf8'))
    assert.equal(state.phase, 'ready')
    assert.equal(state.hostPid, fixture.pid('host'))
    assert.equal(alive(state.pid), true)
    assert.equal(cli(fixture, ['stop']).status, 0)
    assert.deepEqual(await waitGone([state.pid, ...fixture.pids()]), [])
  } finally { fixture.cleanup() }
})

test('restart replaces the Host and cleans up the previous tree', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    assert.equal(cli(fixture, ['start', '--port', String(port)]).status, 0)
    const before = JSON.parse(cli(fixture, ['status', '--json']).stdout)
    const old = [before.pid, ...fixture.pids()]

    const restarted = cli(fixture, ['restart', '--port', String(port)])
    assert.equal(restarted.status, 0, `${restarted.stdout}\n${restarted.stderr}`)
    const after = JSON.parse(cli(fixture, ['status', '--json']).stdout)
    assert.equal(after.running, true)
    assert.equal(after.phase, 'ready')
    assert.notEqual(after.hostPid, before.hostPid)
    assert.equal(after.hostPid, fixture.pid('host'))
    assert.deepEqual(await waitGone(old), [])
    assert.equal(cli(fixture, ['stop']).status, 0)
  } finally { fixture.cleanup() }
})

test('a Host that crashes or never becomes ready is reported, and nothing is left running', async () => {
  const fixture = installation()
  try {
    const crashed = cli(fixture, ['start', '--port', String(await freePort())], { mode: 'crash' })
    assert.equal(crashed.status, 1)
    assert.match(crashed.stderr, /Host 在就绪之前退出（退出码 7）/)
    assert.match(readFileSync(fixture.layout.logFile, 'utf8'), /Host 退出（code=7 signal=null）/)
    // start 收尾：没有进程留着，状态文件和锁都清掉。
    assert.deepEqual(await waitGone(fixture.pids()), [])
    assert.equal(existsSync(fixture.layout.stateFile), false)
    assert.equal(existsSync(lockFiles(fixture.layout).instance), false)

    // 学校登录 backend 起不来：就绪检查等不到通过，Host 随后退出，start 把原因和日志末尾打出来。
    const notReady = cli(fixture, ['start', '--port', String(await freePort())], { mode: 'no-oidc' })
    assert.equal(notReady.status, 1)
    assert.match(notReady.stderr, /Host 在就绪之前退出（退出码 3）/)
    assert.match(notReady.stderr, /学校登录 backend 还没起来/)
    assert.deepEqual(await waitGone(fixture.pids()), [])
    assert.equal(existsSync(fixture.layout.stateFile), false)
  } finally { fixture.cleanup() }
})

test('a killed supervisor leaves orphans that start refuses, doctor reports and stop cleans up', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    assert.equal(cli(fixture, ['start', '--port', String(port)]).status, 0)
    const info = JSON.parse(cli(fixture, ['status', '--json']).stdout)
    const orphans = fixture.pids()
    process.kill(info.pid, 'SIGKILL')
    assert.deepEqual(await waitGone([info.pid]), [])
    assert.equal(orphans.every(alive), true, '监督进程被杀后 Host 与子进程都还在')
    // 实例锁留下了死锁；状态文件里的 PID 已经不在了。
    assert.equal(existsSync(lockFiles(fixture.layout).instance), true)

    assert.equal(cli(fixture, ['status']).status, 2)
    const again = cli(fixture, ['start', '--port', String(port)])
    assert.equal(again.status, 1)
    assert.match(again.stderr, /孤儿 Runtime/)
    assert.match(cli(fixture, ['doctor']).stdout, /孤儿 Runtime/)

    const stopped = cli(fixture, ['stop'])
    assert.equal(stopped.status, 0, stopped.stderr)
    assert.match(stopped.stdout, /清理了 1 个孤儿/)
    assert.deepEqual(await waitGone(orphans), [])
    // 死锁不妨碍下一次启动。
    assert.equal(cli(fixture, ['start', '--port', String(port)]).status, 0)
    assert.equal(cli(fixture, ['stop']).status, 0)
  } finally { fixture.cleanup() }
})

test('a state file whose pid now belongs to another process is not running, and stop leaves that process alone', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    await writeState(fixture.layout, {
      ...identityFields(pidIdentity(process.pid)), pidStartTime: '1',
      hostPid: process.pid, baseURL: `http://127.0.0.1:${port}/`, launchURL: `http://127.0.0.1:${port}/?token=stale`,
      phase: 'ready', version: '0.3.3', dshVersion: '0.3.0-rc.3', startedAt: new Date().toISOString(), exitCode: null,
    })
    const status = cli(fixture, ['status'])
    assert.equal(status.status, 2)
    assert.match(status.stdout, /未运行/)
    const stopped = cli(fixture, ['stop'])
    assert.equal(stopped.status, 0)
    assert.match(stopped.stdout, /状态文件里的进程已经不在了/)
    assert.equal(alive(process.pid), true)
    assert.equal(existsSync(fixture.layout.stateFile), false)
  } finally { fixture.cleanup() }
})

test('start migrates the data once, and refuses data that a newer version migrated', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    assert.equal(cli(fixture, ['start', '--port', String(port)]).status, 0)
    assert.equal(cli(fixture, ['stop']).status, 0)
    const journalFile = join(fixture.layout.stateHome, 'migrations.json')
    assert.deepEqual(JSON.parse(readFileSync(journalFile, 'utf8')).versions, { config: 2, profile: 2, remote: 2, credentials: 2 })

    // 比本版本新的数据（schema 3）：不迁、不改、不拉起 Host。
    const newer = `${JSON.stringify({ schemaVersion: 1, versions: { config: 3, profile: 2, remote: 2, credentials: 2 }, steps: [], failure: null })}\n`
    writeFileSync(journalFile, newer)
    const refused = cli(fixture, ['start', '--port', String(port)])
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /数据已经迁移到 schema 3/)
    assert.equal(readFileSync(journalFile, 'utf8'), newer)
    assert.equal(existsSync(lockFiles(fixture.layout).instance), false)
    assert.equal(existsSync(fixture.layout.stateFile), false)
  } finally { fixture.cleanup() }
})

/** 不起服务，按 URL 直接回放假 Host 的响应。 */
function fakeTransport({ failConnect = 0, noOidc = false, noConfiguration = false } = {}) {
  const seen = []
  let connects = 0
  const requestImpl = async (url, options = {}) => {
    const target = new URL(url)
    seen.push(target.origin + target.pathname)
    if (target.pathname === '/connect') {
      if (connects++ < failConnect) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      return { status: 302, setCookie: ['host-authentication-token=session; Path=/'], text: '' }
    }
    if (target.pathname === '/' && target.searchParams.has('token')) return { status: 303, setCookie: ['dsh-auth=session; Path=/'], text: '' }
    if (target.pathname === '/') return { status: 200, setCookie: [], text: '<!doctype html>' }
    if (target.pathname.startsWith('/api/')) {
      const request = JSON.parse(options.body)
      const value = request.method === 'tokenworksUpdates/status' ? { active: !noConfiguration }
        : noOidc ? undefined
        : request.method === 'oidcAccounts/configuration' ? { profiles: [{ id: 'ustc' }] }
        : request.method === 'oidcAccounts/status' ? { profileID: 'ustc', state: 'disconnected' } : undefined
      return {
        status: 200, setCookie: [],
        text: JSON.stringify({
          type: 'server-response', rpcId: request.rpcId,
          result: value === undefined ? { ok: false, error: { code: 'fake', message: '学校登录 backend 还没起来' } } : { ok: true, value },
        }),
      }
    }
    return { status: 404, setCookie: [], text: '' }
  }
  return { requestImpl, seen }
}

const noSleep = async () => {}

test('readiness needs a launch URL for this instance with a token, then connect, health RPC, index and the login backend', async () => {
  const baseURL = 'http://127.0.0.1:3080/'
  const { requestImpl, seen } = fakeTransport()
  const ready = await runReadiness({ baseURL, launchURL: `${baseURL}?token=secret`, requestImpl, sleepImpl: noSleep })
  assert.deepEqual(ready, { ok: true, checks: { http: true, rpc: true, oidc: true, configuration: true }, failures: [] })
  assert.deepEqual(seen, [
    'http://127.0.0.1:3080/connect', 'http://127.0.0.1:3080/api/tokenworksUpdates/status', 'http://127.0.0.1:3080/',
    'http://127.0.0.1:3080/', 'http://127.0.0.1:3080/api/oidcAccounts/configuration', 'http://127.0.0.1:3080/api/oidcAccounts/status',
  ])

  // 学校配置没下发照样算就绪（否则用户没法进 Web 界面去下载配置），但如实报告。
  const unconfigured = await runReadiness({ baseURL, launchURL: `${baseURL}?token=secret`, requestImpl: fakeTransport({ noConfiguration: true }).requestImpl, sleepImpl: noSleep })
  assert.equal(unconfigured.ok, true)
  assert.equal(unconfigured.checks.configuration, false)

  // 连接被拒会重试；健康 RPC、首页或登录 backend 不过都算失败。
  let pauses = 0
  const retried = await runReadiness({ baseURL, launchURL: `${baseURL}?token=secret`, requestImpl: fakeTransport({ failConnect: 2 }).requestImpl, sleepImpl: async () => { pauses += 1 } })
  assert.equal(retried.ok, true)
  assert.equal(pauses, 2)
  const noOidc = await runReadiness({ baseURL, launchURL: `${baseURL}?token=secret`, requestImpl: fakeTransport({ noOidc: true }).requestImpl, sleepImpl: noSleep, timeoutMs: 0 })
  assert.equal(noOidc.ok, false)
  assert.deepEqual(noOidc.checks, { http: true, rpc: true, oidc: false, configuration: true })
  assert.match(noOidc.failures.join('；'), /oidc 未通过/)

  const foreign = await runReadiness({ baseURL, launchURL: 'http://127.0.0.1:9999/?token=secret', requestImpl, sleepImpl: noSleep })
  assert.equal(foreign.ok, false)
  assert.match(foreign.failures.join('；'), /既不是监听地址/)
  const noToken = await runReadiness({ baseURL, launchURL: baseURL, requestImpl, sleepImpl: noSleep })
  assert.equal(noToken.ok, false)
  assert.match(noToken.failures.join('；'), /没有进程 token/)
  assert.equal((await runReadiness({ baseURL, launchURL: 'not a url', requestImpl, sleepImpl: noSleep })).ok, false)
})

test('a launch URL on the public origin is accepted, and every health request still goes to the listening address', async () => {
  const baseURL = 'http://127.0.0.1:3080/'
  const { requestImpl, seen } = fakeTransport()
  const ready = await runReadiness({ baseURL, launchURL: 'https://tw.example.edu/?token=secret', advertisedOrigin: 'https://tw.example.edu', requestImpl, sleepImpl: noSleep })
  assert.equal(ready.ok, true)
  assert.equal(seen.every(url => url.startsWith('http://127.0.0.1:3080/')), true)
  // 没有声明对外地址时，外面的 origin 不算。
  const refused = await runReadiness({ baseURL, launchURL: 'https://tw.example.edu/?token=secret', requestImpl, sleepImpl: noSleep })
  assert.equal(refused.ok, false)
})

test('readiness gives up as soon as the Host exits', async () => {
  const baseURL = 'http://127.0.0.1:3080/'
  const controller = new AbortController()
  const { requestImpl } = fakeTransport({ failConnect: 1 })
  const result = await runReadiness({
    baseURL, launchURL: `${baseURL}?token=secret`, requestImpl, signal: controller.signal,
    sleepImpl: async () => { controller.abort() },
  })
  assert.equal(result.ok, false)
  assert.equal(result.failures[0], 'Host 在就绪之前退出了')
})

async function serve(host, tls) {
  const server = tls === undefined ? createHttpServer() : createHttpsServer(tls)
  server.on('request', (request, response) => handle(request, response, 'normal'))
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen({ port: 0, host }, resolve) })
  const baseURL = `${tls === undefined ? 'http' : 'https'}://${host.includes(':') ? `[${host}]` : host}:${server.address().port}/`
  return { baseURL, launchURL: `${baseURL}?token=secret`, close: () => new Promise(resolve => server.close(resolve)) }
}

test('the transport reaches a plain HTTP Host on IPv4', async () => {
  const server = await serve('127.0.0.1')
  try {
    const result = await runReadiness({ baseURL: server.baseURL, launchURL: server.launchURL })
    assert.equal(result.ok, true, result.failures.join('；'))
  } finally { await server.close() }
})

test('the transport reaches a plain HTTP Host on the IPv6 loopback', async () => {
  let server
  try { server = await serve('::1') } catch (error) {
    console.log(`跳过：没有 IPv6 回环（${error.code}）`)
    return
  }
  try {
    const result = await runReadiness({ baseURL: server.baseURL, launchURL: server.launchURL })
    assert.equal(result.ok, true, result.failures.join('；'))
  } finally { await server.close() }
})

test('the transport reaches a TLS Host only when it is given the certificate to trust', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tokenworks-tls-'))
  try {
    const keyFile = join(directory, 'key.pem')
    const certFile = join(directory, 'cert.pem')
    const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile,
      '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { encoding: 'utf8' })
    if (made.status !== 0) {
      console.log(`跳过：没有可用的 openssl（${made.error?.code ?? made.stderr.trim().split('\n')[0]}）`)
      return
    }
    const cert = readFileSync(certFile, 'utf8')
    const server = await serve('127.0.0.1', { key: readFileSync(keyFile, 'utf8'), cert })
    try {
      // 不给证书：自签的不该被默认信任。
      await assert.rejects(requestOnce(server.baseURL), error => /self-signed|self signed|unable to verify/i.test(error.message))
      const result = await runReadiness({ baseURL: server.baseURL, launchURL: server.launchURL, ca: cert })
      assert.equal(result.ok, true, result.failures.join('；'))
    } finally { await server.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('the certificate the CLI trusts is the file the config names', async () => {
  const fixture = installation()
  try {
    const { layout } = fixture
    const cert = join(fixture.root, 'cert.pem')
    const ca = join(fixture.root, 'ca.pem')
    writeFileSync(cert, 'CERT')
    writeFileSync(ca, 'CA')
    assert.equal(await trustedCa({ ...DEFAULT_CONFIG, tls: null }), undefined)
    assert.equal(await trustedCa({ ...DEFAULT_CONFIG, tls: { cert, key: 'key.pem' } }), 'CERT')
    assert.equal(await trustedCa({ ...DEFAULT_CONFIG, tls: { cert, key: 'key.pem', ca } }), 'CA')
    await assert.rejects(trustedCa({ ...DEFAULT_CONFIG, tls: { cert: join(fixture.root, 'missing.pem'), key: 'key.pem' } }), error => error.code === 'invalid-config')

    write(layout.configFile, JSON.stringify({ tls: { cert, key: 'key.pem', ca: 5 } }))
    await assert.rejects(readConfig(layout), error => error.code === 'invalid-config')
    write(layout.configFile, JSON.stringify({ tls: { cert, key: 'key.pem', ca } }))
    assert.equal((await readConfig(layout)).tls.ca, ca)
  } finally { fixture.cleanup() }
})

test('the systemd unit stops the whole cgroup and does not restart when the instance lock is refused', () => {
  const fixture = installation()
  try {
    const text = unit(fixture.layout)
    for (const line of [
      `ExecStart=${join(fixture.layout.current, 'bin', 'tokenworks')} start --foreground`,
      'KillMode=control-group', 'TimeoutStopSec=40', 'Restart=on-failure', 'RestartPreventExitStatus=3', 'UMask=0077',
      'NoNewPrivileges=true', 'PrivateTmp=true',
    ]) assert.ok(text.includes(line), `单元文件里缺 ${line}`)
  } finally { fixture.cleanup() }
})
