// CLI 与随包插件之间的约定（§10）：命令名、参数名、错误码。
// 两边各自有测试，但拼在一起只有这里核：命令发出的具名参数按插件声明的名字映射成位置参数，
// 走的是真实的 ConfirmationCenter / 审批判定，只有传输层是一台按声明分发的假 Host。
// 2026-12-21 起没有 owner 口令：确认中心只有手机接入和审批，都直接处理。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { ConfirmationCenter, answerApprovalOnComputer } from '../../edition/plugins/tokenworks-remote/lib/center.js'
import { identityFields, pidIdentity } from '../../edition/runtime/cli/lib/pid-identity.mjs'
import { writeState } from '../../edition/runtime/cli/lib/state.mjs'
import { cliAsync, handle, installation } from './fixtures/runtime-installation.mjs'

const REMOTE = new URL('../../edition/plugins/tokenworks-remote/', import.meta.url)
const OIDC = new URL('../../edition/plugins/dsh-oidc/', import.meta.url)
const read = url => readFileSync(url, 'utf8')

/** 插件声明的参数名（typert-schemas.js 里的 parameter / optional）；网关就是按这个名字把 args 映射成位置参数的。 */
function declaredParameters(source) {
  const table = {}
  for (const match of source.matchAll(/\['(\w+)', \[(.*?)\]\]/g)) {
    table[match[1]] = [...match[2].matchAll(/(?:parameter|optional)\('(\w+)'/g)].map(entry => entry[1])
  }
  return table
}

/** Remote marker 列表：网关只放行这里面的方法。 */
function markedMethods(source) {
  const match = source.match(/for \(const method of \[(.*?)\]\)/s)
  return match === null ? [] : [...match[1].matchAll(/'(\w+)'/g)].map(entry => entry[1])
}

const RPC_CODES = new Set(['gateway/bad-request'])

class FakeRemote extends EventEmitter {
  constructor() {
    super()
    this.enabled = true
    this.status = { state: 'online' }
    this.enrollment = { deviceId: 'dev-1', name: 'Pixel', platform: 'android', code: '123456', startedAt: Date.now() - 3000, expiresAt: Date.now() + 120_000 }
    this.devices = { list: () => [] }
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

class FakeBroker {
  constructor() {
    const now = Date.now()
    // 按创建时间排：接入请求最早，然后两条审批。
    this.records = [
      { id: 'ap-1', sessionId: 's1', toolName: 'bash', title: '运行命令', detail: { text: 'ls -la', truncated: false }, escalation: false, desktopOnly: false, state: 'pending', createdAt: now - 2000 },
      { id: 'ap-2', sessionId: 's1', toolName: 'bash', title: '越出沙箱运行命令', detail: { text: 'rm -rf /tmp/x', truncated: false }, escalation: true, desktopOnly: false, state: 'pending', createdAt: now - 1000 },
    ]
    this.answers = []
  }
  pendingRecords() { return this.records.filter(record => record.state === 'pending') }
  approvalRecords() { return this.records }
  approvalRecord(id) { return this.records.find(record => record.id === id) }
  answerApproval(id, decision, deviceId, options = {}) {
    const record = this.approvalRecord(id)
    if (!record || record.state !== 'pending') throw Object.assign(new Error('already resolved'), { code: 'already-resolved' })
    record.state = decision === 'allow-once' ? 'allowed' : 'rejected'
    this.answers.push({ id, decision, deviceId, options })
    return { outcome: record.state }
  }
}

/** 一台按插件声明分发的假 Host：真实的确认中心，只换传输层。 */
async function host() {
  const fixture = installation()
  const remote = new FakeRemote()
  const broker = new FakeBroker()
  const center = new ConfirmationCenter({
    remote, broker, channel: () => 'app',
    secretBox: { status: async () => ({ available: true }) }, configuration: async () => false,
  })
  const through = async operation => {
    try { return await operation() } catch (error) {
      throw Object.assign(new Error(error?.message ?? String(error)), { code: RPC_CODES.has(error?.code) ? error.code : 'gateway/internal', details: error?.details ?? {} })
    }
  }
  const service = {
    pending: () => center.pending(),
    confirmPending: index => through(() => center.confirmPending(index)),
    cancelPending: index => through(() => center.cancelPending(index)),
    events: since => center.events(since),
    approvals: () => ({ items: broker.approvalRecords().map(record => ({ id: record.id, toolName: record.toolName, title: record.title, detail: record.detail?.text ?? null, privileged: record.escalation || record.desktopOnly, state: record.state })) }),
    answerApproval: (id, decision) => through(() => answerApprovalOnComputer({ broker }, id, decision)),
  }
  const parameters = declaredParameters(read(new URL('lib/typert-schemas.js', REMOTE)))
  const server = createServer((request, response) => {
    if (!request.url.startsWith('/api/tokenworksRemote/')) { handle(request, response, 'normal'); return }
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', async () => {
      const call = JSON.parse(body)
      const method = call.method.slice('tokenworksRemote/'.length)
      const names = parameters[method]
      const args = call.payload?.args ?? {}
      let result
      try {
        if (names === undefined || typeof service[method] !== 'function') throw Object.assign(new Error(`unknown method ${method}`), { code: 'gateway/invocation-unavailable' })
        result = { ok: true, value: await service[method](...names.map(name => args[name])) }
      } catch (error) {
        result = { ok: false, error: { code: error.code ?? 'gateway/internal', message: error.message, details: error.details ?? {} } }
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ type: 'server-response', rpcId: call.rpcId, result }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const baseURL = `http://127.0.0.1:${server.address().port}/`
  await writeState(fixture.layout, {
    ...identityFields(pidIdentity(process.pid)), pid: process.pid, hostPid: process.pid, instanceId: fixture.layout.instanceId,
    phase: 'ready', baseURL, launchURL: `${baseURL}?token=contract-token`, version: '0.3.3', dshVersion: '0.3.0-rc.3',
    startedAt: new Date().toISOString(), readyAt: new Date().toISOString(),
    checks: { http: true, rpc: true, oidc: true, configuration: true }, options: {},
  })
  return {
    fixture, remote, broker, center,
    // 假 Host 就在这个进程里：命令必须异步跑，同步等它的话事件循环被占住，Host 没人应答。
    run: (args, options) => cliAsync(fixture, args, options),
    json: async (args, options) => JSON.parse((await cliAsync(fixture, args, options)).stdout),
    cleanup() {
      // 状态文件里的 pid 是测试进程自己：先删掉状态文件，fixture 的清理才不会顺手杀掉这个进程。
      rmSync(fixture.layout.stateFile, { force: true })
      server.close()
      fixture.cleanup()
    },
  }
}

test('the plugin exposes exactly the methods the CLI calls, with the arguments the CLI sends', () => {
  const index = read(new URL('lib/index.js', REMOTE))
  const marked = markedMethods(index)
  const declared = declaredParameters(read(new URL('lib/typert-schemas.js', REMOTE)))
  for (const method of ['pending', 'confirmPending', 'cancelPending', 'events', 'approvals', 'answerApproval']) {
    assert.ok(marked.includes(method), `lib/index.js 的 Remote 列表里没有 ${method}`)
    assert.ok(Object.hasOwn(declared, method), `typert-schemas.js 里没有 ${method}`)
  }
  assert.deepEqual(declared.confirmPending, ['index'])
  assert.deepEqual(declared.cancelPending, ['index'])
  assert.deepEqual(declared.events, ['since'])
  assert.deepEqual(declared.answerApproval, ['id', 'decision'])
  for (const removed of ['ownerConfirmations', 'confirmOwnerAction', 'cancelOwnerAction', 'rotateOwnerPassphrase', 'verifyOwnerPassphrase']) {
    assert.ok(!marked.includes(removed), `lib/index.js 还留着 ${removed}`)
    assert.ok(!Object.hasOwn(declared, removed), `typert-schemas.js 还留着 ${removed}`)
  }
})

test('remote pending lists the real centre, and confirm / cancel by index go through it without a passphrase', async () => {
  const h = await host()
  try {
    const listed = await h.json(['remote', 'pending', '--json'])
    assert.deepEqual(listed.pending.map(item => [item.index, item.type, item.id]), [
      [1, 'enrollment', 'dev-1'], [2, 'approval', 'ap-1'], [3, 'approval', 'ap-2'],
    ])
    assert.deepEqual(listed.pending.map(item => item.privileged), [undefined, false, true])

    const declined = await h.json(['remote', 'cancel', '1', '--json'])
    assert.deepEqual([declined.type, declined.id, declined.outcome], ['enrollment', 'dev-1', 'declined'])
    assert.deepEqual(h.remote.decisions, [['dev-1', false]])
    assert.deepEqual((await h.json(['remote', 'pending', '--json'])).pending.map(item => item.id), ['ap-1', 'ap-2'])

    // 确认不要口令：提权审批直接放行，序号跟着清单走。
    const confirmed = await h.json(['remote', 'confirm', '2', '--json'])
    assert.deepEqual([confirmed.type, confirmed.id, confirmed.outcome], ['approval', 'ap-2', 'allowed'])
    assert.deepEqual((await h.json(['remote', 'pending', '--json'])).pending.map(item => item.id), ['ap-1'])
  } finally { h.cleanup() }
})

test('approvals: ordinary and privileged ones are both answered without a passphrase', async () => {
  const h = await host()
  try {
    assert.deepEqual((await h.json(['approvals', 'list', '--json'])).approvals.map(item => [item.id, item.privileged]), [['ap-1', false], ['ap-2', true]])
    const ordinary = await h.json(['approvals', 'allow', 'ap-1', '--json'])
    assert.deepEqual([ordinary.id, ordinary.outcome], ['ap-1', 'allowed'])
    assert.deepEqual(h.broker.answers.at(-1).options, { by: { kind: 'cli' } })

    const allowed = await h.json(['approvals', 'allow', 'ap-2', '--json'])
    assert.deepEqual([allowed.id, allowed.outcome], ['ap-2', 'allowed'])

    const again = await h.run(['approvals', 'deny', 'ap-2', '--json'])
    assert.equal(again.status, 1)
    assert.equal(JSON.parse(again.stdout).error.code, 'gateway/bad-request')
  } finally { h.cleanup() }
})

test('watch reads the event ring of the real centre', async () => {
  const h = await host()
  try {
    h.remote.emit('enrollment', h.remote.enrollmentRequest())
    const lines = (await h.run(['watch', '--once', '--since', '0', '--json'])).stdout.trim().split('\n').map(line => JSON.parse(line))
    const state = lines.find(line => line.type === 'state')
    assert.deepEqual([state.state.channel.channel, state.state.ownerConfirm, state.state.remote.enabled], ['app', undefined, true])
    const events = lines.filter(line => line.type === 'event').map(line => line.event)
    assert.deepEqual(events.map(event => event.type), ['device.join-requested'])
    assert.equal(events[0].deviceId, 'dev-1')
  } finally { h.cleanup() }
})

test('every school-login error code the CLI explains exists in the plugin', () => {
  const account = read(new URL('../../edition/runtime/cli/lib/commands/account.mjs', import.meta.url))
  const plugin = ['src/host/index.js', 'src/host/oidc.js', 'src/host/paste-oidc.js'].map(name => read(new URL(name, OIDC))).join('\n')
  const codes = new Set([...account.matchAll(/\b(oidc_[a-z_]+)\b/g)].map(match => match[1]))
  assert.ok(codes.size >= 9)
  for (const code of codes) assert.ok(plugin.includes(code), `插件里没有错误码 ${code}`)
  // callbackInfo 两边都有；completeLogin 不给渲染器。
  assert.ok(markedMethods(read(new URL('src/host/index.js', OIDC))).includes('callbackInfo'))
  assert.ok(read(new URL('src/host/typert.remote-client.js', OIDC)).includes("descriptor('callbackInfo'"))
  assert.ok(!read(new URL('src/host/typert.remote-client.js', OIDC)).includes("descriptor('completeLogin'"))
})
