// ci/build-desktop-release.sh 的归档分支（审计 1215 R6 第 ③ 步）：在夹具仓库上真跑这份脚本，不做文本断言。
// 只走 Linux 分支（PATH 上放一个假的 uname），不碰钥匙串、不签名、不联网；锁定 Node、pnpm、官方检出换成记录参数的桩，
// 归档用真的 tools/build/release-archive.mjs。归档模块本身的行为见 release-archive.test.mjs。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeArchive } from '../build/release-archive.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const VERSION = JSON.parse(readFileSync(join(ROOT, 'desktop.lock.json'), 'utf8')).productVersion
const posix = { skip: process.platform === 'win32' && 'runs the posix release script' }

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-release-script-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  const copy = rel => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true })
    copyFileSync(join(ROOT, rel), join(repo, rel))
  }
  for (const rel of ['ci/build-desktop-release.sh', 'desktop.lock.json', 'tools/build/release-archive.mjs', 'edition/publisher/desktop-updates.json']) copy(rel)
  const log = join(dir, 'calls.log')
  // 锁定 Node 的桩：记下参数，用跑测试的这个 node。
  writeFileSync(join(repo, 'tools/build/pinned-node.sh'), `use_pinned_node() { printf 'pinned-node %s\\n' "$*" >> "${log}"; PINNED_NODE_BIN="${dirname(process.execPath)}"; export PATH="$PINNED_NODE_BIN:$PATH"; }\n`)
  writeFileSync(join(repo, 'tools/build/pinned-toolchain.mjs'), `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(log)}, 'pinned-toolchain ' + process.argv.slice(2).join(' ') + '\\n')\nconsole.log(${JSON.stringify(join(dir, 'pnpm-bin'))})\n`)
  // 走到官方检出就说明没有从归档恢复、要重新构建；桩在这里失败，后面的构建不跑。
  writeFileSync(join(repo, 'tools/build/upstream-checkout.mjs'), `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(log)}, 'upstream-checkout ' + process.argv.slice(2).join(' ') + '\\n')\nconsole.error('CHECKOUT REACHED')\nprocess.exit(3)\n`)
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) /usr/bin/uname "$@" ;; esac\n')
  chmodSync(join(bin, 'uname'), 0o755)
  const home = join(dir, 'home')
  mkdirSync(home)
  const archiveRoot = join(dir, 'releases')
  const output = join(dir, 'out')
  const run = env => spawnSync('bash', [join(repo, 'ci/build-desktop-release.sh'), output], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: dir, RELEASE_ARCHIVE: archiveRoot, ...env },
  })
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8') : ''
  return { dir, repo, home, archiveRoot, output, run, calls }
}

// 按脚本给 Linux 的前缀写一份完整归档，就像上一次作业那样。
function archived({ archiveRoot, dir }, version, { artifact = 'TokenWorks', done = true } = {}) {
  const staging = join(dir, 'staging')
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(join(staging, 'publish'), { recursive: true })
  mkdirSync(join(staging, 'evidence'))
  const appImage = `${artifact}-${version}-linux-x86_64.AppImage`
  writeFileSync(join(staging, 'publish', appImage), 'signed appimage')
  writeFileSync(join(staging, 'publish', 'stable-linux.yml'), 'sha512: x\n')
  writeFileSync(join(staging, 'evidence', 'source-receipt.json'), '{}\n')
  const archive = join(archiveRoot, version)
  writeArchive({ archive, target: 'linux-x64', prefixes: [appImage, 'stable-linux.yml'], version, output: staging, log: () => {} })
  if (!done) rmSync(join(archive, 'linux-x64.done'))
  return { archive, appImage }
}

test('a retried tag job restores a complete archive for upload and does not rebuild', posix, t => {
  const f = fixture(t)
  const { appImage } = archived(f, VERSION)
  // 上次作业留在输出目录的旧包不能跟着上传。
  mkdirSync(join(f.output, 'publish'), { recursive: true })
  writeFileSync(join(f.output, 'publish', 'TokenWorks-0.3.2-linux-x86_64.AppImage'), 'stale')
  const result = f.run({ CI_COMMIT_TAG: `v${VERSION}` })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /already archived .*restored it for upload without rebuilding/)
  assert.deepEqual(readdirSync(join(f.output, 'publish')).sort(), [appImage, `${appImage}.sha256`, 'stable-linux.yml'].sort())
  assert.deepEqual(readdirSync(join(f.output, 'evidence')), ['source-receipt.json'])
  assert.equal(readFileSync(join(f.output, 'version.txt'), 'utf8'), `${VERSION}\n`)
  const calls = f.calls()
  assert.doesNotMatch(calls, /upstream-checkout/, 'no rebuild')
  // 锁定 Node 解压到本作业的临时目录、归档缓存在只给正式版的 release-cache、Mac 的手放目录；pnpm 装在本作业的临时目录（D7）。
  const [, jobTools, cache, manual] = calls.match(/^pinned-node (\S+) (\S+) (\S+)$/m) ?? []
  assert.match(jobTools ?? '', /tokenworks-release-tools\.\w+$/)
  assert.equal(cache, join(f.home, 'tokenworks-release-cache'))
  assert.equal(manual, join(f.home, 'tokenworks-toolchain'))
  assert.match(calls, new RegExp(`^pinned-toolchain pnpm --prefix ${jobTools.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/pnpm --fresh$`, 'm'))
  assert.equal(existsSync(jobTools), false, 'the job tool directory is removed on exit')
})

test('a restored archive whose installer changed is not uploaded', posix, t => {
  const f = fixture(t)
  const { archive, appImage } = archived(f, VERSION)
  writeFileSync(join(archive, appImage), 'tampered')
  const result = f.run({ CI_COMMIT_TAG: `v${VERSION}` })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /does not match its checksum; not uploading/)
  assert.doesNotMatch(f.calls(), /upstream-checkout/)
})

test('an incomplete archive (no linux-x64.done) fails without rebuilding or uploading', posix, t => {
  const f = fixture(t)
  archived(f, VERSION, { done: false })
  const result = f.run({ CI_COMMIT_TAG: `v${VERSION}` })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /no linux-x64\.done: check them by hand/)
  assert.doesNotMatch(f.calls(), /upstream-checkout/)
  assert.equal(existsSync(join(f.output, 'version.txt')), false)
})

test('a rehearsal never restores: an archived rehearsal version is an error', posix, t => {
  const f = fixture(t)
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '')
  const version = `${VERSION}-test.${day}.7.4242`
  archived(f, version)
  const result = f.run({ BUILD_RELEASE_DESKTOP: '1', CI_PIPELINE_IID: '7', CI_JOB_ID: '4242' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /already archived .*remove it first to rebuild/)
  assert.doesNotMatch(f.calls(), /upstream-checkout/)
})

test('with nothing archived the build goes on to check out the official source through the release mirror', posix, t => {
  const f = fixture(t)
  let result = f.run({ CI_COMMIT_TAG: `v${VERSION}` })
  assert.equal(result.status, 3, result.stderr)
  assert.match(result.stderr, /CHECKOUT REACHED/)
  assert.match(f.calls(), new RegExp(`^upstream-checkout --dest ${f.repo}/\\.local/dsh-release --mirror ${f.home}/tokenworks-release-cache/upstream/deepseek-harness\\.git$`, 'm'))
  // 另一个版本的完整归档不影响本版本。
  archived(f, '0.3.2')
  result = f.run({ CI_COMMIT_TAG: `v${VERSION}`, OFFICIAL_SOURCE_CHECKOUT: join(f.dir, 'dsh') })
  assert.equal(result.status, 3, result.stderr)
  assert.match(f.calls(), new RegExp(`^upstream-checkout --dest \\S+ --from ${f.dir}/dsh$`, 'm'))
})

test('the tag must match productVersion before anything runs', posix, t => {
  const f = fixture(t)
  const result = f.run({ CI_COMMIT_TAG: 'v0.0.1' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /does not match productVersion/)
  assert.equal(f.calls(), '')
})
