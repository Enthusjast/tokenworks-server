// tools/build/pinned-node.sh 的行为测试（审计 1215 R6 第 ② 步）。不联网：
// 夹具里放一个假的 Node 归档（bin/node 是打印版本号的小脚本）和按它算出的锁文件，
// PATH 最前面放假的 curl（从夹具目录「下载」并记下次数）和假的 uname（两种平台都能在任一 posix 机器上测）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../build/pinned-node.sh', import.meta.url))
const VERSION = '24.99.1'
const PLATFORMS = {
  'linux-x64': { uname: ['Linux', 'x86_64'], hash: 'nodeLinuxSHA256' },
  'darwin-arm64': { uname: ['Darwin', 'arm64'], hash: 'nodeMacArm64SHA256', binary: 'nodeMacArm64BinarySHA256' },
}
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')

function fixture(t, platform, { reports = `v${VERSION}` } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-pinned-node-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const name = `node-v${VERSION}-${platform}`
  // 仓库：tools/build/pinned-node.sh + 根目录的 desktop.lock.json（脚本按自己的位置找锁文件）。
  const repo = join(dir, 'repo')
  mkdirSync(join(repo, 'tools/build'), { recursive: true })
  copyFileSync(SCRIPT, join(repo, 'tools/build/pinned-node.sh'))
  // 假的 Node 归档，放在「nodejs.org」目录里。
  const stage = join(dir, 'stage')
  mkdirSync(join(stage, name, 'bin'), { recursive: true })
  const node = join(stage, name, 'bin/node')
  writeFileSync(node, `#!/bin/sh\necho ${reports}\n`)
  chmodSync(node, 0o755)
  const dist = join(dir, 'dist')
  mkdirSync(dist)
  const tar = spawnSync('tar', ['-cJf', join(dist, `${name}.tar.xz`), '-C', stage, name], { encoding: 'utf8' })
  assert.equal(tar.status, 0, tar.stderr)
  const { uname, hash, binary } = PLATFORMS[platform]
  const lock = { node: VERSION, [hash]: sha256(join(dist, `${name}.tar.xz`)) }
  if (binary) lock[binary] = sha256(node)
  writeFileSync(join(repo, 'desktop.lock.json'), JSON.stringify(lock, null, 2))
  // 假的 curl 和 uname。
  const shims = join(dir, 'shims')
  mkdirSync(shims)
  const calls = join(dir, 'curl-calls')
  writeFileSync(join(shims, 'curl'), `#!/bin/sh
out=; url=
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac; done
echo "$url" >> '${calls}'
src='${dist}'/$(basename "$url")
[ -f "$src" ] || exit 22
cp "$src" "$out"
`)
  writeFileSync(join(shims, 'uname'), `#!/bin/sh\ncase "$1" in -s) echo ${uname[0]} ;; -m) echo ${uname[1]} ;; *) echo ${uname[0]} ;; esac\n`)
  for (const shim of ['curl', 'uname']) chmodSync(join(shims, shim), 0o755)
  const tools = join(dir, 'tools')
  return {
    dir, name, repo, dist, tools, lock,
    archive: join(tools, `${name}.tar.xz`),
    curlCalls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0),
    run(...args) {
      const result = spawnSync('bash', ['-c', [
        'set -euo pipefail',
        'source "$0"',
        'use_pinned_node "$@"',
        'echo "first=${PATH%%:*}"',
        'echo "bin=$PINNED_NODE_BIN"',
        'echo "node=$(node --version)"',
      ].join('\n'), join(repo, 'tools/build/pinned-node.sh'), ...args], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${shims}:${process.env.PATH}` },
      })
      const out = Object.fromEntries(result.stdout.split('\n').filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2)))
      return { status: result.status, stderr: result.stderr, out }
    },
  }
}

// 把归档改坏一个字节。
function corrupt(file) {
  const bytes = readFileSync(file)
  bytes[Math.floor(bytes.length / 2)] ^= 0xff
  writeFileSync(file, bytes)
}

const posix = { skip: process.platform === 'win32' && 'posix only (Windows uses Use-PinnedNode in Build-Desktop.ps1)' }

for (const platform of Object.keys(PLATFORMS)) {
  test(`${platform}: first run downloads, verifies, extracts and puts the pinned node first on PATH`, posix, t => {
    const f = fixture(t, platform)
    const { status, stderr, out } = f.run(f.tools, f.tools)
    assert.equal(status, 0, stderr)
    assert.equal(f.curlCalls(), 1)
    assert.equal(sha256(f.archive), f.lock[PLATFORMS[platform].hash])
    assert.deepEqual(readdirSync(f.tools).sort(), [f.name, `${f.name}.tar.xz`].sort(), 'no .part left behind')
    assert.equal(out.bin, join(f.tools, f.name, 'bin'))
    assert.equal(out.first, out.bin)
    assert.equal(out.node, `v${VERSION}`)
  })

  test(`${platform}: a matching archive is reused without downloading and is extracted afresh`, posix, t => {
    const f = fixture(t, platform)
    assert.equal(f.run(f.tools, f.tools).status, 0)
    // 有人改了上次解压出的 node：重新解压会把它换回归档里的那份。
    writeFileSync(join(f.tools, f.name, 'bin/node'), '#!/bin/sh\necho tampered\n')
    writeFileSync(join(f.tools, f.name, 'leftover'), 'x')
    const { status, stderr, out } = f.run(f.tools, f.tools)
    assert.equal(status, 0, stderr)
    assert.equal(f.curlCalls(), 1, 'no second download')
    assert.match(stderr, /reusing it/)
    assert.equal(out.node, `v${VERSION}`)
    assert.ok(!existsSync(join(f.tools, f.name, 'leftover')), 'old extraction removed')
  })

  test(`${platform}: an archive with one byte changed is fetched again and verified`, posix, t => {
    const f = fixture(t, platform)
    assert.equal(f.run(f.tools, f.tools).status, 0)
    corrupt(f.archive)
    const { status, stderr, out } = f.run(f.tools, f.tools)
    assert.equal(status, 0, stderr)
    assert.equal(f.curlCalls(), 2)
    assert.match(stderr, /does not match desktop\.lock\.json; fetching it again/)
    assert.equal(sha256(f.archive), f.lock[PLATFORMS[platform].hash])
    assert.equal(out.node, `v${VERSION}`)
  })

  test(`${platform}: a download that does not match the lock fails and leaves no archive`, posix, t => {
    const f = fixture(t, platform)
    corrupt(join(f.dist, `${f.name}.tar.xz`))
    const { status, stderr, out } = f.run(f.tools, f.tools)
    assert.notEqual(status, 0)
    assert.match(stderr, /does not match desktop\.lock\.json/)
    assert.equal(out.node, undefined, 'nothing after use_pinned_node ran')
    assert.deepEqual(readdirSync(f.tools), [], 'neither the archive nor a .part is kept')
  })

  test(`${platform}: a failed download fails`, posix, t => {
    const f = fixture(t, platform)
    rmSync(join(f.dist, `${f.name}.tar.xz`))
    const { status, stderr } = f.run(f.tools, f.tools)
    assert.notEqual(status, 0)
    assert.match(stderr, /downloading .* failed/)
    assert.deepEqual(readdirSync(f.tools), [])
  })

  test(`${platform}: a matching hand-placed archive is used before downloading; a bad one is ignored`, posix, t => {
    const f = fixture(t, platform)
    const manual = join(f.dir, 'manual')
    mkdirSync(manual)
    copyFileSync(join(f.dist, `${f.name}.tar.xz`), join(manual, `${f.name}.tar.xz`))
    let result = f.run(join(f.dir, 'job'), f.tools, manual)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(f.curlCalls(), 0)
    assert.equal(result.out.bin, join(f.dir, 'job', f.name, 'bin'), 'extracted into the extract directory, not the cache')
    assert.ok(existsSync(f.archive), 'copied into the cache')
    // 手放的归档坏了、缓存也坏了：改从下载取。
    corrupt(join(manual, `${f.name}.tar.xz`))
    corrupt(f.archive)
    result = f.run(join(f.dir, 'job'), f.tools, manual)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(f.curlCalls(), 1)
  })

  test(`${platform}: a node that reports another version fails`, posix, t => {
    const f = fixture(t, platform, { reports: 'v1.0.0' })
    const { status, stderr } = f.run(f.tools, f.tools)
    assert.notEqual(status, 0)
    assert.match(stderr, new RegExp(`reports v1\\.0\\.0, desktop\\.lock\\.json wants v${VERSION.replace(/\./g, '\\.')}`))
  })
}

test('darwin-arm64: an extracted node that does not match nodeMacArm64BinarySHA256 fails', posix, t => {
  const f = fixture(t, 'darwin-arm64')
  const lock = { ...f.lock, nodeMacArm64BinarySHA256: '0'.repeat(64) }
  writeFileSync(join(f.repo, 'desktop.lock.json'), JSON.stringify(lock))
  const { status, stderr, out } = f.run(f.tools, f.tools)
  assert.notEqual(status, 0)
  assert.match(stderr, /does not match desktop\.lock\.json nodeMacArm64BinarySHA256/)
  assert.equal(out.node, undefined)
})

test('the lock must hold a version and a SHA-256 before anything is fetched', posix, t => {
  const f = fixture(t, 'linux-x64')
  writeFileSync(join(f.repo, 'desktop.lock.json'), JSON.stringify({ ...f.lock, nodeLinuxSHA256: 'abc' }))
  let result = f.run(f.tools, f.tools)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /nodeLinuxSHA256 is not a SHA-256/)
  writeFileSync(join(f.repo, 'desktop.lock.json'), JSON.stringify({ ...f.lock, node: '24; rm -rf /' }))
  result = f.run(f.tools, f.tools)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /is not a version/)
  assert.equal(f.curlCalls(), 0)
})
