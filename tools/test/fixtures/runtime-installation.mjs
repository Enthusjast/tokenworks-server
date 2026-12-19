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
 * 假 Host 的请求处理：/connect 换 cookie、带 token 的首页、首页本身、/api 远程方法。
 * 自包含（只用全局对象），脚本里的假 Host 也用它。
 */
export function handle(request, response, mode) {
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
    if (call.method === 'oidcAccounts/status') return ok({ profileID: 'ustc', state: 'disconnected', credentialReady: false })
    if (call.method === 'tokenworksRemote/status') {
      return ok({ enabled: false, channel: 'off', secretStore: { available: false, reason: '未配置' }, ownerConfirm: { available: false, reason: '未配置' }, devices: [] })
    }
    if (call.method === 'tokenworksRemote/ownerConfirmations') return ok([])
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
export function cli(fixture, args, { mode = 'normal', timeout = 60_000, input } = {}) {
  const result = spawnSync(process.execPath, [fixture.entry, ...args], {
    env: { ...process.env, ...fixture.env, FAKE_HOST_MODE: mode }, encoding: 'utf8', timeout, input,
  })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/** 异步跑一遍命令（并发测试用）。 */
export function cliAsync(fixture, args, { mode = 'normal' } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [fixture.entry, ...args], { env: { ...process.env, ...fixture.env, FAKE_HOST_MODE: mode }, stdio: ['ignore', 'pipe', 'pipe'] })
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
