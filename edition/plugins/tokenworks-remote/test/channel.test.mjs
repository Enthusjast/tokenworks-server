// 远程控制方式：USTC 手机 App 和微信二选一（MOBILE-BRIDGE.md §16，负责人 2026-11-27 定）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ChannelControl, WechatSwitch, migratedChannel } from '../lib/channel.js'
import { FakePluginManager } from './helpers/fake-plugin-manager.mjs'

function home({ wechatToken = false, wechatConfig = false } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-channel-'))
  if (wechatToken) { mkdirSync(path.join(directory, 'wechat', 'auth'), { recursive: true }); writeFileSync(path.join(directory, 'wechat', 'auth', 'token.json'), '{}') }
  if (wechatConfig) { mkdirSync(path.join(directory, 'wechat'), { recursive: true }); writeFileSync(path.join(directory, 'wechat', 'config.json'), '{}') }
  return directory
}

/** 本插件 RemoteService 的替身：记下开关顺序，不连中继；mayConnect 和真的一样挡住非手机 App 状态。 */
function setup({ manager = new FakePluginManager(), offered = true, remoteEnabled = false, channel, dshHome = home() } = {}) {
  const events = []
  const state = { value: { enabled: remoteEnabled, ...(channel ? { channel } : {}) }, async set(patch) { this.value = { ...this.value, ...patch } } }
  let control
  const remote = {
    get enabled() { return state.value.enabled === true },
    async setEnabled(enabled) {
      if (enabled && !control.mayConnect()) throw Object.assign(new Error('other-channel'), { code: 'other-channel' })
      if (!enabled && state.value.enabled !== true) return // 和 RemoteService 一样：已经关着就什么都不做
      events.push(`remote:${enabled ? 'on' : 'off'}`)
      state.value.enabled = enabled
    },
  }
  const original = manager.setPluginEnabled.bind(manager)
  manager.setPluginEnabled = async (id, enabled) => { events.push(`wechat:${enabled ? 'on' : 'off'}`); return original(id, enabled) }
  control = new ChannelControl({ state, remote, wechat: new WechatSwitch(() => manager), offered: async () => offered, dshHome })
  return { control, state, remote, manager, events, dshHome }
}

test('the migration default keeps WeChat users on WeChat and everyone else off (§16.4)', () => {
  const directories = [home(), home({ wechatToken: true }), home({ wechatConfig: true })]
  try {
    assert.equal(migratedChannel({ remoteEnabled: false, dshHome: directories[0], wechatEnabled: true }), 'off')
    assert.equal(migratedChannel({ remoteEnabled: false, dshHome: directories[1], wechatEnabled: true }), 'wechat', 'signed in to WeChat')
    assert.equal(migratedChannel({ remoteEnabled: false, dshHome: directories[2], wechatEnabled: true }), 'wechat', 'changed WeChat settings')
    assert.equal(migratedChannel({ remoteEnabled: false, dshHome: directories[1], wechatEnabled: false }), 'off', 'the user had turned the WeChat plugin off')
    assert.equal(migratedChannel({ remoteEnabled: false, dshHome: directories[1], wechatEnabled: undefined }), 'off', 'WeChat state unknown')
    assert.equal(migratedChannel({ remoteEnabled: true, dshHome: directories[1], wechatEnabled: true }), 'app', 'phone remote was already on (internal builds only)')
  } finally { for (const directory of directories) rmSync(directory, { recursive: true, force: true }) }
})

test('the migration never turns on a WeChat plugin the user had turned off (audit 2026-11-28 pm #5)', async () => {
  const manager = new FakePluginManager()
  manager.wechat.enabled = false
  const { control, events, dshHome } = setup({ manager, dshHome: home({ wechatToken: true }) })
  try {
    assert.equal(await control.resolve(), 'off')
    assert.equal(manager.wechat.enabled, false, 'WeChat stays off')
    assert.ok(!events.includes('wechat:on'), 'setPluginEnabled(true) is never called')
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
})

test('a WeChat user whose plugin is on keeps WeChat without the migration touching the plugin', async () => {
  const { control, manager, events, dshHome } = setup({ dshHome: home({ wechatToken: true }) })
  try {
    assert.equal(await control.resolve(), 'wechat')
    assert.equal(manager.wechat.enabled, true)
    assert.deepEqual(events, [], 'no plugin switch at all')
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
})

test('before the school offers remote, WeChat is left alone (§16.4)', async () => {
  const { control, manager, events, dshHome } = setup({ offered: false })
  try {
    assert.equal(await control.resolve(), undefined)
    assert.equal(control.channel, undefined)
    assert.deepEqual(events, [])
    assert.equal(manager.wechat.enabled, true)
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
})

test('once offered, the default is applied: a WeChat user keeps WeChat, a new user gets off (§16.4)', async () => {
  const wechatUser = setup({ dshHome: home({ wechatToken: true }) })
  const newUser = setup()
  try {
    assert.equal(await wechatUser.control.resolve(), 'wechat')
    assert.equal(wechatUser.manager.wechat.enabled, true, 'WeChat behaves as before')
    assert.equal(wechatUser.remote.enabled, false)
    assert.equal(await newUser.control.resolve(), 'off')
    assert.equal(newUser.manager.wechat.enabled, false, 'off stops WeChat too')
    assert.equal(newUser.remote.enabled, false)
  } finally { rmSync(wechatUser.dshHome, { recursive: true, force: true }); rmSync(newUser.dshHome, { recursive: true, force: true }) }
})

test('the phone app stops WeChat before connecting; leaving it disconnects before touching WeChat (§16.3)', async () => {
  const { control, manager, remote, events, dshHome } = setup({ channel: 'wechat' })
  try {
    await control.set('app')
    assert.deepEqual(events, ['wechat:off', 'remote:on'])
    assert.equal(manager.wechat.enabled, false)
    assert.equal(remote.enabled, true)
    assert.equal(control.mayConnect(), true)

    events.length = 0
    await control.set('wechat')
    assert.deepEqual(events, ['remote:off', 'wechat:on'])
    assert.equal(manager.wechat.enabled, true)
    assert.equal(remote.enabled, false)
    assert.equal(control.mayConnect(), false)
    await assert.rejects(remote.setEnabled(true), { code: 'other-channel' }, 'the relay cannot be reached while WeChat is chosen')

    events.length = 0
    await control.set('off')
    assert.deepEqual(events, ['wechat:off'], 'remote was already off')
    assert.equal(manager.wechat.enabled, false)
    assert.equal(control.mayConnect(), false)
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
})

test('if WeChat cannot be stopped right away, the phone app does not connect (fail closed, §16.3)', async () => {
  for (const manager of [
    new FakePluginManager({ application: 'restart-required' }),
    new FakePluginManager({ application: 'overridden' }),
    new FakePluginManager({ readOnlyReason: 'unaddressable' }),
  ]) {
    const { control, remote, dshHome } = setup({ manager, channel: 'wechat' })
    try {
      await assert.rejects(control.set('app'), { code: 'wechat-still-on' })
      assert.equal(remote.enabled, false)
      assert.equal(control.channel, 'wechat', 'stays on the channel that is actually running')
      assert.equal(control.mayConnect(), false)
    } finally { rmSync(dshHome, { recursive: true, force: true }) }
  }
  const missing = setup({ channel: 'off' })
  try {
    const control = new ChannelControl({ state: missing.state, remote: missing.remote, wechat: new WechatSwitch(() => undefined), offered: async () => true, dshHome: missing.dshHome })
    await assert.rejects(control.set('app'), { code: 'wechat-still-on' }, 'no plugin manager: cannot prove WeChat is off')
    assert.equal(missing.remote.enabled, false)
  } finally { rmSync(missing.dshHome, { recursive: true, force: true }) }
})

test('without dsh-wechat installed the phone app just connects', async () => {
  const { control, remote, dshHome } = setup({ manager: new FakePluginManager({ wechat: false }), channel: 'off' })
  try {
    await control.set('app')
    assert.equal(remote.enabled, true)
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
})

test('turning WeChat on in the Plugins page while the phone app is chosen turns both off, never both on (§16.3, audit 2026-12-12 L-4)', async () => {
  const { control, manager, remote, state, events, dshHome } = setup({ channel: 'wechat' })
  try {
    await control.set('app')
    events.length = 0
    manager.userToggle(true)
    await control.wechatChanged()
    assert.equal(control.channel, 'off', 'enabling the plugin is not choosing WeChat; that needs the native confirmation in settings')
    assert.equal(remote.enabled, false)
    assert.equal(manager.wechat.enabled, false, 'WeChat is stopped again, as off requires (§16.2)')
    assert.deepEqual(events, ['remote:off', 'wechat:off'], 'relay first, then WeChat')
    assert.equal(state.value.channelNotice.code, 'wechat-enabled-elsewhere')
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
})

test('turning WeChat on in the Plugins page while both are off does not switch to WeChat (audit 2026-12-12 L-4)', async () => {
  const manager = new FakePluginManager()
  manager.wechat.enabled = false
  const { control, remote, state, dshHome } = setup({ manager, channel: 'off' })
  try {
    manager.userToggle(true)
    await control.wechatChanged()
    assert.equal(control.channel, 'off')
    assert.equal(remote.enabled, false)
    assert.equal(manager.wechat.enabled, false)
    assert.equal(state.value.channelNotice.code, 'wechat-enabled-elsewhere')
    // 之后在设置里选微信（index.js 先过原生确认）照常生效。
    await control.set('wechat')
    assert.equal(control.channel, 'wechat')
    assert.equal(manager.wechat.enabled, true)
    // 选了微信之后在「插件」页停用它：记成关闭。
    manager.userToggle(false)
    await control.wechatChanged()
    assert.equal(control.channel, 'off')
    assert.equal(state.value.channelNotice.code, 'wechat-disabled-elsewhere')
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
})

test('if WeChat cannot be stopped again right away, the channel stays off with a notice (audit 2026-12-12 L-4)', async () => {
  const manager = new FakePluginManager({ application: 'restart-required' })
  manager.wechat.enabled = false
  const { control, remote, state, dshHome } = setup({ manager, channel: 'off' })
  try {
    manager.userToggle(true)
    await control.wechatChanged()
    assert.equal(control.channel, 'off')
    assert.equal(remote.enabled, false)
    assert.equal(state.value.channelNotice.code, 'wechat-still-on')
    assert.equal(control.mayConnect(), false, 'the relay stays closed')
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
})

test('at start the saved choice wins: a WeChat plugin turned back on is stopped again (§16.3)', async () => {
  const { control, manager, events, dshHome } = setup({ channel: 'app', remoteEnabled: true })
  try {
    assert.equal(manager.wechat.enabled, true)
    await control.reconcile()
    assert.equal(manager.wechat.enabled, false)
    assert.deepEqual(events, ['wechat:off'])
  } finally { rmSync(dshHome, { recursive: true, force: true }) }
  const stale = setup({ channel: 'wechat', remoteEnabled: true })
  try {
    await stale.control.reconcile()
    assert.equal(stale.remote.enabled, false, 'a relay connection left over from before is closed')
  } finally { rmSync(stale.dshHome, { recursive: true, force: true }) }
})

test('an unknown channel is refused', async () => {
  const { control, dshHome } = setup()
  try { await assert.rejects(control.set('both'), { code: 'bad-channel' }) } finally { rmSync(dshHome, { recursive: true, force: true }) }
})
