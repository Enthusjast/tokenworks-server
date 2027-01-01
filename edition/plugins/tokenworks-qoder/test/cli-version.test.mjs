// 版本检查：旧版 CLI 只提示更新，不阻止使用；更新只下载到词元工坊自己的目录。模拟 CLI，不联网。
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createVersionCheck, isOlder } from '../lib/cli-version.js'
import { CLI_VERSION } from '../lib/installer.js'
import { PROVIDER } from '../lib/llm.js'
import { WORK_BASE, workPrefix } from '../lib/one-shot.js'
import { CLI, WINDOWS, setup, subprocess, until } from './harness.mjs'

const posixTest = WINDOWS ? test.skip : test
const leftovers = root => readdirSync(WORK_BASE).filter(name => name.startsWith(workPrefix(root)))

/** 报告指定版本的 CLI，其余行为同模拟 CLI。每次读版本记一行。 */
function program(t, version) {
  const base = mkdtempSync(join(tmpdir(), 'qoder-version-test-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const path = join(base, 'qoderclicn')
  const write = value => { writeFileSync(path, `#!/bin/sh\nif [ "$1" = --version ]; then echo "$QODERCN_CONFIG_DIR|$QODERCN_PERSONAL_ACCESS_TOKEN" >> '${base}/reads'; ${value}; exit; fi\nexec '${process.execPath}' '${CLI}' "$@"\n`); chmodSync(path, 0o755) }
  write(version.includes(' ') ? version : `echo ${version}`)
  return { path, reads: () => { try { return readFileSync(join(base, 'reads'), 'utf8').trim().split('\n') } catch { return [] } }, update: value => { write(`echo ${value}`); utimesSync(path, 1, 1) } }
}

test('version numbers are compared as numbers, and unknown ones are never called old', () => {
  for (const [a, b] of [['1.1.113', '1.2.6'], ['1.2.5', '1.2.6'], ['0.9.99', '1.0.0'], ['1.2.6', '1.2.10'], ['v1.1.0', '1.2.6']]) assert.equal(isOlder(a, b), true, `${a} < ${b}`)
  for (const a of ['1.2.6', '1.2.7', '1.10.0', '2.0.0', '1.2.6-beta', '', 'unknown', undefined, '1.2']) assert.equal(isOlder(a, '1.2.6'), false, String(a))
})

posixTest('an old CLI gets a notice on the page and in /qoder, and still works', async t => {
  const old = program(t, '1.1.113')
  process.env.QODERCN_PERSONAL_ACCESS_TOKEN = 'user-pat'; t.after(() => delete process.env.QODERCN_PERSONAL_ACCESS_TOKEN)
  const host = setup(t, { config: { cliPath: '' }, find: () => old.path, scenario: 'ok' })
  assert.equal(host.actions.status().outdated, undefined) // 第一次还没读到，不等
  await until(() => host.actions.status().outdated)
  assert.deepEqual(host.actions.state().outdated, { version: '1.1.113', tested: CLI_VERSION })
  assert.match((await host.command('')).text, new RegExp(`1\\.1\\.113 is old.*Update to ${CLI_VERSION.replaceAll('.', '\\.')} in Plugins → Qoder`))
  assert.equal((await host.ask('hi')).answer, '答案 42')
  assert.equal(old.reads().length, 1) // 同一个文件只读一次
  assert.match(old.reads()[0], /\/config\|$/) // 不用登录目录，不带用户的令牌
  assert.deepEqual(leftovers(host.root), [])
})

posixTest('current, newer and unreadable versions show nothing', async t => {
  for (const version of [CLI_VERSION, '1.3.0', 'echo hello world', 'exit 1']) {
    const cli = program(t, version)
    const host = setup(t, { config: { cliPath: '' }, find: () => cli.path })
    await host.command('')
    assert.equal(cli.reads().length, 1, version)
    assert.equal(host.actions.state().outdated, undefined, version)
  }
})

posixTest('nothing on the computer is run before the user signs in', async t => {
  const old = program(t, '1.1.113')
  const host = setup(t, { config: { cliPath: '' }, find: () => old.path, signedIn: false })
  host.actions.status(); await host.command('')
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual(old.reads(), [])
})

posixTest('the notice goes away by itself after the user updates their own CLI', async t => {
  const cli = program(t, '1.1.113')
  const host = setup(t, { config: { cliPath: '' }, find: () => cli.path })
  await host.command('')
  assert.ok(host.actions.state().outdated)
  cli.update(CLI_VERSION)
  await host.command('')
  assert.equal(host.actions.state().outdated, undefined)
})

posixTest('a CLI that hangs on --version is stopped and not called old', async t => {
  const cli = program(t, 'sleep 30')
  const root = join(tmpdir(), `qoder-hang-${process.pid}`)
  const versions = createVersionCheck({ subprocess, configDir: root, tested: CLI_VERSION, limitMs: 300 })
  await versions.check(cli.path)
  assert.equal(versions.outdated(cli.path), undefined)
  assert.deepEqual(leftovers(root), [])
})

posixTest('updating downloads the tested version for TokenWorks only, and then uses it', async t => {
  const old = program(t, '1.1.113'), before = readFileSync(old.path, 'utf8')
  const base = mkdtempSync(join(tmpdir(), 'qoder-update-test-')), files = join(base, 'files')
  mkdirSync(files)
  writeFileSync(join(files, 'qoderclicn'), `#!/bin/sh\nif [ "$1" = --version ]; then echo ${CLI_VERSION}; exit; fi\nexec '${process.execPath}' '${CLI}' "$@"\n`); chmodSync(join(files, 'qoderclicn'), 0o755)
  execFileSync('tar', ['-czf', join(base, 'cli.tar.gz'), '-C', files, '.'])
  const body = readFileSync(join(base, 'cli.tar.gz'))
  const server = createServer((_request, response) => response.end(body))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(base, { recursive: true, force: true }) })
  const source = { url: `http://127.0.0.1:${server.address().port}/`, size: body.length, sha256: createHash('sha256').update(body).digest('hex') }

  const current = setup(t, { installOptions: { source } })
  await current.command(''); await current.actions.installCli()
  assert.ok(!existsSync(`${current.root}-cli`)) // 版本不旧时不下载

  const host = setup(t, { config: { cliPath: '' }, find: () => old.path, installOptions: { source } })
  await host.command('')
  assert.deepEqual(host.actions.state().outdated.install, { version: CLI_VERSION, size: source.size })
  assert.equal((await host.actions.installCli()).outdated.install.stage, 'downloading')
  await until(() => host.actions.state().outdated === undefined)
  assert.equal(host.actions.state().state, 'on') // 登录还在
  assert.equal(readFileSync(old.path, 'utf8'), before) // 用户自己的没有改
  const used = []
  const spawn = host.subprocess.spawn
  host.subprocess.spawn = options => { used.push(options.argv[0]); return spawn.call(host.subprocess, options) }
  assert.equal((await host.ask('hi')).answer, '答案 42')
  assert.deepEqual(used, [join(`${host.root}-cli`, CLI_VERSION, 'qoderclicn')])
})

posixTest('a blocked tool with an old CLI tells the user to update', async t => {
  const old = program(t, '1.1.113')
  const host = setup(t, { config: { cliPath: '' }, find: () => old.path, acp: 'announce:Bash' })
  await host.command('')
  await host.actions.refreshModels(); await host.actions.setModel('qfmodel', true, true)
  t.after(() => Promise.all(host.disposers.map(dispose => dispose?.())))
  await assert.rejects(async () => { for await (const _ of host.routes.get(PROVIDER).stream({ provider: PROVIDER, model: 'qfmodel', sessionId: 's', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [] })); }, error => {
    assert.equal(error.code, 'INVALID_RESPONSE')
    assert.match(error.message, new RegExp(`Bash.*1\\.1\\.113.*更新到 ${CLI_VERSION.replaceAll('.', '\\.')}.*Update to ${CLI_VERSION.replaceAll('.', '\\.')} in Plugins → Qoder`))
    return true
  })
})
