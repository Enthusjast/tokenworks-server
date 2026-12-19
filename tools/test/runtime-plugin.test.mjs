// tokenworks plugin：默认不执行改依赖的命令；安装里的 pnpm.cjs / pnpm.mjs 找到后生成垫片再转发。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { READ_ONLY_PLUGIN_COMMANDS, ensurePnpmShim, findPnpm, plugin, pluginSubcommand } from '../../edition/runtime/cli/lib/commands/plugin.mjs'
import { acquireOperationLock } from '../../edition/runtime/cli/lib/lock.mjs'
import { setOutput } from '../../edition/runtime/cli/lib/output.mjs'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'

const write = (file, content, mode) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content, mode === undefined ? {} : { mode })
}

function installation({ pnpm = 'bin/pnpm.cjs' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-plugin-'))
  const prefix = join(root, 'prefix')
  const version = join(prefix, 'versions', '0.3.3')
  const marker = join(root, 'dsh-ran')
  // 假的 dsh：真被拉起时会留下痕迹（被拒绝的命令不能留下）。
  write(join(version, 'bin', 'supervisor.mjs'), '// supervisor\n')
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '1')\n`)
  write(join(version, 'runtime', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), '{"version":"0.3.0-rc.3"}\n')
  write(join(version, 'runtime', 'dsh', 'node_modules', '@ustc', 'tokenworks-desktop', 'distribution-policy.json'), '[]\n')
  write(join(version, 'share', 'runtime.patch.yml'), '- id: x\n')
  write(join(version, 'share', 'build.json'), '{"schemaVersion":1,"version":"0.3.3"}\n')
  if (pnpm !== null) write(join(version, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', pnpm), "console.log('PNPM ' + process.argv.slice(2).join(' '))\n")
  mkdirSync(join(version, 'runtime', 'node', 'bin'), { recursive: true })
  symlinkSync(process.execPath, join(version, 'runtime', 'node', 'bin', 'node'))
  symlinkSync(version, join(prefix, 'current'), 'dir')
  const env = { TOKENWORKS_PREFIX: prefix, XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config') }
  return { root, prefix, version, marker, env, layout: resolve(env), cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

async function withInstallation(options, body) {
  const fixture = installation(options)
  const saved = {}
  for (const [key, value] of Object.entries(fixture.env)) { saved[key] = process.env[key]; process.env[key] = value }
  try { return await body(fixture) } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    fixture.cleanup()
  }
}

/** 假的子进程：plugin 给它挂上 exit 监听之后才退出（插件命令拿锁、找 pnpm 都要几拍异步）。 */
function fakeChild(code = 0) {
  const child = new EventEmitter()
  const on = child.on.bind(child)
  child.on = (event, listener) => {
    if (event === 'exit') queueMicrotask(() => listener(code))
    return on(event, listener)
  }
  return child
}

/** 跑 plugin() 并收集 stdout/stderr（经 setOutput 接走，不改全局的标准流）。 */
async function runPlugin(args, injected = {}) {
  const lines = { out: [], err: [] }
  const stream = key => ({ write: chunk => { lines[key].push(String(chunk)); return true } })
  setOutput({ out: stream('out'), err: stream('err') })
  try { return { code: await plugin(args, injected), stdout: lines.out.join(''), stderr: lines.err.join('') } } finally { setOutput() }
}

test('the subcommand is the first non-option argument', () => {
  assert.equal(pluginSubcommand(['ls']), 'ls')
  assert.equal(pluginSubcommand(['--registry=https://registry.example', 'add', 'left-pad']), 'add')
  assert.equal(pluginSubcommand(['--', 'remove', 'x']), 'remove')
  assert.equal(pluginSubcommand(['--help']), null)
  assert.equal(pluginSubcommand([]), null)
  for (const command of ['add', 'install', 'i', 'update', 'up', 'remove', 'rm', 'uninstall', 'link', 'import', 'exec', 'dlx', 'create', 'init',
    'allow-version', 'revoke-version', 'publish', 'store', 'config', 'patch', 'rebuild', 'dedupe', 'prune']) {
    assert.equal(READ_ONLY_PLUGIN_COMMANDS.includes(command), false, `${command} 不应放行`)
  }
  for (const command of ['ls', 'list', 'why', 'outdated', 'audit', 'view', 'info', 'licenses', 'version-exemptions']) {
    assert.equal(READ_ONLY_PLUGIN_COMMANDS.includes(command), true, `${command} 应放行`)
  }
})

test('pnpm is found wherever the package puts it, and the shim runs it with the bundled Node', async () => {
  await withInstallation({ pnpm: 'bin/pnpm.cjs' }, async fixture => {
    const entry = await findPnpm(fixture.layout)
    assert.equal(entry, join(fixture.version, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'))
    const shim = await ensurePnpmShim(fixture.layout, entry)
    assert.equal(shim, join(fixture.layout.stateHome, 'bin', 'pnpm'))
    assert.equal(statSync(shim).mode & 0o777, 0o755)
    assert.equal(statSync(join(fixture.layout.stateHome, 'bin')).mode & 0o777, 0o700)
    const run = spawnSync('sh', [shim, '--version'], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout.trim(), 'PNPM --version')
    // 入口换了就重写垫片。
    const other = join(fixture.version, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'dist', 'pnpm.mjs')
    write(other, "console.log('PNPM2 ' + process.argv.slice(2).join(' '))\n")
    await ensurePnpmShim(fixture.layout, other)
    assert.equal(spawnSync('sh', [shim], { encoding: 'utf8' }).stdout.trim(), 'PNPM2')
  })
  await withInstallation({ pnpm: 'pnpm' }, async fixture => {
    assert.equal(await findPnpm(fixture.layout), join(fixture.version, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'pnpm'))
  })
  await withInstallation({ pnpm: null }, async fixture => {
    assert.equal(await findPnpm(fixture.layout), undefined)
    const result = await runPlugin(['ls'])
    assert.equal(result.code, 1)
    assert.match(result.stderr, /没有自带 pnpm/)
  })
})

test('commands that change the profile dependencies are refused without running anything', async () => {
  await withInstallation({}, async fixture => {
    for (const args of [['update'], ['allow-version', 'x@1', '--dsh-version', '1'], ['exec', 'sh'], ['link', '../x'], ['import'], ['dlx', 'x'], ['publish']]) {
      const result = await runPlugin(args)
      assert.equal(result.code, 1, args.join(' '))
      assert.match(result.stderr, /不会执行/)
      assert.equal(existsSync(fixture.marker), false, `被拒绝的命令不能启动 dsh：${args.join(' ')}`)
      assert.equal(existsSync(join(fixture.layout.stateHome, 'bin', 'pnpm')), false, '被拒绝的命令不生成垫片')
    }
  })
})

test('the managed subcommands are answered here and never reach dsh or pnpm', async () => {
  await withInstallation({}, async fixture => {
    const spawnImpl = () => { throw new Error('自己实现的子命令不转发给 dsh') }
    await assert.rejects(plugin(['install'], { spawnImpl }), error => error.code === 'usage')
    await assert.rejects(plugin(['add', './local'], { spawnImpl }), error => error.code === 'invalid-spec')
    await assert.rejects(plugin(['remove', 'left-pad'], { spawnImpl }), error => error.code === 'not-installed' && error.exit === 1)
    const listed = await runPlugin(['list', '--json'], { spawnImpl })
    assert.equal(listed.code, 0, listed.stderr)
    assert.deepEqual(JSON.parse(listed.stdout), { ok: true, plugins: [] })
    const audited = await runPlugin(['audit', '--json'], { spawnImpl })
    assert.deepEqual(JSON.parse(audited.stdout), { ok: true, records: [] })
    assert.equal(existsSync(fixture.marker), false)
    assert.equal(existsSync(join(fixture.layout.stateHome, 'bin', 'pnpm')), false, '查询自己实现的子命令不需要垫片')
  })
})

test('a query fails fast while another operation holds the lock', async () => {
  await withInstallation({}, async fixture => {
    const holder = await acquireOperationLock(fixture.layout, { command: 'start' })
    assert.equal(holder.acquired, true)
    try {
      await assert.rejects(
        plugin(['ls'], { spawnImpl: () => { throw new Error('持锁期间不该拉起 dsh') } }),
        error => error.code === 'locked' && /另一个操作正在进行/.test(error.message),
      )
      assert.equal(existsSync(fixture.marker), false)
    } finally { await holder.release() }
    // 锁放掉之后照常转发。
    assert.equal(await plugin(['ls'], { spawnImpl: () => fakeChild() }), 0)
  })
})

test('read-only queries are forwarded to dsh with the pnpm shim first on PATH', async () => {
  await withInstallation({}, async fixture => {
    const calls = []
    const spawnImpl = (command, argv, options) => {
      calls.push({ command, argv, options })
      return fakeChild()
    }
    const code = await plugin(['--registry=https://registry.example', 'outdated'], { spawnImpl })
    assert.equal(code, 0)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].command, process.execPath)
    assert.deepEqual(calls[0].argv, [fixture.layout.dshBin, 'plugin', '--profile', 'tokenworks', '--registry=https://registry.example', 'outdated'])
    assert.equal(calls[0].options.env.DSH_HOME, fixture.layout.dataHome)
    const pathEntries = calls[0].options.env.PATH.split(':')
    assert.equal(pathEntries[0], join(fixture.layout.stateHome, 'bin'))
    assert.equal(pathEntries[1], join(fixture.version, 'runtime', 'node', 'bin'))
    assert.equal(existsSync(join(fixture.layout.stateHome, 'bin', 'pnpm')), true)
    // 垫片真的能跑：把 pnpm 入口换成会打标记的那份。
    const shim = join(fixture.layout.stateHome, 'bin', 'pnpm')
    assert.equal(spawnSync('sh', [shim, 'outdated'], { encoding: 'utf8' }).stdout.trim(), 'PNPM outdated')
  })
})
