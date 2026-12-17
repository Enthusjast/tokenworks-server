import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The official runtime preparation refuses to download Electron unless desktop.lock.json pins the SHA-256 of the
// archive for the version the patch installs (audit 2026-11-24 S1). Keep the two in step.
const root = new URL('../../', import.meta.url)
const lock = JSON.parse(readFileSync(new URL('desktop.lock.json', root), 'utf8'))
const patch = readFileSync(new URL('edition/desktop/deepseek.patch', root), 'utf8')

test('desktop.lock.json pins the Electron version the patch installs, for every packaged target', () => {
  // DSH 0.3.0-rc.1 already locks the pinned Electron, so the patch may leave pnpm-lock.yaml's entry alone;
  // whatever Electron entry it writes must be exactly the pinned version.
  const installed = [...patch.matchAll(/^\+  electron@(\d+\.\d+\.\d+):$/gm)].map(match => match[1])
  assert.ok(installed.length <= 1 && installed.every(version => version === lock.electron),
    `the patch may only change pnpm-lock.yaml to the pinned Electron version, got ${installed.join(', ') || 'none'}`)
  assert.deepEqual(Object.keys(lock.electronSHA256).sort(), ['darwin-arm64', 'linux-x64', 'win32-x64'])
  for (const value of Object.values(lock.electronSHA256)) assert.match(value, /^[0-9a-f]{64}$/)
  assert.equal(new Set(Object.values(lock.electronSHA256)).size, 3)
})

test('the patched runtime preparation passes the pinned checksum to the Electron download', () => {
  assert.match(patch, /^\+function tokenworksElectronChecksums\(/m)
  assert.match(patch, /^\+ +\(\) => downloadArtifact\(\{[^\n]*\.\.\.tokenworksElectronChecksums\(version, platform, arch\) \}\)\)$/m)
})
