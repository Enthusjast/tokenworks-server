// tokenworks 命令的真实进程往返（docs/planning/TOKENWORKS-RUNTIME.md §14.2）。
//
//   node tools/probes/probe-runtime-cli.mjs <runtime 树> [--patch <runtime.patch.yml>]
//
// 用给定的 runtime 树在临时目录里搭一个最小安装前缀（版本目录 + current 符号链接），然后真的跑
// start → status → url → stop → restart，检查：状态文件 0600、日志里没有 token、status 不输出 token、
// 重复 start 拒绝、stop 之后 status 退出码 2。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:net'
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { stageCli } from '../build/build-runtime.mjs'

const run = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
if (args[0] === undefined) {
  console.error('用法：node tools/probes/probe-runtime-cli.mjs <runtime 树> [--patch <runtime.patch.yml>]')
  process.exit(2)
}
const runtime = resolve(args[0])
const patchIndex = args.indexOf('--patch')
const runtimePatch = resolve(patchIndex < 0 ? join(root, 'edition/runtime/runtime.patch.yml') : args[patchIndex + 1] ?? '')

const freePort = () => new Promise(resolvePort => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolvePort(port)) })
})

const prefix = await mkdtemp(join(tmpdir(), 'tokenworks-runtime-cli-'))
const version = join(prefix, 'versions', 'dev')
const dataHome = join(prefix, 'data')
const stateHome = join(prefix, 'state')
const configHome = join(prefix, 'config')
try {
  await mkdir(join(version, 'bin'), { recursive: true })
  await mkdir(join(version, 'lib', 'tokenworks'), { recursive: true })
  await mkdir(join(version, 'share'), { recursive: true })
  await mkdir(join(version, 'runtime'), { recursive: true })
  // 与打包时同一套摆法（入口里的 ../lib/ 引用改写成 ../lib/tokenworks/）。
  stageCli(version)
  await cp(runtimePatch, join(version, 'share', 'runtime.patch.yml'))
  await writeFile(join(version, 'share', 'build.json'), `${JSON.stringify({ schemaVersion: 1, version: '0.0.0-probe', dshVersion: 'probe', node: process.versions.node })}\n`)
  await writeFile(join(version, 'share', 'runtime-updates.json'), `${JSON.stringify({ schemaVersion: 1, baseURL: 'https://tokenworks.ustc.edu.cn/runtime', distribution: 'tokenworks', channel: 'stable', publicKey: null })}\n`)
  await symlink(runtime, join(version, 'runtime', 'dsh'), 'dir')
  await mkdir(join(version, 'runtime', 'node', 'bin'), { recursive: true })
  await symlink(process.execPath, join(version, 'runtime', 'node', 'bin', 'node'))
  await symlink(version, join(prefix, 'current'), 'dir')

  const port = await freePort()
  const cli = join(prefix, 'current', 'bin', 'tokenworks.mjs')
  const env = {
    ...process.env,
    TOKENWORKS_PREFIX: prefix,
    XDG_DATA_HOME: dataHome,
    XDG_STATE_HOME: stateHome,
    XDG_CONFIG_HOME: configHome,
  }
  delete env.DISPLAY
  delete env.TOKENWORKS_DESKTOP_BRIDGE_FD
  const cli_ = (args_, options = {}) => run(process.execPath, [cli, ...args_], { env, timeout: 300_000, ...options })

  const started = await cli_(['start', '--port', String(port)])
  assert.match(started.stdout, /已启动/, 'start must report readiness')

  const stateFile = join(stateHome, 'tokenworks-runtime', 'runtime.json')
  const state = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.equal((await stat(stateFile)).mode & 0o777, 0o600, 'The state file must be 0600')
  assert.equal(new URL(state.baseURL).port, String(port))
  assert.ok(new URL(state.launchURL).searchParams.get('token'), 'The launch URL must carry the process token')

  const status = await cli_(['status', '--json'])
  const parsed = JSON.parse(status.stdout)
  assert.equal(parsed.running, true)
  assert.equal(parsed.baseURL, state.baseURL)
  assert.equal(status.stdout.includes(new URL(state.launchURL).searchParams.get('token')), false, 'status must not print the token')
  assert.equal(status.stdout.includes('launchURL'), false, 'status must not print the launch URL')

  // 默认输出不带登录凭据；`--token` 才给带凭据的启动地址。
  const plain = await cli_(['url'])
  assert.equal(plain.stdout.trim(), state.baseURL)
  assert.equal(plain.stdout.includes(new URL(state.launchURL).searchParams.get('token')), false, 'url must not print the token by default')
  const url = await cli_(['url', '--token'])
  assert.equal(url.stdout.trim(), state.launchURL)
  assert.equal(started.stdout.includes(new URL(state.launchURL).searchParams.get('token')), false, 'start must not print the token')

  const log = await readFile(join(stateHome, 'tokenworks-runtime', 'runtime.log'), 'utf8')
  assert.equal(log.includes(new URL(state.launchURL).searchParams.get('token')), false, 'The log must not carry the token')
  assert.match(log, /token=\*\*\*/, 'The redacted startup line must still be readable')

  // 重复 start 拒绝（退出码 3），进程照常运行。
  await assert.rejects(cli_(['start', '--port', String(port)]), error => {
    assert.equal(error.code, 3)
    return true
  })

  await cli_(['stop'])
  // 停止后 status 与 url 都以退出码 2 结束，状态文件被清理。
  await assert.rejects(cli_(['status']), error => { assert.equal(error.code, 2); return true })
  await assert.rejects(cli_(['url']), error => { assert.equal(error.code, 2); return true })
  await assert.rejects(stat(stateFile), { code: 'ENOENT' })

  const restarted = await cli_(['restart', '--port', String(port)])
  assert.match(restarted.stdout, /已启动/)
  await cli_(['stop'])
  console.log('RUNTIME_CLI_READY')
} catch (error) {
  console.error(error)
  console.error(`Runtime CLI probe failed; prefix retained at ${prefix}`)
  process.exit(1)
}
await rm(prefix, { recursive: true, force: true })
