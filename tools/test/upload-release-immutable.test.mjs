// ci/upload-release.ps1 must never replace a file that is already in the cloud folder (audit 11-28 N2): the public
// share links resolve by path. A fake rclone keeps the "cloud" in a temporary directory and, like the WebDAV remote
// without modification times, treats two files of the same size as equal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../../ci/upload-release.ps1', import.meta.url))
const version = '0.2.299'
const appImage = `TokenWorks-${version}-linux-x86_64.AppImage`

const fakeRclone = String.raw`
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
const args = process.argv.slice(2)
appendFileSync(process.env.FAKE_RCLONE_LOG, JSON.stringify(args) + '\n')
const local = remote => { const m = /^fakepan:(.*)$/.exec(remote); if (!m) { console.error('bad remote ' + remote); process.exit(2) } return join(process.env.FAKE_PAN_ROOT, m[1]) }
const positional = args.filter(a => !a.startsWith('-') && !/^\d+s$/.test(a))
const [command] = positional
if (command === 'listremotes') { console.log('fakepan:'); process.exit(0) }
if (command === 'lsf') {
  const dir = local(positional[1])
  if (!existsSync(dir)) { console.error('directory not found'); process.exit(3) }
  for (const name of readdirSync(dir)) console.log(name)
  process.exit(0)
}
if (command === 'copy') {
  const [, source, target] = positional
  const dir = local(target), destination = join(dir, basename(source))
  mkdirSync(dir, { recursive: true })
  if (existsSync(destination) && !args.includes('--ignore-times') && statSync(destination).size === statSync(source).size) process.exit(0)
  if (existsSync(destination) && args.includes('--immutable')) { console.error('Source and destination exist but do not match: immutable file modified'); process.exit(1) }
  copyFileSync(source, destination)
  process.exit(0)
}
if (command === 'cat') { process.stdout.write(readFileSync(local(positional[1]))); process.exit(0) }
if (command === 'hashsum') {
  const file = local(positional[2])
  if (!existsSync(file)) { console.error('object not found'); process.exit(3) }
  console.log(createHash('sha256').update(readFileSync(file)).digest('hex') + '  ' + basename(file))
  process.exit(0)
}
if (command === 'ls') { process.exit(0) }
console.error('unsupported ' + args.join(' ')); process.exit(2)
`

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-upload-'))
  const bin = join(root, 'bin'), pan = join(root, 'pan'), output = join(root, 'output')
  mkdirSync(bin); mkdirSync(pan); mkdirSync(join(output, 'publish'), { recursive: true })
  writeFileSync(join(bin, 'rclone.mjs'), fakeRclone)
  writeFileSync(join(bin, 'rclone'), `#!/bin/sh\nexec node "$(dirname "$0")/rclone.mjs" "$@"\n`)
  chmodSync(join(bin, 'rclone'), 0o755)
  writeFileSync(join(bin, 'rclone.cmd'), '@node "%~dp0rclone.mjs" %*\r\n')
  writeFileSync(join(output, 'version.txt'), version)
  return { root, bin, pan, output, log: join(root, 'rclone.log') }
}

function build(context, bytes) {
  const file = join(context.output, 'publish', appImage)
  writeFileSync(file, bytes)
  writeFileSync(`${file}.sha256`, `${createHash('sha256').update(bytes).digest('hex')}  ${appImage}`)
}

function upload(context) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'))
  writeFileSync(context.log, '')
  const result = spawnSync('pwsh', ['-NoProfile', '-File', script, '-Output', context.output, '-RequireUpload'], {
    encoding: 'utf8', windowsHide: true,
    env: { ...env, PATH: `${context.bin}${delimiter}${process.env.PATH ?? process.env.Path ?? ''}`, RCLONE_REMOTE: 'fakepan',
      RELEASE_ARCHIVE: join(context.root, 'archive'), FAKE_PAN_ROOT: context.pan, FAKE_RCLONE_LOG: context.log },
  })
  const calls = readFileSync(context.log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  // pwsh wraps and colours error records: flatten them so a message can be matched across line breaks.
  const text = `${result.stdout}\n${result.stderr}`.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)
    .map(line => line.replace(/^\s*\|\s?/, '').trim()).join(' ').replace(/\s+/g, ' ')
  return { ...result, text, calls, copies: calls.filter(call => call[0] === 'copy') }
}

const cloud = (context, name) => readFileSync(join(context.pan, 'TokenWorks', version, name), 'utf8')

test('formal upload: every copy is --immutable, never --ignore-times, and is read back', () => {
  const context = setup()
  try {
    build(context, 'installer bytes v1')
    const run = upload(context)
    assert.equal(run.status, 0, run.text)
    assert.equal(run.copies.length, 2)
    for (const call of run.copies) assert.ok(call.includes('--immutable'), JSON.stringify(call))
    assert.ok(!run.calls.some(call => call.includes('--ignore-times')))
    assert.ok(run.calls.some(call => call[0] === 'hashsum' && call.at(-1).endsWith(appImage)))
    assert.ok(run.calls.some(call => call[0] === 'cat' && call.at(-1).endsWith(`${appImage}.sha256`)))
    assert.equal(cloud(context, appImage), 'installer bytes v1')
  } finally { rmSync(context.root, { recursive: true, force: true }) }
})

test('re-running with identical bytes succeeds without uploading again', () => {
  const context = setup()
  try {
    build(context, 'installer bytes v1')
    assert.equal(upload(context).status, 0)
    const run = upload(context)
    assert.equal(run.status, 0, run.text)
    assert.equal(run.copies.length, 0)
    assert.match(run.stdout, /already published with the same content/)
  } finally { rmSync(context.root, { recursive: true, force: true }) }
})

test('a rebuilt installer with different bytes is refused and the published one is kept', () => {
  const context = setup()
  try {
    build(context, 'installer bytes v1')
    assert.equal(upload(context).status, 0)
    const sha = cloud(context, `${appImage}.sha256`)
    build(context, 'installer bytes v2, rebuilt and longer')
    const run = upload(context)
    assert.notEqual(run.status, 0)
    assert.match(run.text, /already published .* differs from this build/s)
    assert.match(run.text, /CI never replaces a published file/)
    assert.equal(cloud(context, appImage), 'installer bytes v1')
    assert.equal(cloud(context, `${appImage}.sha256`), sha)
    assert.equal(run.copies.length, 0)
  } finally { rmSync(context.root, { recursive: true, force: true }) }
})

test('a changed checksum file of the same size is refused, not forced over the published one', () => {
  const context = setup()
  try {
    build(context, 'installer bytes v1')
    assert.equal(upload(context).status, 0)
    const published = cloud(context, `${appImage}.sha256`)
    build(context, 'installer bytes v9')   // same length: the WebDAV remote would call the files equal by size
    const run = upload(context)
    assert.notEqual(run.status, 0)
    assert.match(run.text, /already published/)
    assert.equal(cloud(context, `${appImage}.sha256`), published)
    assert.equal(cloud(context, appImage), 'installer bytes v1')
  } finally { rmSync(context.root, { recursive: true, force: true }) }
})

test('a file that appears in the cloud between listing and copy is refused by --immutable', () => {
  const context = setup()
  try {
    build(context, 'installer bytes v1')
    // Pre-create a different-size file the listing will not see: lsf is answered from an empty decoy folder.
    const folder = join(context.pan, 'TokenWorks', version)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, appImage), 'someone else wrote this file')
    const wrapper = readFileSync(join(context.bin, 'rclone.mjs'), 'utf8')
      .replace("if (command === 'lsf') {", "if (command === 'lsf') { process.exit(3) }\nif (false) {")
    writeFileSync(join(context.bin, 'rclone.mjs'), wrapper)
    const run = upload(context)
    assert.notEqual(run.status, 0)
    assert.match(run.text, /appeared during this job/)
    assert.equal(cloud(context, appImage), 'someone else wrote this file')
    assert.ok(existsSync(join(folder, appImage)))
  } finally { rmSync(context.root, { recursive: true, force: true }) }
})
