// Session browser profiles hold cookies, signed-in sessions, history and cache. Nothing tells this plugin
// that a Session was deleted, so profiles are aged out instead: each launch stamps the profile directory,
// and a sweep at start removes the ones not launched for RETENTION_DAYS.
import path from 'node:path'
import { lstat, readdir, rm, utimes } from 'node:fs/promises'

export const RETENTION_DAYS = 30
const PROFILE_NAME = /^[0-9a-f]{64}$/

/** Mark a profile as used now. Chromium does not reliably touch the directory itself. */
export async function stampProfile(profile, now = new Date()) {
  try { await utimes(profile, now, now) } catch {}
}

/**
 * Remove session profiles last used before the retention window.
 * @param {string} root - The `sessions` directory holding one directory per session profile.
 * @param {{ now?: number, retentionDays?: number, inUse?: (profile: string) => boolean }} [options]
 * @returns {Promise<number>} How many profiles were removed.
 */
export async function sweepProfiles(root, { now = Date.now(), retentionDays = RETENTION_DAYS, inUse = () => false } = {}) {
  let names
  try { names = await readdir(root) } catch { return 0 }
  const cutoff = now - retentionDays * 86_400_000
  let removed = 0
  for (const name of names) {
    // Only directories this plugin created: a 64-hex name, a real directory, not a link.
    if (!PROFILE_NAME.test(name)) continue
    const profile = path.join(root, name)
    try {
      const stat = await lstat(profile)
      if (!stat.isDirectory() || stat.mtimeMs >= cutoff || inUse(profile)) continue
      await rm(profile, { recursive: true, force: true })
      removed += 1
    } catch {}
  }
  return removed
}
