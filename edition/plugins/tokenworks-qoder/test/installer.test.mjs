// 替用户安装 CLI：下载、核对、解压、取消和失败。用本机的小压缩包，不联网。真实下载见 README“真实 CLI 核实结果”。
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLI_VERSION, PACKAGES, createInstaller, packageFor } from '../lib/installer.js'
import { WINDOWS, setup, subprocess, until } from './harness.mjs'

const posixTest = WINDOWS ? test.skip : test

/** 做一个压缩包并在本机提供下载。respond 可以改掉默认的应答。 */
async function serve(t, { script = `#!/bin/sh\necho "home=$QODERCN_CONFIG_DIR token=$QODER_TOKEN" > "$(dirname "$0")/../../ran"\necho ${CLI_VERSION}\n`, respond } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'qoder-install-test-'))
  const files = join(base, 'files')
  mkdirSync(files)
  writeFileSync(join(files, 'qoderclicn'), script); chmodSync(join(files, 'qoderclicn'), 0o755)
  writeFileSync(join(files, 'LICENSE'), 'license')
  execFileSync('tar', ['-czf', join(base, 'cli.tar.gz'), '-C', files, '.'])
  const body = readFileSync(join(base, 'cli.tar.gz'))
  let requests = 0
  const server = createServer((request, response) => { requests++; if (respond) respond(response, body, requests); else response.end(body) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(base, { recursive: true, force: true }) })
  return {
    root: join(base, '中文 目录', 'tokenworks-qoder-cli'), requests: () => requests,
    source: { url: `http://127.0.0.1:${server.address().port}/cli.tar.gz`, size: body.length, sha256: createHash('sha256').update(body).digest('hex') },
  }
}
const idle = installer => until(() => !installer.state().stage)

test('only the locked official packages for the systems TokenWorks ships on', () => {
  assert.deepEqual(Object.keys(PACKAGES), ['darwin-arm64', 'linux-x64', 'win32-x64'])
  for (const { url, sha256, size } of Object.values(PACKAGES)) {
    assert.ok(url.startsWith(`https://static.qoder.com.cn/qoder-cli-cn/releases/${CLI_VERSION}/`))
    assert.match(sha256, /^[\da-f]{64}$/)
    assert.ok(size > 50e6)
  }
  assert.equal(packageFor('win32', 'x64', 22_631), PACKAGES['win32-x64'])
  assert.equal(packageFor('win32', 'x64', 17_134), undefined) // Windows 10 1803
  assert.equal(packageFor('win32', 'arm64', 22_631), undefined)
  assert.equal(packageFor('linux', 'arm64'), undefined)
})

posixTest('downloads, checks, unpacks and tries it once, outside the user\'s own Qoder', async t => {
  const { root, source, requests } = await serve(t)
  process.env.QODER_TOKEN = 'secret'
  t.after(() => { delete process.env.QODER_TOKEN })
  let done = 0
  const installer = createInstaller({ root, source, subprocess, platform: 'linux', onDone: () => { done++ } })
  mkdirSync(join(root, '.partial-old'), { recursive: true }); mkdirSync(join(root, '1.0.0'))
  assert.equal(installer.path(), '')
  installer.start(); installer.start()
  assert.equal(installer.state().stage, 'downloading')
  await idle(installer)
  assert.deepEqual(installer.state(), { version: CLI_VERSION, size: source.size })
  assert.equal(installer.path(), join(root, CLI_VERSION, 'qoderclicn'))
  assert.equal(done, 1)
  assert.equal(requests(), 1)
  // 旧版本、残留的临时目录和压缩包都清掉，许可证留下
  assert.deepEqual(readdirSync(root).filter(name => name !== 'ran'), [CLI_VERSION])
  assert.deepEqual(readdirSync(join(root, CLI_VERSION)).sort(), ['LICENSE', 'qoderclicn'])
  // 试运行时用临时的设置目录，也不带用户环境里的令牌
  const ran = readFileSync(join(root, 'ran'), 'utf8')
  assert.match(ran, /home=.*\.partial-.*config token=\n/)
  await installer.remove()
  assert.ok(!existsSync(root))
})

posixTest('a wrong, longer or cut-off download is never unpacked', async t => {
  const wrong = await serve(t)
  for (const [source, code] of [[{ ...wrong.source, sha256: '0'.repeat(64) }, 'damaged'], [{ ...wrong.source, size: 10 }, 'damaged'], [{ ...wrong.source, size: wrong.source.size + 1 }, 'damaged'], [{ ...wrong.source, url: 'http://127.0.0.1:1/' }, 'offline']]) {
    const spy = Object.assign(Object.create(subprocess), { spawned: 0 })
    const installer = createInstaller({ root: wrong.root, source, subprocess: spy, platform: 'linux' })
    installer.start(); await idle(installer)
    assert.equal(installer.state().failed, code)
    assert.equal(spy.spawned, 0)
    assert.deepEqual(readdirSync(wrong.root), [])
  }
  for (const respond of [response => { response.statusCode = 404; response.end('no') }, (response, body) => { response.writeHead(200, { 'content-length': body.length }); response.write(body.subarray(0, 20)); setTimeout(() => response.destroy(), 20) }, (response, body) => { response.write(body.subarray(0, 20)) }]) {
    const { root, source } = await serve(t, { respond })
    const installer = createInstaller({ root, source, subprocess, platform: 'linux', stallMs: 200 })
    installer.start(); await idle(installer)
    assert.equal(installer.state().failed, 'offline')
  }
})

posixTest('a program that cannot run is not kept, and trying again works', async t => {
  for (const script of ['#!/bin/sh\nexit 1\n', '#!/bin/sh\necho 9.9.9\n', '#!/no/such/shell\n']) {
    const { root, source } = await serve(t, { script })
    const installer = createInstaller({ root, source, subprocess, platform: 'linux' })
    installer.start(); await idle(installer)
    assert.equal(installer.state().failed, 'blocked')
    assert.equal(installer.path(), '')
    assert.deepEqual(readdirSync(root), [])
  }
  const flaky = await serve(t, { respond: (response, body, n) => { if (n === 1) response.statusCode = 503; response.end(body) } })
  const installer = createInstaller({ root: flaky.root, source: flaky.source, subprocess, platform: 'linux' })
  installer.start(); await idle(installer)
  assert.equal(installer.state().failed, 'offline')
  installer.start()
  assert.equal(installer.state().failed, undefined)
  await idle(installer)
  assert.ok(installer.path())
})

posixTest('page flow: install, sign-in becomes possible, delete; cancelling and /qoder off stop the download', async t => {
  const { source } = await serve(t)
  const host = setup(t, { config: { cliPath: '' }, find: () => '', signedIn: false, installOptions: { source } })
  assert.deepEqual(host.actions.state(), { state: 'missing', signedIn: false, install: { version: CLI_VERSION, size: source.size } })
  assert.match((await host.command('on')).text, /choose Download and install/)
  assert.equal((await host.actions.installCli()).install.stage, 'downloading')
  assert.match((await host.command('')).text, /Installing Qoder CLI/)
  await until(() => host.actions.state().state === 'off')
  assert.equal(host.actions.state().ownCli, true)
  await host.actions.turnOff() // 关闭只删登录，不删程序
  assert.equal(host.actions.state().state, 'off')
  assert.equal((await host.actions.removeCli()).state, 'missing')

  const slow = await serve(t, { respond: (response, body) => { response.write(body.subarray(0, 20)) } })
  for (const stop of ['cancelInstall', 'turnOff']) {
    const waiting = setup(t, { config: { cliPath: '' }, find: () => '', signedIn: false, installOptions: { source: slow.source } })
    await waiting.actions.installCli()
    await until(() => slow.requests() > 0)
    assert.deepEqual(await waiting.actions[stop](), { state: 'missing', signedIn: false, install: { version: CLI_VERSION, size: slow.source.size } })
    assert.deepEqual(readdirSync(`${waiting.root}-cli`), [])
  }
})

test('the user\'s own CLI, a configured path and unknown systems never trigger a download', async t => {
  const calls = [], installOptions = { source: PACKAGES['linux-x64'], fetch: async url => { calls.push(url); throw new Error('no') } }
  const own = setup(t, { signedIn: false, installOptions })
  assert.equal((await own.actions.installCli()).state, 'off')
  assert.equal(own.actions.state().ownCli, undefined)
  assert.equal((await own.actions.removeCli()).state, 'off')
  const configured = setup(t, { config: { cliPath: join(tmpdir(), 'no-such-qoder') }, signedIn: false, installOptions })
  assert.deepEqual(await configured.actions.installCli(), { state: 'missing', signedIn: false })
  const other = setup(t, { config: { cliPath: '' }, find: () => '', signedIn: false, installOptions: { ...installOptions, source: null } })
  assert.deepEqual(await other.actions.installCli(), { state: 'missing', signedIn: false })
  assert.deepEqual(calls, [])
})
