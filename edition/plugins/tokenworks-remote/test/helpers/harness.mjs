// 端到端测试的装置：tokenworks-mobile 检出里编好的中继和开发签发方（只在本机回环地址上），
// 本插件真正的 RemoteService / CompanionHost / SessionHub / ApprovalBroker，加上假 DSH。
// 环境变量 TOKENWORKS_MOBILE 指向移动仓库检出；没有时测试跳过。
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ChannelControl, WechatSwitch } from '../../lib/channel.js'
import { CompanionHost } from '../../lib/companion-host.js'
import { ApprovalBroker } from '../../lib/dsh/approvals.js'
import { SessionHub } from '../../lib/dsh/sessions.js'
import { Issuer } from '../../lib/issuer.js'
import { AuditLog, RequestLedger } from '../../lib/records.js'
import { RemoteService } from '../../lib/remote.js'
import { EphemeralSecretBox } from '../../lib/secret-box.js'
import { FakeDsh } from './fake-dsh.mjs'
import { FakePluginManager } from './fake-plugin-manager.mjs'
import { Phone } from './phone.mjs'

export const MOBILE = process.env.TOKENWORKS_MOBILE

/** 这份中继认不认「电脑用自己的凭据注销自己」（relay.md §4.1，2026-11-28 新增）。 */
export function relaySupportsHostLimitReason() {
  try { return readFileSync(path.join(MOBILE, 'server/relay/dist/relay.js'), 'utf8').includes("reason: 'host-limit'") } catch { return false }
}

export function relaySupportsUnregister() {
  try { return readFileSync(path.join(MOBILE, 'server/relay/dist/relay.js'), 'utf8').includes('v1/host/unregister') } catch { return false }
}

async function freePort() {
  const server = createServer()
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

export async function startHarness({ stepMs = 40, maxHostsPerAccount } = {}) {
  const relayModule = await import(pathToFileURL(path.join(MOBILE, 'server/relay/dist/index.js')).href)
  const port = await freePort()
  const relayUrl = `http://127.0.0.1:${port}/`
  const issuer = await relayModule.DevelopmentTicketIssuer.create()
  const sub = 'ustc:e2e-account'
  const relay = new relayModule.Relay({ url: relayUrl, tickets: new relayModule.TicketVerifier({ audience: relayUrl, development: issuer }), store: new relayModule.RelayStore(), ...(maxHostsPerAccount ? { maxHostsPerAccount } : {}) })
  await relay.listen(port, '127.0.0.1')
  const devIssuer = await relayModule.startDevelopmentIssuerServer({ issuer, relayUrl, sub, port: 0 })
  const dataDirectory = mkdtempSync(path.join(tmpdir(), 'tw-remote-e2e-'))
  const dsh = new FakeDsh({ stepMs })
  const logs = []
  const log = (level, message) => logs.push(`${level}: ${message}`)
  const hub = new SessionHub({ dsh, indexDirectory: path.join(dataDirectory, 'index'), log })
  const audit = new AuditLog(dataDirectory)
  let remote
  const broker = new ApprovalBroker({
    hub, enabled: () => remote?.enabled === true, log,
    onChange: change => { void companion.brokerChanged(change); if (change.type.endsWith('.add')) remote.attention(change.record.id) },
    answerLate: async () => {},
  })
  const companion = new CompanionHost({
    dsh, hub, broker, audit, ledger: new RequestLedger(dataDirectory), log,
    hostName: () => remote.hostName, productVersion: () => '0.2.206-test', openWorkspaces: () => remote.state.value.openWorkspaces ?? [],
    onPhoneTurn: (sessionId, deviceId) => remote.phoneTurn(sessionId, deviceId),
  })
  let channel
  // 签发方可以换：测试换账号时换成另一个账号的开发签发方；override 用来模拟签发方的异常回答。
  const issuers = { current: new Issuer({ bootstrapUrl: devIssuer.bootstrapUrl, development: true }), override: {}, extra: [] }
  const issuerProxy = new Proxy({}, {
    get: (_, key) => {
      if (issuers.override[key]) return issuers.override[key]
      const value = issuers.current[key]
      return typeof value === 'function' ? value.bind(issuers.current) : value
    },
  })
  const secretBox = new EphemeralSecretBox()
  const makeRemote = () => new RemoteService({
    dataDirectory, secretBox, companion, audit, productVersion: '0.2.206-test', log,
    issuer: issuerProxy,
    mayConnect: () => channel.mayConnect(),
  })
  remote = makeRemote()
  // 远程控制方式（§16）：和插件里一样经 ChannelControl 切到手机 App，微信由假插件管理代表。
  const pluginManager = new FakePluginManager()
  channel = new ChannelControl({ state: remote.state, remote, wechat: new WechatSwitch(() => pluginManager), offered: async () => true, dshHome: dataDirectory, log })
  dsh.onApproval((req, next) => broker.onApproval(req, next))
  dsh.onQuestion((req, next) => broker.onQuestion(req, next))
  // 和 lib/index.js 一样：一轮开始、结束，会话被删时清掉两个表（审计 S-6）。
  dsh.onSessionEvents((kind, sessionId, running) => {
    companion.sessionEvent(kind, sessionId)
    if (kind === 'removed') remote.sessionRemoved(sessionId)
    if (kind === 'status' && running === true) remote.turnStarted(sessionId)
    if (kind === 'status' && running === false) remote.turnEnded(sessionId)
  })
  await remote.load()
  await channel.set('app')
  const issuerBase = devIssuer.bootstrapUrl.replace(/bootstrap$/, '')
  const harness = {
    relay, relayUrl, issuerBase, dsh, remote, companion, broker, logs, dataDirectory, wakes: [], channel, pluginManager, issuers,
    /** 模拟桌面重启：关掉插件服务，在同一个数据目录上新建一个（进程内的临时密钥保留，身份能读回）。 */
    async restartRemote({ load = true } = {}) {
      await remote.shutdown()
      remote = makeRemote()
      harness.remote = remote
      if (load) await remote.load()
      return remote
    },
    /** 同一账号下的另一台电脑（自己的数据目录，不接 DSH），用来测名额。 */
    async otherComputer() {
      const other = new RemoteService({
        dataDirectory: mkdtempSync(path.join(tmpdir(), 'tw-remote-e2e-other-')), secretBox: new EphemeralSecretBox(),
        companion: { hub: { closeAll() {} } }, audit: new AuditLog(mkdtempSync(path.join(tmpdir(), 'tw-remote-e2e-audit-'))),
        productVersion: '0.2.206-test', log, issuer: issuerProxy,
      })
      await other.state.load()
      await other.devices.load()
      issuers.others = [...(issuers.others ?? []), other]
      return other
    },
    /** 换成另一个账号的开发签发方（同一把签名密钥、同一个中继）。 */
    async switchAccount(otherSub) {
      const other = await relayModule.startDevelopmentIssuerServer({ issuer, relayUrl, sub: otherSub, port: 0 })
      issuers.extra.push(other)
      issuers.current = new Issuer({ bootstrapUrl: other.bootstrapUrl, development: true })
      return other.bootstrapUrl.replace(/bootstrap$/, '')
    },
    async waitOnline() {
      const deadline = Date.now() + 10_000
      while (remote.status.state !== 'online') {
        if (Date.now() > deadline) throw new Error(`remote did not come online: ${JSON.stringify(remote.status)} ${logs.join('\n')}`)
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    },
    /** 新手机接入并由「机主」点信任。 */
    async trustedPhone(name = '手机') {
      const phone = new Phone({ relayUrl, issuerBase, name })
      const [host] = await phone.hosts()
      phone.host = host
      const first = await phone.connect(host, { enroll: true })
      if (first.t !== 'enroll-pending') throw new Error(`expected enroll-pending, got ${JSON.stringify(first)}`)
      await waitFor(() => remote.enrollmentRequest())
      remote.decideEnrollment(phone.identity.deviceId, true)
      const ready = await phone.channelFrame()
      if (ready.t !== 'ready') throw new Error(`expected ready, got ${JSON.stringify(ready)}`)
      const hello = await phone.hello()
      if (!hello.ok) throw new Error('hello failed')
      return phone
    },
    async reconnect(phone) {
      const again = new Phone({ relayUrl, issuerBase, identity: phone.identity, name: phone.name })
      again.host = phone.host
      const frame = await again.connect(phone.host)
      if (frame.t !== 'ready') throw new Error(`reconnect: ${JSON.stringify(frame)}`)
      await again.hello()
      return again
    },
    async close() {
      await remote.shutdown()
      for (const other of issuers.others ?? []) await other.shutdown()
      hub.closeAll()
      await devIssuer.close()
      for (const other of issuers.extra) await other.close()
      await relay.close()
    },
  }
  await harness.waitOnline()
  return harness
}

export async function waitFor(predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}
