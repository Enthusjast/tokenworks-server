import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { isGoogleAuthLink, startBrowserLogin } from '../lib/browser-login.js'

function mockSubprocess(behavior) {
  return {
    spawn(opts) {
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      let finish
      const done = new Promise(resolve => { finish = resolve })
      const child = {
        stdout,
        stderr,
        done,
        terminate() { finish?.({ exitCode: null, signal: 'SIGTERM' }) },
        async waitForExit() { return true },
      }
      behavior(opts, { stdout, stderr, finish })
      return child
    },
  }
}

test('isGoogleAuthLink accepts only https://accounts.google.com without credentials', () => {
  assert.equal(isGoogleAuthLink('https://accounts.google.com/o/oauth2/auth?client_id=123'), true)
  assert.equal(isGoogleAuthLink('http://accounts.google.com/o/oauth2/auth'), false)
  assert.equal(isGoogleAuthLink('https://user:pass@accounts.google.com/o/oauth2/auth'), false)
  assert.equal(isGoogleAuthLink('https://accounts.google.com.evil.example/auth'), false)
  assert.equal(isGoogleAuthLink('https://evil.example/auth'), false)
  assert.equal(isGoogleAuthLink('not-a-url'), false)
})

test('startBrowserLogin captures Google OAuth URL without TTY and completes on exit 0', async () => {
  const opened = []
  let spawnedOpts
  const subprocess = mockSubprocess((opts, io) => {
    spawnedOpts = opts
    setTimeout(() => {
      io.stdout.write('Opening your browser...\n  https://accounts.google.com/o/oauth2/auth?state=abc \nWaiting...\n')
    }, 10)
    setTimeout(() => io.finish({ exitCode: 0, signal: null }), 40)
  })

  const login = startBrowserLogin({
    subprocess,
    cliPath: '/opt/homebrew/bin/agy',
    onLink: url => opened.push(url),
    waitMs: 500,
    quickMs: 500,
  })

  assert.equal(await login.ready, false)
  assert.deepEqual(opened, ['https://accounts.google.com/o/oauth2/auth?state=abc'])
  assert.equal(login.link(), 'https://accounts.google.com/o/oauth2/auth?state=abc')
  assert.deepEqual(spawnedOpts.argv, ['/opt/homebrew/bin/agy', 'login'])
  assert.equal(spawnedOpts.stdio.stdin, 'ignore')
  assert.equal(spawnedOpts.env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true')
  assert.equal(await login.done, 'ok')
  assert.equal(login.link(), undefined)
})

test('startBrowserLogin ignores untrusted URLs and returns unavailable on quick exit without link', async () => {
  const opened = []
  const subprocess = mockSubprocess((_opts, io) => {
    io.stdout.write('Visit https://evil.example/phish now\n')
    setTimeout(() => io.finish({ exitCode: 1, signal: null }), 10)
  })
  const login = startBrowserLogin({
    subprocess,
    cliPath: '/opt/homebrew/bin/agy',
    onLink: url => opened.push(url),
    waitMs: 500,
    quickMs: 500,
  })
  assert.equal(await login.ready, true)
  assert.equal(await login.done, 'unavailable')
  assert.deepEqual(opened, [])
})

test('startBrowserLogin stop() terminates child and resolves stopped', async () => {
  const opened = []
  let ioRef
  let markSpawned
  const spawned = new Promise(resolve => { markSpawned = resolve })
  const subprocess = mockSubprocess((_opts, io) => { ioRef = io; markSpawned() })
  const login = startBrowserLogin({
    subprocess,
    cliPath: '/opt/homebrew/bin/agy',
    onLink: url => opened.push(url),
    waitMs: 50,
  })
  await spawned
  const stopPromise = login.stop()
  // P2-2: 取消后即使缓冲区晚到链接也不得触发打开浏览器
  ioRef.stdout.write('https://accounts.google.com/o/oauth2/auth?late=1 \n')
  await stopPromise
  assert.equal(await login.done, 'stopped')
  assert.deepEqual(opened, [])
})

test('P1-1: timeout exiting with code 0 or exit 0 without link never resolves ok', async () => {
  // 1) 超时中止即使进程 0 退出也必须判 failed
  const timeoutSub = mockSubprocess((_opts, io) => {
    io.stdout.write('https://accounts.google.com/o/oauth2/auth?state=t \n')
    setTimeout(() => io.finish({ exitCode: 0, signal: null }), 60)
  })
  const timedOut = startBrowserLogin({
    subprocess: timeoutSub,
    cliPath: '/opt/homebrew/bin/agy',
    limitMs: 20,
    waitMs: 200,
  })
  assert.equal(await timedOut.done, 'failed')

  // 2) 未输出白名单链接却 0 退出必须判 unavailable
  const silentSub = mockSubprocess((_opts, io) => {
    setTimeout(() => io.finish({ exitCode: 0, signal: null }), 20)
  })
  const silent = startBrowserLogin({
    subprocess: silentSub,
    cliPath: '/opt/homebrew/bin/agy',
    waitMs: 200,
  })
  assert.equal(await silent.done, 'unavailable')
})

test('P1-2: login child scrubs host secrets, NODE_OPTIONS, and proxy variables', async () => {
  let spawnedEnv
  const subprocess = mockSubprocess((opts, io) => {
    spawnedEnv = opts.env
    setTimeout(() => io.finish({ exitCode: 1, signal: null }), 10)
  })
  const login = startBrowserLogin({
    subprocess,
    cliPath: '/opt/homebrew/bin/agy',
    parentEnv: {
      PATH: '/usr/bin',
      HOME: '/Users/test',
      OPENAI_API_KEY: 'sk-secret',
      GEMINI_API_KEY: 'gm-secret',
      NODE_OPTIONS: '--inspect',
      HTTP_PROXY: 'http://proxy.local:8080',
    },
    waitMs: 200,
  })
  await login.done
  assert.equal(spawnedEnv.HOME, '/Users/test')
  assert.equal(spawnedEnv.AGY_CLI_DISABLE_AUTO_UPDATE, 'true')
  assert.equal(spawnedEnv.OPENAI_API_KEY, undefined)
  assert.equal(spawnedEnv.GEMINI_API_KEY, undefined)
  assert.equal(spawnedEnv.NODE_OPTIONS, undefined)
  assert.equal(spawnedEnv.HTTP_PROXY, undefined)
})
