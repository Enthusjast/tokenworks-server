import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RETENTION_DAYS, stampProfile, sweepProfiles } from '../lib/profile-cleanup.js'

const DAY = 86_400_000
const name = letter => letter.repeat(64)
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tw-browser-profiles-'))
  const make = (entry, ageDays) => {
    const dir = join(root, entry)
    mkdirSync(dir)
    writeFileSync(join(dir, 'Cookies'), 'x')
    const at = new Date(Date.now() - ageDays * DAY)
    utimesSync(dir, at, at)
    return dir
  }
  return { root, make }
}

test('profiles not launched within the retention window are removed, recent ones stay', async () => {
  const { root, make } = fixture()
  const old = make(name('a'), RETENTION_DAYS + 1), recent = make(name('b'), RETENTION_DAYS - 1)
  assert.equal(await sweepProfiles(root), 1)
  assert.equal(existsSync(old), false)
  assert.equal(existsSync(recent), true)
})

test('a profile in use, a foreign directory, a file and a link are never removed', async t => {
  const { root, make } = fixture()
  const busy = make(name('c'), 90), foreign = make('not-a-profile', 90)
  const outside = mkdtempSync(join(tmpdir(), 'tw-browser-outside-'))
  writeFileSync(join(outside, 'keep'), 'x')
  const file = join(root, name('d'))
  writeFileSync(file, 'x'); utimesSync(file, new Date(0), new Date(0))
  let linked = true
  try { symlinkSync(outside, join(root, name('e')), 'dir') } catch { linked = false }
  assert.equal(await sweepProfiles(root, { inUse: profile => profile === busy }), 0)
  for (const kept of [busy, foreign, file, join(outside, 'keep')]) assert.equal(existsSync(kept), true, kept)
  if (!linked) t.diagnostic('symlinks unavailable here; link case not exercised')
})

test('stamping a profile keeps it; a missing root or profile is not an error', async () => {
  const { root, make } = fixture()
  const used = make(name('f'), 90)
  await stampProfile(used)
  assert.equal(await sweepProfiles(root), 0)
  assert.equal(existsSync(used), true)
  assert.equal(await sweepProfiles(join(root, 'missing')), 0)
  await stampProfile(join(root, 'missing'))
})
