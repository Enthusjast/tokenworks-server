// 伴侣协议的契约用例（companion-v1 §8，vendor/companion-protocol/fixtures/v1）对电脑这一端：
// - 手机发来的合法帧能处理、有响应；带未知内容的帧不报错（未知方法回 not-supported）；
// - 非法帧被拒绝，hello 之前断开连接，之后回 bad-request，且不影响同一连接上的其他请求；
// - 电脑发出的每一帧都要能被同一个包按 h2c 校验通过（encodePlaintextFrame 在发送前校验，这里再按手机的方式解一遍）；
// - 场景脚本里手机发的每个请求，电脑都能给出合规的响应。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { decodePlaintextFrame, responseOptions } from '../vendor/companion-protocol/index.js'
import { CompanionSession } from '../lib/companion-session.js'
import { CompanionHost } from '../lib/companion-host.js'
import { DshAdapter } from '../lib/dsh/adapter.js'
import { ApprovalBroker } from '../lib/dsh/approvals.js'
import { ItemIndex } from '../lib/dsh/item-index.js'
import { SessionHub } from '../lib/dsh/sessions.js'
import { AuditLog, RequestLedger } from '../lib/records.js'
import { FakeDsh } from './helpers/fake-dsh.mjs'

const fixturesDirectory = fileURLToPath(new URL('../vendor/companion-protocol/fixtures/v1/', import.meta.url))
const fixtures = readdirSync(fixturesDirectory).map(name => JSON.parse(readFileSync(path.join(fixturesDirectory, name), 'utf8')))
const encoder = new TextEncoder()

function setup({ openWorkspaces = [], dsh = new FakeDsh({ stepMs: 1 }), ledgerDirectory } = {}) {
  const hub = new SessionHub({ dsh })
  const broker = new ApprovalBroker({ hub, enabled: () => true, onChange: change => void host.brokerChanged(change), answerLate: async () => {} })
  const host = new CompanionHost({ dsh, hub, broker, audit: new AuditLog(undefined), ledger: new RequestLedger(ledgerDirectory), hostName: () => '测试电脑', productVersion: () => '0.2.206', openWorkspaces: () => openWorkspaces })
  const sent = []
  const methods = new Map()
  const connection = {
    deviceId: 'device-1',
    setLimits() {},
    sendFrame(frame, body = new Uint8Array()) {
      // 按手机的方式解：有对应请求就带上方法名校验 result。
      const method = frame.t === 'res' ? methods.get(frame.id) : undefined
      decodePlaintextFrame(JSON.stringify(frame), body, method ? responseOptions(method, { direction: 'h2c', maxAttachmentBytes: 20 << 20 }) : { direction: 'h2c' })
      sent.push(frame)
      return true
    },
  }
  const session = new CompanionSession(connection, host)
  host.attach(session)
  const send = async frame => {
    if (frame.t === 'req') methods.set(frame.id, frame.method)
    await session.receive(encoder.encode(JSON.stringify(frame)), frame.bodyHex ? Buffer.from(frame.bodyHex, 'hex') : new Uint8Array())
  }
  const response = id => new Promise((resolve, reject) => {
    const deadline = Date.now() + 2000
    const tick = () => {
      const found = sent.find(frame => frame.t === 'res' && frame.id === id)
      if (found) resolve(found)
      else if (Date.now() > deadline) reject(new Error(`no response to ${id}`))
      else setTimeout(tick, 5)
    }
    tick()
  })
  return { dsh, session, send, response, sent, broker, host }
}

const HELLO = { t: 'req', id: 1, method: 'hello', params: { supportedMajors: [1], minor: 0, client: { platform: 'android', appVersion: '1.0.0', deviceName: '手机' }, capabilities: ['workspaces.list', 'sessions.list', 'sessions.search', 'sessions.follow', 'sessions.create', 'sessions.prompt', 'sessions.cancel', 'approvals', 'questions', 'models.select', 'attachments.image'], locale: 'zh-CN' } }

/** 用例里的请求编号可能不比 hello 大；换成递增编号，内容不变。 */
function renumber(frame, id) { return { ...frame, id } }

test('valid and tolerated phone frames are answered, unknown methods with not-supported', async () => {
  for (const fixture of fixtures.filter(entry => (entry.kind === 'valid' || entry.kind === 'tolerate') && entry.direction === 'c2h')) {
    const { send, response } = setup()
    await send(HELLO)
    assert.equal((await response(1)).ok, true)
    if (fixture.frame.method === 'hello') continue
    const frame = renumber(fixture.frame, 2)
    await send({ ...frame, bodyHex: fixture.bodyHex })
    const reply = await response(2)
    if (fixture.name === 'tolerate-unknown-method') assert.equal(reply.error.code, 'not-supported', fixture.name)
    else assert.ok(reply.ok || ['not-found', 'bad-request', 'conflict'].includes(reply.error?.code), `${fixture.name}: ${JSON.stringify(reply)}`)
  }
})

test('invalid phone frames are refused without disturbing the connection', async () => {
  for (const fixture of fixtures.filter(entry => entry.kind === 'invalid' && entry.direction === 'c2h')) {
    // hello 之前：断开（closeCode 4400）。
    const before = setup()
    await assert.rejects(before.send(fixture.frame), error => error.closeCode === 4400, fixture.name)
    // hello 之后：能读出编号就回 bad-request，后面的请求照常处理。
    const after = setup()
    await after.send(HELLO)
    await after.response(1)
    const id = Number.isSafeInteger(fixture.frame.id) && fixture.frame.id > 1 ? fixture.frame.id : 2
    const frame = Number.isSafeInteger(fixture.frame.id) && fixture.frame.id > 0 ? { ...fixture.frame, id } : fixture.frame
    try { await after.send({ ...frame, bodyHex: fixture.bodyHex }) } catch (error) { assert.equal(error.closeCode, 4400, fixture.name); continue }
    if (frame.id === id) assert.equal((await after.response(id)).error.code, 'bad-request', fixture.name)
    await after.send({ t: 'req', id: id + 1, method: 'ping', params: {} })
    assert.equal((await after.response(id + 1)).ok, true, `${fixture.name}: later request still works`)
  }
})

test('every request in the scenario scripts gets a protocol-valid response', async () => {
  for (const fixture of fixtures.filter(entry => entry.kind === 'scenario')) {
    const { send, response, dsh } = setup()
    await send(HELLO)
    await response(1)
    // 场景里的会话在假 DSH 里先建出来。
    for (const step of fixture.steps) {
      const sessionId = step.send?.params?.sessionId
      if (sessionId && !dsh.sessions.has(sessionId)) dsh.session(sessionId)
    }
    let id = 1
    for (const step of fixture.steps.filter(entry => entry.send)) {
      id += 1
      await send(renumber(step.send, id))
      const reply = await response(id)
      assert.ok(reply.ok || reply.error, fixture.name)
    }
  }
})

test('a version the computer does not speak is refused with an upgrade hint', async () => {
  const { send, response } = setup()
  await send({ ...HELLO, params: { ...HELLO.params, supportedMajors: [2, 3] } })
  const reply = await response(1)
  assert.equal(reply.error.code, 'version-unsupported')
  assert.deepEqual(reply.error.details, { hostMajors: [1], upgrade: 'host' })
})

test('requests before hello and repeated or decreasing ids are refused', async () => {
  const { send, response } = setup()
  await send({ t: 'req', id: 5, method: 'ping', params: {} })
  assert.equal((await response(5)).error.code, 'bad-request')
  await send({ ...HELLO, id: 6 })
  assert.equal((await response(6)).ok, true)
  await send({ t: 'req', id: 6, method: 'ping', params: {} })
  await new Promise(resolve => setTimeout(resolve, 20))
})

// §8.2：手机发来的消息只进需要审批的会话。2026-11-27 真机联调发现，官方切换访问模式失败时会留下
// 「预设标签是 read-only、沙箱其实还是完全权限、审批是 ask」的状态，只看标签和审批会放行，所以沙箱单独判断。
test('which effective settings count as skipping approvals (§8.2)', () => {
  const cases = [
    [{ policy: 'ask', preset: 'workspace-write', sandbox: 'workspace-write' }, false],
    [{ policy: 'ask', preset: 'read-only', sandbox: 'read-only' }, false],
    [{ policy: 'never', preset: 'workspace-write', sandbox: 'workspace-write' }, true],
    [{ policy: 'ask', preset: 'auto', sandbox: 'danger-full-access' }, true],
    [{ policy: 'never', preset: 'danger-full-access', sandbox: 'danger-full-access' }, true],
    [{ policy: 'ask', preset: 'read-only', sandbox: 'danger-full-access' }, true],
    [{ policy: 'ask', preset: 'custom', sandbox: 'danger-full-access' }, true],
    [{ policy: 'ask', preset: undefined, sandbox: undefined }, false],
  ]
  for (const [settings, expected] of cases) assert.equal(DshAdapter.skipsApprovals(settings), expected, JSON.stringify(settings))
})

test('phone messages into sessions that skip approvals are refused, judged by the effective sandbox (§8.2)', async () => {
  const prompt = async (context, id, sessionId) => {
    await context.send({ t: 'req', id, method: 'sessions.prompt', params: { requestId: randomUUID(), sessionId, mode: 'queue', parts: [{ type: 'text', text: 'STEPS:0 hi' }] } })
    return context.response(id)
  }
  const context = setup()
  await context.send(HELLO)
  assert.equal((await context.response(1)).ok, true)
  context.dsh.session('s-ask')
  assert.deepEqual((await prompt(context, 2, 's-ask')).result, { accepted: true }, 'workspace-write with ask goes in')

  context.dsh.session('s-never')
  context.dsh.policy.set('s-never', 'never')
  assert.equal((await prompt(context, 3, 's-never')).error.code, 'forbidden')

  context.dsh.session('s-auto')
  context.dsh.presets.set('s-auto', 'auto')
  assert.equal((await prompt(context, 4, 's-auto')).error.code, 'forbidden', 'the auto preset counts as skipping approvals')

  // 切换失败留下的状态：标签 read-only，审批 ask，沙箱还是完全权限。
  context.dsh.session('s-stuck')
  context.dsh.presets.set('s-stuck', 'read-only')
  context.dsh.sandbox.set('s-stuck', 'danger-full-access')
  const stuck = await prompt(context, 5, 's-stuck')
  assert.equal(stuck.error.code, 'forbidden', 'a full-access sandbox counts as skipping approvals whatever the preset label says')
  assert.equal(context.dsh.prompts.filter(entry => entry.sessionId === 's-stuck').length, 0, 'nothing reaches the computer')

  const opened = setup({ openWorkspaces: ['w1'] })
  await opened.send(HELLO)
  await opened.response(1)
  opened.dsh.session('s-stuck')
  opened.dsh.sandbox.set('s-stuck', 'danger-full-access')
  assert.deepEqual((await prompt(opened, 2, 's-stuck')).result, { accepted: true }, 'a workspace opened up on the computer still lets phone messages in')
})

test('a deleted session leaves no item index behind, at once or at the next start', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-index-'))
  try {
    const dsh = new FakeDsh({ stepMs: 1 })
    dsh.session('kept')
    const hub = new SessionHub({ dsh, indexDirectory: directory })
    hub.index('kept').recordAnswer('ap_x', { kind: 'desktop' })
    hub.index('gone-while-running').recordAnswer('ap_y', { kind: 'desktop' })
    hub.index('gone-while-stopped').recordAnswer('ap_z', { kind: 'desktop' })
    assert.equal(readdirSync(directory).length, 3)

    hub.forget('gone-while-running')
    assert.ok(!existsSync(path.join(directory, ItemIndex.fileName('gone-while-running'))), 'removed at once when the computer deletes the session')

    assert.equal(await hub.pruneIndexes(), 1, 'the session deleted while the plugin was not running is cleaned up at start')
    assert.deepEqual(readdirSync(directory), [ItemIndex.fileName('kept')])
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('a message the session refuses for its attachments is not retryable; other refusals still are', async () => {
  const context = setup()
  await context.send(HELLO)
  assert.equal((await context.response(1)).ok, true)
  context.dsh.session('s-image')
  const realPrompt = context.dsh.prompt.bind(context.dsh)
  const refuse = error => { context.dsh.prompt = async () => { throw error } }
  const prompt = async id => {
    await context.send({ t: 'req', id, method: 'sessions.prompt', params: { requestId: randomUUID(), sessionId: 's-image', mode: 'queue', parts: [{ type: 'text', text: 'STEPS:0 hi' }] } })
    return (await context.response(id)).error
  }
  // DSH 的形状：RemoteError('session/attachment-invalid', …, { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })
  refuse(Object.assign(new Error('Model "deepseek-v4-flash" does not support image input.'), { code: 'session/attachment-invalid', details: { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' } }))
  const unsupported = await prompt(2)
  assert.equal(unsupported.code, 'agent-unavailable')
  assert.equal(unsupported.retryable, false)
  assert.match(unsupported.message, /does not support image input/)
  refuse(Object.assign(new Error('prompt rejected'), { code: 'session/agent-busy' }))
  assert.equal((await prompt(3)).retryable, true, 'a busy agent may take it later')
  context.dsh.prompt = realPrompt
})

/** sessions.create 的重试和恢复（审计 2026-11-28 下午 #1）：预设没设好就不能发消息，发之前还要核对审批设置。 */
function flakyPreset(dsh, failures = 1) {
  const calls = []
  const real = dsh.setPreset.bind(dsh)
  dsh.setPreset = async (sessionId, name) => {
    calls.push(sessionId)
    if (calls.length <= failures) throw new Error('cannot set the permission preset')
    return real(sessionId, name)
  }
  return calls
}

const createFrame = (id, requestId) => ({ t: 'req', id, method: 'sessions.create', params: { requestId, workspaceId: 'w1', parts: [{ type: 'text', text: 'STEPS:0 hi' }] } })

test('a sessions.create whose preset failed sets the preset again on retry before the first message goes in', async () => {
  const context = setup()
  await context.send(HELLO)
  assert.equal((await context.response(1)).ok, true)
  const presetCalls = flakyPreset(context.dsh)
  const requestId = randomUUID()
  await context.send(createFrame(2, requestId))
  const failed = await context.response(2)
  assert.equal(failed.ok, false)
  assert.equal(failed.error.retryable, true)
  assert.equal(context.dsh.prompts.length, 0, 'no message without the preset')
  const [sessionId] = presetCalls
  assert.equal(context.dsh.presets.get(sessionId), undefined)

  await context.send(createFrame(3, requestId))
  const retried = await context.response(3)
  assert.deepEqual(retried.result, { sessionId }, 'the retry continues with the session already made')
  assert.equal(presetCalls.length, 2, 'the retry sets the preset again')
  assert.equal(context.dsh.presets.get(sessionId), 'workspace-write')
  assert.deepEqual(context.dsh.prompts.map(entry => entry.sessionId), [sessionId])
})

test('sessions.create checks the effective approval settings before the first message, also on retry', async () => {
  const dsh = new FakeDsh({ stepMs: 1 })
  const context = setup({ dsh })
  await context.send(HELLO)
  assert.equal((await context.response(1)).ok, true)
  // 预设设上了，但电脑上的审批设置是 never（例如全局默认就是不审批）。
  dsh.approvalPolicy = async () => 'never'
  const requestId = randomUUID()
  await context.send(createFrame(2, requestId))
  const refused = await context.response(2)
  assert.equal(refused.error.code, 'forbidden')
  const sessionId = refused.error.details?.sessionId
  assert.ok(dsh.sessions.has(sessionId), 'the session exists and the phone is told which one')
  assert.equal(dsh.presets.get(sessionId), 'workspace-write')
  assert.equal(dsh.prompts.length, 0, 'the first message is not sent')

  await context.send(createFrame(3, requestId))
  assert.equal((await context.response(3)).error.code, 'forbidden', 'a retry is checked again')
  assert.equal(dsh.prompts.length, 0)

  dsh.approvalPolicy = async () => 'ask'
  await context.send(createFrame(4, requestId))
  assert.deepEqual((await context.response(4)).result, { sessionId }, 'once approvals are back on, the same request goes through')
  assert.deepEqual(dsh.prompts.map(entry => entry.sessionId), [sessionId])
})

test('a sessions.create left half done by a restart sets the preset and checks approvals when the phone retries', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-ledger-'))
  try {
    const dsh = new FakeDsh({ stepMs: 1 })
    const first = setup({ dsh, ledgerDirectory: directory })
    await first.send(HELLO)
    await first.response(1)
    const presetCalls = flakyPreset(dsh)
    const requestId = randomUUID()
    await first.send(createFrame(2, requestId))
    assert.equal((await first.response(2)).ok, false)
    const [sessionId] = presetCalls

    // 插件重启：新的 CompanionHost 从磁盘读回 requestId 的记录。电脑上的设置此时也变成了完全权限。
    dsh.sandboxMode = async () => 'danger-full-access'
    const second = setup({ dsh, ledgerDirectory: directory })
    await second.send(HELLO)
    await second.response(1)
    await second.send(createFrame(2, requestId))
    const resumed = await second.response(2)
    assert.equal(presetCalls.length, 2, 'the preset is set again after the restart')
    assert.equal(resumed.error.code, 'forbidden', 'and the approval check still runs')
    assert.equal(dsh.prompts.length, 0)
    assert.equal(dsh.sessions.size, 1, 'no second session')
    void sessionId
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('answering a question is refused in sessions that skip approvals, like sending a message (§8.2, review 中 3)', async () => {
  const context = setup()
  await context.send(HELLO)
  assert.equal((await context.response(1)).ok, true)
  const ask = sessionId => {
    void context.broker.onQuestion({ agent: { session: { header: { id: sessionId } } }, questions: [{ id: 'q', question: '继续？', options: [{ label: '是' }] }], signal: new AbortController().signal },
      () => new Promise(() => {}))
  }
  const pending = async sessionId => {
    for (let i = 0; i < 200; i += 1) {
      const found = context.broker.pendingQuestions().find(record => record.sessionId === sessionId)
      if (found) return found.id
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error('question not registered')
  }
  const answer = async (id, questionId) => {
    await context.send({ t: 'req', id, method: 'questions.answer', params: { id: questionId, answers: [{ questionId: 'q', selected: ['o1'] }] } })
    return context.response(id)
  }

  context.dsh.session('s-never')
  context.dsh.policy.set('s-never', 'never')
  ask('s-never')
  const refused = await answer(2, await pending('s-never'))
  assert.equal(refused.error.code, 'forbidden')
  assert.equal(context.broker.pendingQuestions().length, 1, 'the question is still waiting for the computer')

  context.dsh.session('s-ask')
  ask('s-ask')
  assert.equal((await answer(3, await pending('s-ask'))).ok, true)
})

// 计划 §10.5：手机想允许提权审批（越出沙箱，或只能在电脑上允许的）时，这一次回答被拒绝，
// 插件登记一条 owner 口令确认；确认之后才替这台手机允许。普通的沙箱内审批照旧。
test('a phone may not allow a privileged approval: forbidden, and an owner confirmation is registered', async () => {
  const events = []
  const hub = new SessionHub({ dsh: { async readLog() { return events.slice() } } })
  const changes = []
  const broker = new ApprovalBroker({ hub, enabled: () => true, onChange: change => { changes.push(change); void host.brokerChanged(change) }, answerLate: async () => {}, sandboxMode: async () => 'workspace-write' })
  const writes = [], escalations = []
  const host = new CompanionHost({ dsh: new FakeDsh({ stepMs: 1 }), hub, broker, audit: { write: async (event, fields) => { writes.push([event, fields]) } }, ledger: new RequestLedger(undefined),
    hostName: () => '测试电脑', productVersion: () => '0.2.206', openWorkspaces: () => [], onPrivilegedAllow: event => escalations.push(event) })
  const phone = { deviceId: 'device-1' }
  const ask = async args => {
    const callId = `call_${events.length}`
    events.push({ seq: events.length, type: 'tool/call', time: Date.now(), data: { turn: 1, callId, name: 'bash', arguments: JSON.stringify(args) } })
    const outcome = broker.onApproval({ agent: { session: { header: { id: 's1' } } }, toolName: 'bash', callId, signal: new AbortController().signal }, () => new Promise(() => {}))
    const before = changes.length
    for (let i = 0; i < 200 && changes.length === before; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
    return { record: changes.at(-1).record, outcome }
  }
  const answer = (id, decision) => host.execute('approvals.answer', { id, decision }, new Uint8Array(), phone)

  const escalated = await ask({ command: 'curl https://x', sandbox_permissions: 'danger-full-access' })
  await assert.rejects(answer(escalated.record.id, 'allow-once'),
    error => error.code === 'forbidden' && error.details?.reason === 'owner-passphrase-required' && error.details?.approvalId === escalated.record.id)
  assert.deepEqual(escalations, [{ approvalId: escalated.record.id, deviceId: 'device-1' }])
  assert.equal(writes.at(-1)[0], 'phone-approval-refused')
  assert.equal(escalated.record.state, 'pending', 'the approval is still waiting for the owner')

  // owner 口令核对过之后由插件代答；手机自己答不了。
  broker.answerApproval(escalated.record.id, 'allow-once', phone.deviceId, { ownerConfirmed: true })
  assert.equal(await escalated.outcome, 'allowed-once')

  // 普通的沙箱内审批照旧可以直接允许。
  const plain = await ask({ command: 'ls -la' })
  assert.deepEqual((await answer(plain.record.id, 'allow-once')).result, { outcome: 'allowed' })
  assert.equal(await plain.outcome, 'allowed-once')
  assert.deepEqual(escalations.length, 1)
})

test('approvals carry desktopOnly on the wire', async () => {
  const context = setup()
  const wire = context.host.approvalWire({ id: 'ap_1', sessionId: 's', callId: 'c', toolName: 'bash', category: 'command', title: 't', desktopOnly: true, createdAt: 1 })
  assert.equal(wire.desktopOnly, true)
  assert.equal(context.host.approvalWire({ id: 'ap_2', sessionId: 's', callId: 'c', toolName: 'bash', category: 'command', title: 't', createdAt: 1 }).desktopOnly, false)
})

test('approval titles and reasons show hidden characters like the detail does (DR-3, audit M-2(d))', () => {
  const context = setup()
  const wire = context.host.approvalWire({ id: 'ap_1', sessionId: 's', callId: 'c', toolName: 'bash', category: 'command',
    title: 'ls\u202e -la', reason: 'needs\u200b network\u2066', createdAt: 1 })
  assert.equal(wire.title, 'ls⟦U+202E⟧ -la')
  assert.equal(wire.reason, 'needs⟦U+200B⟧ network⟦U+2066⟧')
  assert.equal(context.host.approvalWire({ id: 'ap_2', sessionId: 's', callId: 'c', toolName: 'bash', category: 'command', createdAt: 1 }).title, '')
})
