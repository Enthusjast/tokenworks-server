import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// rewind-cleanup-switch-v1 retired 2026-12-12 with dsh-rewind-plugin 0.28.0.
// Up to 0.23.0 the server-side settings writer (volatileCleanupStore, used by
// `/snapshot-auto-cleanup off`) cleared autoCleanupEnabled when it equalled the
// plugin default (off), so the distribution default (on) came back. 0.28.0
// removed that writer together with the server commands (lib/index.js has no
// volatileCleanupStore, handleSnapshotCleanup or ctx.settings writes). The only
// remaining writer is the settings card, whose autoCleanupEnabledField
// (lib/client.js:2453) always stores { kind: "set", value } — off is kept.
// This module now only guards against the old writer coming back.
export const rewindCleanupPatch = Object.freeze({
  id: 'rewind-cleanup-switch-v1',
  package: 'dsh-rewind-plugin', retiredIn: '0.28.0',
  file: 'lib/index.js',
})
const sha256 = value => createHash('sha256').update(value).digest('hex')
const reintroduced = ['clear.push("autoCleanupEnabled")', 'volatileCleanupStore', 'snapshot-auto-cleanup']

export function assertRewindCleanupRetired(input) {
  const source = input.toString('utf8')
  const found = reintroduced.filter(marker => source.includes(marker))
  if (found.length > 0) throw new Error(`Rewind server writes the cleanup switch again (${found.join(', ')}); review and restore ${rewindCleanupPatch.id}`)
  return { id: rewindCleanupPatch.id, file: rewindCleanupPatch.file, retiredIn: rewindCleanupPatch.retiredIn, checkedSHA256: sha256(input) }
}

export async function checkRewindCleanupRetired(modules) {
  return assertRewindCleanupRetired(await readFile(join(modules, rewindCleanupPatch.package, rewindCleanupPatch.file)))
}
