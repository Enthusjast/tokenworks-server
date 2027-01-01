// 单测用的最小宿主。子进程接口按 DSH 0.3.0-rc.4 的 ctx.subprocess；真实服务的验证见 test/real-services.mjs。
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyPlugin } from '../lib/plugin.js'

/** 真实 Windows：不能直接运行 .mjs，用 node.exe 代替 CLI，启动时补上脚本；进程也启动得慢，时限放宽。 */
export const WINDOWS = process.platform === 'win32'
const FAKE = fileURLToPath(new URL('./fake-qoder.mjs', import.meta.url))
export const CLI = WINDOWS ? process.execPath : FAKE
export const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

export const subprocess = {
  spawned: 0,
  spawn({ argv, cwd, stdio, graceMs, signal, env }) {
    signal?.throwIfAborted()
    this.spawned++
    const merged = Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([, value]) => value !== undefined))
    const child = spawn(argv[0], [...(WINDOWS && argv[0] === CLI ? [FAKE] : []), ...argv.slice(1)], { cwd, env: merged, detached: !WINDOWS, windowsHide: true })
    const kill = name => { try { if (WINDOWS) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(-child.pid, name) } catch { /* 已退出 */ } }
    let killer
    const terminate = () => { if (child.pid === undefined || killer) return; kill('SIGTERM'); killer = setTimeout(() => kill('SIGKILL'), graceMs) }
    signal?.addEventListener('abort', terminate, { once: true })
    child.stdin.on('error', () => {})
    if (stdio.stdin !== 'pipe') child.stdin.end(stdio.stdin.data ?? '')
    let tail = ''
    if (stdio.stderr !== 'pipe') child.stderr.on('data', data => { tail = (tail + data).slice(-stdio.stderr.maxBytes) })
    const done = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (exitCode, name) => { clearTimeout(killer); resolve({ exitCode, signal: name }) })
    })
    done.catch(() => {})
    return { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, collected: stdio.stderr === 'pipe' ? {} : { stderr: { readFrom: () => ({ text: tail }) } }, done, terminate, waitForExit: async () => { await done.catch(() => {}); return true } }
  },
}

/** 建一个临时数据目录和插件实例；answer 决定用户怎么回答确认框。默认没有可下载的 CLI，免得结果随测试机的架构变。 */
export function setup(t, { scenario, answer = 'allowed-once', config, signedIn = true, policy = 'ask', jobs, platform = 'linux', language = 'en', find, login, desktopServices, acp, modelOptions, quotaOptions, installOptions = { source: null }, startupRefresh = false } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'qoder-pilot-test-'))
  const root = join(base, 'tokenworks-qoder')
  if (signedIn) { mkdirSync(root); writeFileSync(join(root, '.tokenworks-signed-in'), ''); if (scenario) writeFileSync(join(root, 'scenario'), scenario); if (acp) writeFileSync(join(root, 'acp'), acp) }
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10 }))
  // 在 macOS、Linux 上模拟 Windows 时，CLI 也要有 .exe 的名字。
  let cliPath = CLI
  if (platform === 'win32' && !WINDOWS) { cliPath = join(base, 'qoderclicn.exe'); symlinkSync(CLI, cliPath) }
  const host = { base, root, asked: [], tools: new Map(), commands: new Map(), disposers: [], routes: new Map(), listeners: new Map(), emitted: [], subprocess: Object.assign(Object.create(subprocess), { spawned: 0 }) }
  const ctx = {
    llm: { registerAdapter: ([provider], adapter) => { host.routes.set(provider, adapter); host.emitted.push('adapters'); return () => { host.routes.delete(provider); host.emitted.push('adapters') } } },
    on: (name, run) => { host.listeners.set(name, run) },
    emit: (name, value) => { host.emitted.push(`${name} ${value}`) },
    subprocess: host.subprocess,
    tools: { register: tool => { host.tools.set(tool.name, tool); return () => host.tools.delete(tool.name) } },
    commands: { register: command => host.commands.set(command.name, command) },
    approval: {
      config: { policy }, overrideOf: () => undefined,
      async request(request) { host.asked.push(request); return typeof answer === 'function' ? answer(request) : answer },
    },
    get: name => name === 'jobs' ? jobs : name === 'desktopServices' ? desktopServices : name === 'settings' ? { describe: () => [{ ns: 'locale', value: { preference: language } }] } : undefined,
    inject: (_names, run) => run(ctx),
    effect: run => host.disposers.push(run()),
  }
  host.actions = applyPlugin(ctx, { cliPath, timeoutMs: 20_000, ...config }, { root, platform, pollMs: 20, modelOptions, quotaOptions, installOptions, startupRefresh, loginOptions: { ...(WINDOWS ? { waitMs: 5_000, quickMs: 2_000 } : { waitMs: 200, quickMs: 2_000 }), ...login }, ...(find ? { find } : {}) })
  host.acp = () => { try { return readFileSync(join(base, 'acp.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) } catch { return [] } }
  const tool = host.tools.get('ask_qoder')
  host.command = async input => host.commands.get('qoder').handler({ rawInput: input })
  host.record = () => JSON.parse(readFileSync(join(base, 'record.json'), 'utf8'))
  host.ask = (task, { signal = new AbortController().signal, origin } = {}) => (host.tools.get('ask_qoder') ?? tool).execute({ task }, {
    name: 'ask_qoder', callId: 'c1', rootCallId: 'c1', signal,
    agent: { id: 's1', session: { header: { origin } } },
  })
  return host
}

export async function until(check) {
  for (let i = 0; i < 400; i++) { try { const value = check(); if (value) return value } catch { /* 还没好 */ } await new Promise(resolve => setTimeout(resolve, 25)) }
  throw new Error('condition not reached')
}
