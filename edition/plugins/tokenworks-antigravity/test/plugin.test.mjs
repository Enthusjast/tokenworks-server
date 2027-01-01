import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpError } from '../lib/acp.js'
import { CLI_VERSION, PACKAGES, createInstaller, packageFor } from '../lib/installer.js'
import { TOOL_NAME, applyPlugin } from '../lib/plugin.js'
import { parseUsageJson, readQuota } from '../lib/quota.js'
import { findCli } from '../lib/sign-in.js'
import { FAKE_ACP, createTestSubprocess } from './harness.mjs'

const PLUGIN_ROOT = fileURLToPath(new URL('../', import.meta.url))

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'tw-agy-plugin-'))
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

const mainExec = (signal = new AbortController().signal) => ({
  name: TOOL_NAME,
  callId: 'call-1',
  signal,
  agent: { session: { header: { origin: 'user' } } },
})

test('plugin enforces consent, host approval string enum (allowed-once only), main-session context, tool output contract, and model wiring', async () => {
  await withDir(async dir => {
    const logFile = join(dir, 'trace.jsonl')
    const registered = new Map()
    let approvalOutcome = 'rejected'
    let approvalPolicy = 'on-request'
    let lastApprovalReq = null

    const ctx = {
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'ok', FAKE_AGY_LOG: logFile } }),
      tools: { register: spec => { registered.set(spec.name, spec); return () => registered.delete(spec.name) } },
      approval: {
        config: { get policy() { return approvalPolicy } },
        overrideOf: () => undefined,
        request: async req => { lastApprovalReq = req; return approvalOutcome },
      },
    }
    const plugin = applyPlugin(ctx, { cliPath: FAKE_ACP }, { root: dir })
    assert.equal(plugin.state().agreed, false)
    assert.equal(plugin.state().capabilities.isolation, 'degraded')

    // 未同意前不注册 ask_antigravity 工具，且 refreshModels 与 quota 均不启动外部 CLI
    assert.equal(registered.has(TOOL_NAME), false)
    await assert.rejects(() => plugin.refreshModels(), err => err instanceof AcpError && err.code === 'not_enabled')
    assert.deepEqual(await plugin.quota(), { status: 'unavailable', groups: [] })

    // 同意后注册工具并校验 DSH 工具契约
    await plugin.agree()
    const tool = registered.get(TOOL_NAME)
    assert.ok(tool)
    // 验证 DSH 工具注册契约：host、parameters.additionalProperties、output.schema/render、presentCall
    assert.equal(tool.host, 'independent')
    assert.equal(tool.parameters.additionalProperties, false)
    assert.equal(tool.output?.schema?.additionalProperties, false)
    assert.deepEqual(tool.output?.schema?.required, ['answer', 'stopReason', 'truncated'])
    assert.equal(typeof tool.output?.render, 'function')
    assert.equal(typeof tool.presentCall, 'function')

    // 同意后，缺失主会话、缺失 agent.session 或子代理上下文均拒绝（修复 P1-6）
    await assert.rejects(() => tool.execute({ question: 'hi' }, {}))
    await assert.rejects(() => tool.execute({ question: 'hi' }, { ...mainExec(), agent: {} }))
    await assert.rejects(() => tool.execute({ question: 'hi' }, { ...mainExec(), agent: { session: { header: { origin: 'subagent' } } } }))

    // 会话关闭确认（policy === 'never'）时拒绝
    approvalPolicy = 'never'
    await assert.rejects(() => tool.execute({ question: 'hi' }, mainExec()))
    approvalPolicy = 'on-request'

    // P0-2 契约回归：'rejected'、undefined、false、'allowed-always' 全部必须拒绝，只认 'allowed-once'
    for (const badOutcome of ['rejected', undefined, false, 'allowed-always']) {
      approvalOutcome = badOutcome
      await assert.rejects(
        () => tool.execute({ question: 'hi' }, mainExec()),
        undefined,
        `outcome ${String(badOutcome)} must be rejected`,
      )
    }

    // 含隐蔽字符拒绝
    approvalOutcome = 'allowed-once'
    await assert.rejects(() => tool.execute({ question: 'hi\u200Bsecret' }, mainExec()))

    // 刷新模型并启用指定模型，验证实际旁问切到已选模型
    const refreshed = await plugin.refreshModels()
    assert.equal(refreshed.models.length, 2)
    assert.equal(refreshed.models.every(m => m.enabled === false), true)
    assert.equal(refreshed.models[0].defaultEffort, 'high')
    // 已知模型列表但未开启任何模型时不静默回落（修复 P1-4）
    await assert.rejects(() => tool.execute({ question: 'hi' }, mainExec()))
    await plugin.setModel('gemini-4-hydrogen', true, true)

    const exec = mainExec()
    const rOk = await tool.execute({ question: 'What is 1+1?' }, exec)
    assert.equal(rOk.truncated, false)
    assert.equal(rOk.stopReason, 'end_turn')
    assert.match(rOk.answer, /^ok#1:gemini-4-hydrogen:/)
    assert.equal(lastApprovalReq.toolName, TOOL_NAME)
    assert.equal(lastApprovalReq.callId, 'call-1')
    assert.equal(lastApprovalReq.agent, exec.agent)
    const rendered = tool.output.render({ question: 'What is 1+1?' }, rOk)
    assert.equal(rendered[0].type, 'text')
    assert.match(rendered[0].text, /Answer from Antigravity/)

    // P1-2 回归：turnOff() 必须持久化 agreed: false，重新实例化后保持关闭
    await plugin.turnOff()
    assert.equal(plugin.state().agreed, false)
    const reloaded = applyPlugin(ctx, { cliPath: FAKE_ACP }, { root: dir })
    assert.equal(reloaded.state().agreed, false)
    assert.deepEqual(reloaded.state().models, [])

    await reloaded.dispose()
    await plugin.dispose()
  })
})

test('tool entry honors AbortSignal cancellation during in-flight prompt (P1-1)', async () => {
  await withDir(async dir => {
    const registered = new Map()
    const ctx = {
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'slow-cancel' } }),
      tools: { register: spec => { registered.set(spec.name, spec); return () => registered.delete(spec.name) } },
      approval: { config: { policy: 'on-request' }, request: async () => 'allowed-once' },
    }
    const plugin = applyPlugin(ctx, { cliPath: FAKE_ACP }, { root: dir })
    await plugin.agree()
    const tool = registered.get(TOOL_NAME)
    const controller = new AbortController()
    const pending = tool.execute({ question: 'long task' }, mainExec(controller.signal))
    setTimeout(() => controller.abort(), 80)
    await assert.rejects(() => pending, /取消|cancelled/i)
    await plugin.dispose()
  })
})

test('max_tokens response preserves stopReason, sets truncated=true, and appends truncation notice (P2-3)', async () => {
  await withDir(async dir => {
    const registered = new Map()
    const ctx = {
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'max-tokens' } }),
      tools: { register: spec => { registered.set(spec.name, spec); return () => registered.delete(spec.name) } },
      approval: { config: { policy: 'on-request' }, request: async () => 'allowed-once' },
    }
    const plugin = applyPlugin(ctx, { cliPath: FAKE_ACP }, { root: dir })
    await plugin.agree()
    const res = await registered.get(TOOL_NAME).execute({ question: 'long answer' }, mainExec())
    assert.equal(res.stopReason, 'max_tokens')
    assert.equal(res.truncated, true)
    assert.match(res.answer, /Truncated: output reached max_tokens/)
    await plugin.dispose()
  })
})

test('readQuota parses agy usage --json and returns unavailable (never stale) on failure', async () => {
  await withDir(async dir => {
    const okSub = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'usage-ok' } })
    const q1 = await readQuota({ subprocess: okSub, cliPath: FAKE_ACP, root: dir })
    assert.equal(q1.status, 'ok')
    assert.equal(q1.groups[0].name, 'Gemini Models')
    assert.equal(q1.groups[0].buckets[0].remainingFraction, 0.95)

    const failSub = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'usage-fail' } })
    const q2 = await readQuota({ subprocess: failSub, cliPath: FAKE_ACP, root: dir })
    assert.deepEqual(q2, { status: 'unavailable', groups: [] })

    assert.equal(parseUsageJson('invalid'), null)
  })
})

test('signIn reuses existing login state when authenticated and falls back to terminal sign-in when signed out', async () => {
  await withDir(async dir => {
    const ctxOk = {
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'ok' } }),
      tools: { register: () => () => {} },
      llm: { register: () => () => {} },
      approval: { config: { policy: 'on-request' }, request: async () => 'allowed-once' },
    }
    const p1 = applyPlugin(ctxOk, { cliPath: FAKE_ACP }, { root: dir })
    assert.equal(p1.state().state, 'off')
    const afterOk = await p1.signIn()
    assert.equal(afterOk.state, 'on')
    assert.equal(afterOk.signedIn, true)
    assert.equal(afterOk.agreed, true)
    assert.equal(afterOk.models.length, 2)
    await p1.turnOff()
    assert.equal(p1.state().state, 'off')
    await p1.dispose()
  })

  await withDir(async dir => {
    const ctxOut = {
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'signed-out' } }),
      tools: { register: () => () => {} },
      llm: { register: () => () => {} },
      approval: { config: { policy: 'on-request' }, request: async () => 'allowed-once' },
    }
    const p2 = applyPlugin(ctxOut, { cliPath: FAKE_ACP }, { root: dir })
    const afterOut = await p2.signIn()
    assert.equal(afterOut.state, 'signing')
    assert.match(afterOut.command, /^sh '/)
    await p2.turnOff()
    assert.equal(p2.state().state, 'off')
    await p2.dispose()
  })
})

test('registers LlmAdapter via ctx.inject([llm]) registerAdapter and emits llm/models-updated on toggle', async () => {
  await withDir(async dir => {
    const registeredAdapters = []
    const emitted = []
    let unlisted = 0
    const ctx = {
      subprocess: createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'ok' } }),
      tools: { register: () => () => {} },
      approval: { config: { policy: 'on-request' }, request: async () => 'allowed-once' },
      emit: (event, payload) => emitted.push([event, payload]),
      inject: (deps, fn) => {
        if (deps.includes('llm')) {
          fn({
            llm: {
              registerAdapter: (providers, adapter) => {
                registeredAdapters.push({ providers, adapter })
                return () => { unlisted++ }
              },
            },
            effect: () => {},
          })
        }
      },
    }
    const plugin = applyPlugin(ctx, { cliPath: FAKE_ACP }, { root: dir })
    assert.equal(registeredAdapters.length, 0)

    await plugin.signIn()
    assert.equal(registeredAdapters.length, 0) // 默认全关，不注册适配器

    // 打开第一个模型 -> 调用 registerAdapter(['tokenworks-antigravity'], adapter)
    await plugin.setModel('gemini-4-hydrogen', true, true)
    assert.equal(registeredAdapters.length, 1)
    assert.deepEqual(registeredAdapters[0].providers, ['tokenworks-antigravity'])
    assert.deepEqual((await registeredAdapters[0].adapter.listModels()).map(m => m.id), ['gemini-4-hydrogen'])

    // 打开第二个模型 -> 发送 llm/models-updated 通知对话框刷新模型列表
    await plugin.setModel('gemini-4-neon', true, true)
    assert.equal(registeredAdapters.length, 1)
    assert.deepEqual(emitted, [['llm/models-updated', 'tokenworks-antigravity']])

    // 全部关闭 -> 卸载适配器
    await plugin.setModel('gemini-4-hydrogen', false, false)
    await plugin.setModel('gemini-4-neon', false, false)
    assert.equal(unlisted, 1)

    await plugin.dispose()
  })
})

test('package.json declares dsh.bundle.patch and cordis.patch.yml matches plugin id and package name', () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'))
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(manifest.files.includes('cordis.patch.yml'))
  const patchText = readFileSync(join(PLUGIN_ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(patchText, /id:\s*tokenworks-antigravity/)
  assert.match(patchText, /name:\s*'@ustc\/tokenworks-antigravity-pilot'/)
})

test('typert.host.js matches dsh-typert-loader host manifest contract (P1-3)', async () => {
  const ZOD_STUB = 'const p = new Proxy(function () {}, { get: (_, key) => key === "then" ? undefined : p, apply: () => p, construct: () => p }); export const z = p; export default p;'
  register(`data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      if (specifier === 'zod') return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(ZOD_STUB)}), shortCircuit: true }
      return next(specifier, context)
    }
  `)}`)
  const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'))
  const mod = await import('../lib/typert.host.js')
  assert.equal(mod.default, mod.TYPERT)
  assert.equal(mod.TYPERT.package, manifest.name)
  assert.equal(mod.TYPERT.face, 'host')
  assert.ok(Array.isArray(mod.TYPERT.schemas))
  assert.ok(Array.isArray(mod.TYPERT.invocations))
  assert.ok(Array.isArray(mod.TYPERT.model.services))
  assert.ok(Array.isArray(mod.TYPERT.model.events))
  assert.ok(Array.isArray(mod.TYPERT.model.objects))
})

test('installer ships verified official packages for macOS, Linux, and Windows and supports raw .exe binaries', async () => {
  for (const key of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64']) {
    const pkg = PACKAGES[key]
    assert.ok(pkg, `missing package for ${key}`)
    assert.ok(pkg.url.startsWith(`https://storage.googleapis.com/antigravity-public/antigravity-cli/${CLI_VERSION}-`))
    assert.match(pkg.sha512, /^[\da-f]{128}$/)
    assert.ok(pkg.size > 50e6)
  }
  assert.equal(packageFor('win32', 'x64'), PACKAGES['win32-x64'])
  assert.equal(packageFor('linux', 'x64'), PACKAGES['linux-x64'])
  assert.equal(packageFor('win32', 'x64').archive, 'raw')
  assert.equal(packageFor('win32', 'x64').binary, 'antigravity.exe')

  await withDir(async dir => {
    const payload = Buffer.from('MZ-fake-windows-binary')
    const server = createServer((_req, res) => res.end(payload))
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const spawned = []
      const root = join(dir, 'cli')
      let done = 0
      const installer = createInstaller({
        root,
        platform: 'win32',
        arch: 'x64',
        source: {
          url: `http://127.0.0.1:${server.address().port}/cli_windows_x64.exe`,
          size: payload.length,
          sha512: createHash('sha512').update(payload).digest('hex'),
          binary: 'antigravity.exe',
          archive: 'raw',
        },
        subprocess: {
          spawn({ argv }) {
            spawned.push(argv)
            return { stdout: { on() {} }, done: Promise.resolve({ exitCode: 0 }) }
          },
        },
        onDone: () => { done++ },
      })
      assert.ok(installer.state())
      installer.start()
      for (let i = 0; i < 100 && installer.state().stage; i++) await new Promise(r => setTimeout(r, 10))
      assert.equal(done, 1)
      assert.equal(installer.path(), join(root, CLI_VERSION, 'antigravity.exe'))
      assert.equal(spawned.length, 1, 'raw .exe install must skip tar and only run --version check')
      assert.equal(spawned[0][1], '--version')

      // Windows findCli checks LOCALAPPDATA/agy/bin as well as case-insensitive Path
      const localApp = join(dir, 'LocalAppData')
      const agyBin = join(localApp, 'agy', 'bin')
      await mkdir(agyBin, { recursive: true })
      const exe = join(agyBin, 'agy.exe')
      await writeFile(exe, 'stub')
      assert.equal(findCli(undefined, { LOCALAPPDATA: localApp }, dir, 'win32'), exe)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})

for (const web of [false, true]) test(web ? 'Web 登录只在主动操作时返回官方链接，不启动服务器浏览器' : 'P2: reopening Antigravity browser login link falls back to terminal when openExternal returns false', async () => {
  const { PassThrough } = await import('node:stream')
  await withDir(async dir => {
    let openCalls = 0
    const baseSub = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'signed-out' } })
    const subprocess = {
      spawn(opts) {
        if (Array.isArray(opts.argv) && opts.argv.includes('login')) {
          const stdout = new PassThrough()
          const stderr = new PassThrough()
          const stdin = new PassThrough()
          let finish
          const done = new Promise(resolve => { finish = resolve })
          setTimeout(() => {
            stdout.write('Open https://accounts.google.com/o/oauth2/auth?state=reopen456\n')
          }, 10)
          return {
            stdin, stdout, stderr, done,
            terminate() { finish({ exitCode: null, signal: 'SIGTERM' }) },
            async waitForExit() { await done; return true },
          }
        }
        return baseSub.spawn(opts)
      },
    }
    const ctx = {
      subprocess,
      tools: { register: () => () => {} },
      llm: { registerAdapter: () => () => {} },
      get: name => name === 'desktopServices'
        ? { openExternal: async () => (++openCalls === 1) }
        : web && name === 'profileContext' ? { name: 'tokenworks' } : undefined,
    }
    const plugin = applyPlugin(ctx, { cliPath: FAKE_ACP }, { root: dir, loginOptions: { waitMs: 200 } })

    const first = await plugin.signIn()
    assert.equal(first.state, 'signing')
    assert.equal(first.via, 'browser')
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(plugin.state().link, true)

    // 再次点击「再次打开登录页」，openExternal 失败，应自动降级到终端登录
    const second = await plugin.signIn()
    if (web) {
      assert.equal(first.loginURL, 'https://accounts.google.com/o/oauth2/auth?state=reopen456')
      assert.equal(second.loginURL, first.loginURL)
      assert.equal(plugin.state().loginURL, undefined)
      assert.equal(openCalls, 0)
      await plugin.dispose()
      return
    }
    assert.equal(second.state, 'signing')
    assert.equal(second.via, 'terminal')
    assert.match(second.command, /^sh '/)
    await plugin.dispose()
  })
})

test('P1/P2: serialized signIn marker clear beats concurrent complete and turnOff during reopen never enters terminal', async () => {
  const { PassThrough } = await import('node:stream')
  const { createSignIn } = await import('../lib/sign-in.js')
  await withDir(async dir => {
    const s = createSignIn(join(dir, 'marker'))
    await Promise.all([s.complete(), s.clear()])
    assert.equal(s.done(), false)

    let openCalls = 0
    const reopenDeferred = Promise.withResolvers()
    const reopenStarted = Promise.withResolvers()
    const baseSub = createTestSubprocess({ extraEnv: { FAKE_AGY_MODE: 'signed-out' } })
    const subprocess = {
      spawn(opts) {
        if (Array.isArray(opts.argv) && opts.argv.includes('login')) {
          const stdout = new PassThrough()
          const stderr = new PassThrough()
          const stdin = new PassThrough()
          let finish
          const done = new Promise(resolve => { finish = resolve })
          setTimeout(() => {
            stdout.write('Open https://accounts.google.com/o/oauth2/auth?state=reopen-close\n')
          }, 10)
          return {
            stdin, stdout, stderr, done,
            terminate() { finish({ exitCode: null, signal: 'SIGTERM' }) },
            async waitForExit() { await done; return true },
          }
        }
        return baseSub.spawn(opts)
      },
    }
    const ctx = {
      subprocess,
      tools: { register: () => () => {} },
      llm: { registerAdapter: () => () => {} },
      get: name => name === 'desktopServices'
        ? {
            openExternal: async () => {
              openCalls += 1
              if (openCalls === 1) return true
              reopenStarted.resolve()
              return reopenDeferred.promise
            },
          }
        : undefined,
    }
    const plugin = applyPlugin(ctx, { cliPath: FAKE_ACP }, { root: join(dir, 'plugin'), loginOptions: { waitMs: 200 } })
    await plugin.signIn()
    await new Promise(resolve => setTimeout(resolve, 20))
    const reopenPromise = plugin.signIn()
    await reopenStarted.promise
    await plugin.turnOff()
    reopenDeferred.resolve(false)
    await reopenPromise
    assert.equal(plugin.state().state, 'off')

    // 刚发起 signInWithTerminal 就立即 turnOff，不能回到 signing
    const termPromise = plugin.signInWithTerminal()
    const offPromise = plugin.turnOff()
    await Promise.all([termPromise, offPromise])
    assert.equal(plugin.state().state, 'off')

    // 重叠调用 signInWithTerminal 时，旧请求的失效清理只删自己的脚本，不删最新脚本
    const { existsSync } = await import('node:fs')
    const [r1, r2] = await Promise.all([plugin.signInWithTerminal(), plugin.signInWithTerminal()])
    const active = plugin.state()
    assert.equal(active.state, 'signing')
    assert.equal(active.via, 'terminal')
    const match = active.command.match(/^sh '(.+)'$/)
    assert.ok(match && existsSync(match[1]), `expected active script to exist (r1=${r1.command}, r2=${r2.command})`)
    await plugin.dispose()
  })
})
