import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { OidcAccountService } from '../src/host/index.js'
import { WebOidcBackend, sessionRef } from '../src/host/oidc.js'
import { normalizeEnterpriseProfile } from '../src/host/profile.js'
import { importSessionParameters, migrateToRuntimeParameters } from '../src/host/typert-schemas.js'

const raw = JSON.parse(await readFile(new URL('../examples/identity-only.example.json', import.meta.url), 'utf8'))
const profile = normalizeEnterpriseProfile(raw)
const session = {
  issuer: profile.oidc.issuer,
  clientId: profile.oidc.clientId,
  accessToken: 'synthetic-access-token',
  refreshToken: 'synthetic-refresh-token',
  expiresAt: Math.floor(Date.now() / 1000) + 3600,
  refreshAt: Math.floor(Date.now() / 1000) + 1800,
  scopes: ['openid'],
  identity: { sub: 'student-1' },
  capabilities: [],
}

function harness() {
  const secrets = new Map()
  const ctx = {
    credentials: {
      async resolve(ref) { return secrets.has(ref) ? { value: secrets.get(ref) } : undefined },
      async set(ref, value) { secrets.set(ref, value) },
      async unset(ref) { secrets.delete(ref) },
    },
    webServer: { host: '127.0.0.1', port: 3080, register() { return () => {} } },
    effect(install) { return install() },
    logger: { warn() {}, error() {} },
  }
  const backend = new WebOidcBackend(ctx, new Map([[profile.id, profile]]), {}, { fetch: async () => { throw Error('No network expected') } })
  return { backend, secrets }
}

function service(backend, desktopServices) {
  const instance = Object.create(OidcAccountService.prototype)
  instance.ctx = { get: name => name === 'desktopServices' ? desktopServices : undefined }
  instance.callBackend = (method, ...args) => backend[method](...args)
  return instance
}

test('exportSession returns the saved session and fails when signed out', async () => {
  const state = harness()
  await state.backend.saveSession(profile, session)
  assert.deepEqual(await state.backend.exportSession(profile.id), session)
  await state.backend.logout(profile.id)
  await assert.rejects(state.backend.exportSession(profile.id), error => error.code === 'oidc_login_required')
})

test('importSession stores a valid session and the backend load path reads it back', async () => {
  const state = harness()
  assert.deepEqual(await state.backend.importSession(profile.id, session), { ok: true })
  assert.deepEqual(await state.backend.loadSession(profile), session)
  assert.deepEqual(JSON.parse(state.secrets.get(sessionRef(profile))), session)
})

test('importSession rejects malformed token fields without writing credentials', async t => {
  const malformed = [
    null,
    [],
    { ...session, accessToken: '' },
    { ...session, accessToken: 7 },
    { ...session, refreshToken: 7 },
    { ...session, expiresAt: Infinity },
    { ...session, expiresAt: 'soon' },
    { ...session, refreshAt: NaN },
  ]
  for (const value of malformed) {
    await t.test(JSON.stringify(value), async () => {
      const state = harness()
      await assert.rejects(state.backend.importSession(profile.id, value), error => error.code === 'oidc_session_invalid')
      assert.equal(state.secrets.size, 0)
    })
  }
})

test('migration schemas keep token fields strict and pass other session fields through', () => {
  assert.deepEqual(importSessionParameters.parse({ profileID: profile.id, session }), { profileID: profile.id, session })
  assert.equal(importSessionParameters.safeParse({ profileID: profile.id, session: { ...session, refreshToken: null } }).success, false)
  assert.equal(importSessionParameters.safeParse({ profileID: profile.id, session, extra: true }).success, false)
  assert.deepEqual(migrateToRuntimeParameters.parse({ profileID: profile.id }), { profileID: profile.id })
})

test('Host Typert registers migration schemas without exposing methods on the renderer face', async () => {
  const { TYPERT } = await import('../src/host/typert.host.js')
  const { TYPERT_REMOTE } = await import('../src/host/typert.remote-client.js')
  const imported = TYPERT.invocations.find(item => item.method === 'importSession')
  const migrated = TYPERT.invocations.find(item => item.method === 'migrateToRuntime')
  assert.deepEqual(imported.parameters.map(parameter => parameter.codec.schema), [importSessionParameters.shape.profileID, importSessionParameters.shape.session])
  assert.deepEqual(migrated.parameters.map(parameter => parameter.codec.schema), [migrateToRuntimeParameters.shape.profileID])
  assert.deepEqual(imported.parameters.map(parameter => [parameter.name, parameter.wire]), [['profileID', 'profileID'], ['session', 'session']])
  assert.deepEqual(migrated.parameters.map(parameter => [parameter.name, parameter.wire]), [['profileID', 'profileID']])
  assert.equal(imported.result.schema.safeParse({ ok: true }).success, true)
  assert.equal(imported.result.schema.safeParse({ ok: true, accessToken: 'secret' }).success, false)
  assert.equal(migrated.result.schema.safeParse({ ok: false, outcome: 'desktop-unavailable' }).success, true)
  assert.equal(migrated.result.schema.safeParse({ ok: false, outcome: 'failed', accessToken: 'secret' }).success, false)
  assert.equal(TYPERT_REMOTE.descriptors.some(item => ['importSession', 'migrateToRuntime'].includes(item.method)), false)
})

test('migrateToRuntime posts the bundle and maps the connector outcome without returning tokens', async () => {
  const state = harness()
  await state.backend.saveSession(profile, session)
  const calls = []
  const desktopServices = {
    bridge: { baseURL: 'http://127.0.0.1:1' },
    async request(path, body, timeout) {
      calls.push({ path, body, timeout })
      return { ok: true, outcome: 'migrated' }
    },
  }
  const result = await service(state.backend, desktopServices).migrateToRuntime(profile.id)
  assert.deepEqual(result, { ok: true, outcome: 'migrated' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/v1/connector/migrate')
  assert.equal(calls[0].timeout, 600000)
  assert.deepEqual(calls[0].body, { kind: 'oidc', bundle: session })
  assert.equal(JSON.stringify(result).includes('synthetic-access-token'), false)
  assert.equal(JSON.stringify(result).includes('synthetic-refresh-token'), false)
})

test('migrateToRuntime maps unsuccessful, malformed and thrown connector results', async () => {
  const state = harness()
  await state.backend.saveSession(profile, session)
  for (const [response, expected] of [
    [{ ok: false, outcome: 'device-revoked' }, { ok: false, outcome: 'device-revoked' }],
    [{ ok: true }, { ok: true, outcome: 'unknown' }],
    [undefined, { ok: false, outcome: 'unknown' }],
  ]) {
    const desktopServices = { bridge: { baseURL: 'http://127.0.0.1:1' }, request: async () => response }
    assert.deepEqual(await service(state.backend, desktopServices).migrateToRuntime(profile.id), expected)
  }
  const failed = { bridge: { baseURL: 'http://127.0.0.1:1' }, request: async () => { throw Object.assign(Error('offline'), { code: 'connector-disconnected' }) } }
  assert.deepEqual(await service(state.backend, failed).migrateToRuntime(profile.id), { ok: false, outcome: 'connector-disconnected' })
})

test('migrateToRuntime reports desktop-unavailable and maps export failures', async () => {
  const state = harness()
  await state.backend.saveSession(profile, session)
  let requested = false
  const unavailable = { bridge: {}, request: async () => { requested = true } }
  assert.deepEqual(await service(state.backend, unavailable).migrateToRuntime(profile.id), { ok: false, outcome: 'desktop-unavailable' })
  assert.equal(requested, false)
  await state.backend.logout(profile.id)
  const result = await service(state.backend, { bridge: { baseURL: 'http://127.0.0.1:1' }, request: async () => ({ ok: true }) }).migrateToRuntime(profile.id)
  assert.deepEqual(result, { ok: false, outcome: 'oidc_login_required' })
  assert.equal(JSON.stringify(result).includes('token'), false)
})
