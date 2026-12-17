// tools/build/release-archive.mjs 的行为测试（审计 1215 R6 第 ③ 步）。演练包的版本号带作业号，走不到「已归档、直接恢复」，
// 所以 restore 和 incomplete 两条路径在这里覆盖；CLI 也按调用方（ci/build-desktop-release.*）的用法跑一遍。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { EOL, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { archiveStatus, restoreArchive, writeArchive } from '../build/release-archive.mjs'

const CLI = fileURLToPath(new URL('../build/release-archive.mjs', import.meta.url))
const V = '0.3.3-nightly.20261216'
const quiet = () => {}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-release-archive-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, archive: join(dir, 'releases', V), output: join(dir, 'out') }
}

function build(output, files, evidence = { 'source-receipt.json': '{}\n', 'desktop.lock.json': '{}\n' }) {
  rmSync(output, { recursive: true, force: true })
  mkdirSync(join(output, 'publish'), { recursive: true })
  mkdirSync(join(output, 'evidence'), { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(output, 'publish', name), body)
  for (const [name, body] of Object.entries(evidence)) writeFileSync(join(output, 'evidence', name), body)
}

const win = { target: 'win-x64', prefixes: [`TokenWorks-Nightly-${V}-win-x64.exe`], version: V, sha512: true, log: quiet }
const winFiles = { [`TokenWorks-Nightly-${V}-win-x64.exe`]: 'signed installer', [`TokenWorks-Nightly-${V}-win-x64.exe.blockmap`]: 'blockmap' }
const mac = { target: 'mac-arm64', prefixes: [`TokenWorks-${V}-mac-arm64.`, 'stable-mac.yml'], version: V, log: quiet }
const macFiles = {
  [`TokenWorks-${V}-mac-arm64.dmg`]: 'dmg', [`TokenWorks-${V}-mac-arm64.zip`]: 'zip',
  [`TokenWorks-${V}-mac-arm64.zip.blockmap`]: 'blockmap', 'stable-mac.yml': 'sha512: x\n',
}

test('write checksums every installer, archives publish/ and evidence/, and writes <target>.done last', t => {
  const { archive, output } = setup(t)
  build(output, winFiles)
  assert.equal(archiveStatus({ archive, ...win }), 'absent')
  writeArchive({ archive, output, ...win })
  const exe = `TokenWorks-Nightly-${V}-win-x64.exe`
  const sha256 = createHash('sha256').update('signed installer').digest('hex')
  assert.equal(readFileSync(join(output, 'publish', `${exe}.sha256`), 'utf8'), `${sha256}  ${exe}${EOL}`)
  assert.equal(readFileSync(join(output, 'publish', `${exe}.sha512`), 'utf8'), createHash('sha512').update('signed installer').digest('base64'))
  assert.equal(existsSync(join(output, 'publish', `${exe}.blockmap.sha256`)), false, 'only installers get checksums')
  assert.equal(readFileSync(join(output, 'version.txt'), 'utf8'), `${V}\n`)
  assert.deepEqual(readdirSync(archive).sort(), [exe, `${exe}.blockmap`, `${exe}.sha256`, `${exe}.sha512`, 'evidence', 'win-x64.done'].sort())
  assert.deepEqual(readdirSync(join(archive, 'evidence')).sort(), ['desktop.lock.json', 'source-receipt.json'])
  assert.equal(archiveStatus({ archive, ...win }), 'done')
  // 已归档就不再覆盖。
  assert.throws(() => writeArchive({ archive, output, ...win }), /already archived .*\(done\)/)
})

test('macOS: no .sha512, the channel yml is part of the build, each package gets a .sha256', t => {
  const { archive, output } = setup(t)
  build(output, macFiles)
  writeArchive({ archive, output, ...mac })
  const names = readdirSync(archive)
  for (const ext of ['dmg', 'zip']) assert.ok(names.includes(`TokenWorks-${V}-mac-arm64.${ext}.sha256`), ext)
  assert.equal(names.some(name => name.endsWith('.sha512')), false)
  assert.ok(names.includes('stable-mac.yml') && names.includes('mac-arm64.done'))
})

test('write refuses files in publish/ that are not this build (foreign check, now on every platform)', t => {
  const { archive, output } = setup(t)
  build(output, { ...macFiles, 'TokenWorks-0.3.2-mac-arm64.dmg': 'stale' })
  assert.throws(() => writeArchive({ archive, output, ...mac }), /not this build: TokenWorks-0\.3\.2-mac-arm64\.dmg/)
  assert.equal(existsSync(archive), false, 'nothing archived')
  build(output, winFiles)
  mkdirSync(join(output, 'publish', 'nested'))
  assert.throws(() => writeArchive({ archive, output, ...win }), /not this build: nested/)
})

test('write needs evidence and at least one installer', t => {
  const { archive, output } = setup(t)
  build(output, winFiles, {})
  assert.throws(() => writeArchive({ archive, output, ...win }), /evidence is missing or empty/)
  build(output, { [`TokenWorks-Nightly-${V}-win-x64.exe.blockmap`]: 'b' })
  assert.throws(() => writeArchive({ archive, output, ...win }), /no installer/)
  assert.equal(existsSync(archive), false)
})

test('restore: done archive comes back into a clean publish/ with evidence and version.txt, checksums verified', t => {
  const { archive, output } = setup(t)
  build(output, winFiles)
  writeArchive({ archive, output, ...win })
  // 上次作业留在输出目录里的旧文件不能跟着上传；归档里不属于本次构建的文件也不带上。
  build(output, { 'TokenWorks-0.3.2-win-x64.exe': 'stale' }, { 'old.txt': 'x' })
  writeFileSync(join(archive, 'leftover.exe'), 'not ours')
  writeFileSync(join(archive, 'mac-arm64.done'), '')
  const warnings = []
  restoreArchive({ archive, output, ...win, log: message => warnings.push(message) })
  const exe = `TokenWorks-Nightly-${V}-win-x64.exe`
  assert.deepEqual(readdirSync(join(output, 'publish')).sort(), [exe, `${exe}.blockmap`, `${exe}.sha256`, `${exe}.sha512`].sort())
  assert.deepEqual(readdirSync(join(output, 'evidence')).sort(), ['desktop.lock.json', 'source-receipt.json'])
  assert.equal(readFileSync(join(output, 'version.txt'), 'utf8'), `${V}\n`)
  assert.ok(warnings.some(message => /not this build.*leftover\.exe/.test(message)))
  assert.ok(warnings.some(message => /restored it for upload without rebuilding/.test(message)))
})

test('restore fails when an installer was changed, lost its .sha256, or (Windows) its .sha512', t => {
  const { archive, output } = setup(t)
  const exe = `TokenWorks-Nightly-${V}-win-x64.exe`
  const fresh = () => {
    rmSync(archive, { recursive: true, force: true })
    build(output, winFiles)
    writeArchive({ archive, output, ...win })
  }
  fresh()
  writeFileSync(join(archive, exe), 'tampered')
  assert.throws(() => restoreArchive({ archive, output, ...win }), /does not match its checksum; not uploading/)
  fresh()
  rmSync(join(archive, `${exe}.sha256`))
  assert.throws(() => restoreArchive({ archive, output, ...win }), /has no \.sha256 in the archive; not uploading/)
  fresh()
  writeFileSync(join(archive, `${exe}.sha512`), 'AAAA')
  assert.throws(() => restoreArchive({ archive, output, ...win }), /does not match its SHA-512/)
  fresh()
  rmSync(join(archive, `${exe}.sha512`))
  assert.throws(() => restoreArchive({ archive, output, ...win }), /has no \.sha512/)
  // 同一份归档按 Mac/Linux 的方式（不要 .sha512）恢复则通过。
  restoreArchive({ archive, output, ...win, sha512: false })
  fresh()
  writeFileSync(join(archive, `${exe}.sha256`), `${'0'.repeat(64)}  other.exe\n`)
  assert.throws(() => restoreArchive({ archive, output, ...win }), /names other\.exe/)
})

test('restore of an archive from before evidence/ existed warns and still restores', t => {
  const { archive, output } = setup(t)
  build(output, macFiles)
  writeArchive({ archive, output, ...mac })
  rmSync(join(archive, 'evidence'), { recursive: true })
  const warnings = []
  restoreArchive({ archive, output, ...mac, log: message => warnings.push(message) })
  assert.ok(warnings.some(message => /has no evidence\//.test(message)))
  assert.deepEqual(readdirSync(join(output, 'evidence')), [])
})

test('incomplete: files of this build without <target>.done (killed mid-write, or an old Windows archive) are never restored or overwritten', t => {
  const { archive, output } = setup(t)
  const exe = `TokenWorks-Nightly-${V}-win-x64.exe`
  // 切换前的 Windows 归档：exe 和校验文件都在，但没有 win-x64.done（方案第 5 节第 3 条，Q3 定为 fail-closed）。
  mkdirSync(archive, { recursive: true })
  writeFileSync(join(archive, exe), 'signed installer')
  assert.equal(archiveStatus({ archive, ...win }), 'incomplete')
  assert.throws(() => restoreArchive({ archive, output, ...win }), /not completely archived .*\(incomplete\); nothing restored/)
  assert.throws(() => writeArchive({ archive, output, ...win }), /already archived .*\(incomplete\)/)
  assert.equal(existsSync(join(output, 'publish')), false, 'restore did not touch the output')
  // 另一个平台的 .done 不算本平台完成；其他平台的文件也不让本平台变成 incomplete。
  writeFileSync(join(archive, 'mac-arm64.done'), '')
  assert.equal(archiveStatus({ archive, ...win }), 'incomplete')
  assert.equal(archiveStatus({ archive, ...mac }), 'done')
  rmSync(join(archive, 'mac-arm64.done'))
  assert.equal(archiveStatus({ archive, ...mac }), 'absent')
  // 人工核对后补上标记（Q3 的手工步骤），即可恢复。
  writeFileSync(join(archive, `${exe}.sha256`), `${createHash('sha256').update('signed installer').digest('hex')}  ${exe}\r\n`)
  writeFileSync(join(archive, `${exe}.sha512`), createHash('sha512').update('signed installer').digest('base64'))
  writeFileSync(join(archive, 'win-x64.done'), '')
  restoreArchive({ archive, output, ...win })
  assert.ok(existsSync(join(output, 'publish', exe)))
})

test('status: absent for a missing or unrelated directory, error for a file in the way; arguments are checked', t => {
  const { dir, archive } = setup(t)
  assert.equal(archiveStatus({ archive, ...win }), 'absent')
  mkdirSync(archive, { recursive: true })
  writeFileSync(join(archive, 'notes.txt'), 'x')
  assert.equal(archiveStatus({ archive, ...win }), 'absent')
  const file = join(dir, 'file')
  writeFileSync(file, 'x')
  assert.throws(() => archiveStatus({ archive: file, ...win }), /not a directory/)
  assert.throws(() => archiveStatus({ archive, ...win, target: 'win-arm64' }), /--target must be one of/)
  assert.throws(() => archiveStatus({ archive, ...win, prefixes: [] }), /--prefix/)
  assert.throws(() => archiveStatus({ archive, ...win, prefixes: ['../x'] }), /--prefix/)
})

test('CLI: one line on stdout, logs on stderr, non-zero exit on failure (as the release scripts call it)', t => {
  const { archive, output } = setup(t)
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })
  const common = ['--archive', archive, '--target', 'linux-x64', '--prefix', `TokenWorks-${V}-linux-x86_64.AppImage`, '--prefix', 'stable-linux.yml']
  let result = run('status', ...common)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'absent\n')
  build(output, { [`TokenWorks-${V}-linux-x86_64.AppImage`]: 'appimage', 'stable-linux.yml': 'y' }, { 'smoke.log': 'ok' })
  result = run('write', ...common, '--version', V, '--output', output)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), archive)
  assert.match(result.stderr, /Signed linux-x64 release .* archived at/)
  assert.equal(run('status', ...common).stdout, 'done\n')
  result = run('restore', ...common, '--version', V, '--output', output)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), archive)
  rmSync(join(archive, 'linux-x64.done'))
  assert.equal(run('status', ...common).stdout, 'incomplete\n')
  result = run('restore', ...common, '--version', V, '--output', output)
  assert.notEqual(result.status, 0)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /incomplete/)
  assert.notEqual(run('status', '--archive', archive, '--target', 'linux-x64').status, 0)
  assert.notEqual(run('bogus').status, 0)
  assert.notEqual(run('status', ...common, '--unknown').status, 0)
})
