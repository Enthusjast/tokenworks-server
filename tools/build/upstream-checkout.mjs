#!/usr/bin/env node
// 把 desktop.lock.json 锁定的官方提交检出到一个新目录。原先在 tools/Build-Desktop.ps1、ci/build-official-test.sh、
// ci/build-desktop-release.sh 各写一份（审计 1215 R6），这里是唯一的一份。
//
//   node tools/build/upstream-checkout.mjs --dest <目录> --mirror <本机裸镜像> [--root <仓库根>]
//   node tools/build/upstream-checkout.mjs --dest <目录> --direct
//   node tools/build/upstream-checkout.mjs --dest <目录> --from <本机已有的官方仓库> [--copy-downloads]
//   成功时 stdout 只输出检出的提交号。<目录> 必须还不存在（调用方负责先删旧的）。
//
// --mirror：CI 的做法。锁定提交从本机裸镜像克隆，镜像里没有这个提交时才向官方仓库拉，HTTP/1.1、最多 4 次、
//   间隔 20/40/60 秒（签名机夜里直连 GitHub 屡被重置：nightly 作业 47331、47472、47800）。镜像的位置由调用方给：
//   各台机器、受保护与未受保护的作业各用各的，本模块不猜默认值，也从不删除镜像。
// --direct：没有构建根的本机开发，直接 init + fetch 到 <目录>。
// --from：从本机已有的官方仓库克隆（原 OFFICIAL_SOURCE_CHECKOUT），--copy-downloads 再拷它已下载的运行时。
// 三种方式最后都核对检出的提交号等于锁定提交：镜像或本机仓库改不了源码。
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultRoot, readLock } from './lock.mjs'

export const FETCH_ATTEMPTS = 4
const DOWNLOADS = join('apps', 'desktop', '.desktop-build', 'downloads')

// 有副作用的 git 命令输出都走 stderr：stdout 只留给结果。
// quiet：预期可能失败、失败了另有处理的命令，不打它的报错。
export function runGit(args, { capture = false, quiet = false } = {}) {
  const result = spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', capture ? 'pipe' : 2, quiet ? 'ignore' : 2] })
  if (result.error) throw result.error
  return { status: result.status, stdout: capture ? result.stdout.trim() : '' }
}

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function must(result, message) {
  if (result.status !== 0) throw new Error(message)
  return result
}

function fetchPinned(repository, commit, { git, sleep, log }) {
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    if (git(['-C', repository, '-c', 'http.version=HTTP/1.1', 'fetch', '--quiet', '--depth=1', 'origin', commit]).status === 0) return
    if (attempt < FETCH_ATTEMPTS) {
      log(`Fetching the official commit failed (attempt ${attempt} of ${FETCH_ATTEMPTS}); retrying`)
      sleep(20_000 * attempt)
    }
  }
  throw new Error('Pinned source fetch failed')
}

export function checkoutPinned({ dest, lock, mirror, direct = false, from, copyDownloads = false, git = runGit, sleep = sleepSync, log = message => console.error(message) }) {
  if ([mirror, direct || undefined, from].filter(Boolean).length !== 1) throw new Error('Pass exactly one of --mirror, --direct or --from')
  if (copyDownloads && !from) throw new Error('--copy-downloads only applies to --from')
  dest = resolve(dest)
  if (existsSync(dest)) throw new Error(`Checkout destination already exists: ${dest}`)
  const { commit, repository } = lock
  const branch = `tokenworks-pinned-${commit}`
  const deps = { git, sleep, log }

  if (mirror) {
    mirror = resolve(mirror)
    if (existsSync(mirror) && !statSync(mirror).isDirectory()) throw new Error(`Upstream mirror path is not a directory: ${mirror}`)
    if (!existsSync(join(mirror, 'HEAD'))) {
      mkdirSync(mirror, { recursive: true })
      must(git(['init', '--bare', '--quiet', mirror]), 'Official source mirror init failed')
    }
    if (git(['-C', mirror, 'remote', 'set-url', 'origin', repository], { quiet: true }).status !== 0) {
      must(git(['-C', mirror, 'remote', 'add', 'origin', repository]), 'Official source mirror setup failed')
    }
    // 只认值：固定分支存在但指向别的提交（被改过或旧版写坏）时也重新拉。
    const pinned = git(['-C', mirror, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { capture: true })
    if (pinned.status !== 0 || pinned.stdout !== commit) {
      fetchPinned(mirror, commit, deps)
      must(git(['-C', mirror, 'update-ref', `refs/heads/${branch}`, commit]), 'Official source mirror update failed')
    }
    must(git(['clone', '--quiet', '--no-checkout', '--no-hardlinks', '--single-branch', '--branch', branch, mirror, dest]), 'Official source clone failed')
  } else if (direct) {
    must(git(['init', '--quiet', dest]), 'Official source clone failed')
    must(git(['-C', dest, 'remote', 'add', 'origin', repository]), 'Official source clone failed')
    fetchPinned(dest, commit, deps)
  } else {
    from = resolve(from)
    must(git(['clone', '--quiet', '--no-checkout', '--no-hardlinks', from, dest]), 'Official source clone failed')
  }
  must(git(['-C', dest, 'checkout', '--quiet', '--detach', commit]), 'Pinned source checkout failed')
  const head = git(['-C', dest, 'rev-parse', 'HEAD'], { capture: true })
  if (head.status !== 0 || head.stdout !== commit) throw new Error('Official checkout does not match desktop.lock.json')
  if (copyDownloads) {
    const source = join(from, DOWNLOADS)
    if (!existsSync(source)) throw new Error(`No downloaded runtimes in ${source}`)
    cpSync(source, join(dest, DOWNLOADS), { recursive: true })
  }
  return commit
}

function main(argv) {
  const options = {}
  let root = defaultRoot
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dest') options.dest = argv[++i]
    else if (arg === '--mirror') options.mirror = argv[++i]
    else if (arg === '--from') options.from = argv[++i]
    else if (arg === '--direct') options.direct = true
    else if (arg === '--copy-downloads') options.copyDownloads = true
    else if (arg === '--root') root = resolve(argv[++i] ?? '')
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (!options.dest) throw new Error('Usage: node tools/build/upstream-checkout.mjs --dest <dir> (--mirror <dir> | --direct | --from <dir> [--copy-downloads]) [--root <dir>]')
  process.stdout.write(`${checkoutPinned({ ...options, lock: readLock(root) })}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exit(1) }
}
