// CLI 与诊断（§9）：统一退出码与错误文档、--json 契约、health、doctor --json、token rotate、
// config get/set/unset、completion、日志轮转、support-bundle、uninstall 与非交互模式。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { run } from '../../edition/runtime/cli/lib/cli.mjs'
import { COMMAND_NAMES, completionScript } from '../../edition/runtime/cli/lib/commands/completion.mjs'
import { EXIT, errorDocument, exitCodeOf, failure } from '../../edition/runtime/cli/lib/errors.mjs'
import { createLogWriter } from '../../edition/runtime/cli/lib/log-file.mjs'
import { parseMachineOptions } from '../../edition/runtime/cli/lib/options.mjs'
import { setOutput } from '../../edition/runtime/cli/lib/output.mjs'
import { tarGzip } from '../../edition/runtime/cli/lib/commands/support.mjs'
import { confirm, setInputPolicy } from '../../edition/runtime/cli/lib/prompt.mjs'
import { cli, freePort, installation, waitGone, write } from './fixtures/runtime-installation.mjs'

const temp = prefix => mkdtempSync(join(tmpdir(), prefix))
const PROMPT = fileURLToPath(new URL('../../edition/runtime/cli/lib/prompt.mjs', import.meta.url))

/** 在进程里跑 run()：环境变量指向假安装，收集 stdout/stderr。 */
async function runIn(fixture, argv) {
  const saved = {}
  for (const [key, value] of Object.entries(fixture.env)) { saved[key] = process.env[key]; process.env[key] = value }
  const lines = { out: [], err: [] }
  const stream = key => ({ write: chunk => { lines[key].push(String(chunk)); return true } })
  setOutput({ out: stream('out'), err: stream('err') })
  try {
    const code = await run(argv)
    return { code, stdout: lines.out.join(''), stderr: lines.err.join('') }
  } finally {
    setOutput()
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  }
}

test('every error code maps to the documented exit code, and the error document has one shape', () => {
  const table = {
    'not-running': EXIT.notFound, 'not-installed': EXIT.notFound, 'not-ready': EXIT.notFound, 'no-such-version': EXIT.notFound,
    'already-running': EXIT.conflict, locked: EXIT.conflict, 'data-newer': EXIT.conflict, 'version-blocked': EXIT.conflict,
    'update-available': EXIT.updateAvailable, expired: EXIT.sourceExpired, 'invalid-signature': EXIT.signatureInvalid, 'invalid-manifest': EXIT.signatureInvalid,
    'invalid-config': EXIT.environment, 'port-in-use': EXIT.environment, 'orphan-runtime': EXIT.environment, environment: EXIT.environment,
    'needs-confirmation': EXIT.needsConfirmation, 'needs-input': EXIT.needsConfirmation,
  }
  for (const [code, exit] of Object.entries(table)) assert.equal(exitCodeOf(failure(code, 'x')), exit, code)
  assert.deepEqual([EXIT.ok, EXIT.failed, EXIT.notFound, EXIT.conflict, EXIT.updateAvailable, EXIT.sourceExpired, EXIT.signatureInvalid, EXIT.environment, EXIT.needsConfirmation], [0, 1, 2, 3, 10, 11, 12, 13, 14])
  assert.equal(exitCodeOf(new Error('没有 code')), EXIT.failed)
  assert.equal(exitCodeOf(failure('whatever', 'x', { exit: 7 })), 7)
  assert.deepEqual(errorDocument(failure('not-running', '没有在运行', { retryable: true, details: { hint: 'start' } })), {
    ok: false,
    error: { code: 'not-running', message: '没有在运行', retryable: true, details: { hint: 'start' } },
  })
  assert.deepEqual(errorDocument(new Error('坏了')), { ok: false, error: { code: 'failed', message: '坏了', retryable: false, details: {} } })
})

test('--output json is the same as --json, and nothing else is accepted', () => {
  assert.equal(parseMachineOptions(['--json']).json, true)
  assert.equal(parseMachineOptions(['--output', 'json']).json, true)
  assert.equal(parseMachineOptions(['--output=json']).json, true)
  assert.equal(parseMachineOptions([]).json, undefined)
  assert.throws(() => parseMachineOptions(['--output', 'yaml']), error => error.code === 'usage')
  assert.throws(() => parseMachineOptions(['--nope']), error => error.code === 'usage')
})

test('failures leave one JSON error document on stdout, or one line on stderr, with the documented exit code', async () => {
  const fixture = installation()
  try {
    const status = await runIn(fixture, ['status', '--json'])
    assert.equal(status.code, EXIT.notFound)
    assert.deepEqual(JSON.parse(status.stdout), { ok: true, running: false, instanceId: 'default', account: null })
    assert.equal(status.stderr, '')

    const url = await runIn(fixture, ['url', '--json'])
    assert.equal(url.code, EXIT.notFound)
    const document = JSON.parse(url.stdout)
    assert.equal(document.ok, false)
    assert.equal(document.error.code, 'not-running')
    assert.equal(document.error.retryable, false)
    assert.deepEqual(document.error.details, {})
    assert.equal(url.stderr, '')

    // 人类模式：stderr 一行，不带 JSON。
    const text = await runIn(fixture, ['url'])
    assert.equal(text.code, EXIT.notFound)
    assert.equal(text.stdout, '')
    assert.match(text.stderr, /^tokenworks: 没有在运行/m)

    const bogus = await runIn(fixture, ['bogus', '--json'])
    assert.equal(bogus.code, EXIT.failed)
    assert.equal(JSON.parse(bogus.stdout).error.code, 'unknown-command')
    const bogusText = await runIn(fixture, ['bogus'])
    assert.equal(bogusText.code, EXIT.failed)
    assert.match(bogusText.stderr, /不认识的命令：bogus/)
    assert.match(bogusText.stderr, /退出码：0 成功/)

    const usage = await runIn(fixture, ['start', '--port', 'abc', '--json'])
    assert.equal(usage.code, EXIT.failed)
    assert.equal(JSON.parse(usage.stdout).error.code, 'usage')
    const config = await runIn(fixture, ['config', 'get', 'nope', '--json'])
    assert.equal(config.code, EXIT.failed)
    assert.equal(JSON.parse(config.stdout).error.code, 'usage')
    const version = await runIn(fixture, ['version', '--json'])
    assert.equal(version.code, EXIT.ok)
    assert.deepEqual(JSON.parse(version.stdout), { ok: true, version: '0.3.3', dshVersion: '0.3.0-rc.3', node: process.version, nodeExpected: null, installRoot: realpathSync(fixture.version) })
  } finally { fixture.cleanup() }
})

test('health probes a running Host once, and says not-running when there is none', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    const stopped = cli(fixture, ['health', '--json'])
    assert.equal(stopped.status, 2)
    assert.equal(JSON.parse(stopped.stdout).error.code, 'not-running')

    assert.equal(cli(fixture, ['start', '--port', String(port), '--json']).status, 0)
    const healthy = cli(fixture, ['health', '--json'])
    assert.equal(healthy.status, 0, healthy.stderr)
    const document = JSON.parse(healthy.stdout)
    assert.equal(document.ok, true)
    assert.equal(document.healthy, true)
    assert.deepEqual(document.checks, { http: true, rpc: true, oidc: true, configuration: true })
    assert.deepEqual(document.failures, [])
    assert.deepEqual(document.account, { state: 'disconnected', profileId: 'ustc', userName: null, credentialReady: false })
    assert.equal(document.instance.baseURL, `http://127.0.0.1:${port}/`)
    assert.match(cli(fixture, ['health']).stdout, /健康：http:\/\/127\.0\.0\.1/)

    // Host 停了之后探测失败：不是「不健康」，是「没在运行」。
    const info = JSON.parse(cli(fixture, ['status', '--json']).stdout)
    process.kill(info.hostPid, 'SIGKILL')
    assert.deepEqual(await waitGone([info.hostPid]), [])
    assert.equal(cli(fixture, ['health', '--json']).status, 2)
  } finally { fixture.cleanup() }
})

test('doctor --json groups every check under install, runtime, network, identity or update', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    assert.equal(cli(fixture, ['start', '--port', String(port)]).status, 0)
    const result = cli(fixture, ['doctor', '--json'])
    // 假安装里没有 Office Python、媒体浏览器：doctor 的结论是「有检查没过」。
    assert.equal(result.status, 1, result.stderr)
    const document = JSON.parse(result.stdout)
    assert.equal(document.ok, true)
    assert.equal(document.healthy, false)
    assert.deepEqual(Object.keys(document.groups), ['install', 'runtime', 'network', 'identity', 'update'])
    assert.equal(document.groups.install.ok, true)
    assert.equal(document.groups.runtime.ok, false)
    assert.equal(document.groups.network.ok, true)
    assert.equal(document.groups.identity.ok, true)
    assert.equal(document.groups.update.ok, true)
    assert.ok(document.summary.failed > 0)
    const ids = new Set(document.checks.map(check => check.id))
    for (const id of ['install-root', 'process', 'readiness', 'instance-lock', 'http', 'account', 'update-journal', 'data-schema']) assert.ok(ids.has(id), `缺检查 ${id}`)
    for (const check of document.checks) {
      assert.ok(['install', 'runtime', 'network', 'identity', 'update'].includes(check.group))
      assert.ok(['ok', 'warn', 'fail'].includes(check.level))
      assert.equal(typeof check.ok, 'boolean')
    }
    const process = document.checks.find(check => check.id === 'process')
    assert.equal(process.ok, true)
    assert.equal(process.level, 'ok')
    assert.equal(cli(fixture, ['doctor']).status, 1)
    assert.equal(cli(fixture, ['stop']).status, 0)
  } finally { fixture.cleanup() }
})

test('旧更新器的 restart → status → doctor 接受纯核心包，但拒绝残缺组件和缺失的核心文件', async t => {
  const fixture = installation()
  t.after(() => fixture.cleanup())
  const office = 'runtime/primary-runtime/dependencies'
  const python = `${office}/python/bin/python3`
  const node = `${office}/node/bin/node`
  const chrome = 'media-browser/chrome-linux64/chrome'
  const component = (id, paths) => ({
    id, title: id, default: false, archive: `${id}.tar.zst`, bytes: 1, sha256: 'a'.repeat(64),
    files: paths.map(path => ({ path, bytes: 1, sha256: 'b'.repeat(64) })),
  })
  write(join(fixture.version, 'share/components.json'), JSON.stringify({ schemaVersion: 1, components: [
    component('office', [python, node]), component('browser', [chrome, 'media-browser/ABOUT']), component('media', ['media/ffmpeg']),
  ] }))
  const bin = join(fixture.root, 'bin')
  write(join(bin, 'fc-list'), '#!/bin/sh\nexit 0\n', 0o755)
  const env = { PATH: `${bin}:${process.env.PATH}` }
  const port = await freePort()
  for (const args of [['restart', '--port', String(port)], ['status'], ['doctor']]) {
    const result = cli(fixture, args, { env })
    assert.equal(result.status, 0, result.stdout + result.stderr)
  }
  const report = () => JSON.parse(cli(fixture, ['doctor', '--json'], { env }).stdout)
  const core = report()
  assert.equal(core.healthy, true)
  assert.equal(core.summary.failed, 0)
  for (const id of ['component-office', 'component-browser', 'component-media', 'fonts']) {
    assert.equal(core.checks.find(item => item.id === id)?.level, 'warn', id)
  }
  write(join(fixture.version, python), 'x')
  write(join(fixture.version, 'media-browser/ABOUT'), 'x')
  const partial = report()
  assert.equal(partial.healthy, false)
  for (const id of ['component-office', 'component-browser', 'office-node', 'media-browser']) {
    assert.equal(partial.checks.find(item => item.id === id)?.level, 'fail', id)
  }
  write(join(fixture.version, node), 'x')
  rmSync(join(fixture.version, 'media-browser'), { recursive: true })
  const installed = report()
  assert.equal(installed.healthy, true)
  assert.equal(installed.checks.find(item => item.id === 'office-node').level, 'ok')
  rmSync(fixture.layout.runtimePatch)
  assert.equal(report().checks.find(item => item.id === 'runtime-patch').level, 'fail')
  assert.equal(cli(fixture, ['stop']).status, 0)
})

test('token rotate restarts the Host, so the old launch URL stops working', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    assert.equal(cli(fixture, ['start', '--port', String(port)]).status, 0)
    const before = JSON.parse(cli(fixture, ['status', '--json']).stdout)
    const oldURL = cli(fixture, ['url', '--token']).stdout.trim()

    const rotated = cli(fixture, ['token', 'rotate', '--json'])
    assert.equal(rotated.status, 0, rotated.stderr)
    const document = JSON.parse(rotated.stdout)
    assert.deepEqual(document, { ok: true, rotated: true, baseURL: `http://127.0.0.1:${port}/` })
    assert.equal(rotated.stdout.includes('token='), false, '新 token 不进默认输出')

    const after = JSON.parse(cli(fixture, ['status', '--json']).stdout)
    assert.equal(after.running, true)
    assert.notEqual(after.hostPid, before.hostPid)
    const newURL = cli(fixture, ['url', '--token']).stdout.trim()
    assert.notEqual(newURL, oldURL)
    assert.equal(cli(fixture, ['token', 'rotate']).stdout.includes('token='), false)
    assert.equal(cli(fixture, ['stop']).status, 0)
    const stopped = cli(fixture, ['token', 'rotate', '--json'])
    assert.equal(stopped.status, 2)
    assert.equal(JSON.parse(stopped.stdout).error.code, 'not-running')
  } finally { fixture.cleanup() }
})

test('config get, set and unset read and write one validated file', async () => {
  const fixture = installation()
  try {
    assert.deepEqual(JSON.parse(cli(fixture, ['config', 'get', 'port', '--json']).stdout), { ok: true, key: 'port', value: 3080 })
    const set = cli(fixture, ['config', 'set', 'port', '4000', '--json'])
    assert.equal(set.status, 0, set.stderr)
    assert.deepEqual(JSON.parse(set.stdout), { ok: true, key: 'port', value: 4000, configFile: fixture.layout.configFile })
    assert.equal(cli(fixture, ['config', 'get', 'port']).stdout.trim(), '4000')
    assert.equal(JSON.parse(readFileSync(fixture.layout.configFile, 'utf8')).port, 4000)
    // 值可以是 JSON：对象、布尔、null。
    assert.equal(cli(fixture, ['config', 'set', 'trustedHosts', '["a.example","b.example"]']).status, 0)
    assert.deepEqual(JSON.parse(cli(fixture, ['config', 'get', 'trustedHosts', '--json']).stdout).value, ['a.example', 'b.example'])
    assert.equal(cli(fixture, ['config', 'set', 'publicUrl', 'null']).status, 0)
    assert.equal(cli(fixture, ['config', 'get', 'publicUrl']).stdout.trim(), 'null')

    // 不合法的值是用法错误（退出码 1），文件不变。
    const invalid = cli(fixture, ['config', 'set', 'host', '0.0.0.0', '--json'])
    assert.equal(invalid.status, 1)
    assert.equal(JSON.parse(invalid.stdout).error.code, 'usage')
    assert.equal(JSON.parse(readFileSync(fixture.layout.configFile, 'utf8')).host, undefined)
    assert.equal(cli(fixture, ['config', 'set', 'nope', '1']).status, 1)

    const unset = cli(fixture, ['config', 'unset', 'port', '--json'])
    assert.equal(unset.status, 0)
    assert.equal(JSON.parse(unset.stdout).removed, true)
    const all = JSON.parse(cli(fixture, ['config', 'get', '--json']).stdout)
    assert.equal(all.ok, true)
    assert.equal(all.config.port, 3080, '取消后回到默认值')
    assert.deepEqual(all.config.trustedHosts, ['a.example', 'b.example'])
    assert.equal(cli(fixture, ['config', 'unset', 'port']).status, 0)
    assert.match(cli(fixture, ['config', 'unset', 'port']).stdout, /本来就没有设置/)
    assert.equal(cli(fixture, ['config']).status, 1)
  } finally { fixture.cleanup() }
})

test('remote status and pending answer as JSON', async () => {
  const fixture = installation()
  try {
    assert.equal(cli(fixture, ['start', '--port', String(await freePort())]).status, 0)
    const status = cli(fixture, ['remote', 'status', '--json'])
    assert.equal(status.status, 0, status.stderr)
    assert.equal(JSON.parse(status.stdout).remote.enabled, false)
    assert.deepEqual(JSON.parse(cli(fixture, ['remote', 'pending', '--json']).stdout), { ok: true, pending: [] })
    assert.match(cli(fixture, ['remote', 'pending']).stdout, /没有待处理的事项/)
    assert.equal(cli(fixture, ['remote', 'nope']).status, 1)
    assert.equal(cli(fixture, ['stop']).status, 0)
  } finally { fixture.cleanup() }
})

test('completion prints a script for bash, zsh and fish that knows every command', async () => {
  for (const shell of ['bash', 'zsh', 'fish']) {
    const script = completionScript(shell)
    assert.ok(script.length > 0)
    for (const name of COMMAND_NAMES) assert.ok(script.includes(name), `${shell} 脚本里缺 ${name}`)
  }
  assert.match(completionScript('bash'), /complete -F _tokenworks tokenworks/)
  assert.match(completionScript('zsh'), /^#compdef tokenworks/m)
  assert.match(completionScript('fish'), /__fish_use_subcommand/)
  assert.equal(completionScript('tcsh'), null)

  const fixture = installation()
  try {
    const printed = cli(fixture, ['completion', 'bash'])
    assert.equal(printed.status, 0)
    assert.equal(printed.stdout, completionScript('bash'))
    const refused = cli(fixture, ['completion', 'tcsh', '--json'])
    assert.equal(refused.status, 1)
    assert.equal(JSON.parse(refused.stdout).error.code, 'usage')
  } finally { fixture.cleanup() }
})

test('the log rotates once it grows past the limit, and keeps only a few generations', async () => {
  const root = temp('tokenworks-log-')
  try {
    const file = join(root, 'runtime.log')
    const writer = await createLogWriter(file, { maxBytes: 100, generations: 2 })
    const line = n => `${String(n).padStart(3, '0')} ${'x'.repeat(20)}\n`
    for (let index = 0; index < 4; index++) await writer.append(line(index))
    // 每行 25 字节：4 行正好 100；第 5 行会超过上限，先轮转再写。
    await writer.append(line(4))
    assert.deepEqual(readdirSync(root).sort(), ['runtime.log', 'runtime.log.1'])
    assert.equal(readFileSync(file, 'utf8'), line(4))
    assert.equal(readFileSync(`${file}.1`, 'utf8'), [0, 1, 2, 3].map(line).join(''))
    assert.equal(writer.size, 25)
    for (let index = 5; index < 9; index++) await writer.append(line(index))
    assert.deepEqual(readdirSync(root).sort(), ['runtime.log', 'runtime.log.1', 'runtime.log.2'])
    await writer.append(line(9))
    await writer.append(line(10))
    await writer.append(line(11))
    assert.deepEqual(readdirSync(root).sort(), ['runtime.log', 'runtime.log.1', 'runtime.log.2'], '只留两份历史')
    assert.equal(readFileSync(`${file}.2`, 'utf8').split('\n').filter(Boolean).length, 4)
    // 新建的写入者从文件现有大小接着算，不会一上来就轮转。
    const next = await createLogWriter(file, { maxBytes: 100, generations: 2 })
    assert.equal(next.size, readFileSync(file, 'utf8').length)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the support bundle is a private tar.gz with the diagnostics and no token', async () => {
  const fixture = installation()
  try {
    assert.equal(cli(fixture, ['start', '--port', String(await freePort())]).status, 0)
    const token = new URL(cli(fixture, ['url', '--token']).stdout.trim()).searchParams.get('token')
    const file = join(fixture.root, 'support.tar.gz')
    const result = cli(fixture, ['support-bundle', '--output', file])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /已写 .*support\.tar\.gz（\d+ 项，\d+ 字节）/)
    assert.equal(statSync(file).mode & 0o777, 0o600)

    const listed = spawnSync('tar', ['-tzf', file], { encoding: 'utf8' })
    assert.equal(listed.status, 0, listed.stderr)
    const names = listed.stdout.trim().split('\n')
    for (const name of ['doctor.json', 'status.json', 'health.json', 'version.json', 'config.json', 'state.json', 'logs/runtime.log', 'system.json', 'migrations.json']) {
      assert.ok(names.includes(name), `包里缺 ${name}`)
    }
    // --json：标准输出只有文档，包照样落到文件；--output json 是它的同义写法。
    const asJson = cli(fixture, ['support-bundle', '--output', file, '--json'])
    assert.equal(asJson.status, 0, asJson.stderr)
    const document = JSON.parse(asJson.stdout)
    assert.deepEqual({ ok: document.ok, file: document.file, entries: document.entries }, { ok: true, file, entries: names })
    assert.equal(document.bytes, statSync(file).size)
    const refused = cli(fixture, ['support-bundle', '--output', '-', '--json'])
    assert.equal(refused.status, 1)
    assert.equal(JSON.parse(refused.stdout).error.code, 'usage')
    const unpacked = join(fixture.root, 'unpacked')
    mkdirSync(unpacked)
    assert.equal(spawnSync('tar', ['-xzf', file, '-C', unpacked], { encoding: 'utf8' }).status, 0)
    const doctor = JSON.parse(readFileSync(join(unpacked, 'doctor.json'), 'utf8'))
    assert.equal(doctor.ok, true)
    assert.equal(JSON.parse(readFileSync(join(unpacked, 'health.json'), 'utf8')).healthy, true)
    assert.equal(JSON.parse(readFileSync(join(unpacked, 'state.json'), 'utf8')).launchURL, undefined)
    // 配置里的密钥类字段涂掉。
    cli(fixture, ['config', 'set', 'env', '{"OPENAI_API_KEY":"sk-secret","SAFE":"value"}'])
    assert.equal(cli(fixture, ['support-bundle', '--output', file]).status, 0)
    const text = gunzipSync(readFileSync(file)).toString('utf8')
    assert.equal(text.includes(token), false, '包里不能有启动 token')
    assert.equal(text.includes('sk-secret'), false, '配置里名字像密钥的值要涂掉')
    assert.equal(text.includes('"SAFE": "value"'), true)
    // 配置里没有再出现 code 字段被涂掉的情况：doctor 的检查 id 原样可读。
    assert.ok(text.includes('"id": "process"'))

    // `--output -` 把包（二进制）写到标准输出。
    const piped = spawnSync(process.execPath, [fixture.entry, 'support-bundle', '--output', '-'], { env: { ...process.env, ...fixture.env }, maxBuffer: 64 * 1024 * 1024 })
    assert.equal(piped.status, 0)
    assert.deepEqual([...piped.stdout.subarray(0, 2)], [0x1f, 0x8b])
    assert.equal(cli(fixture, ['stop']).status, 0)
  } finally { fixture.cleanup() }
})

test('tarGzip writes a tar that tar itself can read', () => {
  const root = temp('tokenworks-targz-')
  try {
    const archive = tarGzip([{ name: 'a.json', content: '{"a":1}' }, { name: 'logs/b.log', content: 'x'.repeat(600) }])
    assert.equal(spawnSync('tar', ['-xzf', '-', '-C', root], { input: archive }).status, 0)
    assert.equal(readFileSync(join(root, 'a.json'), 'utf8'), '{"a":1}')
    assert.equal(readFileSync(join(root, 'logs', 'b.log'), 'utf8').length, 600)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('uninstall stops the instance and removes the prefix; data stays unless --purge', async () => {
  const kept = installation()
  try {
    assert.equal(cli(kept, ['start', '--port', String(await freePort())]).status, 0)
    const info = JSON.parse(cli(kept, ['status', '--json']).stdout)
    const pids = kept.pids()
    // 没有人确认：--no-input 下以退出码 14 结束，什么都不删。
    const refused = cli(kept, ['uninstall', '--no-input', '--json'])
    assert.equal(refused.status, 14)
    assert.equal(JSON.parse(refused.stdout).error.code, 'needs-confirmation')
    assert.equal(existsSync(kept.prefix), true)
    assert.equal(cli(kept, ['uninstall', '--keep-data', '--purge']).status, 1)

    const result = cli(kept, ['uninstall', '--yes', '--json'])
    assert.equal(result.status, 0, result.stderr)
    const document = JSON.parse(result.stdout)
    assert.equal(document.uninstalled, true)
    assert.equal(document.purge, false)
    assert.deepEqual(document.removed, [kept.prefix])
    assert.equal(existsSync(kept.prefix), false)
    assert.equal(existsSync(kept.layout.dataHome), true)
    assert.equal(existsSync(kept.layout.stateHome), true)
    assert.deepEqual(await waitGone([info.pid, ...pids]), [])
  } finally { kept.cleanup() }

  const purged = installation()
  try {
    assert.equal(cli(purged, ['start', '--port', String(await freePort())]).status, 0)
    assert.equal(cli(purged, ['uninstall', '--purge', '--yes']).status, 0)
    assert.equal(existsSync(purged.prefix), false)
    assert.equal(existsSync(purged.layout.dataHome), false)
    assert.equal(existsSync(purged.layout.stateHome), false)
    assert.equal(existsSync(purged.layout.configFile), false)
    assert.deepEqual(await waitGone(purged.pids()), [])
  } finally { purged.cleanup() }
})

test('non-interactive input: --no-input never asks, --yes confirms, secrets come from stdin with prompts on stderr', async () => {
  setInputPolicy({ noInput: true })
  try {
    await assert.rejects(confirm('现在升级？', { yes: false }), error => error.code === 'needs-confirmation')
    assert.equal(await confirm('现在升级？', { yes: true }), true)
  } finally { setInputPolicy({}) }

  const script = body => `import(${JSON.stringify(PROMPT)}).then(async prompt => { ${body} }).catch(error => { console.log('code=' + error.code); })`
  const runScript = (body, input) => spawnSync(process.execPath, ['-e', script(body)], { input, encoding: 'utf8' })

  // 读不到回答（stdin 是空的）：needs-confirmation，不是「已取消」。
  const empty = runScript('prompt.setInputPolicy({}); await prompt.confirm("现在升级？")', '')
  assert.equal(empty.stdout.trim(), 'code=needs-confirmation')
  const yes = runScript('prompt.setInputPolicy({}); console.log("answer=" + await prompt.confirm("现在升级？"))', 'y\n')
  assert.equal(yes.stdout.trim(), 'answer=true')
  const no = runScript('prompt.setInputPolicy({}); console.log("answer=" + await prompt.confirm("现在升级？"))', 'n\n')
  assert.equal(no.stdout.trim(), 'answer=false')

  // 口令从标准输入读：提示在 stderr，stdout 只有结果；设置口令时也只读一遍。
  const secret = runScript('prompt.setInputPolicy({ stdinSecrets: true }); const value = await prompt.readSecretTwice("口令："); console.log("len=" + value.length)', 'secret\n')
  assert.equal(secret.stdout.trim(), 'len=6')
  assert.match(secret.stderr, /口令：（从标准输入读取）/)
  assert.equal(secret.stderr.includes('再输入一遍'), false)

  // --no-input 下没有 --passphrase-stdin：needs-input。
  const refused = runScript('prompt.setInputPolicy({ noInput: true }); await prompt.readSecret("口令：")', '')
  assert.equal(refused.stdout.trim(), 'code=needs-input')
  // 给了 --passphrase-stdin 但标准输入是空的：也是 needs-input。
  const blank = runScript('prompt.setInputPolicy({ stdinSecrets: true }); await prompt.readSecret("口令：")', '')
  assert.equal(blank.stdout.trim(), 'code=needs-input')
})
