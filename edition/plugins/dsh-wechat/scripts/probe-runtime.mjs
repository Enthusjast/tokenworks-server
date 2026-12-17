// Native command/service contract probe; no QR login, network or model requests.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { WeChatDSHBridge } from '../lib/bridge/bridge.js'
import { apply } from '../lib/index.js'

const runtime = process.argv[2]
if (!runtime) throw new Error('Usage: node scripts/probe-runtime.mjs <pinned-runtime-directory>')
const require = createRequire(join(resolve(runtime), 'package.json'))
const load = name => import(pathToFileURL(require.resolve(name)).href)
const [{ Context }, { default: SessionStore }, { default: Commands }] = await Promise.all([
  load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-session'), load('@deepseek-ai/dsh-commands'),
])
const storageDir = await mkdtemp(join(tmpdir(), 'eduwork-wechat-native-'))
const originalStart = WeChatDSHBridge.prototype.start
let bridge
WeChatDSHBridge.prototype.start = async function () { bridge = this }
const ctx = new Context()
try {
  await ctx.plugin(SessionStore)
  await ctx.plugin(Commands)
  await ctx.plugin(inner => apply(inner, { storageDir }))
  const session = ctx.sessions.create('session-wechat-probe', { meta: { cwd: '/synthetic/workspace' } })
  const agent = { id: session.id, session }
  assert.ok(ctx.commands.list(agent).some(row => row.name === 'wechat'))
  const result = await ctx.commands.execute(agent, '/wechat', [], new AbortController().signal)
  assert.equal(result.result.kind, 'error')
  assert.match(result.result.text, /扫码连接/)
  assert.deepEqual(session.snapshotEvents().filter(e => e.type.startsWith('command/')).map(e => e.type), ['command/run', 'command/done'])
  // Synthetic iLink state tests the native success path without sending externally.
  bridge.token = { token: 'synthetic', baseUrl: 'https://example.invalid', accountId: 'probe-bot', userId: 'probe-peer' }
  bridge.peerUserId = 'probe-peer'
  bridge.state.ensureUser('probe-peer', '/synthetic/previous')
  bridge.state.update('probe-peer', { sessionId: 'session-previous' })
  bridge.ops.readSessionTitle = async () => 'Native probe'
  bridge.sendReply = async () => {}
  const bound = await ctx.commands.execute(agent, '/wechat', [], new AbortController().signal)
  assert.equal(bound.result.kind, 'success')
  assert.match(bound.result.text, /session-previous 已切换到当前会话/)
  assert.equal(bridge.state.getUser('probe-peer').sessionId, session.id)
  assert.equal(bridge.state.getUser('probe-peer').cwd, session.header.cwd)
  console.log(JSON.stringify({ nativeCommandRegistered: true, nativeCommandExecuted: true, sessionLifecycleRecorded: true, syntheticWechatBinding: true, realWechatLogin: false }))
} finally {
  await ctx.fiber.dispose()
  WeChatDSHBridge.prototype.start = originalStart
  await rm(storageDir, { recursive: true, force: true })
}
