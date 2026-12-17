#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopUpdateConfig } from '../tools/build/desktop-identity.mjs'
import { nightlyDownloadRoutes, setDownloadRedirect } from '../tools/release/update-map.mjs'

const [repository, specFile] = process.argv.slice(2)
if (!repository || !specFile) throw Error('用法：node ci/stage-nightly-update.mjs <更新源检出目录> <发布描述.json>')
desktopUpdateConfig('nightly')
const status = execFileSync('git', ['-C', repository, 'status', '--porcelain'], {encoding: 'utf8'})
if (status) throw Error('请从干净的更新源检出开始')

const {version, platforms} = JSON.parse(readFileSync(specFile, 'utf8'))
if (!/^0\.(?:2\.2\d\d|3\.[1-9]\d*)-nightly\.\d{8}\.[1-9]\d*$/.test(version)) throw Error('需要完整的 nightly 版本号')
const names = {
  windows: [`TokenWorks-Nightly-${version}-win-x64.exe`],
  macos: [`TokenWorks-Nightly-${version}-mac-arm64.dmg`, `TokenWorks-Nightly-${version}-mac-arm64.zip`],
  linux: [`TokenWorks-Nightly-${version}-linux-x86_64.AppImage`],
}
if (!Object.keys(platforms).length || Object.keys(platforms).some(platform => !Object.hasOwn(names, platform))) {
  throw Error('至少提供 windows、macos 或 linux 中的一个构建证据')
}

async function verify(dirname, file, link) {
  if (!/^https:\/\/pan\.ustc\.edu\.cn\/seafile\/seafhttp\/f\/[0-9a-f]+\/$/.test(link)) throw Error(`${file} 缺少云盘下载地址`)
  const sidecar = readFileSync(join(dirname, 'publish', `${file}.sha256`), 'utf8').trim()
  const [expected, recordedName] = sidecar.split(/\s+/u)
  if (!/^[a-f0-9]{64}$/.test(expected) || recordedName !== file) throw Error(`${file} 的构建校验值无效`)
  const response = await fetch(link, {credentials: 'omit', signal: AbortSignal.timeout(20 * 60_000)})
  if (!response.ok || !response.body || !response.url.startsWith('https://')) throw Error(`${file} 无法从云盘下载`)
  const sha256 = createHash('sha256'), sha512 = createHash('sha512')
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    sha256.update(chunk)
    sha512.update(chunk)
  }
  if (!bytes || sha256.digest('hex') !== expected) throw Error(`${file} 的云盘内容与构建产物不一致`)
  return {file, link, bytes, sidecar, sha512: sha512.digest('base64')}
}

// 所有公开下载先和同一流水线的构建证据比对，再写更新源。
const verified = {}
for (const [platform, {evidence, links}] of Object.entries(platforms)) {
  if (readFileSync(join(evidence, 'version.txt'), 'utf8').trim() !== version) throw Error(`${platform} 构建证据版本不符`)
  verified[platform] = await Promise.all(names[platform].map(file => verify(evidence, file, links[file])))
}
const macFeed = platforms.macos && join(platforms.macos.evidence, 'publish', 'nightly-mac.yml')
if (macFeed) {
  const zip = verified.macos[1]
  const hashes = [...readFileSync(macFeed, 'utf8').matchAll(/^\s*sha512: (\S+)\s*$/gm)].map(match => match[1])
  if (!hashes.length || hashes.some(hash => hash !== zip.sha512)) throw Error('macOS 更新元数据与已核对的 ZIP 不符')
}

const key = readFileSync(0)
function stage(mode, ...args) {
  const writer = new URL('../tools/release/desktop-update-source.mjs', import.meta.url)
  execFileSync(process.execPath, [fileURLToPath(writer), mode, repository, version, ...args], {input: key, stdio: ['pipe', 'inherit', 'inherit']})
}

for (const platform of ['windows', 'linux']) {
  if (!verified[platform]) continue
  const [{file, bytes, sidecar, link, sha512}] = verified[platform]
  stage(platform, '-', file, String(bytes), sidecar, link, `sha512=${sha512}`)
}
if (macFeed) {
  const [dmg, zip] = verified.macos
  // 0.2.206 起的 macOS 客户端读签名清单（审计 U1）；yml 留给更早的 nightly。
  stage('mac', '-', zip.file, String(zip.bytes), zip.sidecar, zip.link, `sha512=${zip.sha512}`)
  stage('feed', 'mac-arm64', macFeed, `${zip.file}=${zip.link}`)
  stage('download', dmg.file, dmg.sidecar, dmg.link)
}
// 主页下载区的固定入口改指到本次已核对的安装包（Windows exe、macOS DMG、Linux AppImage）。本次没有的平台保持上一版。
const installers = {windows: verified.windows?.[0], macos: verified.macos?.[0], linux: verified.linux?.[0]}
const mapFile = join(repository, 'nginx/tokenworks-updates-map.conf')
let map = readFileSync(mapFile, 'utf8')
for (const [platform, installer] of Object.entries(installers)) {
  if (installer) map = setDownloadRedirect(map, nightlyDownloadRoutes[platform], installer.link)
}
writeFileSync(mapFile, map)
console.log(`nightly ${version} 已写入本地更新源，请核对改动后由负责人发布。`)
