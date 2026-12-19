// 提权审批必须经 owner 口令（计划 §10.5）：插件这一层怎么登记确认、确认后怎么替手机回答、命令行怎么带口令回答。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { ApprovalBroker } from '../lib/dsh/approvals.js'
import { SessionHub } from '../lib/dsh/sessions.js'
import { OwnerConfirmation, ownerConfirmFilePath } from '../lib/owner-confirm.js'

// index.js 依赖官方的 typert 包，本插件测试不装依赖：换成一个只提供用到的名字的替身。
const stub = `export class RemoteError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details } }
export function Remote() { return () => {} }
export class TypertRemoteService { constructor(ctx) { this.ctx = ctx } }`
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-typert-protocol') return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
    return next(specifier, context)
  },
})
const { default: TokenworksRemote } = await import('../lib/index.js')

const PASSPHRASE = 'correct horse battery'
const call = args => JSON.stringify(args)
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))

async function setup(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'tw-privileged-'))
  const ownerConfirmation = new OwnerConfirmation({ file: ownerConfirmFilePath(directory), ttlMs: 60_000 })
  await ownerConfirmation.setPassphrase(PASSPHRASE)
  const log = []
  const hub = new SessionHub({ dsh: { async readLog() { return log.slice() } } })
  const changes = []
  const broker = new ApprovalBroker({ hub, enabled: () => true, onChange: change => changes.push(change), answerLate: async () => {}, sandboxMode: async () => 'workspace-write' })
  const notices = [], writes = []
  const self = Object.create(TokenworksRemote.prototype)
  Object.assign(self, {
    ownerConfirmation, broker,
    remote: { devices: { get: () => ({ name: 'Pixel', platform: 'android' }) } },
    notices: { notify: event => notices.push(event) },
    audit: { write: async (event, fields) => { writes.push([event, fields]) } },
  })
  t.after(async () => { ownerConfirmation.close(); await rm(directory, { recursive: true, force: true }) })

  const ask = async (args, { callId = `call_${log.length}` } = {}) => {
    log.push({ seq: log.length, type: 'tool/call', time: Date.now(), data: { turn: 1, callId, name: 'bash', arguments: call(args) } })
    let desktop
    const outcome = broker.onApproval({ agent: { session: { header: { id: 's1' } } }, toolName: 'bash', callId, signal: new AbortController().signal },
      () => new Promise(resolve => { desktop = resolve }))
    const before = changes.length
    for (let i = 0; i < 200 && changes.length === before; i += 1) await tick(5)
    return { record: changes.at(-1).record, outcome, desktop: value => desktop(value) }
  }
  const escalation = () => ask({ command: 'curl https://x', sandbox_permissions: 'danger-full-access', justification: 'net' })
  const pendingConfirm = async () => {
    for (let i = 0; i < 200; i += 1) {
      const found = ownerConfirmation.list().find(item => item.state === 'pending' && item.kind === 'approval-escalation')
      if (found) return found
      await tick(5)
    }
    throw new Error('the owner confirmation was never registered')
  }
  return { self, broker, ownerConfirmation, notices, writes, ask, escalation, pendingConfirm }
}

test('手机想允许提权审批：登记一条 approval-escalation 确认；确认后替这台手机允许', async t => {
  const { self, broker, ownerConfirmation, notices, writes, escalation, pendingConfirm } = await setup(t)
  const approval = await escalation()
  self.privilegedAllowFromDevice(approval.record.id, 'phone-1')
  const confirmation = await pendingConfirm()
  assert.equal(confirmation.kind, 'approval-escalation')
  assert.deepEqual(confirmation.data, { approvalId: approval.record.id, toolName: 'bash', title: approval.record.title, deviceId: 'phone-1' })
  assert.equal(approval.record.state, 'pending', 'the approval is still waiting')
  assert.equal(broker.pendingRecords().length, 1)

  // 同一台手机再试一次：同一条审批只挂一条确认。
  self.privilegedAllowFromDevice(approval.record.id, 'phone-1')
  await tick()
  assert.equal(ownerConfirmation.list().filter(item => item.state === 'pending').length, 1)

  await ownerConfirmation.confirm(confirmation.id, PASSPHRASE)
  await tick()
  assert.equal(approval.record.state, 'allowed')
  assert.deepEqual(approval.record.by, { kind: 'device', deviceId: 'phone-1' })
  assert.equal(await approval.outcome, 'allowed-once')
  assert.deepEqual(notices, [{ type: 'escalation-allowed', deviceId: 'phone-1', approvalId: approval.record.id, toolName: 'bash', name: 'Pixel', platform: 'android' }])
  assert.deepEqual(writes, [['phone-approval', { deviceId: 'phone-1', approvalId: approval.record.id, outcome: 'allowed', sessionId: 's1', toolName: 'bash', category: 'command', escalation: true }]])
})

test('确认时审批已经结束：什么都不做', async t => {
  const { self, broker, ownerConfirmation, notices, writes, escalation, pendingConfirm } = await setup(t)
  const approval = await escalation()
  self.privilegedAllowFromDevice(approval.record.id, 'phone-1')
  const confirmation = await pendingConfirm()
  broker.answerApproval(approval.record.id, 'reject', 'phone-2')
  await ownerConfirmation.confirm(confirmation.id, PASSPHRASE)
  await tick()
  assert.equal(approval.record.state, 'rejected')
  assert.deepEqual(approval.record.by, { kind: 'device', deviceId: 'phone-2' })
  assert.deepEqual(notices, [])
  assert.deepEqual(writes, [])
})

test('确认被取消或过期：手机那一次允许不会生效', async t => {
  const { self, ownerConfirmation, escalation, pendingConfirm } = await setup(t)
  const approval = await escalation()
  self.privilegedAllowFromDevice(approval.record.id, 'phone-1')
  const confirmation = await pendingConfirm()
  ownerConfirmation.cancel(confirmation.id)
  await tick()
  assert.equal(approval.record.state, 'pending')
})

test('命令行回答（answerApproval）：提权审批不带口令不行，带对了才放行', async t => {
  const { self, escalation } = await setup(t)
  const approval = await escalation()
  await assert.rejects(self.answerApproval(approval.record.id, 'allow-once'), error => error.code === 'owner-passphrase-required')
  await assert.rejects(self.answerApproval(approval.record.id, 'allow-once', 'wrong passphrase'), error => error.code === 'confirm-rejected')
  assert.equal(approval.record.state, 'pending')
  assert.deepEqual(await self.answerApproval(approval.record.id, 'allow-once', PASSPHRASE), { ok: true, id: approval.record.id, outcome: 'allowed' })
  assert.deepEqual(approval.record.by, { kind: 'cli' })
  assert.equal(await approval.outcome, 'allowed-once')
  await assert.rejects(self.answerApproval(approval.record.id, 'reject'), error => error.code === 'gateway/bad-request')
})

test('命令行回答（answerApproval）：拒绝不要口令，普通审批也不要口令', async t => {
  const { self, ask, escalation } = await setup(t)
  const plain = await ask({ command: 'ls -la' })
  assert.deepEqual(await self.answerApproval(plain.record.id, 'allow-once'), { ok: true, id: plain.record.id, outcome: 'allowed' })
  const privileged = await escalation()
  assert.deepEqual(await self.answerApproval(privileged.record.id, 'reject'), { ok: true, id: privileged.record.id, outcome: 'rejected' })
  await assert.rejects(self.answerApproval('ap_unknown', 'reject'), error => error.code === 'gateway/bad-request')
})

test('approvals()：还在等的在前，最近结束的在后，字段齐全', async t => {
  const { self, ask, escalation } = await setup(t)
  const done = await ask({ command: 'ls -la' })
  await self.answerApproval(done.record.id, 'allow-once')
  const waiting = await escalation()
  const { items } = self.approvals()
  assert.deepEqual(items.map(item => [item.id, item.state]), [[waiting.record.id, 'pending'], [done.record.id, 'allowed']])
  const [first, second] = items
  assert.equal(first.toolName, 'bash')
  assert.equal(first.sessionId, 's1')
  assert.equal(first.sessionTitle, '')
  assert.equal(first.category, 'command')
  assert.equal(first.detail, waiting.record.detail.text)
  assert.equal(first.truncated, false)
  assert.equal(first.desktopOnly, false)
  assert.equal(first.desktopOnlyReason, null)
  assert.equal(first.escalation, true)
  assert.equal(first.privileged, true)
  assert.equal(typeof first.createdAt, 'string')
  assert.equal(first.resolvedAt, null)
  assert.equal(first.by, null)
  assert.deepEqual(second.by, { kind: 'cli' })
  assert.equal(typeof second.resolvedAt, 'string')
})
