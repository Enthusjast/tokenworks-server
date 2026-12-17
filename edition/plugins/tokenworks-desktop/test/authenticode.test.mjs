import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {verifyAuthenticodePublisher, windowsPublisher} from '../lib/authenticode.mjs'
import {chain, CODE_SIGNING, PUBLISHER, signedImage, unsignedImage} from './authenticode-fixture.mjs'

async function check(bytes, publisher) {
  const directory = mkdtempSync(join(tmpdir(), 'tokenworks-authenticode-'))
  try {
    const path = join(directory, 'installer.exe')
    writeFileSync(path, bytes)
    return await verifyAuthenticodePublisher(path, windowsPublisher(publisher))
  } finally { rmSync(directory, {recursive: true, force: true}) }
}

test('an installer signed by the publisher chains to the sealed root key', async () => {
  const keys = chain(), image = signedImage(unsignedImage(), keys)
  assert.deepEqual(await check(image, {...PUBLISHER, trustedKeys: [keys.rootKey]}), {...PUBLISHER, digest: 'sha256', keyUsage: 'code-signing'})
  // Pinning the issuing CA instead of the root works too.
  assert.equal((await check(image, {...PUBLISHER, trustedKeys: [keys.intermediateKey]})).organization, PUBLISHER.organization)
  // A payload larger than one read buffer is hashed the same way.
  const large = signedImage(unsignedImage(Buffer.alloc(3 * 1024 * 1024 + 5, 7)), keys)
  assert.equal((await check(large, {...PUBLISHER, trustedKeys: [keys.rootKey]})).digest, 'sha256')
})

test('changed bytes, appended bytes and a missing signature are rejected', async () => {
  const keys = chain(), publisher = {...PUBLISHER, trustedKeys: [keys.rootKey]}
  const image = signedImage(unsignedImage(), keys)
  const changed = Buffer.from(image); changed[0x210] ^= 1
  await assert.rejects(check(changed, publisher), {code: 'digest-mismatch'})
  await assert.rejects(check(Buffer.concat([image, Buffer.alloc(8)]), publisher), {code: 'not-signed'})
  await assert.rejects(check(unsignedImage(), publisher), {code: 'not-signed'})
  await assert.rejects(check(Buffer.from('not a program'), publisher), {code: 'not-signed'})
  // The checksum and the certificate-table entry are outside the digest by definition; everything else is inside.
  const checksum = Buffer.from(image); checksum.writeUInt32LE(0xdeadbeef, 0x98 + 64)
  assert.equal((await check(checksum, publisher)).digest, 'sha256')
})

test('a valid signature from anyone else is rejected', async () => {
  const keys = chain(), image = signedImage(unsignedImage(), keys)
  const stranger = chain()
  // Same publisher name, but a chain that does not reach the sealed key.
  await assert.rejects(check(signedImage(unsignedImage(), stranger), {...PUBLISHER, trustedKeys: [keys.rootKey]}), {code: 'untrusted-chain'})
  // The sealed CA issued it, but to another organisation.
  await assert.rejects(check(image, {...PUBLISHER, organization: '另一所大学', trustedKeys: [keys.rootKey]}), {code: 'wrong-publisher'})
  await assert.rejects(check(image, {...PUBLISHER, serialNumber: '00000000', trustedKeys: [keys.rootKey]}), {code: 'wrong-publisher'})
  const other = chain({organization: '另一所大学'})
  await assert.rejects(check(signedImage(unsignedImage(), other), {...PUBLISHER, trustedKeys: [other.rootKey]}), {code: 'wrong-publisher'})
})

test('the signing certificate must be meant for code signing when it states its uses', async () => {
  const sign = options => { const keys = chain(options); return {image: signedImage(unsignedImage(), keys), publisher: {...PUBLISHER, trustedKeys: [keys.rootKey]}} }
  // Same subject, same trusted chain, but issued for TLS or document signing only.
  for (const eku of [['1.3.6.1.5.5.7.3.1'], ['1.3.6.1.5.5.7.3.4', '1.3.6.1.5.5.7.3.36'], ['2.5.29.37.0'], []]) {
    const {image, publisher} = sign({eku})
    await assert.rejects(check(image, publisher), {code: 'wrong-key-usage'})
  }
  // Code signing among other uses is fine.
  const mixed = sign({eku: ['1.3.6.1.5.5.7.3.1', CODE_SIGNING]})
  assert.equal((await check(mixed.image, mixed.publisher)).organization, PUBLISHER.organization)
  // A certificate that declares no extended key usage is refused too (the school's DigiCert certificate carries code signing, checked 2026-12-12).
  const unrestricted = sign({eku: null})
  await assert.rejects(check(unrestricted.image, unrestricted.publisher), {code: 'wrong-key-usage'})
})

test('signed attributes cannot be altered and a signature from another key does not verify', async () => {
  const keys = chain(), publisher = {...PUBLISHER, trustedKeys: [keys.rootKey]}
  await assert.rejects(check(signedImage(unsignedImage(), keys, {tamperAttributes: true}), publisher), {code: 'invalid-signature'})
  await assert.rejects(check(signedImage(unsignedImage(), {...keys, leafKey: chain().leafKey}), publisher), {code: 'invalid-signature'})
  // Truncated or garbage PKCS#7 fails closed.
  const image = signedImage(unsignedImage(), keys), broken = Buffer.from(image)
  broken.fill(0xff, image.length - 200, image.length - 150)
  await assert.rejects(check(broken, publisher), error => ['malformed-signature', 'invalid-signature', 'digest-mismatch'].includes(error.code))
})

test('the publisher configuration is validated', () => {
  const keys = chain()
  assert.equal(windowsPublisher(undefined), undefined)
  assert.equal(windowsPublisher({...PUBLISHER, trustedKeys: [keys.rootKey]}).trustedKeys.length, 1)
  for (const bad of [null, {}, {...PUBLISHER, trustedKeys: []}, {...PUBLISHER, trustedKeys: ['AAAA']}, {...PUBLISHER, organization: ' x', trustedKeys: [keys.rootKey]}, {organization: 'x', trustedKeys: [keys.rootKey]}]) {
    assert.throws(() => windowsPublisher(bad), {code: 'invalid-publisher'})
  }
})
