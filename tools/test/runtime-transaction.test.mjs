// 升级事务与数据迁移（§8）：签名清单 → 下载上限 → 安全解包 → 清单核对 → 切换 → 健康检查 → 提交或回退，
// 以及 journal、屏蔽表、rollback 命令与四个数据迁移。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { extractArchive } from '../../edition/runtime/cli/lib/archive.mjs'
import { exitCodeOf } from '../../edition/runtime/cli/lib/errors.mjs'
import { setOutput } from '../../edition/runtime/cli/lib/output.mjs'
import { assertDataCompatible, readMigrationJournal, restoreMigrations, runMigrations } from '../../edition/runtime/cli/lib/migrations.mjs'
import { ownerConfirmFile } from '../../edition/runtime/cli/lib/owner-passphrase.mjs'
import { PROFILE_BUNDLES, resolve } from '../../edition/runtime/cli/lib/paths.mjs'
import { identityFields, pidIdentity } from '../../edition/runtime/cli/lib/pid-identity.mjs'
import { profileManifestFile } from '../../edition/runtime/cli/lib/profile.mjs'
import { writeState } from '../../edition/runtime/cli/lib/state.mjs'
import { doctor } from '../../edition/runtime/cli/lib/commands/doctor.mjs'
import { rollback } from '../../edition/runtime/cli/lib/commands/rollback.mjs'
import { update } from '../../edition/runtime/cli/lib/commands/update.mjs'

const temp = prefix => mkdtempSync(join(tmpdir(), prefix))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const BASE = 'https://tokenworks.ustc.edu.cn/runtime'

/** 写文件；给了 mode 就再显式 chmod 一次（不受 umask 影响）。 */
const write = (file, content, mode) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content)
  if (mode !== undefined) chmodSync(file, mode)
}

/** 打一个真的 .tar.zst 包：固定的几样文件加上包内清单；tamper 在清单算完之后再改树。 */
function packageArchive(root, version, files = {}, tamper) {
  const tree = join(root, `package-${version}`)
  const listed = []
  const add = (path, content) => { write(join(tree, path), content); listed.push(path) }
  add('bin/tokenworks.mjs', `// ${version}\n`)
  add('lib/tokenworks/cli.mjs', `// ${version} lib\n`)
  add('share/build.json', JSON.stringify({ schemaVersion: 1, version }))
  for (const [path, content] of Object.entries(files)) add(path, content)
  write(join(tree, 'share', 'manifest.json'), JSON.stringify({
    schemaVersion: 1, version, target: 'linux-x64',
    files: listed.sort().map(path => ({ path, bytes: statSync(join(tree, path)).size, sha256: sha256(readFileSync(join(tree, path))) })),
  }))
  if (tamper !== undefined) tamper(tree)
  const archive = join(root, `tokenworks-runtime-${version}-linux-x64.tar.zst`)
  const made = spawnSync('tar', ['--zstd', '-cf', archive, '-C', tree, '.'], { encoding: 'utf8' })
  if (made.status !== 0) throw new Error(`打包失败（需要支持 --zstd 的 tar）：${made.stderr}`)
  return { fileName: archive.split(sep).at(-1), bytes: readFileSync(archive) }
}

/** 一份装着 0.3.3 的假安装，加上一份签过名的 0.3.4 渠道清单。 */
function installation({ version = '0.3.4', files, tamper, artifact } = {}) {
  const root = temp('tokenworks-transaction-')
  const prefix = join(root, 'prefix')
  const installed = join(prefix, 'versions', '0.3.3')
  write(join(installed, 'bin', 'tokenworks.mjs'), '// installed\n')
  write(join(installed, 'share', 'build.json'), JSON.stringify({ schemaVersion: 1, version: '0.3.3' }))
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  write(join(installed, 'share', 'runtime-updates.json'), JSON.stringify({
    schemaVersion: 1, baseURL: BASE, distribution: 'tokenworks-runtime', channel: 'stable',
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
  }))
  symlinkSync(installed, join(prefix, 'current'), 'dir')
  mkdirSync(join(prefix, 'versions', '0.2.9'), { recursive: true })
  const built = artifact ?? packageArchive(root, version, files, tamper)
  const manifest = {
    schemaVersion: 1, distribution: 'tokenworks-runtime', channel: 'stable', target: 'runtime-linux-x64', version,
    publishedAt: '2026-12-18T00:00:00Z', expiresAt: '2027-03-18T00:00:00Z',
    artifacts: [{ flavor: 'tarball', shell: 'runtime', fileName: built.fileName, bytes: built.bytes.length, sha256: sha256(built.bytes), url: `${BASE}/stable/${version}/${built.fileName}` }],
  }
  const body = Buffer.from(JSON.stringify(manifest))
  const signature = key => Buffer.from(`${sign(null, body, key).toString('base64')}\n`)
  const fetched = []
  const fetchImpl = async (url, { bytes = built.bytes, key = privateKey, headers, stream } = {}) => {
    fetched.push(String(url))
    if (String(url).endsWith('.json')) return new Response(body, { status: 200 })
    if (String(url).endsWith('.json.sig')) return new Response(signature(key), { status: 200 })
    return new Response(stream ?? bytes, { status: 200, headers })
  }
  const calls = []
  const run = (entry, args) => { calls.push([entry, ...args]); return Promise.resolve(0) }
  const env = { TOKENWORKS_PREFIX: prefix, XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config') }
  const stateHome = join(env.XDG_STATE_HOME, 'tokenworks-runtime')
  const relativeCalls = () => calls.map(([entry, ...args]) => [entry.replace(prefix, '<prefix>'), ...args])
  return {
    root, prefix, installed, version, built, fetched, fetchImpl, run, calls, relativeCalls, env, stateHome,
    layout: resolve(env), free: async () => 64 * 1024 ** 3,
    current: () => realpathSync(join(prefix, 'current')),
    versions: () => readdirSync(join(prefix, 'versions')).sort(),
    journal: async () => JSON.parse(readFileSync(join(stateHome, 'update-journal.json'), 'utf8')),
    updateState: async () => JSON.parse(readFileSync(join(stateHome, 'update.json'), 'utf8')),
  }
}

async function withInstallation(options, body) {
  const fixture = installation(options)
  const saved = {}
  for (const [key, value] of Object.entries(fixture.env)) { saved[key] = process.env[key]; process.env[key] = value }
  try { return await body(fixture) } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    rmSync(fixture.root, { recursive: true, force: true })
  }
}

/** 跑命令并收集 stdout/stderr。 */
async function capture(body) {
  const lines = { out: [], err: [] }
  const stream = key => ({ write: chunk => { lines[key].push(String(chunk)); return true } })
  setOutput({ out: stream('out'), err: stream('err') })
  try {
    return { code: await body(), stdout: lines.out.join(''), stderr: lines.err.join('') }
  } catch (error) {
    // 命令失败时抛带 code 的错误；这里按入口（cli.mjs）的方式呈现：一行说明，退出码按错误码映射。
    return { code: exitCodeOf(error), error, stdout: lines.out.join(''), stderr: `${lines.err.join('')}tokenworks: ${error?.message ?? error}\n` }
  } finally {
    setOutput()
  }
}

// —— 升级事务 ——

test('a signed release is downloaded, unpacked, switched atomically, health-checked and pruned to two versions', async () => {
  await withInstallation({}, async fixture => {
    const result = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free }))
    assert.equal(result.code, 0, result.stderr)
    assert.equal(fixture.current(), join(fixture.prefix, 'versions', '0.3.4'))
    assert.deepEqual(fixture.versions(), ['0.3.3', '0.3.4'], '只保留当前版本和升级前的那一版，没有临时目录')
    assert.deepEqual(await fixture.updateState(), { highestVersion: '0.3.4', blocked: [] })
    const journal = await fixture.journal()
    assert.equal(journal.phase, 'committed')
    assert.equal(journal.previousRunning, false)
    assert.equal(journal.oldVersion, '0.3.3')
    assert.equal(journal.newVersion, '0.3.4')
    // 更新前是停着的：健康检查起过一遍，再停回去。
    assert.deepEqual(fixture.relativeCalls(), [
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'start'],
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'status'],
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'stop'],
    ])
    assert.equal(fixture.fetched.includes(`${BASE}/stable/0.3.4/${fixture.built.fileName}`), true)
    assert.match(result.stdout, /已按包内清单核对 3 个文件/)
  })
})

test('a running instance is restarted with the parameters it was started with', async () => {
  await withInstallation({}, async fixture => {
    await writeState(fixture.layout, {
      ...identityFields(pidIdentity(process.pid)), hostPid: process.pid, baseURL: 'http://127.0.0.1:4567/',
      launchURL: 'http://127.0.0.1:4567/?token=t', phase: 'ready', version: '0.3.3', dshVersion: '0.3.0-rc.3',
      options: { safe: true, remotePassphraseFile: '/run/tokenworks/passphrase' }, startedAt: new Date().toISOString(), exitCode: null,
    })
    assert.equal(await update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free }), 0)
    assert.equal((await fixture.journal()).previousRunning, true)
    assert.deepEqual(fixture.relativeCalls(), [
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'restart', '--port', '4567', '--host', '127.0.0.1', '--safe', '--remote-passphrase-file', '/run/tokenworks/passphrase'],
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'status'],
    ])
  })
})

test('a new version that cannot run where the previous one can is rolled back, removed and blocked', async () => {
  await withInstallation({}, async fixture => {
    const run = (entry, args) => { fixture.calls.push([entry, ...args]); return Promise.resolve(entry.includes('0.3.4') && args[0] === 'start' ? 1 : 0) }
    const result = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run, freeImpl: fixture.free }))
    assert.equal(result.code, 1)
    assert.equal(fixture.current(), fixture.installed)
    assert.equal(existsSync(join(fixture.prefix, 'versions', '0.3.4')), false, '失败的 target 要清掉')
    const journal = await fixture.journal()
    assert.equal(journal.phase, 'rolled-back')
    assert.equal(journal.failure.classification, 'package')
    assert.equal(journal.rollback.restoredVersion, '0.3.3')
    assert.deepEqual((await fixture.updateState()).blocked.map(entry => entry.version), ['0.3.4'])
    assert.deepEqual(fixture.relativeCalls(), [
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'start'],
      ['<prefix>/versions/0.3.3/bin/tokenworks.mjs', 'start'],
      ['<prefix>/versions/0.3.3/bin/tokenworks.mjs', 'status'],
      ['<prefix>/versions/0.3.3/bin/tokenworks.mjs', 'stop'],
    ])
    assert.match(result.stderr, /已切回 0\.3\.3.*屏蔽了 0\.3\.4/)
  })
})

test('when neither version can run, the new one is kept, not blocked, and the journal blames the environment', async () => {
  await withInstallation({}, async fixture => {
    const run = (entry, args) => { fixture.calls.push([entry, ...args]); return Promise.resolve(args[0] === 'start' ? 1 : 0) }
    const result = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run, freeImpl: fixture.free }))
    assert.equal(result.code, 13, '环境不满足：两版都起不来')
    assert.equal(fixture.current(), join(fixture.prefix, 'versions', '0.3.4'))
    assert.equal(existsSync(join(fixture.stateHome, 'update.json')), false, '没有屏蔽任何版本')
    const journal = await fixture.journal()
    assert.equal(journal.phase, 'health-check')
    assert.equal(journal.failure.classification, 'environment')
    assert.deepEqual(fixture.relativeCalls(), [
      ['<prefix>/versions/0.3.4/bin/tokenworks.mjs', 'start'],
      ['<prefix>/versions/0.3.3/bin/tokenworks.mjs', 'start'],
      ['<prefix>/versions/0.3.3/bin/tokenworks.mjs', 'stop'],
    ])
    assert.match(result.stderr, /已保留 0\.3\.4，没有屏蔽它/)
  })
})

test('each failure leaves the journal at the phase that failed, with only the old version installed', async () => {
  // 下载的内容和清单对不上：停在 downloaded。
  await withInstallation({}, async fixture => {
    const result = await capture(() => update(['--yes'], { fetchImpl: (url, init) => fixture.fetchImpl(url, { ...init, bytes: Buffer.from('swapped') }), run: fixture.run, freeImpl: fixture.free }))
    assert.equal(result.code, 1)
    const journal = await fixture.journal()
    assert.equal(journal.phase, 'downloaded')
    assert.equal(journal.failure.code, 'download-mismatch')
    assert.deepEqual(fixture.versions(), ['0.2.9', '0.3.3'])
    assert.equal(fixture.current(), fixture.installed)
  })
  // 压缩包不是 tar：停在 extracted（下载已经核对过）。
  await withInstallation({ artifact: { fileName: 'tokenworks-runtime-0.3.4-linux-x64.tar.zst', bytes: Buffer.from('this is not a tar archive at all, just some text that is long enough to fill a header block and more') } }, async fixture => {
    const result = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free }))
    assert.equal(result.code, 1)
    const journal = await fixture.journal()
    assert.equal(journal.phase, 'extracted')
    assert.match(journal.failure.code, /^archive-/)
    assert.deepEqual(fixture.versions(), ['0.2.9', '0.3.3'])
  })
  // 包与自己的清单不一致：停在 manifest-verified，版本进屏蔽表，current 没动过。
  await withInstallation({ tamper: tree => writeFileSync(join(tree, 'share', 'build.json'), '{"schemaVersion":1,"version":"9.9.9"}') }, async fixture => {
    const result = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free }))
    assert.equal(result.code, 1)
    const journal = await fixture.journal()
    assert.equal(journal.phase, 'manifest-verified')
    assert.equal(journal.failure.code, 'package-invalid')
    assert.equal(fixture.current(), fixture.installed)
    assert.deepEqual(fixture.versions(), ['0.2.9', '0.3.3'])
    assert.deepEqual((await fixture.updateState()).blocked.map(entry => entry.version), ['0.3.4'])
    assert.deepEqual(fixture.calls, [])
  })
})

test('a manifest signed by another key is refused before anything is downloaded', async () => {
  await withInstallation({}, async fixture => {
    const stranger = generateKeyPairSync('ed25519').privateKey
    const result = await capture(() => update(['--yes'], { fetchImpl: (url, init) => fixture.fetchImpl(url, { ...init, key: stranger }), run: fixture.run, freeImpl: fixture.free }))
    assert.equal(result.code, 12, '更新签名无效')
    assert.equal(fixture.current(), fixture.installed)
    assert.equal(fixture.fetched.some(url => url.endsWith(fixture.built.fileName)), false, '清单验不过签就不下载')
    assert.equal(existsSync(join(fixture.stateHome, 'update-journal.json')), false)
    assert.deepEqual(fixture.calls, [])
  })
})

test('a download larger than the manifest says is cut off, whether declared or streamed', async () => {
  // 服务器声明的长度就超过清单：连接一建立就拒绝。
  await withInstallation({}, async fixture => {
    const result = await capture(() => update(['--yes'], {
      fetchImpl: (url, init) => fixture.fetchImpl(url, { ...init, headers: { 'content-length': String(fixture.built.bytes.length + 1) } }),
      run: fixture.run, freeImpl: fixture.free,
    }))
    assert.equal(result.code, 1)
    assert.equal((await fixture.journal()).failure.code, 'download-too-large')
    assert.deepEqual(fixture.versions(), ['0.2.9', '0.3.3'])
  })
  // 边下边超：流式中止，不等下完。
  await withInstallation({}, async fixture => {
    const extra = Buffer.concat([fixture.built.bytes, Buffer.alloc(64 * 1024, 1)])
    let sent = 0
    const stream = new ReadableStream({
      pull(controller) {
        if (sent >= extra.length) { controller.close(); return }
        controller.enqueue(extra.subarray(sent, sent + 1024))
        sent += 1024
      },
    })
    const result = await capture(() => update(['--yes'], { fetchImpl: (url, init) => fixture.fetchImpl(url, { ...init, stream }), run: fixture.run, freeImpl: fixture.free }))
    assert.equal(result.code, 1)
    assert.equal((await fixture.journal()).failure.code, 'download-too-large')
    assert.equal(fixture.current(), fixture.installed)
    assert.deepEqual(fixture.versions(), ['0.2.9', '0.3.3'], '中止后不留临时目录')
  })
})

test('an update that would not fit on disk is refused before anything is downloaded', async () => {
  await withInstallation({}, async fixture => {
    const result = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: async () => 1024 * 1024 }))
    assert.equal(result.code, 13, '环境不满足')
    assert.equal(fixture.fetched.some(url => url.endsWith(fixture.built.fileName)), false)
    assert.equal(existsSync(join(fixture.stateHome, 'update-journal.json')), false)
    assert.deepEqual(fixture.versions(), ['0.2.9', '0.3.3'])
  })
})

test('a blocked version is refused unless it is allowed explicitly, and a successful upgrade unblocks it', async () => {
  await withInstallation({}, async fixture => {
    write(join(fixture.stateHome, 'update.json'), JSON.stringify({ highestVersion: '0.3.3', blocked: [{ version: '0.3.4', reason: '上次起不来', at: '2026-12-20T00:00:00Z' }] }))
    const refused = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free }))
    assert.equal(refused.code, 3, '状态冲突：版本被屏蔽')
    assert.equal(fixture.fetched.some(url => url.endsWith(fixture.built.fileName)), false)
    assert.equal(fixture.current(), fixture.installed)

    const allowed = await update(['--yes', '--allow-blocked'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free })
    assert.equal(allowed, 0)
    assert.equal(fixture.current(), join(fixture.prefix, 'versions', '0.3.4'))
    assert.deepEqual(await fixture.updateState(), { highestVersion: '0.3.4', blocked: [] })
  })
})

test('an update interrupted after the switch is rolled back before the next one starts', async () => {
  const interrupt = async fixture => {
    // 假装上次升到 0.3.4：current 已经切过去，健康检查没做完就中断了。
    const half = join(fixture.prefix, 'versions', '0.3.4')
    cpSync(fixture.installed, half, { recursive: true })
    write(join(half, 'share', 'build.json'), JSON.stringify({ schemaVersion: 1, version: '0.3.4' }))
    rmSync(join(fixture.prefix, 'current'))
    symlinkSync(half, join(fixture.prefix, 'current'), 'dir')
    write(join(fixture.stateHome, 'update-journal.json'), JSON.stringify({
      schemaVersion: 1, oldVersion: '0.3.3', newVersion: '0.3.4', phase: 'health-check', previousRunning: false,
      runtime: { running: false }, startedAt: '2026-12-20T00:00:00Z', failure: null, rollback: null,
    }))
    return half
  }
  await withInstallation({ version: '0.3.5' }, async fixture => {
    await interrupt(fixture)
    const result = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free }))
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /上次升级到 0\.3\.4 中断，已切回 0\.3\.3/)
    assert.equal(fixture.current(), join(fixture.prefix, 'versions', '0.3.5'))
    assert.deepEqual(fixture.versions(), ['0.3.3', '0.3.5'])
    assert.deepEqual(fixture.relativeCalls().slice(0, 3), [
      ['<prefix>/versions/0.3.3/bin/tokenworks.mjs', 'start'],
      ['<prefix>/versions/0.3.3/bin/tokenworks.mjs', 'status'],
      ['<prefix>/versions/0.3.3/bin/tokenworks.mjs', 'stop'],
    ])
    assert.equal((await fixture.journal()).phase, 'committed')
  })
  // 上一版已经不在了：不再往下走，journal 记 rollback-failed，什么都不下载。
  await withInstallation({ version: '0.3.5' }, async fixture => {
    await interrupt(fixture)
    rmSync(fixture.installed, { recursive: true, force: true })
    const result = await capture(() => update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free }))
    assert.equal(result.code, 1)
    assert.match(result.stderr, /上一版 0\.3\.3 的目录已经不在了/)
    assert.equal((await fixture.journal()).phase, 'rollback-failed')
    assert.equal(fixture.fetched.some(url => url.endsWith(fixture.built.fileName)), false)
    assert.deepEqual(fixture.calls, [])
  })
})

test('rollback switches to the other kept version, restores migrated data and keeps a stopped instance stopped', async () => {
  await withInstallation({}, async fixture => {
    assert.equal(await update(['--yes'], { fetchImpl: fixture.fetchImpl, run: fixture.run, freeImpl: fixture.free }), 0)
    assert.equal(fixture.current(), join(fixture.prefix, 'versions', '0.3.4'))
    // 0.3.4 启动时迁过的数据：配置里的明文口令已经拿掉。
    const before = `${JSON.stringify({ port: 3080, env: { TOKENWORKS_REMOTE_PASSPHRASE: 'plaintext' } }, null, 2)}\n`
    write(fixture.layout.configFile, before)
    assert.deepEqual((await runMigrations(fixture.layout)).applied, ['config', 'profile', 'remote', 'credentials'])
    assert.deepEqual(JSON.parse(readFileSync(fixture.layout.configFile, 'utf8')).env, {})

    const result = await capture(() => rollback(['--yes']))
    assert.equal(result.code, 0, result.stderr)
    assert.equal(fixture.current(), fixture.installed)
    assert.match(result.stdout, /已回退到 0\.3\.3（实例保持停止）/)
    assert.equal(readFileSync(fixture.layout.configFile, 'utf8'), before, '数据按迁移记录还原')
    assert.deepEqual((await readMigrationJournal(fixture.layout)).steps, [])
    const journal = await fixture.journal()
    assert.equal(journal.phase, 'rolled-back')
    assert.equal(journal.rollback.restoredVersion, '0.3.3')
    assert.deepEqual(fixture.versions(), ['0.3.3', '0.3.4'], '两版都留着')
  })
})

test('rollback needs another version to go back to', async () => {
  await withInstallation({}, async fixture => {
    rmSync(join(fixture.prefix, 'versions', '0.2.9'), { recursive: true, force: true })
    const result = await capture(() => rollback(['--yes']))
    assert.equal(result.code, 2)
    assert.match(result.stderr, /没有可以回退的版本/)
    assert.equal(fixture.current(), fixture.installed)
  })
})

test('doctor explains an interrupted update, a blocked version and data newer than the binary', async () => {
  await withInstallation({}, async fixture => {
    write(join(fixture.stateHome, 'update-journal.json'), JSON.stringify({
      schemaVersion: 1, oldVersion: '0.3.3', newVersion: '0.3.4', phase: 'health-check', previousRunning: false,
      runtime: { running: false }, startedAt: '2026-12-20T00:00:00Z', failure: null, rollback: null,
    }))
    write(join(fixture.stateHome, 'update.json'), JSON.stringify({ blocked: [{ version: '0.3.4', reason: '上次起不来' }] }))
    write(join(fixture.stateHome, 'migrations.json'), JSON.stringify({ schemaVersion: 1, versions: { config: 3 }, steps: [], failure: null }))
    const result = await capture(() => doctor([]))
    assert.match(result.stdout, /升级事务：上次升级 0\.3\.3 → 0\.3\.4 在 health-check 阶段中断；tokenworks update 会先切回上一版/)
    assert.match(result.stdout, /屏蔽的版本：0\.3\.4（上次起不来）/)
    assert.match(result.stdout, /数据迁移：数据在 schema 3，本版本只认到 2/)
    await assert.rejects(assertDataCompatible(fixture.layout), error => error.code === 'data-newer')
  })
})

// —— 安全解包 ——

function archiveTree(root) {
  const tree = join(root, 'tree')
  const deep = join(tree, 'share', 'a'.repeat(60), 'b'.repeat(60), 'c'.repeat(40))
  mkdirSync(deep, { recursive: true })
  mkdirSync(join(tree, 'bin'), { recursive: true })
  write(join(tree, 'bin', 'tokenworks.mjs'), '#!/usr/bin/env node\n', 0o755)
  write(join(tree, 'install.sh'), '#!/bin/sh\n', 0o755)
  write(join(tree, 'share', 'manifest.json'), '{"schemaVersion":1,"files":[]}\n')
  write(join(deep, 'long-name-file.txt'), 'x'.repeat(5000))
  write(join(tree, 'share', 'empty'), '')
  return tree
}

const tar = (args, file) => {
  // 选项必须排在成员名之前：GNU tar 见到第一个非选项参数之后就把后面的都当成员名。
  const made = spawnSync('tar', ['-cf', file, ...args], { encoding: 'utf8' })
  if (made.status !== 0) throw new Error(`tar ${args.join(' ')}：${made.stderr}`)
  return file
}

test('the extractor writes every file of a GNU, pax or zstd archive, long names and modes included', async () => {
  const root = temp('tokenworks-archive-')
  try {
    const tree = archiveTree(root)
    const expected = ['bin/tokenworks.mjs:20', 'install.sh:10', `share/${'a'.repeat(60)}/${'b'.repeat(60)}/${'c'.repeat(40)}/long-name-file.txt:5000`, 'share/empty:0', 'share/manifest.json:31']
    for (const [label, args] of [['gnu', ['-C', tree, '.']], ['pax', ['--format=posix', '-C', tree, '.']], ['zstd', ['--zstd', '-C', tree, '.']]]) {
      // 解压按扩展名选：.zst 的走内置 zstd，其余按纯 tar 读。
      const file = tar(args, join(root, label === 'zstd' ? 'zstd.tar.zst' : `${label}.tar`))
      const out = join(root, `out-${label}`)
      mkdirSync(out)
      const result = await extractArchive(file, out)
      assert.deepEqual(result, { files: 5, bytes: 5061 }, label)
      const found = []
      const walk = directory => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const full = join(directory, entry.name)
          if (entry.isDirectory()) walk(full)
          else found.push(`${relative(out, full).split(sep).join('/')}:${statSync(full).size}`)
        }
      }
      walk(out)
      assert.deepEqual(found.sort(), expected, label)
      assert.equal((statSync(join(out, 'bin', 'tokenworks.mjs')).mode & 0o100) !== 0, true, `${label}：可执行位要保留`)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the extractor refuses absolute paths, .., links, foreign entries, truncated archives and anything over the limits', async () => {
  const root = temp('tokenworks-archive-refuse-')
  try {
    const tree = archiveTree(root)
    const out = join(root, 'out')
    // 拒绝之后目标目录里只允许有 allowed 里列出的文件（中止之前已经完整写好的那些），不许有符号链接。
    const refused = async (file, code, limits, allowed = []) => {
      rmSync(out, { recursive: true, force: true })
      mkdirSync(out)
      await assert.rejects(extractArchive(file, out, limits), error => error.code === code, `${file.split(sep).at(-1)} 应以 ${code} 拒绝`)
      const left = []
      const walk = directory => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const full = join(directory, entry.name)
          if (entry.isSymbolicLink()) left.push(`${relative(out, full)}（符号链接）`)
          else if (entry.isDirectory()) walk(full)
          else left.push(relative(out, full).split(sep).join('/'))
        }
      }
      walk(out)
      assert.deepEqual(left.filter(path => !allowed.includes(path)), [], `${file.split(sep).at(-1)} 不该留下别的东西`)
    }
    const absolute = tar(['-P', '/etc/hostname'], join(root, 'absolute.tar'))
    await refused(absolute, 'archive-entry')
    await refused(tar(['--transform=s,^\\./,../../,', '-C', tree, '.'], join(root, 'dotdot.tar')), 'archive-entry')
    symlinkSync('/etc/passwd', join(tree, 'share', 'link'))
    await refused(tar(['-C', tree, 'share/link'], join(root, 'symlink.tar')), 'archive-entry')
    rmSync(join(tree, 'share', 'link'))
    linkSync(join(tree, 'share', 'manifest.json'), join(tree, 'share', 'hard'))
    await refused(tar(['-C', tree, 'share/manifest.json', 'share/hard'], join(root, 'hardlink.tar')), 'archive-entry', undefined, ['share/manifest.json'])
    rmSync(join(tree, 'share', 'hard'))
    write(join(tree, 'LICENSE'), 'x')
    await refused(tar(['-C', tree, 'LICENSE'], join(root, 'foreign.tar')), 'archive-entry')
    rmSync(join(tree, 'LICENSE'))
    const full = readFileSync(tar(['-C', tree, '.'], join(root, 'full.tar')))
    const cut = join(root, 'cut.tar')
    // 第一个条目（`./`）之后截断：第二个头部读不全，什么都还没写。
    writeFileSync(cut, full.subarray(0, 512 + 100))
    await refused(cut, 'archive-truncated')
    // 两个各 3000 字节的文件、总量上限 5000：第二个写到一半就中止。
    write(join(tree, 'share', 'big-a'), 'a'.repeat(3000))
    write(join(tree, 'share', 'big-b'), 'b'.repeat(3000))
    const big = tar(['-C', tree, 'share/big-a', 'share/big-b'], join(root, 'big.tar'))
    await refused(big, 'archive-limit', { maxBytes: 5000 }, ['share/big-a'])
    await refused(big, 'archive-limit', { maxFiles: 1 }, ['share/big-a'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// —— 数据迁移 ——

function dataLayout(prefix) {
  const root = temp(prefix)
  return {
    root,
    layout: resolve({ TOKENWORKS_PREFIX: join(root, 'prefix'), XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config') }),
  }
}

test('migrations back up what they rewrite, run once and can be restored', async () => {
  const { root, layout } = dataLayout('tokenworks-migrations-')
  try {
    const before = `${JSON.stringify({ port: 3080, env: { TOKENWORKS_REMOTE_PASSPHRASE: 'plaintext', OTHER: 'keep' } }, null, 2)}\n`
    write(layout.configFile, before)
    write(profileManifestFile(layout), JSON.stringify({ name: 'tokenworks', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }))
    chmodSync(layout.profileDir, 0o755)
    write(join(layout.stateHome, 'remote-passphrase'), 'secret\n', 0o644)
    write(ownerConfirmFile(layout.dataHome), '{"version":1}\n', 0o644)

    const first = await runMigrations(layout)
    assert.deepEqual(first.applied, ['config', 'profile', 'remote', 'credentials'])
    assert.deepEqual(JSON.parse(readFileSync(layout.configFile, 'utf8')).env, { OTHER: 'keep' })
    assert.deepEqual(JSON.parse(readFileSync(profileManifestFile(layout), 'utf8')).dsh.profile.bundles, [...PROFILE_BUNDLES])
    assert.equal(statSync(layout.profileDir).mode & 0o777, 0o700)
    assert.equal(statSync(join(layout.stateHome, 'remote-passphrase')).mode & 0o777, 0o600)
    assert.equal(statSync(ownerConfirmFile(layout.dataHome)).mode & 0o777, 0o600)
    assert.equal(statSync(layout.dataHome).mode & 0o777, 0o700)
    assert.deepEqual((await readMigrationJournal(layout)).versions, { config: 2, profile: 2, remote: 2, credentials: 2 })
    assert.equal(readdirSync(join(layout.stateHome, 'migration-backups')).length, 2, '改写过的两个文件各有一份备份')

    // 再跑一遍什么都不做。
    assert.deepEqual((await runMigrations(layout)).applied, [])
    assert.equal(await assertDataCompatible(layout), 2)

    // 还原：内容与权限都回到迁移前。
    const restored = await restoreMigrations(layout)
    assert.deepEqual(restored.skipped, [])
    assert.equal(readFileSync(layout.configFile, 'utf8'), before)
    assert.deepEqual(JSON.parse(readFileSync(profileManifestFile(layout), 'utf8')).dsh.profile.bundles, ['@deepseek-ai/dsh-base'])
    assert.equal(statSync(layout.profileDir).mode & 0o777, 0o755)
    assert.equal(statSync(join(layout.stateHome, 'remote-passphrase')).mode & 0o777, 0o644)
    assert.equal(statSync(ownerConfirmFile(layout.dataHome)).mode & 0o777, 0o644)
    assert.deepEqual((await readMigrationJournal(layout)).steps, [])
    assert.deepEqual(readdirSync(join(layout.stateHome, 'migration-backups')), [])
    // 还原之后可以再迁一遍。
    assert.deepEqual((await runMigrations(layout)).applied, ['config', 'profile', 'remote', 'credentials'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a file changed after its migration is left alone when restoring', async () => {
  const { root, layout } = dataLayout('tokenworks-migrations-changed-')
  try {
    write(layout.configFile, `${JSON.stringify({ port: 3080, env: { TOKENWORKS_REMOTE_PASSPHRASE: 'plaintext' } }, null, 2)}\n`)
    await runMigrations(layout)
    write(layout.configFile, `${JSON.stringify({ port: 4000, env: {} }, null, 2)}\n`)
    const restored = await restoreMigrations(layout)
    assert.deepEqual(restored.skipped, [layout.configFile])
    assert.equal(JSON.parse(readFileSync(layout.configFile, 'utf8')).port, 4000)
    assert.deepEqual((await readMigrationJournal(layout)).steps, [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a migration that fails undoes its own changes and records why', async () => {
  const { root, layout } = dataLayout('tokenworks-migrations-failed-')
  try {
    const file = join(root, 'subject.txt')
    write(file, 'original\n')
    const failing = [{
      kind: 'config', from: 1, to: 2,
      module: `data:text/javascript,${encodeURIComponent(`export async function migrate({ rewrite }) { await rewrite(${JSON.stringify(file)}, 'changed\\n'); throw new Error('boom') }`)}`,
    }]
    await assert.rejects(runMigrations(layout, { migrations: failing }), error => error.code === 'migration-failed' && /boom/.test(error.message))
    assert.equal(readFileSync(file, 'utf8'), 'original\n')
    const journal = await readMigrationJournal(layout)
    assert.deepEqual(journal.steps, [])
    assert.deepEqual(journal.versions, {})
    assert.equal(journal.failure.kind, 'config')
    assert.match(journal.failure.message, /boom/)
    assert.deepEqual(readdirSync(join(layout.stateHome, 'migration-backups')), [])
    // 失败不留半截状态：再跑一次照常从 schema 1 开始。
    assert.deepEqual((await runMigrations(layout, { migrations: [{ kind: 'config', from: 1, to: 2, module: `data:text/javascript,${encodeURIComponent('export async function migrate() {}')}` }] })).applied, ['config'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('data newer than this version is refused, not migrated', async () => {
  const { root, layout } = dataLayout('tokenworks-migrations-newer-')
  try {
    write(join(layout.stateHome, 'migrations.json'), JSON.stringify({ schemaVersion: 1, versions: { config: 3 }, steps: [], failure: null }))
    await assert.rejects(assertDataCompatible(layout), error => error.code === 'data-newer' && /schema 3/.test(error.message))
    await assert.rejects(runMigrations(layout), error => error.code === 'data-newer')
    assert.deepEqual(JSON.parse(readFileSync(join(layout.stateHome, 'migrations.json'), 'utf8')).versions, { config: 3 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
