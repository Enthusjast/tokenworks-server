import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Build-Desktop.ps1 的校园构建失败分支：node 进程无论为何退出（被硬杀、npm 失败），构建根
// .build 下已落盘的包日志要在 throw 前打进作业输出；缺目录或空文件安静跳过，退出行为不变。
// 完整跑到该分支需要官方源码与 pnpm 构建，单测用沙盒：真实脚本一字节不动地拷进假检出，
// node 用本测试进程（版本与 lock.node 一致，经 TOKENWORKS_ALLOW_PATH_TOOLCHAIN 绕开下载），git/pnpm 与 tools/ 下被调脚本换成桩，
// build-campus.mjs 的桩按场景在 <campus>/.build 落日志后以 1 退出——与作业 48396 的失败形态同构。
const script = fileURLToPath(new URL('../Build-Desktop.ps1', import.meta.url))
const pwsh = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' }).status === 0

function sandbox({ writeLogs }) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-build-desktop-'))
  const edition = join(dir, 'checkout')
  const commit = 'bb6cdc38' + '0'.repeat(32)
  const stubs = join(dir, 'stubs')
  mkdirSync(join(edition, 'tools/upstream'), { recursive: true })
  mkdirSync(join(edition, 'tools/build'), { recursive: true })
  mkdirSync(join(edition, 'edition/desktop'), { recursive: true })
  mkdirSync(stubs, { recursive: true })
  writeFileSync(join(edition, 'desktop.lock.json'), JSON.stringify({ commit, node: process.version.slice(1), pnpm: '11.29.1' }))
  writeFileSync(join(edition, 'edition/desktop/deepseek.patch'), 'stub patch\n')
  writeFileSync(join(edition, 'tools/Build-Desktop.ps1'), readFileSync(script))
  writeFileSync(join(edition, 'tools/build/prepare-desktop-dev.mjs'), 'process.exit(0)\n')
  writeFileSync(join(edition, 'tools/build/cua-rebrand.mjs'), 'process.exit(0)\n')
  writeFileSync(join(edition, 'tools/upstream/audit-eduwork-distribution.mjs'), 'process.exit(0)\n')
  writeFileSync(join(edition, 'tools/upstream/check-sources.mjs'), 'process.exit(0)\n')
  // 非正式构建经 tools/build/ 拉官方源码；桩直接成功，后面的提交号核对由 git 桩回答。
  writeFileSync(join(edition, 'tools/build/upstream-checkout.mjs'), 'process.exit(0)\n')
  writeFileSync(join(edition, 'tools/build/desktop-patch.mjs'), 'process.exit(0)\n')
  const dump = writeLogs
    ? [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        'mkdirSync(join(process.argv[2], \'.build\'), { recursive: true })',
        "writeFileSync(join(process.argv[2], '.build', 'dsh-mail-assistant.log'), 'npm err line for diagnostics\\n')",
        "writeFileSync(join(process.argv[2], '.build', 'dsh-literature.log'), '')",
        'process.exit(1)',
      ].join('\n')
    : 'process.exit(1)\n'
  writeFileSync(join(edition, 'tools/build/build-campus.mjs'), dump)
  writeFileSync(join(stubs, 'git.cmd'), `@echo off\r\nif "%~3"=="rev-parse" if "%~4"=="HEAD" echo ${commit}\r\nexit /b 0\r\n`)
  writeFileSync(join(stubs, 'pnpm.cmd'), '@echo off\r\nif "%~1"=="--version" (echo 11.29.1) else exit /b 0\r\n')
  return { dir, edition, upstream: join(dir, 'upstream'), stubs }
}

const run = ({ edition, upstream, stubs }) => spawnSync('pwsh', ['-NoProfile', '-File', join(edition, 'tools/Build-Desktop.ps1'), '-DevelopmentOnly', '-UpstreamRoot', upstream], {
  cwd: edition,
  encoding: 'utf8',
  // 本机开发开关：沿用 PATH 上版本一致的 node 与 pnpm 桩，不下载锁定 Node（CI 变量要去掉，CI 里这个开关不生效）。
  env: { ...withoutCI(process.env), TOKENWORKS_ALLOW_PATH_TOOLCHAIN: '1', PATH: `${stubs};${dirname(process.execPath)};${process.env.PATH}` },
})

function withoutCI(env) {
  const { CI, ...rest } = env
  return rest
}

test('校园构建失败时把已落盘的包日志打进输出再失败，空文件安静跳过', { skip: !pwsh && '没有 pwsh' }, t => {
  const box = sandbox({ writeLogs: true })
  t.after(() => rmSync(box.dir, { recursive: true, force: true }))
  const result = run(box)
  assert.equal(result.status, 1, `exit behaviour changed:\n${result.stdout}\n${result.stderr}`)
  const output = `${result.stdout}\n${result.stderr}`
  assert.match(output, /Campus plugin build failed/)
  assert.match(result.stdout, /===== dsh-mail-assistant\.log =====/)
  assert.match(result.stdout, /npm err line for diagnostics/)
  assert.doesNotMatch(result.stdout, /dsh-literature\.log/, '空日志文件必须安静跳过')
})

test('.build 不存在或为空时安静失败，只保留原本的失败信息', { skip: !pwsh && '没有 pwsh' }, t => {
  const box = sandbox({ writeLogs: false })
  t.after(() => rmSync(box.dir, { recursive: true, force: true }))
  const result = run(box)
  assert.equal(result.status, 1, `exit behaviour changed:\n${result.stdout}\n${result.stderr}`)
  const output = `${result.stdout}\n${result.stderr}`
  assert.match(output, /Campus plugin build failed/)
  assert.doesNotMatch(result.stdout, /=====/, '没有日志时不得打出任何日志头')
})
