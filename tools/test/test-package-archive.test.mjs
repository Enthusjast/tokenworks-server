import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('archive-only retains Windows and unsigned Linux test packages without cloud access', () => {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-archive-'))
  try {
    const output = join(root, 'output'), archive = join(root, 'archive')
    mkdirSync(join(output, 'publish'), { recursive: true })
    const version = '0.2.108-test.20261105.123'
    const files = [`TokenWorks-Dev-${version}-win-x64-unsigned.exe`, `TokenWorks-Dev-${version}-linux-x86_64-unsigned.AppImage`]
    writeFileSync(join(output, 'version.txt'), version)
    for (const file of files) writeFileSync(join(output, 'publish', file), 'synthetic installer bytes')
    execFileSync('pwsh', ['-NoProfile', '-File', fileURLToPath(new URL('../../ci/upload-release.ps1', import.meta.url)), '-Output', output, '-ArchiveOnly', '-RequireUpload'], {
      env: { ...process.env, RELEASE_ARCHIVE: archive, RCLONE_REMOTE: 'intentionally-unconfigured-test-remote' }, windowsHide: true,
    })
    assert.deepEqual(readdirSync(join(archive, version)).sort(), [...files].sort())
    for (const file of files) assert.equal(readFileSync(join(archive, version, file), 'utf8'), 'synthetic installer bytes')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
