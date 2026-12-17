import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditDistribution } from '../upstream/audit-eduwork-distribution.mjs'

test('export generates an untracked receipt; later source changes and forbidden files still fail audit', t => {
  const root = mkdtempSync(join(tmpdir(), 'tw-receipt-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '--quiet', root])
  for (const name of ['build/export-desktop-source.mjs', 'upstream/refresh-core-receipt.mjs', 'upstream/audit-eduwork-distribution.mjs']) {
    const target = join(root, 'tools', name)
    mkdirSync(join(target, '..'), { recursive: true })
    cpSync(fileURLToPath(new URL('../' + name, import.meta.url)), target)
  }
  writeFileSync(join(root, '.gitignore'), '.local/\n/source-receipt.json\n')
  writeFileSync(join(root, 'README.md'), 'Fixture source\n')
  writeFileSync(join(root, 'source-reviews.json'), JSON.stringify({ schemaVersion: 1, reviewedCompatibility: [] }))
  writeFileSync(join(root, 'core.lock.json'), JSON.stringify({ repository: 'https://github.com/ecnu/EduWork.git', commit: '1'.repeat(40), sourceFileSetSHA256: '2'.repeat(64) }))
  execFileSync('git', ['-C', root, 'add', '.'])
  writeFileSync(join(root, 'source-receipt.json'), '<<<<<<< stale generated receipt\n')
  execFileSync(process.execPath, [join(root, 'tools/upstream/refresh-core-receipt.mjs'), root, '--edition', 'tokenworks'])
  assert.equal(JSON.parse(readFileSync(join(root, 'source-receipt.json'), 'utf8')).edition, 'tokenworks')
  const snapshot = execFileSync(process.execPath, [join(root, 'tools/build/export-desktop-source.mjs'), root], { encoding: 'utf8' }).trim()
  assert.deepEqual(auditDistribution({ root: snapshot, edition: 'tokenworks', verifyReceipt: true }).errors, [])
  assert.ok(!execFileSync('git', ['-C', root, 'ls-files'], { encoding: 'utf8' }).includes('source-receipt.json'))
  const original = readFileSync(join(snapshot, 'README.md'))
  writeFileSync(join(snapshot, 'README.md'), 'Changed after export\n')
  assert.match(auditDistribution({ root: snapshot, edition: 'tokenworks', verifyReceipt: true }).errors.join('\n'), /Source file set differs/)
  writeFileSync(join(snapshot, 'README.md'), original)
  writeFileSync(join(snapshot, 'private.pem'), 'synthetic fixture, not a key')
  execFileSync(process.execPath, [join(root, 'tools/upstream/refresh-core-receipt.mjs'), snapshot, '--edition', 'tokenworks', '--snapshot'])
  assert.match(auditDistribution({ root: snapshot, edition: 'tokenworks', verifyReceipt: true }).errors.join('\n'), /private.pem: private or generated content/)
})
