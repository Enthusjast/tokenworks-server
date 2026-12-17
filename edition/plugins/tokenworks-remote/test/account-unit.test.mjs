// 学校登录状态和换账号的规则（MOBILE-BRIDGE.md §9.6，负责人 2026-11-28 定），不需要中继：假签发方 + 真实的 RemoteService。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AuditLog } from '../lib/records.js'
import { RemoteService } from '../lib/remote.js'
import { EphemeralSecretBox } from '../lib/secret-box.js'
import { HostIdentity } from '../lib/store.js'

function fakeIssuer(overrides = {}) {
  return {
    calls: [],
    // 中继地址指向一个关着的回环端口：删除旧电脑的请求会失败，正好覆盖「失败只记日志」。
    async remote() { return { relayUrl: 'http://127.0.0.1:9/', issuer: 'http://127.0.0.1:9/issuer', jwksUrl: 'http://127.0.0.1:9/issuer/relay/jwks' } },
    async hostTicket(hostId) { this.calls.push(['hostTicket', hostId]); return { ticket: 't', account: 'ustc:alice' } },
    async hostCredential() { throw Object.assign(new Error('stop here'), { code: 'issuer-error' }) },
    async jwks() { return { keys: [] } },
    ...overrides,
  }
}

async function setup({ development = false, issuer = fakeIssuer(), account = 'ustc:alice' } = {}) {
  const dataDirectory = mkdtempSync(path.join(tmpdir(), 'tw-remote-account-'))
  const secretBox = new EphemeralSecretBox()
  const identity = HostIdentity.generate()
  identity.account = account
  await identity.save(dataDirectory, secretBox)
  const logs = []
  const remote = new RemoteService({
    dataDirectory, secretBox, issuer, audit: new AuditLog(dataDirectory), productVersion: '0.2.206', development,
    companion: { hub: { closeAll() {} } }, log: (level, message) => logs.push(`${level}: ${message}`),
  })
  await remote.state.load()
  await remote.state.set({ enabled: true, channel: 'app' })
  await remote.devices.load()
  await remote.devices.put({ deviceId: 'phone-1', name: 'iPhone', platform: 'ios', trustedAt: 1 })
  return { remote, dataDirectory, identity, logs, issuer }
}

const audit = dataDirectory => {
  const file = path.join(dataDirectory, 'audit', `${new Date().toISOString().slice(0, 10)}.jsonl`)
  if (!existsSync(file)) return []
  // 插件异步追加写；轮询时可能读到还没写完的最后一行（Windows 上见过），只解析以换行结尾的行。
  const text = readFileSync(file, 'utf8')
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
}

async function until(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

test('signed out (or not yet signed in) at startup only pauses; nothing is deleted and load does not connect', async () => {
  const { remote, dataDirectory, identity } = await setup()
  await remote.accountSignal(false)
  await remote.load()
  assert.equal(remote.status.state, 'paused')
  assert.equal(remote.enabled, true)
  assert.equal(remote.devices.size, 1)
  assert.equal(await HostIdentity.recordedHostId(dataDirectory), identity.hostId)
  assert.deepEqual(audit(dataDirectory).map(entry => entry.event), ['remote-paused'])
  await remote.shutdown()
})

test('signing in again resumes and keeps the same identity when the account is the same', async () => {
  const { remote, dataDirectory, identity, issuer } = await setup()
  await remote.accountSignal(false)
  await remote.accountSignal(true)
  await until(() => issuer.calls.length > 0)
  await until(() => remote.status.state === 'offline')
  assert.equal(await HostIdentity.recordedHostId(dataDirectory), identity.hostId)
  assert.equal(remote.devices.size, 1)
  assert.ok(audit(dataDirectory).some(entry => entry.event === 'remote-resumed'))
  assert.ok(!audit(dataDirectory).some(entry => entry.event === 'account-switched'))
  await remote.shutdown()
})

test('a definitely different account resets once; the failed relay removal is only logged', async () => {
  const issuer = fakeIssuer({ async hostTicket(hostId) { this.calls.push(['hostTicket', hostId]); return { ticket: 't', account: 'ustc:bob' } } })
  const { remote, dataDirectory, identity, logs } = await setup({ issuer })
  await remote.load()
  await until(() => audit(dataDirectory).some(entry => entry.event === 'account-switched'))
  const switched = audit(dataDirectory).find(entry => entry.event === 'account-switched')
  assert.equal(switched.hostId, identity.hostId)
  assert.equal(switched.relayRemoved, false)
  assert.ok(logs.some(line => /cannot unregister itself|did not take the computer's own unregister/.test(line)))
  assert.equal(remote.devices.size, 0)
  assert.equal(remote.enabled, true, 'the switch stays on for the new account')
  await until(() => remote.identity && remote.identity.hostId !== identity.hostId)
  await remote.shutdown()
})

test('an account the issuer cannot state is never taken for a switch', async () => {
  const issuer = fakeIssuer({ async hostTicket(hostId) { this.calls.push(['hostTicket', hostId]); return { ticket: 't', account: '' } } })
  const { remote, dataDirectory, identity } = await setup({ issuer })
  await remote.load()
  await until(() => issuer.calls.length > 0 && remote.status.state === 'offline')
  assert.equal(await HostIdentity.recordedHostId(dataDirectory), identity.hostId)
  assert.equal(remote.devices.size, 1)
  assert.ok(!audit(dataDirectory).some(entry => entry.event === 'account-switched'))
  await remote.shutdown()
})

test('the development issuer has a fixed account, so desktop sign-in signals are ignored there', async () => {
  const { remote, dataDirectory } = await setup({ development: true })
  await remote.accountSignal(false)
  assert.notEqual(remote.status.state, 'paused')
  assert.deepEqual(audit(dataDirectory), [])
  await remote.shutdown()
})

test('the issuer refusing for the account limit stops the loop instead of retrying forever', async () => {
  let credentialCalls = 0
  const issuer = fakeIssuer({ async hostCredential() { credentialCalls++; throw Object.assign(new Error('too many computers on this account'), { code: 'host-limit' }) } })
  const { remote } = await setup({ issuer })
  await remote.load()
  await until(() => remote.status.state === 'host-limit' && Array.isArray(remote.status.hosts))
  assert.equal(remote.status.source, 'issuer')
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal(credentialCalls, 1, 'no automatic retry')
  assert.equal(remote.enabled, true, 'the switch is left as it was')
  await remote.shutdown()
})

test('after the relay stopped the loop on 4401, signing in again starts it once more (relay.md §10)', async () => {
  let credentialCalls = 0
  const issuer = fakeIssuer({ async hostCredential() { credentialCalls++; throw Object.assign(new Error('relay refused (4401)'), { closeCode: 4401 }) } })
  const { remote } = await setup({ issuer })
  await remote.load()
  await until(() => remote.status.state === 'login-required', 8000)
  assert.equal(remote.status.reason, 'relay-auth')
  assert.equal(credentialCalls, 3)
  await remote.accountSignal(true)
  await until(() => credentialCalls > 3, 8000)
  await remote.shutdown()
})

// 审计 S-6：一轮开始时覆盖开始时间（上一轮的结束没收到时不留旧时间）；会话被删时两个表都清掉。
test('turn start times are overwritten on each start and forgotten with the session', async () => {
  const { remote } = await setup()
  remote.turnStarted('s1', 1000)
  remote.turnStarted('s1', 5000)
  remote.phoneTurn('s1', 'phone-1')
  remote.turnStarted('s2', 2000)
  assert.deepEqual(remote.pendingTurns(), { starts: { s1: 5000, s2: 2000 }, phone: { s1: 'phone-1' } })
  remote.sessionRemoved('s1')
  assert.deepEqual(remote.pendingTurns(), { starts: { s2: 2000 }, phone: {} })
  remote.turnEnded('s2', 3000)
  assert.deepEqual(remote.pendingTurns(), { starts: {}, phone: {} })
  await remote.shutdown()
})
