// 电脑私钥只以包装后的形式落盘（pairing.md §2、MOBILE-BRIDGE.md §9.2）；系统凭据存储不可用时不读也不写。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DeviceStore, HostIdentity, IdentityUnreadable, SecretStoreUnavailable } from '../lib/store.js'
import { DesktopSecretBox } from '../lib/secret-box.js'

function fakeServices({ available = true } = {}) {
  const sealed = new Map()
  return {
    calls: 0,
    async secureStorageStatus() { return { available, backend: 'test' } },
    async secureStorageEncrypt(data) { this.calls += 1; const id = `box${sealed.size}`; sealed.set(id, data); return Buffer.from(id).toString('base64') },
    async secureStorageDecrypt(data) { this.calls += 1; return sealed.get(Buffer.from(data, 'base64').toString()) },
  }
}

test('the identity round-trips through the secret box and the file holds no raw key', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-store-'))
  const services = fakeServices()
  const box = new DesktopSecretBox(() => services)
  const identity = HostIdentity.generate()
  identity.account = 'ustc:alice'
  await identity.save(directory, box)
  const file = path.join(directory, 'identity.json')
  const text = readFileSync(file, 'utf8')
  const raw = identity.channelPrivateKeyBytes()
  assert.ok(!text.includes(raw.toString('base64')) && !text.includes(raw.toString('base64url')) && !text.includes(raw.toString('hex')))
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const loaded = await HostIdentity.load(directory, box)
  assert.equal(loaded.hostId, identity.hostId)
  assert.equal(loaded.account, 'ustc:alice')
  assert.deepEqual(loaded.channelPrivateKeyBytes(), raw)
})

test('without the desktop services plugin or a system store nothing is read or written', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-store-'))
  assert.deepEqual(await new DesktopSecretBox(() => undefined).status(), { available: false, reason: 'desktop-services-missing' })
  const off = fakeServices({ available: false })
  const box = new DesktopSecretBox(() => off)
  assert.equal((await box.status()).reason, 'secret-store-unavailable')
  await assert.rejects(HostIdentity.generate().save(directory, box), SecretStoreUnavailable)
  assert.equal(off.calls, 0)
  await HostIdentity.generate().save(directory, new DesktopSecretBox(() => fakeServices()))
  await assert.rejects(HostIdentity.load(directory, box), SecretStoreUnavailable)
})

test('device removals are on disk before they return', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-store-'))
  const devices = await new DeviceStore(directory).load()
  await devices.put({ deviceId: 'a', key: 'k', name: '手机' })
  await devices.put({ deviceId: 'b', key: 'k', name: '平板' })
  assert.equal(await devices.remove('a'), true)
  const reloaded = await new DeviceStore(directory).load()
  assert.deepEqual(reloaded.list().map(device => device.deviceId), ['b'])
})

// 2026-11-27 真机联调：开发包重启时桌面服务比插件晚就绪，插件把读不出身份当成文件坏了，删了身份、清了已信任的手机。
test('an identity that cannot be unwrapped right now is kept, not replaced (keychain locked, prompt denied, services late)', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-store-'))
  const services = fakeServices()
  const box = new DesktopSecretBox(() => services)
  const identity = HostIdentity.generate()
  await identity.save(directory, box)
  const before = readFileSync(path.join(directory, 'identity.json'), 'utf8')
  services.secureStorageDecrypt = async () => { throw new Error('User canceled the keychain prompt') }
  await assert.rejects(HostIdentity.load(directory, box), error => error instanceof IdentityUnreadable, 'reported as unreadable; only the user may reset it')
  assert.equal(readFileSync(path.join(directory, 'identity.json'), 'utf8'), before, 'the identity file is untouched')
  writeFileSync(path.join(directory, 'identity.json'), '{ not json')
  await assert.rejects(HostIdentity.load(directory, box), error => error instanceof IdentityUnreadable, 'a damaged file is unreadable too, never silently replaced')
  assert.equal(await HostIdentity.recordedHostId(directory), undefined)
})

test('development fallback: a keychain identity waits for the desktop services instead of switching to the temporary key', async () => {
  const { EphemeralSecretBox, FallbackSecretBox } = await import('../lib/secret-box.js')
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-store-'))
  const services = fakeServices()
  let ready = true
  const box = new FallbackSecretBox(new DesktopSecretBox(() => ready ? services : undefined), new EphemeralSecretBox())
  const identity = HostIdentity.generate()
  await identity.save(directory, box)
  ready = false // 下次启动时桌面服务还没起来
  const restarted = new FallbackSecretBox(new DesktopSecretBox(() => ready ? services : undefined), new EphemeralSecretBox())
  await assert.rejects(HostIdentity.load(directory, restarted), error => error instanceof SecretStoreUnavailable)
  ready = true // 桌面服务起来了
  assert.equal((await HostIdentity.load(directory, restarted)).hostId, identity.hostId, 'the same identity once the services are ready')

  // 没有桌面外壳的开发 Host：临时密钥包的身份随进程作废，允许重来。
  const headless = new FallbackSecretBox(new DesktopSecretBox(() => undefined), new EphemeralSecretBox())
  const temporary = HostIdentity.generate()
  await temporary.save(directory, headless)
  assert.equal((await HostIdentity.load(directory, headless)).hostId, temporary.hostId)
  const nextProcess = new FallbackSecretBox(new DesktopSecretBox(() => undefined), new EphemeralSecretBox())
  await assert.rejects(HostIdentity.load(directory, nextProcess), { code: 'identity-expired' })
})

test('delay removes its abort listener once the timer resolves', async () => {
  const { delay } = await import('../lib/util.js')
  let added = 0
  let removed = 0
  const signal = {
    aborted: false,
    addEventListener(type, fn) { if (type === 'abort' && typeof fn === 'function') added++ },
    removeEventListener(type, fn) { if (type === 'abort' && typeof fn === 'function') removed++ },
  }
  const hold = setTimeout(() => {}, 5_000)
  try { await delay(1, signal) } finally { clearTimeout(hold) }
  assert.equal(added, 1)
  assert.equal(removed, 1)
})

test('SessionHub removes closed SessionView from its active map', async () => {
  const { SessionHub } = await import('../lib/dsh/sessions.js')
  const dsh = {
    follow(_sessionId, signal) {
      return {
        [Symbol.asyncIterator]() {
          let first = true
          return {
            async next() {
              if (first) { first = false; return { value: { type: 'snapshot', cursor: 0 }, done: false } }
              await new Promise(resolve => {
                if (signal.aborted) resolve()
                else signal.addEventListener('abort', resolve, { once: true })
              })
              return { value: undefined, done: true }
            },
          }
        },
      }
    },
    async readLog() { return [] },
  }
  const hub = new SessionHub({ dsh })
  const view = await hub.view('s-close-cleanup')
  assert.equal(hub.existingView('s-close-cleanup'), view)
  view.close()
  assert.equal(hub.existingView('s-close-cleanup'), undefined)
})

test('CompanionHost caps cached attachments and releases consumed buffers after prompt', async () => {
  const { CompanionHost } = await import('../lib/companion-host.js')
  const { RequestLedger } = await import('../lib/records.js')
  const hub = {
    summaryListeners: new Set(),
    index: () => ({ recordRequest() {} }),
    existingView: () => undefined,
  }
  const host = new CompanionHost({
    dsh: {
      list: async () => [{ sessionId: 's1', projections: { values: { permissionPreset: 'workspace-write' } } }],
      prompt: async () => undefined,
      approvalPolicy: async () => 'ask',
      sandboxMode: async () => 'workspace-write',
      modelCatalog: async () => undefined,
      workspaces: () => [],
    },
    hub,
    broker: { pendingApprovals: () => [], pendingQuestions: () => [] },
    ledger: new RequestLedger(),
    audit: { write: async () => undefined },
    hostName: () => 'host',
    productVersion: () => '0.3.2',
    openWorkspaces: () => [],
  })
  const session = { deviceId: 'dev-1' }
  const ids = []
  for (let i = 0; i < 20; i++) {
    const body = Buffer.alloc(1024, i)
    const { result } = await host.execute('attachments.put', { requestId: `put-${i}`, name: `p${i}.png`, mediaType: 'image/png', size: body.length }, body, session)
    ids.push(result.attachmentId)
  }
  assert.ok(host.attachments.size <= 16, `expected <= 16 cached attachments, got ${host.attachments.size}`)
  const keptId = ids.at(-1)
  assert.ok(host.attachments.has(keptId))
  await host.execute('sessions.prompt', {
    requestId: 'prompt-1',
    sessionId: 's1',
    mode: 'queue',
    parts: [{ type: 'image', attachmentId: keptId }],
  }, new Uint8Array(), session)
  assert.equal(host.attachments.has(keptId), false, 'consumed attachment buffer must be released after prompt')
  host.clearAttachments()
  assert.equal(host.attachments.size, 0)
})
