import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { isOpenAiAuthLink, startBrowserLogin } from '../lib/browser-login.js'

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

test('isOpenAiAuthLink accepts only https://auth.openai.com without credentials', () => {
  assert.equal(isOpenAiAuthLink('https://auth.openai.com/oauth/authorize?state=xyz'), true)
  assert.equal(isOpenAiAuthLink('http://auth.openai.com/oauth/authorize'), false)
  assert.equal(isOpenAiAuthLink('https://user:pass@auth.openai.com/oauth/authorize'), false)
  assert.equal(isOpenAiAuthLink('https://auth.openai.com.evil.example/oauth'), false)
  assert.equal(isOpenAiAuthLink('https://evil.example/oauth'), false)
  assert.equal(isOpenAiAuthLink('not-a-url'), false)
})

test('startBrowserLogin captures OpenAI OAuth URL from stderr with isolated CODEX_HOME and completes on exit 0', async () => {
  const codexHome = mkdtempSync(join(tmpdir(), 'tw-codex-home-test-'))
  try {
    const opened = []
    let spawnedOpts
    const subprocess = mockSubprocess((opts, io) => {
      spawnedOpts = opts
      setTimeout(() => {
        io.stderr.write('Starting local login server on http://localhost:1455.\nhttps://auth.openai.com/oauth/authorize?state=xyz\n')
      }, 10)
      setTimeout(() => io.finish({ exitCode: 0, signal: null }), 40)
    })

    const login = startBrowserLogin({
      subprocess,
      codexCliPath: '/tmp/codex',
      codexHome,
      onLink: url => opened.push(url),
      waitMs: 500,
      quickMs: 500,
    })

    assert.equal(await login.ready, false)
    assert.deepEqual(opened, ['https://auth.openai.com/oauth/authorize?state=xyz'])
    assert.equal(login.link(), 'https://auth.openai.com/oauth/authorize?state=xyz')
    assert.deepEqual(spawnedOpts.argv, ['/tmp/codex', 'login'])
    assert.equal(spawnedOpts.stdio.stdin, 'ignore')
    assert.equal(spawnedOpts.env.CODEX_HOME, codexHome)
    assert.equal(await login.done, 'ok')
    assert.equal(login.link(), undefined)
  } finally {
    rmSync(codexHome, { recursive: true, force: true })
  }
})

test('startBrowserLogin ignores untrusted URLs and returns unavailable on quick exit without link', async () => {
  const codexHome = mkdtempSync(join(tmpdir(), 'tw-codex-home-test-'))
  try {
    const opened = []
    const subprocess = mockSubprocess((_opts, io) => {
      io.stderr.write('Visit https://evil.example/phish now\n')
      setTimeout(() => io.finish({ exitCode: 1, signal: null }), 10)
    })
    const login = startBrowserLogin({
      subprocess,
      codexCliPath: '/tmp/codex',
      codexHome,
      onLink: url => opened.push(url),
      waitMs: 500,
      quickMs: 500,
    })
    assert.equal(await login.ready, true)
    assert.equal(await login.done, 'unavailable')
    assert.deepEqual(opened, [])
  } finally {
    rmSync(codexHome, { recursive: true, force: true })
  }
})

test('startBrowserLogin stop() terminates child and resolves stopped and suppresses late URLs', async () => {
  const codexHome = mkdtempSync(join(tmpdir(), 'tw-codex-home-test-'))
  try {
    const opened = []
    let ioRef
    let markSpawned
    const spawned = new Promise(resolve => { markSpawned = resolve })
    const subprocess = mockSubprocess((_opts, io) => { ioRef = io; markSpawned() })
    const login = startBrowserLogin({
      subprocess,
      codexCliPath: '/tmp/codex',
      codexHome,
      onLink: url => opened.push(url),
      waitMs: 50,
    })
    await spawned
    const stopPromise = login.stop()
    ioRef.stderr.write('https://auth.openai.com/oauth/authorize?late=1 \n')
    await stopPromise
    assert.equal(await login.done, 'stopped')
    assert.deepEqual(opened, [])
  } finally {
    rmSync(codexHome, { recursive: true, force: true })
  }
})

test('P1-1: timeout exiting with code 0 or exit 0 without link never resolves ok', async () => {
  const codexHome = mkdtempSync(join(tmpdir(), 'tw-codex-home-test-'))
  try {
    const timeoutSub = mockSubprocess((_opts, io) => {
      io.stderr.write('https://auth.openai.com/oauth/authorize?state=t \n')
      setTimeout(() => io.finish({ exitCode: 0, signal: null }), 60)
    })
    const timedOut = startBrowserLogin({
      subprocess: timeoutSub,
      codexCliPath: '/tmp/codex',
      codexHome,
      limitMs: 20,
      waitMs: 200,
    })
    assert.equal(await timedOut.done, 'failed')

    const silentSub = mockSubprocess((_opts, io) => {
      setTimeout(() => io.finish({ exitCode: 0, signal: null }), 20)
    })
    const silent = startBrowserLogin({
      subprocess: silentSub,
      codexCliPath: '/tmp/codex',
      codexHome,
      waitMs: 200,
    })
    assert.equal(await silent.done, 'unavailable')
  } finally {
    rmSync(codexHome, { recursive: true, force: true })
  }
})

test('P1-2: login child scrubs OPENAI_API_KEY, NODE_OPTIONS, and proxy variables while preserving isolated CODEX_HOME', async () => {
  const codexHome = mkdtempSync(join(tmpdir(), 'tw-codex-home-test-'))
  try {
    let spawnedEnv
    const subprocess = mockSubprocess((opts, io) => {
      spawnedEnv = opts.env
      setTimeout(() => io.finish({ exitCode: 1, signal: null }), 10)
    })
    const login = startBrowserLogin({
      subprocess,
      codexCliPath: '/tmp/codex',
      codexHome,
      parentEnv: {
        PATH: '/usr/bin',
        HOME: '/Users/test',
        OPENAI_API_KEY: 'sk-secret',
        NODE_OPTIONS: '--inspect',
        HTTPS_PROXY: 'http://proxy.local:8080',
      },
      waitMs: 200,
    })
    await login.done
    assert.equal(spawnedEnv.CODEX_HOME, codexHome)
    assert.equal(spawnedEnv.OPENAI_API_KEY, undefined)
    assert.equal(spawnedEnv.NODE_OPTIONS, undefined)
    assert.equal(spawnedEnv.HTTPS_PROXY, undefined)
  } finally {
    rmSync(codexHome, { recursive: true, force: true })
  }
})
