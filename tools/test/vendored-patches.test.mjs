import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PATCH_SETS, applyDiff, applyPatchSet, applyReplace, createWorkdir, exportWorkdir, parsePatch, pristinePins, readPatchSet, sha256 } from '../build/vendored-patches.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'vendored-patches-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const ORIGINAL = {
  'package.json': '{ "name": "@test/pkg", "version": "1.2.3" }\n',
  'lib/a.js': Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n',
  'lib/crlf.js': 'one\r\ntwo\r\nthree\r\n',
  'lib/tail.js': 'alpha\nbeta\ngamma',
}
const EDITED = {
  'lib/a.js': ['inserted first', ...Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).filter(line => line !== 'line 12').map(line => line === 'line 20' ? 'line twenty' : line), 'appended'].join('\n') + '\n',
  'lib/crlf.js': 'one\r\nTWO\r\nthree\r\n',
  'lib/tail.js': 'alpha\nbeta\ngamma\n',
}

function writeTree(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
}

test('workdir/export write standard diffs whose application is byte-exact', { skip: !hasGit && 'git is not installed' }, t => {
  // 先建一个只有原样文件的 workdir，手工做出两个补丁的提交，再导出（exportedFixture）。
  const { dir, pkg, patches, work } = exportedFixture(t)
  const diff = readFileSync(join(patches, '01-test-edit-v1.patch'), 'utf8')
  assert.match(diff, /^Patch-Id: test-edit-v1\nPackage: @test\/pkg\nVersion: 1\.2\.3\nFile: lib\/a\.js\n/)
  assert.match(diff, /\n\nWhy\.\n\ndiff --git a\/lib\/a\.js b\/lib\/a\.js\n/)
  assert.match(diff, /\\ No newline at end of file/)

  // 打包时的应用：纯 JS，与 git 的结果逐字节一致。
  const modules = join(dir, 'node_modules')
  cpSync(pkg, join(modules, '@test/pkg'), { recursive: true })
  const records = applyPatchSet(patches, modules)
  assert.deepEqual(records.map(row => `${row.id}:${row.file}`), ['test-edit-v1:lib/a.js', 'test-edit-v1:lib/crlf.js', 'test-edit-v1:lib/tail.js', 'test-replace-v1:lib/a.js'])
  for (const row of records) assert.deepEqual(Object.keys(row), ['id', 'package', 'version', 'file', 'beforeSHA256', 'afterSHA256'])
  for (const file of ['lib/a.js', 'lib/crlf.js', 'lib/tail.js'])
    assert.equal(readFileSync(join(modules, '@test/pkg', file), 'utf8'), readFileSync(join(work, file), 'utf8'), file)
  assert.equal(records[0].beforeSHA256, sha256(ORIGINAL['lib/a.js']))
  assert.equal(records[3].beforeSHA256, records[0].afterSHA256)

  // 同一份 .patch 用 git apply 也能干净应用：是标准 diff。
  const plain = join(dir, 'plain')
  cpSync(pkg, plain, { recursive: true })
  git(plain, 'apply', '--whitespace=nowarn', join(patches, '01-test-edit-v1.patch'))
  assert.equal(readFileSync(join(plain, 'lib/tail.js'), 'utf8'), EDITED['lib/tail.js'])
})

test('an input that differs from the pinned hash fails and names the file', { skip: !hasGit && 'git is not installed' }, t => {
  const { dir, pkg, patches } = exportedFixture(t)
  const modules = join(dir, 'node_modules')
  cpSync(pkg, join(modules, '@test/pkg'), { recursive: true })
  writeFileSync(join(modules, '@test/pkg/lib/crlf.js'), 'one\ntwo\nthree\n')
  assert.throws(() => applyPatchSet(patches, modules), /01-test-edit-v1\.patch \(@test\/pkg@1\.2\.3\) lib\/crlf\.js: input changed: expected sha256 [0-9a-f]{64}, found [0-9a-f]{64}/)
  // 补丁里先核对、后写入：前面的文件没有被半途改掉。
  assert.equal(readFileSync(join(modules, '@test/pkg/lib/a.js'), 'utf8'), ORIGINAL['lib/a.js'])
})

test('a package version the patches were not written for is refused', { skip: !hasGit && 'git is not installed' }, t => {
  const { dir, pkg, patches } = exportedFixture(t)
  const modules = join(dir, 'node_modules')
  cpSync(pkg, join(modules, '@test/pkg'), { recursive: true })
  writeFileSync(join(modules, '@test/pkg/package.json'), '{ "name": "@test/pkg", "version": "1.2.4" }\n')
  assert.throws(() => applyPatchSet(patches, modules), /written for @test\/pkg@1\.2\.3, found @test\/pkg@1\.2\.4/)
})

test('a declared output hash that does not match is refused', { skip: !hasGit && 'git is not installed' }, t => {
  const { dir, pkg, patches } = exportedFixture(t)
  const path = join(patches, '02-test-replace-v1.replace.json')
  const json = JSON.parse(readFileSync(path, 'utf8'))
  json.files[0].replace[0].with = 'line 20 (tampered)'
  writeFileSync(path, JSON.stringify(json))
  const modules = join(dir, 'node_modules')
  cpSync(pkg, join(modules, '@test/pkg'), { recursive: true })
  assert.throws(() => applyPatchSet(patches, modules), /02-test-replace-v1\.replace\.json .* lib\/a\.js: patched output has sha256/)
})

test('patch hashes must chain from one patch to the next', { skip: !hasGit && 'git is not installed' }, t => {
  const { patches } = exportedFixture(t)
  const path = join(patches, '02-test-replace-v1.replace.json')
  const json = JSON.parse(readFileSync(path, 'utf8'))
  json.files[0].beforeSHA256 = sha256(ORIGINAL['lib/a.js'])
  writeFileSync(path, JSON.stringify(json))
  assert.throws(() => readPatchSet(patches), /lib\/a\.js: Before-SHA256 does not continue/)
})

test('pristine pins are the first Before-SHA256 of every file', { skip: !hasGit && 'git is not installed' }, t => {
  const { patches } = exportedFixture(t)
  const pins = pristinePins(readPatchSet(patches))
  assert.deepEqual([...pins.keys()], ['lib/a.js', 'lib/crlf.js', 'lib/tail.js'])
  assert.equal(pins.get('lib/a.js'), sha256(ORIGINAL['lib/a.js']))
})

test('hunks apply only where line numbers and context match exactly', () => {
  const diff = { oldMissingNewline: false, newMissingNewline: false, hunks: [{ oldStart: 2, oldCount: 3, newStart: 2, newCount: 3, lines: [
    { op: ' ', content: 'b' }, { op: '-', content: 'c' }, { op: '+', content: 'C' }, { op: ' ', content: 'd' }] }] }
  assert.equal(applyDiff('t', 'a\nb\nc\nd\ne\n', diff), 'a\nb\nC\nd\ne\n')
  // 同样的内容挪了一行：不找偏移，直接失败。
  assert.throws(() => applyDiff('t', 'x\na\nb\nc\nd\ne\n', diff), /does not match line 2/)
  assert.throws(() => applyDiff('t', 'a\nb\nc\nd', diff), /end-of-file newline/)
})

test('replace steps must match exactly once', () => {
  assert.equal(applyReplace('t', 'a $& b', [{ find: '$&', with: '$1' }]), 'a $1 b')
  assert.throws(() => applyReplace('t', 'a b a', [{ find: 'a', with: 'x' }]), /step 1 must match exactly once \(found 2\)/)
  assert.throws(() => applyReplace('t', 'a b', [{ find: 'b', with: 'c' }, { find: 'b', with: 'd' }]), /step 2 must match exactly once \(found 0\)/)
})

test('malformed patch files are rejected', () => {
  const header = `Patch-Id: x-v1\nPackage: p\nVersion: 1\nFile: lib/a.js\nBefore-SHA256: ${'a'.repeat(64)}\nAfter-SHA256: ${'b'.repeat(64)}\n\n`
  const body = 'diff --git a/lib/a.js b/lib/a.js\n--- a/lib/a.js\n+++ b/lib/a.js\n@@ -1 +1 @@\n-a\n+b\n'
  assert.equal(parsePatch('01-x-v1.patch', header + body).files[0].file, 'lib/a.js')
  assert.throws(() => parsePatch('01-y-v1.patch', header + body), /file name must be NN-x-v1/)
  assert.throws(() => parsePatch('01-x-v1.patch', header + body.replace('lib/a.js b/lib/a.js', 'lib/b.js b/lib/b.js').replace(/lib\/a\.js/g, 'lib/b.js')), /do not match the diffed files/)
  assert.throws(() => parsePatch('01-x-v1.patch', header + body.replace('@@ -1 +1 @@', '@@ -1,2 +1 @@')), /ends early/)
  assert.throws(() => parsePatch('01-x-v1.patch', header + body.replace('--- a/lib/a.js', '--- /dev/null')), /only in-place edits/)
  assert.throws(() => parsePatch('01-x-v1.patch', header.replace('File: lib/a.js', 'File: ../a.js') + body.replace(/lib\/a\.js/g, '../a.js')), /expected "diff --git|bad file path/)
})

test('a patch directory holds only numbered patch files', t => {
  const dir = temporary(t)
  writeFileSync(join(dir, 'notes.txt'), '')
  assert.throws(() => readPatchSet(dir), /unexpected files notes\.txt/)
})

// 仓库里的补丁：格式和哈希链有效；入库的目标文件逐个对上首个改前哈希；git apply 与本脚本逐字节一致。
for (const set of PATCH_SETS) {
  test(`${set.name}: checked-in patches parse, chain and match the checkout`, { skip: !hasGit && set.target && 'git is not installed' }, t => {
    const patches = readPatchSet(join(root, set.patches))
    assert.ok(patches.length > 0)
    if (!set.target) return
    for (const [file, expected] of pristinePins(patches)) assert.equal(sha256(readFileSync(join(root, set.target, file))), expected, file)
    const dir = temporary(t)
    const viaGit = join(dir, 'git'), modules = join(dir, 'node_modules')
    cpSync(join(root, set.target), viaGit, { recursive: true, filter: path => !/[\\/]patches([\\/]|$)/.test(path.slice(join(root, set.target).length)) })
    cpSync(viaGit, join(modules, patches[0].package), { recursive: true })
    const records = applyPatchSet(join(root, set.patches), modules)
    for (const name of readdirSync(join(root, set.patches)).sort()) {
      if (name.endsWith('.patch')) git(viaGit, 'apply', '--whitespace=nowarn', join(root, set.patches, name))
      else for (const entry of parsePatch(name, readFileSync(join(root, set.patches, name), 'utf8')).files)
        writeFileSync(join(viaGit, entry.file), applyReplace(name, readFileSync(join(viaGit, entry.file), 'utf8'), entry.replace))
    }
    for (const file of new Set(records.map(row => row.file)))
      assert.equal(sha256(readFileSync(join(viaGit, file))), sha256(readFileSync(join(modules, patches[0].package, file))), file)
  })
}

function exportedFixture(t) {
  const dir = temporary(t)
  const pkg = join(dir, 'pkg'), patches = join(dir, 'patches'), work = join(dir, 'work')
  writeTree(pkg, ORIGINAL)
  mkdirSync(patches)
  createWorkdir(patches, pkg, work)
  writeTree(work, EDITED)
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', '01-test-edit-v1.patch')
  writeFileSync(join(work, 'lib/a.js'), EDITED['lib/a.js'].replace('line twenty', 'line 20 (school)'))
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', '02-test-replace-v1.replace.json')
  writeFileSync(join(patches, '01-test-edit-v1.patch'), 'Patch-Id: test-edit-v1\n\nWhy.\n')
  writeFileSync(join(patches, '02-test-replace-v1.replace.json'), JSON.stringify({ id: 'test-replace-v1', package: '@test/pkg', version: '1.2.3', description: ['minified'],
    files: [{ file: 'lib/a.js', beforeSHA256: '0'.repeat(64), afterSHA256: '0'.repeat(64), replace: [{ find: 'line twenty', with: 'line 20 (school)' }] }] }))
  exportWorkdir(work, patches)
  return { dir, pkg, patches, work }
}

test('workdir stops at a patch that no longer applies and says how to continue', { skip: !hasGit && 'git is not installed' }, t => {
  const { dir, pkg, patches } = exportedFixture(t)
  writeFileSync(join(pkg, 'lib/crlf.js'), 'one\r\nzwei\r\nthree\r\n')
  assert.throws(() => createWorkdir(patches, pkg, join(dir, 'upgrade')), /01-test-edit-v1\.patch does not apply cleanly .*\n[\s\S]*git add -A && git commit -m 01-test-edit-v1\.patch/)
})
