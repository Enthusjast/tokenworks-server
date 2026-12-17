// 设置页「最近操作」：每台手机最近的连接、发消息、审批、回答提问（remote-trust.md §4.4，评审中 4）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AuditLog } from '../lib/records.js'
import { CompanionHost } from '../lib/companion-host.js'
import { CompanionError } from '../lib/util.js'

test('activity lists each phone’s recent operations newest first, without other events, capped per phone', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-activity-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let clock = Date.parse('2026-11-30T08:00:00Z')
  const audit = new AuditLog(directory, { now: () => new Date(clock) })
  const write = async (event, fields) => { clock += 1000; await audit.write(event, fields) }
  await write('remote-on', {})
  await write('phone-connect', { deviceId: 'd1' })
  await write('phone-prompt', { deviceId: 'd1', sessionId: 's1', requestId: 'r1' })
  await write('phone-approval', { deviceId: 'd1', approvalId: 'ap_1', outcome: 'rejected', sessionId: 's1' })
  await write('phone-approval-refused', { deviceId: 'd1', approvalId: 'ap_2', sessionId: 's1' })
  await write('enroll-allowed', { deviceId: 'd2', name: 'x' })
  await write('phone-question', { deviceId: 'd2', questionId: 'q1', sessionId: 's2' })
  clock += 86_400_000
  await write('phone-cancel', { deviceId: 'd1', sessionId: 's1' })

  const activity = await audit.activityByDevice()
  assert.deepEqual(activity.d1.map(entry => entry.event), ['phone-cancel', 'phone-approval-refused', 'phone-approval', 'phone-prompt', 'phone-connect'])
  assert.deepEqual(activity.d1[2], { time: '2026-11-30T08:00:04.000Z', event: 'phone-approval', sessionId: 's1', outcome: 'rejected' })
  assert.deepEqual(activity.d2.map(entry => entry.event), ['phone-question'], 'enrollment records are not phone operations')
  assert.equal((await audit.activityByDevice({ perDevice: 2 })).d1.length, 2)
  assert.deepEqual(await new AuditLog(undefined).activityByDevice(), {})
})

test('a phone trying to allow a desktop-only approval is recorded, then refused', async () => {
  const writes = []
  const broker = {
    approvalFacts: () => ({ sessionId: 's1', toolName: 'bash', category: 'command', escalation: false }),
    answerApproval: () => { throw new CompanionError('forbidden', 'only on the computer', { details: { reason: 'desktop-only' } }) },
  }
  const host = new CompanionHost({ dsh: {}, hub: { summaryListeners: new Set() }, broker, audit: { write: async (event, fields) => { writes.push([event, fields]) } }, ledger: {},
    hostName: () => 'pc', productVersion: () => '0.2.206', openWorkspaces: () => [] })
  await assert.rejects(host.execute('approvals.answer', { id: 'ap_9', decision: 'allow-once' }, new Uint8Array(), { deviceId: 'd1' }),
    error => error.details?.reason === 'desktop-only')
  assert.deepEqual(writes, [['phone-approval-refused', { deviceId: 'd1', approvalId: 'ap_9', sessionId: 's1', toolName: 'bash', category: 'command' }]])
})

// 审计 M-2(a)：手机批准越出沙箱的申请时，审计行带 escalation、toolName、category，电脑上弹通知；拒绝和普通审批不弹。
test('a phone allowing an escalation is audited as such and announced on the computer', async () => {
  const writes = [], notices = []
  let facts = { sessionId: 's1', toolName: 'bash', category: 'command', escalation: true }
  let outcome = 'allowed'
  const broker = { approvalFacts: () => facts, answerApproval: () => ({ outcome }) }
  const host = new CompanionHost({ dsh: {}, hub: { summaryListeners: new Set() }, broker, audit: { write: async (event, fields) => { writes.push([event, fields]) } }, ledger: {},
    hostName: () => 'pc', productVersion: () => '0.2.206', openWorkspaces: () => [], onEscalationAllowed: event => notices.push(event) })
  const answer = (id, decision) => host.execute('approvals.answer', { id, decision }, new Uint8Array(), { deviceId: 'd1' })

  await answer('ap_1', 'allow-once')
  assert.deepEqual(writes.at(-1), ['phone-approval', { deviceId: 'd1', approvalId: 'ap_1', outcome: 'allowed', sessionId: 's1', toolName: 'bash', category: 'command', escalation: true }])
  assert.deepEqual(notices, [{ deviceId: 'd1', approvalId: 'ap_1', toolName: 'bash', category: 'command', sessionId: 's1' }])

  outcome = 'rejected'
  await answer('ap_2', 'reject')
  assert.equal(writes.at(-1)[1].escalation, true, 'a rejected escalation is still marked in the audit')
  assert.equal(notices.length, 1, 'rejecting does not notify')

  outcome = 'allowed'
  facts = { sessionId: 's1', toolName: 'read', category: 'file', escalation: false }
  await answer('ap_3', 'allow-once')
  assert.deepEqual(writes.at(-1)[1], { deviceId: 'd1', approvalId: 'ap_3', outcome: 'allowed', sessionId: 's1', toolName: 'read', category: 'file' })
  assert.equal(notices.length, 1, 'ordinary sandboxed approvals do not notify')
})

test('recent operations carry the tool name and the escalation mark', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-activity-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const audit = new AuditLog(directory)
  await audit.write('phone-approval', { deviceId: 'd1', approvalId: 'ap_1', outcome: 'allowed', sessionId: 's1', toolName: 'bash', category: 'command', escalation: true })
  await audit.write('phone-approval', { deviceId: 'd1', approvalId: 'ap_2', outcome: 'allowed', sessionId: 's1', toolName: 'write', category: 'file' })
  const [plain, escalation] = (await audit.activityByDevice()).d1
  assert.deepEqual(escalation, { time: escalation.time, event: 'phone-approval', sessionId: 's1', outcome: 'allowed', toolName: 'bash', escalation: true })
  assert.deepEqual(plain, { time: plain.time, event: 'phone-approval', sessionId: 's1', outcome: 'allowed', toolName: 'write' })
})
