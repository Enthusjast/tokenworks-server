// 包内清单核对（edition/runtime/cli/lib/verify-package.mjs）：安装脚本、update、doctor --verify 共用的那一份。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_PACKAGE_FILES, packageRelativePath, verifyPackageTree } from '../../edition/runtime/cli/lib/verify-package.mjs'

const module_ = fileURLToPath(new URL('../../edition/runtime/cli/lib/verify-package.mjs', import.meta.url))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function tree(files = { 'bin/tokenworks.mjs': '// cli\n', 'lib/tokenworks/cli.mjs': '// lib\n', 'share/build.json': '{"version":"0.3.4"}\n' }) {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-package-'))
  const manifest = { schemaVersion: 1, version: '0.3.4', target: 'linux-x64', files: [] }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    const bytes = Buffer.from(content)
    writeFileSync(join(root, path), bytes)
    manifest.files.push({ path, bytes: bytes.length, sha256: sha256(bytes) })
  }
  writeFileSync(join(root, 'share', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return { root, manifest, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('a tree that matches its manifest verifies, and the command prints the summary', async () => {
  const t = tree()
  try {
    const result = await verifyPackageTree(t.root)
    assert.equal(result.files, 3)
    assert.equal(result.version, '0.3.4')
    assert.equal(result.target, 'linux-x64')
    const run = spawnSync(process.execPath, [module_, t.root], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(JSON.parse(run.stdout).files, 3)
  } finally { t.cleanup() }
})

test('files outside the manifest, symlinks, missing files and changed bytes are refused', async () => {
  const extra = tree()
  try {
    writeFileSync(join(extra.root, 'bin', 'sneaky'), 'echo pwned\n')
    await assert.rejects(verifyPackageTree(extra.root), error => {
      assert.equal(error.code, 'package-invalid')
      assert.match(error.message, /bin\/sneaky（清单外）/)
      return true
    })
  } finally { extra.cleanup() }

  const link = tree()
  try {
    symlinkSync('/etc/passwd', join(link.root, 'bin', 'passwd'))
    await assert.rejects(verifyPackageTree(link.root), error => { assert.match(error.message, /符号链接/); return true })
  } finally { link.cleanup() }

  // 清单里列了它，磁盘上却是符号链接：同样拒绝。
  const listed = tree()
  try {
    rmSync(join(listed.root, 'lib', 'tokenworks', 'cli.mjs'))
    symlinkSync('/etc/hostname', join(listed.root, 'lib', 'tokenworks', 'cli.mjs'))
    await assert.rejects(verifyPackageTree(listed.root), error => { assert.match(error.message, /符号链接|缺失/); return true })
  } finally { listed.cleanup() }

  const missing = tree()
  try {
    rmSync(join(missing.root, 'lib', 'tokenworks', 'cli.mjs'))
    await assert.rejects(verifyPackageTree(missing.root), error => { assert.match(error.message, /lib\/tokenworks\/cli\.mjs（缺失）/); return true })
  } finally { missing.cleanup() }

  // 长度不变、内容变了：只有摘要能发现。
  const changed = tree()
  try {
    writeFileSync(join(changed.root, 'bin', 'tokenworks.mjs'), '// clX\n')
    await assert.rejects(verifyPackageTree(changed.root), error => { assert.match(error.message, /bin\/tokenworks\.mjs（内容不一致）/); return true })
  } finally { changed.cleanup() }

  const resized = tree()
  try {
    writeFileSync(join(resized.root, 'share', 'build.json'), '{"version":"0.3.4"}\n\n')
    await assert.rejects(verifyPackageTree(resized.root), error => { assert.match(error.message, /share\/build\.json（大小/); return true })
  } finally { resized.cleanup() }
})

test('manifest paths must be relative, unique and well formed', async () => {
  for (const path of ['../escape', '/etc/passwd', 'bin/../../x', 'bin\\tokenworks.mjs', '', 'bin//x', './bin/x', 'C:/x', 'a/./b']) {
    assert.equal(packageRelativePath(path), false, path)
  }
  for (const path of ['bin/tokenworks.mjs', 'lib/tokenworks/cli.mjs', 'share/manifest.json']) assert.equal(packageRelativePath(path), true, path)

  const t = tree()
  try {
    const cases = [
      [{ ...t.manifest, files: [{ path: '../escape', bytes: 1, sha256: 'a'.repeat(64) }] }, /不合法/],
      [{ ...t.manifest, files: [{ path: '/etc/passwd', bytes: 1, sha256: 'a'.repeat(64) }] }, /不合法/],
      [{ ...t.manifest, files: [t.manifest.files[0], t.manifest.files[0]] }, /重复/],
      [{ ...t.manifest, files: [{ ...t.manifest.files[0], bytes: 1.5 }] }, /不合法/],
      [{ ...t.manifest, files: [{ ...t.manifest.files[0], sha256: 'ABC' }] }, /不合法/],
      [{ ...t.manifest, files: 'nope' }, /格式/],
      [{ schemaVersion: 2, files: [] }, /格式/],
      [{ ...t.manifest, files: Array.from({ length: MAX_PACKAGE_FILES + 1 }, () => ({ path: 'x', bytes: 0, sha256: 'a'.repeat(64) })) }, /上限/],
    ]
    for (const [manifest, pattern] of cases) {
      await assert.rejects(verifyPackageTree(t.root, { manifest }), error => {
        assert.equal(error.code, 'package-invalid')
        assert.match(error.message, pattern)
        return true
      })
    }
    await assert.rejects(verifyPackageTree(join(t.root, 'nowhere')), { code: 'package-invalid' })
  } finally { t.cleanup() }
})

test('the command exits non-zero and says why when the tree drifted', () => {
  const t = tree()
  try {
    writeFileSync(join(t.root, 'share', 'extra.json'), '{}\n')
    const run = spawnSync(process.execPath, [module_, t.root], { encoding: 'utf8' })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /清单外/)
    assert.equal(spawnSync(process.execPath, [module_], { encoding: 'utf8' }).status, 2)
  } finally { t.cleanup() }
})
