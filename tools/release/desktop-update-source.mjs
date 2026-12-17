#!/usr/bin/env node
// 把新底座（0.2.201 起）的一个正式版写进 tokenworks-updates，由 ci/release-desktop.sh 调用，不提交。安装包本体在科大云盘，
// 由 nginx 跳转表 302 过去（与旧更新源相同）；已发布的跳转行不改。
//
// 两个公开地址并行发布同一个版本（docs/ops/UPDATES-SERVER.md「2026-11-30」）：0.2.205 及更早的客户端读
// https://id.ustc.edu.cn/tokenworks/desktop（static/desktop/），0.2.206 起读 edition/publisher/desktop-updates.json 的
// https://tokenworks.ustc.edu.cn/desktop（签名清单在 static/desktop-tw/，其余文件与 id 共用 static/desktop/）。
// 客户端只接受与清单同前缀的安装包，所以每份签名清单写两份，只差地址前缀，同一把私钥签。
//
// Windows（学校 Ed25519 签名清单，客户端见 edition/plugins/tokenworks-desktop/lib/software-update-*.mjs）：
//   security find-generic-password -a tokenworks -s tokenworks-sparkle-key -w |
//     node tools/release/desktop-update-source.mjs windows <更新仓库> <版本> - <exe 文件名> <字节数> <.sha256 内容> <云盘下载地址> \
//       [sha512=<base64>] [<exe 文件名>.blockmap=<云盘下载地址>]
//   两项都给时 0.2.204 起的客户端做差异下载：sha512 签进清单（electron-updater 用它校验拼好的安装包，旧客户端忽略），
//   blockmap 经跳转表放在安装包旁边（<安装包地址>.blockmap）。
//
// Linux（同一把 Ed25519 私钥签名的 latest-linux-x64.json，含有效期；客户端核对 SHA-256 与字节数后才替换 AppImage）：
//   security find-generic-password -a tokenworks -s tokenworks-sparkle-key -w |
//     node tools/release/desktop-update-source.mjs linux <更新仓库> <版本> - <AppImage 文件名> <字节数> <.sha256 内容> <云盘下载地址> [sha512=<base64>]
//   sha512 取自同一次构建的 stable-linux.yml：electron-updater 用它核对已下载的 AppImage，没有就每次启动重新下载。
//   带此改动的版本起，Linux 客户端只认签名清单；更早的 Linux 客户端仍读下面 feed 写的 stable-linux.yml，过渡期两者都发布。
//
// macOS（0.2.206 起；同一把私钥签名的 latest-darwin-arm64.json，含有效期。Squirrel.Mac 只查新包的代码签名，
// 不签名的 yml 可以把旧的已公证包标成更高版本发出去，见审计 2026-11-24 U1）：
//   security find-generic-password -a tokenworks -s tokenworks-sparkle-key -w |
//     node tools/release/desktop-update-source.mjs mac <更新仓库> <版本> - <zip 文件名> <字节数> <.sha256 内容> <云盘下载地址> \
//       sha512=<base64> [<zip 文件名>.blockmap=<云盘下载地址>]
//   sha512 必填（MacUpdater 用它核对下载和缓存的 zip），取自同一次构建的 stable-mac.yml。zip 与 blockmap 放在
//   <通道>/mac-arm64/ 下，与 feed 写的地址相同：旧版本的 blockmap 都在那里，客户端拿它做差异下载。
//
// macOS 0.2.205 及更早、Linux 旧客户端（electron-updater 的 yml，由构建生成，含 SHA-512；yml 原样发布，不签名）：
//   node tools/release/desktop-update-source.mjs feed <更新仓库> <版本> <mac-arm64|linux-x64> <yml 文件> <文件名>=<云盘下载地址>...
//   yml 引用的每个文件都要给出下载地址；Mac 另给 zip 的 .blockmap（差异下载用，可缺省）。yml 里是相对地址，两个域名共用。
//
// 把 id 上已发布的签名清单补到新域名（上线新域名时补 0.2.205 用；之后的发版上面三种模式已经两边都写）：
//   security find-generic-password -a tokenworks -s tokenworks-sparkle-key -w |
//     node tools/release/desktop-update-source.mjs mirror <更新仓库> <版本> -
//   读 static/desktop/<渠道>/latest-*.json，验签、核对版本和地址前缀后只换前缀重签，发布时间与有效期不变。
import {createPrivateKey, createPublicKey, sign, verify} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {basename, join} from 'node:path'
import {addImmutableRedirect} from './update-map.mjs'
import {desktopUpdateConfig} from '../build/desktop-identity.mjs'
import {compareSoftwareVersions, softwareUpdateSource, verifiedSoftwareRelease} from '../../edition/shared/software-update-protocol.mjs'

// 0.2.205 及更早的客户端内置 id 地址；0.2.206 起内置 desktop-updates.json 的 baseURL。
const feeds = [
  {baseURL: 'https://id.ustc.edu.cn/tokenworks/desktop', dir: 'static/desktop'},
  {baseURL: 'https://tokenworks.ustc.edu.cn/desktop', dir: 'static/desktop-tw'},
]
// 两台 nginx 都把公开路径（id 的 /tokenworks/desktop/、tokenworks.ustc.edu.cn 的 /desktop/）内部改写到
// /claude/tokenworks-updates/desktop/（部署手册 §7.6、UPDATES-SERVER.md），跳转表按改写后的路径匹配，两边同一张表。
const mapPrefix = '/claude/tokenworks-updates/desktop'
// 90 天：过期的清单客户端不接受，旧清单最多被重放这么久。三个月内没有新的正式版时，重新发布当前版本续期。
const manifestValidDays = 90
const panLink = /^https:\/\/pan\.ustc\.edu\.cn\/seafile\/seafhttp\/f\/[0-9a-f]+\/$/
const [mode, repo, version, ...rest] = process.argv.slice(2)

function usage() {
  console.error('用法：desktop-update-source.mjs windows <更新仓库> <版本> <私钥|-> <exe> <字节数> <.sha256 内容> <下载地址> [sha512=<base64>] [<exe>.blockmap=<下载地址>]\n' +
    '      desktop-update-source.mjs linux <更新仓库> <版本> <私钥|-> <AppImage> <字节数> <.sha256 内容> <下载地址> [sha512=<base64>]\n' +
    '      desktop-update-source.mjs mac <更新仓库> <版本> <私钥|-> <zip> <字节数> <.sha256 内容> <下载地址> sha512=<base64> [<zip>.blockmap=<下载地址>]\n' +
    '      desktop-update-source.mjs feed <更新仓库> <版本> <mac-arm64|linux-x64> <yml> <文件名>=<下载地址>...\n' +
    '      desktop-update-source.mjs mirror <更新仓库> <版本> <私钥|->\n' +
    '      desktop-update-source.mjs download <更新仓库> <nightly 版本> <DMG 文件名> <.sha256 内容> <下载地址>')
  process.exit(2)
}
if (!repo || !/^0\.(?:2\.2\d\d|3\.[1-9]\d*)(?:-nightly\.\d{8}\.[1-9]\d*)?$/.test(version ?? '')) usage()
const channel = version.includes('-') ? 'nightly' : 'stable'
const artifactPrefix = channel === 'nightly' ? 'TokenWorks-Nightly' : 'TokenWorks'
const config = desktopUpdateConfig(channel)
// stable 测试可用临时公钥，nightly 测试走独立公钥配置。
const publicKey = (channel === 'stable' ? process.env.DESKTOP_UPDATE_TEST_PUBLIC_KEY : undefined) ?? config.publicKey
// 备用公钥（只有正式版有）：私钥离线保存，只在主私钥丢失或泄露时用。0.2.206 起的客户端两把都认。
const backupPublicKey = publicKey === config.publicKey ? config.backupPublicKey : undefined
if (config.baseURL !== feeds.at(-1).baseURL) throw Error(`desktop-updates.json 的 baseURL 应为 ${feeds.at(-1).baseURL}：${config.baseURL}`)

function addRedirect(relative, link) {
  if (!panLink.test(link)) throw Error(`下载地址不是云盘分享地址：${link}`)
  const path = join(repo, 'nginx/tokenworks-updates-map.conf')
  const map = readFileSync(path, 'utf8')
  const next = addImmutableRedirect(map, `${mapPrefix}/${relative}`, link)
  if (next !== map) writeFileSync(path, next)
}
function writeFile(relative, content) {
  const path = join(repo, relative)
  mkdirSync(join(path, '..'), {recursive: true})
  writeFileSync(path, content)
}
/** 两个地址共用的文件（.sha256、yml）：只写 static/desktop/，新域名的同步脚本从这里取。 */
const writeStatic = (relative, content) => writeFile(`static/desktop/${relative}`, content)

function signingKey(keyFile) {
  // security -w 对含换行的值输出十六进制：还原成 PEM。私钥不落盘。
  let pem = readFileSync(keyFile === '-' ? 0 : keyFile, 'utf8').trim()
  if (/^[0-9a-f]+$/i.test(pem)) pem = Buffer.from(pem, 'hex').toString('utf8')
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw Error('更新签名私钥应为 Ed25519')
  const signer = createPublicKey(key).export({format: 'der', type: 'spki'}).subarray(-32).toString('base64')
  if (signer === backupPublicKey) console.error('注意：正在用备用私钥签名。0.2.205 及更早的客户端不认这把密钥，收不到这次更新。')
  else if (signer !== publicKey) throw Error('私钥与安装包里的公钥（edition/publisher/desktop-updates.json）不匹配')
  return key
}
const iso = date => date.toISOString().replace(/\.\d+Z$/, 'Z')

function checkLatest(relative, readVersion, dirs = ['static/desktop']) {
  if (channel !== 'nightly') return
  for (const dir of dirs) {
    let body
    try { body = readFileSync(join(repo, dir, relative), 'utf8') }
    catch (error) { if (error.code === 'ENOENT') continue; throw error }
    if (compareSoftwareVersions(version, readVersion(body)) < 0) throw Error('nightly 更新源已有更高版本')
  }
}
const checkLatestManifest = name => checkLatest(`${channel}/${name}`, body => JSON.parse(body).version, feeds.map(feed => feed.dir))

const formats = {'windows-amd64': 'nsis', 'linux-x64': 'appimage', 'darwin-arm64': 'mac-zip'}
/**
 * 每个公开地址写一份签名清单：artifacts 里的 url、sha256Url 由 <地址>/<artifactPath> 拼出，其余字段两份相同。
 * 写之前用客户端自己的校验核对：读那个地址的客户端（0.2.201 之前没有）必须接受它。
 */
function publishManifest(manifest, artifactPath, key, targets = feeds) {
  const name = `latest-${manifest.target}.json`
  for (const feed of targets) {
    const url = `${feed.baseURL}/${channel}/${artifactPath}`
    const document = {...manifest, artifacts: manifest.artifacts.map(artifact => ({...artifact, url, sha256Url: `${url}.sha256`}))}
    const text = Buffer.from(JSON.stringify(document, null, 2) + '\n')
    const signature = Buffer.from(sign(null, text, key).toString('base64') + '\n')
    const source = softwareUpdateSource({manifestURL: `${feed.baseURL}/${channel}/${name}`, publicKey, backupPublicKey, distribution: config.distribution})
    const release = verifiedSoftwareRelease(text, signature, {source, selectedChannel: channel, currentVersion: '0.2.200', highestVersion: null})
    if (!release.available || release.format !== formats[manifest.target]) throw Error(`读 ${feed.baseURL} 的客户端不会把这份清单当作可安装的更新`)
    writeFile(`${feed.dir}/${channel}/${name}`, text)
    writeFile(`${feed.dir}/${channel}/${name}.sig`, signature)
  }
}

/** 解析安装包之后的 <名>=<值> 参数，只认 allowed 里的名字；sha512 须为 64 字节的 base64。 */
function extraArguments(extras, allowed) {
  const extra = new Map(extras.map(spec => { const at = spec.indexOf('='); return at < 1 ? usage() : [spec.slice(0, at), spec.slice(at + 1)] }))
  for (const name of extra.keys()) if (!allowed.includes(name)) throw Error(`不认识的参数：${name}`)
  const sha512 = extra.get('sha512')
  if (sha512 !== undefined && (Buffer.from(sha512, 'base64').length !== 64 || Buffer.from(sha512, 'base64').toString('base64') !== sha512)) {
    throw Error('sha512 应为 64 字节的 base64')
  }
  return extra
}

if (mode === 'windows') {
  const [keyFile, fileName, bytesText, sidecar, link, ...extras] = rest
  if (!link) usage()
  const extra = extraArguments(extras, ['sha512', `${fileName}.blockmap`])
  const sha512 = extra.get('sha512')
  const key = signingKey(keyFile)
  const bytes = Number(bytesText)
  const [sha256, sidecarName] = (sidecar ?? '').trim().split(/\s+/)
  if (fileName !== `${artifactPrefix}-${version}-win-x64.exe`) throw Error(`安装包文件名不对：${fileName}`)
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw Error(`字节数不对：${bytesText}`)
  if (!/^[a-f0-9]{64}$/.test(sha256?.toLowerCase() ?? '') || sidecarName !== fileName) throw Error('.sha256 内容应为「<sha256>  <文件名>」')
  checkLatestManifest('latest-windows-amd64.json')
  addRedirect(`${channel}/${version}/${fileName}`, link)
  const blockmap = extra.get(`${fileName}.blockmap`)
  if (blockmap !== undefined) addRedirect(`${channel}/${version}/${fileName}.blockmap`, blockmap)
  writeStatic(`${channel}/${version}/${fileName}.sha256`, `${sha256.toLowerCase()}  ${fileName}\n`)
  const published = new Date()
  publishManifest({
    schemaVersion: 1, distribution: config.distribution, channel, version, target: 'windows-amd64',
    publishedAt: iso(published), expiresAt: iso(new Date(published.getTime() + manifestValidDays * 864e5)),
    artifacts: [{flavor: 'offline', shell: 'electron', fileName, bytes, sha256: sha256.toLowerCase(), ...(sha512 ? {sha512} : {})}],
  }, `${version}/${fileName}`, key)
  console.log(`Windows ${version}（${(bytes / 2 ** 20).toFixed(0)} MB）`)
} else if (mode === 'linux') {
  const [keyFile, fileName, bytesText, sidecar, link, ...extras] = rest
  if (!link) usage()
  // electron-updater 核对已下载的 AppImage 只看 sha512：清单里没有它，下次启动就判定缓存无效、删掉重下，
  // 装不上时每次都要重新下载整个包。0.2.201 起的 Linux 客户端都接受这个可选字段。
  const sha512 = extraArguments(extras, ['sha512']).get('sha512')
  const key = signingKey(keyFile)
  const bytes = Number(bytesText)
  const [sha256, sidecarName] = (sidecar ?? '').trim().split(/\s+/)
  if (fileName !== `${artifactPrefix}-${version}-linux-x86_64.AppImage`) throw Error(`AppImage 文件名不对：${fileName}`)
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw Error(`字节数不对：${bytesText}`)
  if (!/^[a-f0-9]{64}$/.test(sha256?.toLowerCase() ?? '') || sidecarName !== fileName) throw Error('.sha256 内容应为「<sha256>  <文件名>」')
  checkLatestManifest('latest-linux-x64.json')
  addRedirect(`${channel}/${version}/${fileName}`, link)
  writeStatic(`${channel}/${version}/${fileName}.sha256`, `${sha256.toLowerCase()}  ${fileName}\n`)
  const published = new Date()
  publishManifest({
    schemaVersion: 1, distribution: config.distribution, channel, version, target: 'linux-x64',
    publishedAt: iso(published), expiresAt: iso(new Date(published.getTime() + manifestValidDays * 864e5)),
    artifacts: [{flavor: 'appimage', shell: 'electron', fileName, bytes, sha256: sha256.toLowerCase(), ...(sha512 ? {sha512} : {})}],
  }, `${version}/${fileName}`, key)
  console.log(`Linux ${version}（${(bytes / 2 ** 20).toFixed(0)} MB）`)
} else if (mode === 'mac') {
  const [keyFile, fileName, bytesText, sidecar, link, ...extras] = rest
  if (!link) usage()
  const extra = extraArguments(extras, ['sha512', `${fileName}.blockmap`])
  const sha512 = extra.get('sha512')
  if (!sha512) throw Error('macOS 清单必须带 sha512（取自同一次构建的 stable-mac.yml）')
  const key = signingKey(keyFile)
  const bytes = Number(bytesText)
  const [sha256, sidecarName] = (sidecar ?? '').trim().split(/\s+/)
  if (fileName !== `${artifactPrefix}-${version}-mac-arm64.zip`) throw Error(`zip 文件名不对：${fileName}`)
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw Error(`字节数不对：${bytesText}`)
  if (!/^[a-f0-9]{64}$/.test(sha256?.toLowerCase() ?? '') || sidecarName !== fileName) throw Error('.sha256 内容应为「<sha256>  <文件名>」')
  checkLatestManifest('latest-darwin-arm64.json')
  addRedirect(`${channel}/mac-arm64/${fileName}`, link)
  const blockmap = extra.get(`${fileName}.blockmap`)
  if (blockmap !== undefined) addRedirect(`${channel}/mac-arm64/${fileName}.blockmap`, blockmap)
  writeStatic(`${channel}/mac-arm64/${fileName}.sha256`, `${sha256.toLowerCase()}  ${fileName}\n`)
  const published = new Date()
  publishManifest({
    schemaVersion: 1, distribution: config.distribution, channel, version, target: 'darwin-arm64',
    publishedAt: iso(published), expiresAt: iso(new Date(published.getTime() + manifestValidDays * 864e5)),
    artifacts: [{flavor: 'zip', shell: 'electron', fileName, bytes, sha256: sha256.toLowerCase(), sha512}],
  }, `mac-arm64/${fileName}`, key)
  console.log(`macOS ${version}（${(bytes / 2 ** 20).toFixed(0)} MB）`)
} else if (mode === 'feed') {
  const [target, ymlFile, ...links] = rest
  const ymlName = {'mac-arm64': `${channel}-mac.yml`, 'linux-x64': channel === 'stable' ? 'stable-linux.yml' : undefined}[target]
  if (!ymlName || !ymlFile || !links.length) usage()
  if (basename(ymlFile) !== ymlName) throw Error(`${target} 的更新文件应为 ${ymlName}`)
  const yml = readFileSync(ymlFile, 'utf8')
  if (yml.match(/^version: (.+)$/m)?.[1].trim() !== version) throw Error(`${ymlName} 的版本不是 ${version}`)
  const referenced = new Set([...yml.matchAll(/^\s*-?\s*(?:url|path): (.+)$/gm)].map(match => match[1].trim()))
  const expected = target === 'mac-arm64' ? `${artifactPrefix}-${version}-mac-arm64.zip` : `${artifactPrefix}-${version}-linux-x86_64.AppImage`
  if (referenced.size !== 1 || !referenced.has(expected)) throw Error(`${ymlName} 应只引用 ${expected}：${[...referenced].join(', ')}`)
  const given = new Map(links.map(spec => { const at = spec.indexOf('='); return [spec.slice(0, at), spec.slice(at + 1)] }))
  if (!given.has(expected)) throw Error(`缺少 ${expected} 的下载地址`)
  for (const name of given.keys()) {
    if (name !== expected && name !== `${expected}.blockmap`) throw Error(`不属于 ${target} 更新的文件：${name}`)
  }
  checkLatest(`${channel}/${target}/${ymlName}`, body => body.match(/^version: (.+)$/m)?.[1].trim())
  for (const [name, link] of given) addRedirect(`${channel}/${target}/${name}`, link)
  writeStatic(`${channel}/${target}/${ymlName}`, yml)
  console.log(`${target} ${version}`)
} else if (mode === 'mirror') {
  const [keyFile] = rest
  if (!keyFile || rest.length !== 1) usage()
  const key = signingKey(keyFile)
  const [legacy] = feeds
  const trusted = [publicKey, backupPublicKey].filter(Boolean).map(value => createPublicKey({key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(value, 'base64')]), format: 'der', type: 'spki'}))
  let mirrored = 0
  for (const target of Object.keys(formats)) {
    const path = join(repo, legacy.dir, channel, `latest-${target}.json`)
    if (!existsSync(path)) continue
    const text = readFileSync(path), signature = Buffer.from(readFileSync(`${path}.sig`, 'utf8').trim(), 'base64')
    if (!trusted.some(publicKey => verify(null, text, publicKey, signature))) throw Error(`${legacy.dir}/${channel}/latest-${target}.json 验签失败`)
    const manifest = JSON.parse(text)
    if (manifest.version !== version || manifest.channel !== channel || manifest.target !== target || manifest.distribution !== config.distribution) {
      console.error(`跳过 ${target}：id 上的清单是 ${manifest.version}`)
      continue
    }
    const prefix = `${legacy.baseURL}/${channel}/`
    const paths = new Set(manifest.artifacts.map(artifact => {
      if (!artifact.url?.startsWith(prefix) || artifact.sha256Url !== `${artifact.url}.sha256`) throw Error(`${target} 清单的地址不在 ${prefix} 下`)
      return artifact.url.slice(prefix.length)
    }))
    if (manifest.artifacts.length !== 1 || paths.size !== 1) throw Error(`${target} 清单应只有一个安装包`)
    const {url: _url, sha256Url: _sha256Url, ...artifact} = manifest.artifacts[0]
    // id 那份不动；新域名那份除地址前缀外逐字段相同（发布时间、有效期都照抄）。
    publishManifest({...manifest, artifacts: [artifact]}, [...paths][0], key, feeds.slice(1))
    console.log(`${target} ${version} → ${feeds.at(-1).baseURL}`)
    mirrored++
  }
  if (!mirrored) throw Error(`static/desktop/${channel}/ 里没有 ${version} 的签名清单`)
} else if (mode === 'download' && channel === 'nightly') {
  const [fileName, sidecar, link] = rest
  const [sha256, sidecarName] = (sidecar ?? '').trim().split(/\s+/)
  if (fileName !== `${artifactPrefix}-${version}-mac-arm64.dmg` || sidecarName !== fileName || !/^[a-f0-9]{64}$/.test(sha256 ?? '')) usage()
  addRedirect(`${channel}/${version}/${fileName}`, link)
  writeStatic(`${channel}/${version}/${fileName}.sha256`, `${sha256}  ${fileName}\n`)
} else usage()
