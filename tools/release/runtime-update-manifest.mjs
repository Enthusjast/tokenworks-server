#!/usr/bin/env node
// 为 GitHub Releases 的渠道指针生成签名更新清单。tools/release/runtime-update-source.mjs 写的是学校更新仓库
// （nginx 跳转表 + 云盘），这个只出文件，由发布作业作为渠道 Release 的附件上传。
//
//   node tools/release/runtime-update-manifest.mjs <版本> <私钥文件|-> <tar.zst> [--out <目录>] [--previous <现有清单>]
//
// 渠道是 GitHub 上一个 tag 与渠道同名的 Release（stable / development）：清单与签名是它的附件
// （latest-runtime-linux-x64.json 与 .sig），包与 .sha256 也传到这个 Release。清单里的下载地址是
// <baseURL>/<渠道>/<包名>，baseURL 取发行方配置（edition/publisher/runtime-updates.json，或
// TOKENWORKS_RUNTIME_UPDATES_CONFIG 指向的那份），应形如 https://github.com/<owner>/<repo>/releases/download。
// 公钥没配（publicKey 为 null）就不签：tokenworks update 会明确告诉用户更新源还没有公钥。
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareSoftwareVersions, softwareUpdateSource, verifiedSoftwareRelease } from '../../edition/shared/software-update-protocol.mjs'

const TARGET = 'runtime-linux-x64'
const VALID_DAYS = 90
const VERSION = /^0\.(?:2\.2\d\d|3\.[1-9]\d*)(?:-test\.\d{8}\.[1-9]\d*)?$/

const [version, keyFile, archive, ...rest] = process.argv.slice(2)

function usage() {
  console.error('用法：runtime-update-manifest.mjs <版本> <私钥|-> <tar.zst> [--out <目录>] [--previous <现有清单>]')
  process.exit(2)
}
function fail(message) {
  console.error(`runtime-update-manifest: ${message}`)
  process.exit(1)
}

if (!version || !keyFile || !archive) usage()
let out = '.'
let previousFile
for (let index = 0; index < rest.length; index += 2) {
  const [flag, value] = [rest[index], rest[index + 1]]
  if (flag === '--out' && value !== undefined) out = value
  else if (flag === '--previous' && value !== undefined) previousFile = value
  else usage()
}
if (!VERSION.test(version)) fail(`版本应为 0.3.x 或 0.3.x-test.<日期>.<序号>：${version}`)
const channel = version.includes('-') ? 'development' : 'stable'
const fileName = `tokenworks-runtime-${version}-linux-x64.tar.zst`
if (basename(archive) !== fileName) fail(`包名应为 ${fileName}：${archive}`)

const configFile = process.env.TOKENWORKS_RUNTIME_UPDATES_CONFIG ?? fileURLToPath(new URL('../../edition/publisher/runtime-updates.json', import.meta.url))
const config = JSON.parse(readFileSync(configFile, 'utf8'))
if (typeof config.publicKey !== 'string' || config.publicKey.length === 0) {
  fail(`${configFile} 还没有公钥；按 edition/runtime/README.md「更新源与发行」生成 Runtime 的 Ed25519 密钥对并填入。`)
}
const backupPublicKey = typeof config.backupPublicKey === 'string' && config.backupPublicKey.length > 0 ? config.backupPublicKey : undefined
if (config.channel !== undefined && config.channel !== 'stable') fail('runtime-updates.json 的 channel 应为 stable（测试包由版本号决定走 development）')
const baseURL = String(config.baseURL).replace(/\/$/, '')

// 先核对私钥，再读包：密钥不对时一个文件都不写。
let pem = readFileSync(keyFile === '-' ? 0 : keyFile, 'utf8').trim()
// security -w 对含换行的值输出十六进制：还原成 PEM。
if (/^[0-9a-f]+$/i.test(pem)) pem = Buffer.from(pem, 'hex').toString('utf8')
const key = createPrivateKey(pem)
if (key.asymmetricKeyType !== 'ed25519') fail('更新签名私钥应为 Ed25519')
const signer = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
if (signer !== config.publicKey && signer !== backupPublicKey) fail('私钥与发行方配置里的公钥不匹配')

if (previousFile !== undefined) {
  const previous = JSON.parse(readFileSync(previousFile, 'utf8'))
  if (typeof previous?.version === 'string' && compareSoftwareVersions(version, previous.version) < 0) {
    fail(`${channel} 渠道已有更高版本 ${previous.version}`)
  }
}

const digest = async algorithm => {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(archive)) hash.update(chunk)
  return hash.digest()
}
const [sha256Bytes, sha512Bytes] = await Promise.all([digest('sha256'), digest('sha512')])
const bytes = statSync(archive).size
const sha256 = sha256Bytes.toString('hex')
const sha512 = sha512Bytes.toString('base64')

const artifactURL = `${baseURL}/${channel}/${fileName}`
const published = new Date()
const iso = date => date.toISOString().replace(/\.\d+Z$/, 'Z')
const document = {
  schemaVersion: 1, distribution: config.distribution, channel, version, target: TARGET,
  publishedAt: iso(published), expiresAt: iso(new Date(published.getTime() + VALID_DAYS * 864e5)),
  artifacts: [{ flavor: 'tarball', shell: 'runtime', fileName, bytes, sha256, sha512, url: artifactURL, sha256Url: `${artifactURL}.sha256` }],
}
const text = Buffer.from(`${JSON.stringify(document, null, 2)}\n`)
const signature = Buffer.from(`${sign(null, text, key).toString('base64')}\n`)

// 写之前用客户端自己的校验核对：读这个地址的 Runtime 必须把它当作可安装的更新。
const source = softwareUpdateSource({
  manifestURL: `${baseURL}/${channel}/latest-${TARGET}.json`, publicKey: config.publicKey,
  ...(backupPublicKey ? { backupPublicKey } : {}), distribution: config.distribution, target: TARGET,
})
const release = verifiedSoftwareRelease(text, signature, { source, selectedChannel: channel, currentVersion: '0.0.1', highestVersion: null })
if (!release.available || release.format !== 'runtime-tarball') fail('读这个地址的 Runtime 不会把这份清单当作可安装的更新')

mkdirSync(out, { recursive: true })
const manifest = join(out, `latest-${TARGET}.json`)
const signaturePath = `${manifest}.sig`
writeFileSync(manifest, text)
writeFileSync(signaturePath, signature)
console.log(JSON.stringify({
  version, channel, fileName, bytes, sha256, sha512, manifest, signature: signaturePath,
  artifactURL, sha256Url: `${artifactURL}.sha256`,
}, null, 2))
