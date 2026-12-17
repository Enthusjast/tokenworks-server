// Windows 安装包的发布者校验（审计 2026-11-24 U2）。
//
// 签名清单（Ed25519）决定装哪个文件；这里再要求那个文件带着学校代码签名证书的 Authenticode 签名，
// 这样只拿到清单私钥的人推不了任意程序。不调用 PowerShell 和系统 API：electron-updater 自带的校验走
// PowerShell，有 20 秒超时，在慢机器和受限环境里会让更新失败。
//
// 校验内容：
//   1. 按 Authenticode 规则算出的文件摘要，等于签名里记的摘要；
//   2. 签名者证书对签名属性的签名有效，属性里的摘要对得上签名内容；
//   3. 签名者证书的主体是指定的单位（O 与 serialNumber），证书链在安装包自带的证书里一路验到内置的受信公钥；
//   4. 签名者证书必须带扩展密钥用法（EKU），且其中有代码签名（1.3.6.1.5.5.7.3.3）：同一受信根下发给别的用途
//      （例如 TLS、文档签名）或没声明用途的同主体证书签的文件不算数（审计 2026-12-12 L-2）。CA/B 论坛代码签名基线
//      要求证书带 codeSigning EKU；2026-12-12 nightly 的签名构建核对过，学校的 DigiCert 证书带。
// 不检查的：证书有效期与吊销（Authenticode 靠时间戳，证书过期后旧安装包仍然有效）、时间戳副署。
import {createHash, createPublicKey, verify, X509Certificate} from 'node:crypto'
import {open} from 'node:fs/promises'

export class AuthenticodeError extends Error {
  constructor(code) { super(`Authenticode: ${code}`); this.code = code }
}
const fail = code => { throw new AuthenticodeError(code) }

const OID = {
  signedData: '1.2.840.113549.1.7.2', spcIndirectData: '1.3.6.1.4.1.311.2.1.4',
  contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4',
  organization: '2.5.4.10', serialNumber: '2.5.4.5',
  extendedKeyUsage: '2.5.29.37', codeSigning: '1.3.6.1.5.5.7.3.3',
}
const DIGESTS = {'2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512'}
const MAX_SIGNATURE = 256 * 1024

// ── 最小的 DER 读取：只读定长编码，越界即拒绝 ──
function element(buffer, offset, limit = buffer.length) {
  if (offset + 2 > limit) fail('malformed-signature')
  const tag = buffer[offset]
  if ((tag & 0x1f) === 0x1f) fail('malformed-signature')
  let length = buffer[offset + 1], start = offset + 2
  if (length & 0x80) {
    const count = length & 0x7f
    if (count === 0 || count > 4 || start + count > limit) fail('malformed-signature')
    length = 0
    for (let index = 0; index < count; index++) length = length * 256 + buffer[start + index]
    start += count
  }
  const end = start + length
  if (end > limit) fail('malformed-signature')
  return {tag, offset, start, end}
}
function children(buffer, parent) {
  const list = []
  for (let offset = parent.start; offset < parent.end;) {
    const child = element(buffer, offset, parent.end)
    list.push(child)
    offset = child.end
  }
  return list
}
const expect = (node, tag) => node?.tag === tag ? node : fail('malformed-signature')
const bytes = (buffer, node) => buffer.subarray(node.start, node.end)
const whole = (buffer, node) => buffer.subarray(node.offset, node.end)
function oid(buffer, node) {
  const data = bytes(buffer, expect(node, 0x06))
  if (!data.length) fail('malformed-signature')
  const parts = [Math.min(2, Math.floor(data[0] / 40)), data[0] - 40 * Math.min(2, Math.floor(data[0] / 40))]
  let value = 0
  for (const byte of data.subarray(1)) {
    value = value * 128 + (byte & 0x7f)
    if (value > Number.MAX_SAFE_INTEGER) fail('malformed-signature')
    if (!(byte & 0x80)) { parts.push(value); value = 0 }
  }
  return parts.join('.')
}
const digestName = (buffer, algorithm) => DIGESTS[oid(buffer, children(buffer, expect(algorithm, 0x30))[0])] ?? fail('unsupported-digest')

/** 证书主体里某个属性的全部取值（UTF-8、可打印字符串都按 UTF-8 读；BMPString 按 UTF-16BE）。 */
function subjectValues(certificate, wanted) {
  const der = certificate.raw
  const tbs = children(der, expect(children(der, expect(element(der, 0), 0x30))[0], 0x30))
  // tbsCertificate: [0] version?, serial, signature, issuer, validity, subject, ...
  const subject = expect(tbs[tbs[0].tag === 0xa0 ? 5 : 4], 0x30)
  const values = []
  for (const set of children(der, subject)) {
    for (const pair of children(der, expect(set, 0x31))) {
      const [type, value] = children(der, expect(pair, 0x30))
      if (oid(der, type) !== wanted || !value) continue
      const raw = bytes(der, value)
      values.push(value.tag === 0x1e ? Buffer.from(raw).swap16().toString('utf16le') : raw.toString('utf8'))
    }
  }
  return values
}

/** 证书的扩展密钥用法：没有这个扩展时返回 null，有则返回其中的 OID 列表；同一扩展出现两次按格式错误处理。 */
function extendedKeyUsage(certificate) {
  const der = certificate.raw
  const tbs = children(der, expect(children(der, expect(element(der, 0), 0x30))[0], 0x30))
  const wrapper = tbs.find(node => node.tag === 0xa3)
  if (!wrapper) return null
  let usages = null
  for (const extension of children(der, expect(children(der, wrapper)[0], 0x30))) {
    const parts = children(der, expect(extension, 0x30))
    if (oid(der, parts[0]) !== OID.extendedKeyUsage) continue
    if (usages) fail('malformed-signature')
    const value = expect(parts.at(-1), 0x04)
    const list = expect(element(der, value.start, value.end), 0x30)
    if (list.end !== value.end) fail('malformed-signature')
    usages = children(der, list).map(node => oid(der, node))
  }
  return usages
}

function parseSignature(pkcs7) {
  const outer = children(pkcs7, expect(element(pkcs7, 0), 0x30))
  if (oid(pkcs7, outer[0]) !== OID.signedData) fail('malformed-signature')
  const signed = children(pkcs7, expect(children(pkcs7, expect(outer[1], 0xa0))[0], 0x30))
  // SignedData: version, digestAlgorithms, contentInfo, [0] certificates, [1] crls?, signerInfos
  const content = children(pkcs7, expect(signed[2], 0x30))
  if (oid(pkcs7, content[0]) !== OID.spcIndirectData) fail('malformed-signature')
  const indirect = expect(children(pkcs7, expect(content[1], 0xa0))[0], 0x30)
  const digestInfo = children(pkcs7, expect(children(pkcs7, indirect)[1], 0x30))
  const certificates = children(pkcs7, expect(signed[3], 0xa0)).filter(node => node.tag === 0x30).map(node => {
    try { return new X509Certificate(whole(pkcs7, node)) } catch { return fail('malformed-signature') }
  })
  const signers = children(pkcs7, expect(signed.at(-1), 0x31))
  if (signers.length !== 1) fail('malformed-signature')
  const signer = children(pkcs7, expect(signers[0], 0x30))
  const issuerAndSerial = children(pkcs7, expect(signer[1], 0x30))
  const attributes = expect(signer[3], 0xa0)
  return {
    fileDigest: {name: digestName(pkcs7, digestInfo[0]), value: bytes(pkcs7, expect(digestInfo[1], 0x04))},
    // 摘要算的是 SpcIndirectDataContent 的内容字节，不含外层的标签和长度。
    signedContent: bytes(pkcs7, indirect),
    certificates,
    signer: {
      issuer: whole(pkcs7, expect(issuerAndSerial[0], 0x30)),
      serial: bytes(pkcs7, expect(issuerAndSerial[1], 0x02)),
      digest: digestName(pkcs7, signer[2]),
      attributes: children(pkcs7, attributes).map(node => {
        const [type, values] = children(pkcs7, expect(node, 0x30))
        return {type: oid(pkcs7, type), values: children(pkcs7, expect(values, 0x31))}
      }),
      // 签名覆盖的是把 [0] 换成 SET 标签后的属性集合。
      signedAttributes: Buffer.concat([Buffer.from([0x31]), pkcs7.subarray(attributes.offset + 1, attributes.end)]),
      signature: bytes(pkcs7, expect(signer[5], 0x04)),
    },
  }
}

const hexSerial = value => { const hex = Buffer.from(value).toString('hex').replace(/^(?:00)+(?=.)/, ''); return hex.toUpperCase() }
function issuerOf(certificate) {
  const der = certificate.raw
  const tbs = children(der, expect(children(der, expect(element(der, 0), 0x30))[0], 0x30))
  return whole(der, tbs[tbs[0].tag === 0xa0 ? 3 : 2])
}
const spki = key => key.export({type: 'spki', format: 'der'})

/** 从签名者证书出发，在安装包自带的证书里一路向上，直到某一级由受信公钥签发或本身就是受信公钥。 */
function chainsToTrustedKey(leaf, certificates, trustedKeys) {
  const trusted = trustedKeys.map(spki)
  let current = leaf
  for (let depth = 0; depth < 5; depth++) {
    for (const key of trustedKeys) if (current.verify(key)) return true
    const parent = certificates.find(candidate => candidate !== current && candidate.ca && current.checkIssued(candidate) && current.verify(candidate.publicKey))
    if (!parent) return false
    if (trusted.some(key => key.equals(spki(parent.publicKey)))) return true
    current = parent
  }
  return false
}

/** 解析发布者配置：单位名称、统一社会信用代码（证书主体的 serialNumber）、受信公钥（SPKI DER 的 base64）。 */
export function windowsPublisher(value) {
  if (value === undefined) return undefined
  const text = field => typeof field === 'string' && field.length > 0 && field.length <= 200 && field.trim() === field
  if (value === null || typeof value !== 'object' || !text(value.organization) || !text(value.serialNumber) ||
      !Array.isArray(value.trustedKeys) || value.trustedKeys.length < 1 || value.trustedKeys.length > 8) fail('invalid-publisher')
  const trustedKeys = value.trustedKeys.map(key => {
    if (typeof key !== 'string') fail('invalid-publisher')
    try { return createPublicKey({key: Buffer.from(key, 'base64'), format: 'der', type: 'spki'}) } catch { return fail('invalid-publisher') }
  })
  return {organization: value.organization, serialNumber: value.serialNumber, trustedKeys}
}

async function readExactly(file, length, position) {
  const buffer = Buffer.alloc(length)
  const {bytesRead} = await file.read(buffer, 0, length, position)
  if (bytesRead !== length) fail('not-signed')
  return buffer
}

/** 核对 path 处的 PE 文件带着指定发布者的有效 Authenticode 签名；不符合时抛出 AuthenticodeError。 */
export async function verifyAuthenticodePublisher(path, publisher) {
  const file = await open(path, 'r')
  try {
    const {size} = await file.stat()
    if (size < 0x200) fail('not-signed')
    const head = await readExactly(file, Math.min(size, 4096), 0)
    const pe = head.readUInt32LE(0x3c)
    if (head.readUInt16LE(0) !== 0x5a4d || pe + 24 + 240 > head.length || head.readUInt32LE(pe) !== 0x4550) fail('not-signed')
    const optional = pe + 24, magic = head.readUInt16LE(optional)
    if (magic !== 0x10b && magic !== 0x20b) fail('not-signed')
    const checksum = optional + 64
    const directories = optional + (magic === 0x20b ? 112 : 96)
    if (head.readUInt32LE(directories - 4) < 5) fail('not-signed')
    const entry = directories + 4 * 8
    const tableOffset = head.readUInt32LE(entry), tableSize = head.readUInt32LE(entry + 4)
    // 签名表必须在文件末尾：它之后的任何字节都不在摘要里。
    if (tableOffset < directories + 16 * 8 || tableSize < 16 || tableSize > MAX_SIGNATURE || tableOffset % 8 !== 0 || tableOffset + tableSize !== size) fail('not-signed')
    const table = await readExactly(file, tableSize, tableOffset)
    const length = table.readUInt32LE(0)
    // 只接受一条 PKCS#7 签名（wRevision 2.0，wCertificateType 2），它之后只能是对齐用的填充。
    if (table.readUInt16LE(4) !== 0x0200 || table.readUInt16LE(6) !== 0x0002 || length < 16 || length > tableSize || tableSize - length >= 8) fail('malformed-signature')
    const signature = parseSignature(table.subarray(8, length))

    const digest = createHash(signature.fileDigest.name)
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    const skip = [[checksum, checksum + 4], [entry, entry + 8]]
    for (let position = 0; position < tableOffset;) {
      const {bytesRead} = await file.read(buffer, 0, Math.min(buffer.length, tableOffset - position), position)
      if (!bytesRead) fail('not-signed')
      let from = 0
      for (const [start, end] of skip) {
        if (start >= position + bytesRead || end <= position + from) continue
        if (end > position + bytesRead) fail('not-signed')
        digest.update(buffer.subarray(from, start - position))
        from = end - position
      }
      digest.update(buffer.subarray(from, bytesRead))
      position += bytesRead
    }
    if (!digest.digest().equals(signature.fileDigest.value)) fail('digest-mismatch')

    const {signer} = signature
    const attribute = type => signer.attributes.filter(item => item.type === type)
    const [contentType, ...extraTypes] = attribute(OID.contentType), [messageDigest, ...extraDigests] = attribute(OID.messageDigest)
    const table7 = table.subarray(8, length)
    if (!contentType || !messageDigest || extraTypes.length || extraDigests.length || contentType.values.length !== 1 || messageDigest.values.length !== 1 ||
        oid(table7, contentType.values[0]) !== OID.spcIndirectData) fail('malformed-signature')
    if (!createHash(signer.digest).update(signature.signedContent).digest().equals(bytes(table7, expect(messageDigest.values[0], 0x04)))) fail('digest-mismatch')

    const leaf = signature.certificates.find(certificate => hexSerial(signer.serial) === certificate.serialNumber.toUpperCase() && issuerOf(certificate).equals(signer.issuer))
    if (!leaf) fail('malformed-signature')
    let valid = false
    try { valid = verify(signer.digest, signer.signedAttributes, leaf.publicKey, signer.signature) } catch { valid = false }
    if (!valid) fail('invalid-signature')

    const organizations = subjectValues(leaf, OID.organization), serials = subjectValues(leaf, OID.serialNumber)
    if (leaf.ca || organizations.length !== 1 || organizations[0] !== publisher.organization || serials.length !== 1 || serials[0] !== publisher.serialNumber) fail('wrong-publisher')
    const usages = extendedKeyUsage(leaf)
    if (!usages || !usages.includes(OID.codeSigning)) fail('wrong-key-usage')
    if (!chainsToTrustedKey(leaf, signature.certificates, publisher.trustedKeys)) fail('untrusted-chain')
    return {organization: organizations[0], serialNumber: serials[0], digest: signature.fileDigest.name, keyUsage: 'code-signing'}
  } catch (error) {
    if (error instanceof AuthenticodeError) throw error
    // 越界读取等解析错误一律按签名格式不对处理，不把内部错误带出去。
    if (error instanceof RangeError) fail('malformed-signature')
    throw error
  } finally { await file.close() }
}
