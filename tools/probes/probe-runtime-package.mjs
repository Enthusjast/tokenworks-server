// 真实发行包的验收：按包内安装脚本安装、整棵树清单核对、启动、状态、停止、卸载。
//
//   node tools/probes/probe-runtime-package.mjs <tokenworks-runtime-<版本>-linux-x64.tar.zst>
//
// 前两条探针跑的是组装目录；这一条跑的是打出来的 tarball 本身：解包边界、安装布局、权限、
// 自带 Node 与启动器、清单核对都只有对真实包才有意义。成功时输出 RUNTIME_PACKAGE_READY。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const archive = process.argv[2]
if (archive === undefined) {
  console.error('用法：node tools/probes/probe-runtime-package.mjs <tokenworks-runtime-<版本>-linux-x64.tar.zst>')
  process.exit(2)
}
const tarball = resolve(archive)

const freePort = () => new Promise(resolvePort => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolvePort(port)) })
})
const mode = async file => (await stat(file)).mode & 0o777

const root = await mkdtemp(join(tmpdir(), 'tokenworks-runtime-package-'))
const home = join(root, 'home')
const prefix = join(root, 'prefix')
const env = {
  ...process.env,
  HOME: home,
  TOKENWORKS_PREFIX: prefix,
  XDG_DATA_HOME: join(root, 'data'),
  XDG_STATE_HOME: join(root, 'state'),
  XDG_CONFIG_HOME: join(root, 'config'),
}
delete env.DISPLAY
delete env.WAYLAND_DISPLAY
delete env.TOKENWORKS_DESKTOP_BRIDGE_FD
delete env.ELECTRON_RUN_AS_NODE
delete env.TOKENWORKS_REMOTE_PASSPHRASE
delete env.TOKENWORKS_REMOTE_PASSPHRASE_FILE

/** 跑安装好的启动器；非零退出不抛，返回退出码与输出。 */
async function cli(args, { timeout = 300_000 } = {}) {
  try {
    const { stdout, stderr } = await run(join(prefix, 'current', 'bin', 'tokenworks'), args, { env, timeout, maxBuffer: 32 * 1024 * 1024 })
    return { code: 0, stdout, stderr }
  } catch (error) {
    return { code: typeof error.code === 'number' ? error.code : 1, stdout: error.stdout ?? '', stderr: error.stderr ?? String(error.message ?? error) }
  }
}

try {
  await mkdir(home, { recursive: true })
  // 1. 按包内安装脚本安装（它自己做解包边界检查与包内清单核对）。
  const installer = join(root, 'installer')
  await mkdir(installer, { recursive: true })
  await run('tar', ['--zstd', '-xf', tarball, '-C', installer, './install.sh'])
  const installed = await run('sh', [join(installer, 'install.sh'), tarball, prefix], { env, timeout: 900_000, maxBuffer: 32 * 1024 * 1024 })
  assert.match(installed.stdout, /清单核对通过/, 'the packaged installer must verify the package manifest')

  // 2. 布局与权限。
  const versionRoot = await realpath(join(prefix, 'current'))
  const version = basename(versionRoot)
  const build = JSON.parse(await readFile(join(versionRoot, 'share', 'build.json'), 'utf8'))
  assert.equal(build.version, version, 'the version directory must be named after the build version')
  assert.equal(basename(tarball), `tokenworks-runtime-${version}-linux-x64.tar.zst`, 'the archive must be named after the build version')
  assert.equal(await mode(join(versionRoot, 'bin', 'tokenworks')), 0o755, 'the launcher must be executable')
  assert.equal(await realpath(join(home, '.local', 'bin', 'tokenworks')), join(versionRoot, 'bin', 'tokenworks'), 'the command must link to the installed launcher')
  const manifest = JSON.parse(await readFile(join(versionRoot, 'share', 'manifest.json'), 'utf8'))
  assert.ok(manifest.files.length > 1000, 'the package manifest must cover the whole tree')

  // 3. doctor --verify：整棵树与清单一致。别的检查项取决于机器（系统库、字体），只报告不判失败。
  const doctor = await cli(['doctor', '--verify'], { timeout: 900_000 })
  assert.match(doctor.stdout, /✓ 安装清单核对：\d+ 个文件全部一致/, `doctor --verify must pass:\n${doctor.stdout}\n${doctor.stderr}`)
  const environment = doctor.stdout.split('\n').filter(line => line.startsWith('✗') || line.startsWith('!'))
  if (environment.length > 0) console.log(`包验收：doctor 的环境项（不判失败）：\n${environment.map(line => `  ${line}`).join('\n')}`)

  // 4. 启动、状态、地址、日志、停止。
  const port = await freePort()
  const started = await cli(['start', '--port', String(port)])
  assert.equal(started.code, 0, `start failed:\n${started.stdout}\n${started.stderr}`)
  assert.match(started.stdout, /已启动/)
  const stateFile = join(root, 'state', 'tokenworks-runtime', 'runtime.json')
  const state = JSON.parse(await readFile(stateFile, 'utf8'))
  const token = new URL(state.launchURL).searchParams.get('token')
  assert.ok(token, 'the state file must carry the launch token')
  assert.equal(started.stdout.includes(token), false, 'start must not print the token')
  assert.equal(await mode(stateFile), 0o600, 'the state file must be 0600')
  assert.equal(await mode(join(root, 'data', 'tokenworks-runtime')), 0o700, 'the data directory must be 0700')
  assert.equal(await mode(join(root, 'state', 'tokenworks-runtime')), 0o700, 'the state directory must be 0700')

  const status = await cli(['status', '--json'])
  assert.equal(status.code, 0, status.stderr)
  const parsed = JSON.parse(status.stdout)
  assert.equal(parsed.running, true)
  assert.equal(parsed.baseURL, state.baseURL)
  assert.equal(status.stdout.includes(token), false, 'status must not print the token')

  // 0.3.3 更新器在 restart 和 status 后还要求新版 doctor 退出 0。必须对只装核心包的运行实例验收。
  const runningDoctor = await cli(['doctor'])
  assert.equal(runningDoctor.code, 0, `running doctor failed:\n${runningDoctor.stdout}\n${runningDoctor.stderr}`)

  const plain = await cli(['url'])
  assert.equal(plain.stdout.trim(), state.baseURL)
  assert.equal(plain.stdout.includes(token), false, 'url must not print the token by default')
  const withToken = await cli(['url', '--token'])
  assert.equal(withToken.stdout.trim(), state.launchURL)

  const logs = await cli(['logs', '-n', '20'])
  assert.equal(logs.code, 0, logs.stderr)
  assert.ok(logs.stdout.trim().length > 0, 'the log must not be empty')
  assert.equal(logs.stdout.includes(token), false, 'the log must not carry the token')

  const stopped = await cli(['stop'])
  assert.equal(stopped.code, 0, stopped.stderr)
  const after = await cli(['status'])
  assert.equal(after.code, 2, 'status must report not running after stop')

  // 5. 卸载：删掉安装目录与启动器链接，数据、状态与配置默认保留。
  const uninstalled = await cli(['uninstall', '--yes'])
  assert.equal(uninstalled.code, 0, `uninstall failed:\n${uninstalled.stdout}\n${uninstalled.stderr}`)
  assert.equal(existsSync(prefix), false, 'uninstall must remove the prefix')
  assert.equal(existsSync(join(home, '.local', 'bin', 'tokenworks')), false, 'uninstall must remove the launcher link')
  assert.equal(existsSync(join(root, 'data', 'tokenworks-runtime')), true, 'uninstall must keep the data directory')
  assert.equal(existsSync(join(root, 'state', 'tokenworks-runtime')), true, 'uninstall must keep the state directory')

  console.log('RUNTIME_PACKAGE_READY')
  await rm(root, { recursive: true, force: true })
} catch (error) {
  console.error(error)
  console.error(`Runtime package probe failed; prefix retained at ${root}`)
  process.exit(1)
}
