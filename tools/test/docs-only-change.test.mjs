import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDocsOnly } from '../docs-only-change.mjs'

const script = fileURLToPath(new URL('../docs-only-change.mjs', import.meta.url))
const ci = readFileSync(fileURLToPath(new URL('../../.gitlab-ci.yml', import.meta.url)), 'utf8')

test('docs/, root Markdown and READMEs count as documentation', () => {
  assert.equal(isDocsOnly(['docs/CICD.md', 'docs/ops/WINDOWS-RUNNER.md', 'docs/releases/unreleased/x.fix.md']), true)
  assert.equal(isDocsOnly(['AGENTS.md', 'CONTRIBUTING.md']), true)
  assert.equal(isDocsOnly(['edition/plugins/dsh-archive-manager/README.zh-CN.md', 'tools/upstream/CHANGELOG.md']), true)
})

test('shipped or checked Markdown, code and an empty list need the checks', () => {
  assert.equal(isDocsOnly([]), false)
  assert.equal(isDocsOnly(['docs/CICD.md', 'tools/Build-Desktop.ps1']), false)
  assert.equal(isDocsOnly(['edition/skills/latex/SKILL.md']), false)
  assert.equal(isDocsOnly(['edition/skills/latex/README.md']), false)
  assert.equal(isDocsOnly(['edition/plugins/tokenworks-guide/guide/start.md']), false)
  assert.equal(isDocsOnly(['edition/plugins/x/locale/README.md']), false)
  assert.equal(isDocsOnly(['edition/plugins/x/notes.md']), false)
  assert.equal(isDocsOnly(['.gitlab-ci.yml']), false)
})

test('the command compares with the base commit and falls back to code', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-docs-only-'))
  try {
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const commit = (path, text) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
      git('add', '-A')
      git('-c', 'user.email=ci@example.invalid', '-c', 'user.name=ci', 'commit', '-qm', path)
      return git('rev-parse', 'HEAD')
    }
    git('init', '-q')
    const base = commit('tools/a.mjs', '1')
    commit('docs/a.md', 'a')
    const run = arg => execFileSync(process.execPath, [script, ...(arg ? [arg] : [])], { cwd: dir, encoding: 'utf8' }).trim()
    assert.equal(run(base), 'docs-only')
    commit('tools/a.mjs', '2')
    assert.equal(run(base), 'code')
    assert.equal(run(''), 'code')
    assert.equal(run('0000000000000000000000000000000000000000'), 'code')
    assert.equal(run('not-a-sha'), 'code')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('both full campus checks exit early only on docs-only, and check stays off Windows', () => {
  const job = name => ci.slice(ci.indexOf(`\n${name}:\n`) + 1).split(/\n(?=\S)/)[0]
  assert.match(job('check:campus'), /docs-only-change\.mjs "\$env:CI_MERGE_REQUEST_DIFF_BASE_SHA"/)
  assert.match(job('check:campus:linux'), /docs-only-change\.mjs "\$CI_MERGE_REQUEST_DIFF_BASE_SHA"/)
  assert.match(job('check'), /tags: \[tokenworks, linux-dev\]/)
  assert.match(job('check:campus'), /-OfficialBuildCache \(Join-Path \$buildRoot '\.cache\/official-tree'\)/)
  // 取消后整串进程一起结束，不占着开发机（12-15）。
  assert.match(job('check:campus'), /FF_USE_WINDOWS_JOB_OBJECT: "true"/)
  // Linux：构建放后台用 wait 等，自己的 TERM 陷阱结束整个进程组；开头和 after_script 按本作业目录清残留进程。
  const linux = job('check:campus:linux')
  assert.match(linux, /trap 'trap - TERM;[^']*kill -TERM 0' TERM; bash ci\/build-official-test\.sh \.local\/campus-check & wait \$!/)
  assert.match(linux, /pkill -TERM -f "\$CI_PROJECT_DIR\/" \|\| true; sleep 2; pkill -KILL -f "\$CI_PROJECT_DIR\/" \|\| true/)
  assert.match(linux.slice(linux.indexOf('after_script:')), /pkill -TERM -f "\$CI_PROJECT_DIR\/" \|\| true/)
  // 临时目录在硬盘上、每个并发槽一份：开头清空，after_script 删掉；/tmp 是内存盘，残留积满后报 -22（12-15）。
  const script = linux.slice(linux.indexOf('script:'), linux.indexOf('after_script:'))
  assert.match(script, /export TMPDIR="\$HOME\/tokenworks-build-cache\/tmp\/\$\{CI_CONCURRENT_ID:-0\}"; rm -rf "\$TMPDIR"; mkdir -p "\$TMPDIR"/)
  assert.ok(script.indexOf('export TMPDIR=') < script.indexOf('bash ci/build-official-test.sh'), 'TMPDIR is set before the build starts')
  assert.match(linux.slice(linux.indexOf('after_script:')), /rm -rf "\$HOME\/tokenworks-build-cache\/tmp\/\$\{CI_CONCURRENT_ID:-0\}"/)
  // 官方源码树缓存只给这个作业：设在构建之前，树不在作业目录里，开头和 after_script 另按树的路径清残留进程（12-16）。
  assert.match(script, /export TOKENWORKS_OFFICIAL_BUILD_CACHE="\$HOME\/tokenworks-build-cache\/official-tree"/)
  assert.ok(script.indexOf('TOKENWORKS_OFFICIAL_BUILD_CACHE=') < script.indexOf('bash ci/build-official-test.sh'))
  // 两个检查可以同时跑：不进资源组；按树的路径清进程只在 owner 是本作业目录时做，不误伤另一个并发槽（12-16）。
  assert.doesNotMatch(linux, /resource_group:/)
  assert.match(script, /if \[ "\$\(cat "\$TOKENWORKS_OFFICIAL_BUILD_CACHE\/owner" 2>\/dev\/null\)" = "\$CI_PROJECT_DIR" \]; then pkill -TERM -f "\$TOKENWORKS_OFFICIAL_BUILD_CACHE\/"/)
  assert.match(linux.slice(linux.indexOf('after_script:')), /if \[ "\$\(cat "\$HOME\/tokenworks-build-cache\/official-tree\/owner" 2>\/dev\/null\)" = "\$CI_PROJECT_DIR" \]; then pkill -TERM -f "\$HOME\/tokenworks-build-cache\/official-tree\/"/)
  assert.doesNotMatch(linux, /^\s+- pkill [^\n]*official-tree/m)
  assert.doesNotMatch(job('build:official:linux'), /TOKENWORKS_OFFICIAL_BUILD_CACHE/)
})

test('the Linux check reuses its official tree only when the key matches and the whole build passed (12-16)', () => {
  const sh = readFileSync(fileURLToPath(new URL('../../ci/build-official-test.sh', import.meta.url)), 'utf8')
  // 键：锁文件、学校补丁、显式版本号、Node、pnpm；改编译相关步骤时加一的说明紧挨着版本号。
  assert.match(sh, /时把它加一。\nofficial_build_cache_version=\d+\n/)
  for (const part of ['lock=$(sha256sum desktop.lock.json', 'patch=$(sha256sum edition/desktop/deepseek.patch', '"version=$official_build_cache_version"', '"node=$(node --version)"', '"pnpm=$(pnpm --version)"']) {
    assert.ok(sh.includes(part), part)
  }
  // 不复用时说清原因；锁拿不到就退回作业目录。
  for (const why of ['no passed-build marker', 'marker holds another key', 'HEAD is not the locked commit']) assert.ok(sh.includes(`why='${why}'`), why)
  assert.match(sh, /flock -n 9; then\n    upstream="\$cache_root\/dsh"\n[^\n]*\n    printf '%s\\n' "\$\{CI_PROJECT_DIR:-\$PWD\}" > "\$cache_root\/owner"/)
  // 复用时清掉上一次的安装包，不然会被一起复制和冒烟。
  assert.match(sh, /if \(\( reused \)\); then\n[^\n]*\n  rm -rf "\$upstream\/apps\/desktop\/\.desktop-build\/targets\/linux-x64\/unsigned-artifacts"/)
  // 只有整次构建通过后才写标记，复用的那次不重写。
  const build = sh.indexOf('xvfb-run -a bash tools/Build-Desktop.sh'), mark = sh.indexOf('> "$upstream/.git/tokenworks-official-build"')
  assert.ok(build > 0 && mark > build)
  assert.match(sh, /if \[\[ -n \$official_build_key && \$reused == 0 \]\]; then printf/)
  // 提交号在复用和克隆两条路上都核对。
  assert.ok(sh.lastIndexOf('rev-parse HEAD) == "$commit"') > sh.indexOf('\nfi\n[[ $(git -C "$upstream" rev-parse HEAD)'))
})

// rules.changes 写的是路径：文件搬家后 glob 不跟着改，相关作业就再也不会被触发，也不报错。每个 glob 至少要匹配到一个现存的已跟踪文件。
test('every rules.changes glob in .gitlab-ci.yml matches a tracked file', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  const globs = new Set()
  let inChanges = false, indent = 0
  for (const line of ci.split('\n')) {
    const head = line.match(/^(\s*)(?:- )?changes:\s*$/)
    if (head) { inChanges = true; indent = head[1].length; continue }
    if (!inChanges) continue
    const item = line.match(/^(\s*)- (\S+)\s*$/)
    if (item && item[1].length > indent) { globs.add(item[2]); continue }
    if (line.trim() && !/^\s*#/.test(line)) inChanges = false
  }
  assert.ok(globs.size > 10, `parsed only ${globs.size} changes globs`)
  const toRegExp = glob => new RegExp('^' + glob.replace(/[.+^$()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*').replace(/\u0000/g, '(?:.*/)?')
    .replace(/\{([^}]*)\}/g, (_, alts) => `(?:${alts.split(',').join('|')})`) + '$')
  const missing = [...globs].filter(glob => !files.some(file => toRegExp(glob).test(file)))
  assert.deepEqual(missing, [])
})
