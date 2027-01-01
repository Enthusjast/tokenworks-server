import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyPlugin } from '../lib/host.js'
import { findNpm, npmSpawnArgv } from '../lib/installer.js'
import { createModels } from '../lib/models.js'
import { register } from '../lib/plugin.js'
import { installCommandFor } from '../lib/sign-in.js'

function fixture(request = () => 'allowed-once', answer = () => 'ok') {
  const approvals = [], sent = []
  let tool, disable
  const ctx = {
    effect(fn) { disable = fn() },
    tools: { register(value) { tool = value } },
    approval: {
      config: { policy: 'on-request' }, overrideOf: () => undefined,
      request(options) { approvals.push(options); return request(options) },
    },
  }
  register(ctx, options => { sent.push(options.text); return answer(options) })
  const exec = { agent: { session: { header: {} } }, signal: new AbortController().signal, name: tool.name, callId: '1' }
  return { approvals, sent, ctx, disable, exec, call: (task = 'hello') => tool.execute({ task }, exec) }
}

test('activation gates ask_codex on sign-in and consent, declining never launches a process', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tw-codex-gate-'))
  try {
    const f = fixture(() => 'rejected')
    let starts = 0, tool, disposed = 0
    const ctx = {
      ...f.ctx,
      tools: { register(value) { tool = value; return () => { disposed++; tool = undefined } } },
      subprocess: { spawn() { starts++ } },
    }
    const models = createModels(dir)
    await models.connect()
    const beforeLogin = applyPlugin(ctx, {}, { root: dir, codexHome: dir })
    assert.equal(tool, undefined)
    await beforeLogin.dispose()
    await writeFile(join(dir, '.tokenworks-signed-in'), '')
    const plugin = applyPlugin(ctx, {}, { root: dir, codexHome: dir })
    assert.equal(plugin.state().agreed, false)
    assert.equal(tool?.name, 'ask_codex')
    await assert.rejects(tool.execute({ task: 'no' }, f.exec), /Nothing was sent/)
    assert.equal(starts, 0)
    await plugin.turnOff()
    assert.equal(tool, undefined)
    assert.equal(disposed, 1)
    await plugin.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('every question requires explicit single-use approval of the full text', async () => {
  const f = fixture()
  for (const text of ['hello\nworld', '你好']) {
    assert.deepEqual(await f.call(text), { answer: 'ok' })
    const { displayReason, reason } = f.approvals.at(-1)
    assert.equal(reason, displayReason.zh)
    for (const r of Object.values(displayReason)) assert.ok(r.endsWith(text.replaceAll('\n', '⏎\n')))
  }
  assert.deepEqual(f.sent, ['hello\nworld', '你好'])
  for (const outcome of ['rejected', 'allowed-always', undefined]) {
    const g = fixture(() => outcome)
    await assert.rejects(g.call(), /Not confirmed/)
    assert.deepEqual(g.sent, [])
  }
})

test('rejects hidden or oversized text, subagents and never policy before asking', async () => {
  const f = fixture()
  for (const text of ['', 'a\u202e', 'a\u0000', 'x'.repeat(1199) + '\n']) await assert.rejects(f.call(text))
  f.exec.agent.session.header.origin = 'subagent'
  await assert.rejects(f.call())
  f.exec.agent.session.header.origin = 'user'
  f.ctx.approval.overrideOf = () => 'never'
  await assert.rejects(f.call())
  assert.deepEqual(f.approvals, [])
  assert.deepEqual(f.sent, [])
})

test('pending confirmation blocks concurrent calls and cannot outlive policy or plugin', async () => {
  for (const disable of [true, false]) {
    const pending = Promise.withResolvers()
    const f = fixture(() => pending.promise)
    const call = f.call()
    await assert.rejects(f.call(), /busy/)
    if (disable) f.disable()
    else f.ctx.approval.config.policy = 'never'
    pending.resolve('allowed-once')
    await assert.rejects(call)
    assert.deepEqual(f.sent, [])
  }
})

test('unloading aborts active work and suppresses late output', async () => {
  const f = fixture(undefined, ({ signal }) => {
    f.disable()
    assert.ok(signal.aborted)
    return 'late'
  })
  await assert.rejects(f.call(), { name: 'AbortError' })
  await assert.rejects(f.call(), { name: 'AbortError' })
  assert.equal(f.sent.length, 1)
})

test('does not surface raw errors or leave the tool busy', async () => {
  const f = fixture(undefined, () => { throw new Error('PRIVATE') })
  for (let i = 0; i < 2; i++) await assert.rejects(f.call(), { message: 'Codex failed. Continue without it.' })
})

test('manifest pins dsh range, zod, exports, and bundle patch for standalone profile loading', async () => {
  const { readFileSync } = await import('node:fs')
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.peerDependencies.zod, '4.6.6')
  assert.ok(manifest.engines?.dsh)
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /id:\s*tokenworks-codex/)
  assert.match(patch, /name:\s*'@ustc\/tokenworks-codex'/)
})

test('installer discovers Windows npm and avoids raw .cmd spawn EINVAL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tw-codex-win-npm-'))
  try {
    const nodeDir = join(dir, 'nodejs')
    const npmBin = join(nodeDir, 'node_modules', 'npm', 'bin')
    await mkdir(npmBin, { recursive: true })
    const npmCmd = join(nodeDir, 'npm.cmd')
    const nodeExe = join(nodeDir, 'node.exe')
    const npmCli = join(npmBin, 'npm-cli.js')
    await writeFile(npmCmd, '@echo off\r\n')
    await writeFile(nodeExe, 'stub')
    await writeFile(npmCli, '// stub\n')

    assert.equal(findNpm({ ProgramFiles: dir }, 'win32', ''), npmCmd)
    assert.deepEqual(npmSpawnArgv(npmCmd, ['install'], 'win32', {}), [nodeExe, npmCli, 'install'])

    const bareDir = join(dir, 'bare')
    await mkdir(bareDir, { recursive: true })
    const bareCmd = join(bareDir, 'npm.cmd')
    await writeFile(bareCmd, '@echo off\r\n')
    assert.deepEqual(npmSpawnArgv(bareCmd, ['install'], 'win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }), [
      'C:\\Windows\\System32\\cmd.exe', '/d', '/c', bareCmd, 'install',
    ])
    assert.match(installCommandFor('win32'), /%USERPROFILE%/)
    assert.match(installCommandFor('linux'), /\$HOME/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

function makeFakeCodexSdk(onNewSession) {
  return {
    PROTOCOL_VERSION: 1,
    RequestError: { methodNotFound: m => new Error(m) },
    methods: {
      agent: {
        initialize: 'initialize',
        session: {
          new: 'session/new',
          setConfigOption: 'session/set_config_option',
          prompt: 'session/prompt',
          cancel: 'session/cancel',
          close: 'session/close',
        },
      },
      client: {
        session: {
          requestPermission: 'session/request_permission',
          update: 'session/update',
        },
      },
    },
    ndJsonStream: () => ({}),
    client() {
      return {
        onRequest() { return this },
        onNotification() { return this },
        connect() {
          return {
            agent: {
              async notify() {},
              async request(method) {
                if (method === 'initialize') {
                  return {
                    protocolVersion: 1,
                    agentInfo: { name: '@agentclientprotocol/codex-acp', version: '2.18.0' },
                    agentCapabilities: { sessionCapabilities: { close: {} } },
                  }
                }
                if (method === 'session/new') return onNewSession()
                return {}
              },
            },
          }
        },
      }
    },
  }
}

test('P1: turnOff during post-login model verification never writes signed-in state when stale request resolves', async () => {
  const { PassThrough } = await import('node:stream')
  const dir = await mkdtemp(join(tmpdir(), 'tw-codex-turnoff-race-'))
  try {
    const fakeAdapter = join(dir, 'fake-adapter.js')
    await writeFile(fakeAdapter, '// fake\n')
    let newSessionCalls = 0
    const verifyDeferred = Promise.withResolvers()
    const verifyStarted = Promise.withResolvers()
    let loginIo

    const fakeSdk = makeFakeCodexSdk(() => {
      newSessionCalls++
      if (newSessionCalls === 1) {
        const err = new Error('Authentication required')
        err.code = -32000
        throw err
      }
      verifyStarted.resolve()
      return verifyDeferred.promise
    })

    const subprocess = {
      spawn(opts) {
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        const stdin = new PassThrough()
        let finish
        const done = new Promise(resolve => { finish = resolve })
        const isLogin = Array.isArray(opts.argv) && opts.argv.includes('login')
        const child = {
          stdin, stdout, stderr, done,
          terminate() { finish({ exitCode: null, signal: 'SIGTERM' }) },
          async waitForExit() { await done; return true },
        }
        if (isLogin) {
          loginIo = { stdout, stderr, finish }
          setTimeout(() => {
            stderr.write('Open https://auth.openai.com/oauth/authorize?state=race123\n')
          }, 10)
        }
        return child
      },
    }

    const ctx = {
      subprocess,
      tools: { register: () => () => {} },
      llm: { registerAdapter: () => () => {} },
      get: name => name === 'desktopServices' ? { openExternal: async () => true } : undefined,
    }

    const plugin = applyPlugin(ctx, { executable: fakeAdapter }, {
      root: dir,
      codexHome: join(dir, 'codex-home'),
      loadSdk: async () => fakeSdk,
      findCli: () => '/tmp/fake-codex',
      loginOptions: { waitMs: 200 },
    })

    const signingStatus = await plugin.signIn()
    assert.equal(signingStatus.state, 'signing')
    assert.equal(signingStatus.via, 'browser')

    // 浏览器登录成功退出，触发后台 refreshModelsInternal 复核
    loginIo.finish({ exitCode: 0, signal: null })
    await verifyStarted.promise

    // 在复核返回前，用户关闭插件
    const offStatus = await plugin.turnOff()
    assert.equal(offStatus.state, 'off')
    assert.equal(offStatus.signedIn, false)

    // 旧复核请求随后返回模型列表，绝不能回写为 on / signedIn
    verifyDeferred.resolve({
      sessionId: 'sess-1',
      configOptions: [
        { id: 'mode', category: 'mode', currentValue: 'read-only', options: [{ value: 'read-only' }] },
        { id: 'model', category: 'model', currentValue: 'gpt-5-codex', options: [{ value: 'gpt-5-codex', name: 'GPT-5 Codex' }] },
      ],
    })
    await new Promise(resolve => setTimeout(resolve, 40))

    const finalStatus = plugin.state()
    assert.equal(finalStatus.state, 'off')
    assert.equal(finalStatus.signedIn, false)
    assert.equal(finalStatus.models.length, 0)
    await plugin.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

for (const web of [false, true]) test(web ? 'Web 登录只在主动操作时返回官方链接，不启动服务器浏览器' : 'P2: reopening browser login link falls back to terminal when openExternal returns false', async () => {
  const { PassThrough } = await import('node:stream')
  const dir = await mkdtemp(join(tmpdir(), 'tw-codex-reopen-fallback-'))
  try {
    const fakeAdapter = join(dir, 'fake-adapter.js')
    await writeFile(fakeAdapter, '// fake\n')
    let openCalls = 0
    const fakeSdk = makeFakeCodexSdk(() => {
      const err = new Error('Authentication required')
      err.code = -32000
      throw err
    })
    const subprocess = {
      spawn(opts) {
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        const stdin = new PassThrough()
        let finish
        const done = new Promise(resolve => { finish = resolve })
        if (Array.isArray(opts.argv) && opts.argv.includes('login')) {
          setTimeout(() => {
            stderr.write('Open https://auth.openai.com/oauth/authorize?state=reopen123\n')
          }, 10)
        }
        return {
          stdin, stdout, stderr, done,
          terminate() { finish({ exitCode: null, signal: 'SIGTERM' }) },
          async waitForExit() { await done; return true },
        }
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
    const plugin = applyPlugin(ctx, { executable: fakeAdapter }, {
      root: dir,
      codexHome: join(dir, 'codex-home'),
      loadSdk: async () => fakeSdk,
      findCli: () => '/tmp/fake-codex',
      loginOptions: { waitMs: 200 },
    })

    const first = await plugin.signIn()
    assert.equal(first.state, 'signing')
    assert.equal(first.via, 'browser')
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(plugin.state().link, true)

    // 再次点击「再次打开登录页」，openExternal 失败，应自动降级到终端登录
    const second = await plugin.signIn()
    if (web) {
      assert.equal(first.loginURL, 'https://auth.openai.com/oauth/authorize?state=reopen123')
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
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('P1/P2: serialized signIn marker clear beats concurrent complete and turnOff during reopen never enters terminal', async () => {
  const { PassThrough } = await import('node:stream')
  const { createSignIn } = await import('../lib/sign-in.js')
  const dir = await mkdtemp(join(tmpdir(), 'tw-codex-serialize-reopen-'))
  try {
    // P1: complete() 与 clear() 并发时串行化保证 clear 生效且无残留标记
    const s = createSignIn(join(dir, 'marker'), join(dir, 'codex-home'))
    const pComplete = s.complete()
    const pClear = s.clear()
    await Promise.all([pComplete, pClear])
    assert.equal(s.done(), false)

    // P2: 再次打开浏览器期间用户关闭，随后 openExternal 返回 false 不得进入 terminal 登录
    const fakeAdapter = join(dir, 'fake-adapter.js')
    await writeFile(fakeAdapter, '// fake\n')
    let openCalls = 0
    const reopenDeferred = Promise.withResolvers()
    const reopenStarted = Promise.withResolvers()
    const fakeSdk = makeFakeCodexSdk(() => {
      const err = new Error('Authentication required')
      err.code = -32000
      throw err
    })
    const subprocess = {
      spawn(opts) {
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        const stdin = new PassThrough()
        let finish
        const done = new Promise(resolve => { finish = resolve })
        if (Array.isArray(opts.argv) && opts.argv.includes('login')) {
          setTimeout(() => {
            stderr.write('Open https://auth.openai.com/oauth/authorize?state=reopen-close\n')
          }, 10)
        }
        return {
          stdin, stdout, stderr, done,
          terminate() { finish({ exitCode: null, signal: 'SIGTERM' }) },
          async waitForExit() { await done; return true },
        }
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
    const plugin = applyPlugin(ctx, { executable: fakeAdapter }, {
      root: join(dir, 'plugin'),
      codexHome: join(dir, 'codex-home-2'),
      loadSdk: async () => fakeSdk,
      findCli: () => '/tmp/fake-codex',
      loginOptions: { waitMs: 200 },
    })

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
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
