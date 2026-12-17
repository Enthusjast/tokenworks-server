import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DIRECTORY, check, fragmentProblems, readFragments, render } from '../release/release-notes.mjs'

const tool = fileURLToPath(new URL('../release/release-notes.mjs', import.meta.url))
const run = (root, ...args) => spawnSync(process.execPath, [tool, ...args, '--root', root], { encoding: 'utf8' })

function fixture(t, fragments = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tw-notes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, DIRECTORY), { recursive: true })
  writeFileSync(join(root, 'VERSION'), '0.2.204\n')
  writeFileSync(join(root, 'docs/releases/0.2.204.md'), '# 词元工坊 0.2.204\n')
  writeFileSync(join(root, DIRECTORY, 'README.md'), 'how to write a fragment\n')
  for (const [name, text] of Object.entries(fragments)) writeFileSync(join(root, DIRECTORY, name), text)
  return root
}

test('a fragment is one entry named <name>.<type>.md, optionally with indented sub-items', () => {
  assert.deepEqual(fragmentProblems('cwd-fallback.fix.md', '**标题**：正文。\n'), [])
  assert.deepEqual(fragmentProblems('hero-scenes.feature.md', '**标题**：正文。\n  - 子项一\n  - 子项二\n'), [])
  for (const name of ['README.fix.md', 'no-type.md', 'x.bugfix.md', 'has space.fix.md', 'trailing-.fix.md', 'a.fix.txt', '中文.fix.md']) {
    assert.equal(fragmentProblems(name, '正文。\n').length, 1, name)
  }
  const bad = {
    '': /不能为空/, '\n': /不能为空/, '- 正文。\n': /列表符号/, '1. 正文。\n': /列表符号/, '  正文。\n': /不要缩进/,
    '正文。': /一个换行结尾/, '正文。\n\n': /一个换行结尾/, '正文。\r\n': /LF/, '正文。 \n': /行尾/,
    '正文。\n\n第二段。\n': /只能是缩进两格的子项/, '正文。\n另一条。\n': /只能是缩进两格的子项/,
    '## 修复\n': /不要写标题/, '正文。\n<<<<<<< HEAD\n': /冲突标记/,
  }
  for (const [text, expected] of Object.entries(bad)) assert.match(fragmentProblems('x.fix.md', text).join('\n'), expected, JSON.stringify(text))
})

test('fragments render by type in a fixed section order and by file name within a section', t => {
  const root = fixture(t, {
    'zeta.fix.md': 'Z 修复。\n', 'alpha.fix.md': 'A 修复。\n  - 细节\n', 'scenes.feature.md': '新功能。\n',
    'tls.security.md': '安全。\n', 'docs.misc.md': '其他。\n', 'menu.change.md': '变化。\n',
  })
  assert.deepEqual(check(root), [])
  assert.equal(render(readFragments(root)),
    '## 新增\n\n- 新功能。\n\n## 变化\n\n- 变化。\n\n## 修复\n\n- A 修复。\n  - 细节\n- Z 修复。\n\n## 安全\n\n- 安全。\n\n## 其他\n\n- 其他。\n')
})

test('check rejects malformed fragments, subdirectories and a hand-written file for an unreleased version', t => {
  const root = fixture(t, { 'ok.fix.md': '正文。\n', 'Bad.fix.md': '正文。\n' })
  mkdirSync(join(root, DIRECTORY, 'nested'))
  writeFileSync(join(root, 'docs/releases/0.2.205.md'), '# 词元工坊 0.2.205\n')
  const problems = check(root).join('\n')
  assert.match(problems, /Bad\.fix\.md：文件名/)
  assert.match(problems, /nested：这里只放片段文件/)
  assert.match(problems, /0\.2\.205\.md：0\.2\.205 还没发布/)
  assert.doesNotMatch(problems, /ok\.fix\.md|0\.2\.204\.md/)
  assert.equal(run(root, 'check').status, 1)
  rmSync(join(root, DIRECTORY, 'README.md'))
  assert.match(check(root).join('\n'), /README\.md 不存在/)
})

test('draft prints without changing files; build writes the version file and removes the fragments', t => {
  const root = fixture(t, { 'a.fix.md': '修复 A。\n', 'b.feature.md': '功能 B。\n' })
  const draft = run(root, 'draft', '--version', '0.2.205')
  assert.equal(draft.status, 0)
  assert.match(draft.stdout, /^# 词元工坊 0\.2\.205\n\n未发布。.*\n\n## 新增\n\n- 功能 B。\n\n## 修复\n\n- 修复 A。\n$/)
  assert.equal(readFragments(root).length, 2)
  assert.equal(existsSync(join(root, 'docs/releases/0.2.205.md')), false)

  assert.equal(run(root, 'build').status, 1)
  assert.equal(run(root, 'build', '--version', '205').status, 1)
  const built = run(root, 'build', '--version', '0.2.205', '--date', '2026-11-25')
  assert.equal(built.status, 0, built.stderr)
  assert.equal(readFileSync(join(root, 'docs/releases/0.2.205.md'), 'utf8'),
    '# 词元工坊 0.2.205\n\n2026-11-25 发布，标签 `v0.2.205`。\n\n## 新增\n\n- 功能 B。\n\n## 修复\n\n- 修复 A。\n')
  assert.deepEqual(readdirSync(join(root, DIRECTORY)), ['README.md'])
  // 发版提交同时把 VERSION 改成这一版，之后检查通过；再 build 一次没有片段，也不覆盖已有文件。
  assert.match(check(root).join('\n'), /0\.2\.205 还没发布/)
  writeFileSync(join(root, 'VERSION'), '0.2.205\n')
  assert.deepEqual(check(root), [])
  assert.equal(run(root, 'build', '--version', '0.2.205').status, 1)
})

test('branches that each add a fragment merge in any order without conflicts', t => {
  const root = fixture(t)
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' })
  git('init', '--quiet', '--initial-branch=dev')
  // 和本仓一样不做换行转换：Windows 的 git 默认 core.autocrlf=true，检出时会把片段改成 CRLF。
  writeFileSync(join(root, '.gitattributes'), '* -text\n')
  git('add', '.'); git('commit', '--quiet', '-m', 'base')
  const names = ['a-first.fix.md', 'b-second.fix.md', 'c-third.feature.md', 'd-fourth.fix.md', 'e-fifth.misc.md']
  for (const [index, name] of names.entries()) {
    git('checkout', '--quiet', '-b', `mr-${index}`, 'dev')
    writeFileSync(join(root, DIRECTORY, name), `第 ${index} 条。\n`)
    git('add', '.'); git('commit', '--quiet', '-m', name)
  }
  // 逆序合并：每个分支都从同一个基点出发，互相看不到对方的片段。
  git('checkout', '--quiet', 'dev')
  for (const index of [4, 2, 0, 3, 1]) git('merge', '--quiet', '--no-ff', '-m', `merge ${index}`, `mr-${index}`)
  assert.equal(git('status', '--porcelain'), '')
  assert.deepEqual(check(root), [])
  const reversed = render(readFragments(root))
  // 换一个合并顺序，汇总结果逐字节相同。
  git('checkout', '--quiet', '-b', 'other', 'mr-0')
  for (const index of [1, 2, 3, 4]) git('merge', '--quiet', '--no-ff', '-m', `merge ${index}`, `mr-${index}`)
  assert.equal(render(readFragments(root)), reversed)
  assert.equal(reversed, '## 新增\n\n- 第 2 条。\n\n## 修复\n\n- 第 0 条。\n- 第 1 条。\n- 第 3 条。\n\n## 其他\n\n- 第 4 条。\n')
})
