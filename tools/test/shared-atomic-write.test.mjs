// edition/shared/atomic-write.mjs（审计 1215 R4）：此前 desktop、remote、workbench-native 各自的原子写之间的差异场景。
//   - desktop 三份：wx + 0o600，不 fsync；configuration.js / configuration-updates.js 写临时文件失败时不删临时文件。
//   - remote：fsync，按调用方给的权限位，临时文件名带 pid；写失败时不删临时文件。
//   - workbench-native：不给权限位（按 umask），不 fsync。
//   - bootstrap 两份（model-store 同步、error-report 异步）：wx + 0o600，不 fsync，失败都删临时文件；error-report 失败只记 warn（留在调用方）。
//   - 都没有 Windows 上 rename 被占用时的重试。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renameReplacing, renameReplacingSync, writeFileAtomic, writeFileAtomicSync } from '../../edition/shared/atomic-write.mjs'

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tw-atomic-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const busy = code => Object.assign(new Error(code), { code })

test('写入新文件，默认权限 0o600，不留临时文件', async t => {
  const dir = directory(t)
  const file = join(dir, 'state.json')
  await writeFileAtomic(file, '{"a":1}\n')
  assert.equal(readFileSync(file, 'utf8'), '{"a":1}\n')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dir), ['state.json'])
})

test('调用方可以保留原来的权限约定（workbench-native 按 umask）', { skip: process.platform === 'win32' }, async t => {
  const dir = directory(t)
  const file = join(dir, 'ledger.json')
  await writeFileAtomic(file, 'x', { mode: 0o666 })
  const umask = process.umask()
  assert.equal(statSync(file).mode & 0o777, 0o666 & ~umask)
})

test('替换已有文件，二进制内容原样写入', async t => {
  const dir = directory(t)
  const file = join(dir, 'blob')
  writeFileSync(file, 'old')
  await writeFileAtomic(file, Uint8Array.from([0, 1, 2, 255]))
  assert.deepEqual([...readFileSync(file)], [0, 1, 2, 255])
  assert.deepEqual(readdirSync(dir), ['blob'])
})

test('改名失败时目标不变、临时文件删掉、错误原样抛出', async t => {
  const dir = directory(t)
  const file = join(dir, 'state.json')
  writeFileSync(file, 'old')
  await assert.rejects(writeFileAtomic(file, 'new', { renameImpl: async () => { throw busy('EXDEV') } }), { code: 'EXDEV' })
  assert.equal(readFileSync(file, 'utf8'), 'old')
  assert.deepEqual(readdirSync(dir), ['state.json'])
})

test('写临时文件失败时也删掉临时文件（此前 desktop 的两份和 remote 会留下）', async t => {
  const dir = directory(t)
  const file = join(dir, 'state.json')
  writeFileSync(file, 'old')
  // 写入一个不能序列化的值让 writeFile 在打开文件之后失败。
  await assert.rejects(writeFileAtomic(file, /** @type {any} */ ({ notData: true })))
  assert.equal(readFileSync(file, 'utf8'), 'old')
  assert.deepEqual(readdirSync(dir), ['state.json'])
})

test('目录不存在时报错，不替调用方建目录', async t => {
  const dir = directory(t)
  await assert.rejects(writeFileAtomic(join(dir, 'missing', 'state.json'), 'x'), { code: 'ENOENT' })
})

test('Windows 上目标被占用（EPERM/EACCES/EBUSY）时退避重试', async () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    let calls = 0
    const waits = []
    await renameReplacing('a', 'b', {
      platform: 'win32', wait: async ms => { waits.push(ms) },
      renameImpl: async () => { if (++calls < 3) throw busy(code) },
    })
    assert.equal(calls, 3)
    assert.deepEqual(waits, [10, 20])
  }
})

test('Windows 上一直被占用时重试 6 次后报错', async () => {
  let calls = 0
  await assert.rejects(renameReplacing('a', 'b', {
    platform: 'win32', wait: async () => {}, renameImpl: async () => { calls++; throw busy('EPERM') },
  }), { code: 'EPERM' })
  assert.equal(calls, 7)
})

test('其他平台、其他错误码不重试', async () => {
  for (const [platform, code] of [['darwin', 'EPERM'], ['linux', 'EBUSY'], ['win32', 'ENOENT'], ['win32', 'EXDEV']]) {
    let calls = 0
    await assert.rejects(renameReplacing('a', 'b', {
      platform, wait: async () => assert.fail('no retry expected'), renameImpl: async () => { calls++; throw busy(code) },
    }), { code })
    assert.equal(calls, 1)
  }
})

test('Windows 重试最终成功时写入完成、不留临时文件', async t => {
  const dir = directory(t)
  const file = join(dir, 'state.json')
  writeFileSync(file, 'old')
  const { rename } = await import('node:fs/promises')
  let calls = 0
  await writeFileAtomic(file, 'new', {
    platform: 'win32', wait: async () => {},
    renameImpl: async (from, to) => { if (++calls === 1) throw busy('EBUSY'); return rename(from, to) },
  })
  assert.equal(readFileSync(file, 'utf8'), 'new')
  assert.deepEqual(readdirSync(dir), ['state.json'])
})

test('同步版本：新文件 0o600、替换已有文件、不留临时文件', t => {
  const dir = directory(t)
  const file = join(dir, 'tokenworks-models.json')
  writeFileAtomicSync(file, '{"a":1}\n')
  assert.equal(readFileSync(file, 'utf8'), '{"a":1}\n')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  writeFileAtomicSync(file, Uint8Array.from([0, 1, 2, 255]))
  assert.deepEqual([...readFileSync(file)], [0, 1, 2, 255])
  writeFileAtomicSync(file, '中文 ' + 'x'.repeat(1 << 17))
  assert.equal(readFileSync(file, 'utf8'), '中文 ' + 'x'.repeat(1 << 17))
  assert.deepEqual(readdirSync(dir), ['tokenworks-models.json'])
})

test('同步版本：改名失败时目标不变、临时文件删掉、错误原样抛出；目录不存在时报错', t => {
  const dir = directory(t)
  const file = join(dir, 'state.json')
  writeFileSync(file, 'old')
  assert.throws(() => writeFileAtomicSync(file, 'new', { renameImpl: () => { throw busy('EXDEV') } }), { code: 'EXDEV' })
  assert.equal(readFileSync(file, 'utf8'), 'old')
  assert.deepEqual(readdirSync(dir), ['state.json'])
  assert.throws(() => writeFileAtomicSync(join(dir, 'missing', 'state.json'), 'x'), { code: 'ENOENT' })
})

test('同步版本：Windows 上被占用时按同样的间隔重试，其他平台不重试', () => {
  let calls = 0
  const waits = []
  renameReplacingSync('a', 'b', { platform: 'win32', wait: ms => { waits.push(ms) }, renameImpl: () => { if (++calls < 3) throw busy('EBUSY') } })
  assert.equal(calls, 3)
  assert.deepEqual(waits, [10, 20])
  calls = 0
  assert.throws(() => renameReplacingSync('a', 'b', { platform: 'win32', wait: () => {}, renameImpl: () => { calls++; throw busy('EPERM') } }), { code: 'EPERM' })
  assert.equal(calls, 7)
  calls = 0
  assert.throws(() => renameReplacingSync('a', 'b', { platform: 'darwin', wait: () => assert.fail('no retry expected'), renameImpl: () => { calls++; throw busy('EPERM') } }), { code: 'EPERM' })
  assert.equal(calls, 1)
})

test('同步版本的默认等待确实阻塞（Atomics.wait）', t => {
  const dir = directory(t)
  const file = join(dir, 'state.json')
  let calls = 0
  const started = Date.now()
  writeFileAtomicSync(file, 'x', { platform: 'win32', renameImpl: (from, to) => { if (++calls === 1) throw busy('EBUSY'); return renameSync(from, to) } })
  assert.ok(Date.now() - started >= 9)
  assert.equal(readFileSync(file, 'utf8'), 'x')
  assert.deepEqual(readdirSync(dir), ['state.json'])
})
