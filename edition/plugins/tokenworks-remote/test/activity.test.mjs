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

test('a phone trying to allow a privileged approval is recorded, refused, and an owner confirmation is registered (plan §10.5)', async () => {
  const writes = [], escalations = []
  const broker = {
    approvalFacts: () => ({ sessionId: 's1', toolName: 'bash', category: 'command', escalation: true }),
    answerApproval: () => { throw new CompanionError('forbidden', 'needs the owner passphrase', { details: { reason: 'owner-passphrase-required', approvalId: 'ap_9' } }) },
  }
  const host = new CompanionHost({ dsh: {}, hub: { summaryListeners: new Set() }, broker, audit: { write: async (event, fields) => { writes.push([event, fields]) } }, ledger: {},
    hostName: () => 'pc', productVersion: () => '0.2.206', openWorkspaces: () => [], onPrivilegedAllow: event => escalations.push(event) })
  await assert.rejects(host.execute('approvals.answer', { id: 'ap_9', decision: 'allow-once' }, new Uint8Array(), { deviceId: 'd1' }),
    error => error.code === 'forbidden' && error.details?.reason === 'owner-passphrase-required' && error.details?.approvalId === 'ap_9')
  assert.deepEqual(escalations, [{ approvalId: 'ap_9', deviceId: 'd1' }])
  assert.deepEqual(writes, [['phone-approval-refused', { deviceId: 'd1', approvalId: 'ap_9', sessionId: 's1', toolName: 'bash', category: 'command', escalation: true }]])
})

// 审计 M-2(a)：审计行带 toolName、category，越出沙箱的申请再加 escalation，事后分得出来；拒绝不登记确认。
test('ordinary phone answers are audited as before; a reject never registers an owner confirmation', async () => {
  const writes = [], escalations = []
  let facts = { sessionId: 's1', toolName: 'bash', category: 'command', escalation: true }
  let outcome = 'rejected'
  const broker = { approvalFacts: () => facts, answerApproval: () => ({ outcome }) }
  const host = new CompanionHost({ dsh: {}, hub: { summaryListeners: new Set() }, broker, audit: { write: async (event, fields) => { writes.push([event, fields]) } }, ledger: {},
    hostName: () => 'pc', productVersion: () => '0.2.206', openWorkspaces: () => [], onPrivilegedAllow: event => escalations.push(event) })
  const answer = (id, decision) => host.execute('approvals.answer', { id, decision }, new Uint8Array(), { deviceId: 'd1' })

  await answer('ap_2', 'reject')
  assert.deepEqual(writes.at(-1), ['phone-approval', { deviceId: 'd1', approvalId: 'ap_2', outcome: 'rejected', sessionId: 's1', toolName: 'bash', category: 'command', escalation: true }])
  assert.deepEqual(escalations, [], 'rejecting needs no owner confirmation')

  outcome = 'allowed'
  facts = { sessionId: 's1', toolName: 'read', category: 'file', escalation: false }
  await answer('ap_3', 'allow-once')
  assert.deepEqual(writes.at(-1)[1], { deviceId: 'd1', approvalId: 'ap_3', outcome: 'allowed', sessionId: 's1', toolName: 'read', category: 'file' })
  assert.deepEqual(escalations, [])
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
