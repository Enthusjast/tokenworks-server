// owner 口令确认（无头 Runtime §10.2）：口令错误、过期、重复确认、文件权限；
// 计划 §10.4 的加固：全局失败计数和指数退避、挂起上限、重复合并、审计、verify()。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { OwnerConfirmation, lockoutMs, ownerConfirmFilePath } from '../lib/owner-confirm.js'

const PASSPHRASE = 'correct horse battery'
/** 退避叠起来会超过默认的 60 秒有效期，要连错多次的用例得给足有效期。 */
const LONG_TTL = 600_000

async function owner(t, { ttlMs = 60_000, now = Date.now, audit, onChange, kindPendingLimit, pendingLimit } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tw-owner-'))
  const file = ownerConfirmFilePath(dir)
  const confirmation = new OwnerConfirmation({ file, ttlMs, now, audit, onChange, ...(kindPendingLimit ? { kindPendingLimit } : {}), ...(pendingLimit ? { pendingLimit } : {}) })
  t.after(async () => { confirmation.close(); await rm(dir, { recursive: true, force: true }) })
  return { dir, file, confirmation }
}

/** request() 先核对摘要文件才登记，所以要等条目出现；先挂一个处理器，避免提前拒绝变成未处理异常。 */
async function pending(confirmation, kind, data, options) {
  const settled = confirmation.request(kind, data, options)
  settled.catch(() => {})
  const wanted = JSON.stringify(data ?? {})
  for (let attempt = 0; attempt < 200; attempt++) {
    const entry = confirmation.list().find(item => item.state === 'pending' && item.kind === kind && JSON.stringify(item.data ?? {}) === wanted)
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

test('连续 5 次口令不对，这次确认作废（中间要等过全局退避）', async t => {
  let clock = Date.now()
  const { confirmation } = await owner(t, { ttlMs: LONG_TTL, now: () => clock })
  await confirmation.setPassphrase(PASSPHRASE)
  const { settled, entry } = await pending(confirmation, 'set-channel', { channel: 'app' })
  for (let attempt = 1; attempt <= 5; attempt++) {
    clock += lockoutMs(attempt - 1)
    await assert.rejects(confirmation.confirm(entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  }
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

test('全局退避：第 3 次起锁定且不跑 scrypt；锁定期间取消、列表、新确认照常；口令对了清零', async t => {
  let clock = Date.now()
  const { confirmation } = await owner(t, { ttlMs: LONG_TTL, now: () => clock })
  await confirmation.setPassphrase(PASSPHRASE)
  const { entry } = await pending(confirmation, 'reset-identity')
  await assert.rejects(confirmation.confirm(entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  await assert.rejects(confirmation.verify('wrong passphrase'), { code: 'confirm-rejected' })
  await assert.rejects(confirmation.verify('wrong passphrase'), { code: 'confirm-rejected' })

  const attempts = confirmation.list()[0].attempts
  // 第 3 次之后锁定：三条路径都直接拒绝，连口令是对的也不行，而且不消耗这条确认的次数。
  await assert.rejects(confirmation.confirm(entry.id, PASSPHRASE), error => error.code === 'confirm-locked' && error.details.retryAfterMs === 60_000)
  assert.equal(confirmation.list()[0].attempts, attempts)
  await assert.rejects(confirmation.verify(PASSPHRASE), { code: 'confirm-locked' })
  await assert.rejects(confirmation.rotatePassphrase(PASSPHRASE, 'another passphrase'), { code: 'confirm-locked' })
  assert.equal((await confirmation.status()).lockedUntil, new Date(clock + 60_000).toISOString())

  // 锁定期间还能取消、还能发起新的确认（发起不需要口令）。
  const other = await pending(confirmation, 'clear-enroll-block')
  assert.equal(confirmation.cancel(other.entry.id).state, 'cancelled')
  await assert.rejects(other.settled, { code: 'confirm-cancelled' })

  // 等过去：口令正确就把计数和锁定一起清掉。
  clock += 60_001
  assert.deepEqual(await confirmation.verify(PASSPHRASE), { verified: true })
  assert.equal((await confirmation.status()).lockedUntil, undefined)
  await confirmation.confirm(entry.id, PASSPHRASE)
})

test('退避时长：60 秒起逐次翻倍，最多 15 分钟', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(lockoutMs), [0, 0, 60_000, 120_000, 240_000, 480_000, 900_000])
  assert.equal(lockoutMs(20), 900_000)
})

test('verify()：不针对某条确认的口令校验，共用全局计数', async t => {
  const { confirmation } = await owner(t)
  await assert.rejects(confirmation.verify(PASSPHRASE), { code: 'confirm-unavailable' })
  await confirmation.setPassphrase(PASSPHRASE)
  assert.deepEqual(await confirmation.verify(PASSPHRASE), { verified: true })
  await assert.rejects(confirmation.verify('wrong passphrase'), { code: 'confirm-rejected' })
  await assert.rejects(confirmation.verify(''), { code: 'confirm-rejected' })
  assert.equal(confirmation.list().length, 0, 'verify 不登记确认')
})

test('挂起上限：同一个 kind 最多 3 条，全局最多 16 条', async t => {
  const { confirmation } = await owner(t)
  await confirmation.setPassphrase(PASSPHRASE)
  for (const name of ['手机 1', '手机 2', '手机 3']) await pending(confirmation, 'trust-device', { name })
  await assert.rejects(confirmation.request('trust-device', { name: '手机 4' }), { code: 'confirm-limit' })

  for (const kind of ['set-channel', 'reset-identity', 'clear-enroll-block', 'open-workspace']) {
    for (let i = 0; i < 3; i++) await pending(confirmation, kind, { i })
  }
  await pending(confirmation, 'approval-escalation', { approvalId: 'ap_1' })
  assert.equal(confirmation.list().filter(item => item.state === 'pending').length, 16)
  await assert.rejects(confirmation.request('approval-escalation', { approvalId: 'ap_2' }), { code: 'confirm-limit' })
})

test('重复请求合并：同一个 kind + dedupeKey（或同一份 data）只挂一条', async t => {
  const { confirmation } = await owner(t)
  await confirmation.setPassphrase(PASSPHRASE)
  const first = await pending(confirmation, 'approval-escalation', { approvalId: 'ap_1', toolName: 'bash' }, { dedupeKey: 'ap_1' })
  const again = confirmation.request('approval-escalation', { approvalId: 'ap_1', toolName: 'bash' }, { dedupeKey: 'ap_1' })
  again.catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(confirmation.list().length, 1, '同一个 dedupeKey 合并成一条')

  // 不给 dedupeKey 时按 data 的稳定 JSON 认：字段顺序不同也算同一条；显式给了别的 key 才是另一条。
  const second = await pending(confirmation, 'approval-escalation', { toolName: 'write', approvalId: 'ap_2' })
  const reordered = confirmation.request('approval-escalation', { approvalId: 'ap_2', toolName: 'write' })
  reordered.catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(confirmation.list().length, 2, '同一份 data 合并成一条')

  await confirmation.confirm(first.entry.id, PASSPHRASE)
  await first.settled
  await again
  await confirmation.confirm(second.entry.id, PASSPHRASE)
  await second.settled
  await reordered
  // 确认结算之后，再来同样的请求就是一条新的。
  await pending(confirmation, 'approval-escalation', { approvalId: 'ap_1', toolName: 'bash' }, { dedupeKey: 'ap_1' })
  assert.equal(confirmation.list().length, 3)
})

test('审计：请求、允许、拒绝、锁定、取消、过期、作废都记一笔；审计失败不影响流程', async t => {
  const events = []
  let clock = Date.now()
  const audit = async (event, fields) => { events.push({ event, ...fields }) }

  const a = await owner(t, { ttlMs: LONG_TTL, now: () => clock, audit })
  await a.confirmation.setPassphrase(PASSPHRASE)
  const first = await pending(a.confirmation, 'trust-device', { name: '手机' })
  await assert.rejects(a.confirmation.confirm(first.entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  await assert.rejects(a.confirmation.verify('wrong passphrase'), { code: 'confirm-rejected' })
  await assert.rejects(a.confirmation.verify('wrong passphrase'), { code: 'confirm-rejected' })
  await assert.rejects(a.confirmation.verify(PASSPHRASE), { code: 'confirm-locked' })
  const second = await pending(a.confirmation, 'reset-identity')
  a.confirmation.cancel(second.entry.id)
  await assert.rejects(second.settled, { code: 'confirm-cancelled' })
  clock += 60_001
  await a.confirmation.confirm(first.entry.id, PASSPHRASE)
  await first.settled

  const b = await owner(t, { ttlMs: 5_000, now: () => clock, audit })
  await b.confirmation.setPassphrase(PASSPHRASE)
  const third = await pending(b.confirmation, 'open-workspace', { title: '论文' })
  clock += 5_001
  await assert.rejects(b.confirmation.confirm(third.entry.id, PASSPHRASE), { code: 'confirm-expired' })
  await assert.rejects(third.settled, { code: 'confirm-expired' })

  const c = await owner(t, { ttlMs: LONG_TTL, now: () => clock, audit })
  await c.confirmation.setPassphrase(PASSPHRASE)
  const fourth = await pending(c.confirmation, 'set-channel', { channel: 'app' })
  for (let attempt = 1; attempt <= 5; attempt++) {
    clock += lockoutMs(attempt - 1)
    await assert.rejects(c.confirmation.confirm(fourth.entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  }
  await assert.rejects(fourth.settled, { code: 'confirm-rejected' })

  assert.deepEqual(events.map(entry => entry.event), ['owner-confirm-requested', 'owner-confirm-rejected', 'owner-confirm-rejected', 'owner-confirm-rejected',
    'owner-confirm-locked', 'owner-confirm-requested', 'owner-confirm-cancelled', 'owner-confirm-allowed',
    'owner-confirm-requested', 'owner-confirm-expired',
    'owner-confirm-requested', 'owner-confirm-rejected', 'owner-confirm-rejected', 'owner-confirm-rejected', 'owner-confirm-rejected', 'owner-confirm-rejected', 'owner-confirm-failed'])
  assert.deepEqual([events[1].failures, events[2].failures, events[3].failures], [1, 2, 3])
  assert.equal(events[4].retryAfterMs, 60_000)

  // 审计抛错（或拒绝）不影响确认本身。
  const broken = await owner(t, { audit: () => { throw new Error('audit is gone') } })
  await broken.confirmation.setPassphrase(PASSPHRASE)
  const { settled, entry } = await pending(broken.confirmation, 'reset-identity')
  await broken.confirmation.confirm(entry.id, PASSPHRASE)
  await settled
})

test('onChange：请求、拒绝、取消、过期、作废、确认都会通知确认中心', async t => {
  const changes = []
  const listen = change => changes.push(change)
  let clock = Date.now()

  const a = await owner(t, { now: () => clock, onChange: listen })
  await a.confirmation.setPassphrase(PASSPHRASE)
  const first = await pending(a.confirmation, 'trust-device', { name: '手机' })
  await assert.rejects(a.confirmation.confirm(first.entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  const second = await pending(a.confirmation, 'reset-identity')
  a.confirmation.cancel(second.entry.id)
  await assert.rejects(second.settled, { code: 'confirm-cancelled' })

  const b = await owner(t, { ttlMs: 5_000, now: () => clock, onChange: listen })
  await b.confirmation.setPassphrase(PASSPHRASE)
  const third = await pending(b.confirmation, 'open-workspace', { title: '论文' })
  clock += 5_001
  await assert.rejects(b.confirmation.confirm(third.entry.id, PASSPHRASE), { code: 'confirm-expired' })
  await assert.rejects(third.settled, { code: 'confirm-expired' })

  const c = await owner(t, { ttlMs: LONG_TTL, now: () => clock, onChange: listen })
  await c.confirmation.setPassphrase(PASSPHRASE)
  const fourth = await pending(c.confirmation, 'set-channel', { channel: 'app' })
  for (let attempt = 1; attempt <= 5; attempt++) {
    clock += lockoutMs(attempt - 1)
    await assert.rejects(c.confirmation.confirm(fourth.entry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  }
  await assert.rejects(fourth.settled, { code: 'confirm-rejected' })
  clock += lockoutMs(5)
  // verify() 没有条目，事件里 entry 是 undefined。
  assert.deepEqual(await c.confirmation.verify(PASSPHRASE), { verified: true })

  assert.deepEqual(changes.map(change => change.type), ['requested', 'rejected', 'requested', 'cancelled', 'requested', 'expired',
    'requested', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'failed', 'confirmed'])
  assert.equal(changes[0].entry.kind, 'trust-device')
  assert.equal(changes.at(-2).entry.state, 'failed')
  assert.equal(changes.at(-1).entry, undefined)
})
