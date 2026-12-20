// 设备自签证书与设备私钥文件（Connector 的 mTLS 固定公钥用）。
//
// 服务端不认 CA，只认「握手证书里的公钥 == hello 里的公钥」。所以证书里放什么扩展、谁签的都不重要，
// 重要的是它必须由设备私钥自己签（证明持有者就是那把私钥），且 SubjectPublicKeyInfo 就是设备的 P-256 公钥。
// 证书用这里的最小 DER 编码器手写：只需要 version 3、序列号、签名算法、issuer = subject = CN、有效期、
// SPKI、签名这几项，不值得为此引入一个 ASN.1 库。
import {createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign} from 'node:crypto'
import {chmodSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {rawPublicKey} from '../connector-protocol.mjs'

const OID_COMMON_NAME = '2.5.4.3'
const OID_ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2'
const OID_BASIC_CONSTRAINTS = '2.5.29.19'
const DAY_MS = 86_400_000

// ───────────────────────────── DER ─────────────────────────────

function lengthBytes(size) {
  if (size < 0x80) return Buffer.from([size])
  const bytes = []
  for (let value = size; value > 0; value >>>= 8) bytes.unshift(value & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function tagged(tag, ...parts) {
  const content = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag]), lengthBytes(content.length), content])
}

const sequence = (...parts) => tagged(0x30, ...parts)

/** INTEGER：去掉前导零（至少留一个字节），最高位为 1 时补一个 0，保证读出来是正数。 */
function integer(bytes) {
  let start = 0
  while (start < bytes.length - 1 && bytes[start] === 0) start++
  const value = bytes.subarray(start)
  return tagged(0x02, value[0] & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value)
}

function objectIdentifier(dotted) {
  const parts = dotted.split('.').map(Number)
  const bytes = [parts[0] * 40 + parts[1]]
  for (const part of parts.slice(2)) {
    const chunk = []
    for (let value = part; value > 0; value = Math.floor(value / 128)) chunk.unshift(value & 0x7f)
    for (let index = 0; index < chunk.length - 1; index++) chunk[index] |= 0x80
    bytes.push(...chunk)
  }
  return tagged(0x06, Buffer.from(bytes))
}

/** 2050 年之前用 UTCTime，之后用 GeneralizedTime（RFC 5280 §4.1.2.5）。 */
function time(date) {
  const pad = value => String(value).padStart(2, '0')
  const rest = `${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  const year = date.getUTCFullYear()
  return year < 2050
    ? tagged(0x17, Buffer.from(pad(year % 100) + rest, 'ascii'))
    : tagged(0x18, Buffer.from(String(year) + rest, 'ascii'))
}

function commonName(value) {
  // X.509 的 ub-common-name 是 64 个字符；纯 ASCII 用 PrintableString，否则用 UTF8String。
  const text = String(value)
  if (text.length === 0 || text.length > 64) throw new RangeError('证书的 CN 必须是 1–64 个字符')
  return sequence(tagged(0x31, sequence(objectIdentifier(OID_COMMON_NAME), tagged(/^[\x20-\x7e]+$/.test(text) ? 0x13 : 0x0c, Buffer.from(text, 'utf8')))))
}

// ───────────────────────────── 证书 ─────────────────────────────

/**
 * 给设备私钥（P-256）造一张自签证书，返回 PEM。
 * @param {import('node:crypto').KeyObject|string} privateKey 设备私钥
 * @param {{commonName: string, days?: number, now?: Date}} options
 */
export function createSelfSignedCertificate(privateKey, {commonName: name, days = 3650, now = new Date()}) {
  const key = typeof privateKey === 'string' ? createPrivateKey(privateKey) : privateKey
  const algorithm = sequence(objectIdentifier(OID_ECDSA_WITH_SHA256))
  // 序列号：16 字节随机数，最高位清零（保证是正数），全零时置末位为 1。
  const serial = randomBytes(16)
  serial[0] &= 0x7f
  if (serial.every(byte => byte === 0)) serial[15] = 1
  const subject = commonName(name)
  const spki = Buffer.from(createPublicKey(key).export({type: 'spki', format: 'der'}))
  const tbs = sequence(
    tagged(0xa0, integer(Buffer.from([2]))),                                  // version：v3
    integer(serial),
    algorithm,                                                                // signature
    subject,                                                                  // issuer
    sequence(time(now), time(new Date(now.getTime() + days * DAY_MS))),       // validity
    subject,                                                                  // subject
    spki,                                                                     // subjectPublicKeyInfo
    // basicConstraints（关键，CA:FALSE）：终端实体证书，不许拿它去签别的证书。
    tagged(0xa3, sequence(sequence(objectIdentifier(OID_BASIC_CONSTRAINTS), tagged(0x01, Buffer.from([0xff])), tagged(0x04, sequence())))),
  )
  // X.509 的 ecdsa-with-SHA256 要求签名值是 DER 的 SEQUENCE { r, s }（RFC 3279）；用 IEEE-P1363 的话
  // 证书结构能解析，但任何标准库验签都会失败。BIT STRING 的第一个字节是「未使用位数」，固定 0。
  const signature = sign('sha256', tbs, {key, dsaEncoding: 'der'})
  const certificate = sequence(tbs, algorithm, tagged(0x03, Buffer.concat([Buffer.from([0]), signature])))
  // 每行 64 个字符，末行不留空行：Node 的 PEM 解码遇到 END 前的空行会把整张证书判成「wrong tag」。
  return `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`
}

// ───────────────────────────── 私钥文件 ─────────────────────────────

function readDeviceKey(file) {
  // 同组、同其他用户可读写的私钥文件一律拒绝：宁可让用户重新配对，也不读一把可能已经泄露的钥匙。
  // Windows 没有 POSIX 权限位（stat 给的是合成的 0666/0444），那里靠用户目录自身的 ACL。
  if (process.platform !== 'win32' && statSync(file).mode & 0o077) throw new Error('设备私钥文件的权限过宽，只允许本人读写')
  const privateKey = createPrivateKey(readFileSync(file, 'utf8'))
  if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('设备私钥必须是 P-256 椭圆曲线密钥')
  return privateKey
}

/**
 * 读出设备私钥；文件不存在时生成一把 P-256 密钥并以 0600 写进去。
 * @returns {{privateKey: import('node:crypto').KeyObject, publicKeyRaw: Buffer}}
 */
export function ensureDeviceKey(file) {
  mkdirSync(dirname(file), {recursive: true, mode: 0o700})
  let privateKey
  try { privateKey = readDeviceKey(file) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    const generated = generateKeyPairSync('ec', {namedCurve: 'prime256v1'}).privateKey
    try { writeFileSync(file, generated.export({type: 'pkcs8', format: 'pem'}), {mode: 0o600, flag: 'wx'}) }
    catch (writeError) {
      // 另一个进程刚好先建好了：读它的那把，不能覆盖。
      if (writeError.code !== 'EEXIST') throw writeError
      privateKey = readDeviceKey(file)
    }
    if (privateKey === undefined) { chmodSync(file, 0o600); privateKey = generated }
  }
  return {privateKey, publicKeyRaw: rawPublicKey(privateKey)}
}
