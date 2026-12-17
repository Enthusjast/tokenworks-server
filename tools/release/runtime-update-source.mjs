#!/usr/bin/env node
// 把无头 Runtime 的一个版本写进 tokenworks-updates（docs/planning/TOKENWORKS-RUNTIME.md §13.2），由 ci/release-runtime.sh 调用，不提交。
// tarball 本体在科大云盘，由 nginx 跳转表 302 过去；签名清单与 .sha256 放在 static/runtime/<渠道>/。
//
//   security find-generic-password -a tokenworks -s tokenworks-runtime-key -w |
//     node tools/release/runtime-update-source.mjs <更新仓库> <版本> - <tar.zst 文件名> <字节数> <.sha256 内容> <云盘下载地址> [sha512=<base64>]
//
// 版本：正式渠道不带预发布后缀（0.3.4）；测试包是 0.3.4-test.<日期>.<序号>，走 development 渠道（§12.3）。
// 密钥：Runtime 单独一对 Ed25519（§13.4），公钥在 edition/publisher/runtime-updates.json；不复用桌面更新密钥。
import { createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addImmutableRedirect } from './update-map.mjs'
import { compareSoftwareVersions, softwareUpdateSource, verifiedSoftwareRelease } from '../../edition/shared/software-update-protocol.mjs'

const TARGET = 'runtime-linux-x64'
const MAP_PREFIX = '/claude/tokenworks-updates/runtime'
const VALID_DAYS = 90
const PAN_LINK = /^https:\/\/pan\.ustc\.edu\.cn\/seafile\/seafhttp\/f\/[0-9a-f]+\/$/
const [repo, version, keyFile, fileName, bytesText, sidecar, link, ...extras] = process.argv.slice(2)

function usage() {
  console.error('用法：runtime-update-source.mjs <更新仓库> <版本> <私钥|-> <tar.zst> <字节数> <.sha256 内容> <下载地址> [sha512=<base64>]')
  process.exit(2)
}
if (!repo || !fileName || !link) usage()
if (!/^0\.(?:2\.2\d\d|3\.[1-9]\d*)(?:-test\.\d{8}\.[1-9]\d*)?$/.test(version ?? '')) {
  console.error(`版本应为 0.3.x 或 0.3.x-test.<日期>.<序号>：${version}`)
  process.exit(2)
}
const channel = version.includes('-') ? 'development' : 'stable'

const sha512 = extras.length === 0 ? undefined : (() => {
  const [name, value] = extras[0].split(/=(.*)/s)
  if (name !== 'sha512' || extras.length > 1) usage()
  if (Buffer.from(value ?? '', 'base64').length !== 64 || Buffer.from(value, 'base64').toString('base64') !== value) throw Error('sha512 应为 64 字节的 base64')
  return value
})()

function signingKey(file) {
  // security -w 对含换行的值输出十六进制：还原成 PEM。私钥不落盘。
  let pem = readFileSync(file === '-' ? 0 : file, 'utf8').trim()
  if (/^[0-9a-f]+$/i.test(pem)) pem = Buffer.from(pem, 'hex').toString('utf8')
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw Error('更新签名私钥应为 Ed25519')
  const signer = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  if (signer !== config.publicKey && signer !== backupPublicKey) throw Error('私钥与安装包里的公钥（edition/publisher/runtime-updates.json）不匹配')
  if (signer === backupPublicKey) console.error('注意：正在用备用私钥签名。')
  return key
}

const bytes = Number(bytesText)
const [sha256, sidecarName] = (sidecar ?? '').trim().split(/\s+/)
if (fileName !== `tokenworks-runtime-${version}-linux-x64.tar.zst`) throw Error(`文件名不对：${fileName}`)
if (!Number.isSafeInteger(bytes) || bytes < 1) throw Error(`字节数不对：${bytesText}`)
if (!/^[a-f0-9]{64}$/.test(sha256?.toLowerCase() ?? '') || sidecarName !== fileName) throw Error('.sha256 内容应为「<sha256>  <文件名>」')
if (!PAN_LINK.test(link)) throw Error(`下载地址不是云盘分享地址：${link}`)

// 发行方配置：公钥在 edition/publisher/runtime-updates.json；TOKENWORKS_RUNTIME_UPDATES_CONFIG 只给演练和测试换一份配置用。
const configFile = process.env.TOKENWORKS_RUNTIME_UPDATES_CONFIG ?? fileURLToPath(new URL('../../edition/publisher/runtime-updates.json', import.meta.url))
const config = JSON.parse(readFileSync(configFile, 'utf8'))
if (typeof config.publicKey !== 'string' || config.publicKey.length === 0) {
  console.error(`${configFile} 还没有公钥；按 edition/runtime/README.md「更新源与发行」生成 Runtime 的 Ed25519 密钥对并填入。`)
  process.exit(1)
}
const backupPublicKey = typeof config.backupPublicKey === 'string' && config.backupPublicKey.length > 0 ? config.backupPublicKey : undefined
if (config.channel !== undefined && config.channel !== 'stable') throw Error('runtime-updates.json 的 channel 应为 stable（测试包由版本号决定走 development）')
const baseURL = String(config.baseURL).replace(/\/$/, '')
// 先核对私钥再动仓库：密钥不对时一个文件都不写。
const key = signingKey(keyFile)

const manifestPath = join(repo, `static/runtime/${channel}/latest-${TARGET}.json`)
if (existsSync(manifestPath)) {
  const published = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (compareSoftwareVersions(version, published.version) < 0) throw Error(`${channel} 渠道已有更高版本 ${published.version}`)
}

const mapPath = join(repo, 'nginx/tokenworks-updates-map.conf')
const map = readFileSync(mapPath, 'utf8')
const next = addImmutableRedirect(map, `${MAP_PREFIX}/${channel}/${version}/${fileName}`, link)
if (next !== map) writeFileSync(mapPath, next)

const write = (relative, content) => {
  const path = join(repo, relative)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}
write(`static/runtime/${channel}/${version}/${fileName}.sha256`, `${sha256.toLowerCase()}  ${fileName}\n`)

const published = new Date()
const iso = date => date.toISOString().replace(/\.\d+Z$/, 'Z')
const artifactURL = `${baseURL}/${channel}/${version}/${fileName}`
const document = {
  schemaVersion: 1, distribution: config.distribution, channel, version, target: TARGET,
  publishedAt: iso(published), expiresAt: iso(new Date(published.getTime() + VALID_DAYS * 864e5)),
  artifacts: [{ flavor: 'tarball', shell: 'runtime', fileName, bytes, sha256: sha256.toLowerCase(), ...(sha512 ? { sha512 } : {}) }],
}
const text = Buffer.from(`${JSON.stringify({ ...document, artifacts: document.artifacts.map(artifact => ({ ...artifact, url: artifactURL, sha256Url: `${artifactURL}.sha256` })) }, null, 2)}\n`)
const signature = Buffer.from(`${sign(null, text, key).toString('base64')}\n`)
// 写之前用客户端自己的校验核对：读这个地址的 Runtime 必须把它当作可安装的更新。
const source = softwareUpdateSource({ manifestURL: `${baseURL}/${channel}/latest-${TARGET}.json`, publicKey: config.publicKey, ...(backupPublicKey ? { backupPublicKey } : {}), distribution: config.distribution, target: TARGET })
const release = verifiedSoftwareRelease(text, signature, { source, selectedChannel: channel, currentVersion: '0.0.1', highestVersion: null })
if (!release.available || release.format !== 'runtime-tarball') throw Error('读这个地址的 Runtime 不会把这份清单当作可安装的更新')
write(`static/runtime/${channel}/latest-${TARGET}.json`, text)
write(`static/runtime/${channel}/latest-${TARGET}.json.sig`, signature)
console.log(`Runtime ${version}（${channel}，${(bytes / 2 ** 20).toFixed(0)} MB）`)
