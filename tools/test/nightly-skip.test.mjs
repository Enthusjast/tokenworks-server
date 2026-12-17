import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../../ci/nightly-skip.ps1', import.meta.url))
const ci = readFileSync(fileURLToPath(new URL('../../.gitlab-ci.yml', import.meta.url)), 'utf8')
const pwsh = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' }).status === 0

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'tw-nightly-'))
  const archive = join(dir, 'archive')
  const work = join(dir, 'work')
  mkdirSync(work)
  const git = args => execFileSync('git', args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  git(['init', '-q'])
  git(['config', 'user.email', 'ci@example.invalid'])
  git(['config', 'user.name', 'ci'])
  const commit = (path, text) => {
    mkdirSync(join(work, path, '..'), { recursive: true })
    writeFileSync(join(work, path), text)
    git(['add', '-A'])
    git(['commit', '-q', '-m', path])
    return git(['rev-parse', 'HEAD']).trim()
  }
  const run = (mode, env = {}) => {
    const result = spawnSync('pwsh', ['-NoProfile', '-File', script, '-Platform', 'linux', mode], {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, CI_PIPELINE_SOURCE: 'schedule', BUILD_NIGHTLY_DESKTOP: '1', CI_COMMIT_TAG: '', NIGHTLY_FORCE: '', RELEASE_ARCHIVE: archive, ...env }
    })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim().split(/\r?\n/)
  }
  return { dir, archive, commit, run }
}

test('release 作业不取开发机作业的 artifact 或 dotenv', () => {
  assert.doesNotMatch(ci, /^\s+dotenv:/m)
  assert.doesNotMatch(ci, /NIGHTLY_SKIP/)
  const needs = ci.slice(ci.indexOf('.release-desktop: &release-desktop'), ci.indexOf('release:desktop:windows:'))
  for (const job of ['check', 'check:nightly']) assert.match(needs, new RegExp(`- job: ${job}\\n\\s+optional: true\\n\\s+artifacts: false`), job)
  // check:nightly 决定当晚 nightly 能否开始，只在受保护的 Linux 发布机上跑，不落到开发机。
  const nightlyCheck = ci.slice(ci.indexOf('check:nightly:'), ci.indexOf('\n\n', ci.indexOf('check:nightly:')))
  assert.match(nightlyCheck, /^\s+tags: \[linux, tokenworks\]$/m)
  assert.doesNotMatch(nightlyCheck, /\bdev\b/)
  for (const platform of ['windows', 'macos-arm64', 'linux']) {
    assert.match(ci, new RegExp(`nightly-skip\\.ps1 -Platform ${platform} -Check`), platform)
    assert.match(ci, new RegExp(`nightly-skip\\.ps1 -Platform ${platform} -Mark`), platform)
  }
})

test('没有记录时构建，记下后没有改动或只改文档时跳过，改了代码时构建', { skip: !pwsh && '没有 pwsh' }, t => {
  const { dir, archive, commit, run } = repo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const first = commit('edition/plugins/a/index.js', '1')
  assert.equal(run('-Check').at(-1), 'build')
  run('-Mark')
  assert.equal(readFileSync(join(archive, 'nightly-last-built-linux'), 'utf8'), first)
  assert.equal(run('-Check').at(-1), 'skip')
  commit('docs/notes.md', 'x')
  commit('site/tokenworks/index.html', 'x')
  commit('README.md', 'x')
  assert.equal(run('-Check').at(-1), 'skip')
  assert.equal(run('-Check', { NIGHTLY_FORCE: '1' }).at(-1), 'build')
  commit('edition/plugins/a/README.md', '2')
  const out = run('-Check')
  assert.equal(out.at(-1), 'build')
  assert.match(out.join('\n'), /edition\/plugins\/a\/README\.md/)
})

test('记录无效或提交不在历史里时构建；不是 nightly 定时流水线时不读也不写记录', { skip: !pwsh && '没有 pwsh' }, t => {
  const { dir, archive, commit, run } = repo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  commit('a.txt', '1')
  mkdirSync(archive, { recursive: true })
  writeFileSync(join(archive, 'nightly-last-built-linux'), 'not-a-sha')
  assert.equal(run('-Check').at(-1), 'build')
  writeFileSync(join(archive, 'nightly-last-built-linux'), 'f'.repeat(40))
  assert.equal(run('-Check').at(-1), 'build')
  assert.deepEqual(run('-Check', { CI_COMMIT_TAG: 'v0.2.208' }), ['build'])
  assert.deepEqual(run('-Check', { CI_PIPELINE_SOURCE: 'web' }), ['build'])
  run('-Mark', { CI_PIPELINE_SOURCE: 'web' })
  assert.equal(readFileSync(join(archive, 'nightly-last-built-linux'), 'utf8'), 'f'.repeat(40))
})
