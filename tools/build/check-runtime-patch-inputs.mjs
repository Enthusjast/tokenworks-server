// 核对构建期补丁的输入：哈希钉（sha256）与补丁能否干净应用。
// 背景（MR !266）：AGENTS.md §3.4 的本地提交前检查链只核对「登记 / 回执与磁盘一致」，哈希钉或锚点失配以前只在
// CI check:campus 的 build 阶段才暴露。本工具在本地几秒内完成与 build 同源的两层核对：
//   1) 补丁文件（tools/build/vendored-patches.mjs 的 PATCH_SETS，edition/plugins/<插件>/patches/）：解析每个补丁、核对同一
//      文件的哈希在前后补丁之间首尾相接，再把每个文件的首个改前哈希与仓库现文件比对。
//      留成 JS 的检查（GUARD_SCRIPTS，只检查、不改文件）里不得出现 64 位十六进制字面量：哈希钉只写在补丁文件里。
//   2) 把涉及的插件包复制进临时 node_modules，按 tools/build/build-campus.mjs 的同一入口和顺序真实应用一遍，
//      让哈希、上下文、包名 / 版本门禁与应用前的检查按 CI 的同一份代码跑一遍。
// @remotion/renderer 的目标是安装的依赖而不是本仓文件：计入清单，不做文件比对，应用在 studio 构建时做。
// 失败时列出文件、期望值、实际值，退出码 1。新的补丁目录在 tools/build/vendored-patches.mjs 的 PATCH_SETS 登记即可。
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PATCH_SETS, applyBuildPatchSet, pristinePins, readPatchSet } from './vendored-patches.mjs'

// 应用补丁前运行的 JS 检查（tools/build/vendored-patches.mjs 的 SET_CHECKS）。它们不改文件，也不该带哈希钉。
const GUARD_SCRIPTS = [
  'tools/upstream/patch-rewind-cleanup-runtime.mjs',
]

export function collectPins(root) {
  const pins = []
  const push = (script, pin) => pins.push({ script, ...pin })
  for (const set of PATCH_SETS) {
    const patches = readPatchSet(join(root, set.patches))
    for (const [file, expected] of pristinePins(patches))
      push(set.patches, { package: patches[0].package, file, expected, ...(set.target ? { target: set.target } : { installedDependency: true }) })
  }
  return pins
}

// 哈希钉只写在补丁文件里：JS 检查里出现 64 位哈希字面量，说明有人又在 JS 里锁了输入，改成补丁文件。
export function completenessProblems(root) {
  const problems = []
  for (const script of GUARD_SCRIPTS) {
    for (const [, literal] of readFileSync(join(root, script), 'utf8').matchAll(/['"]([0-9a-f]{64})['"]/g))
      problems.push(`${script}: sha256 literal ${literal.slice(0, 12)}… in a JS check; pin inputs in a patch file under edition/plugins/<plugin>/patches/ instead`)
  }
  return problems
}

export function checkPins(root, pins) {
  const problems = []
  for (const pin of pins) {
    if (pin.installedDependency) continue
    const path = join(root, pin.target, pin.file)
    if (!existsSync(path)) {
      problems.push(`${pin.package} ${pin.file}: file is missing, but ${pin.script} pins its input sha256 ${pin.expected}`)
      continue
    }
    const actual = createHash('sha256').update(readFileSync(path)).digest('hex')
    if (actual !== pin.expected)
      problems.push(`${pin.package} ${pin.file}: build-time patch input hash mismatch (pinned by ${pin.script}); the build would fail like MR !266\n  expected sha256: ${pin.expected}\n  actual   sha256: ${actual}`)
  }
  return problems
}

// 与 tools/build/build-campus.mjs 相同的补丁入口、相同顺序。失败互不影响：收集全部结果一次报完。
export async function runRehearsal(root) {
  const temporary = mkdtempSync(join(tmpdir(), 'patch-input-check-'))
  const results = []
  const record = async (script, run) => {
    try {
      const records = await run()
      results.push({ script, ok: true, patchedFiles: records.length })
    } catch (error) {
      results.push({ script, ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }
  try {
    const modules = join(temporary, 'node_modules')
    for (const set of PATCH_SETS.filter(set => set.target)) {
      await record(set.patches, async () => {
        const name = readPatchSet(join(root, set.patches))[0].package
        mkdirSync(dirname(join(modules, name)), { recursive: true })
        cpSync(join(root, set.target), join(modules, name), { recursive: true })
        return applyBuildPatchSet(root, set, modules)
      })
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
  return results
}

export async function verifyPatchInputs(root) {
  const pins = collectPins(root)
  const problems = []
  problems.push(...completenessProblems(root))
  problems.push(...checkPins(root, pins))
  const rehearsal = await runRehearsal(root)
  for (const result of rehearsal)
    if (!result.ok) problems.push(`${result.script}: patch rehearsal failed on a temporary copy of the real packages\n  ${result.message}`)
  return { pins, rehearsal, problems }
}

function short(hash) {
  return `${hash.slice(0, 12)}…`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? resolve(process.argv[2]) : resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const { pins, rehearsal, problems } = await verifyPatchInputs(root)
  console.log(`Build-time patch pins: ${pins.length} declared (${pins.filter(pin => !pin.installedDependency).length} target checkout files, ${pins.filter(pin => pin.installedDependency).length} target installed dependencies).`)
  for (const pin of pins) {
    if (pin.installedDependency) {
      console.log(`  SKIP ${pin.package} ${pin.file} ${short(pin.expected)} — target is an installed dependency, checked by the studio build`)
      continue
    }
    console.log(`  OK   ${pin.package} ${pin.file} ${short(pin.expected)} (pinned by ${pin.script})`)
  }
  console.log('Patch rehearsal on temporary copies of the real packages (same calls as tools/build/build-campus.mjs):')
  for (const result of rehearsal)
    console.log(`  ${result.ok ? 'OK  ' : 'FAIL'} ${result.script}${result.ok ? ` — ${result.patchedFiles} patched files, all hashes and hunks match` : `\n    ${result.message}`}`)
  if (problems.length) {
    console.error(`\n${problems.length} build-time patch input problem(s):`)
    for (const problem of problems) console.error(`- ${problem}`)
    process.exitCode = 1
  } else {
    console.log('\nAll build-time patch inputs verified: pinned hashes match the checkout and every patch applies cleanly.')
  }
}
