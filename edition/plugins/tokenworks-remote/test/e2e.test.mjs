// 端到端（MOBILE-BRIDGE.md §12.1 最后一行）：真实的中继、开发签发方、通道和伴侣协议，本插件的全部宿主端代码，假 DSH。
// 需要 TOKENWORKS_MOBILE 指向 tokenworks-mobile 检出（server/relay 已编好）；没有时跳过。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { RelayControl } from '../lib/relay-control.js'
import { MOBILE, startHarness, waitFor } from './helpers/harness.mjs'

const skip = MOBILE ? false : 'set TOKENWORKS_MOBILE to a tokenworks-mobile checkout with server/relay built'

async function openSession(phone, harness, text) {
  const workspaceId = (await phone.request('workspaces.list')).result.items[0]?.id ?? 'w1'
  const created = await phone.request('sessions.create', { requestId: randomUUID(), workspaceId, parts: [{ type: 'text', text }] })
  assert.ok(created.ok, JSON.stringify(created.error))
  const opened = await phone.request('sessions.open', { sessionId: created.result.sessionId })
  assert.ok(opened.ok, JSON.stringify(opened.error))
  return { sessionId: created.result.sessionId, opened }
}

function seen(phone, sessionId, opened) {
  const items = new Map((opened?.result?.items ?? []).map(item => [item.id, item]))
  for (const event of phone.events) if ((event.event === 'item.add' || event.event === 'item.update') && phone.subOf?.(event.sub) !== false) items.set(event.data.id, event.data)
  void sessionId
  return items
}

test('a dropped phone does not stop the turn, and reconnecting fills in exactly what it missed (§6, acceptance B)', { skip }, async () => {
  const harness = await startHarness({ stepMs: 60 })
  try {
    const phone = await harness.trustedPhone()
    const { sessionId, opened } = await openSession(phone, harness, 'STEPS:8 长任务')
    await waitFor(() => [...seen(phone, sessionId, opened).values()].some(item => item.kind === 'tool-call' && item.status === 'ok'))
    const before = seen(phone, sessionId, opened)
    const sinceSeq = Math.max(...[...before.values()].map(item => item.seq))
    const refresh = [...before.values()].filter(item => (item.kind === 'tool-call' && item.status === 'running') || item.streaming).map(item => item.id)
    phone.drop(1000) // 模拟断网：不告别
    await waitFor(() => !harness.dsh.sessions.get(sessionId).running && harness.dsh.sessions.get(sessionId).events.at(-1).type === 'turn/end', 15_000)
    assert.equal(harness.dsh.sessions.get(sessionId).events.at(-1).data.reason.kind, 'completed')
    assert.deepEqual(harness.dsh.cancelCalls, [], 'nothing may cancel the turn')
    const again = await harness.reconnect(phone)
    const reopened = await again.request('sessions.open', { sessionId, sinceSeq, refresh })
    assert.equal(reopened.result.mode, 'delta')
    const merged = new Map(before)
    for (const item of reopened.result.items) merged.set(item.id, item)
    const kinds = [...merged.values()].sort((a, b) => a.seq - b.seq).map(item => `${item.kind}:${item.status ?? ''}`)
    assert.deepEqual(kinds, ['user-message:', ...Array(8).fill('tool-call:ok'), 'assistant-message:'])
    assert.equal(new Set(reopened.result.items.map(item => item.id)).size, reopened.result.items.length, 'no duplicates')
    assert.equal(reopened.result.summary.state, 'idle')
    const final = [...merged.values()].find(item => item.kind === 'assistant-message')
    assert.equal(final.text, '完成了。')
    assert.equal(final.streaming, false)
    assert.equal(merged.get([...merged.keys()][0]).from, 'this-device')
  } finally { await harness.close() }
})

test('two phones answer the same approval: one wins, the other learns who (§7.3, acceptance E)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const a = await harness.trustedPhone('手机A')
    const b = await harness.trustedPhone('手机B')
    await a.request('approvals.watch')
    await b.request('approvals.watch')
    const { sessionId } = await openSession(a, harness, 'STEPS:1 APPROVAL')
    const added = await a.waitFor(() => a.eventsOf('approval.add')[0])
    await b.waitFor(() => b.eventsOf('approval.add')[0])
    assert.equal(added.data.detail.text, 'rm -rf build/')
    assert.equal(added.data.category, 'command')
    const [first, second] = await Promise.all([
      a.request('approvals.answer', { id: added.data.id, decision: 'allow-once' }),
      b.request('approvals.answer', { id: added.data.id, decision: 'reject' }),
    ])
    assert.deepEqual(first.result, { outcome: 'allowed' })
    assert.equal(second.error.code, 'already-resolved')
    assert.deepEqual(second.error.details, { outcome: 'allowed', by: 'other-device' })
    const retry = await a.request('approvals.answer', { id: added.data.id, decision: 'allow-once' })
    assert.deepEqual(retry.error.details, { outcome: 'allowed', by: 'this-device' })
    await a.waitFor(() => a.eventsOf('approval.resolved')[0])
    await b.waitFor(() => b.eventsOf('approval.resolved')[0])
    assert.equal(a.eventsOf('approval.resolved')[0].data.by, 'this-device')
    assert.equal(b.eventsOf('approval.resolved')[0].data.by, 'other-device')
    await waitFor(() => !harness.dsh.sessions.get(sessionId).running)
    const log = harness.dsh.sessions.get(sessionId).events
    assert.equal(log.find(event => event.type === 'approval/decided').data.outcome, 'allowed-once')
    const page = await b.request('sessions.page', { sessionId, beforeSeq: Number.MAX_SAFE_INTEGER })
    assert.equal(page.result.items.find(item => item.kind === 'approval').by, 'other-device')
  } finally { await harness.close() }
})

test('an approval raised while no phone is connected is waiting for the phone that comes back (§7.1)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    const { sessionId } = await openSession(phone, harness, 'STEPS:0 APPROVAL')
    phone.drop(1000)
    await waitFor(() => harness.broker.pendingApprovals().length === 1)
    const again = await harness.reconnect(phone)
    const watch = await again.request('approvals.watch')
    assert.equal(watch.result.items.length, 1)
    const answer = await again.request('approvals.answer', { id: watch.result.items[0].id, decision: 'reject' })
    assert.deepEqual(answer.result, { outcome: 'rejected' })
    await waitFor(() => !harness.dsh.sessions.get(sessionId).running)
    assert.equal(harness.dsh.sessions.get(sessionId).events.find(event => event.type === 'approval/decided').data.outcome, 'rejected')
  } finally { await harness.close() }
})

test('the desktop can still answer after every phone left, and the phone never answers by leaving (§6.2)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    await phone.request('approvals.watch')
    const { sessionId } = await openSession(phone, harness, 'STEPS:0 APPROVAL')
    await phone.waitFor(() => phone.eventsOf('approval.add')[0])
    phone.drop(1000)
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(harness.broker.pendingApprovals().length, 1, 'still pending after the phone left')
    harness.dsh.desktopAnswer('allowed-once')
    await waitFor(() => !harness.dsh.sessions.get(sessionId).running)
    assert.equal(harness.dsh.sessions.get(sessionId).events.find(event => event.type === 'approval/decided').data.outcome, 'allowed-once')
    assert.equal(harness.broker.pendingApprovals().length, 0)
  } finally { await harness.close() }
})

test('questions: the phone answers with option ids and DSH receives the labels', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    await phone.request('questions.watch')
    const { sessionId } = await openSession(phone, harness, 'STEPS:0 QUESTION')
    const added = await phone.waitFor(() => phone.eventsOf('question.add')[0])
    assert.deepEqual(added.data.questions[0].options.map(option => option.label), ['A', 'B'])
    const answer = await phone.request('questions.answer', { id: added.data.id, answers: [{ questionId: 'q1', selected: ['o2'] }] })
    assert.deepEqual(answer.result, {})
    await waitFor(() => !harness.dsh.sessions.get(sessionId).running)
    const result = harness.dsh.sessions.get(sessionId).events.find(event => event.type === 'tool/result')
    assert.match(result.data.message.content[0].text, /"selected":\["B"\]/)
  } finally { await harness.close() }
})

test('phone messages go only into sessions that ask for approval, unless the workspace is opened up (§8.2)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    const { sessionId } = await openSession(phone, harness, 'STEPS:0 第一条')
    assert.equal(harness.dsh.presets.get(sessionId), 'workspace-write', 'phone-created sessions require approvals')
    await waitFor(() => !harness.dsh.sessions.get(sessionId).running)
    const send = () => phone.request('sessions.prompt', { requestId: randomUUID(), sessionId, mode: 'queue', parts: [{ type: 'text', text: 'STEPS:0 again' }] })
    harness.dsh.policy.set(sessionId, 'never')
    assert.equal((await send()).error.code, 'forbidden')
    harness.dsh.policy.set(sessionId, 'ask')
    harness.dsh.presets.set(sessionId, 'auto')
    assert.equal((await send()).error.code, 'forbidden', 'the auto preset counts as skipping approvals')
    harness.dsh.presets.set(sessionId, 'read-only')
    harness.dsh.sandbox.set(sessionId, 'danger-full-access')
    assert.equal((await send()).error.code, 'forbidden', 'a full-access sandbox counts whatever the preset label says')
    await harness.remote.state.set({ openWorkspaces: ['w1'] })
    assert.deepEqual((await send()).result, { accepted: true })
    const empty = await phone.request('sessions.prompt', { requestId: randomUUID(), sessionId, mode: 'queue', parts: [{ type: 'text', text: '  ' }] })
    assert.equal(empty.error.code, 'bad-request', 'continuing a failed session is computer-only')
  } finally { await harness.close() }
})

test('the same requestId is idempotent, and reused with other content it is a conflict (§6.4)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    const requestId = randomUUID()
    const params = { requestId, workspaceId: 'w1', parts: [{ type: 'text', text: 'STEPS:0 x' }] }
    const first = await phone.request('sessions.create', params)
    const second = await phone.request('sessions.create', params)
    assert.equal(second.result.sessionId, first.result.sessionId)
    assert.equal(harness.dsh.sessions.size, 1)
    const conflict = await phone.request('sessions.create', { ...params, parts: [{ type: 'text', text: 'other' }] })
    assert.equal(conflict.error.code, 'conflict')
  } finally { await harness.close() }
})

test('trust: decline, phone leaving while waiting, removal and forget (pairing.md §3, §6)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const { Phone } = await import('./helpers/phone.mjs')
    const declined = new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase })
    const [host] = await declined.hosts()
    assert.equal((await declined.connect(host, { enroll: true })).t, 'enroll-pending')
    await waitFor(() => harness.remote.enrollmentRequest())
    assert.equal(harness.remote.enrollmentRequest().code, declined.pairingCode())
    harness.remote.decideEnrollment(declined.identity.deviceId, false)
    assert.deepEqual(await declined.channelFrame(), { t: 'rejected', reason: 'declined' })
    const leaving = new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase })
    await leaving.connect(host, { enroll: true })
    await waitFor(() => harness.remote.enrollmentRequest())
    leaving.drop(1000)
    await waitFor(() => !harness.remote.enrollmentRequest())
    assert.equal(harness.remote.devices.size, 0)
    const kept = await harness.trustedPhone('留下')
    const removed = await harness.trustedPhone('移除')
    await harness.remote.removeDevice(removed.identity.deviceId)
    assert.deepEqual(await removed.waitFor(() => removed.channelFrames.find(frame => frame.t === 'revoked')), { t: 'revoked' })
    kept.forget()
    await waitFor(() => harness.remote.devices.size === 0)
  } finally { await harness.close() }
})

test('enroll-pending carries a fresh 32-byte nonce, and the computer shows the code the phone computes with it (pairing.md §3.4, §5.1)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const { Phone } = await import('./helpers/phone.mjs')
    const first = new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase })
    const [host] = await first.hosts()
    const nonces = []
    const codes = []
    // 同一台手机（同一把身份公钥）接入两次：每次 enroll 都有新的 nonce。
    for (const phone of [first, new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase, identity: first.identity })]) {
      const pending = await phone.connect(host, { enroll: true })
      assert.equal(pending.t, 'enroll-pending')
      assert.match(pending.nonce, /^[A-Za-z0-9_-]{43}$/)
      assert.equal(Buffer.from(pending.nonce, 'base64url').length, 32)
      await waitFor(() => harness.remote.enrollmentRequest())
      assert.match(phone.pairingCode(), /^\d{6}$/)
      assert.equal(harness.remote.enrollmentRequest().code, phone.pairingCode())
      nonces.push(pending.nonce)
      codes.push(phone.pairingCode())
      harness.remote.decideEnrollment(phone.identity.deviceId, false)
      assert.deepEqual(await phone.channelFrame(), { t: 'rejected', reason: 'declined' })
    }
    assert.notEqual(nonces[0], nonces[1], 'a new nonce for every enroll')
    // 码也跟着 nonce 变：两次相同的概率是 10⁻⁶，这里当作必然不同。
    assert.notEqual(codes[0], codes[1])
  } finally { await harness.close() }
})

test('a phone that speaks channel 1 is turned away with channel-version, enrolling or already trusted (pairing.md §9)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const { Phone } = await import('./helpers/phone.mjs')
    const old = new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase })
    const [host] = await old.hosts()
    await assert.rejects(old.connect(host, { enroll: true, channel: 1 }), /channel-version/)
    const trusted = await harness.trustedPhone()
    const downgraded = new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase, identity: trusted.identity })
    await assert.rejects(downgraded.connect(trusted.host, { channel: 1 }), /channel-version/)
    await assert.rejects(new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase }).connect(host, { enroll: true, channel: 3 }), /channel-version/)
    assert.equal(harness.remote.enrollmentRequest(), undefined)
    assert.equal(harness.remote.state.value.enrollFailures, 0)
  } finally { await harness.close() }
})

test('a phone leaving after enroll-pending is a strike; three block enrolling for an hour and hold the relay (pairing.md §3.3, review M5)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const { Phone } = await import('./helpers/phone.mjs')
    const phone = () => new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase })
    const [host] = await phone().hosts()
    // enroll-pending 之前就断开：还没有弹窗，不计数。
    const early = phone()
    await early.connect(host, { enroll: true, handshakeOnly: true })
    early.drop(1000)
    await early.closed
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(harness.remote.state.value.enrollFailures, 0, 'leaving before enroll-pending is not a strike')
    const leave = async () => {
      const leaving = phone()
      assert.equal((await leaving.connect(host, { enroll: true })).t, 'enroll-pending')
      await waitFor(() => harness.remote.enrollmentRequest())
      leaving.drop(1000)
      await waitFor(() => !harness.remote.enrollmentRequest())
    }
    await leave()
    await waitFor(() => harness.remote.state.value.enrollFailures === 1)
    await leave()
    await waitFor(() => harness.remote.state.value.enrollFailures === 2)
    // 计数和拒绝、超时一样落盘：重启插件后还在。
    await harness.restartRemote()
    await harness.waitOnline()
    assert.equal(harness.remote.state.value.enrollFailures, 2)
    await leave()
    await waitFor(() => harness.remote.state.value.enrollBlockedUntil > Date.now())
    assert.equal(harness.remote.state.value.enrollFailures, 0)
    assert.ok(harness.remote.state.value.enrollBlockedUntil > Date.now() + 59 * 60_000)
    // enroll-hold 已发给中继：新手机在中继那一层就被拒。
    await assert.rejects(phone().connect(host, { enroll: true }), /enroll-blocked/)
    assert.equal(harness.remote.enrollmentRequest(), undefined)
  } finally { await harness.close() }
})

test('declines and a phone leaving after enroll-pending add up to the same three strikes (pairing.md §3.3)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const { Phone } = await import('./helpers/phone.mjs')
    const phone = () => new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase })
    const [host] = await phone().hosts()
    const decline = async () => {
      const declined = phone()
      assert.equal((await declined.connect(host, { enroll: true })).t, 'enroll-pending')
      await waitFor(() => harness.remote.enrollmentRequest())
      harness.remote.decideEnrollment(declined.identity.deviceId, false)
      assert.deepEqual(await declined.channelFrame(), { t: 'rejected', reason: 'declined' })
    }
    await decline()
    assert.equal(harness.remote.state.value.enrollFailures, 1)
    const leaving = phone()
    assert.equal((await leaving.connect(host, { enroll: true })).t, 'enroll-pending')
    await waitFor(() => harness.remote.enrollmentRequest())
    leaving.drop(1000)
    await waitFor(() => harness.remote.state.value.enrollFailures === 2)
    await decline()
    assert.ok(harness.remote.state.value.enrollBlockedUntil > Date.now())
    await assert.rejects(phone().connect(host, { enroll: true }), /enroll-blocked/)
  } finally { await harness.close() }
})

test('turning remote off while an enrollment waits is not counted against the phone (pairing.md §3.3)', { skip }, async () => {
  const harness = await startHarness()
  try {
    const { Phone } = await import('./helpers/phone.mjs')
    const waiting = new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase })
    const [host] = await waiting.hosts()
    assert.equal((await waiting.connect(host, { enroll: true })).t, 'enroll-pending')
    await waitFor(() => harness.remote.enrollmentRequest())
    await harness.remote.setEnabled(false)
    await waiting.closed
    assert.equal(harness.remote.enrollmentRequest(), undefined)
    assert.equal(harness.remote.state.value.enrollFailures, 0)
  } finally { await harness.close() }
})

test('phone app or WeChat (§16): with WeChat or off chosen the phone cannot reach this computer; back on the phone app it can', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    assert.equal(harness.pluginManager.wechat.enabled, false, 'the phone app stopped WeChat')

    await harness.channel.set('wechat')
    assert.equal(harness.pluginManager.wechat.enabled, true, 'WeChat runs again')
    await waitFor(() => phone.closeCode !== undefined)
    await assert.rejects(harness.reconnect(phone), /host-offline|offline|closed/, 'the relay has no connection from this computer')
    await assert.rejects(harness.remote.setEnabled(true), { code: 'other-channel' }, 'nothing can turn the relay back on behind the setting')

    await harness.channel.set('off')
    assert.equal(harness.pluginManager.wechat.enabled, false, 'off stops WeChat as well')
    await assert.rejects(harness.reconnect(phone), /host-offline|offline|closed/)

    await harness.channel.set('app')
    await harness.waitOnline()
    const back = await harness.reconnect(phone)
    assert.equal((await back.request('ping')).ok, true, 'the trusted phone is still trusted and connects at once')
    assert.equal(harness.pluginManager.wechat.enabled, false)
  } finally { await harness.close() }
})

test('renaming to a name another computer of the account already has: warned, still saved (§9.7)', { skip }, async () => {
  const harness = await startHarness()
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { RemoteService } = await import('../lib/remote.js')
  const { Issuer } = await import('../lib/issuer.js')
  const { AuditLog } = await import('../lib/records.js')
  const { EphemeralSecretBox } = await import('../lib/secret-box.js')
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-second-'))
  const second = new RemoteService({
    dataDirectory: directory, secretBox: new EphemeralSecretBox(), companion: harness.companion, audit: new AuditLog(directory), productVersion: '0.2.206-test', log: () => {},
    issuer: new Issuer({ bootstrapUrl: `${harness.issuerBase}bootstrap`, development: true }),
  })
  try {
    await harness.waitOnline()
    await second.load()
    await second.rename('实验室电脑')
    await second.setEnabled(true)
    await waitFor(() => second.status?.state === 'online')
    const names = await harness.remote.otherHostNames()
    assert.deepEqual(names.map(host => host.name), ['实验室电脑'], 'the other computer of the same account is found by name')
    await harness.remote.rename('实验室电脑')
    assert.equal(harness.remote.hostName, '实验室电脑', 'a duplicate name is only a warning; it is saved')
    await harness.waitOnline()
  } finally { await second.shutdown(); rmSync(directory, { recursive: true, force: true }); await harness.close() }
})

test('starting while the system credential store is not ready: waits and comes online with the same identity and phones', { skip }, async () => {
  const harness = await startHarness()
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { RemoteService } = await import('../lib/remote.js')
  const { Issuer } = await import('../lib/issuer.js')
  const { AuditLog } = await import('../lib/records.js')
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-late-store-'))
  // 一个「系统凭据存储」：ready 为假时不可用，内容跨实例保留（像钥匙串）。
  const keychain = new Map()
  let ready = true
  const box = {
    async status() { return ready ? { available: true, backend: 'test' } : { available: false, reason: 'desktop-services-missing' } },
    async available() { return ready },
    async encrypt(bytes) { const id = Buffer.from(`k${keychain.size}`); keychain.set(id.toString(), Buffer.from(bytes)); return id },
    async decrypt(bytes) { if (!ready) throw Object.assign(new Error('not ready'), { code: 'desktop-services-missing' }); return Buffer.from(keychain.get(Buffer.from(bytes).toString())) },
  }
  const make = () => new RemoteService({
    dataDirectory: directory, secretBox: box, companion: harness.companion, audit: new AuditLog(directory), productVersion: '0.2.206-test', log: () => {},
    issuer: new Issuer({ bootstrapUrl: `${harness.issuerBase}bootstrap`, development: true }),
  })
  let first = make()
  let second
  try {
    await first.load()
    await first.setEnabled(true)
    await waitFor(() => first.status?.state === 'online')
    const hostId = first.identity.hostId
    await first.devices.put({ deviceId: 'd'.repeat(43), key: 'k', name: '手机', platform: 'ios', trustedAt: Date.now() })
    await first.shutdown()

    ready = false // 重启时桌面服务还没起来
    second = make()
    await second.load()
    await waitFor(() => second.status?.state === 'unavailable')
    assert.equal(second.devices.list().length, 1, 'trusted phones are not wiped while the store is unavailable')
    ready = true // 起来了：不用用户操作，自己重试连上
    await waitFor(() => second.status?.state === 'online', 15_000)
    assert.equal(second.identity.hostId, hostId, 'the same computer identity, not a new one')
  } finally { await first.shutdown(); await second?.shutdown(); rmSync(directory, { recursive: true, force: true }); await harness.close() }
})

test('an unreadable identity is never cleared by the plugin; the user resets it and starts over as a new computer (§9.2)', { skip }, async () => {
  const harness = await startHarness()
  const { readFileSync, writeFileSync } = await import('node:fs')
  const path = await import('node:path')
  const { RemoteService } = await import('../lib/remote.js')
  const { Issuer } = await import('../lib/issuer.js')
  const { AuditLog } = await import('../lib/records.js')
  const { EphemeralSecretBox } = await import('../lib/secret-box.js')
  let restarted
  try {
    await harness.trustedPhone()
    const oldHostId = harness.remote.identity.hostId
    await harness.remote.shutdown()
    // 钥匙串条目没了：换一个解不开旧包装的「系统凭据存储」再启动。
    const file = path.join(harness.dataDirectory, 'identity.json')
    const record = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...record, wrapping: Buffer.from('gone').toString('base64') }))
    const lostKeychain = Object.assign(new EphemeralSecretBox(), { decrypt: async () => { throw new Error('The specified item could not be found in the keychain') } })
    restarted = new RemoteService({
      dataDirectory: harness.dataDirectory, secretBox: lostKeychain, companion: harness.companion, audit: new AuditLog(harness.dataDirectory), productVersion: '0.2.206-test', log: () => {},
      issuer: new Issuer({ bootstrapUrl: `${harness.issuerBase}bootstrap`, development: true }),
    })
    await restarted.load()
    await waitFor(() => restarted.status?.reason === 'identity-unreadable')
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(restarted.devices.list().length, 1, 'the trusted phone is kept')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).hostId, oldHostId, 'the identity file is kept')

    const result = await restarted.resetIdentity()
    assert.equal(result.oldHostId, oldHostId)
    // Without the old signing key the computer cannot unregister itself, and since review M6 an account
    // ticket alone cannot delete it either (relay.md §8): the old entry lapses with its credential.
    assert.equal(result.relayRemoved, false, 'nothing can remove the old computer for it')
    assert.equal(restarted.devices.list().length, 0, 'phones must be trusted again')
    await waitFor(() => restarted.status?.state === 'online')
    assert.notEqual(restarted.identity.hostId, oldHostId)
  } finally { await restarted?.shutdown(); await harness.close() }
})

test('a phone whose data connection finishes accepting after remote was turned off is closed at once, not left working', { skip }, async () => {
  const harness = await startHarness()
  const original = RelayControl.prototype.accept
  try {
    const phone = await harness.trustedPhone()
    phone.drop()
    await waitFor(() => !harness.remote.snapshot().devices.some(device => device.connected))
    let reached
    let release
    const gate = new Promise(resolve => { release = resolve })
    RelayControl.prototype.accept = async function (incoming) {
      const socket = await original.call(this, incoming)
      reached = true
      await gate
      return socket
    }
    const attempt = harness.reconnect(phone).then(() => 'connected', error => error)
    await waitFor(() => reached)
    await harness.remote.setEnabled(false)
    release()
    const outcome = await Promise.race([attempt, new Promise(resolve => setTimeout(() => resolve('still open'), 3000))])
    assert.ok(outcome instanceof Error, `the late connection is closed at once instead of being kept (${outcome})`)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(harness.remote.snapshot().devices.some(device => device.connected), false)
    assert.equal(harness.remote.status.state, 'disabled')
  } finally {
    RelayControl.prototype.accept = original
    await harness.close()
  }
})

test('4401 from the relay: a fresh ticket each time with backoff in between, and after 3 in a row it stops at login-required (relay.md §10)', { skip }, async () => {
  const harness = await startHarness()
  const original = RelayControl.prototype.connect
  try {
    const times = []
    // 前两次登记成功后马上被 4401 关掉，第三次登记时就被 4401 拒绝：两条路都要数进去。
    RelayControl.prototype.connect = async function () {
      times.push(Date.now())
      if (times.length >= 3) throw Object.assign(new Error('relay refused (4401)'), { closeCode: 4401 })
      const registered = await original.call(this)
      setTimeout(() => this.close(4401), 20)
      return registered
    }
    await harness.remote.rename('另一台电脑')
    await waitFor(() => harness.remote.status.state === 'login-required')
    assert.equal(harness.remote.status.reason, 'relay-auth')
    assert.equal(times.length, 3)
    for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 400, 'backs off between attempts')
    await new Promise(resolve => setTimeout(resolve, 2500))
    assert.equal(times.length, 3, 'no fourth attempt')
    assert.equal(harness.remote.enabled, true, 'the switch is left as it was')

    RelayControl.prototype.connect = original
    await harness.remote.setEnabled(false)
    await harness.remote.setEnabled(true)
    await harness.waitOnline()
  } finally {
    RelayControl.prototype.connect = original
    await harness.close()
  }
})

// 审计 S-5：设备名里有行分隔符、零宽字符、BOM 等时，电脑直接拒绝接入，不弹确认框。
test('an enrollment whose device name hides a line separator or zero-width characters is refused', { skip }, async () => {
  const harness = await startHarness()
  try {
    const { Phone } = await import('./helpers/phone.mjs')
    for (const name of ['Pixel 核对码：000000', 'Pixel​', '﻿Pixel', 'Pixel x']) {
      const phone = new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase, name })
      const [host] = await phone.hosts()
      const frame = await phone.connect(host, { enroll: true })
      assert.equal(frame.t, 'rejected', JSON.stringify(name))
      assert.equal(harness.remote.enrollmentRequest(), undefined)
      phone.drop?.(1000)
    }
    assert.equal(harness.remote.devices.size, 0)
  } finally { await harness.close() }
})
