// 统一确认中心（计划 §10.4）：待确认清单的排序和序号、按序号确认和取消、事件环和增量读取、状态快照。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ConfirmationCenter, answerApprovalOnComputer } from '../lib/center.js'
import { OwnerConfirmation, ownerConfirmFilePath } from '../lib/owner-confirm.js'
import { ApprovalBroker } from '../lib/dsh/approvals.js'
import { SessionHub } from '../lib/dsh/sessions.js'

const PASSPHRASE = 'correct horse battery'
const call = args => JSON.stringify(args)
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))

/** 一台只带确认中心用到的那几样的「远程」：接入请求、状态、设备表。 */
class FakeRemote extends EventEmitter {
  constructor() {
    super()
    this.enabled = true
    this.status = { state: 'online' }
    this.enrollment = null
    this.devices = { list: () => [{ deviceId: 'd1' }], get: () => ({ name: 'Pixel', platform: 'android' }) }
    this.decisions = []
  }
  enrollmentRequest() { return this.enrollment ?? undefined }
  decideEnrollment(deviceId, allow) {
    if (!this.enrollment || this.enrollment.deviceId !== deviceId) return false
    this.decisions.push([deviceId, allow])
    this.enrollment = null
    this.emit('enrollment', undefined)
    return true
  }
}

async function center(t, { awaitingConfirmation = null, secretBox = { status: async () => ({ available: true }) } } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'tw-center-'))
  let instance
  const ownerConfirmation = new OwnerConfirmation({ file: ownerConfirmFilePath(directory), ttlMs: 60_000, onChange: change => instance?.recordOwnerConfirmation(change) })
  await ownerConfirmation.setPassphrase(PASSPHRASE)
  const log = []
  const hub = new SessionHub({ dsh: { async readLog() { return log.slice() } } })
  const changes = []
  const remote = new FakeRemote()
  const broker = new ApprovalBroker({
    hub, enabled: () => true, answerLate: async () => {}, sandboxMode: async () => 'workspace-write',
    onChange: change => { changes.push(change); instance?.recordBrokerChange(change) },
  })
  instance = new ConfirmationCenter({ remote, broker, ownerConfirmation, channel: () => 'app', secretBox, configuration: async () => awaitingConfirmation })
  t.after(async () => { ownerConfirmation.close(); await rm(directory, { recursive: true, force: true }) })

  /** 发起一条审批，等它登记好。 */
  const ask = async (args, { callId = `call_${log.length}` } = {}) => {
    log.push({ seq: log.length, type: 'tool/call', time: Date.now(), data: { turn: 1, callId, name: 'bash', arguments: call(args) } })
    let desktop
    const outcome = broker.onApproval({ agent: { session: { header: { id: 's1' } } }, toolName: 'bash', callId, signal: new AbortController().signal },
      () => new Promise(resolve => { desktop = resolve }))
    const before = changes.length
    for (let i = 0; i < 200 && changes.length === before; i += 1) await tick(5)
    return { record: changes.at(-1).record, outcome, desktop: value => desktop(value) }
  }
  /** 发起一条 owner 确认，返回它的结算 promise；另挂一个处理器，免得没人接的拒绝变成未处理异常。 */
  const request = (kind, data) => {
    const settled = ownerConfirmation.request(kind, data)
    settled.catch(() => {})
    return settled
  }
  const entry = async kind => {
    for (let i = 0; i < 200; i += 1) {
      const found = ownerConfirmation.list().find(item => item.state === 'pending' && item.kind === kind)
      if (found) return found
      await tick(5)
    }
    throw new Error('the confirmation was never registered')
  }
  return { center: instance, remote, broker, ownerConfirmation, ask, request, entry }
}

const escalation = { command: 'curl https://x', sandbox_permissions: 'danger-full-access', justification: 'net' }

test('pending()：接入请求、owner 确认、审批按创建时间排序，序号从 1 开始', async t => {
  const { center: instance, remote, ask, request, entry } = await center(t)
  const approval = await ask(escalation)
  await tick(10)
  request('trust-device', { name: '手机' })
  const confirmation = await entry('trust-device')
  const now = Date.now()
  remote.enrollment = { deviceId: 'd9', name: 'Pixel', platform: 'android', code: '123456', startedAt: now + 1000, expiresAt: now + 120_000 }

  const { items, generatedAt } = instance.pending()
  assert.equal(typeof generatedAt, 'string')
  assert.deepEqual(items.map(item => [item.index, item.type, item.id]), [[1, 'approval', approval.record.id], [2, 'owner-confirm', confirmation.id], [3, 'enrollment', 'd9']])
  const [first, second, third] = items
  assert.equal(first.kind, 'bash')
  assert.equal(first.title, approval.record.title)
  assert.equal(first.detail, approval.record.detail.text)
  assert.equal(first.requiresPassphrase, true, 'a privileged approval needs the owner passphrase')
  assert.equal(first.expiresAt, null)
  assert.equal(first.state, 'pending')
  assert.equal(first.source, 's1')
  assert.equal(typeof first.createdAt, 'string')
  assert.equal(second.kind, 'trust-device')
  assert.equal(second.title, 'trust-device')
  assert.equal(second.detail, '{"name":"手机"}')
  assert.equal(second.requiresPassphrase, true)
  assert.equal(second.expiresAt, confirmation.expiresAt)
  assert.equal(third.kind, 'enrollment')
  assert.equal(third.title, 'Pixel')
  assert.match(third.detail, /android/)
  assert.match(third.detail, /123456/)
  assert.equal(third.requiresPassphrase, true)
  assert.equal(third.expiresAt, new Date(remote.enrollment.expiresAt).toISOString())
})

test('pending()：普通审批不要口令；owner 确认的说明截到 2 KiB', async t => {
  const { center: instance, ask, request } = await center(t)
  await ask({ command: 'ls -la' })
  await tick(10)
  request('open-workspace', { title: 'x'.repeat(4096) })
  await tick()
  const { items } = instance.pending()
  assert.equal(items[0].requiresPassphrase, false)
  assert.ok(Buffer.byteLength(items[1].detail) <= 2 * 1024)
})

test('confirmPending()：三种类型各走各的路', async t => {
  const { center: instance, remote, broker, ownerConfirmation, ask, request, entry } = await center(t)
  const approval = await ask(escalation)
  await tick(10)
  const confirmation = request('set-channel', { channel: 'app' })
  const pendingEntry = await entry('set-channel')
  // 接入请求的创建时间故意晚一点，排序不靠同一毫秒里的 id 决胜。
  const later = Date.now() + 1000
  remote.enrollment = { deviceId: 'd9', name: 'Pixel', platform: 'android', code: '123456', startedAt: later, expiresAt: later + 120_000 }
  assert.deepEqual(instance.pending().items.map(item => item.type), ['approval', 'owner-confirm', 'enrollment'])

  // 审批：提权审批不带口令不行，带对了才放行，回答记成命令行。
  await assert.rejects(instance.confirmPending(1), error => error.code === 'owner-passphrase-required')
  await assert.rejects(instance.confirmPending(1, 'wrong passphrase'), { code: 'confirm-rejected' })
  assert.deepEqual(await instance.confirmPending(1, PASSPHRASE), { ok: true, type: 'approval', id: approval.record.id, kind: 'bash', outcome: 'allowed' })
  assert.equal(await approval.outcome, 'allowed-once')
  assert.deepEqual(approval.record.by, { kind: 'cli' })
  assert.equal(broker.pendingRecords().length, 0)

  // owner 确认：序号跟着清单走（审批处理掉了，下一项成了第 1 项）。
  assert.deepEqual(await instance.confirmPending(1, PASSPHRASE), { ok: true, type: 'owner-confirm', id: pendingEntry.id, kind: 'set-channel', outcome: 'confirmed' })
  await confirmation

  // 手机接入：口令校验过就直接放行，不再挂第二条确认。
  assert.deepEqual(await instance.confirmPending(1, PASSPHRASE), { ok: true, type: 'enrollment', id: 'd9', kind: 'enrollment', outcome: 'allowed' })
  assert.deepEqual(remote.decisions, [['d9', true]])
  assert.equal(ownerConfirmation.list().filter(item => item.state === 'pending').length, 0, 'no second confirmation was created')
  assert.deepEqual(instance.pending().items, [])
})

test('cancelPending()：确认取消、接入拒绝、审批拒绝，都不要口令', async t => {
  const { center: instance, remote, broker, ownerConfirmation, ask, request, entry } = await center(t)
  const approval = await ask(escalation)
  await tick(10)
  const confirmation = request('reset-identity')
  const pendingEntry = await entry('reset-identity')
  // 接入请求的创建时间故意晚一点，排序不靠同一毫秒里的 id 决胜。
  const later = Date.now() + 1000
  remote.enrollment = { deviceId: 'd9', name: 'Pixel', platform: 'android', code: '123456', startedAt: later, expiresAt: later + 120_000 }
  assert.deepEqual(await instance.cancelPending(1), { ok: true, type: 'approval', id: approval.record.id, outcome: 'rejected' })
  assert.equal(await approval.outcome, 'rejected')
  assert.deepEqual(await instance.cancelPending(1), { ok: true, type: 'owner-confirm', id: pendingEntry.id, outcome: 'cancelled' })
  await assert.rejects(confirmation, { code: 'confirm-cancelled' })
  assert.deepEqual(await instance.cancelPending(1), { ok: true, type: 'enrollment', id: 'd9', outcome: 'declined' })
  assert.deepEqual(remote.decisions, [['d9', false]])
  assert.equal(broker.pendingRecords().length, 0)
  assert.equal(ownerConfirmation.list().filter(item => item.state === 'pending').length, 0)
})

test('confirmPending() / cancelPending()：序号按当下的清单重新解析，过期的序号是 gateway/bad-request', async t => {
  const { center: instance, ask } = await center(t)
  const first = await ask({ command: 'ls' })
  await ask({ command: 'pwd' })
  // 第 1 项被答掉：清单变短，原来的第 2 项成了第 1 项。
  await instance.cancelPending(1)
  assert.equal(await first.outcome, 'rejected')
  await assert.rejects(instance.cancelPending(2), { code: 'gateway/bad-request' })
  await assert.rejects(instance.confirmPending(0), { code: 'gateway/bad-request' })
  await assert.rejects(instance.confirmPending(99, PASSPHRASE), { code: 'gateway/bad-request' })
})

test('events()：序号单调，since 增量读取，环只留最近 512 条', async t => {
  const { center: instance, remote, ask } = await center(t)
  const first = await instance.events()
  assert.deepEqual(first.events, [], 'no since: nothing after the current seq')
  assert.equal(first.seq, 0)

  remote.status = { state: 'offline', reason: 'relay-auth' }
  remote.emit('status', remote.status)
  remote.enrollment = { deviceId: 'd9', name: 'Pixel', platform: 'android', code: '123456', startedAt: Date.now(), expiresAt: Date.now() + 1000 }
  remote.emit('enrollment', remote.enrollment)
  remote.emit('enrollment', undefined)
  // 接入请求已经结束：清单里只剩后面那条审批，序号才稳定。
  remote.enrollment = null
  remote.emit('devices')
  const approval = await ask({ command: 'ls -la' })
  await instance.cancelPending(1)

  const second = await instance.events(first.seq)
  assert.equal(second.seq, 6)
  assert.deepEqual(second.events.map(event => event.type), ['remote.status', 'device.join-requested', 'device.join-resolved', 'remote.status', 'approval.added', 'approval.resolved'])
  assert.deepEqual(second.events.map(event => event.seq), [1, 2, 3, 4, 5, 6])
  assert.equal(typeof second.events[0].at, 'string')
  assert.deepEqual({ ...second.events[0], at: undefined }, { seq: 1, at: undefined, type: 'remote.status', state: 'offline', reason: 'relay-auth' })
  assert.equal(second.events[1].deviceId, 'd9')
  assert.equal(second.events[1].name, 'Pixel')
  assert.equal(second.events[2].deviceId, 'd9')
  assert.equal(second.events[4].id, approval.record.id)
  assert.equal(second.events[4].privileged, false)
  assert.equal(second.events[5].outcome, 'rejected')

  // 增量：只给序号之后的。
  instance.push('approval.resolved', { id: 'ap_x', outcome: 'rejected' })
  const third = await instance.events(second.seq)
  assert.deepEqual(third.events.map(event => event.type), ['approval.resolved'])
  assert.equal(third.seq, 7)

  for (let i = 0; i < 600; i += 1) instance.push('remote.status', { state: 'online' })
  const fourth = await instance.events(0)
  assert.equal(fourth.events.length, 512)
  assert.equal(fourth.seq, 607)
  assert.equal(fourth.events[0].seq, 96)
  assert.equal(fourth.events.at(-1).seq, fourth.seq)
})

test('events()：owner 确认和审批的变化都进事件环', async t => {
  const { center: instance, ownerConfirmation, ask, request, entry } = await center(t)
  await tick(10)
  request('trust-device', { name: '手机' })
  const pendingEntry = await entry('trust-device')
  await assert.rejects(ownerConfirmation.confirm(pendingEntry.id, 'wrong passphrase'), { code: 'confirm-rejected' })
  const approval = await ask({ command: 'ls -la' })
  const { events } = await instance.events(0)
  assert.deepEqual(events.map(event => event.type), ['owner-confirm.requested', 'owner-confirm.rejected', 'approval.added'])
  assert.equal(events[0].id, pendingEntry.id)
  assert.equal(events[0].kind, 'trust-device')
  assert.equal(events[1].id, pendingEntry.id)
  assert.equal(events[2].sessionId, 's1')
  assert.equal(events[2].id, approval.record.id)
})

test('state()：远程、通道、密钥盒、owner 确认、接入请求和配置待确认', async t => {
  const { center: instance, remote, ownerConfirmation } = await center(t, { awaitingConfirmation: true })
  remote.enrollment = { deviceId: 'd9', name: 'Pixel', platform: 'android', code: '123456', startedAt: 1, expiresAt: 2 }
  const state = await instance.state()
  assert.deepEqual(state.remote, { enabled: true, status: { state: 'online' } })
  assert.deepEqual(state.channel, { channel: 'app' })
  assert.deepEqual(state.secretStore, { available: true })
  assert.deepEqual(state.ownerConfirm, { available: true })
  assert.equal(state.enrollment.deviceId, 'd9')
  assert.deepEqual(state.configuration, { awaitingConfirmation: true })

  // owner 口令连错三次：lockedUntil 给出来。
  for (let i = 0; i < 3; i += 1) await assert.rejects(ownerConfirmation.verify('wrong passphrase'), { code: 'confirm-rejected' })
  const locked = await instance.state()
  assert.equal(locked.ownerConfirm.available, true)
  assert.equal(typeof locked.ownerConfirm.lockedUntil, 'string')
})

test('state()：密钥盒读不到、配置服务没有时如实给出原因', async t => {
  const broken = await center(t, { secretBox: { status: async () => { throw new Error('locked') } } })
  broken.remote.enabled = false
  const state = await broken.center.state()
  assert.deepEqual(state.secretStore, { available: false, reason: 'secret-store-unavailable' })
  assert.deepEqual(state.configuration, { awaitingConfirmation: null })
  assert.equal(state.enrollment, null)
})

test('answerApprovalOnComputer()：拒绝不要口令；已结束或不存在的 id 是 gateway/bad-request', async t => {
  const { broker, ownerConfirmation, ask } = await center(t)
  const plain = await ask({ command: 'ls -la' })
  assert.deepEqual(await answerApprovalOnComputer({ broker, ownerConfirmation }, plain.record.id, 'allow-once'), { ok: true, id: plain.record.id, outcome: 'allowed' })
  assert.deepEqual(plain.record.by, { kind: 'cli' })
  await assert.rejects(answerApprovalOnComputer({ broker, ownerConfirmation }, plain.record.id, 'reject'), { code: 'gateway/bad-request' })
  await assert.rejects(answerApprovalOnComputer({ broker, ownerConfirmation }, 'ap_unknown', 'reject'), { code: 'gateway/bad-request' })
  await assert.rejects(answerApprovalOnComputer({ broker, ownerConfirmation }, plain.record.id, 'allow-always'), { code: 'gateway/bad-request' })
})
