import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfiguration, verifyConfiguration } from '../lib/configuration.js'
import { contentUpdateSource, digest } from '../lib/content-update-protocol.mjs'

const environment = { version: '0.2.107', dshVersion: '0.2.2-alpha.3', capabilities: ['package:@eduwork/dsh-oidc'] }
function fixture(revision = 1) {
  const keys = generateKeyPairSync('ed25519')
  const publisher = { contentUpdates: {
    publisher: 'test-campus', baseURL: 'https://campus.example/content',
    publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }), configuration: true,
  } }
  const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, configuration: { organizations: [{ id: 'campus' }] } }))
  const manifest = { schemaVersion: 1, publisher: 'test-campus', channel: 'stable', revision,
    requires: { minClient: '0.2.0', capabilities: ['package:@eduwork/dsh-oidc'] }, components: { configuration: revision },
    bundle: { url: 'https://campus.example/content/bundle.json', bytes: bytes.length, sha256: digest(bytes) },
  }
  const envelope = value => {
    const payload = Buffer.from(JSON.stringify(value))
    return { schemaVersion: 1, payload: payload.toString('base64url'), signature: sign(null, payload, keys.privateKey).toString('base64url') }
  }
  const document = { manifest: envelope(manifest), bundle: bytes.toString('base64') }
  const source = contentUpdateSource(publisher.contentUpdates)
  return { publisher, source, document, manifest, envelope, bytes }
}

test('signed configuration rejects tampering, wrong channels, incompatible runtimes and foreign bundle URLs', () => {
  const f = fixture()
  assert.equal(verifyConfiguration(f.document, f.source, environment).configuration.organizations[0].id, 'campus')
  assert.throws(() => verifyConfiguration({ ...f.document, bundle: Buffer.from('{}').toString('base64') }, f.source, environment), /摘要/)
  assert.throws(() => verifyConfiguration({ ...f.document, manifest: { ...f.document.manifest, signature: Buffer.alloc(64).toString('base64url') } }, f.source, environment), /签名/)
  for (const changed of [
    { ...f.manifest, channel: 'development' },
    { ...f.manifest, requires: { ...f.manifest.requires, dsh: '0.2.1' } },
    { ...f.manifest, requires: { ...f.manifest.requires, capabilities: ['not-installed'] } },
    { ...f.manifest, bundle: { ...f.manifest.bundle, url: 'https://elsewhere.example/bundle.json' } },
  ]) assert.throws(() => verifyConfiguration({ ...f.document, manifest: f.envelope(changed) }, f.source, environment))
})

test('startup persists signed bytes, revalidates offline cache and rejects rollback without replacing it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenworks-config-'))
  const file = join(directory, 'signed.json')
  const f = fixture(2)
  const fetchImpl = async url => new Response(url.endsWith('latest.json') ? JSON.stringify(f.document.manifest) : f.bytes)
  const options = { publisher: f.publisher, file, environment, fetchImpl }
  try {
    await loadConfiguration(options)
    const saved = await readFile(file, 'utf8')
    assert.deepEqual(JSON.parse(saved), f.document)
    let offline = false
    await loadConfiguration({ ...options, fetchImpl: async () => { throw Error('offline') }, onOffline: () => { offline = true } })
    assert.equal(offline, true)
    await assert.rejects(loadConfiguration({ ...options, fetchImpl: async () => new Response(JSON.stringify(f.envelope({ ...f.manifest, revision: 1 }))) }), /回退/)
    assert.equal(await readFile(file, 'utf8'), saved)
    await writeFile(file, JSON.stringify({ ...f.document, bundle: 'e30=' }))
    await assert.rejects(loadConfiguration(options), /本机签名配置校验失败/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
