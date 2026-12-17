import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { isolatedBuildConcurrency, renameWhenUnlocked, runIsolatedBuilds, stagedContentKey, storeInCache } from '../build/run-isolated-builds.mjs'

// Stands in for npm's CLI: records start and end times, prints its arguments, fails for "fail".
const fakeNpm = `
const { appendFileSync } = require('node:fs')
const id = process.cwd().split(/[\\\\/]/).pop()
appendFileSync(process.env.TRACE, JSON.stringify({ id, at: 'start', time: Date.now() }) + '\\n')
setTimeout(() => {
  console.log('npm ' + process.argv.slice(2).join(' ') + ' in ' + id)
  appendFileSync(process.env.TRACE, JSON.stringify({ id, at: 'end', time: Date.now() }) + '\\n')
  process.exit(id === 'fail' ? 3 : 0)
}, 150)
`

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'isolated-builds-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const npm = join(directory, 'npm.cjs')
  writeFileSync(npm, fakeNpm)
  process.env.TRACE = join(directory, 'trace.jsonl')
  writeFileSync(process.env.TRACE, '')
  const build = id => ({ id, cwd: directory, log: join(directory, `${id}.log`), env: { ...process.env }, steps: [['ci'], ['run', 'check']] })
  return { directory, npm, build }
}

test('runs builds side by side up to the limit and prints each log whole', async t => {
  const { npm, build, directory } = fixture(t)
  const printed = []
  const builds = ['a', 'b', 'c'].map(id => {
    const one = build(id)
    one.cwd = join(directory, id)
    mkdirSync(one.cwd)
    return one
  })
  await runIsolatedBuilds(builds, { concurrency: 2, npm, print: text => printed.push(text) })
  const trace = readFileSync(process.env.TRACE, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  let running = 0
  let most = 0
  for (const event of trace.sort((x, y) => x.time - y.time || (x.at === 'end' ? -1 : 1))) {
    running += event.at === 'start' ? 1 : -1
    most = Math.max(most, running)
  }
  assert.equal(most, 2)
  assert.equal(printed.length, 3)
  for (const text of printed) {
    assert.match(text, /^----- [abc]: passed in \d+\.\ds -----\n/u)
    assert.match(text, /npm ci in .*\nnpm run check in /u)
  }
})

test('stops starting builds after a failure and reports it', async t => {
  const { npm, build } = fixture(t)
  const fail = build('fail')
  fail.cwd = join(fail.cwd, 'fail')
  mkdirSync(fail.cwd)
  const later = build('later')
  const printed = []
  await assert.rejects(runIsolatedBuilds([fail, later], { concurrency: 1, npm, print: text => printed.push(text) }), /fail: npm ci exited with 3/u)
  assert.equal(printed.length, 1)
  assert.match(printed[0], /^----- fail: FAILED/u)
  assert.doesNotMatch(readFileSync(fail.log, 'utf8'), /run check/u)
})

test('reads the concurrency from the environment', () => {
  assert.equal(isolatedBuildConcurrency({ TOKENWORKS_CAMPUS_BUILD_CONCURRENCY: '5' }), 5)
  assert.throws(() => isolatedBuildConcurrency({ TOKENWORKS_CAMPUS_BUILD_CONCURRENCY: '0' }), /positive integer/u)
  const fallback = isolatedBuildConcurrency({})
  assert.ok(fallback >= 1 && fallback <= 3)
})

test('a merge-request check reuses a build that passed with the same content and rebuilds when it changes', async t => {
  const { npm, build, directory } = fixture(t)
  const cache = { root: join(directory, 'cache'), salt: 'node-x' }
  const staged = id => {
    const one = build(id)
    one.cwd = join(directory, 'stage', id)
    mkdirSync(one.cwd, { recursive: true })
    writeFileSync(join(one.cwd, 'package.json'), '{"name":"pkg"}')
    return one
  }
  const runs = () => readFileSync(process.env.TRACE, 'utf8').trim().split('\n').filter(Boolean).filter(line => JSON.parse(line).at === 'start').length
  const printed = []
  const first = await runIsolatedBuilds([staged('pkg')], { concurrency: 1, npm, cache, print: text => printed.push(text) })
  assert.equal(runs(), 2)
  const stored = first.get('pkg').dir
  assert.equal(first.get('pkg').reused, false)
  assert.ok(stored.startsWith(cache.root))
  // The build was moved, not copied, into the cache.
  assert.equal(existsSync(join(directory, 'stage', 'pkg')), false)
  assert.match(readFileSync(join(stored, 'package.json'), 'utf8'), /pkg/)
  // Same content: no npm step runs, the stored build is handed back.
  rmSync(join(directory, 'stage'), { recursive: true })
  const second = await runIsolatedBuilds([staged('pkg')], { concurrency: 1, npm, cache, print: text => printed.push(text) })
  assert.equal(runs(), 2)
  assert.deepEqual(second.get('pkg'), { dir: stored, reused: true })
  assert.match(printed.at(-1), /^----- pkg: unchanged, reusing/u)
  // A changed file, or another toolchain salt, builds again.
  rmSync(join(directory, 'stage'), { recursive: true })
  const changed = staged('pkg')
  writeFileSync(join(changed.cwd, 'index.js'), 'changed')
  assert.notEqual((await runIsolatedBuilds([changed], { concurrency: 1, npm, cache, print: () => {} })).get('pkg').dir, stored)
  assert.equal(runs(), 4)
  rmSync(join(directory, 'stage'), { recursive: true })
  await runIsolatedBuilds([staged('pkg')], { concurrency: 1, npm, cache: { ...cache, salt: 'node-y' }, print: () => {} })
  assert.equal(runs(), 6)
  // Only the newest entries are kept.
  assert.equal(readdirSync(cache.root).filter(name => name.startsWith('pkg-')).length, 2)
})

test('a failed build is not stored for reuse, and without a cache the build directory is returned as is', async t => {
  const { npm, build, directory } = fixture(t)
  const cache = { root: join(directory, 'cache'), salt: 's' }
  const fail = build('fail')
  fail.cwd = join(directory, 'fail')
  mkdirSync(fail.cwd)
  await assert.rejects(runIsolatedBuilds([fail], { concurrency: 1, npm, cache, print: () => {} }))
  assert.equal(existsSync(cache.root) ? readdirSync(cache.root).length : 0, 0)
  const plain = build('plain')
  plain.cwd = join(directory, 'plain')
  mkdirSync(plain.cwd)
  assert.deepEqual((await runIsolatedBuilds([plain], { concurrency: 1, npm, print: () => {} })).get('plain'), { dir: plain.cwd, reused: false })
})

test('the content key covers paths, contents and the salt', t => {
  const { directory } = fixture(t)
  const root = join(directory, 'tree')
  mkdirSync(join(root, 'sub'), { recursive: true })
  writeFileSync(join(root, 'sub/a.txt'), 'a')
  const key = stagedContentKey(root, 's')
  assert.equal(stagedContentKey(root, 's'), key)
  assert.notEqual(stagedContentKey(root, 't'), key)
  writeFileSync(join(root, 'sub/a.txt'), 'b')
  assert.notEqual(stagedContentKey(root, 's'), key)
  writeFileSync(join(root, 'sub/a.txt'), 'a')
  writeFileSync(join(root, 'b.txt'), '')
  assert.notEqual(stagedContentKey(root, 's'), key)
})

const locked = code => Object.assign(Error(`${code}: locked`), { code })

test('a rename blocked by a briefly locked file is retried, other errors are not', () => {
  const waits = []
  let calls = 0
  assert.equal(renameWhenUnlocked('a', 'b', { rename: () => { if (++calls < 3) throw locked('EPERM') }, wait: ms => waits.push(ms) }), true)
  assert.deepEqual(waits, [200, 400])
  assert.equal(renameWhenUnlocked('a', 'b', { rename: () => { throw locked('EBUSY') }, wait: () => {} }), false)
  assert.throws(() => renameWhenUnlocked('a', 'b', { rename: () => { throw locked('ENOENT') }, wait: () => {} }), /ENOENT/)
})

test('a build that stays locked is copied into the cache instead of failing the check (job 39147)', t => {
  const directory = mkdtempSync(join(tmpdir(), 'isolated-cache-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const built = join(directory, 'built')
  mkdirSync(join(built, 'lib'), { recursive: true })
  writeFileSync(join(built, 'lib', 'index.js'), 'ok')
  const cache = { root: join(directory, 'cache'), salt: 's' }
  const io = { rename: () => { throw locked('EPERM') }, wait: () => {} }
  const dir = storeInCache(cache, 'annotation', 'k'.repeat(40), built, io)
  assert.equal(readFileSync(join(dir, 'lib', 'index.js'), 'utf8'), 'ok')
  assert.ok(existsSync(join(built, 'lib', 'index.js')), 'the original stays where it was')
  assert.ok(dir.startsWith(join(cache.root, 'annotation-')))
})
