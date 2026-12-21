// 统一确认中心（计划 §10.4）：待确认清单的排序和序号、按序号确认和取消、事件环和增量读取、状态快照。
// 2026-12-21 起不再有 owner 口令确认：清单里只有手机接入和审批，都直接处理。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ConfirmationCenter, answerApprovalOnComputer } from '../lib/center.js'
import { ApprovalBroker } from '../lib/dsh/approvals.js'
import { SessionHub } from '../lib/dsh/sessions.js'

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
  const log = []
  const hub = new SessionHub({ dsh: { async readLog() { return log.slice() } } })
  const changes = []
  const remote = new FakeRemote()
  let instance
  const broker = new ApprovalBroker({
    hub, enabled: () => true, answerLate: async () => {}, sandboxMode: async () => 'workspace-write',
    onChange: change => { changes.push(change); instance?.recordBrokerChange(change) },
  })
  instance = new ConfirmationCenter({ remote, broker, channel: () => 'app', secretBox, configuration: async () => awaitingConfirmation })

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
  return { center: instance, remote, broker, ask }
}

const escalation = { command: 'curl https://x', sandbox_permissions: 'danger-full-access', justification: 'net' }
const laterEnrollment = remote => {
  // 接入请求的创建时间故意晚一点，排序不靠同一毫秒里的 id 决胜。
  const later = Date.now() + 1000
  remote.enrollment = { deviceId: 'd9', name: 'Pixel', platform: 'android', code: '123456', startedAt: later, expiresAt: later + 120_000 }
}

test('pending()：接入请求和审批按创建时间排序，序号从 1 开始', async t => {
  const { center: instance, remote, ask } = await center(t)
  const approval = await ask(escalation)
  await tick(10)
  laterEnrollment(remote)

  const { items, generatedAt } = instance.pending()
  assert.equal(typeof generatedAt, 'string')
  assert.deepEqual(items.map(item => [item.index, item.type, item.id]), [[1, 'approval', approval.record.id], [2, 'enrollment', 'd9']])
  const [first, second] = items
  assert.equal(first.kind, 'bash')
  assert.equal(first.title, approval.record.title)
  assert.equal(first.detail, approval.record.detail.text)
  assert.equal(first.privileged, true, '越出沙箱的审批标成提权')
  assert.equal(first.expiresAt, null)
  assert.equal(first.state, 'pending')
  assert.equal(first.source, 's1')
  assert.equal(typeof first.createdAt, 'string')
  assert.equal(second.kind, 'enrollment')
  assert.equal(second.title, 'Pixel')
  assert.match(second.detail, /android/)
  assert.match(second.detail, /123456/)
  assert.equal(second.expiresAt, new Date(remote.enrollment.expiresAt).toISOString())
})

test('pending()：普通审批不标提权', async t => {
  const { center: instance, ask } = await center(t)
  await ask({ command: 'ls -la' })
  await tick()
  const { items } = instance.pending()
  assert.equal(items[0].privileged, false)
})

test('confirmPending()：审批和手机接入直接处理，不要口令', async t => {
  const { center: instance, remote, broker, ask } = await center(t)
  const approval = await ask(escalation)
  await tick(10)
  laterEnrollment(remote)
  assert.deepEqual(instance.pending().items.map(item => item.type), ['approval', 'enrollment'])

  // 提权审批：直接放行，回答记成命令行。
  assert.deepEqual(instance.confirmPending(1), { ok: true, type: 'approval', id: approval.record.id, kind: 'bash', outcome: 'allowed' })
  assert.equal(await approval.outcome, 'allowed-once')
  assert.deepEqual(approval.record.by, { kind: 'cli' })
  assert.equal(broker.pendingRecords().length, 0)

  // 手机接入：序号跟着清单走（审批处理掉了，接入成了第 1 项），直接信任。
  assert.deepEqual(instance.confirmPending(1), { ok: true, type: 'enrollment', id: 'd9', kind: 'enrollment', outcome: 'allowed' })
  assert.deepEqual(remote.decisions, [['d9', true]])
  assert.deepEqual(instance.pending().items, [])
})

test('cancelPending()：审批拒绝、接入拒绝', async t => {
  const { center: instance, remote, broker, ask } = await center(t)
  const approval = await ask(escalation)
  await tick(10)
  laterEnrollment(remote)
  assert.deepEqual(instance.cancelPending(1), { ok: true, type: 'approval', id: approval.record.id, outcome: 'rejected' })
  assert.equal(await approval.outcome, 'rejected')
  assert.deepEqual(instance.cancelPending(1), { ok: true, type: 'enrollment', id: 'd9', outcome: 'declined' })
  assert.deepEqual(remote.decisions, [['d9', false]])
  assert.equal(broker.pendingRecords().length, 0)
})

test('confirmPending() / cancelPending()：序号按当下的清单重新解析，过期的序号是 gateway/bad-request', async t => {
  const { center: instance, ask } = await center(t)
  const first = await ask({ command: 'ls' })
  await ask({ command: 'pwd' })
  // 第 1 项被答掉：清单变短，原来的第 2 项成了第 1 项。
  instance.cancelPending(1)
  assert.equal(await first.outcome, 'rejected')
  assert.throws(() => instance.cancelPending(2), { code: 'gateway/bad-request' })
  assert.throws(() => instance.confirmPending(0), { code: 'gateway/bad-request' })
  assert.throws(() => instance.confirmPending(99), { code: 'gateway/bad-request' })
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
  instance.cancelPending(1)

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

test('events()：审批的变化进事件环', async t => {
  const { center: instance, ask } = await center(t)
  const approval = await ask({ command: 'ls -la' })
  const { events } = await instance.events(0)
  assert.deepEqual(events.map(event => event.type), ['approval.added'])
  assert.equal(events[0].sessionId, 's1')
  assert.equal(events[0].id, approval.record.id)
})

test('state()：远程、通道、密钥盒、接入请求和配置待确认', async t => {
  const { center: instance, remote } = await center(t, { awaitingConfirmation: true })
  remote.enrollment = { deviceId: 'd9', name: 'Pixel', platform: 'android', code: '123456', startedAt: 1, expiresAt: 2 }
  const state = await instance.state()
  assert.deepEqual(state.remote, { enabled: true, status: { state: 'online' } })
  assert.deepEqual(state.channel, { channel: 'app' })
  assert.deepEqual(state.secretStore, { available: true })
  assert.equal(state.ownerConfirm, undefined, '不再有 owner 确认')
  assert.equal(state.enrollment.deviceId, 'd9')
  assert.deepEqual(state.configuration, { awaitingConfirmation: true })
})

test('state()：密钥盒读不到、配置服务没有时如实给出原因', async t => {
  const broken = await center(t, { secretBox: { status: async () => { throw new Error('locked') } } })
  broken.remote.enabled = false
  const state = await broken.center.state()
  assert.deepEqual(state.secretStore, { available: false, reason: 'secret-store-unavailable' })
  assert.deepEqual(state.configuration, { awaitingConfirmation: null })
  assert.equal(state.enrollment, null)
})

test('answerApprovalOnComputer()：提权审批也不要口令；已结束或不存在的 id 是 gateway/bad-request', async t => {
  const { broker, ask } = await center(t)
  const plain = await ask({ command: 'ls -la' })
  assert.deepEqual(answerApprovalOnComputer({ broker }, plain.record.id, 'allow-once'), { ok: true, id: plain.record.id, outcome: 'allowed' })
  assert.deepEqual(plain.record.by, { kind: 'cli' })
  const escalated = await ask(escalation)
  assert.deepEqual(answerApprovalOnComputer({ broker }, escalated.record.id, 'allow-once'), { ok: true, id: escalated.record.id, outcome: 'allowed' })
  assert.equal(await escalated.outcome, 'allowed-once')
  assert.throws(() => answerApprovalOnComputer({ broker }, plain.record.id, 'reject'), { code: 'gateway/bad-request' })
  assert.throws(() => answerApprovalOnComputer({ broker }, 'ap_unknown', 'reject'), { code: 'gateway/bad-request' })
  assert.throws(() => answerApprovalOnComputer({ broker }, plain.record.id, 'allow-always'), { code: 'gateway/bad-request' })
})
