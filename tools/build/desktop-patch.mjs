#!/usr/bin/env node
// edition/desktop/deepseek.patch 的合并与核对。
//
// 补丁是一份 diff。两个分支改了官方的同一个源文件时，git 把补丁当普通文本合并，会在 diff 文本上报出一串冲突
//（2026-11-16 两次，各 18 处），而源码本身往往并不冲突。这里换到源码上做三方合并：把合并基点、我方、对方
// 三份补丁各自应用到锁定的官方提交，得到三棵源码树，让 git 合并这三棵树，再按约定的写法重新生成补丁。
//
//   node tools/build/desktop-patch.mjs verify      补丁能应用到锁定提交，且与重新生成的结果逐字节相同
//   node tools/build/desktop-patch.mjs normalize   按重新生成的结果改写补丁（文本合并后区块行号、index 行过期时）
//   node tools/build/desktop-patch.mjs merge       合并进行中、补丁冲突时：按源码合并并写回补丁
//
// 官方检出：--upstream <目录>，或环境变量 TOKENWORKS_UPSTREAM，默认 <仓库>/.local/dsh。只读它的对象库，
// 用临时索引计算，不改它的工作区、索引和分支。--root <目录> 指定本仓根目录（测试用）。
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PATCH = 'edition/desktop/deepseek.patch'
const LOCK = 'desktop.lock.json'
// 补丁的规范写法（AGENTS.md「改官方底座」）：git diff --cached --abbrev=10 <锁定提交>。
// 其余选项固定为 git 的默认值，免得个人或机器上的 git 配置改变输出。
const DIFF = ['-c', 'core.quotePath=true', '-c', 'diff.renames=true', '-c', 'diff.algorithm=myers', '-c', 'diff.noprefix=false',
  '-c', 'diff.mnemonicPrefix=false', '-c', 'diff.context=3', '-c', 'diff.interHunkContext=0',
  'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--abbrev=10']
const IDENTITY = ['-c', 'user.name=desktop-patch', '-c', 'user.email=desktop-patch@example.invalid']

class PatchError extends Error {}

function git(cwd, args, { input, env, allowFailure = false } = {}) {
  const result = spawnSync('git', ['-C', cwd, ...args], { input, env: env ? { ...process.env, ...env } : process.env, maxBuffer: 256 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0 && !allowFailure) throw new PatchError(`git ${args.filter(arg => !arg.startsWith('user.')).slice(0, 4).join(' ')} 失败：${result.stderr.toString().trim()}`)
  return result
}
const text = result => result.stdout.toString().trim()

/** 把一份补丁应用到锁定提交，返回得到的源码树。用临时索引，不碰官方检出的工作区。 */
export function patchedTree(upstream, lock, patch) {
  const scratch = mkdtempSync(join(tmpdir(), 'tw-desktop-patch-'))
  try {
    const env = { GIT_INDEX_FILE: join(scratch, 'index') }
    git(upstream, ['read-tree', lock], { env })
    const applied = git(upstream, ['apply', '--cached', '--whitespace=nowarn', '-'], { input: patch, env, allowFailure: true })
    if (applied.status !== 0) throw new PatchError(`补丁不能应用到锁定提交 ${lock.slice(0, 10)}：\n${applied.stderr.toString().trim()}`)
    return text(git(upstream, ['write-tree'], { env }))
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}

/** 锁定提交到一棵源码树的规范补丁。 */
export function canonicalPatch(upstream, lock, tree) {
  return git(upstream, [...DIFF, lock, tree]).stdout
}

function upstreamFor(root, option, lock) {
  const candidate = resolve(option ?? process.env.TOKENWORKS_UPSTREAM ?? join(root, '.local/dsh'))
  if (!existsSync(candidate)) throw new PatchError(`找不到官方检出 ${candidate}。用 --upstream <目录> 或 TOKENWORKS_UPSTREAM 指定一个含锁定提交的检出`)
  if (git(candidate, ['cat-file', '-e', `${lock}^{commit}`], { allowFailure: true }).status !== 0) {
    throw new PatchError(`官方检出 ${candidate} 里没有锁定提交 ${lock.slice(0, 10)}，先在那里 git fetch origin ${lock}`)
  }
  return candidate
}

const lockOf = json => {
  const commit = JSON.parse(json).commit
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new PatchError(`${LOCK} 的 commit 不是完整的提交号`)
  return commit
}

/** verify / normalize：当前补丁与规范写法的比较。 */
export function inspect(root, upstreamOption) {
  const lock = lockOf(readFileSync(join(root, LOCK), 'utf8'))
  const upstream = upstreamFor(root, upstreamOption, lock)
  const current = readFileSync(join(root, PATCH))
  const canonical = canonicalPatch(upstream, lock, patchedTree(upstream, lock, current))
  return { current, canonical, same: current.equals(canonical) }
}

/** merge：按源码三方合并。返回 { patch } 或 { conflicts: [官方源码里冲突的文件] }。 */
export function mergePatches(root, upstreamOption) {
  if (git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { allowFailure: true }).status !== 0) {
    throw new PatchError('当前没有进行中的合并。先 git merge，补丁报冲突后再运行 merge')
  }
  const ours = text(git(root, ['rev-parse', 'HEAD'])), theirs = text(git(root, ['rev-parse', 'MERGE_HEAD']))
  const bases = text(git(root, ['merge-base', '--all', ours, theirs])).split('\n').filter(Boolean)
  if (bases.length !== 1) throw new PatchError(`合并基点不唯一（${bases.length} 个），这种情况请手工重做补丁`)
  const show = (commit, path) => git(root, ['show', `${commit}:${path}`]).stdout
  const sides = { base: bases[0], ours, theirs }
  const locks = Object.fromEntries(Object.entries(sides).map(([name, commit]) => [name, lockOf(show(commit, LOCK).toString())]))
  if (new Set(Object.values(locks)).size !== 1) {
    throw new PatchError(`三方锁定的官方提交不同（基点 ${locks.base.slice(0, 10)}、我方 ${locks.ours.slice(0, 10)}、对方 ${locks.theirs.slice(0, 10)}）。升级了官方底座的分支要在新的提交上重做补丁，不能这样合并`)
  }
  const lock = locks.ours
  const upstream = upstreamFor(root, upstreamOption, lock)
  const commits = Object.fromEntries(Object.entries(sides).map(([name, commit]) => {
    const tree = patchedTree(upstream, lock, show(commit, PATCH))
    return [name, text(git(upstream, [...IDENTITY, 'commit-tree', tree, '-p', lock, '-m', `desktop-patch ${name}`]))]
  }))
  const merged = git(upstream, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${commits.base}`, commits.ours, commits.theirs], { allowFailure: true })
  const [tree, ...files] = merged.stdout.toString().split('\n').filter(Boolean)
  if (merged.status === 1) return { conflicts: [...new Set(files)] }
  if (merged.status !== 0) throw new PatchError(`源码合并失败：${merged.stderr.toString().trim()}`)
  return { patch: canonicalPatch(upstream, lock, tree) }
}

function main(argv) {
  const [command, ...rest] = argv
  const option = name => { const index = rest.indexOf(name); return index >= 0 ? rest[index + 1] : undefined }
  const root = resolve(option('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '../..'))
  const upstream = option('--upstream')
  if (command === 'verify' || command === 'normalize') {
    const { canonical, same } = inspect(root, upstream)
    if (same) return console.log(`${PATCH} 能应用到锁定提交，且是规范写法。`)
    if (command === 'verify') {
      console.error(`${PATCH} 能应用，但与重新生成的结果不同（常见于按文本合并之后）。运行 node tools/build/desktop-patch.mjs normalize 改写它。`)
      process.exit(1)
    }
    writeFileSync(join(root, PATCH), canonical)
    return console.log(`已按规范写法改写 ${PATCH}。`)
  }
  if (command === 'merge') {
    const result = mergePatches(root, upstream)
    if (result.conflicts) {
      console.error(`官方源码里这些文件两边改到了同一处，需要人来定：\n- ${result.conflicts.join('\n- ')}\n在官方检出里应用我方补丁，把对方对这些文件的改动手工并入，再按 AGENTS.md「改官方底座」重新生成补丁。`)
      process.exit(1)
    }
    writeFileSync(join(root, PATCH), result.patch)
    execFileSync('git', ['-C', root, 'add', '--', PATCH])
    return console.log(`已按源码合并并写回 ${PATCH}（已暂存）。两边对官方源码的改动没有冲突。`)
  }
  console.error('用法：desktop-patch.mjs verify | normalize | merge  [--upstream <官方检出>]')
  process.exit(1)
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) {
    if (!(error instanceof PatchError)) throw error
    console.error(error.message)
    process.exit(1)
  }
}
