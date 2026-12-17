// Run the campus packages that keep their own npm lockfile (Studio, mail, literature, annotation, WeChat, remote access)
// side by side. Each one runs `npm ci` and `npm run check` in its own build directory. Run one after another they took
// about 4.7 minutes of a signed Windows build (job 33314). Each build writes to its own log, printed whole when that
// build finishes, so the job log is not interleaved.
//
// Merge-request checks can reuse a build that already passed on the same machine (`cache`): the key is the staged
// package content plus `salt`, and a hit skips both npm steps. Only checks turn this on; anything that is packaged and
// shipped builds fresh, because unreviewed merge-request code runs on the same runner and could plant an entry.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join } from 'node:path'

/** npm's own CLI next to the running Node, so every build uses the pinned toolchain. */
export const npmCli = join(dirname(process.execPath), process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js')

/** The steps every isolated build runs. */
export const isolatedSteps = [['ci', '--ignore-scripts', '--no-audit', '--no-fund'], ['run', 'check']]

/**
 * How many isolated builds run at once: `TOKENWORKS_CAMPUS_BUILD_CONCURRENCY`, else 3 (fewer on small hosts).
 * @param {NodeJS.ProcessEnv} env - environment to read.
 * @returns {number} a positive count.
 */
export function isolatedBuildConcurrency(env = process.env) {
  const configured = env.TOKENWORKS_CAMPUS_BUILD_CONCURRENCY
  if (configured !== undefined && configured !== '') {
    if (!/^[1-9]\d*$/u.test(configured)) throw Error('TOKENWORKS_CAMPUS_BUILD_CONCURRENCY must be a positive integer')
    return Number(configured)
  }
  return Math.max(1, Math.min(3, availableParallelism() - 1))
}

/** Entries kept per package in the reuse cache; older ones are removed after a new one is stored. */
export const cacheKeep = 2
const PASSED = '.tokenworks-check-passed'

/**
 * Hash a staged package: every file's relative path and content (symlinks by target), in a fixed order.
 * @param {string} root - staged build directory, before `npm ci`.
 * @param {string} salt - anything else the build depends on (toolchain, platform, locked runtime).
 * @returns {string} hex sha256.
 */
export function stagedContentKey(root, salt) {
  const hash = createHash('sha256').update(salt).update('\0')
  const walk = relative => {
    for (const name of readdirSync(join(root, relative)).sort()) {
      const path = relative ? `${relative}/${name}` : name
      const stat = lstatSync(join(root, path))
      if (stat.isDirectory()) walk(path)
      else if (stat.isSymbolicLink()) hash.update(`l\0${path}\0${readlinkSync(join(root, path))}\0`)
      else hash.update(`f\0${path}\0`).update(createHash('sha256').update(readFileSync(join(root, path))).digest()).update('\0')
    }
  }
  walk('')
  return hash.digest('hex')
}

// Windows refuses to rename a directory while another process (Defender, the indexer) still has a file in it open:
// EPERM / EACCES / EBUSY, gone a moment later. Job 39147 failed its whole check on one such rename.
const LOCKED = new Set(['EPERM', 'EACCES', 'EBUSY'])
const RENAME_ATTEMPTS = 5

/**
 * Rename `from` to `to`, retrying briefly while a file inside is locked.
 * @param {string} from
 * @param {string} to
 * @param {{ rename?: typeof renameSync, wait?: (ms: number) => void }} [io] - replaced in tests.
 * @returns {boolean} true once renamed; false if it stayed locked (the caller decides what to do instead).
 */
export function renameWhenUnlocked(from, to, { rename = renameSync, wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } = {}) {
  for (let attempt = 1; ; attempt++) {
    try { rename(from, to); return true } catch (error) {
      if (!LOCKED.has(error.code)) throw error
      if (attempt >= RENAME_ATTEMPTS) return false
      wait(200 * attempt)
    }
  }
}

/**
 * Move a passed build into the cache. Returns the directory the build now lives in.
 * @param {{ rename?: typeof renameSync, wait?: (ms: number) => void }} [io] - replaced in tests.
 */
export function storeInCache(cache, id, key, built, io) {
  mkdirSync(cache.root, { recursive: true })
  const target = join(cache.root, `${id}-${key.slice(0, 20)}`)
  const temporary = `${target}.partial-${randomUUID()}`
  // Moving is instant on the same volume; copying the Studio or mail tree took a minute or two on the dev runner,
  // so copy only across volumes or when the directory stays locked.
  let moved = false
  try { moved = renameWhenUnlocked(built, temporary, io) } catch (error) { if (error.code !== 'EXDEV') throw error }
  if (!moved) cpSync(built, temporary, { recursive: true, verbatimSymlinks: true })
  writeFileSync(join(temporary, PASSED), `${key}\n`)
  rmSync(target, { recursive: true, force: true })
  // Still locked: use the complete copy where it is. It is not found by key next time, and is pruned like any entry.
  if (!renameWhenUnlocked(temporary, target, io)) return temporary
  const entries = readdirSync(cache.root).filter(name => name.startsWith(`${id}-`) && existsSync(join(cache.root, name, PASSED)))
    .map(name => ({ name, time: statSync(join(cache.root, name, PASSED)).mtimeMs })).sort((a, b) => b.time - a.time)
  for (const { name } of entries.slice(cacheKeep)) rmSync(join(cache.root, name), { recursive: true, force: true })
  return target
}

function runStep(npm, build, args, fd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [npm, ...args], { cwd: build.cwd, env: build.env ?? process.env, stdio: ['ignore', fd, fd], windowsHide: true })
    child.once('error', reject)
    child.once('close', (code, signal) => code === 0 ? resolve() : reject(Error(`${build.id}: npm ${args.join(' ')} exited with ${code ?? signal}`)))
  })
}

/**
 * Run every build's steps, at most `concurrency` builds at a time. After the first failure no new build starts;
 * builds already running finish so their logs are complete.
 * @param {readonly { id: string, cwd: string, log: string, env?: NodeJS.ProcessEnv, steps?: readonly (readonly string[])[] }[]} builds
 * @param {{ concurrency?: number, print?: (text: string) => void, npm?: string, cache?: { root: string, salt: string } }} [options]
 *   `npm` replaces npm's CLI script in tests; `cache` reuses builds that already passed (merge-request checks only).
 * @returns {Promise<Map<string, { dir: string, reused: boolean }>>} each build's finished directory (its own `cwd`, or
 *   the cache entry it was moved to or reused from) and whether this run skipped its steps.
 */
export async function runIsolatedBuilds(builds, { concurrency = isolatedBuildConcurrency(), print = text => process.stdout.write(text), npm = npmCli, cache } = {}) {
  const queue = [...builds]
  const failures = []
  const finished = new Map()
  const worker = async () => {
    while (queue.length > 0 && failures.length === 0) {
      const build = queue.shift()
      const key = cache ? stagedContentKey(build.cwd, `${cache.salt}\0${build.id}\0${JSON.stringify(build.steps ?? isolatedSteps)}`) : undefined
      const reusable = key && join(cache.root, `${build.id}-${key.slice(0, 20)}`)
      if (reusable && existsSync(join(reusable, PASSED)) && readFileSync(join(reusable, PASSED), 'utf8').trim() === key) {
        print(`----- ${build.id}: unchanged, reusing the build that passed as ${key.slice(0, 12)} -----\n`)
        finished.set(build.id, { dir: reusable, reused: true })
        continue
      }
      const started = performance.now()
      const fd = openSync(build.log, 'w')
      let failure
      try {
        for (const args of build.steps ?? isolatedSteps) await runStep(npm, build, args, fd)
      } catch (error) { failure = error } finally { closeSync(fd) }
      const seconds = ((performance.now() - started) / 1000).toFixed(1)
      print(`----- ${build.id}: ${failure ? 'FAILED' : 'passed'} in ${seconds}s -----\n${readFileSync(build.log, 'utf8')}\n`)
      if (failure) failures.push(failure)
      else finished.set(build.id, { dir: key ? storeInCache(cache, build.id, key, build.cwd) : build.cwd, reused: false })
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, builds.length) }, worker))
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, failures.map(error => error.message).join('; '))
  return finished
}
