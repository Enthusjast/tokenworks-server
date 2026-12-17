import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {CONTENT_VALID_DAYS, createContentUpdate, signingKey} from '../release/sign-content.mjs'
import {contentUpdateSource, manifestExpired, verifiedManifest} from '../../edition/shared/content-update-protocol.mjs'

async function workspace(t, configuration, revision = 5) {
  const dir = await mkdtemp(join(tmpdir(), 'sign-content-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  // The EduWork core is only asked to check the organization schema; a stub records the calls.
  await mkdir(join(dir, 'core/dsh-host'), {recursive: true})
  await writeFile(join(dir, 'core/dsh-host/user-config.mjs'), 'export const calls = []\nexport function loadUserConfig(path, options) { calls.push(options ? "overlay" : "config") }\n')
  const keys = generateKeyPairSync('ed25519')
  const contentUpdates = {publisher: 'ustc-tokenworks', baseURL: 'https://id.ustc.edu.cn/doc/claude/tokenworks-content/v2',
    publicKey: keys.publicKey.export({type: 'spki', format: 'pem'}), configuration: true, skills: false}
  await writeFile(join(dir, 'publisher.json'), JSON.stringify({schemaVersion: 1, contentUpdates}))
  await writeFile(join(dir, 'configuration.json'), JSON.stringify(configuration))
  await writeFile(join(dir, 'plan.json'), JSON.stringify({channel: 'stable', revision, requires: {minClient: '0.2.0', capabilities: []},
    configuration: {revision: 4, path: 'configuration.json'}}))
  await writeFile(join(dir, 'key.pem'), keys.privateKey.export({type: 'pkcs8', format: 'pem'}))
  const run = (key = {keyFile: join(dir, 'key.pem')}) => createContentUpdate({core: join(dir, 'core'), config: join(dir, 'publisher.json'), planFile: join(dir, 'plan.json'),
    ...key, output: join(dir, 'out'), now: new Date('2026-11-27T00:00:00Z')})
  return {dir, run, keys, source: contentUpdateSource(contentUpdates)}
}
const organization = issuer => ({organizations: [{id: 'ustc', oidc: {issuer, clientId: 'x'}, allowInsecureDevelopment: false}]})

test('signed content carries an expiry the client checks and stays on school hosts', async t => {
  const w = await workspace(t, organization('https://id.ustc.edu.cn/oidc'))
  const manifest = await w.run()
  assert.equal(manifest.expiresAt, new Date(Date.parse('2026-11-27T00:00:00Z') + CONTENT_VALID_DAYS * 864e5).toISOString().replace('.000Z', 'Z'))
  const envelope = JSON.parse(await readFile(join(w.dir, 'out/stable/latest.json'), 'utf8'))
  const verified = verifiedManifest(envelope, w.source, 'stable')
  assert.equal(verified.revision, 5)
  assert.equal(CONTENT_VALID_DAYS, 365)
  assert.equal(manifestExpired(verified, Date.parse('2027-11-26T00:00:00Z')), false)
  assert.equal(manifestExpired(verified, Date.parse('2027-11-28T00:00:00Z')), true)
  const offline = JSON.parse(await readFile(join(w.dir, 'out/content-5-offline.json'), 'utf8'))
  assert.deepEqual(offline.manifest, envelope)
})

test('signing refuses foreign or insecure addresses and reused revisions', async t => {
  await assert.rejects((await workspace(t, organization('https://id.example.com/oidc'))).run(), /学校域名/)
  await assert.rejects((await workspace(t, {organizations: [{id: 'ustc', allowInsecureDevelopment: true}]})).run(), /不安全/)
  await assert.rejects((await workspace(t, organization('https://id.ustc.edu.cn/oidc'), 4)).run(), /修订号/)
})

test('the key can come from the keychain as one line of base64 PKCS#8 DER', async t => {
  const w = await workspace(t, organization('https://id.ustc.edu.cn/oidc'))
  // What `security find-generic-password -w` prints, newline included.
  const keychainValue = Buffer.from(w.keys.privateKey.export({type: 'pkcs8', format: 'der'}).toString('base64') + '\n')
  await w.run({keyData: keychainValue})
  const envelope = JSON.parse(await readFile(join(w.dir, 'out/stable/latest.json'), 'utf8'))
  assert.equal(verifiedManifest(envelope, w.source, 'stable').revision, 5)
  assert.throws(() => signingKey(Buffer.from('\n')), /为空/)
})
