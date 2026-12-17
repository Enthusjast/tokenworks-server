import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import semver from 'semver'

const root = new URL('../', import.meta.url)
const edition = fileURLToPath(new URL('../../../', root))
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const lock = JSON.parse(readFileSync(join(edition, 'desktop.lock.json'), 'utf8'))
const upstream = process.env.TOKENWORKS_UPSTREAM_ROOT
assert.ok(upstream, 'Set TOKENWORKS_UPSTREAM_ROOT to the pinned official checkout')
assert.equal(execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), lock.commit)
// Compare against the pinned source plus the reviewed school patch, without
// changing the checkout's index or accepting unrelated dependency edits.
const temporary = mkdtempSync(join(tmpdir(), 'tokenworks-dependency-index-'))
try {
  const options = { env: { ...process.env, GIT_INDEX_FILE: join(temporary, 'index') } }
  execFileSync('git', ['-C', upstream, 'read-tree', lock.commit], options)
  execFileSync('git', ['-C', upstream, 'apply', '--cached', join(edition, 'edition/desktop/deepseek.patch')], options)
  execFileSync('git', ['-C', upstream, 'diff', '--exit-code', '--', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json'], options)
} finally {
  rmSync(temporary, { recursive: true })
}
for (const [name, version] of Object.entries(manifest.devDependencies)) {
  const installed = JSON.parse(readFileSync(join(edition, 'node_modules', name, 'package.json'), 'utf8'))
  assert.equal(installed.version, version, `${name}: installed development version differs`)
  if (name.startsWith('@deepseek-ai/dsh-') || name === '@deepseek-ai/dsh') assert.equal(version, lock.version, `${name}: mixed DSH baseline`)
  const peer = manifest.peerDependencies[name]
  if (peer) assert.ok(semver.satisfies(version, peer, { includePrerelease: true }), `${name}: outside the declared peer range`)
}
console.log(`Official source, frozen lock and ${Object.keys(manifest.devDependencies).length} development dependencies match the campus baseline.`)
