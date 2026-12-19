#!/usr/bin/env node
// 为 GitHub Releases 的渠道指针生成签名更新清单。
//
//   node tools/release/runtime-update-manifest.mjs \
//     --version <版本> --key <私钥文件|-> --file-name <包名> \
//     --bytes <字节数> --sha256 <十六进制> --sha512 <base64> \
//     --out <目录> [--previous <现有清单>]
//
// 签名作业只拿摘要，不接触 tarball：这个工具不打开、不读取、不解压任何包，只校验摘要的格式，
// 把它们写进清单并签名。清单里的 bytes、SHA-256、SHA-512 与上传的包是否一致，由构建上传作业保证
// （它从同一个文件算出摘要并上传），这里能保证的是清单与它收到的摘要一致、且读这个地址的 Runtime 会接受它。
//
// 渠道是 GitHub 上一个 tag 与渠道同名的 Release（stable / development）：清单与签名是它的附件
// （latest-runtime-linux-x64.json 与 .sig），包与 .sha256 由构建上传作业传到同一个 Release。
// 清单里的下载地址是 <baseURL>/<渠道>/<包名>，baseURL 取发行方配置（edition/publisher/runtime-updates.json，
// 或 TOKENWORKS_RUNTIME_UPDATES_CONFIG 指向的那份），应形如 https://github.com/<owner>/<repo>/releases/download。
// 公钥没配（publicKey 为 null）就拒绝：未签名的包进不了任何渠道。
import { createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareSoftwareVersions, softwareUpdateSource, verifiedComponentRelease, verifiedSoftwareRelease } from '../../edition/shared/software-update-protocol.mjs'

const TARGET = 'runtime-linux-x64'
const VALID_DAYS = 90
const MAX_BYTES = 8 * 1024 * 1024 * 1024
const VERSION = /^0\.(?:2\.2\d\d|3\.[1-9]\d*)(?:-test\.\d{8}\.[1-9]\d*)?$/
const COMPONENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const FLAGS = new Set(['--version', '--key', '--file-name', '--bytes', '--sha256', '--sha512', '--out', '--previous', '--components'])

function usage() {
  console.error('用法：runtime-update-manifest.mjs --version <版本> --key <私钥|-> --file-name <包名> --bytes <字节数> --sha256 <十六进制> --sha512 <base64> --out <目录> [--previous <现有清单>] [--components <components-digests.json>]')
  process.exit(2)
}
function fail(message) {
  console.error(`runtime-update-manifest: ${message}`)
  process.exit(1)
}

const options = {}
const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 2) {
  const flag = argv[index]
  const value = argv[index + 1]
  if (!FLAGS.has(flag) || value === undefined) usage()
  options[flag.slice(2)] = value
}
for (const name of ['version', 'key', 'file-name', 'bytes', 'sha256', 'sha512', 'out']) {
  if (options[name] === undefined) usage()
}

const version = options.version
if (!VERSION.test(version)) fail(`版本应为 0.3.x 或 0.3.x-test.<日期>.<序号>：${version}`)
const channel = version.includes('-') ? 'development' : 'stable'

// 包名由版本决定：签名作业收到的摘要必须属于这个版本、这个平台的包。
const expectedName = `tokenworks-runtime-${version}-linux-x64.tar.zst`
if (options['file-name'] !== expectedName) fail(`包名应为 ${expectedName}：${options['file-name']}`)

if (!/^\d+$/.test(options.bytes)) fail(`字节数应为正整数：${options.bytes}`)
const bytes = Number(options.bytes)
if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_BYTES) fail(`字节数超出范围（1–${MAX_BYTES}）：${options.bytes}`)
const sha256 = options.sha256
if (!/^[a-f0-9]{64}$/.test(sha256)) fail(`SHA-256 应为 64 位小写十六进制：${sha256}`)
const sha512 = options.sha512
const sha512Bytes = Buffer.from(sha512, 'base64')
if (sha512Bytes.length !== 64 || sha512Bytes.toString('base64') !== sha512) fail(`SHA-512 应为 64 字节的规范 base64：${sha512}`)

const configFile = process.env.TOKENWORKS_RUNTIME_UPDATES_CONFIG ?? fileURLToPath(new URL('../../edition/publisher/runtime-updates.json', import.meta.url))
const config = JSON.parse(readFileSync(configFile, 'utf8'))
if (typeof config.publicKey !== 'string' || config.publicKey.length === 0) {
  fail(`${configFile} 还没有公钥；未签名的包不能进入 ${channel} 渠道。按 edition/runtime/README.md「更新源与发行」生成 Runtime 的 Ed25519 密钥对并填入。`)
}
const backupPublicKey = typeof config.backupPublicKey === 'string' && config.backupPublicKey.length > 0 ? config.backupPublicKey : undefined
if (config.channel !== undefined && config.channel !== 'stable') fail('runtime-updates.json 的 channel 应为 stable（测试包由版本号决定走 development）')
const baseURL = String(config.baseURL).replace(/\/$/, '')

// 先核对私钥，再写任何文件：密钥不对时一个文件都不落。
let pem = readFileSync(options.key === '-' ? 0 : options.key, 'utf8').trim()
// security -w 对含换行的值输出十六进制：还原成 PEM。
if (/^[0-9a-f]+$/i.test(pem)) pem = Buffer.from(pem, 'hex').toString('utf8')
const key = createPrivateKey(pem)
if (key.asymmetricKeyType !== 'ed25519') fail('更新签名私钥应为 Ed25519')
const signer = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
if (signer !== config.publicKey && signer !== backupPublicKey) fail('私钥与发行方配置里的公钥不匹配')

if (options.previous !== undefined) {
  const previous = JSON.parse(readFileSync(options.previous, 'utf8'))
  if (previous?.channel !== channel) fail(`现有清单属于 ${previous?.channel} 渠道，不是 ${channel}`)
  if (typeof previous?.version === 'string' && compareSoftwareVersions(version, previous.version) < 0) {
    fail(`${channel} 渠道已有更高版本 ${previous.version}`)
  }
}

const artifactURL = `${baseURL}/${channel}/${expectedName}`
const published = new Date()
const iso = date => date.toISOString().replace(/\.\d+Z$/, 'Z')
const document = {
  schemaVersion: 1, distribution: config.distribution, channel, version, target: TARGET,
  publishedAt: iso(published), expiresAt: iso(new Date(published.getTime() + VALID_DAYS * 864e5)),
  artifacts: [{ flavor: 'tarball', shell: 'runtime', fileName: expectedName, bytes, sha256, sha512, url: artifactURL, sha256Url: `${artifactURL}.sha256` }],
}
const text = Buffer.from(`${JSON.stringify(document, null, 2)}\n`)
const signature = Buffer.from(`${sign(null, text, key).toString('base64')}\n`)

// 写之前用客户端自己的校验核对：读这个地址的 Runtime 必须把它当作可安装的更新，且拿到的摘要就是收到的摘要。
const source = softwareUpdateSource({
  manifestURL: `${baseURL}/${channel}/latest-${TARGET}.json`, publicKey: config.publicKey,
  ...(backupPublicKey ? { backupPublicKey } : {}), distribution: config.distribution, target: TARGET,
})
const release = verifiedSoftwareRelease(text, signature, { source, selectedChannel: channel, currentVersion: '0.0.1', highestVersion: null })
if (!release.available || release.format !== 'runtime-tarball') fail('读这个地址的 Runtime 不会把这份清单当作可安装的更新')
const artifact = release.artifact
if (artifact.fileName !== expectedName || artifact.bytes !== bytes || artifact.sha256 !== sha256 || artifact.sha512 !== sha512 || artifact.url !== artifactURL) {
  fail('清单经客户端校验后与收到的摘要不一致')
}

// 按需组件（§12.3）：构建作业给出每个组件归档的摘要，这里写进同一把钥匙签名的组件清单。
// 文件名由版本和组件 id 决定；清单写之前用客户端自己的校验核对一遍。
let componentDocument = null
if (options.components !== undefined) {
  let index
  try { index = JSON.parse(readFileSync(options.components, 'utf8')) } catch { fail(`读不了组件摘要：${options.components}`) }
  if (!Array.isArray(index) || index.length < 1 || index.length > 64) fail('组件摘要应是一个 1–64 项的数组')
  const seen = new Set()
  const components = index.map(entry => {
    const id = entry?.id
    if (typeof id !== 'string' || !COMPONENT_ID.test(id) || seen.has(id)) fail(`组件 id 不合法或重复：${JSON.stringify(id ?? null)}`)
    seen.add(id)
    const name = `tokenworks-runtime-${version}-linux-x64.${id}.tar.zst`
    if (entry.fileName !== name) fail(`组件 ${id} 的文件名应为 ${name}：${entry.fileName}`)
    if (!/^\d+$/.test(String(entry.bytes)) || !Number.isSafeInteger(Number(entry.bytes)) || Number(entry.bytes) < 1 || Number(entry.bytes) > MAX_BYTES) {
      fail(`组件 ${id} 的字节数超出范围：${entry.bytes}`)
    }
    if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) fail(`组件 ${id} 的 SHA-256 应为 64 位小写十六进制：${entry.sha256}`)
    const digest = Buffer.from(String(entry.sha512), 'base64')
    if (digest.length !== 64 || digest.toString('base64') !== entry.sha512) fail(`组件 ${id} 的 SHA-512 应为 64 字节的规范 base64`)
    const url = `${baseURL}/${channel}/${name}`
    return { id, fileName: name, bytes: Number(entry.bytes), sha256: entry.sha256, sha512: entry.sha512, url }
  })
  const componentText = Buffer.from(`${JSON.stringify({
    schemaVersion: 1, distribution: config.distribution, channel, version, target: TARGET,
    publishedAt: iso(published), expiresAt: iso(new Date(published.getTime() + VALID_DAYS * 864e5)), components,
  }, null, 2)}\n`)
  const componentSignature = Buffer.from(`${sign(null, componentText, key).toString('base64')}\n`)
  const verified = verifiedComponentRelease(componentText, componentSignature, { source, selectedChannel: channel, currentVersion: version })
  if (verified.components.length !== components.length
    || verified.components.some((entry, position) => entry.fileName !== components[position].fileName || entry.bytes !== components[position].bytes
      || entry.sha256 !== components[position].sha256 || entry.sha512 !== components[position].sha512 || entry.url !== components[position].url)) {
    fail('组件清单经客户端校验后与收到的摘要不一致')
  }
  componentDocument = { text: componentText, signature: componentSignature, components }
}

mkdirSync(options.out, { recursive: true })
const manifest = join(options.out, `latest-${TARGET}.json`)
const signaturePath = `${manifest}.sig`
writeFileSync(manifest, text)
writeFileSync(signaturePath, signature)
let componentsOutput
if (componentDocument !== null) {
  componentsOutput = join(options.out, `latest-${TARGET}.components.json`)
  writeFileSync(componentsOutput, componentDocument.text)
  writeFileSync(`${componentsOutput}.sig`, componentDocument.signature)
}
console.log(JSON.stringify({
  version, channel, fileName: expectedName, bytes, sha256, sha512, manifest, signature: signaturePath,
  artifactURL, sha256Url: `${artifactURL}.sha256`,
  ...(componentsOutput === undefined ? {} : { components: componentsOutput, componentIds: componentDocument.components.map(entry => entry.id) }),
}, null, 2))
