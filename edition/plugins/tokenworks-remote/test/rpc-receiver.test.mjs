// DSH 经 Proxy 调用插件服务的方法：方法里用了 JS 私有成员（#x）就会报
// 「Receiver must be an instance of class TokenworksRemote」。0.2.206-nightly.20261130.793 的 status() 因此失败，
// 设置页的「远程控制」「微信控制」都没出现。这里按 Proxy 的方式调用，并核对整个类不再用私有成员。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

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

/** 只带 status/offered 用到的部分，再包一层 Proxy，和 DSH 调用服务时一样。 */
function viaProxy(fields) {
  const self = Object.create(TokenworksRemote.prototype)
  Object.assign(self, fields)
  return new Proxy(self, {})
}

test('status() works when DSH calls it through a Proxy', async () => {
  const service = viaProxy({
    remote: { enabled: true, snapshot: () => ({ enabled: true, devices: [] }) },
    channel: { snapshot: async () => ({ channel: 'off', wechat: { present: true, enabled: false } }) },
    audit: {
      recentByDevice: async () => ({}),
      activityByDevice: async () => ({ d1: [{ at: 1, event: 'message', sessionId: 's1' }] }),
    },
    dsh: { list: async () => [{ sessionId: 's1', projections: { values: { title: '论文' } } }] },
    ownerConfirmation: { status: async () => ({ available: false, reason: 'confirm-not-configured' }) },
  })
  const status = await service.status()
  assert.equal(status.channel, 'off')
  assert.equal(status.ownerConfirm.reason, 'confirm-not-configured')
  assert.equal(status.wechat.present, true)
  assert.equal(status.activity.d1[0].sessionTitle, '论文')
})

test('offered() does not remember "not offered" while signed out', async () => {
  let signedIn = false
  let calls = 0
  const service = viaProxy({
    remote: { enabled: false },
    channel: { channel: undefined, resolve: async () => 'off' },
    issuer: {
      remote: async () => {
        calls++
        if (!signedIn) throw Object.assign(new Error('school sign-in required'), { code: 'login-required' })
        return { relayUrl: 'https://relay.example/' }
      },
    },
  })
  assert.deepEqual(await service.offered(), { offered: false })
  signedIn = true
  assert.deepEqual(await service.offered(), { offered: true })
  assert.equal(calls, 2)
})

test('the service class uses no JS private members', () => {
  const source = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  const body = source.slice(source.indexOf('export default class TokenworksRemote'))
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    .replace(/`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '""')
  assert.doesNotMatch(body, /#[A-Za-z_$]/)
})
