#!/usr/bin/env node
// Generate an ignored build receipt from a Git checkout or an exported source snapshot.
// The edition's source-receipt.json is not committed (.gitignore): CI and the build scripts generate it where they audit.
// The --lock mode remains for the historical core pipeline; edition builds export their own receipt.
// 只用于本地开发快照：sourceState 标为 local-development-snapshot，不代表公版维护者审阅过。
//
// 用法：node tools/upstream/refresh-core-receipt.mjs . --edition tokenworks [--snapshot]
//       node tools/upstream/refresh-core-receipt.mjs <EduWork 核心检出> --lock core.lock.json（只用于旧底座，核心见标签 eduwork-core-0.2.109）

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { sourceFileSet } from './audit-eduwork-distribution.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const unix = path => path.split(sep).join('/')

// 按 git 的文件集（已跟踪 + 未忽略的新文件）收集，与 CI 干净检出看到的一致；被忽略的构建目录不计入。
function collect(root) {
  const listed = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
  return [...new Set(listed.split('\0').filter(Boolean))].sort().filter(path => {
    const item = lstatSync(resolve(root, path), { throwIfNoEntry: false })
    if (!item) return false
    if (item.isSymbolicLink()) throw new Error(`${path}: filesystem link is not a portable source input`)
    return item.isFile()
  })
}

const args = process.argv.slice(2)
const root = resolve(args[0] ?? '.')
const lockIndex = args.indexOf('--lock')
const lockPath = lockIndex >= 0 ? resolve(args[lockIndex + 1]) : null

const snapshot = args.includes('--snapshot')
const status = snapshot ? '' : execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' })
const untracked = status.split('\n').filter(line => line.startsWith('??') && !line.endsWith('source-receipt.json'))
if (untracked.length) throw new Error(`有未跟踪源码，请先审核并暂存：\n${untracked.join('\n')}`)

const receiptPath = resolve(root, 'source-receipt.json')
const editionIndex = args.indexOf('--edition')
const reviews = JSON.parse(readFileSync(editionIndex >= 0 ? resolve(root, 'source-reviews.json') : receiptPath, 'utf8'))
const receipt = editionIndex >= 0
  ? { schemaVersion: 1, kind: 'eduwork-institution-source-snapshot', edition: args[editionIndex + 1],
    // Keep explicit reviews unchanged; the auditor rejects stale file hashes.
    ...reviews?.reviewedCompatibility ? { reviewedCompatibility: reviews.reviewedCompatibility } : {},
  }
  : reviews
const files = snapshot ? sourceFileSet(root) : collect(root).filter(path => path !== 'source-receipt.json')
  .map(path => ({ path, sha256: sha256(readFileSync(resolve(root, path))) }))
  .sort((a, b) => a.path.localeCompare(b.path, 'en'))
receipt.sourceState = 'local-development-snapshot'
receipt.createdAt = new Date().toISOString()
receipt.files = files
receipt.fileSetSHA256 = sha256(JSON.stringify(files))
writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n')
console.log(`source-receipt.json: ${files.length} files, fileSetSHA256 ${receipt.fileSetSHA256}`)

if (lockPath) {
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  lock.sourceFileSetSHA256 = receipt.fileSetSHA256
  writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n')
  console.log(`${lockPath}: sourceFileSetSHA256 已更新；提交 EduWork 分支后再把 commit 改为该提交`)
}
