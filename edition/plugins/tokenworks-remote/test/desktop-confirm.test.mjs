// 扩大远程权限的动作必须经电脑上的系统原生确认（docs/planning/GATEWAY-SESSION-SECRET.md 选项 c）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { confirmOnDesktop } from '../lib/desktop-confirm.js'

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

function services(answer) {
  const requests = []
  return { requests, canConfirm: () => true, confirmAction: async request => { requests.push(request); if (answer instanceof Error) throw answer; return answer } }
}

test('confirmOnDesktop passes only when the user confirms in the native dialog', async () => {
  const yes = services(true)
  await confirmOnDesktop(yes, { kind: 'reset-identity' })
  assert.deepEqual(yes.requests, [{ kind: 'reset-identity' }])
  await assert.rejects(confirmOnDesktop(services(false), { kind: 'reset-identity' }), { code: 'confirm-cancelled' })
  await assert.rejects(confirmOnDesktop(services(Error('bridge down')), { kind: 'reset-identity' }), { code: 'confirm-failed' })
})

test('without desktop services the action is refused, except headless development', async () => {
  for (const missing of [undefined, {}, { canConfirm: () => false, confirmAction: async () => true }]) {
    await assert.rejects(confirmOnDesktop(missing, { kind: 'reset-identity' }), { code: 'confirm-unavailable' })
    await confirmOnDesktop(missing, { kind: 'reset-identity' }, { development: true })
  }
})

/** 只带被测方法用到的部分的插件实例。 */
function plugin({ answer = true, development = false, desktop = services(answer) } = {}) {
  const calls = []
  const self = Object.create(TokenworksRemote.prototype)
  Object.assign(self, {
    confirmOnDesktop: request => confirmOnDesktop(desktop, request, { development }),
    channel: { channel: 'off', set: async channel => { calls.push(['setChannel', channel]) } },
    remote: {
      state: { value: { openWorkspaces: [] }, set: async value => { calls.push(['state', value]) } },
      enrollmentRequest: () => ({ deviceId: 'd1', name: 'Pixel', platform: 'android', code: '123 456' }),
      decideEnrollment: (deviceId, allow) => { calls.push(['decide', deviceId, allow]); return true },
      resetIdentity: async () => { calls.push(['reset']) },
      clearEnrollBlock: async () => { calls.push(['clear']) },
    },
    status: async () => ({}),
    workspaces: async () => ({ items: [{ id: 'w1', title: 'Thesis', path: '/srv/projects/thesis', open: false }] }),
  })
  return { self, calls, desktop }
}

test('trusting a phone shows its name and verification code before deciding', async () => {
  const { self, calls, desktop } = plugin()
  await self.decideEnrollment('d1', true)
  assert.deepEqual(desktop.requests, [{ kind: 'trust-device', name: 'Pixel', platform: 'android', code: '123 456' }])
  assert.deepEqual(calls, [['decide', 'd1', true]])
})

test('declining a phone, closing a workspace and turning remote off need no confirmation', async () => {
  const { self, calls, desktop } = plugin({ answer: false })
  await self.decideEnrollment('d1', false)
  await self.setWorkspaceOpen('w1', false)
  await self.setChannel('off')
  assert.deepEqual(desktop.requests, [])
  assert.equal(calls.length, 3)
})

test('each widening action is refused when the desktop user cancels, and goes through when no desktop is present', async () => {
  const actions = [
    self => self.decideEnrollment('d1', true),
    self => self.setWorkspaceOpen('w1', true),
    self => self.setChannel('app'),
    self => self.setChannel('wechat'),
    self => self.resetIdentity(),
    self => self.clearEnrollBlock(),
  ]
  for (const action of actions) {
    const cancelled = plugin({ answer: false })
    await assert.rejects(action(cancelled.self), { code: 'gateway/bad-request' })
    assert.deepEqual(cancelled.calls, [])
    // 无头 Runtime 没有桌面外壳（confirm-unavailable）：直接放行，不再要 owner 口令（2026-12-21）。
    const headless = plugin({ desktop: null })
    await action(headless.self)
    assert.equal(headless.calls.length, 1)
  }
})

test('the dialog names the workspace being opened, and unknown workspaces are refused', async () => {
  const { self, desktop, calls } = plugin()
  await self.setWorkspaceOpen('w1', true)
  assert.deepEqual(desktop.requests, [{ kind: 'open-workspace', title: 'Thesis', path: '/srv/projects/thesis' }])
  assert.deepEqual(calls, [['state', { openWorkspaces: ['w1'] }]])
  await assert.rejects(self.setWorkspaceOpen('nope', true), { code: 'gateway/bad-request' })
})

test('a stale enrollment is refused before any dialog', async () => {
  const { self, desktop } = plugin()
  await assert.rejects(self.decideEnrollment('other', true), { code: 'gateway/bad-request' })
  assert.deepEqual(desktop.requests, [])
})
