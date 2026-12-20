// 测试用的假安装：按打包的方式摆好的真 CLI（bin/、lib/tokenworks/）与真监督进程，假 dsh。
// 生命周期、诊断与后续迭代的集成测试共用这一份。
import { spawn, spawnSync } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lockFiles } from '../../../edition/runtime/cli/lib/lock.mjs'
import { resolve } from '../../../edition/runtime/cli/lib/paths.mjs'
import { pidIdentity } from '../../../edition/runtime/cli/lib/pid-identity.mjs'
import { stageCli } from '../../build/build-runtime.mjs'

export const alive = pid => pidIdentity(pid) !== null
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 写文件，目录不存在就建。 */
export const write = (file, content, mode) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content, mode === undefined ? {} : { mode })
}

/**
 * 假 Host 的来源围栏（照 DSH 的 Host/Origin 规则）：放行返回 null，否则返回拒绝原因。
 * 监听地址由假 Host 脚本放在 globalThis.__twFakeBind；FAKE_HOST_TRUSTED_HOSTS 是逗号分隔的 host 或 host:port。
 * 自包含（只用全局对象），脚本里的假 Host 也用它。
 */
export function fence(request) {
  const headers = request.headers ?? {}
  const host = String(headers.host ?? '')
  const bind = globalThis.__twFakeBind ?? '127.0.0.1'
  const trusted = String(process.env.FAKE_HOST_TRUSTED_HOSTS ?? '').split(',').filter(Boolean)
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  const loopback = hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost'
  if (!loopback && hostname !== bind && !trusted.some(entry => entry === host || entry === hostname)) return 'host'
  if (String(headers['sec-fetch-site'] ?? '') === 'cross-site') return 'site'
  const scheme = request.socket?.encrypted === true ? 'https' : 'http'
  if (headers.origin !== undefined && headers.origin !== `${scheme}://${host}`) return 'origin'
  return null
}

/** 假 Host 的可变状态（登录 attempt、确认中心的事项、审批、事件）。自包含，脚本里的假 Host 也用它。 */
function fakeState() {
  if (globalThis.__twFake !== undefined) return globalThis.__twFake
  const now = new Date().toISOString()
  const expiresAt = new Date(Date.now() + 600_000).toISOString()
  globalThis.__twFake = {
    seq: 0,
    events: [],
    watchLeft: Number(process.env.FAKE_HOST_WATCH_EVENTS ?? 0),
    ownerPassphrase: 'owner-passphrase',
    login: { loginID: 'login-1', state: 'pending', expiresAt },
    items: [
      { type: 'enrollment', id: 'dev-1', kind: 'enrollment', title: 'Pixel', detail: 'android，验证码 123456', createdAt: now, expiresAt, requiresPassphrase: true },
      { type: 'owner-confirm', id: 'oc-1', kind: 'set-channel', title: 'set-channel', detail: '{"channel":"app"}', createdAt: now, expiresAt, requiresPassphrase: true },
      { type: 'approval', id: 'ap-1', kind: 'bash', title: '运行命令', detail: 'ls -la', createdAt: now, expiresAt: null, requiresPassphrase: false },
    ],
    approvals: [
      { id: 'ap-1', sessionId: 's1', sessionTitle: '', toolName: 'bash', category: 'command', title: '运行命令', detail: 'ls -la', truncated: false, desktopOnly: false, desktopOnlyReason: null, escalation: false, privileged: false, state: 'pending', createdAt: now, resolvedAt: null, by: null },
      { id: 'ap-2', sessionId: 's1', sessionTitle: '', toolName: 'bash', category: 'command', title: '越出沙箱运行命令', detail: 'rm -rf /tmp/x', truncated: false, desktopOnly: false, desktopOnlyReason: null, escalation: true, privileged: true, state: 'pending', createdAt: now, resolvedAt: null, by: null },
    ],
  }
  return globalThis.__twFake
}

/**
 * 假 Host 的请求处理：/connect 换 cookie、带 token 的首页、首页本身、/api 远程方法。
 * 自包含（只用全局对象），脚本里的假 Host 也用它。mode：normal | crash | no-oidc | no-configuration | remote（确认中心有事项）。
 */
export function handle(request, response, mode) {
  if (fence(request) !== null) { response.writeHead(403); response.end('forbidden'); return }
  const url = new URL(request.url, 'http://localhost')
  const cookie = name => ({ 'set-cookie': `${name}=session; Path=/; HttpOnly; SameSite=Strict` })
  if (url.pathname === '/connect') { response.writeHead(302, { ...cookie('host-authentication-token'), location: '/' }); response.end(); return }
  if (url.pathname === '/' && url.searchParams.has('token')) { response.writeHead(303, { ...cookie('dsh-auth'), location: '/' }); response.end(); return }
  if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>ok</title>'); return }
  if (!url.pathname.startsWith('/api/')) { response.writeHead(404); response.end(); return }
  let body = ''
  request.on('data', chunk => { body += chunk })
  request.on('end', () => {
    const call = JSON.parse(body)
    const state = fakeState()
    const args = call.payload?.args ?? {}
    const reply = result => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ type: 'server-response', rpcId: call.rpcId, result }))
    }
    const ok = value => reply({ ok: true, value })
    const bad = message => reply({ ok: false, error: { code: 'fake', message } })
    const denied = (code, message = code) => reply({ ok: false, error: { code, message } })
    const emit = event => { state.seq += 1; state.events.push({ seq: state.seq, at: new Date().toISOString(), ...event }) }
    // 学校登录的回调 origin：配了对外地址就用它（反代场景），否则是请求里的 Host。
    const callbackBase = process.env.TOKENWORKS_OIDC_PUBLIC_BASE_URL ?? `http://${request.headers.host}`
    if (call.method === 'tokenworksUpdates/status') return ok({ active: mode !== 'no-configuration', awaitingConfirmation: false, consumersReady: true, busy: false, restartRequired: false })
    if (mode === 'no-oidc' && call.method.startsWith('oidcAccounts/')) return bad('学校登录 backend 还没起来')
    if (call.method === 'oidcAccounts/configuration') return ok({ profiles: [{ id: 'ustc' }] })
    if (call.method === 'oidcAccounts/status') return ok({ profileID: 'ustc', state: 'disconnected', credentialReady: false })
    if (call.method === 'oidcAccounts/begin') {
      state.login.state = 'pending'
      return ok({ mode: 'redirect', authorizationURL: 'https://id.ustc.edu.cn/authorize?state=st-1', loginID: state.login.loginID, expiresAt: state.login.expiresAt })
    }
    if (call.method === 'oidcAccounts/loginStatus') return ok({ loginID: state.login.loginID, profileID: 'ustc', state: state.login.state, expiresAt: state.login.expiresAt })
    if (call.method === 'oidcAccounts/cancelLogin') { state.login.state = 'cancelled'; return ok({ loginID: state.login.loginID, state: 'cancelled' }) }
    if (call.method === 'oidcAccounts/callbackInfo') {
      return ok({
        backend: 'web', paste: true, callbackBaseURL: callbackBase, callbackPath: '/oauth/callback', redirectURI: `${callbackBase}/oauth/callback`,
        webHost: '127.0.0.1', webPort: Number(String(request.headers.host ?? '').split(':').pop()), protocol: 'http',
        publicBaseURL: process.env.TOKENWORKS_OIDC_PUBLIC_BASE_URL ?? null,
      })
    }
    if (call.method === 'oidcAccounts/completeLogin') {
      if (args.loginID !== state.login.loginID || state.login.state === 'cancelled') return denied('oidc_login_unknown')
      if (state.login.state === 'completed') return denied('oidc_login_cancelled')
      let callback
      try { callback = new URL(args.callbackURL) } catch { return denied('oidc_callback_invalid') }
      // 粘错不结束这次登录（保持 pending）：origin、路径、state 不对都只是「地址不对」。
      if (callback.origin !== callbackBase) return denied('oidc_callback_origin_mismatch')
      if (callback.pathname !== '/oauth/callback') return denied('oidc_callback_path_mismatch')
      if (callback.searchParams.getAll('state').length !== 1 || callback.searchParams.get('state') === '') return denied('oidc_callback_state_missing')
      if (callback.searchParams.get('state') !== 'st-1') return denied('oidc_callback_state_unknown')
      if (callback.searchParams.get('error') !== null) { state.login.state = 'failed'; return denied('oidc_authorization_rejected') }
      state.login.state = 'completed'
      return ok({ profileID: 'ustc', state: 'connected', userName: '张三', credentialReady: true })
    }
    if (call.method === 'tokenworksRemote/status') {
      return ok({ enabled: false, channel: 'off', secretStore: { available: false, reason: '未配置' }, ownerConfirm: { available: false, reason: '未配置' }, devices: [] })
    }
    if (call.method === 'tokenworksRemote/ownerConfirmations') return ok([])
    const items = mode === 'remote' ? state.items : []
    if (call.method === 'tokenworksRemote/pending') {
      return ok({ items: items.map((item, index) => ({ index: index + 1, state: 'pending', source: null, ...item })), generatedAt: new Date().toISOString() })
    }
    if (call.method === 'tokenworksRemote/confirmPending' || call.method === 'tokenworksRemote/cancelPending') {
      const confirming = call.method.endsWith('confirmPending')
      const item = items[args.index - 1]
      if (item === undefined) return denied('gateway/bad-request', 'unknown index')
      if (confirming && args.passphrase !== state.ownerPassphrase) return denied('confirm-rejected', 'wrong owner passphrase')
      items.splice(args.index - 1, 1)
      emit({ type: confirming ? 'owner-confirm.confirmed' : 'owner-confirm.cancelled', id: item.id, kind: item.kind })
      return ok({ ok: true, type: item.type, id: item.id, kind: item.kind, outcome: confirming ? 'confirmed' : 'cancelled' })
    }
    if (call.method === 'tokenworksRemote/approvals') return ok({ items: mode === 'remote' ? state.approvals : [] })
    if (call.method === 'tokenworksRemote/answerApproval') {
      const record = (mode === 'remote' ? state.approvals : []).find(entry => entry.id === args.id)
      if (!record || record.state !== 'pending') return denied('gateway/bad-request', 'unknown or resolved approval')
      if (args.decision !== 'allow-once' && args.decision !== 'reject') return denied('gateway/bad-request', 'bad decision')
      if (args.decision === 'allow-once' && record.privileged) {
        if (args.passphrase === undefined) return denied('owner-passphrase-required', 'owner passphrase required')
        if (args.passphrase !== state.ownerPassphrase) return denied('confirm-rejected', 'wrong owner passphrase')
      }
      record.state = args.decision === 'allow-once' ? 'allowed' : 'rejected'
      record.resolvedAt = new Date().toISOString()
      record.by = { kind: 'cli' }
      const at = items.findIndex(item => item.type === 'approval' && item.id === record.id)
      if (at >= 0) items.splice(at, 1)
      emit({ type: 'approval.resolved', id: record.id, kind: record.toolName, state: record.state })
      return ok({ ok: true, id: record.id, outcome: record.state })
    }
    if (call.method === 'tokenworksRemote/events') {
      if (state.watchLeft > 0) {
        state.watchLeft -= 1
        emit({ type: 'owner-confirm.requested', id: `oc-${state.seq + 1}`, kind: 'trust-device' })
      }
      const since = Number.isInteger(args.since) ? args.since : state.seq
      return ok({
        seq: state.seq,
        events: state.events.filter(event => event.seq > since),
        state: {
          remote: { enabled: false, status: { state: 'off' } }, channel: { channel: 'off' },
          secretStore: { available: false, reason: '未配置' }, ownerConfirm: { available: true, lockedUntil: null },
          enrollment: null, configuration: { awaitingConfirmation: false },
        },
        generatedAt: new Date().toISOString(),
      })
    }
    return bad(`unknown method ${call.method}`)
  })
}

// 假 dsh：打印带 token 的启动行，起一个只实现协议骨架的 Web 服务。
// Office / Chrome 的替身是两个子进程：一个留在 Host 的进程组里，一个自己 setsid 逃出去；Host 退出时都不带走它们。
const FAKE_HOST = `const fence = ${fence.toString()}
const fakeState = ${fakeState.toString()}
const handle = ${handle.toString()}
const { createServer } = require('node:http')
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const args = process.argv.slice(2)
const value = (name, fallback) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback }
const host = value('--host', '127.0.0.1')
globalThis.__twFakeBind = host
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
if (mode === 'stubborn') { process.on('SIGTERM', () => { console.log('假 Host 不理 SIGTERM') }) }
const server = createServer((request, response) => {
  handle(request, response, mode)
  if (mode === 'no-oidc' && request.url.startsWith('/api/oidcAccounts/')) setTimeout(() => process.exit(3), 300)
})
// WebSocket upgrade：/api/remote.mux 要连接凭据；来源不对 403，没有凭据 401。只回 101，不做帧处理。
server.on('upgrade', (request, socket) => {
  const close = status => { socket.write('HTTP/1.1 ' + status + '\\r\\nConnection: close\\r\\n\\r\\n'); socket.end() }
  if (fence(request) !== null) return close('403 Forbidden')
  if (new URL(request.url, 'http://localhost').pathname !== '/api/remote.mux') return close('404 Not Found')
  if (!String(request.headers.cookie ?? '').includes('host-authentication-token')) return close('401 Unauthorized')
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n\\r\\n')
  socket.end()
})
server.listen(port, host, () => {
  console.log('Local: http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port + '/?token=token-' + process.pid)
})
if (mode !== 'stubborn') process.on('SIGTERM', () => { server.close(); process.exit(0) })
`

const APP_BOOT = `import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
export function initProfile(directory, bundles) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'tokenworks', dsh: { profile: { bundles } } }, null, 2))
}
`

export function installation() {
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
  const kill = value => { try { process.kill(value, 'SIGKILL') } catch { /* 已经不在了。 */ } }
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

/** 同步跑一遍命令。 */
export function cli(fixture, args, { mode = 'normal', timeout = 60_000, input, env = {} } = {}) {
  const result = spawnSync(process.execPath, [fixture.entry, ...args], {
    env: { ...process.env, ...fixture.env, FAKE_HOST_MODE: mode, ...env }, encoding: 'utf8', timeout, input,
  })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/** 异步跑一遍命令（并发测试用）。 */
export function cliAsync(fixture, args, { mode = 'normal', input, env = {} } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [fixture.entry, ...args], {
      env: { ...process.env, ...fixture.env, FAKE_HOST_MODE: mode, ...env },
      stdio: input === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
    })
    if (input !== undefined) child.stdin.end(input)
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('exit', code => resolve({ status: code, stdout, stderr }))
  })
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createHttpServer()
    server.once('error', reject)
    server.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

/** 等这些进程都退出；返回到时间还没退出的。 */
export async function waitGone(pids, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (pids.some(alive) && Date.now() < deadline) await sleep(50)
  return pids.filter(alive)
}
