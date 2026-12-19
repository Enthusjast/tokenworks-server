// tokenworks plugin 的安装生态（计划 §11.1–§11.3）：
// 安装（解析 → 限额下载与 sha512 → 安全解包 → 静态检查 → owner 口令 → lockfile → 隔离目录 → 重启 → 健康检查 → 回滚）、
// 卸载、list / doctor / audit 与 SDK（new / validate / test）。
// 全程不碰网络、不碰真 Host：registry、下载、pnpm、owner 口令、重启与健康检查都是注入的接缝。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { plugin } from '../../edition/runtime/cli/lib/commands/plugin.mjs'
import { downloadTarball, integrityMatches } from '../../edition/runtime/cli/lib/plugins/download.mjs'
import { exitCodeOf } from '../../edition/runtime/cli/lib/errors.mjs'
import { setOutput } from '../../edition/runtime/cli/lib/output.mjs'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'
import { setInputPolicy } from '../../edition/runtime/cli/lib/prompt.mjs'

const NAME = 'demo-plugin'
const VERSION = '1.2.3'
const NOW = new Date('2026-01-02T03:04:05.000Z')

const write = (file, content) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

/** 一个 ustar 条目（普通文件）。 */
function tarEntry(name, content) {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write('0', 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const byte of header) sum += byte
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512)])
}

/** npm 包的压缩包（gzip 的 tar，条目都在 package/ 下面）。 */
function tarball(entries) {
  const tar = Buffer.concat([...Object.entries(entries).map(([name, text]) => tarEntry(name, Buffer.from(text))), Buffer.alloc(1024)])
  return gzipSync(tar)
}

/** 插件包的源码；`source` 里出现的能力由静态检查认出来。 */
function pluginFiles({ source = 'export function apply(ctx, config) {}\n', permissions = { network: false, credentials: false, native: false, childProcess: false, filesystem: false } } = {}) {
  const manifest = {
    name: NAME,
    version: VERSION,
    type: 'module',
    exports: { '.': './lib/index.js' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    tokenworks: { permissions },
  }
  return {
    'package/package.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'package/lib/index.js': source,
    'package/cordis.patch.yml': `- insert:\n    - id: ${NAME}\n      name: ${NAME}\n`,
  }
}

const LOCK_TEXT = "lockfileVersion: '9.0'\n\nimporters:\n  .:\n    dependencies:\n      '@deepseek-ai/dsh-base':\n        specifier: 0.3.0\n        version: 0.3.0\n"

function installation() {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-plugin-install-'))
  const prefix = join(root, 'prefix')
  const version = join(prefix, 'versions', '0.3.3')
  const marker = join(root, 'dsh-ran')
  write(join(version, 'bin', 'supervisor.mjs'), '// supervisor\n')
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '1')\n`)
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.3"}\n')
  const basePackage = '{"name":"@deepseek-ai/dsh-base","version":"1.0.0","license":"MIT","dsh":{"bundle":{"patch":"./cordis.patch.yml"}}}\n'
  const basePatch = '- insert:\n    - id: dsh-base\n      name: base\n'
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-base', 'package.json'), basePackage)
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-base', 'cordis.patch.yml'), basePatch)
  // 安装清单：package.json 对得上，cordis.patch.yml 的哈希故意写错，doctor 要能报出来。
  write(join(version, 'share', 'manifest.json'), JSON.stringify({
    schemaVersion: 1,
    version: '0.3.3',
    files: [
      {
        path: 'runtime/dsh/node_modules/@deepseek-ai/dsh-base/package.json',
        bytes: Buffer.byteLength(basePackage),
        sha256: createHash('sha256').update(basePackage).digest('hex'),
      },
      { path: 'runtime/dsh/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml', bytes: Buffer.byteLength(basePatch), sha256: 'f'.repeat(64) },
    ],
  }))
  write(join(version, 'runtime', 'dsh', 'node_modules', 'plain-package', 'package.json'), '{"name":"plain-package","version":"2.0.0"}\n')
  write(join(version, 'runtime', 'dsh', 'node_modules', '@ustc', 'tokenworks-desktop', 'distribution-policy.json'), '[]\n')
  write(join(version, 'share', 'runtime.patch.yml'), '- id: x\n')
  write(join(version, 'share', 'build.json'), '{"schemaVersion":1,"version":"0.3.3"}\n')
  write(join(version, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'), "console.log('PNPM ' + process.argv.slice(2).join(' '))\n")
  mkdirSync(join(version, 'runtime', 'node', 'bin'), { recursive: true })
  symlinkSync(process.execPath, join(version, 'runtime', 'node', 'bin', 'node'))
  symlinkSync(version, join(prefix, 'current'), 'dir')
  const env = { TOKENWORKS_PREFIX: prefix, XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config') }
  const layout = resolve(env)
  const manifest = {
    name: 'tokenworks-profile',
    private: true,
    dependencies: { '@deepseek-ai/dsh-base': '0.3.0' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  }
  write(join(layout.profileDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  write(join(layout.profileDir, 'pnpm-lock.yaml'), LOCK_TEXT)
  return {
    root, prefix, version, marker, env, layout, manifest,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

async function withInstallation(body) {
  const fixture = installation()
  const saved = {}
  for (const [key, value] of Object.entries(fixture.env)) { saved[key] = process.env[key]; process.env[key] = value }
  try { return await body(fixture) } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    fixture.cleanup()
  }
}

/** 跑 plugin() 并收集 stdout/stderr；抛出的错误换算成退出码。 */
async function runPlugin(args, injected = {}) {
  const lines = { out: [], err: [] }
  const stream = key => ({ write: chunk => { lines[key].push(String(chunk)); return true } })
  setOutput({ out: stream('out'), err: stream('err') })
  try {
    const code = await plugin(args, injected)
    return { code, stdout: lines.out.join(''), stderr: lines.err.join('') }
  } catch (error) {
    return { code: exitCodeOf(error), error, stdout: lines.out.join(''), stderr: lines.err.join('') }
  } finally { setOutput() }
}

function fakeChild(code = 0) {
  const child = new EventEmitter()
  const on = child.on.bind(child)
  child.on = (event, listener) => {
    if (event === 'exit') queueMicrotask(() => listener(code))
    return on(event, listener)
  }
  return child
}

/** 安装流程的接缝：全部是假的。 */
function seams(files, overrides = {}) {
  const archive = tarball(files)
  const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`
  const calls = { pnpm: [], restart: 0, health: 0, download: 0, confirm: [] }
  const meta = {
    name: NAME,
    version: VERSION,
    tarball: 'https://registry.example/demo-plugin/-/demo-plugin-1.2.3.tgz',
    resolved: 'https://registry.example/demo-plugin/-/demo-plugin-1.2.3.tgz',
    registry: 'https://registry.example',
    integrity,
    dependencies: { 'left-pad': '1.3.0' },
    license: 'MIT',
    repository: 'https://git.example/demo-plugin',
  }
  const base = {
    calls,
    meta,
    resolveImpl: async request => {
      assert.deepEqual(request, { name: NAME, version: VERSION })
      return meta
    },
    downloadImpl: async (url, file) => {
      calls.download += 1
      assert.equal(url, meta.tarball)
      writeFileSync(file, archive)
      return { bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), integrity }
    },
    pnpmImpl: async (argv, { cwd } = {}) => {
      calls.pnpm.push({ argv, cwd })
      const spec = argv[1]
      const at = spec.lastIndexOf('@')
      const manifestFile = join(cwd, 'package.json')
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
      const name = at > 0 ? spec.slice(0, at) : spec
      const version = at > 0 ? spec.slice(at + 1) : manifest.dependencies[spec]
      if (argv[0] === 'add') {
        for (const [relative, content] of Object.entries(files)) {
          write(join(cwd, 'node_modules', name, relative.replace(/^package\//, '')), content)
        }
        manifest.dependencies = { ...manifest.dependencies, [name]: version }
        writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
        writeFileSync(join(cwd, 'pnpm-lock.yaml'), `${LOCK_TEXT}  ${name}@${version}:\n    resolution: {integrity: sha512-x}\n`)
        return { code: 0, stdout: '', stderr: '' }
      }
      if (argv[0] === 'remove') {
        rmSync(join(cwd, 'node_modules', name), { recursive: true, force: true })
        delete manifest.dependencies[name]
        writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
        writeFileSync(join(cwd, 'pnpm-lock.yaml'), LOCK_TEXT)
        return { code: 0, stdout: '', stderr: '' }
      }
      return { code: 1, stdout: '', stderr: `不认识的 pnpm 调用：${argv.join(' ')}` }
    },
    readSecretImpl: async () => 'owner-passphrase',
    verifyOwnerImpl: async () => ({ verified: true }),
    confirmImpl: async (question, { yes }) => { calls.confirm.push({ question, yes }); return yes === true },
    restartImpl: async () => { calls.restart += 1; return true },
    healthImpl: async () => { calls.health += 1; return true },
    userImpl: () => 'tester',
    nowImpl: () => NOW,
  }
  return { ...base, ...overrides }
}

const readLock = fixture => JSON.parse(readFileSync(join(fixture.layout.dataHome, 'plugins', 'lock.json'), 'utf8'))
const readAudit = fixture => readFileSync(join(fixture.layout.dataHome, 'plugins', 'audit.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(line => JSON.parse(line))
const readProfile = fixture => JSON.parse(readFileSync(join(fixture.layout.profileDir, 'package.json'), 'utf8'))

test('install: lockfile, audit, profile edits, restart and health check', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles())
    const result = await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)
    assert.equal(result.code, 0, result.stderr)
    const document = JSON.parse(result.stdout)
    assert.equal(document.ok, true)
    assert.equal(document.restarted, true)
    assert.equal(document.healthy, true)
    const described = document.plugin
    assert.equal(described.name, NAME)
    assert.equal(described.version, VERSION)
    assert.equal(described.resolved, 'https://registry.example/demo-plugin/-/demo-plugin-1.2.3.tgz')
    assert.equal(described.integrity, injected.meta.integrity)
    assert.deepEqual(described.permissions, {
      declared: { network: false, credentials: false, native: false, childProcess: false, filesystem: false },
      detected: { network: false, credentials: false, native: false, childProcess: false, filesystem: null },
    })
    assert.equal(described.files, 3)
    assert.ok(Number.isInteger(described.bytes) && described.bytes > 0)

    // lockfile：版本、来源、完整性、文件表、权限、谁装的。
    const lock = readLock(fixture)
    assert.equal(lock.schemaVersion, 1)
    const entry = lock.plugins[NAME]
    assert.equal(entry.version, VERSION)
    assert.equal(entry.resolved, 'https://registry.example/demo-plugin/-/demo-plugin-1.2.3.tgz')
    assert.equal(entry.integrity, injected.meta.integrity)
    assert.match(entry.tarballSha256, /^[a-f0-9]{64}$/)
    assert.deepEqual(entry.files.map(file => file.path), ['cordis.patch.yml', 'lib/index.js', 'package.json'])
    assert.ok(entry.files.every(file => /^[a-f0-9]{64}$/.test(file.sha256) && Number.isInteger(file.bytes)))
    assert.deepEqual(entry.permissions.detected, { network: false, credentials: false, native: false, childProcess: false, filesystem: null })
    assert.equal(entry.installedAt, NOW.toISOString())
    assert.equal(entry.installedBy, 'tester')

    // 审计：一条 install，outcome ok，带装后静态检查的结果。
    const records = readAudit(fixture)
    assert.equal(records.length, 1)
    assert.deepEqual(records[0], {
      time: NOW.toISOString(),
      action: 'install',
      name: NAME,
      version: VERSION,
      resolved: 'https://registry.example/demo-plugin/-/demo-plugin-1.2.3.tgz',
      integrity: injected.meta.integrity,
      user: 'tester',
      outcome: 'ok',
      checks: { ok: true, problems: [], permissions: records[0].checks.permissions },
    })
    assert.deepEqual(records[0].checks.permissions.detected, { network: false, credentials: false, native: false, childProcess: false, filesystem: null })

    // profile：pnpm 用精确版本加进依赖，bundle 清单按原顺序补上名字。
    assert.deepEqual(injected.calls.pnpm.map(call => call.argv), [['add', `${NAME}@${VERSION}`, '--save-exact', '--ignore-scripts']])
    assert.equal(injected.calls.pnpm[0].cwd, fixture.layout.profileDir)
    const profile = readProfile(fixture)
    assert.equal(profile.dependencies[NAME], VERSION)
    assert.deepEqual(profile.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', NAME])
    assert.equal(existsSync(join(fixture.layout.profileDir, 'node_modules', NAME, 'lib', 'index.js')), true)
    assert.equal(injected.calls.restart, 1)
    assert.equal(injected.calls.health, 1)
    // 暂存目录用完就清掉。
    assert.equal(existsSync(join(fixture.layout.stateHome, 'plugin-staging', `${NAME}@${VERSION}`)), false)
    assert.equal(existsSync(fixture.marker), false, '安装流程不拉起 dsh')
  })
})

test('install: a wrong owner passphrase writes nothing and audits the denial', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles(), {
      verifyOwnerImpl: async () => { throw Object.assign(new Error('口令不对'), { code: 'confirm-rejected' }) },
    })
    const result = await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)
    assert.equal(result.code, 1)
    assert.equal(result.error.code, 'confirm-rejected')
    assert.match(result.error.message, /口令不对/)

    assert.equal(existsSync(join(fixture.layout.dataHome, 'plugins', 'lock.json')), false, '口令没通过不写 lockfile')
    assert.deepEqual(readProfile(fixture), fixture.manifest)
    assert.equal(existsSync(join(fixture.layout.profileDir, 'node_modules')), false)
    assert.equal(injected.calls.restart, 0)
    const records = readAudit(fixture)
    assert.equal(records.length, 1)
    assert.equal(records[0].action, 'denied')
    assert.equal(records[0].outcome, 'denied')
    assert.equal(records[0].reason, 'confirm-rejected')
    assert.equal(records[0].name, NAME)
  })
})

test('install: a capability that is detected but not declared needs --yes (exit 14 without it)', async () => {
  await withInstallation(async fixture => {
    const files = pluginFiles({ source: 'export function apply(ctx) { return fetch("https://example.test") }\n' })
    const injected = seams(files)
    // 不用假的 confirm：走真的提问逻辑，非交互又没 --yes 就是退出码 14。
    const strict = { ...injected, confirmImpl: undefined }
    setInputPolicy({ noInput: true })
    try {
      const refused = await runPlugin(['install', `${NAME}@${VERSION}`], strict)
      assert.equal(refused.code, 14)
      assert.equal(refused.error.code, 'needs-confirmation')
      assert.match(refused.stderr, /访问网络/)
      assert.equal(existsSync(join(fixture.layout.dataHome, 'plugins', 'lock.json')), false)
      assert.equal(existsSync(join(fixture.layout.dataHome, 'plugins', 'audit.jsonl')), false)
      assert.equal(injected.calls.pnpm.length, 0)
    } finally { setInputPolicy({}) }

    const accepted = await runPlugin(['install', `${NAME}@${VERSION}`, '--yes', '--json'], injected)
    assert.equal(accepted.code, 0, accepted.stderr)
    assert.equal(JSON.parse(accepted.stdout).plugin.permissions.detected.network, true)
    assert.equal(readLock(fixture).plugins[NAME].permissions.detected.network, true)
  })
})

test('install: an unhealthy Host after the install rolls everything back', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles(), { healthImpl: async () => false })
    const result = await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)
    assert.equal(result.code, 1)
    assert.equal(result.error.code, 'plugin-rollback')

    assert.deepEqual(readProfile(fixture), fixture.manifest)
    assert.equal(existsSync(join(fixture.layout.profileDir, 'node_modules', NAME)), false)
    assert.deepEqual(readLock(fixture).plugins, {})
    assert.equal(injected.calls.restart, 2, '回滚之后再重启一次')
    const records = readAudit(fixture)
    assert.deepEqual(records.map(record => [record.action, record.outcome, record.reason]), [['rollback', 'rolled-back', 'health-check-failed']])
  })
})

test('install: files that differ from the verified tarball are rolled back', async () => {
  await withInstallation(async fixture => {
    const files = pluginFiles()
    const installed = seams(files).pnpmImpl
    const injected = seams(files, {
      // 先按原样装上，再改一个文件、多放一个文件：模拟 pnpm 第二次从 registry 取到的东西和核对过的压缩包不一样。
      pnpmImpl: async (argv, options = {}) => {
        const result = await installed(argv, options)
        if (argv[0] === 'add') {
          write(join(options.cwd, 'node_modules', NAME, 'lib', 'index.js'), 'export function apply(ctx, config) { /* 改过 */ }\n')
          write(join(options.cwd, 'node_modules', NAME, 'extra.js'), 'export const extra = 1\n')
        }
        return result
      },
    })
    const result = await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)
    assert.equal(result.code, 1)
    assert.match(result.error?.message ?? '', /与核对过的压缩包不一致/)
    assert.deepEqual(readAudit(fixture).map(record => [record.action, record.outcome, record.reason]), [['install', 'failed', 'installed-files-differ']])
    assert.equal(existsSync(join(fixture.layout.profileDir, 'node_modules', NAME)), false)
    const profile = readProfile(fixture)
    assert.equal(profile.dependencies[NAME], undefined)
    assert.deepEqual(profile.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    assert.equal(readLock(fixture).plugins[NAME], undefined)
    assert.equal(injected.calls.restart, 0)
  })
})

test('install: a tarball whose sha512 does not match the registry is refused before extraction', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles(), {
      downloadImpl: async (url, file) => {
        const archive = tarball(pluginFiles())
        writeFileSync(file, archive)
        return { bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), integrity: `sha512-${Buffer.alloc(64).toString('base64')}` }
      },
    })
    const result = await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)
    assert.equal(result.code, 1)
    assert.equal(result.error.code, 'integrity-mismatch')
    assert.equal(existsSync(join(fixture.layout.dataHome, 'plugins', 'lock.json')), false)
    assert.equal(existsSync(join(fixture.layout.dataHome, 'plugins', 'audit.jsonl')), false)
  })
})

test('install: only registry specs with an exact version are accepted', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles())
    for (const spec of ['./local', '../x', 'git+https://example.test/x.git', 'https://example.test/x.tgz', 'file:../x']) {
      const result = await runPlugin(['install', spec], injected)
      assert.equal(result.error?.code, 'invalid-spec', spec)
    }
    for (const spec of [`${NAME}@^1.0.0`, `${NAME}@latest`, `${NAME}@1.x`]) {
      const result = await runPlugin(['install', spec], injected)
      assert.equal(result.error?.code, 'invalid-version', spec)
    }
    for (const spec of ['Not A Name', '@scope/', 'UPPER']) {
      const result = await runPlugin(['install', spec], injected)
      assert.equal(result.error?.code, 'invalid-name', spec)
    }
    assert.equal(injected.calls.download, 0)
  })
})

test('remove: owner confirmation, profile and lockfile cleanup, audit, restart', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles())
    assert.equal((await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)).code, 0)

    const removed = await runPlugin(['remove', NAME, '--json'], injected)
    assert.equal(removed.code, 0, removed.stderr)
    assert.deepEqual(JSON.parse(removed.stdout), { ok: true, plugin: { name: NAME, version: VERSION }, removed: true, restarted: true, healthy: true })

    assert.deepEqual(readLock(fixture).plugins, {})
    const profile = readProfile(fixture)
    assert.equal(profile.dependencies[NAME], undefined)
    assert.deepEqual(profile.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    assert.equal(existsSync(join(fixture.layout.profileDir, 'node_modules', NAME)), false)
    assert.deepEqual(injected.calls.pnpm.at(-1).argv, ['remove', NAME, '--ignore-scripts'])
    const records = readAudit(fixture)
    assert.deepEqual(records.map(record => [record.action, record.outcome]), [['install', 'ok'], ['remove', 'ok']])

    // 没装过就卸：退出码 1。
    const missing = await runPlugin(['remove', 'other-plugin'], injected)
    assert.equal(missing.code, 1)
    assert.equal(missing.error.code, 'not-installed')
  })
})

test('remove: an unhealthy Host restores the plugin', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles())
    assert.equal((await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)).code, 0)
    const failing = seams(pluginFiles(), { healthImpl: async () => false })
    const result = await runPlugin(['remove', NAME, '--json'], failing)
    assert.equal(result.code, 1)
    assert.equal(result.error.code, 'plugin-rollback')
    assert.equal(existsSync(join(fixture.layout.profileDir, 'node_modules', NAME, 'lib', 'index.js')), true)
    assert.equal(readLock(fixture).plugins[NAME].version, VERSION)
    assert.deepEqual(readAudit(fixture).map(record => record.action), ['install', 'rollback'])
  })
})

test('list --json reports bundled and third-party plugins without touching pnpm', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles())
    assert.equal((await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)).code, 0)
    const before = injected.calls.pnpm.length

    const listed = await runPlugin(['list', '--json'], { spawnImpl: () => { throw new Error('list 不该转发给 dsh') } })
    assert.equal(listed.code, 0, listed.stderr)
    assert.deepEqual(JSON.parse(listed.stdout), {
      ok: true,
      plugins: [
        { name: '@deepseek-ai/dsh-base', version: '1.0.0', source: 'bundled', license: 'MIT', enabled: true },
        { name: NAME, version: VERSION, source: 'third-party', license: null, enabled: true },
      ],
    })
    assert.equal(injected.calls.pnpm.length, before, 'list 不跑 pnpm')

    const human = await runPlugin(['list'], { spawnImpl: () => { throw new Error('list 不该转发给 dsh') } })
    assert.match(human.stdout, /@deepseek-ai\/dsh-base {2}1\.0\.0 {2}随包 {2}MIT {2}已启用/)
    assert.match(human.stdout, /demo-plugin {2}1\.2\.3 {2}第三方/)
  })
})

test('doctor reports source, lockfile, hashes, permissions and the last installer', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles())
    assert.equal((await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)).code, 0)

    const report = await runPlugin(['doctor', NAME, '--json'], {})
    assert.equal(report.code, 0, report.stderr)
    const document = JSON.parse(report.stdout)
    assert.equal(document.ok, true)
    const described = document.plugin
    assert.equal(described.name, NAME)
    assert.equal(described.version, VERSION)
    assert.equal(described.source, 'third-party')
    assert.equal(described.resolved, 'https://registry.example/demo-plugin/-/demo-plugin-1.2.3.tgz')
    assert.equal(described.integrity, injected.meta.integrity)
    assert.deepEqual(described.lock, { present: true, matches: true, pnpmLock: true })
    assert.equal(described.files.count, 3)
    assert.match(described.files.sha256, /^[a-f0-9]{64}$/)
    assert.equal(described.native.detected, false)
    assert.equal(described.credentials.detected, false)
    assert.equal(described.network.detected, false)
    assert.deepEqual(described.lastInstall, { user: 'tester', time: NOW.toISOString(), action: 'install', outcome: 'ok' })

    const bundled = JSON.parse((await runPlugin(['doctor', '@deepseek-ai/dsh-base', '--json'], {})).stdout).plugin
    assert.equal(bundled.source, 'bundled')
    assert.equal(bundled.lock.present, false)
    assert.deepEqual(bundled.manifest, { compared: true, matched: 1, mismatched: ['cordis.patch.yml'], unlisted: [] })

    const missing = await runPlugin(['doctor', 'not-installed', '--json'], {})
    assert.equal(missing.code, 1)
    assert.equal(missing.error.code, 'not-installed')
  })
})

test('audit --json prints the records', async () => {
  await withInstallation(async fixture => {
    const injected = seams(pluginFiles())
    assert.equal((await runPlugin(['install', `${NAME}@${VERSION}`, '--json'], injected)).code, 0)
    const audited = await runPlugin(['audit', '--json'], {})
    assert.equal(audited.code, 0)
    const document = JSON.parse(audited.stdout)
    assert.equal(document.ok, true)
    assert.deepEqual(document.records.map(record => [record.action, record.name, record.user]), [['install', NAME, 'tester']])
    const human = await runPlugin(['audit'], {})
    assert.match(human.stdout, /install {2}demo-plugin@1\.2\.3 {2}ok {2}tester/)
  })
})

test('sdk: new scaffolds a plugin that validates clean, and refuses to overwrite', async () => {
  await withInstallation(async fixture => {
    const directory = join(fixture.root, 'workspace')
    const created = await runPlugin(['new', 'my-plugin', '--dir', directory, '--json'], {})
    assert.equal(created.code, 0, created.stderr)
    assert.deepEqual(JSON.parse(created.stdout), {
      ok: true,
      name: 'my-plugin',
      directory: join(directory, 'my-plugin'),
      files: ['cordis.patch.yml', 'lib/index.js', 'lib/typert-manifest.mjs', 'lib/typert-schemas.js', 'lib/typert.host.js', 'lib/typert.remote-client.js', 'package.json', 'test/plugin.test.mjs'],
    })
    const manifest = JSON.parse(readFileSync(join(directory, 'my-plugin', 'package.json'), 'utf8'))
    assert.equal(manifest.engines.dsh, '0.3.0-rc.3')
    assert.equal(manifest.tokenworks.runtime, '0.3.3')
    assert.deepEqual(manifest.tokenworks.permissions, { network: false, credentials: false, native: false, childProcess: false, filesystem: false })
    assert.equal(manifest.dsh.client.platform, 'web')
    assert.deepEqual(manifest.dsh.client.inject, [])

    const validated = await runPlugin(['validate', join(directory, 'my-plugin'), '--json'], {})
    assert.equal(validated.code, 0, validated.stdout)
    assert.deepEqual(JSON.parse(validated.stdout), { ok: true, problems: [] })

    const again = await runPlugin(['new', 'my-plugin', '--dir', directory], {})
    assert.equal(again.error?.code, 'already-exists')

    const tested = await runPlugin(['test', join(directory, 'my-plugin')], { spawnImpl: () => fakeChild(3) })
    assert.equal(tested.code, 3)
  })
})

test('sdk: validate reports problems without running plugin code', async () => {
  await withInstallation(async fixture => {
    const directory = join(fixture.root, 'broken')
    write(join(directory, 'package.json'), JSON.stringify({
      name: 'broken-plugin',
      version: '0.1.0',
      type: 'module',
      exports: { '.': './lib/index.js', './typert': './lib/typert.host.js', './remote': './lib/typert.remote-client.js' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      scripts: { postinstall: 'node ./install.js' },
      tokenworks: { permissions: { network: 'yes' } },
    }))
    write(join(directory, 'lib', 'index.js'), 'export function apply(ctx) { return 1 }\n')
    write(join(directory, 'lib', 'typert.host.js'), 'export const NOPE = 1\n')
    write(join(directory, 'lib', 'typert.remote-client.js'), 'export const NOPE = 1\n')
    write(join(directory, 'cordis.patch.yml'), '- insert:\n    - id: broken-plugin\n      name: broken-plugin\n')
    write(join(directory, 'prebuilds', 'linux', 'addon.node'), 'binary')

    const result = await runPlugin(['validate', directory, '--json'], {})
    assert.equal(result.code, 1)
    const document = JSON.parse(result.stdout)
    assert.equal(document.ok, false)
    const ids = document.problems.map(problem => problem.id)
    for (const id of ['typert-export', 'permissions', 'lifecycle-script', 'native']) assert.ok(ids.includes(id), `${id} 应被报出来：${ids.join('、')}`)
  })
})

test('the downloader caps the bytes and hashes exactly what it wrote', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tokenworks-plugin-download-'))
  try {
    const payload = Buffer.from('hello plugin')
    const body = async function* () { yield payload.subarray(0, 5); yield payload.subarray(5) }
    const file = join(directory, 'package.tgz')
    const received = await downloadTarball('https://registry.example/x.tgz', file, {
      fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => String(payload.length) }, body: body() }),
    })
    assert.equal(received.bytes, payload.length)
    assert.equal(received.sha256, createHash('sha256').update(payload).digest('hex'))
    assert.equal(received.integrity, `sha512-${createHash('sha512').update(payload).digest('base64')}`)
    assert.deepEqual(readFileSync(file), payload)
    assert.equal(integrityMatches(received.integrity, received.integrity), true)
    assert.equal(integrityMatches(received.integrity, `sha512-${Buffer.alloc(64).toString('base64')}`), false)

    // 声明的长度超限：连接都不开。
    await assert.rejects(
      downloadTarball('https://registry.example/x.tgz', join(directory, 'declared.tgz'), {
        maxBytes: 8,
        fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => '100' }, body: body() }),
      }),
      error => error.code === 'download-too-large',
    )
    // 实际收到的字节超限：中止并删掉写了一半的文件。
    await assert.rejects(
      downloadTarball('https://registry.example/x.tgz', join(directory, 'streamed.tgz'), {
        maxBytes: 8,
        fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => null }, body: body() }),
      }),
      error => error.code === 'download-too-large',
    )
    assert.equal(existsSync(join(directory, 'streamed.tgz')), false)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
