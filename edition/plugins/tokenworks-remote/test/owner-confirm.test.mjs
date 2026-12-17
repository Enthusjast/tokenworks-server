// owner 口令确认（无头 Runtime §10.2）：口令错误、过期、重复确认、文件权限。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { OwnerConfirmation, ownerConfirmFilePath } from '../lib/owner-confirm.js'

const PASSPHRASE = 'correct horse battery'

async function owner(t, { ttlMs = 60_000, now = Date.now } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tw-owner-'))
  const file = ownerConfirmFilePath(dir)
  const confirmation = new OwnerConfirmation({ file, ttlMs, now })
  t.after(async () => { confirmation.close(); await rm(dir, { recursive: true, force: true }) })
  return { dir, file, confirmation }
}

/** request() 先核对摘要文件才登记，所以要等条目出现；先挂一个处理器，避免提前拒绝变成未处理异常。 */
async function pending(confirmation, kind, data) {
  const settled = confirmation.request(kind, data)
  settled.catch(() => {})
  for (let attempt = 0; attempt < 200; attempt++) {
    const entry = confirmation.list().find(item => item.state === 'pending')
    if (entry) return { settled, entry }
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('the confirmation was never registered')
}

test('没配口令时一律拒绝', async t => {
  const { confirmation } = await owner(t)
  assert.deepEqual(await confirmation.status(), { available: false, reason: 'confirm-not-configured' })
  await assert.rejects(confirmation.request('reset-identity'), { code: 'confirm-unavailable' })
  await assert.rejects(confirmation.setPassphrase('short'), { code: 'passphrase-too-short' })
})

test('设置口令写 0600 摘要文件；已有口令时不能直接覆盖', async t => {
  const { file, confirmation } = await owner(t)
  assert.deepEqual(await confirmation.setPassphrase(PASSPHRASE), { available: true, file })
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  const record = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(record.algorithm, 'scrypt')
  assert.equal(JSON.stringify(record).includes(PASSPHRASE), false)
  await assert.rejects(confirmation.setPassphrase('another passphrase'), { code: 'confirm-already-configured' })
})

test('确认要带口令：口令不对拒绝，对了就放行，且只能确认一次', async t => {
  const { confirmation } = await owner(t)
  await confirmation.setPassphrase(PASSPHRASE)
  const { settled, entry } = await pending(confirmation, 'trust-device', { name: '手机', platform: 'android', code: '123456' })
  assert.equal(entry.kind, 'trust-device')
  assert.equal(entry.data.code, '123456')

  await assert.rejects(confirmation.confirm(entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  assert.equal(confirmation.list()[0].attempts, 1)
  assert.equal(confirmation.list()[0].state, 'pending')

  assert.deepEqual(await confirmation.confirm(entry.id, PASSPHRASE), { id: entry.id, kind: 'trust-device', state: 'confirmed' })
  await settled
  // 重复确认：已经结算的确认不能再用。
  await assert.rejects(confirmation.confirm(entry.id, PASSPHRASE), { code: 'confirm-expired' })
  await assert.rejects(confirmation.confirm('unknown-id', PASSPHRASE), { code: 'confirm-unknown' })
})

test('连续 5 次口令不对，这次确认作废', async t => {
  const { confirmation } = await owner(t)
  await confirmation.setPassphrase(PASSPHRASE)
  const { settled, entry } = await pending(confirmation, 'set-channel', { channel: 'app' })
  for (let attempt = 1; attempt < 5; attempt++) await assert.rejects(confirmation.confirm(entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  await assert.rejects(confirmation.confirm(entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  await assert.rejects(settled, { code: 'confirm-rejected' })
  assert.equal(confirmation.list()[0].state, 'failed')
  // 作废之后即使口令正确也不能再确认。
  await assert.rejects(confirmation.confirm(entry.id, PASSPHRASE), { code: 'confirm-expired' })
})

test('过期的确认不能确认；取消和宿主退出都会让调用方结束', async t => {
  let clock = Date.now()
  const { confirmation } = await owner(t, { ttlMs: 5_000, now: () => clock })
  await confirmation.setPassphrase(PASSPHRASE)
  const first = await pending(confirmation, 'reset-identity')
  clock += 5_001
  await assert.rejects(confirmation.confirm(first.entry.id, PASSPHRASE), { code: 'confirm-expired' })
  await assert.rejects(first.settled, { code: 'confirm-expired' })

  const second = await pending(confirmation, 'clear-enroll-block')
  assert.deepEqual(confirmation.cancel(second.entry.id), { id: second.entry.id, kind: 'clear-enroll-block', state: 'cancelled' })
  await assert.rejects(second.settled, { code: 'confirm-cancelled' })
  assert.throws(() => confirmation.cancel(second.entry.id), { code: 'confirm-expired' })
  assert.throws(() => confirmation.cancel('unknown-id'), { code: 'confirm-unknown' })

  const third = await pending(confirmation, 'open-workspace', { title: '论文' })
  confirmation.close()
  await assert.rejects(third.settled, { code: 'confirm-cancelled' })
})

test('摘要文件权限不是 0600 时不可用', async t => {
  const { file, confirmation } = await owner(t)
  await confirmation.setPassphrase(PASSPHRASE)
  await chmod(file, 0o644)
  assert.deepEqual(await confirmation.status(), { available: false, reason: 'confirm-file-permissions' })
  await assert.rejects(confirmation.request('reset-identity'), { code: 'confirm-unavailable' })
})

test('换口令要带旧口令；换完旧口令失效', async t => {
  const { confirmation } = await owner(t)
  await confirmation.setPassphrase(PASSPHRASE)
  await assert.rejects(confirmation.rotatePassphrase('wrong passphrase', 'another passphrase'), { code: 'confirm-rejected' })
  assert.deepEqual(await confirmation.rotatePassphrase(PASSPHRASE, 'another passphrase'), { available: true, file: confirmation.file })
  const { settled, entry } = await pending(confirmation, 'reset-identity')
  await assert.rejects(confirmation.confirm(entry.id, PASSPHRASE), { code: 'confirm-rejected' })
  await confirmation.confirm(entry.id, 'another passphrase')
  await settled
})
