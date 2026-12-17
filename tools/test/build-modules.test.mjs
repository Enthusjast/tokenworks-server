// tools/build/ 公共构建模块的行为测试（审计 1215 R6）。只用本机临时目录里的夹具仓库，不联网。
// 原先按脚本文本断言的约束（只认固定分支、HTTP/1.1、4 次重试、检出后核对提交号、镜像不是目录就拒绝、从不删镜像）
// 在这里按行为逐条验证。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readLock } from '../build/lock.mjs'
import { installPnpm, installedPnpmIntegrity, npmCli } from '../build/pinned-toolchain.mjs'
import { FETCH_ATTEMPTS, checkoutPinned, runGit } from '../build/upstream-checkout.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const INTEGRITY = 'sha512-' + 'A'.repeat(86) + '=='

function sh(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-build-modules-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const origin = join(dir, 'origin')
  mkdirSync(origin)
  sh(origin, 'init', '--quiet')
  writeFileSync(join(origin, 'a.txt'), 'pinned\n')
  sh(origin, 'add', '-A')
  sh(origin, 'commit', '--quiet', '-m', 'pinned')
  const pinned = sh(origin, 'rev-parse', 'HEAD')
  writeFileSync(join(origin, 'a.txt'), 'later\n')
  sh(origin, 'commit', '--quiet', '-am', 'later')
  const later = sh(origin, 'rev-parse', 'HEAD')
  const lock = { repository: pathToFileURL(origin).href, commit: pinned, pnpm: '11.29.1', pnpmIntegrity: INTEGRITY }
  return { dir, origin, pinned, later, lock }
}

// 包一层真实 git，记下 fetch 次数，可让前几次 fetch 失败。
function countingGit(failFetches = 0) {
  const calls = { fetch: 0 }
  const git = (args, options) => {
    if (args.includes('fetch')) {
      calls.fetch++
      assert.ok(args.includes('http.version=HTTP/1.1'), 'fetch must force HTTP/1.1')
      assert.ok(args.includes('--depth=1'))
      if (calls.fetch <= failFetches) return { status: 128, stdout: '' }
    }
    return runGit(args, options)
  }
  return { git, calls }
}

const quiet = { sleep: () => {}, log: () => {} }

test('lock: malformed commit or integrity fails before anything runs', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const good = JSON.parse(readFileSync(join(ROOT, 'desktop.lock.json'), 'utf8'))
  writeFileSync(join(dir, 'desktop.lock.json'), JSON.stringify(good))
  assert.equal(readLock(dir).commit, good.commit)
  for (const [field, value] of [['commit', good.commit.slice(0, 39)], ['pnpmIntegrity', 'sha256-x'], ['nodeLinuxSHA256', ''], ['repository', 'git@github.com:x/y.git']]) {
    writeFileSync(join(dir, 'desktop.lock.json'), JSON.stringify({ ...good, [field]: value }))
    assert.throws(() => readLock(dir), new RegExp(field))
  }
  const cli = spawnSync(process.execPath, [join(ROOT, 'tools/build/lock.mjs'), 'get', 'commit', '--root', ROOT], { encoding: 'utf8' })
  assert.equal(cli.status, 0, cli.stderr)
  assert.equal(cli.stdout, `${good.commit}\n`)
})

test('pnpm: uses the running Node distribution\'s own npm, not PATH', () => {
  const cli = npmCli()
  assert.ok(existsSync(cli))
  assert.match(cli.replaceAll('\\', '/'), /node_modules\/npm\/bin\/npm-cli\.js$/)
})

test('pnpm: integrity is pinned to the lock; --fresh drops what an earlier job left', t => {
  const { dir, lock } = fixture(t)
  const prefix = join(dir, 'tools')
  mkdirSync(join(prefix, 'node_modules', 'stale'), { recursive: true })
  writeFileSync(join(prefix, 'package.json'), '{}')
  let integrity = INTEGRITY, seen
  const run = args => {
    seen = { args, stale: existsSync(join(prefix, 'node_modules', 'stale')), pkg: existsSync(join(prefix, 'package.json')) }
    mkdirSync(join(prefix, 'node_modules'), { recursive: true })
    writeFileSync(join(prefix, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/pnpm': { integrity } } }))
    return { status: 0 }
  }
  const real = realpathSync(prefix)
  assert.equal(installPnpm({ prefix, lock, fresh: true, run }), join(real, 'node_modules', '.bin'))
  assert.deepEqual(seen.args, ['install', '--prefix', real, '--ignore-scripts', '--no-audit', '--no-fund', 'pnpm@11.29.1'])
  assert.equal(seen.stale, false)
  assert.equal(seen.pkg, false)
  assert.equal(installedPnpmIntegrity(prefix), INTEGRITY)

  integrity = 'sha512-' + 'B'.repeat(86) + '=='
  assert.throws(() => installPnpm({ prefix, lock, run }), /pnpm integrity mismatch/)
  assert.throws(() => installPnpm({ prefix, lock, run: () => ({ status: 1 }) }), /Pinned pnpm installation failed/)
})

test('mirror: first run fills the mirror, later runs clone without fetching', t => {
  const { dir, pinned, lock } = fixture(t)
  const mirror = join(dir, 'cache', 'upstream', 'deepseek-harness.git')
  const first = countingGit()
  assert.equal(checkoutPinned({ dest: join(dir, 'dsh1'), lock, mirror, git: first.git, ...quiet }), pinned)
  assert.equal(first.calls.fetch, 1)
  assert.equal(sh(join(dir, 'dsh1'), 'rev-parse', 'HEAD'), pinned)
  assert.equal(readFileSync(join(dir, 'dsh1', 'a.txt'), 'utf8'), 'pinned\n')
  assert.equal(sh(mirror, 'rev-parse', `refs/heads/tokenworks-pinned-${pinned}`), pinned)
  // 克隆只带固定分支。
  assert.deepEqual(sh(join(dir, 'dsh1'), 'branch', '-r').split('\n').map(s => s.trim()), [`origin/tokenworks-pinned-${pinned}`])

  const second = countingGit()
  checkoutPinned({ dest: join(dir, 'dsh2'), lock, mirror, git: second.git, ...quiet })
  assert.equal(second.calls.fetch, 0)
})

test('mirror: a pinned branch that points elsewhere is fetched again and corrected', t => {
  const { dir, pinned, later, lock } = fixture(t)
  const mirror = join(dir, 'mirror.git')
  checkoutPinned({ dest: join(dir, 'dsh1'), lock, mirror, ...quiet })
  sh(mirror, 'fetch', '--quiet', 'origin', later)
  sh(mirror, 'update-ref', `refs/heads/tokenworks-pinned-${pinned}`, later)
  const { git, calls } = countingGit()
  checkoutPinned({ dest: join(dir, 'dsh2'), lock, mirror, git, ...quiet })
  assert.equal(calls.fetch, 1)
  assert.equal(sh(join(dir, 'dsh2'), 'rev-parse', 'HEAD'), pinned)
  assert.equal(sh(mirror, 'rev-parse', `refs/heads/tokenworks-pinned-${pinned}`), pinned)
})

test('mirror: retries with 20/40/60 s waits, gives up after the fourth failure', t => {
  const { dir, lock } = fixture(t)
  assert.equal(FETCH_ATTEMPTS, 4)
  const waits = [], logs = []
  const flaky = countingGit(3)
  checkoutPinned({ dest: join(dir, 'dsh1'), lock, mirror: join(dir, 'm1.git'), git: flaky.git, sleep: ms => waits.push(ms), log: m => logs.push(m) })
  assert.equal(flaky.calls.fetch, 4)
  assert.deepEqual(waits, [20_000, 40_000, 60_000])
  assert.match(logs[0], /attempt 1 of 4/)

  const down = countingGit(4)
  assert.throws(() => checkoutPinned({ dest: join(dir, 'dsh2'), lock, mirror: join(dir, 'm2.git'), git: down.git, ...quiet }), /Pinned source fetch failed/)
  assert.equal(down.calls.fetch, 4)
  assert.equal(existsSync(join(dir, 'dsh2')), false)
})

test('mirror: refuses a non-directory mirror path and an existing destination; never deletes the mirror', t => {
  const { dir, lock } = fixture(t)
  const file = join(dir, 'not-a-dir')
  writeFileSync(file, 'x')
  assert.throws(() => checkoutPinned({ dest: join(dir, 'dsh'), lock, mirror: file, ...quiet }), /not a directory/)
  assert.equal(readFileSync(file, 'utf8'), 'x')
  mkdirSync(join(dir, 'taken'))
  assert.throws(() => checkoutPinned({ dest: join(dir, 'taken'), lock, mirror: join(dir, 'm.git'), ...quiet }), /already exists/)
  assert.throws(() => checkoutPinned({ dest: join(dir, 'x'), lock, ...quiet }), /exactly one/)
  const source = readFileSync(fileURLToPath(new URL('../build/upstream-checkout.mjs', import.meta.url)), 'utf8')
  assert.doesNotMatch(source, /\brmSync\b|\brm\(/, 'the checkout module must never remove anything')
})

test('the checked-out commit must equal the lock even if the source repository lies', t => {
  const { dir, lock, later } = fixture(t)
  // 本机仓库里根本没有锁定提交：检出失败，不会退而求其次。
  const other = join(dir, 'other')
  mkdirSync(other)
  sh(other, 'init', '--quiet')
  writeFileSync(join(other, 'b.txt'), 'x')
  sh(other, 'add', '-A')
  sh(other, 'commit', '--quiet', '-m', 'x')
  assert.throws(() => checkoutPinned({ dest: join(dir, 'dsh'), lock, from: other, ...quiet }), /checkout failed/)
  // git 报告的 HEAD 与锁定提交不同：拒绝。
  const lying = (args, options) => args.includes('rev-parse') && args.includes('HEAD') ? { status: 0, stdout: later } : runGit(args, options)
  assert.throws(() => checkoutPinned({ dest: join(dir, 'dsh2'), lock, mirror: join(dir, 'm.git'), git: lying, ...quiet }), /does not match desktop\.lock\.json/)
})

test('--direct and --from (with downloaded runtimes) check out the pinned commit', t => {
  const { dir, origin, pinned, lock } = fixture(t)
  assert.equal(checkoutPinned({ dest: join(dir, 'direct'), lock, direct: true, ...quiet }), pinned)
  assert.equal(readFileSync(join(dir, 'direct', 'a.txt'), 'utf8'), 'pinned\n')

  const downloads = join(origin, 'apps', 'desktop', '.desktop-build', 'downloads')
  mkdirSync(join(downloads, 'electron'), { recursive: true })
  writeFileSync(join(downloads, 'electron', 'e.zip'), 'zip')
  checkoutPinned({ dest: join(dir, 'from'), lock, from: origin, copyDownloads: true, ...quiet })
  assert.equal(sh(join(dir, 'from'), 'rev-parse', 'HEAD'), pinned)
  assert.deepEqual(readdirSync(join(dir, 'from', 'apps', 'desktop', '.desktop-build', 'downloads', 'electron')), ['e.zip'])
  assert.throws(() => checkoutPinned({ dest: join(dir, 'm'), lock, mirror: join(dir, 'x.git'), copyDownloads: true, ...quiet }), /only applies to --from/)
})

test('CLI prints only the commit on stdout', t => {
  const { dir, pinned, lock } = fixture(t)
  const root = join(dir, 'edition')
  mkdirSync(root)
  const real = JSON.parse(readFileSync(join(ROOT, 'desktop.lock.json'), 'utf8'))
  writeFileSync(join(root, 'desktop.lock.json'), JSON.stringify({ ...real, repository: lock.repository, commit: pinned }))
  const result = spawnSync(process.execPath, [join(ROOT, 'tools/build/upstream-checkout.mjs'), '--root', root, '--dest', join(dir, 'dsh'), '--mirror', join(dir, 'm.git')], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, `${pinned}\n`)
  const bad = spawnSync(process.execPath, [join(ROOT, 'tools/build/upstream-checkout.mjs'), '--root', root, '--dest', join(dir, 'dsh'), '--mirror', join(dir, 'm.git')], { encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /already exists/)
  assert.equal(bad.stdout, '')
})

// macOS 的临时目录在 /var（指向 /private/var 的链接）下：npm 按真实路径记包，所以前缀要先取真实路径（签名演练 12283 的 Mac 作业）。
test('pnpm: a symlinked prefix is resolved before npm runs', { skip: process.platform === 'win32' }, t => {
  const { dir, lock } = fixture(t)
  const real = join(dir, 'real')
  mkdirSync(real)
  const link = join(dir, 'link')
  symlinkSync(real, link, 'dir')
  let seen
  const run = args => {
    seen = args
    mkdirSync(join(real, 'node_modules'), { recursive: true })
    writeFileSync(join(real, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/pnpm': { integrity: INTEGRITY } } }))
    return { status: 0 }
  }
  assert.equal(installPnpm({ prefix: link, lock, run }), join(realpathSync(real), 'node_modules', '.bin'))
  assert.equal(seen[2], realpathSync(real))
})
