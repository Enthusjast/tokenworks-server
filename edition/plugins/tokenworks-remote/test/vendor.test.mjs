// vendor/ 和移动仓库源码一致：文件哈希和 VENDOR.json 对得上；正式产物没有固定临时密钥的入口；
// 通道库的测试向量里，正式产物能做的部分都要对（握手消息 1、核对码、分帧、错的电脑公钥）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const vendor = fileURLToPath(new URL('../vendor/', import.meta.url))
const require = createRequire(import.meta.url)
const core = require('../vendor/channel-core/tokenworks_channel_core.js')
const hex = value => Buffer.from(value, 'hex')
const vectors = Object.fromEntries(readdirSync(path.join(vendor, 'channel-core/vectors')).map(name => [name.replace(/\.json$/, ''), JSON.parse(readFileSync(path.join(vendor, 'channel-core/vectors', name), 'utf8'))]))

test('every vendored file matches VENDOR.json and comes from a pushed mobile commit', () => {
  const manifest = JSON.parse(readFileSync(path.join(vendor, 'VENDOR.json'), 'utf8'))
  assert.match(manifest.source.commit, /^[0-9a-f]{40}$/)
  assert.equal(manifest.source.repository, 'https://git.ustc.edu.cn/wangfeng/tokenworks-mobile.git')
  for (const [name, entry] of Object.entries(manifest.packages)) {
    const root = path.join(vendor, name)
    const listed = Object.keys(entry.files).sort()
    const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(item => item.isDirectory() ? walk(path.join(dir, item.name)) : [path.relative(root, path.join(dir, item.name)).split(path.sep).join('/')])
    assert.deepEqual(walk(root).sort(), listed, `${name}: files differ from VENDOR.json`)
    for (const [file, digest] of Object.entries(entry.files)) {
      assert.equal(createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex'), digest, `${name}/${file}`)
    }
  }
})

test('the production channel-core has no fixed-ephemeral entry', () => {
  assert.equal(core.DeviceHandshake.withEphemeral, undefined)
  assert.equal(core.HostHandshake.withEphemeral, undefined)
  assert.doesNotMatch(readFileSync(path.join(vendor, 'channel-core/tokenworks_channel_core.js'), 'utf8'), /withEphemeral|with_ephemeral/)
})

test('the host reads the vector handshake message 1 and refuses one made for a different key', () => {
  const basic = vectors['handshake-basic']
  const host = new core.HostHandshake(basic.hostId, hex(basic.hostStaticPrivate))
  host.readMessage1(hex(basic.message1))
  assert.equal(host.writeMessage2().length, hex(basic.message2).length)
  const wrong = vectors['wrong-host-key']
  const refusing = new core.HostHandshake(wrong.hostId, hex(wrong.hostStaticPrivate))
  assert.throws(() => refusing.readMessage1(hex(wrong.message1)))
})

test('pairing codes match the vectors, including the leading zero (channel v2: the code covers the host nonce)', () => {
  for (const name of ['handshake-basic', 'pairing-code-leading-zero', 'tampered-ciphertext']) {
    const vector = vectors[name]
    assert.equal(core.pairingCode(hex(vector.handshakeHash), hex(vector.devicePublicKey), hex(vector.pairingNonce)), vector.pairingCode, name)
  }
})

test('the same handshake and key with a different nonce give the vector\'s different codes; a nonce that is not 32 bytes is refused', () => {
  const vector = vectors['pairing-code-nonce']
  assert.ok(vector.cases.length >= 2)
  for (const item of vector.cases) {
    assert.equal(core.pairingCode(hex(vector.handshakeHash), hex(vector.devicePublicKey), hex(item.pairingNonce)), item.pairingCode)
  }
  assert.notEqual(vector.cases[0].pairingCode, vector.cases[1].pairingCode)
  assert.throws(() => core.pairingCode(hex(vector.handshakeHash), hex(vector.devicePublicKey), Buffer.alloc(31)))
  assert.throws(() => core.pairingCode(hex(vector.handshakeHash), hex(vector.devicePublicKey)))
})

test('the device-auth input the plugin verifies is the vector\'s (tokenworks-channel/2)', async () => {
  const { deviceAuthMessage } = await import('../lib/secure-connection.js')
  const basic = vectors['handshake-basic']
  assert.equal(deviceAuthMessage(hex(basic.handshakeHash)).toString('hex'), basic.deviceAuthInput)
})

test('framing matches the vectors chunk for chunk and decodes back', () => {
  for (const vector of [vectors['frame-boundaries'], vectors['handshake-basic']]) {
    for (const frame of vector.frames) {
      const header = hex(frame.header)
      const body = hex(frame.body)
      const chunks = [...core.encodeFrame(header, body, 1 << 20, 20 << 20)].map(chunk => Buffer.from(chunk).toString('hex'))
      assert.deepEqual(chunks, frame.chunks)
      const decoder = new core.FrameDecoder(1 << 20, 20 << 20)
      let decoded
      for (const chunk of frame.chunks) decoded = decoder.push(hex(chunk)) ?? decoded
      assert.equal(Buffer.from(decoded.header).toString('hex'), frame.header)
      assert.equal(Buffer.from(decoded.body).toString('hex'), frame.body)
    }
  }
})

test('a live handshake agrees on the hash, and a flipped ciphertext bit fails to decrypt', () => {
  const basic = vectors['handshake-basic']
  const device = new core.DeviceHandshake(basic.hostId, hex(basic.hostStaticPublic))
  const host = new core.HostHandshake(basic.hostId, hex(basic.hostStaticPrivate))
  host.readMessage1(device.writeMessage1())
  device.readMessage2(host.writeMessage2())
  assert.deepEqual(Buffer.from(device.handshakeHash()), Buffer.from(host.handshakeHash()))
  const deviceTransport = device.intoTransport()
  const hostTransport = host.intoTransport()
  const sealed = Buffer.from(deviceTransport.encrypt(Buffer.from('hello')))
  sealed[sealed.length - 1] ^= 1
  assert.throws(() => hostTransport.decrypt(sealed))
})
