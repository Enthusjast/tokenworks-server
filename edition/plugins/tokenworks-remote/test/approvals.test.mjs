// 审批详情和审批 id（审计 2026-11-28 下午 #2、#3）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ApprovalBroker, approvalDetail, isPrivileged, revealInvisible } from '../lib/dsh/approvals.js'
import { byFor } from '../lib/dsh/translate.js'
import { SessionHub } from '../lib/dsh/sessions.js'

// 计划 §10.5：提权审批（越出沙箱，或只能在电脑上允许的）放行前必须经 owner 口令；
// 命令行的回答在手机上显示成「电脑」，和桌面窗口一样。
test('isPrivileged marks escalations and desktop-only approvals; a CLI answer reads as desktop on a phone', () => {
  assert.equal(isPrivileged({ escalation: true, desktopOnly: false }), true)
  assert.equal(isPrivileged({ escalation: false, desktopOnly: true }), true)
  assert.equal(isPrivileged({ escalation: false, desktopOnly: false }), false)
  assert.equal(isPrivileged({}), false)
  assert.equal(isPrivileged(undefined), false)
  assert.equal(byFor({ kind: 'cli' }, 'phone-1'), 'desktop')
  assert.equal(byFor({ kind: 'system' }, 'phone-1'), 'system')
  assert.equal(byFor({ kind: 'device', deviceId: 'phone-1' }, 'phone-1'), 'this-device')
})

const call = args => JSON.stringify(args)

test('a sandbox escalation is the first line of the approval detail, ahead of the command', () => {
  const detail = approvalDetail('bash', call({ description: 'Write outside', command: 'rm -rf ~/x', sandbox_permissions: 'danger-full-access', justification: '清理旧文件' }))
  assert.equal(detail.truncated, false)
  const lines = detail.text.split('\n')
  assert.equal(lines[0], '⚠ 申请越出沙箱执行（sandbox_permissions: danger-full-access）')
  assert.equal(lines[1], '理由：清理旧文件')
  assert.equal(lines.at(-1), 'rm -rf ~/x', 'the command follows')

  const plain = approvalDetail('bash', call({ description: 'List', command: 'ls -la' }))
  assert.deepEqual(plain, { text: 'ls -la', truncated: false }, 'an ordinary sandboxed command reads as before')

  const workdir = approvalDetail('bash', call({ command: 'make', workdir: '/etc', sandbox_permissions: 'workspace-write' }))
  assert.match(workdir.text, /^⚠ 申请越出沙箱执行（sandbox_permissions: workspace-write）\n\n工作目录：\/etc\n\nmake$/)

  const write = approvalDetail('write', call({ file_path: '/etc/hosts', content: '1.2.3.4 x', sandbox_permissions: 'danger-full-access', justification: 'why' }))
  assert.ok(write.text.startsWith('⚠ 申请越出沙箱执行（sandbox_permissions: danger-full-access）\n理由：why\n\n/etc/hosts\n\n1.2.3.4 x'))

  const program = approvalDetail('run_code', call({ code: 'await fs.rm("/")', description: 'x', sandbox_permissions: 'danger-full-access' }))
  assert.ok(program.text.startsWith('⚠ 申请越出沙箱执行（sandbox_permissions: danger-full-access）\n\n{'))
})

test('bidi controls and invisible format characters are shown as visible markers; newlines and tabs stay', () => {
  const hidden = ['​', '‌', '‍', '‎', '‏', '‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩', '﻿', '­', '؜', '᠎', '⁠', '\u{e0001}']
  for (const char of hidden) {
    const shown = revealInvisible(`a${char}b`)
    assert.equal(shown, `a⟦U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟧b`, `U+${char.codePointAt(0).toString(16)}`)
  }
  assert.equal(revealInvisible('a\n\tb'), 'a\n\tb')
  const detail = approvalDetail('bash', call({ command: 'echo safe ‮# txt.exe' }))
  assert.equal(detail.text, 'echo safe ⟦U+202E⟧# txt.exe')
})

test('the 8 KiB limit is measured after the markers, so a detail the markers push over it is marked truncated', () => {
  const long = approvalDetail('bash', call({ command: 'x'.repeat(9000), sandbox_permissions: 'danger-full-access' }))
  assert.equal(long.truncated, true)
  assert.ok(long.text.startsWith('⚠ 申请越出沙箱执行'), 'the escalation line survives truncation')
  assert.ok(Buffer.byteLength(long.text) <= 8 * 1024)

  // 原文不到 8 KiB，换成标记后超过：手机拿到的不是全文，必须标成截断（不能允许一次）。
  const sneaky = approvalDetail('bash', call({ command: `${'​'.repeat(1000)}rm -rf ~` }))
  assert.ok(Buffer.byteLength('​'.repeat(1000)) < 8 * 1024)
  assert.equal(sneaky.truncated, true)
  assert.ok(Buffer.byteLength(sneaky.text) <= 8 * 1024)
})

test('two approval requests for the same callId get different ids; a late answer to the first never lands on the second', async () => {
  const events = []
  const log = (type, data) => events.push({ seq: events.length, type, time: Date.now(), data })
  const dsh = { async readLog() { return events.slice() } }
  const hub = new SessionHub({ dsh })
  const changes = []
  const broker = new ApprovalBroker({ hub, enabled: () => true, onChange: change => changes.push(change), answerLate: async () => {} })
  const request = () => ({ agent: { session: { header: { id: 's1' } } }, toolName: 'bash', callId: 'call_1', signal: new AbortController().signal })
  const added = async count => {
    for (let i = 0; i < 200 && changes.filter(change => change.type === 'approval.add').length < count; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
    return changes.filter(change => change.type === 'approval.add')[count - 1].record.id
  }

  log('tool/call', { turn: 1, callId: 'call_1', name: 'bash', arguments: JSON.stringify({ command: 'touch ~/x' }) })
  let desktop
  const first = broker.onApproval(request(), () => new Promise(resolve => { desktop = resolve }))
  log('approval/asked', { id: 'dsh-1', callId: 'call_1', toolName: 'bash' })
  const firstId = await added(1)
  desktop('allowed-once')
  assert.equal(await first, 'allowed-once')
  log('approval/decided', { id: 'dsh-1', outcome: 'allowed-once' })

  // 沙箱里失败后，同一个 callId 以越出沙箱的方式再请求一次。
  const second = broker.onApproval(request(), () => new Promise(() => {}))
  log('approval/asked', { id: 'dsh-2', callId: 'call_1', toolName: 'bash' })
  const secondId = await added(2)
  assert.notEqual(firstId, secondId)
  assert.match(secondId, /^ap_[0-9a-f-]{36}$/, 'a fresh random id')

  assert.throws(() => broker.answerApproval(firstId, 'allow-once', 'phone-1'), { code: 'already-resolved' }, 'the late answer to the first request is refused')
  assert.deepEqual(broker.pendingApprovals().map(record => record.id), [secondId], 'the second request is still waiting')

  // 条目里的 id 和 approvals.watch 的 id 对得上，重读日志也一样。
  for (let round = 0; round < 2; round += 1) {
    const items = [...(await hub.translateFresh('s1')).items.values()].filter(item => item.kind === 'approval')
    assert.deepEqual(items.map(item => item.approvalId), [firstId, secondId])
  }

  assert.deepEqual(broker.answerApproval(secondId, 'reject', 'phone-1'), { outcome: 'rejected' })
  assert.equal(await second, 'rejected')
})
