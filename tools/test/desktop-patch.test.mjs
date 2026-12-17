import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PATCH } from '../build/desktop-patch.mjs'

const tool = fileURLToPath(new URL('../build/desktop-patch.mjs', import.meta.url))
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false']
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8' }).trim()
const SOURCE = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`)

// 一个假的官方仓库（锁定提交里有 main.ts 和 other.ts）和一个只有锁、补丁的发行仓库。
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-desktop-patch-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const upstream = join(dir, 'upstream'), root = join(dir, 'edition')
  for (const repo of [upstream, root]) { mkdirSync(repo); git(repo, 'init', '--quiet', '--initial-branch=dev'); writeFileSync(join(repo, '.gitattributes'), '* -text\n') }
  writeFileSync(join(upstream, 'main.ts'), SOURCE.join('\n') + '\n')
  writeFileSync(join(upstream, 'other.ts'), 'other\n')
  git(upstream, 'add', '.'); git(upstream, 'commit', '--quiet', '-m', 'locked')
  const lock = git(upstream, 'rev-parse', 'HEAD')
  mkdirSync(join(root, 'edition/desktop'), { recursive: true })
  writeFileSync(join(root, 'desktop.lock.json'), JSON.stringify({ commit: lock }) + '\n')
  // 按补丁的规范写法，由对官方源码的一组改动生成补丁。
  const patchFor = edits => {
    git(upstream, 'checkout', '--quiet', '--detach', lock)
    for (const [file, content] of Object.entries(edits)) writeFileSync(join(upstream, file), content)
    git(upstream, 'add', '-A')
    const patch = execFileSync('git', ['-C', upstream, 'diff', '--cached', '--abbrev=10', lock])
    git(upstream, 'reset', '--quiet', '--hard', lock)
    return patch
  }
  const edit = changes => SOURCE.map((line, i) => changes[i + 1] ?? line).join('\n') + '\n'
  const commit = (message, patch) => { writeFileSync(join(root, PATCH), patch); git(root, 'add', '.'); git(root, 'commit', '--quiet', '-m', message) }
  commit('base', patchFor({ 'main.ts': edit({ 15: 'campus 15' }) }))
  const run = (...args) => spawnSync(process.execPath, [tool, ...args, '--root', root, '--upstream', upstream], { encoding: 'utf8' })
  return { upstream, root, lock, patchFor, edit, commit, run }
}

test('verify accepts the canonical patch, rejects a stale one, and normalize rewrites it', t => {
  const f = fixture(t)
  assert.equal(f.run('verify').status, 0)
  const canonical = readFileSync(join(f.root, PATCH))
  // 文本合并留下的过期 index 行：仍能应用，但不是规范写法。
  writeFileSync(join(f.root, PATCH), canonical.toString().replace(/^index ([0-9a-f]{10})\.\.[0-9a-f]{10}/m, 'index $1..aaaaaaaaaa'))
  const stale = f.run('verify')
  assert.equal(stale.status, 1)
  assert.match(stale.stderr, /normalize/)
  assert.equal(f.run('normalize').status, 0)
  assert.deepEqual(readFileSync(join(f.root, PATCH)), canonical)
  writeFileSync(join(f.root, PATCH), canonical.toString().replace('line 14', 'no such context'))
  const broken = f.run('verify')
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /不能应用到锁定提交/)
  // 官方检出没有被动过。
  assert.equal(git(f.upstream, 'status', '--porcelain'), '')
})

test('merge resolves a patch that conflicts as text when the source changes do not overlap', t => {
  const f = fixture(t)
  git(f.root, 'checkout', '--quiet', '-b', 'ours')
  f.commit('ours', f.patchFor({ 'main.ts': f.edit({ 15: 'campus 15', 14: 'ours 14' }) }))
  git(f.root, 'checkout', '--quiet', '-b', 'theirs', 'dev')
  f.commit('theirs', f.patchFor({ 'main.ts': f.edit({ 15: 'campus 15', 16: 'theirs 16' }), 'added.ts': 'new file\n' }))
  git(f.root, 'checkout', '--quiet', 'ours')
  assert.match(f.run('merge').stderr, /没有进行中的合并/)
  assert.equal(spawnSync('git', ['-C', f.root, ...ID, 'merge', '--no-ff', '--no-commit', 'theirs']).status, 1)
  assert.match(readFileSync(join(f.root, PATCH), 'utf8'), /^<<<<<<< /m)
  const merged = f.run('merge')
  assert.equal(merged.status, 0, merged.stderr)
  // 结果等于在官方源码上同时做两边的改动再生成的补丁。
  assert.deepEqual(readFileSync(join(f.root, PATCH)), f.patchFor({ 'main.ts': f.edit({ 15: 'campus 15', 14: 'ours 14', 16: 'theirs 16' }), 'added.ts': 'new file\n' }))
  assert.equal(git(f.root, 'diff', '--name-only', '--diff-filter=U'), '')
  assert.equal(f.run('verify').status, 0)
})

test('merge names the upstream files when both sides changed the same lines, and refuses differing locks', t => {
  const f = fixture(t)
  git(f.root, 'checkout', '--quiet', '-b', 'ours')
  f.commit('ours', f.patchFor({ 'main.ts': f.edit({ 15: 'ours 15' }) }))
  git(f.root, 'checkout', '--quiet', '-b', 'theirs', 'dev')
  f.commit('theirs', f.patchFor({ 'main.ts': f.edit({ 15: 'theirs 15' }) }))
  git(f.root, 'checkout', '--quiet', 'ours')
  spawnSync('git', ['-C', f.root, ...ID, 'merge', '--no-ff', '--no-commit', 'theirs'])
  const before = readFileSync(join(f.root, PATCH))
  const conflicted = f.run('merge')
  assert.equal(conflicted.status, 1)
  assert.match(conflicted.stderr, /- main\.ts/)
  assert.deepEqual(readFileSync(join(f.root, PATCH)), before)
  git(f.root, 'merge', '--abort')

  // 一边升级了官方底座：锁不同，不能这样合并。
  git(f.upstream, 'commit', '--quiet', '--allow-empty', '-m', 'next upstream')
  git(f.root, 'checkout', '--quiet', 'theirs')
  writeFileSync(join(f.root, 'desktop.lock.json'), JSON.stringify({ commit: git(f.upstream, 'rev-parse', 'HEAD') }) + '\n')
  git(f.root, 'add', '.'); git(f.root, 'commit', '--quiet', '-m', 'bump lock')
  git(f.root, 'checkout', '--quiet', 'ours')
  spawnSync('git', ['-C', f.root, ...ID, 'merge', '--no-ff', '--no-commit', 'theirs'])
  const locks = f.run('merge')
  assert.equal(locks.status, 1)
  assert.match(locks.stderr, /锁定的官方提交不同/)
})

// 审计 L-7：插件管理守卫和桌面后台按「已打补丁的官方包」名单，拒装、挪开 profile 里任何版本的这些包。
// 名单写在补丁新增的 packages/boot/plugin-manager/src/tokenworks-guard.ts 里，按来源登记；这里核对来源与补丁实际改动的一致：
// packages/<类>/<包>/ 或 vendor/<包>/ 下除测试、README 以外有改动的目录，以及 patches/ 下的 pnpm 补丁。
// 包名与目录是否对应，由官方树里的 tokenworks-guard.spec.ts 核对。
test('the patched official package list in the plugin-manager guard matches the packages the patch changes', () => {
  const patch = readFileSync(fileURLToPath(new URL(`../../${PATCH}`, import.meta.url)), 'utf8')
  const changed = new Set()
  for (const [, a, b] of patch.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gmu)) { changed.add(a); changed.add(b) }
  const expected = new Set()
  for (const path of changed) {
    const workspace = /^((?:packages\/[^/]+\/[^/]+)|(?:vendor\/[^/]+))\/(.+)$/u.exec(path)
    if (workspace !== null) {
      const rest = workspace[2]
      if (!/^tests?\//u.test(rest) && !/(?:^|\/)README[^/]*$/u.test(rest) && !rest.endsWith('.md')) expected.add(workspace[1])
    } else if (/^patches\/.+@[^@]+\.patch$/u.test(path)) expected.add(path)
  }
  const guard = patch.split(/^diff --git /mu).find(section => section.startsWith('a/packages/boot/plugin-manager/src/tokenworks-guard.ts '))
  assert.ok(guard, '补丁里没有 tokenworks-guard.ts')
  const block = /^\+export const PATCHED_OFFICIAL_PACKAGES[^\n]*\n([\s\S]*?)^\+\]$/mu.exec(guard)
  assert.ok(block, 'tokenworks-guard.ts 里没有 PATCHED_OFFICIAL_PACKAGES')
  const listed = block[1].trimEnd().split('\n').map(line => {
    const entry = /^\+ {2}\['([^']+)', '([^']+)'\],$/u.exec(line)
    assert.ok(entry, `无法解析的名单行：${line}`)
    return entry[1]
  })
  assert.deepEqual(listed, [...listed].sort(), '名单按来源排序')
  assert.deepEqual(listed, [...expected].sort())
})
