#!/usr/bin/env node
// 只读核对：公开下载地址发出去的文件是否还是发版时的那一份，签名清单是否快到期（审计 11-28 N2、N3）。
//
//   node tools/release/verify-published-downloads.mjs <tokenworks-updates 检出> [--days 30] [--dry-run | --no-download] [--channels stable]
//
// 云盘分享直链按路径指向 TokenWorks/<版本>/<文件>，Runner 的 rclone 凭据在发版之后仍能改写这些路径；发版时
// ci/release-desktop.sh 只核对一次。本工具按更新仓库里已发布的内容重新核对：
//   - 跳转表里三个固定下载入口（stable/download/…），以及当前正式版签名清单（static/desktop/stable/latest-*.json，
//     0.2.206 起的新域名那份在 static/desktop-tw/stable/）和 yml（mac-arm64/stable-mac.yml、linux-x64/stable-linux.yml）里的安装包；
//   - 两个域名的签名清单必须成对、除地址前缀外逐字段相同，地址各在自己的前缀下；
//   - 期望的校验值取自签名清单（先用仓库里的公钥验签）、签名的迁移清单和 static/ 下的 .sha256，几处不一致也算问题；
//   - 每个公开地址先不跟随跳转取一次，核对 nginx 实际 302 的目标与跳转表一致；每个云盘直链再整个下载一遍
//     （只走 HTTPS，边下边算 SHA-256／SHA-512，不落盘、不整个读进内存）与期望值比对；
//   - 更新清单、迁移清单、签名配置清单剩余有效期不足 --days 天（默认 30）的列出来。
// 有问题时退出码为 1。--dry-run 只列计划、做本地检查，不联网；--no-download 只查有效期。
//
// 只用公开地址，不需要也不要用任何凭据。由负责人在自己的电脑或 nginx 主机上定时运行（见 docs/ops/UPDATES-SERVER.md），
// 不要放进 CI：Runner 上有能改写云盘的 rclone 凭据，同一台机器自己查自己没有意义。
import {createHash, createPublicKey, verify} from 'node:crypto'
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {downloadRoutes, parseUpdateMap} from './update-map.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const publicOrigin = 'https://id.ustc.edu.cn'
// 前置代理去掉 /doc 后交给 nginx 的 location ^~ /claude/tokenworks-updates/（部署手册 §7.1）。
const legacyPrefix = `${publicOrigin}/doc`
// 新底座更新源的两个公开地址，nginx 都内部改写到 /claude/tokenworks-updates/desktop/（部署手册 §7.6、UPDATES-SERVER.md）：
// id 那份给 0.2.205 及更早的客户端，新域名那份给 0.2.206 起的客户端（edition/publisher/desktop-updates.json）。
export const desktopFeeds = [
  {origin: publicOrigin, publicPath: '/tokenworks/desktop/', dir: 'static/desktop'},
  {origin: 'https://tokenworks.ustc.edu.cn', publicPath: '/desktop/', dir: 'static/desktop-tw'},
]
const desktopRoute = '/claude/tokenworks-updates/desktop/'
// 无头 Runtime 的更新源（tools/release/runtime-update-source.mjs）：只有新域名这一个公开地址，nginx 把 /runtime/ 内部改写到
// /claude/tokenworks-updates/runtime/，包同样经跳转表指向云盘。
const runtimeFeed = {origin: 'https://tokenworks.ustc.edu.cn', publicPath: '/runtime/', dir: 'static/runtime'}
const runtimeRoute = '/claude/tokenworks-updates/runtime/'
const day = 864e5

const readJSON = path => JSON.parse(readFileSync(path, 'utf8'))
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex')
function rawKey(base64) {
  const raw = Buffer.from(base64, 'base64')
  if (raw.length !== 32) throw Error('公钥不是 32 字节的 Ed25519 公钥')
  return createPublicKey({key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki'})
}
function signedBy(document, signatureText, keys) {
  const text = String(signatureText).trim(), signature = Buffer.from(text, 'base64')
  if (signature.length !== 64) return false
  return keys.some(key => { try { return verify(null, document, key, signature) } catch { return false } })
}

/** Public keys the clients ship with, read from this repository (tests pass their own). */
export function repositoryKeys(repoRoot = root) {
  const desktop = readJSON(join(repoRoot, 'edition/publisher/desktop-updates.json'))
  const content = readJSON(join(repoRoot, 'edition/publisher/publisher-bootstrap.json')).contentUpdates
  // 公钥还没生成时（edition/publisher/runtime-updates.json 的 publicKey 为 null）为空：清单验不过签，按问题报出来。
  const runtime = readJSON(join(repoRoot, 'edition/publisher/runtime-updates.json'))
  return {
    desktop: [desktop.publicKey, desktop.backupPublicKey].filter(Boolean).map(rawKey),
    runtime: [runtime.publicKey, runtime.backupPublicKey].filter(Boolean).map(rawKey),
    // 迁移清单与旧更新源（0.2.109 及更早）用的公钥。
    legacy: [readJSON(join(repoRoot, 'edition/desktop/windows-updates.json')).publicKey,
      readJSON(join(repoRoot, 'edition/desktop/linux-updates.json')).publicKey].map(rawKey),
    content: [createPublicKey(content.publicKey)],
  }
}

function readSha256File(path, fileName) {
  if (!existsSync(path)) return undefined
  const match = /^([0-9a-f]{64}) [ *]?(\S+)\s*$/.exec(readFileSync(path, 'utf8').trim())
  if (!match || match[2] !== fileName) throw Error(`${path} 不是 ${fileName} 的 SHA-256 校验文件`)
  return match[1]
}

// electron-updater 的 yml 只有固定几项，按行取即可，不引入 YAML 依赖。
function readUpdaterYml(path) {
  const text = readFileSync(path, 'utf8')
  const field = name => text.match(new RegExp(`^${name}: '?([^'\\n]*?)'?$`, 'm'))?.[1]
  const size = text.match(/^ {4}size: (\d+)$/m)?.[1]
  return {version: field('version'), path: field('path'), sha512: field('sha512'), bytes: size === undefined ? undefined : Number(size)}
}

function daysLeft(expiresAt, now) {
  const time = Date.parse(expiresAt ?? '')
  return Number.isFinite(time) ? (time - now) / day : undefined
}

/**
 * Build the plan from a tokenworks-updates checkout without touching the network.
 * Returns {targets, expiry, problems, manifestProblems}: problems are about the downloads (map, expected hashes);
 * manifestProblems about the signed manifests (signature, expiry). Each target is one cloud link with the public URLs
 * that lead to it.
 */
export function planPublished(updatesRepo, {keys = repositoryKeys(), channels = ['stable'], days = 30, now = Date.now()} = {}) {
  const problems = [], manifestProblems = [], expiry = []
  const map = parseUpdateMap(readFileSync(join(updatesRepo, 'nginx/tokenworks-updates-map.conf'), 'utf8'))
  const targets = new Map()   // cloud link → {link, fileName, publicURLs:Set, expect:{sha256:Map, sha512:Map, bytes:Map}}
  const target = (link, fileName) => {
    if (!targets.has(link)) targets.set(link, {link, fileNames: new Set(), publicURLs: new Set(), sha256: new Map(), sha512: new Map(), bytes: new Map()})
    const entry = targets.get(link)
    if (fileName) entry.fileNames.add(fileName)
    return entry
  }
  const expect = (entry, kind, value, source) => { if (value !== undefined && value !== null) entry[kind].set(source, kind === 'sha256' ? String(value).toLowerCase() : value) }
  const routeOf = url => {
    const parsed = new URL(url)
    if (parsed.search || parsed.hash) return undefined
    for (const feed of desktopFeeds) {
      if (parsed.origin === feed.origin && parsed.pathname.startsWith(feed.publicPath)) return desktopRoute + parsed.pathname.slice(feed.publicPath.length)
    }
    if (parsed.origin === runtimeFeed.origin && parsed.pathname.startsWith(runtimeFeed.publicPath)) return runtimeRoute + parsed.pathname.slice(runtimeFeed.publicPath.length)
    if (parsed.origin === publicOrigin && parsed.pathname.startsWith('/doc/claude/tokenworks-updates/')) return parsed.pathname.slice('/doc'.length)
    return undefined
  }
  const sha256Files = (relative, fileName) => {
    const path = join(updatesRepo, 'static', relative, `${fileName}.sha256`)
    try { return readSha256File(path, fileName) } catch (error) { problems.push(error.message); return undefined }
  }
  const addRelease = (url, fileName, version, source, values, sidecarDir = `desktop/stable/${version}`) => {
    const route = routeOf(url)
    if (!route) { problems.push(`${source}：${fileName} 的下载地址不在更新路径下：${url}`); return }
    const link = map.get(route)
    if (!link) { problems.push(`${source}：跳转表里没有 ${route}`); return }
    const entry = target(link, fileName)
    entry.publicURLs.add(url)
    expect(entry, 'sha256', values.sha256, source)
    expect(entry, 'sha512', values.sha512, source)
    expect(entry, 'bytes', values.bytes, source)
    if (version) expect(entry, 'sha256', sha256Files(sidecarDir, fileName), `static/${sidecarDir}/${fileName}.sha256`)
  }

  // 1. 新底座当前正式版：两个域名各一份签名清单（Windows、Linux，0.2.206 起还有 macOS）与两边共用的 electron-updater yml。
  const desktopDir = join(updatesRepo, 'static/desktop/stable')
  const manifestNames = new Set()
  for (const feed of desktopFeeds) {
    const dir = join(updatesRepo, feed.dir, 'stable')
    if (existsSync(dir)) for (const name of readdirSync(dir)) if (/^latest-[a-z0-9-]+\.json$/.test(name)) manifestNames.add(name)
  }
  let stableVersion
  // 去掉地址后比较：两份清单只允许 url、sha256Url 不同。
  const withoutURLs = manifest => JSON.stringify({...manifest, artifacts: (manifest.artifacts ?? []).map(({url: _url, sha256Url: _sha256Url, ...rest}) => rest)})
  for (const name of [...manifestNames].sort()) {
    const copies = []
    for (const feed of desktopFeeds) {
      const relative = `${feed.dir}/stable/${name}`
      const path = join(updatesRepo, relative)
      if (!existsSync(path)) { manifestProblems.push(`${relative} 不存在：${feed.origin}${feed.publicPath} 的客户端收不到这一项更新`); continue }
      const document = readFileSync(path)
      const signature = existsSync(`${path}.sig`) ? readFileSync(`${path}.sig`, 'utf8') : ''
      if (!signedBy(document, signature, keys.desktop)) { manifestProblems.push(`${relative} 的签名无效，不用它的校验值`); continue }
      const manifest = JSON.parse(document.toString('utf8'))
      copies.push({relative, manifest})
      expiry.push({name: relative, expiresAt: manifest.expiresAt, signed: true})
      if (manifest.target === 'windows-amd64' && feed === desktopFeeds[0]) stableVersion = manifest.version
      const prefix = `${feed.origin}${feed.publicPath}stable/`
      for (const artifact of Array.isArray(manifest.artifacts) ? manifest.artifacts : []) {
        // 客户端只接受与清单同前缀的安装包；地址写成另一个域名，读这份清单的客户端就装不上。
        if (!String(artifact.url).startsWith(prefix) || !String(artifact.sha256Url).startsWith(prefix)) manifestProblems.push(`${relative}：${artifact.fileName} 的地址不在 ${prefix} 下`)
        addRelease(artifact.url, artifact.fileName, manifest.version, `${relative}（签名）`, {sha256: artifact.sha256, sha512: artifact.sha512, bytes: artifact.bytes})
      }
    }
    if (copies.length === 2 && withoutURLs(copies[0].manifest) !== withoutURLs(copies[1].manifest)) {
      manifestProblems.push(`${copies[0].relative} 与 ${copies[1].relative} 除地址外不一致（版本 ${copies[0].manifest.version} / ${copies[1].manifest.version}）`)
    }
  }
  for (const [folder, yml] of [['mac-arm64', 'stable-mac.yml'], ['linux-x64', 'stable-linux.yml']]) {
    const path = join(desktopDir, folder, yml)
    if (!existsSync(path)) continue
    const feed = readUpdaterYml(path)
    if (!feed.path || !feed.sha512) { problems.push(`static/desktop/stable/${folder}/${yml} 缺少 path 或 sha512`); continue }
    // yml 里是相对地址，两个域名共用这一份。
    for (const {origin, publicPath} of desktopFeeds) {
      addRelease(`${origin}${publicPath}stable/${folder}/${feed.path}`, feed.path, undefined, `static/desktop/stable/${folder}/${yml}（未签名）`,
        {sha512: feed.sha512, bytes: feed.bytes})
    }
  }

  // 1b. 无头 Runtime：每个渠道一份签名清单（static/runtime/<渠道>/latest-runtime-linux-x64.json），包经跳转表指向云盘。
  for (const channel of channels) {
    const relative = `static/runtime/${channel}/latest-runtime-linux-x64.json`
    const path = join(updatesRepo, relative)
    if (!existsSync(path)) continue
    const document = readFileSync(path)
    const signature = existsSync(`${path}.sig`) ? readFileSync(`${path}.sig`, 'utf8') : ''
    if (!signedBy(document, signature, keys.runtime ?? [])) { manifestProblems.push(`${relative} 的签名无效，不用它的校验值`); continue }
    const manifest = JSON.parse(document.toString('utf8'))
    expiry.push({name: relative, expiresAt: manifest.expiresAt, signed: true})
    const prefix = `${runtimeFeed.origin}${runtimeFeed.publicPath}${channel}/`
    if (manifest.channel !== channel || manifest.target !== 'runtime-linux-x64') manifestProblems.push(`${relative}：渠道或目标不对（${manifest.channel}、${manifest.target}）`)
    for (const artifact of Array.isArray(manifest.artifacts) ? manifest.artifacts : []) {
      if (!String(artifact.url).startsWith(prefix) || !String(artifact.sha256Url).startsWith(prefix)) manifestProblems.push(`${relative}：${artifact.fileName} 的地址不在 ${prefix} 下`)
      addRelease(artifact.url, artifact.fileName, manifest.version, `${relative}（签名）`,
        {sha256: artifact.sha256, sha512: artifact.sha512, bytes: artifact.bytes}, `runtime/${channel}/${manifest.version}`)
    }
  }

  // 2. 迁移清单（签名）：109 用户从这里拿 201 起的安装包，条目带 sha256。
  const migrations = {}
  for (const channel of channels) {
    const path = join(updatesRepo, 'static', channel, 'latest-migration.json')
    if (!existsSync(path)) continue
    const relative = `static/${channel}/latest-migration.json`
    const document = readFileSync(path)
    const signature = existsSync(`${path}.sig`) ? readFileSync(`${path}.sig`, 'utf8') : ''
    if (!signedBy(document, signature, keys.legacy)) { manifestProblems.push(`${relative} 的签名无效`); continue }
    const manifest = JSON.parse(document.toString('utf8'))
    migrations[channel] = manifest
    expiry.push({name: relative, expiresAt: manifest.expiresAt, signed: true, inactive: manifest.state === 'off' ? '状态为 off' : undefined})
  }

  // 3. 三个固定下载入口：nginx 直接 302 到云盘直链，期望值按直链找（同一直链在版本路径上出现过、迁移清单里登记过）。
  const platformFile = {macos: v => `TokenWorks-${v}-mac-arm64.dmg`, windows: v => `TokenWorks-${v}-win-x64.exe`, linux: v => `TokenWorks-${v}-linux-x86_64.AppImage`}
  const migrationKey = {macos: 'macos-arm64', windows: 'windows-x64', linux: 'linux-x64'}
  for (const [platform, route] of Object.entries(downloadRoutes)) {
    const link = map.get(route)
    if (!link) { problems.push(`跳转表里没有固定下载入口 ${route}`); continue }
    const entry = target(link)
    entry.publicURLs.add(`${legacyPrefix}${route}`)
    for (const [other, otherLink] of map) {
      if (otherLink !== link || other === route) continue
      const [, prefix, version, fileName] = /^\/claude\/tokenworks-updates\/((?:desktop\/)?(?:stable|development|nightly))\/([^/]+)\/([^/]+)$/.exec(other) ?? []
      if (!fileName) continue
      entry.fileNames.add(fileName)
      if (/^\d/.test(version)) expect(entry, 'sha256', sha256Files(`${prefix}/${version}`, fileName), `static/${prefix}/${version}/${fileName}.sha256`)
    }
    const migration = migrations.stable?.artifacts?.[migrationKey[platform]]
    if (migration?.url === link) expect(entry, 'sha256', migration.sha256, 'static/stable/latest-migration.json（签名）'), expect(entry, 'bytes', migration.bytes, 'static/stable/latest-migration.json（签名）')
    // 直链没在任何版本路径上出现过（Mac DMG）：按当前正式版同平台安装包的 .sha256 推定，与迁移清单不一致时照样报出来。
    if (!entry.fileNames.size && stableVersion) {
      const fileName = platformFile[platform](stableVersion)
      entry.fileNames.add(fileName)
      expect(entry, 'sha256', sha256Files(`desktop/stable/${stableVersion}`, fileName), `static/desktop/stable/${stableVersion}/${fileName}.sha256（按当前正式版推定）`)
    }
  }

  for (const entry of targets.values()) {
    for (const kind of ['sha256', 'sha512', 'bytes']) {
      if (new Set(entry[kind].values()).size > 1) problems.push(`${[...entry.fileNames].join('、') || entry.link} 的 ${kind} 在各处不一致：${[...entry[kind]].map(([source, value]) => `${source}=${value}`).join('；')}`)
    }
    if (!entry.sha256.size && !entry.sha512.size) problems.push(`${[...entry.publicURLs].join('、')} 找不到期望的校验值`)
  }

  // 4. 其余要盯有效期的签名清单：签名配置（v2 与旧源）、旧更新源（0.2.109 及更早的客户端还在读）。
  for (const channel of channels) {
    for (const feed of ['v2', '']) {
      // 显示用的相对路径一律用 /（Windows 上 join 会给出反斜杠）。
      const relative = ['content', feed, channel, 'latest.json'].filter(Boolean).join('/')
      const path = join(updatesRepo, relative)
      if (!existsSync(path)) continue
      const envelope = readJSON(path)
      const payload = Buffer.from(envelope.payload ?? '', 'base64url')
      if (!signedBy(payload, Buffer.from(envelope.signature ?? '', 'base64url').toString('base64'), keys.content)) { manifestProblems.push(`${relative} 的签名无效`); continue }
      expiry.push({name: relative, expiresAt: JSON.parse(payload.toString('utf8')).expiresAt, signed: true})
    }
    for (const relative of [`static/${channel}/latest-windows-amd64.json`, `static/${channel}/latest-linux-x64.json`,
      `static/${channel}/tokenworks/latest-windows-amd64.json`, `static/${channel}/tokenworks/latest-linux-x64.json`]) {
      const path = join(updatesRepo, relative)
      if (!existsSync(path)) continue
      const document = readFileSync(path)
      const signature = existsSync(`${path}.sig`) ? readFileSync(`${path}.sig`, 'utf8') : ''
      if (!signedBy(document, signature, keys.legacy)) { manifestProblems.push(`${relative} 的签名无效`); continue }
      expiry.push({name: relative, expiresAt: JSON.parse(document.toString('utf8')).expiresAt, signed: true})
    }
  }
  for (const item of expiry) {
    item.daysLeft = daysLeft(item.expiresAt, now)
    if (item.daysLeft !== undefined && item.daysLeft < days && !item.inactive) {
      manifestProblems.push(item.daysLeft < 0 ? `${item.name} 已于 ${item.expiresAt} 过期` : `${item.name} 将于 ${item.expiresAt} 过期（剩 ${Math.floor(item.daysLeft)} 天，不足 ${days} 天）`)
    }
  }
  return {targets: [...targets.values()], expiry, problems, manifestProblems}
}

// 我们自己判定的失败（非 HTTPS、HTTP 状态不对、跳转过多）：重下一次结果也一样，不重试。
function definite(message) { return Object.assign(Error(message), {definite: true}) }

function httpsOnly(url) {
  if (new URL(url).protocol !== 'https:') throw definite(`只接受 HTTPS 地址：${url}`)
  return url
}

/** First hop only: the Location nginx answers for a public URL. */
async function firstRedirect(url, fetcher, timeoutMs) {
  const response = await fetcher(httpsOnly(url), {redirect: 'manual', signal: AbortSignal.timeout(timeoutMs)})
  await response.body?.cancel()
  if (![301, 302, 303, 307, 308].includes(response.status)) return {status: response.status}
  return {status: response.status, location: new URL(response.headers.get('location') ?? '', url).href}
}

/** Download following redirects (HTTPS only), hashing as it streams; nothing is kept. */
export async function hashURL(url, {fetch: fetcher = globalThis.fetch, timeoutMs = 60 * 60e3, maxRedirects = 5} = {}) {
  const signal = AbortSignal.timeout(timeoutMs)
  let current = httpsOnly(url)
  for (let hop = 0; ; hop++) {
    const response = await fetcher(current, {redirect: 'manual', signal})
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      if (hop >= maxRedirects) throw definite(`跳转次数过多：${url}`)
      current = httpsOnly(new URL(response.headers.get('location') ?? '', current).href)
      continue
    }
    if (response.status !== 200 || !response.body) { await response.body?.cancel(); throw definite(`HTTP ${response.status}：${current}`) }
    const sha256 = createHash('sha256'), sha512 = createHash('sha512')
    let bytes = 0
    for await (const chunk of response.body) { sha256.update(chunk); sha512.update(chunk); bytes += chunk.length }
    return {sha256: sha256.digest('hex'), sha512: sha512.digest('base64'), bytes, finalURL: current}
  }
}

/**
 * 下载中途断开（undici 的 terminated、ECONNRESET 之类）重下一次：云盘对几百 MB 的长下载偶尔会断，
 * 2026-11-29 第一次完整核对时 DMG 就断过一次，重下后一致。超时（默认一小时）和上面 definite 的失败不重试；
 * 哈希不符不是异常，根本不会走到这里，所以重试不会把被换掉的文件「试」成一致。
 */
export async function hashURLWithRetry(url, {retries = 1, log = () => {}, ...options} = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await hashURL(url, options) } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      if (error?.definite || timedOut || attempt >= retries) throw error
      log(`  下载中断（${error.message}），重下一次：${url}`)
    }
  }
}

/** Plan, then (unless dryRun / noDownload) check redirects and hashes. Returns {plan, results, problems}. */
export async function verifyPublished(updatesRepo, {fetch: fetcher = globalThis.fetch, dryRun = false, noDownload = false, log = console.log, timeoutMs, ...options} = {}) {
  const plan = planPublished(updatesRepo, options)
  const problems = noDownload ? [...plan.manifestProblems] : [...plan.manifestProblems, ...plan.problems]
  log('有效期：')
  for (const item of plan.expiry) {
    const left = item.daysLeft === undefined ? '没有 expiresAt' : `${item.expiresAt}，剩 ${Math.floor(item.daysLeft)} 天`
    log(`  ${item.name}：${left}${item.inactive ? `（${item.inactive}，不计）` : ''}`)
  }
  if (noDownload) return {plan, results: [], problems}
  log('下载核对：')
  for (const entry of plan.targets) {
    const want = [...new Set(entry.sha256.values())][0] ?? `sha512 ${[...new Set(entry.sha512.values())][0]}`
    log(`  ${[...entry.fileNames].join('、') || '（文件名未知）'}\n    云盘：${entry.link}\n    公开地址：${[...entry.publicURLs].join('\n              ')}\n    期望：${want}（${[...new Set([...entry.sha256.keys(), ...entry.sha512.keys()])].join('；')}）`)
  }
  if (dryRun) return {plan, results: [], problems}
  const results = []
  for (const entry of plan.targets) {
    const name = [...entry.fileNames].join('、') || entry.link
    for (const url of entry.publicURLs) {
      try {
        const hop = await firstRedirect(url, fetcher, 60e3)
        if (hop.location !== entry.link) problems.push(`${url} 跳到 ${hop.location ?? `HTTP ${hop.status}`}，跳转表写的是 ${entry.link}（服务器上的跳转表与更新仓库不一致）`)
      } catch (error) { problems.push(`${url} 访问失败：${error.message}`) }
    }
    try {
      const actual = await hashURLWithRetry(entry.link, {fetch: fetcher, log, ...(timeoutMs && {timeoutMs})})
      results.push({entry, actual})
      const mismatch = []
      for (const [source, value] of entry.sha256) if (value !== actual.sha256) mismatch.push(`SHA-256 ${actual.sha256}，${source} 为 ${value}`)
      for (const [source, value] of entry.sha512) if (value !== actual.sha512) mismatch.push(`SHA-512 与 ${source} 不符`)
      for (const [source, value] of entry.bytes) if (value !== actual.bytes) mismatch.push(`${actual.bytes} 字节，${source} 为 ${value}`)
      if (mismatch.length) problems.push(`${name}（${entry.link}）内容与发布时不一致：${mismatch.join('；')}`)
      else log(`  一致：${name}（${actual.bytes} 字节，SHA-256 ${actual.sha256}）`)
    } catch (error) { problems.push(`${name}（${entry.link}）下载失败：${error.message}`) }
  }
  return {plan, results, problems}
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    days: {type: 'string', default: '30'}, 'dry-run': {type: 'boolean', default: false}, 'no-download': {type: 'boolean', default: false},
    channels: {type: 'string', default: 'stable'}, help: {type: 'boolean', short: 'h', default: false},
  }})
  const days = Number(values.days)
  if (values.help || positionals.length !== 1 || !Number.isFinite(days) || days < 0) {
    console.error('用法：node tools/release/verify-published-downloads.mjs <tokenworks-updates 检出> [--days 30] [--dry-run | --no-download] [--channels stable[,development]]')
    process.exit(2)
  }
  const channels = values.channels.split(',').map(value => value.trim()).filter(Boolean)
  if (!channels.every(channel => ['stable', 'development'].includes(channel))) { console.error('--channels 只能是 stable、development'); process.exit(2) }
  const {problems} = await verifyPublished(resolve(positionals[0]), {days, channels, dryRun: values['dry-run'], noDownload: values['no-download']})
  if (problems.length) {
    console.error(`\n发现 ${problems.length} 个问题：`)
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  console.log('\n没有发现问题。')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exit(1) })
}
