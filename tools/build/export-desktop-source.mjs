// Assemble the same working-copy inputs as the edition receipt. Build and audit
// the exported bytes together so ignored local build products cannot enter NSIS.
import { execFileSync } from 'node:child_process'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = realpathSync.native(process.argv[2])
const gitFiles = (...args) => execFileSync('git', ['-C', root, 'ls-files', '-z', ...args],
  { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0').filter(Boolean)
if (gitFiles('--others', '--exclude-standard').length) {
  throw new Error('Review and stage new source files before packaging')
}
const local = join(root, '.local')
mkdirSync(local, { recursive: true })
if (realpathSync.native(local) !== local) throw new Error('Build output directory must stay in the edition checkout')
const snapshot = mkdtempSync(join(local, 'src-'))
for (const path of gitFiles('--cached')) {
  const source = join(root, path)
  const entry = lstatSync(source, { throwIfNoEntry: false })
  if (!entry) continue // Working-copy deletions are also excluded by refresh-core-receipt.
  if (!entry.isFile() || realpathSync.native(source) !== source) {
    throw new Error(`Non-portable source file: ${path}`)
  }
  const target = join(snapshot, path)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}
execFileSync(process.execPath, [join(snapshot, 'tools/upstream/refresh-core-receipt.mjs'), snapshot, '--edition', 'tokenworks', '--snapshot'])
console.log(snapshot)
