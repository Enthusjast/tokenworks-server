// 随包第三方插件的构建期补丁（审计 1215 第 4-2 节）。
//
// 第三方发行文件按原样入库、逐字节不改；学校的改动写成补丁文件，打包时由本脚本应用到复制出来的
// node_modules 上。补丁目录 <插件>/patches/ 里的文件按文件名顺序应用，两种写法：
//
//   NN-<id>.patch         标准 unified diff（git diff 的写法），前面是几行「键: 值」的头和说明：
//                           Patch-Id / Package / Version，以及每个文件的 File / Before-SHA256 / After-SHA256。
//   NN-<id>.replace.json  只给压缩成一长行的包用（diff 要带上整行，没法评审）：按顺序做字面替换，
//                           每个查找串在当时的文本里必须恰好出现一次。
//
// 应用时：包名和版本必须与补丁头一致；每个文件改前、改后的 SHA-256 都必须与补丁头一致；diff 的行号和
// 上下文必须原样对上（不做模糊匹配，不允许偏移：输入已经按哈希锁定，偏移只会掩盖问题）。任何一处对不上
// 都抛错并说明是哪个补丁、哪个文件。每个文件写一条记录 { id, package, version, file, beforeSHA256,
// afterSHA256 }，由调用方写进包里的 runtime-patches.json。
//
// 应用只用 Node 内置模块，不依赖打包环境里的 git 和它的配置；按字节处理行尾和末行换行。
// 维护用的 workdir / export 两个子命令要用 git，见 docs/THIRD_PARTY_PLUGINS.md「构建期补丁」。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkRewindCleanupRetired } from '../upstream/patch-rewind-cleanup-runtime.mjs'

export const sha256 = value => createHash('sha256').update(value).digest('hex')

// 打包时应用的补丁目录。target 是补丁要改的包在仓库里的目录；安装的依赖不在仓库里，写 installedDependency。
// check 是应用前要跑的检查（不改文件），见 SET_CHECKS。
export const PATCH_SETS = Object.freeze([
  { name: 'dsh-btw', patches: 'edition/plugins/dsh-btw/patches', target: 'edition/plugins/dsh-btw' },
  { name: 'dsh-archive-manager', patches: 'edition/plugins/dsh-archive-manager/patches', target: 'edition/plugins/dsh-archive-manager' },
  { name: 'dsh-rewind', patches: 'edition/plugins/dsh-rewind/patches', target: 'edition/plugins/dsh-rewind', check: 'rewind-cleanup-retired' },
  { name: 'dsh-mermaid', patches: 'edition/plugins/dsh-mermaid/patches', target: 'edition/plugins/dsh-mermaid' },
  // 打在 dsh-artifact-services 安装的依赖上（tools/build/build-campus.mjs 复制完 studio 的依赖之后）。
  { name: '@remotion/renderer', patches: 'edition/plugins/dsh-knowledge-studio/packages/artifact-services/patches', installedDependency: true },
].map(Object.freeze))

// 不能写成补丁的检查留成小的 JS 步骤。
const SET_CHECKS = {
  // 回退插件 0.28.0 删掉了把「关闭自动清理」写回默认值的旧写法，对应补丁已退役；这一步不改文件，只在上游把旧写法
  // 带回来时让构建失败。补丁按版本和哈希锁定，管不到新版本里重新出现的问题，所以单独留着。
  'rewind-cleanup-retired': checkRewindCleanupRetired,
}

export const patchSet = name => PATCH_SETS.find(set => set.name === name) ?? fail(name, 'no such patch set')

// 打包和本地核对共用的入口：先跑这组补丁的检查，再应用，返回 runtime-patches.json 的记录。
export async function applyBuildPatchSet(root, set, modules) {
  if (set.check) await SET_CHECKS[set.check](modules)
  return applyPatchSet(join(root, set.patches), modules)
}

const PATCH_NAME = /^\d{2}-[a-z0-9][a-z0-9.-]*\.(patch|replace\.json)$/
const HEX64 = /^[0-9a-f]{64}$/

class PatchError extends Error {}
const fail = (where, message) => { throw new PatchError(`${where}: ${message}`) }

// ---------- 解析 ----------

function parseHeader(name, text) {
  const lines = text.split('\n')
  const header = { id: undefined, package: undefined, version: undefined, files: [] }
  let index = 0
  for (; index < lines.length && lines[index] !== ''; index++) {
    const match = /^([A-Za-z0-9-]+): (.+)$/.exec(lines[index])
    if (!match) fail(name, `header line ${index + 1} is not "Key: value"`)
    const [, key, value] = match
    if (key === 'Patch-Id') header.id = value
    else if (key === 'Package') header.package = value
    else if (key === 'Version') header.version = value
    else if (key === 'File') header.files.push({ file: value })
    else if (key === 'Before-SHA256' || key === 'After-SHA256') {
      const current = header.files.at(-1)
      if (!current) fail(name, `${key} before any File`)
      if (!HEX64.test(value)) fail(name, `${key} of ${current.file} is not a sha256`)
      current[key === 'Before-SHA256' ? 'beforeSHA256' : 'afterSHA256'] = value
    } else fail(name, `unknown header ${key}`)
  }
  const body = lines.slice(index + 1)
  const start = body.findIndex(line => line.startsWith('diff --git '))
  if (start === -1) fail(name, 'no diff')
  return { header, description: body.slice(0, start).join('\n').replace(/\n+$/, ''), diff: body.slice(start) }
}

function parseDiff(name, lines) {
  const diffs = new Map()
  let index = 0
  const take = () => lines[index++]
  while (index < lines.length) {
    const line = take()
    if (line === '' && index === lines.length) break
    const head = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line)
    if (!head || head[1] !== head[2]) fail(name, `expected "diff --git a/<file> b/<file>" at diff line ${index}`)
    const file = head[1]
    if (diffs.has(file)) fail(name, `${file} appears twice`)
    if (/^index [0-9a-f]+\.\.[0-9a-f]+( \d+)?$/.test(lines[index] ?? '')) take()
    if (take() !== `--- a/${file}` || take() !== `+++ b/${file}`) fail(name, `${file}: only in-place edits of existing files are supported`)
    const hunks = []
    let oldMissingNewline = false, newMissingNewline = false
    while (index < lines.length && lines[index].startsWith('@@ ')) {
      const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(take())
      if (!range) fail(name, `${file}: malformed hunk header`)
      const hunk = { oldStart: +range[1], oldCount: range[2] === undefined ? 1 : +range[2], newStart: +range[3], newCount: range[4] === undefined ? 1 : +range[4], lines: [] }
      let oldSeen = 0, newSeen = 0
      while (oldSeen < hunk.oldCount || newSeen < hunk.newCount) {
        if (index >= lines.length || (index === lines.length - 1 && lines[index] === '')) fail(name, `${file}: hunk at -${hunk.oldStart} ends early`)
        const row = take(), op = row[0], content = row.slice(1)
        if (op === ' ') { oldSeen++; newSeen++ } else if (op === '-') oldSeen++
        else if (op === '+') newSeen++
        else fail(name, `${file}: unexpected line in hunk at -${hunk.oldStart}: ${JSON.stringify(row.slice(0, 40))}`)
        if (oldSeen > hunk.oldCount || newSeen > hunk.newCount) fail(name, `${file}: hunk at -${hunk.oldStart} is longer than its header says`)
        hunk.lines.push({ op, content })
        if (lines[index] === '\\ No newline at end of file') {
          take()
          if (op !== '+') oldMissingNewline = true
          if (op !== '-') newMissingNewline = true
        }
      }
      if (hunks.length && hunk.oldStart < hunks.at(-1).oldStart + hunks.at(-1).oldCount) fail(name, `${file}: hunks overlap or are out of order`)
      hunks.push(hunk)
    }
    if (!hunks.length) fail(name, `${file}: no hunks`)
    diffs.set(file, { hunks, oldMissingNewline, newMissingNewline })
  }
  return diffs
}

export function parsePatch(name, text) {
  if (name.endsWith('.replace.json')) {
    let json
    try { json = JSON.parse(text) } catch (error) { fail(name, `not JSON: ${error.message}`) }
    const files = (json.files ?? []).map(entry => ({ file: entry.file, beforeSHA256: entry.beforeSHA256, afterSHA256: entry.afterSHA256, replace: entry.replace }))
    const patch = { name, kind: 'replace', id: json.id, package: json.package, version: json.version, description: json.description, files }
    for (const entry of files) {
      if (!Array.isArray(entry.replace) || !entry.replace.length) fail(name, `${entry.file}: replace list is empty`)
      for (const step of entry.replace) if (typeof step?.find !== 'string' || !step.find || typeof step.with !== 'string') fail(name, `${entry.file}: each replace step needs a non-empty "find" and a "with"`)
    }
    return validate(patch)
  }
  const { header, description, diff } = parseHeader(name, text)
  const diffs = parseDiff(name, diff)
  const patch = { name, kind: 'diff', ...header, description, diffs }
  const listed = header.files.map(entry => entry.file)
  if (listed.length !== diffs.size || listed.some(file => !diffs.has(file))) fail(name, `File headers (${listed.join(', ')}) do not match the diffed files (${[...diffs.keys()].join(', ')})`)
  return validate(patch)
}

function validate(patch) {
  const { name } = patch
  for (const key of ['id', 'package', 'version']) if (typeof patch[key] !== 'string' || !patch[key]) fail(name, `missing ${key}`)
  if (!name.slice(3).startsWith(patch.id + '.')) fail(name, `file name must be NN-${patch.id}.<kind>`)
  if (!patch.files.length) fail(name, 'touches no file')
  const seen = new Set()
  for (const entry of patch.files) {
    if (typeof entry.file !== 'string' || !/^[A-Za-z0-9@._-]+(\/[A-Za-z0-9@._-]+)*$/.test(entry.file) || entry.file.split('/').includes('..')) fail(name, `bad file path ${entry.file}`)
    if (seen.has(entry.file)) fail(name, `${entry.file} listed twice`)
    seen.add(entry.file)
    for (const key of ['beforeSHA256', 'afterSHA256']) if (!HEX64.test(entry[key] ?? '')) fail(name, `${entry.file}: missing ${key}`)
  }
  return patch
}

export function readPatchSet(directory) {
  if (!existsSync(directory)) fail(directory, 'patch directory is missing')
  const names = readdirSync(directory).filter(name => name !== '.DS_Store').sort()
  const odd = names.filter(name => !PATCH_NAME.test(name))
  if (odd.length) fail(directory, `unexpected files ${odd.join(', ')}; patches are named NN-<id>.patch or NN-<id>.replace.json`)
  const patches = names.map(name => parsePatch(name, readFileSync(join(directory, name), 'utf8')))
  const packages = new Set(patches.map(patch => `${patch.package}@${patch.version}`))
  if (packages.size > 1) fail(directory, `patches target different packages: ${[...packages].join(', ')}`)
  // 同一文件在前后两个补丁之间哈希必须首尾相接。
  const last = new Map()
  for (const patch of patches) for (const entry of patch.files) {
    if (last.has(entry.file) && last.get(entry.file) !== entry.beforeSHA256) fail(`${directory}/${patch.name}`, `${entry.file}: Before-SHA256 does not continue from the previous patch's After-SHA256`)
    last.set(entry.file, entry.afterSHA256)
  }
  return patches
}

// 每个文件在第一个补丁之前应当是什么样：入库文件（或安装的依赖）原样的哈希。
export function pristinePins(patches) {
  const pins = new Map()
  for (const patch of patches) for (const entry of patch.files) if (!pins.has(entry.file)) pins.set(entry.file, entry.beforeSHA256)
  return pins
}

// ---------- 应用 ----------

function splitLines(text) {
  const lines = text.split('\n')
  const endsWithNewline = lines.at(-1) === ''
  if (endsWithNewline) lines.pop()
  return { lines, endsWithNewline }
}

export function applyDiff(where, text, { hunks, oldMissingNewline, newMissingNewline }) {
  const { lines, endsWithNewline } = splitLines(text)
  const output = []
  let cursor = 0
  for (const hunk of hunks) {
    // 0 行的旧区间（纯插入）在 unified diff 里写的是插入点之前那一行的行号。
    const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1
    if (start < cursor || start > lines.length) fail(where, `hunk at -${hunk.oldStart} is outside the file`)
    output.push(...lines.slice(cursor, start))
    let at = start
    for (const { op, content } of hunk.lines) {
      if (op !== '+') {
        if (lines[at] !== content) fail(where, `hunk at -${hunk.oldStart} does not match line ${at + 1}`)
        at++
      }
      if (op !== '-') output.push(content)
    }
    cursor = at
  }
  const reachesEnd = cursor === lines.length
  if (oldMissingNewline && (endsWithNewline || !reachesEnd)) fail(where, 'end-of-file newline differs from the patch')
  if (reachesEnd && !oldMissingNewline && !endsWithNewline && lines.length) fail(where, 'end-of-file newline differs from the patch')
  output.push(...lines.slice(cursor))
  const finalNewline = reachesEnd ? !newMissingNewline : endsWithNewline
  return output.join('\n') + (finalNewline && output.length ? '\n' : '')
}

export function applyReplace(where, text, steps) {
  let output = text
  for (const [index, step] of steps.entries()) {
    const at = output.indexOf(step.find)
    if (at === -1 || output.indexOf(step.find, at + 1) !== -1) fail(where, `replace step ${index + 1} must match exactly once (found ${output.split(step.find).length - 1})`)
    output = output.slice(0, at) + step.with + output.slice(at + step.find.length)
  }
  return output
}

// 改一个文件的内容，返回改后的 Buffer；哈希不对就抛错。
export function patchFile(patch, entry, input) {
  const where = `${patch.name} (${patch.package}@${patch.version}) ${entry.file}`
  const before = sha256(input)
  if (before !== entry.beforeSHA256) fail(where, `input changed: expected sha256 ${entry.beforeSHA256}, found ${before}; review the patch against the new file`)
  const text = input.toString('utf8')
  const output = Buffer.from(patch.kind === 'diff' ? applyDiff(where, text, patch.diffs.get(entry.file)) : applyReplace(where, text, entry.replace), 'utf8')
  const after = sha256(output)
  if (after !== entry.afterSHA256) fail(where, `patched output has sha256 ${after}, the patch declares ${entry.afterSHA256}`)
  return output
}

export function applyPatches(patches, packageRoot) {
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
  const records = []
  for (const patch of patches) {
    if (manifest.name !== patch.package || manifest.version !== patch.version)
      fail(patch.name, `written for ${patch.package}@${patch.version}, found ${manifest.name}@${manifest.version}; review the patch for the new version`)
    const outputs = patch.files.map(entry => [entry, patchFile(patch, entry, readFileSync(join(packageRoot, entry.file)))])
    for (const [entry, output] of outputs) {
      writeFileSync(join(packageRoot, entry.file), output)
      records.push({ id: patch.id, package: patch.package, version: patch.version, file: entry.file, beforeSHA256: entry.beforeSHA256, afterSHA256: entry.afterSHA256 })
    }
  }
  return records
}

// 打包入口：把补丁目录应用到 modules/<包名> 上，返回 runtime-patches.json 的记录。
export function applyPatchSet(patchDirectory, modules) {
  const patches = readPatchSet(patchDirectory)
  if (!patches.length) return []
  return applyPatches(patches, join(modules, patches[0].package))
}

// ---------- 维护：workdir / export（要用 git，只在开发机上用） ----------

const git = (cwd, args, options = {}) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.quotepath=false', '-c', 'commit.gpgsign=false',
  '-c', 'user.name=vendored-patches', '-c', 'user.email=vendored-patches@localhost', ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 30, ...options })

const DIFF_ARGS = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--full-index', '--diff-algorithm=myers', '--indent-heuristic', '--src-prefix=a/', '--dst-prefix=b/', '-U3']

function renderPatch({ id, package: name, version, files, description }, diff) {
  const head = [`Patch-Id: ${id}`, `Package: ${name}`, `Version: ${version}`]
  for (const entry of files) head.push(`File: ${entry.file}`, `Before-SHA256: ${entry.beforeSHA256}`, `After-SHA256: ${entry.afterSHA256}`)
  return `${head.join('\n')}\n\n${description ? description + '\n\n' : ''}${diff}`
}

// 把目标包复制进 <work>，建 git 仓库，提交原样文件，再按顺序把每个补丁应用并各提交一次（提交说明是补丁文件名）。
// 上游换了版本时某个补丁会对不上：git apply --3way 留下冲突，改好后 git add -A && git commit -m <补丁文件名>，
// 然后用 --from <补丁文件名> 继续后面的补丁。
export function createWorkdir(patchDirectory, packageDirectory, work, { from } = {}) {
  const names = readdirSync(patchDirectory).filter(name => PATCH_NAME.test(name)).sort()
  if (from === undefined) {
    if (existsSync(work)) fail(work, 'already exists')
    cpSync(packageDirectory, work, { recursive: true, filter: path => !/[\\/]patches([\\/]|$)/.test(path.slice(packageDirectory.length)) })
    git(work, ['init', '-q'])
    git(work, ['add', '-A'])
    git(work, ['commit', '-q', '-m', 'upstream'])
  }
  const start = from === undefined ? 0 : names.indexOf(from)
  if (start === -1) fail(patchDirectory, `no patch named ${from}`)
  for (const name of names.slice(start)) {
    const source = join(patchDirectory, name)
    if (name.endsWith('.replace.json')) {
      const patch = parsePatch(name, readFileSync(source, 'utf8'))
      for (const entry of patch.files) {
        const path = join(work, entry.file)
        writeFileSync(path, applyReplace(`${name} ${entry.file}`, readFileSync(path, 'utf8'), entry.replace))
      }
    } else {
      try { git(work, ['apply', '--3way', '--whitespace=nowarn', source], { stdio: 'pipe' }) } catch (error) {
        throw new PatchError(`${name} does not apply cleanly in ${work}:\n${error.stderr || error.message}\nResolve it there, then: git add -A && git commit -m ${name}; and continue with the next patch.`)
      }
    }
    git(work, ['add', '-A'])
    git(work, ['commit', '-q', '--allow-empty', '-m', name])
  }
  return names
}

// 补丁头和说明。新写补丁时可以先放一个只有头（Patch-Id）和说明、还没有 diff 的文件，export 会补全。
function readMeta(name, text) {
  if (name.endsWith('.replace.json') || text.includes('\ndiff --git ')) return parsePatch(name, text)
  const { header, description } = parseHeader(name, text + '\ndiff --git ')
  return { ...header, description, files: header.files }
}

// 从 workdir 的提交重新写出补丁：diff、Version 和哈希按提交重算，Patch-Id 和说明取自原来的补丁文件。
export function exportWorkdir(work, patchDirectory) {
  const commits = git(work, ['rev-list', '--reverse', 'HEAD']).trim().split('\n')
  const version = rev => JSON.parse(git(work, ['show', `${rev}:package.json`])).version
  const name = JSON.parse(git(work, ['show', `${commits[0]}:package.json`])).name
  const blob = (rev, file) => execFileSync('git', ['show', `${rev}:${file}`], { cwd: work, maxBuffer: 1 << 30 })
  const written = []
  for (let index = 1; index < commits.length; index++) {
    const parent = commits[index - 1], commit = commits[index]
    const fileName = git(work, ['log', '-1', '--format=%s', commit]).trim()
    if (!PATCH_NAME.test(fileName)) fail(work, `commit ${commit.slice(0, 10)} subject "${fileName}" is not a patch file name`)
    const target = join(patchDirectory, fileName)
    const previous = existsSync(target) ? readMeta(fileName, readFileSync(target, 'utf8')) : undefined
    const changed = git(work, ['diff', '--name-only', '--no-renames', parent, commit]).trim().split('\n').filter(Boolean)
    if (!changed.length) fail(fileName, 'the commit changes nothing')
    const order = previous ? previous.files.map(entry => entry.file).filter(file => changed.includes(file)) : []
    const files = [...order, ...changed.filter(file => !order.includes(file))]
      .map(file => ({ file, beforeSHA256: sha256(blob(parent, file)), afterSHA256: sha256(blob(commit, file)) }))
    const meta = { id: previous?.id ?? fileName.slice(3).replace(/\.(patch|replace\.json)$/, ''), package: name, version: version(commit), files, description: previous?.description ?? '' }
    if (fileName.endsWith('.replace.json')) {
      if (!previous) fail(fileName, 'write the replace list by hand first')
      const steps = new Map(previous.files.map(entry => [entry.file, entry.replace]))
      for (const entry of files) {
        if (!steps.has(entry.file)) fail(fileName, `${entry.file} changed but has no replace list`)
        if (applyReplace(`${fileName} ${entry.file}`, blob(parent, entry.file).toString('utf8'), steps.get(entry.file)) !== blob(commit, entry.file).toString('utf8'))
          fail(fileName, `${entry.file}: the replace list does not produce the committed file; update "find"/"with" by hand`)
      }
      const json = { id: meta.id, package: meta.package, version: meta.version, description: previous.description,
        files: files.map(entry => ({ ...entry, replace: steps.get(entry.file) })) }
      writeFileSync(target, JSON.stringify(json, null, 2) + '\n')
    } else {
      writeFileSync(target, renderPatch(meta, git(work, [...DIFF_ARGS, parent, commit])))
    }
    written.push(fileName)
  }
  readPatchSet(patchDirectory)
  return written
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2)
  try {
    if (command === 'workdir' && args.length >= 3) {
      const fromIndex = args.indexOf('--from')
      const from = fromIndex === -1 ? undefined : args[fromIndex + 1]
      const names = createWorkdir(resolve(args[0]), resolve(args[1]), resolve(args[2]), { from })
      console.log(`Applied ${names.length} patch(es) in ${resolve(args[2])}, one commit each.`)
    } else if (command === 'export' && args.length === 2) {
      for (const name of exportWorkdir(resolve(args[0]), resolve(args[1]))) console.log(`wrote ${join(args[1], name)}`)
    } else if (command === 'apply' && args.length === 2) {
      const records = applyPatchSet(resolve(args[0]), resolve(args[1]))
      console.log(JSON.stringify(records, null, 2))
    } else {
      console.error([
        'Usage:',
        '  node tools/build/vendored-patches.mjs workdir <patch dir> <package dir> <new work dir>   copy the package into a git repo and commit each patch',
        '  node tools/build/vendored-patches.mjs workdir <patch dir> <package dir> <work dir> --from <NN-id.patch>   continue after fixing one by hand',
        '  node tools/build/vendored-patches.mjs export <work dir> <patch dir>                      rewrite the patches from the work dir commits',
        '  node tools/build/vendored-patches.mjs apply <patch dir> <node_modules dir>               apply as the build does (prints the records)',
      ].join('\n'))
      process.exitCode = 2
    }
  } catch (error) {
    console.error(error instanceof PatchError ? error.message : error)
    process.exitCode = 1
  }
}

export { PatchError }
