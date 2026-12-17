import {createHash, generateKeyPairSync, sign} from 'node:crypto'

// Synthetic keys and certificates only: a minimal DER writer builds a two-level chain and an
// Authenticode-signed PE so the checks run without OpenSSL or a real code-signing certificate.
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)))
  const length = body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff]
  return Buffer.concat([Buffer.from([tag, ...length]), body])
}
const seq = (...parts) => tlv(0x30, ...parts), set = (...parts) => tlv(0x31, ...parts)
const oid = text => {
  const [first, second, ...rest] = text.split('.').map(Number)
  const out = [first * 40 + second]
  for (let value of rest) { const stack = [value & 0x7f]; while ((value = Math.floor(value / 128)) > 0) stack.unshift((value & 0x7f) | 0x80); out.push(...stack) }
  return tlv(0x06, Buffer.from(out))
}
const integer = value => tlv(0x02, Buffer.from(value))
const utf8 = text => tlv(0x0c, Buffer.from(text, 'utf8'))
const octets = value => tlv(0x04, value)
const bits = value => tlv(0x03, Buffer.from([0]), value)
const name = pairs => seq(...pairs.map(([type, value]) => set(seq(oid(type), utf8(value)))))
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'))
const SHA256 = seq(oid('2.16.840.1.101.3.4.2.1'), tlv(0x05))

function certificate({subject, issuer, serial, publicKey, signer, ca, eku}) {
  const validity = seq(tlv(0x17, '250101000000Z'), tlv(0x17, '350101000000Z'))
  const list = [
    ...(ca ? [seq(oid('2.5.29.19'), tlv(0x01, Buffer.from([0xff])), octets(seq(tlv(0x01, Buffer.from([0xff])))))] : []),
    // Key usage (digitalSignature) first, so the extended key usage is not always the first extension.
    ...(eku ? [seq(oid('2.5.29.15'), tlv(0x01, Buffer.from([0xff])), octets(tlv(0x03, Buffer.from([0x07, 0x80])))),
      seq(oid('2.5.29.37'), octets(seq(...eku.map(oid))))] : []),
  ]
  const extensions = list.length ? [tlv(0xa3, seq(...list))] : []
  const tbs = seq(tlv(0xa0, integer([2])), integer(serial), ECDSA_SHA256, issuer, validity, subject, publicKey.export({type: 'spki', format: 'der'}), ...extensions)
  return seq(tbs, ECDSA_SHA256, bits(sign('sha256', tbs, signer)))
}

export const PUBLISHER = {organization: '示例大学', serialNumber: '12100000TEST00000X'}

export const CODE_SIGNING = '1.3.6.1.5.5.7.3.3'

/** A chain root → intermediate → leaf. Options change the leaf subject and its extended key usage (default: code signing). */
export function chain({organization = PUBLISHER.organization, serialNumber = PUBLISHER.serialNumber, eku = [CODE_SIGNING]} = {}) {
  const ec = () => generateKeyPairSync('ec', {namedCurve: 'P-256'})
  const root = ec(), intermediate = ec(), leaf = ec()
  const rootName = name([['2.5.4.10', 'Synthetic Root']]), caName = name([['2.5.4.10', 'Synthetic Code Signing CA']])
  const leafName = name([['2.5.4.5', serialNumber], ['2.5.4.10', organization], ['2.5.4.3', organization]])
  return {
    rootKey: root.publicKey.export({type: 'spki', format: 'der'}).toString('base64'),
    intermediateKey: intermediate.publicKey.export({type: 'spki', format: 'der'}).toString('base64'),
    leafKey: leaf.privateKey,
    leafSerial: [0x01, 0x23, 0x45],
    caName,
    certificates: [
      certificate({subject: leafName, issuer: caName, serial: [0x01, 0x23, 0x45], publicKey: leaf.publicKey, signer: intermediate.privateKey, eku}),
      certificate({subject: caName, issuer: rootName, serial: [0x02], publicKey: intermediate.publicKey, signer: root.privateKey, ca: true}),
    ],
  }
}

/** A PE32+ image with `payload` after the headers, unsigned. */
export function unsignedImage(payload = Buffer.from('synthetic installer body')) {
  const header = Buffer.alloc(0x200)
  header.writeUInt16LE(0x5a4d, 0); header.writeUInt32LE(0x80, 0x3c)
  header.writeUInt32LE(0x4550, 0x80); header.writeUInt16LE(0x8664, 0x84)
  header.writeUInt16LE(0x20b, 0x98); header.writeUInt32LE(16, 0x98 + 108)
  const body = Buffer.concat([header, payload])
  return Buffer.concat([body, Buffer.alloc((8 - body.length % 8) % 8)])
}

/** Sign an image the way SignTool lays it out: one PKCS#7 entry in the certificate table at the end of the file. */
export function signedImage(image, {certificates, leafKey, leafSerial, caName}, {tamperAttributes = false} = {}) {
  const optional = 0x98, entry = optional + 112 + 4 * 8
  const digest = createHash('sha256').update(image.subarray(0, optional + 64)).update(image.subarray(optional + 68, entry)).update(image.subarray(entry + 8)).digest()
  const indirectBody = Buffer.concat([seq(oid('1.3.6.1.4.1.311.2.1.15'), seq()), seq(SHA256, octets(digest))])
  const attributes = [
    seq(oid('1.2.840.113549.1.9.3'), set(oid('1.3.6.1.4.1.311.2.1.4'))),
    seq(oid('1.2.840.113549.1.9.4'), set(octets(createHash('sha256').update(indirectBody).digest()))),
  ]
  const signature = sign('sha256', set(...attributes), leafKey)
  if (tamperAttributes) attributes.push(seq(oid('1.2.840.113549.1.9.5'), set(tlv(0x17, '260101000000Z'))))
  const signer = seq(integer([1]), seq(caName, integer(leafSerial)), SHA256, tlv(0xa0, ...attributes), ECDSA_SHA256, octets(signature))
  const signed = seq(integer([1]), set(SHA256), seq(oid('1.3.6.1.4.1.311.2.1.4'), tlv(0xa0, seq(indirectBody))), tlv(0xa0, ...certificates), set(signer))
  const pkcs7 = seq(oid('1.2.840.113549.1.7.2'), tlv(0xa0, signed))
  const length = 8 + pkcs7.length, padded = length + (8 - length % 8) % 8
  const table = Buffer.alloc(padded)
  table.writeUInt32LE(length, 0); table.writeUInt16LE(0x0200, 4); table.writeUInt16LE(0x0002, 6); pkcs7.copy(table, 8)
  const out = Buffer.concat([image, table])
  out.writeUInt32LE(image.length, entry); out.writeUInt32LE(padded, entry + 4)
  return out
}
