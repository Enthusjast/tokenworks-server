#!/usr/bin/env node
// 比较两次独立构建的产物（docs/planning/TOKENWORKS-RUNTIME.md §12.1）。
//
//   node tools/build/verify-reproducible.mjs <归档或目录 A> <归档或目录 B>
//
// 参数是文件时比较这两个归档；是目录时按文件名比较目录里的全部文件（核心包、组件包、摘要文件）。
// 摘要一致就通过。摘要不同再往下查：先比 tar 的条目表（名字、大小、权限、属主、时间），
// 条目表一致就解包逐文件比哈希，报出第一批不同的条目。
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'

const LIMIT = 20

const fail = message => { console.error(`verify-reproducible: ${message}`); process.exit(2) }

function hashFile(file) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolveHash(hash.digest('hex'))).on('error', reject)
  })
}

function targetsOf(target) {
  const info = statSync(target)
  if (info.isFile()) return [target]
  return readdirSync(target).filter(name => statSync(join(target, name)).isFile()).sort().map(name => join(target, name))
}

/** 归档的条目表：名字 → 「权限 属主 大小 时间」。 */
function tarEntries(archive) {
  const run = spawnSync('tar', ['--zstd', '-tvf', archive], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })
  if (run.status !== 0) fail(`读不了归档的条目表：${archive}\n${run.stderr ?? ''}`)
  const entries = new Map()
  for (const line of run.stdout.split('\n')) {
    if (line.length === 0) continue
    const match = /^(\S+)\s+(\S+)\s+(\d+)\s+(\S+\s+\S+)\s+(.*)$/.exec(line)
    if (match === null) entries.set(`<无法解析> ${line}`, line)
    else entries.set(match[5], `${match[1]} ${match[2]} ${match[3]} ${match[4]}`)
  }
  return entries
}

function firstDifferences(left, right) {
  const differences = []
  for (const name of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const a = left.get(name)
    const b = right.get(name)
    if (a === b) continue
    differences.push({ name, a: a ?? null, b: b ?? null })
    if (differences.length >= LIMIT) break
  }
  return differences
}

function walkFiles(directory, base = directory, found = new Map()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) walkFiles(path, base, found)
    else if (entry.isFile()) found.set(relative(base, path).split(sep).join('/'), path)
  }
  return found
}

/** 条目表一致时的内容比较：两个归档都解到临时目录，逐文件比哈希。 */
async function contentDifferences(archiveA, archiveB) {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-reproducible-'))
  try {
    const trees = []
    for (const [archive, name] of [[archiveA, 'a'], [archiveB, 'b']]) {
      const directory = join(root, name)
      mkdirSync(directory, { recursive: true })
      const run = spawnSync('tar', ['--zstd', '-xf', archive, '-C', directory], { stdio: 'inherit' })
      if (run.status !== 0) fail(`解包失败：${archive}`)
      trees.push(walkFiles(directory))
    }
    const differences = []
    for (const name of [...new Set([...trees[0].keys(), ...trees[1].keys()])].sort()) {
      const a = trees[0].get(name)
      const b = trees[1].get(name)
      const same = a !== undefined && b !== undefined && await hashFile(a) === await hashFile(b)
      if (same) continue
      differences.push({ name, a: a === undefined ? null : await hashFile(a), b: b === undefined ? null : await hashFile(b) })
      if (differences.length >= LIMIT) break
    }
    return differences
  } finally { rmSync(root, { recursive: true, force: true }) }
}

const [first, second] = process.argv.slice(2)
if (first === undefined || second === undefined) fail('用法：node tools/build/verify-reproducible.mjs <归档或目录 A> <归档或目录 B>')
const left = targetsOf(resolve(first))
const right = targetsOf(resolve(second))
const pairs = left.length === 1 && right.length === 1
  ? [{ name: basename(left[0]), a: left[0], b: right[0] }]
  : [...new Set([...left.map(file => basename(file)), ...right.map(file => basename(file))])].sort().map(name => ({
    name,
    a: left.find(file => basename(file) === name) ?? null,
    b: right.find(file => basename(file) === name) ?? null,
  }))

const report = []
for (const pair of pairs) {
  if (pair.a === null || pair.b === null) { report.push({ file: pair.name, identical: false, reason: '只有一边有这份产物' }); continue }
  const [sha256A, sha256B] = [await hashFile(pair.a), await hashFile(pair.b)]
  if (sha256A === sha256B) { report.push({ file: pair.name, identical: true, sha256: sha256A }); continue }
  const entry = { file: pair.name, identical: false, sha256A, sha256B }
  if (pair.name.endsWith('.tar.zst')) {
    const entriesA = tarEntries(pair.a)
    const entriesB = tarEntries(pair.b)
    const entries = firstDifferences(entriesA, entriesB)
    if (entries.length > 0) entry.entries = entries
    else entry.contents = await contentDifferences(pair.a, pair.b)
  }
  report.push(entry)
}

console.log(JSON.stringify(report, null, 2))
const broken = report.filter(entry => !entry.identical)
if (broken.length > 0) {
  console.error(`verify-reproducible: ${broken.map(entry => entry.file).join('、')} 两次构建不一致`)
  process.exit(1)
}
console.error(`verify-reproducible: ${report.length} 份产物两次构建逐字节相同`)
