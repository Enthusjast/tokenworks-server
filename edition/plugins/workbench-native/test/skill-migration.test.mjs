import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateLegacySkills } from '../lib/skill-migration.js'

class SkillStoreError extends Error {
  constructor(code) { super(code); this.name = 'SkillStoreError'; this.code = code }
}

async function homes(t) {
  const root = await mkdtemp(join(tmpdir(), 'tw-skills-')), home = join(root, 'new'), old = join(root, 'old')
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(home); await mkdir(join(old, 'skills'), { recursive: true })
  return { home, old }
}
const skill = async (old, name, body = `---\nname: ${name}\ndescription: d\n---\nx\n`) => {
  await mkdir(join(old, 'skills', name)); await writeFile(join(old, 'skills', name, 'SKILL.md'), body)
}

test('old personal skills go through the skill manager once; existing names stay as they are', async t => {
  const { home, old } = await homes(t)
  await skill(old, 'notes'); await skill(old, 'grading'); await skill(old, 'broken')
  await mkdir(join(old, 'skills', '.system'))
  await writeFile(join(old, 'skills', 'single.md'), '---\nname: single\ndescription: d\n---\nx\n')
  await writeFile(join(old, 'skills', 'readme.txt'), 'not a skill')
  const seen = []
  const importDirectory = async path => {
    const name = path.split(/[\\/]/).pop()
    seen.push([name, (await readFile(join(path, 'SKILL.md'), 'utf8')).includes(`name: ${name}`)])
    if (name === 'grading') throw new SkillStoreError('skill_exists')
    if (name === 'broken') throw new SkillStoreError('skill_definition_invalid')
  }
  const logs = []
  const result = await migrateLegacySkills({ home, findSource: async () => old, importDirectory, log: line => logs.push(line) })
  assert.deepEqual(result, { imported: 2, present: 1, skipped: 1, failed: 0 })
  assert.deepEqual(seen, [['broken', true], ['grading', true], ['notes', true], ['single', true]])
  assert.match(logs[0], /skills imported=2 present=1 skipped=1 failed=0/)
  // The single-file copy is gone and the old folder is untouched.
  assert.deepEqual((await readdir(home)).filter(name => name.startsWith('.skill-migration-')), [])
  assert.deepEqual((await readdir(join(old, 'skills'))).sort(), ['.system', 'broken', 'grading', 'notes', 'readme.txt', 'single.md'])
  assert.equal(await migrateLegacySkills({ home, findSource: async () => old, importDirectory }), null)
  assert.equal(seen.length, 4)
})

test('a read or write failure is tried again on later starts, at most three times', async t => {
  const { home, old } = await homes(t)
  await skill(old, 'notes')
  let calls = 0
  const importDirectory = async () => { calls++; throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }
  for (let run = 0; run < 3; run++) assert.equal((await migrateLegacySkills({ home, findSource: async () => old, importDirectory })).failed, 1)
  assert.equal(await migrateLegacySkills({ home, findSource: async () => old, importDirectory }), null)
  assert.equal(calls, 3)
  assert.equal(JSON.parse(await readFile(join(home, '.tokenworks-skill-migration.json'), 'utf8')).done, true)
})

test('without old data nothing is recorded; an old home without skills is done at once', async t => {
  const { home, old } = await homes(t)
  const importDirectory = async () => assert.fail('nothing to import')
  assert.equal(await migrateLegacySkills({ home, findSource: async () => null, importDirectory }), null)
  await assert.rejects(readFile(join(home, '.tokenworks-skill-migration.json'), 'utf8'), { code: 'ENOENT' })
  await rm(join(old, 'skills'), { recursive: true })
  assert.deepEqual(await migrateLegacySkills({ home, findSource: async () => old, importDirectory }), { imported: 0, present: 0, skipped: 0, failed: 0 })
  assert.equal(await migrateLegacySkills({ home, findSource: async () => old, importDirectory }), null)
})
