// 学校登录状态和换账号（MOBILE-BRIDGE.md §9.6，负责人 2026-11-28 定）：真实的中继和开发签发方，本插件的宿主端代码。
// - 退出登录、还没登录、状态未知：只暂停，身份和已信任的手机都保留；同一账号再登录后自动恢复。
// - 确定换成另一个账号：请中继删旧电脑（失败只记日志），清空手机、删身份，按新账号重新登记。
// 需要 TOKENWORKS_MOBILE 指向 tokenworks-mobile 检出（server/relay 已编好）；没有时跳过。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { MOBILE, relaySupportsHostLimitReason, relaySupportsUnregister, startHarness, waitFor } from './helpers/harness.mjs'
import { Phone } from './helpers/phone.mjs'

const skip = MOBILE ? false : 'set TOKENWORKS_MOBILE to a tokenworks-mobile checkout with server/relay built'

function auditEvents(harness) {
  const directory = path.join(harness.dataDirectory, 'audit')
  const day = new Date().toISOString().slice(0, 10)
  return readFileSync(path.join(directory, `${day}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

test('restarting while signed out only pauses: identity, trusted phones and the switch survive, and signing in resumes', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    const hostId = harness.remote.identity.hostId
    phone.socket.close(1000)

    // 桌面重启时学校账号还没登录（桌面先发「未连接」）。
    const remote = await harness.restartRemote({ load: false })
    await remote.accountSignal(false)
    await remote.load()
    assert.equal(remote.status.state, 'paused')
    assert.equal(remote.status.reason, 'signed-out')
    assert.equal(remote.enabled, true, 'the switch is untouched')
    assert.equal(remote.devices.size, 1, 'trusted phones are kept')
    await assert.rejects(harness.reconnect(phone), /host-offline|offline|closed/, 'paused means no relay connection')

    await remote.accountSignal(true)
    await harness.waitOnline()
    assert.equal(remote.identity.hostId, hostId, 'same identity after resuming')
    const again = await harness.reconnect(phone)
    again.socket.close(1000)
    const events = auditEvents(harness).map(entry => entry.event)
    assert.ok(events.includes('remote-paused') && events.includes('remote-resumed'))
    assert.ok(!events.includes('account-switched'), 'nothing was reset')
  } finally { await harness.close() }
})

test('signing out and back in with the same account resumes without a new trust', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    const hostId = harness.remote.identity.hostId
    await harness.remote.accountSignal(false)
    assert.equal(harness.remote.status.state, 'paused')
    await assert.rejects(harness.reconnect(phone), /host-offline|offline|closed/)
    // 暂停时打开开关也不连中继。
    await harness.remote.setEnabled(true)
    assert.equal(harness.remote.status.state, 'paused')

    await harness.remote.accountSignal(true)
    await harness.waitOnline()
    assert.equal(harness.remote.identity.hostId, hostId)
    assert.equal(harness.remote.devices.size, 1)
    const again = await harness.reconnect(phone)
    // reconnect() 只接受 ready 帧：同一台手机不用重新信任就连上了。
    again.socket.close(1000)
  } finally { await harness.close() }
})

test('a different account signing in resets once: old phones go, a new identity registers, the relay removal failure is only logged', { skip }, async () => {
  const harness = await startHarness()
  try {
    const phone = await harness.trustedPhone()
    const oldHostId = harness.remote.identity.hostId
    await harness.switchAccount('ustc:e2e-other-account')
    await harness.remote.accountSignal(true)
    await waitFor(() => harness.remote.identity && harness.remote.identity.hostId !== oldHostId && harness.remote.status.state === 'online')
    assert.equal(harness.remote.identity.account, 'ustc:e2e-other-account')
    assert.equal(harness.remote.devices.size, 0, 'phones trusted under the old account are gone')
    assert.equal(harness.remote.enabled, true, 'the switch stays on for the new account')
    const switched = auditEvents(harness).find(entry => entry.event === 'account-switched')
    assert.equal(switched.hostId, oldHostId)
    if (relaySupportsUnregister()) {
      // 电脑用旧身份和旧凭据注销自己（relay.md §4.1）：旧账号名下不再有这台电脑，名额立即空出。
      assert.equal(switched.relayRemoved, true)
      const oldAccountHosts = await new Phone({ relayUrl: harness.relayUrl, issuerBase: harness.issuerBase }).hosts()
      assert.ok(!oldAccountHosts.some(host => host.hostId === oldHostId), 'the old computer is gone from the old account')
    } else {
      // 旧中继只认票据的账号：新账号删不掉旧账号的电脑，这一步失败，只记日志。
      assert.equal(switched.relayRemoved, false)
      assert.ok(harness.logs.some(line => line.startsWith('warn:') && /cannot unregister itself|did not take the computer's own unregister/.test(line)))
    }
    await assert.rejects(harness.reconnect(phone), /host-offline|offline|closed|unknown/, 'the old phone cannot reach this computer any more')
  } finally { await harness.close() }
})

test('an account the issuer cannot state, or a missing sign-in, is never taken for a switch', { skip }, async () => {
  const harness = await startHarness()
  try {
    await harness.trustedPhone()
    const hostId = harness.remote.identity.hostId
    harness.issuers.override.hostTicket = async () => ({ ticket: 'x', account: '' })
    await harness.remote.accountSignal(true)
    await waitFor(() => harness.remote.status.state === 'offline')
    assert.equal(harness.remote.identity.hostId, hostId)
    assert.equal(harness.remote.devices.size, 1)

    harness.issuers.override.hostTicket = async () => { throw Object.assign(new Error('school sign-in required'), { code: 'login-required' }) }
    await harness.remote.accountSignal(true)
    await waitFor(() => harness.remote.status.state === 'login-required')
    assert.equal(harness.remote.identity.hostId, hostId)
    assert.equal(harness.remote.devices.size, 1)
    assert.ok(!auditEvents(harness).some(entry => entry.event === 'account-switched'))

    harness.issuers.override = {}
    await waitFor(() => harness.remote.status.state === 'online', 20_000)
    assert.equal(harness.remote.identity.hostId, hostId)
  } finally { await harness.close() }
})

test('a full account is reported as host-limit and the computer stops instead of retrying (relay.md §4, §10)', { skip: skip || (relaySupportsHostLimitReason() ? false : 'this relay build does not send the host-limit reason') }, async () => {
  const harness = await startHarness({ maxHostsPerAccount: 1 })
  try {
    const other = await harness.otherComputer()
    await other.setEnabled(true)
    await waitFor(() => other.status.state === 'host-limit')
    assert.equal(other.status.source, 'relay')
    await waitFor(() => other.status.hosts?.length === 1)
    assert.deepEqual(other.status.hosts, [harness.remote.hostName], 'the settings page can name the computer holding the slot')
    const attempts = harness.logs.filter(line => /remote connection failed/.test(line)).length
    await new Promise(resolve => setTimeout(resolve, 2500))
    assert.equal(other.status.state, 'host-limit', 'still stopped')
    assert.equal(harness.logs.filter(line => /remote connection failed/.test(line)).length, attempts, 'no automatic retry')
    assert.equal(harness.remote.status.state, 'online', 'the computer already in the slot is untouched')
  } finally { await harness.close() }
})
