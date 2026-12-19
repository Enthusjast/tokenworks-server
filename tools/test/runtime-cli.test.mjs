// tokenworks 命令的模块（edition/runtime/cli）：参数、配置、状态文件、涂改、安装布局与 update 流程。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CONFIG, concreteHost, readConfig } from '../../edition/runtime/cli/lib/config.mjs'
import { parseOptions, seconds } from '../../edition/runtime/cli/lib/options.mjs'
import { PROFILE_NAME, resolve } from '../../edition/runtime/cli/lib/paths.mjs'
import { identityFields, pidIdentity } from '../../edition/runtime/cli/lib/pid-identity.mjs'
import { ensurePrivateDir } from '../../edition/runtime/cli/lib/private-dir.mjs'
import { findLaunchURL, redact, tokenOf, withoutToken } from '../../edition/runtime/cli/lib/redact.mjs'
import { clearState, readState, runningState, writeState } from '../../edition/runtime/cli/lib/state.mjs'
import { update } from '../../edition/runtime/cli/lib/commands/update.mjs'
import { writeOwnerPassphrase } from '../../edition/runtime/cli/lib/owner-passphrase.mjs'
import { OwnerConfirmation } from '../../edition/plugins/tokenworks-remote/lib/owner-confirm.js'

const temp = prefix => mkdtempSync(join(tmpdir(), prefix))

test('option parsing keeps forwarded arguments intact and rejects unknown flags', () => {
  const parsed = parseOptions(['--port', '3080', '--foreground', '-n', '20', 'tail'], { booleans: ['foreground'], strings: ['port', 'lines'], shorts: { n: 'lines' } })
  assert.deepEqual(parsed, { positional: ['tail'], port: '3080', foreground: true, lines: '20' })
  assert.deepEqual(parseOptions(['--', '--weird'], {}).positional, ['--weird'])
  assert.throws(() => parseOptions(['--nope'], {}), { code: 'usage' })
  assert.throws(() => parseOptions(['--port'], { strings: ['port'] }), { code: 'usage' })
  assert.equal(seconds('30', 5), 30)
  assert.equal(seconds(undefined, 5), 5)
  for (const value of ['0', '-1', 'abc']) assert.throws(() => seconds(value, 5), { code: 'usage' })
})

test('launch tokens, cookies, authorization codes and bearer tokens never survive redaction', () => {
  const line = 'Open http://127.0.0.1:3080/?token=abc123XYZ&x=1 cookie dsh-auth-web=secret-value; other=1'
  const masked = redact(line)
  assert.equal(masked.includes('abc123XYZ'), false)
  assert.equal(masked.includes('secret-value'), false)
  assert.match(masked, /token=\*\*\*/)
  assert.match(masked, /dsh-auth-web=\*\*\*/)
  const url = findLaunchURL(line)
  assert.equal(tokenOf(url.href), 'abc123XYZ')
  assert.equal(findLaunchURL('no url here'), undefined)
  assert.equal(tokenOf('not a url'), undefined)
  assert.equal(withoutToken(url.href), 'http://127.0.0.1:3080/?x=1')
  assert.equal(withoutToken('not a url'), undefined)

  const secrets = ['oidc-code-123', 'at-456', 'it-789', 'rt-012', 'bearer-abc', 'cookie-value', 'json-token', 'json-pass']
  const noisy = [
    'callback https://id.ustc.edu.cn/cb?code=oidc-code-123&state=s1',
    'GET /x?access_token=at-456&id_token=it-789&refresh_token=rt-012',
    'Authorization: Bearer bearer-abc',
    'Set-Cookie: host-authentication-token=cookie-value; Path=/',
    'Cookie: a=1; b=2',
    '{"token":"json-token","passphrase":"json-pass","keep":"visible"}',
  ].join('\n')
  const clean = redact(noisy)
  for (const secret of secrets) assert.equal(clean.includes(secret), false, secret)
  assert.match(clean, /code=\*\*\*/)
  assert.match(clean, /Bearer \*\*\*/)
  assert.match(clean, /"keep":"visible"/)
})

test('the listening address must be a concrete IP and the config rejects unknown fields', async () => {
  assert.equal(concreteHost('127.0.0.1'), '127.0.0.1')
  for (const host of ['0.0.0.0', '::', 'localhost', '']) assert.throws(() => concreteHost(host), { code: 'invalid-config' })
  const root = temp('tokenworks-runtime-config-')
  try {
    const layout = { configFile: join(root, 'runtime.json') }
    assert.deepEqual(await readConfig(layout), { ...DEFAULT_CONFIG })
    writeFileSync(layout.configFile, JSON.stringify({ port: 9000, host: '127.0.0.1', trustedHosts: ['example.edu'] }))
    const config = await readConfig(layout)
    assert.equal(config.port, 9000)
    assert.deepEqual(config.trustedHosts, ['example.edu'])
    for (const raw of [JSON.stringify({ nope: 1 }), JSON.stringify({ host: '0.0.0.0' }), JSON.stringify({ port: 70000 }), '{']) {
      writeFileSync(layout.configFile, raw)
      await assert.rejects(readConfig(layout), { code: 'invalid-config' })
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('private directories are created 0700 and an existing loose one is tightened', async () => {
  const root = temp('tokenworks-runtime-private-')
  try {
    const directory = join(root, 'data', 'tokenworks-runtime')
    await ensurePrivateDir(directory)
    assert.equal(statSync(directory).mode & 0o777, 0o700)
    // profile 初始化先按默认权限建出来的情况：再调一次要收紧。
    chmodSync(directory, 0o775)
    await ensurePrivateDir(directory)
    assert.equal(statSync(directory).mode & 0o777, 0o700)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the state file is 0600; running means the recorded process identity, so a dead or foreign pid is not running', async () => {
  const root = temp('tokenworks-runtime-state-')
  try {
    const layout = { stateHome: join(root, 'state'), stateFile: join(root, 'state', 'runtime.json') }
    const base = { baseURL: 'http://127.0.0.1:3080', launchURL: 'http://127.0.0.1:3080/?token=t' }
    assert.deepEqual(await runningState(layout), { state: null, running: false, verified: null })
    await writeState(layout, { ...identityFields(pidIdentity(process.pid)), ...base })
    assert.equal(statSync(layout.stateFile).mode & 0o777, 0o600)
    const live = await runningState(layout)
    assert.equal(live.running, true)
    assert.equal(live.verified, 'identity')
    assert.equal(live.state.schemaVersion, 1)
    // PID 还在，但启动时刻对不上：那是别人的进程。
    await writeState(layout, { ...identityFields(pidIdentity(process.pid)), pidStartTime: '1', ...base })
    const reused = await runningState(layout)
    assert.equal(reused.running, false)
    assert.equal(reused.verified, 'identity')
    // 旧格式（没有身份字段）：只能按命令行判断，这个进程不是监督进程。
    await writeState(layout, { pid: process.pid, ...base })
    const heuristic = await runningState(layout)
    assert.equal(heuristic.running, false)
    assert.equal(heuristic.verified, 'heuristic')
    await writeState(layout, { pid: 2147483647, baseURL: 'http://127.0.0.1:3080' })
    assert.equal((await runningState(layout)).running, false)
    await clearState(layout)
    assert.equal(await readState(layout), null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the layout follows the prefix and the XDG directories, and is uninstalled without current', () => {
  const root = temp('tokenworks-runtime-layout-')
  try {
    const env = { TOKENWORKS_PREFIX: join(root, 'prefix'), XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config') }
    const layout = resolve(env)
    assert.equal(layout.versionRoot, null)
    assert.equal(layout.dataHome, join(root, 'data', 'tokenworks-runtime'))
    assert.equal(layout.stateFile, join(root, 'state', 'tokenworks-runtime', 'runtime.json'))
    assert.equal(layout.configFile, join(root, 'config', 'tokenworks', 'runtime.json'))
    assert.equal(layout.profileDir, join(layout.dataHome, 'profiles', PROFILE_NAME))
    mkdirSync(join(root, 'prefix', 'versions', '0.3.3'), { recursive: true })
    symlinkSync(join(root, 'prefix', 'versions', '0.3.3'), join(root, 'prefix', 'current'), 'dir')
    const installed = resolve(env)
    assert.equal(installed.versionRoot, realpathSync(join(root, 'prefix', 'versions', '0.3.3')))
    assert.equal(installed.dshBin, join(installed.versionRoot, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the installer script parses and the command prints usage for help and fails on unknown commands', () => {
  assert.equal(spawnSync('sh', ['-n', 'edition/runtime/cli/install.sh']).status, 0)
  const entry = fileURLToPath(new URL('../../edition/runtime/cli/bin/tokenworks.mjs', import.meta.url))
  const help = spawnSync(process.execPath, [entry, 'help'], { encoding: 'utf8' })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /start \[--foreground\]/)
  const bogus = spawnSync(process.execPath, [entry, 'bogus'], { encoding: 'utf8' })
  assert.equal(bogus.status, 1)
  assert.match(bogus.stderr, /不认识的命令/)
})

test('the owner passphrase written by the command is the digest the remote plugin verifies', async () => {
  const root = temp('tokenworks-runtime-owner-')
  try {
    const dataHome = join(root, 'data')
    await assert.rejects(writeOwnerPassphrase(dataHome, 'short'), { code: 'passphrase-too-short' })
    const { file } = await writeOwnerPassphrase(dataHome, 'correct horse battery')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    const confirmation = new OwnerConfirmation({ file })
    assert.deepEqual(await confirmation.status(), { available: true, file })
    const pending = confirmation.request('set-channel', { channel: 'app' })
    pending.catch(() => {})
    // request 先读摘要文件才登记，登记完才能拿到编号。
    let entry
    for (let attempt = 0; entry === undefined && attempt < 200; attempt++) {
      entry = confirmation.list()[0]
      if (entry === undefined) await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.ok(entry, '挂起的确认应能列出来')
    await assert.rejects(confirmation.confirm(entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
    assert.deepEqual(await confirmation.confirm(entry.id, 'correct horse battery'), { id: entry.id, kind: 'set-channel', state: 'confirmed' })
    await pending
    await assert.rejects(writeOwnerPassphrase(dataHome, 'another passphrase'), { code: 'confirm-already-configured' })
    confirmation.close()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// —— update：签名清单 → 下载核对 → 解包 → 原子切换 → 健康检查，失败切回 ——

const BASE = 'https://tokenworks.ustc.edu.cn/runtime'
const FILE = 'tokenworks-runtime-0.3.4-linux-x64.tar.zst'
const PAYLOAD = Buffer.from('synthetic runtime tarball')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function installation() {
  const root = temp('tokenworks-runtime-update-')
  const prefix = join(root, 'prefix')
  const installed = join(prefix, 'versions', '0.3.3')
  mkdirSync(join(installed, 'bin'), { recursive: true })
  mkdirSync(join(installed, 'share'), { recursive: true })
  writeFileSync(join(installed, 'bin', 'tokenworks.mjs'), '// installed\n')
  writeFileSync(join(installed, 'share', 'build.json'), JSON.stringify({ schemaVersion: 1, version: '0.3.3' }))
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  writeFileSync(join(installed, 'share', 'runtime-updates.json'), JSON.stringify({
    schemaVersion: 1, baseURL: BASE, distribution: 'tokenworks-runtime', channel: 'stable',
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
  }))
  symlinkSync(installed, join(prefix, 'current'), 'dir')
  mkdirSync(join(prefix, 'versions', '0.2.9'), { recursive: true })
  const manifest = {
    schemaVersion: 1, distribution: 'tokenworks-runtime', channel: 'stable', target: 'runtime-linux-x64', version: '0.3.4',
    publishedAt: '2026-12-18T00:00:00Z', expiresAt: '2027-03-18T00:00:00Z',
    artifacts: [{ flavor: 'tarball', shell: 'runtime', fileName: FILE, bytes: PAYLOAD.length, sha256: sha256(PAYLOAD), url: `${BASE}/stable/0.3.4/${FILE}` }],
  }
  const body = Buffer.from(JSON.stringify(manifest))
  const signature = key => Buffer.from(`${sign(null, body, key).toString('base64')}\n`)
  const fetched = []
  const fetchImpl = async (url, { artifact = PAYLOAD, key = privateKey } = {}) => {
    fetched.push(String(url))
    if (String(url).endsWith('.json')) return new Response(body, { status: 200 })
    if (String(url).endsWith('.json.sig')) return new Response(signature(key), { status: 200 })
    return new Response(artifact, { status: 200 })
  }
  const extract = async (archive, directory) => {
    for (const folder of ['bin', 'lib/tokenworks', 'share']) mkdirSync(join(directory, folder), { recursive: true })
    writeFileSync(join(directory, 'bin', 'tokenworks.mjs'), '// upgraded\n')
    writeFileSync(join(directory, 'lib', 'tokenworks', 'cli.mjs'), '// upgraded lib\n')
    writeFileSync(join(directory, 'share', 'build.json'), JSON.stringify({ schemaVersion: 1, version: '0.3.4' }))
    const files = ['bin/tokenworks.mjs', 'lib/tokenworks/cli.mjs', 'share/build.json']
      .map(path => ({ path, bytes: statSync(join(directory, path)).size, sha256: sha256(readFileSync(join(directory, path))) }))
    writeFileSync(join(directory, 'share', 'manifest.json'), JSON.stringify({ schemaVersion: 1, version: '0.3.4', target: 'linux-x64', files }))
    return true
  }
  const calls = []
  const run = (entry, args) => { calls.push([entry, ...args]); return Promise.resolve(0) }
  const env = { TOKENWORKS_PREFIX: prefix, XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config') }
  const current = () => realpathSync(join(prefix, 'current'))
  const versions = () => readdirSync(join(prefix, 'versions')).sort()
  return { root, prefix, installed, privateKey, fetched, fetchImpl, extract, run, calls, env, current, versions }
}

async function withInstallation(options, body) {
  const fixture = installation()
  const saved = {}
  for (const [key, value] of Object.entries(fixture.env)) { saved[key] = process.env[key]; process.env[key] = value }
  try { return await body(fixture, options) } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    rmSync(fixture.root, { recursive: true, force: true })
  }
}

test('a signed release is verified, unpacked, switched atomically and pruned to two versions', async () => {
  await withInstallation({}, async fixture => {
    const code = await update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, extract: fixture.extract })
    assert.equal(code, 0)
    assert.equal(fixture.current(), join(fixture.prefix, 'versions', '0.3.4'))
    assert.deepEqual(fixture.versions(), ['0.3.3', '0.3.4'], '只保留当前版本和升级前的那一版')
    assert.deepEqual(JSON.parse(readFileSync(join(fixture.env.XDG_STATE_HOME, 'tokenworks-runtime', 'update.json'), 'utf8')), { highestVersion: '0.3.4' })
    assert.deepEqual(fixture.calls.map(([entry, ...args]) => [entry.replace(fixture.prefix, '<prefix>'), ...args]), [
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'restart'],
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'status'],
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'doctor'],
    ])
    assert.equal(fixture.fetched.includes(`${BASE}/stable/0.3.4/${FILE}`), true)
  })
})

test('a new version that fails its health check is rolled back to the previous one', async () => {
  await withInstallation({}, async fixture => {
    const run = (entry, args) => { fixture.calls.push([entry, ...args]); return Promise.resolve(args[0] === 'status' ? 1 : 0) }
    const code = await update(['--yes'], { fetchImpl: fixture.fetchImpl, run, extract: fixture.extract })
    assert.equal(code, 1)
    assert.equal(fixture.current(), fixture.installed)
    assert.equal(fixture.calls.at(-1)[1], 'restart', '切回后要重启旧版本')
  })
})

test('a tampered download and a manifest signed by another key never replace the installation', async () => {
  await withInstallation({}, async fixture => {
    const tampered = await update(['--yes'], { fetchImpl: (url, init) => fixture.fetchImpl(url, { ...init, artifact: Buffer.from('swapped') }), run: fixture.run, extract: fixture.extract })
    assert.equal(tampered, 1)
    assert.equal(fixture.current(), fixture.installed)
    assert.deepEqual(fixture.versions(), ['0.2.9', '0.3.3'], '失败的升级不留临时目录')

    const stranger = generateKeyPairSync('ed25519').privateKey
    const forged = await update(['--yes'], { fetchImpl: (url, init) => fixture.fetchImpl(url, { ...init, key: stranger }), run: fixture.run, extract: fixture.extract })
    assert.equal(forged, 1)
    assert.equal(fixture.current(), fixture.installed)
    assert.equal(fixture.fetched.filter(url => url.endsWith(FILE)).length, 1, '清单验不过签就不下载')
    assert.deepEqual(fixture.calls, [])
  })
})
