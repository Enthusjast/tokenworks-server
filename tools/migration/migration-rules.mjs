// 0.2.109 判定迁移清单的规则，签发前用来核对：写出来的清单必须能被 0.2.109 接受（tools/migration/migration-manifest.mjs）。
//
// 搬自 0.2.109 随包的 tokenworks-bootstrap/lib/migration.js（12-15 审计 C3：新底座不再带迁移通知，这份规则只剩签发侧在用）。
// 109 跑的是它自己安装包里那份，改这里不会改变 109 的行为，所以这里必须与 109 的实现保持一致，不要「改进」：
// 清单缺失、验签失败、过期或内容不对，109 一律视为「不提示」。
import {createPublicKey, verify} from 'node:crypto'

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex')
const STATES = new Set(['off', 'remind', 'required'])
const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,6})(?:-dev\.\d{8}\.[1-9]\d*)?$/
const INSTALLER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.exe$/

const OFF = Object.freeze({state: 'off', targetVersion: null, notes: null, install: null, link: null})

const versionParts = value => { const match = VERSION.exec(value ?? ''); return match ? match.slice(1, 4).map(Number) : null }
export function versionBefore(left, right) {
  const a = versionParts(left), b = versionParts(right)
  if (!a || !b) return false
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] < b[index]
  return false
}

export const manifestChannel = version => version.includes('-dev.') ? 'development' : 'stable'

export function verifySignature(document, signatureText, publicKeyBase64) {
  try {
    const raw = Buffer.from(publicKeyBase64, 'base64')
    const signature = Buffer.from(String(signatureText).trim(), 'base64')
    if (raw.length !== 32 || signature.length !== 64) return false
    const key = createPublicKey({key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki'})
    return verify(null, document, key, signature)
  } catch { return false }
}

function artifactFor(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.url !== 'string') return null
  let url
  try { url = new URL(entry.url) } catch { return null }
  if (url.protocol !== 'https:') return null
  if (entry.kind === 'link') {
    // link 条目可带 sha256 / bytes（早期清单没有，照旧接受）。带了就必须格式正确，否则整条不用。
    const hasSha = entry.sha256 !== undefined, hasBytes = entry.bytes !== undefined
    if (hasSha && !(typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256))) return null
    if (hasBytes && !(Number.isSafeInteger(entry.bytes) && entry.bytes > 0)) return null
    return {kind: 'link', url: url.href, ...(hasSha ? {sha256: entry.sha256} : {}), ...(hasBytes ? {bytes: entry.bytes} : {})}
  }
  if (entry.kind !== 'installer' || !INSTALLER_NAME.test(entry.fileName ?? '') || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')
    || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0) return null
  return {kind: 'installer', url: url.href, fileName: entry.fileName, sha256: entry.sha256, bytes: entry.bytes}
}

/** 判定一份已取到的清单。任何不符合都返回「不提示」。 */
export function evaluateManifest({document, signature, publicKey, version, platform, now}) {
  if (!verifySignature(document, signature, publicKey)) return OFF
  let manifest
  try { manifest = JSON.parse(document.toString('utf8')) } catch { return OFF }
  if (manifest?.schemaVersion !== 1 || manifest.product !== 'tokenworks' || manifest.channel !== manifestChannel(version)) return OFF
  if (!STATES.has(manifest.state) || manifest.state === 'off') return OFF
  const expires = Date.parse(manifest.expiresAt ?? '')
  if (!Number.isFinite(expires) || expires <= now) return OFF
  if (!versionBefore(version, manifest.targetVersion)) return OFF
  const artifact = artifactFor(manifest.artifacts?.[platform])
  if (!artifact) return OFF
  const notes = manifest.notes && typeof manifest.notes.zh === 'string' && typeof manifest.notes.en === 'string'
    ? {zh: manifest.notes.zh.slice(0, 2000), en: manifest.notes.en.slice(0, 2000)} : null
  return {state: manifest.state, targetVersion: manifest.targetVersion, notes, install: artifact.kind, link: artifact.url, artifact}
}
