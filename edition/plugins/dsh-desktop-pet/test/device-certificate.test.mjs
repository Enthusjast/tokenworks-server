// 设备自签证书与私钥文件：证书要能被标准库解析、由设备私钥自签，公钥就是设备公钥；
// 私钥文件只在本人可读写时才读。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {X509Certificate, createPublicKey, generateKeyPairSync} from 'node:crypto'
import {chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {connect, createServer} from 'node:tls'
import {createSelfSignedCertificate, ensureDeviceKey} from '../lib/electron/device-certificate.mjs'
import {deviceIdOf, rawPublicKey} from '../lib/connector-protocol.mjs'

const DAY_MS = 86_400_000
const newKey = () => generateKeyPairSync('ec', {namedCurve: 'prime256v1'}).privateKey
const pemOf = key => key.export({type: 'pkcs8', format: 'pem'})

test('自签证书可被标准库解析，由设备私钥自签，公钥就是设备公钥', () => {
  const privateKey = newKey(), other = newKey()
  const now = new Date('2026-01-02T03:04:05Z')
  const pem = createSelfSignedCertificate(privateKey, {commonName: 'device-1', days: 30, now})
  assert.match(pem, /^-----BEGIN CERTIFICATE-----\n[\s\S]+-----END CERTIFICATE-----\n$/)
  const cert = new X509Certificate(pem)
  assert.equal(cert.subject, 'CN=device-1')
  assert.equal(cert.issuer, 'CN=device-1')
  assert.equal(cert.ca, false)
  assert.deepEqual(rawPublicKey(cert.publicKey), rawPublicKey(privateKey))
  assert.equal(cert.verify(cert.publicKey), true, '证书是自己签的')
  assert.equal(cert.verify(createPublicKey(other)), false, '别的钥匙签不了它')
  // 签名长度随 r、s 的最高位变化，证书总长随之落在不同的 base64 行数上：每一种长度都必须能解析、能验签。
  for (let index = 0; index < 40; index++) {
    const each = new X509Certificate(createSelfSignedCertificate(privateKey, {commonName: 'device-1'}))
    assert.equal(each.verify(each.publicKey), true)
    assert.equal(each.subject, 'CN=device-1')
  }
  assert.equal(new Date(cert.validFrom).toISOString(), now.toISOString())
  assert.equal(new Date(cert.validTo).toISOString(), new Date(now.getTime() + 30 * DAY_MS).toISOString())
  assert.ok(BigInt('0x' + cert.serialNumber) > 0n)
  assert.notEqual(new X509Certificate(createSelfSignedCertificate(privateKey, {commonName: 'device-1'})).serialNumber, cert.serialNumber)
})

test('CN 可以是中文，2050 年之后的有效期用 GeneralizedTime；CN 过长或为空一律拒绝', () => {
  const privateKey = newKey()
  const chinese = new X509Certificate(createSelfSignedCertificate(pemOf(privateKey), {commonName: '测试桌面'}))
  assert.equal(chinese.subject, 'CN=测试桌面')
  assert.deepEqual(rawPublicKey(chinese.publicKey), rawPublicKey(privateKey), 'PEM 形式的私钥也认')
  const farStart = new Date('2051-01-01T00:00:00Z')
  const far = new X509Certificate(createSelfSignedCertificate(privateKey, {commonName: 'far', now: farStart}))
  assert.equal(new Date(far.validFrom).toISOString(), farStart.toISOString())
  assert.equal(new Date(far.validTo).toISOString(), new Date(farStart.getTime() + 3650 * DAY_MS).toISOString())
  assert.equal(far.verify(far.publicKey), true)
  assert.throws(() => createSelfSignedCertificate(privateKey, {commonName: 'x'.repeat(65)}), RangeError)
  assert.throws(() => createSelfSignedCertificate(privateKey, {commonName: ''}), RangeError)
})

test('TLS 握手：服务端看到的对端证书公钥就是设备公钥', async t => {
  const serverKey = newKey(), deviceKey = newKey()
  const serverCert = createSelfSignedCertificate(serverKey, {commonName: 'localhost'})
  const deviceCert = createSelfSignedCertificate(deviceKey, {commonName: deviceIdOf(deviceKey)})
  let peer
  const accepted = []
  const server = createServer({
    cert: serverCert, key: pemOf(serverKey), requestCert: true, rejectUnauthorized: false,
  }, socket => {
    accepted.push(socket)
    peer = socket.getPeerCertificate()
    socket.end('pong')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  // end() 之后的服务端套接字不再占用事件循环，close() 的回调却要等它彻底关掉：这里显式销毁。
  t.after(async () => {
    for (const socket of accepted) socket.destroy()
    await new Promise(resolve => { server.close(resolve) })
  })
  const answer = await new Promise((resolve, reject) => {
    const socket = connect({host: '127.0.0.1', port: server.address().port, servername: 'localhost', ca: serverCert, cert: deviceCert, key: pemOf(deviceKey)})
    let data = ''
    socket.on('secureConnect', () => socket.write('ping'))
    socket.on('data', chunk => { data += chunk })
    socket.on('close', () => resolve(data))
    socket.on('error', reject)
  })
  assert.equal(answer, 'pong', '握手完成并且能收发数据')
  assert.ok(Buffer.isBuffer(peer.raw))
  assert.deepEqual(rawPublicKey(new X509Certificate(peer.raw).publicKey), rawPublicKey(deviceKey))
})

test('ensureDeviceKey 首次生成 0600 的 P-256 私钥，之后读回同一把', t => {
  const dir = mkdtempSync(join(tmpdir(), 'device-certificate-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const file = join(dir, 'nested', 'connector-device.pem')
  const first = ensureDeviceKey(file)
  assert.equal(first.privateKey.asymmetricKeyType, 'ec')
  assert.equal(first.privateKey.asymmetricKeyDetails.namedCurve, 'prime256v1')
  assert.equal(first.publicKeyRaw.length, 65)
  assert.equal(first.publicKeyRaw[0], 0x04)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  // 发行审计不收字面的 PEM 私钥头，所以只核对 PEM 块头；密钥类型与曲线在上面已核对。
  assert.match(readFileSync(file, 'utf8'), /^-----BEGIN [A-Z ]+-----\n/)

  const second = ensureDeviceKey(file)
  assert.deepEqual(second.publicKeyRaw, first.publicKeyRaw)
  assert.equal(pemOf(second.privateKey), pemOf(first.privateKey))
  const cert = new X509Certificate(createSelfSignedCertificate(second.privateKey, {commonName: 'device'}))
  assert.deepEqual(rawPublicKey(cert.publicKey), first.publicKeyRaw, '读回来的私钥签出的证书公钥不变')
})

test('ensureDeviceKey 拒绝权限过宽、曲线不对和读不出来的私钥文件', t => {
  const dir = mkdtempSync(join(tmpdir(), 'device-certificate-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const write = (name, content, mode) => {
    const file = join(dir, name)
    writeFileSync(file, content)
    chmodSync(file, mode)
    return file
  }
  const ec = pemOf(newKey())
  for (const mode of [0o644, 0o640, 0o604, 0o660]) assert.throws(() => ensureDeviceKey(write(`key-${mode.toString(8)}.pem`, ec, mode)), /权限过宽/u)
  assert.deepEqual(ensureDeviceKey(write('owner.pem', ec, 0o600)).publicKeyRaw, rawPublicKey(ec))
  const rsa = generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey
  assert.throws(() => ensureDeviceKey(write('rsa.pem', pemOf(rsa), 0o600)), /P-256/u)
  assert.throws(() => ensureDeviceKey(write('garbage.pem', 'not a key', 0o600)))
})
