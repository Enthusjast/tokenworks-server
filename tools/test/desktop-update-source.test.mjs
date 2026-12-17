import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {parseUpdateMap} from '../release/update-map.mjs'
import {nightlyBuildVersion} from '../build/desktop-identity.mjs'
import {softwareUpdateSource, verifiedSoftwareRelease} from '../../edition/shared/software-update-protocol.mjs'

const version = '0.2.201'
const link = id => `https://pan.ustc.edu.cn/seafile/seafhttp/f/${id}/`
const {privateKey, publicKey} = generateKeyPairSync('ed25519')
const raw = publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('base64')

function repository() {
  const repo = mkdtempSync(join(tmpdir(), 'tokenworks-desktop-feed-'))
  mkdirSync(join(repo, 'nginx'))
  writeFileSync(join(repo, 'nginx/tokenworks-updates-map.conf'), 'map $uri $tokenworks_update_redirect {\n    default "";\n}\n')
  return repo
}
const ID = 'https://id.ustc.edu.cn/tokenworks/desktop', TW = 'https://tokenworks.ustc.edu.cn/desktop'
// 两个公开地址的签名清单：0.2.205 及更早读 id，0.2.206 起读新域名。
const feeds = [[ID, 'static/desktop'], [TW, 'static/desktop-tw']]
/** 用读该地址的客户端的校验核对两份清单，返回各自的 release；两份除地址外逐字段相同。 */
function bothFeeds(repo, name, options) {
  const releases = feeds.map(([base, dir]) => {
    const body = readFileSync(join(repo, dir, 'stable', name)), signature = readFileSync(join(repo, dir, 'stable', `${name}.sig`))
    const source = softwareUpdateSource({manifestURL: `${base}/stable/${name}`, publicKey: raw, distribution: 'tokenworks-desktop'})
    // 另一个地址的客户端不接受这份清单（安装包不在它的前缀下）。
    const other = feeds.find(([b]) => b !== base)[0]
    const foreign = softwareUpdateSource({manifestURL: `${other}/stable/${name}`, publicKey: raw, distribution: 'tokenworks-desktop'})
    assert.throws(() => verifiedSoftwareRelease(body, signature, {source: foreign, selectedChannel: 'stable', ...options}), /untrusted-artifact/)
    return {manifest: JSON.parse(body), release: verifiedSoftwareRelease(body, signature, {source, selectedChannel: 'stable', ...options})}
  })
  const strip = manifest => ({...manifest, artifacts: manifest.artifacts.map(({url: _u, sha256Url: _s, ...rest}) => rest)})
  assert.deepEqual(strip(releases[0].manifest), strip(releases[1].manifest))
  for (const [index, [base]] of feeds.entries()) assert.ok(releases[index].release.artifact.url.startsWith(`${base}/stable/`))
  return releases.map(entry => entry.release)
}
const run = (args, input) => spawnSync(process.execPath, ['tools/release/desktop-update-source.mjs', ...args],
  {input, encoding: 'utf8', env: {...process.env, DESKTOP_UPDATE_TEST_PUBLIC_KEY: raw, TOKENWORKS_NIGHTLY_PUBLIC_KEY: raw}})

test('Windows manifest is signed for the desktop distribution and routes the installer through the map', () => {
  const repo = repository()
  try {
    const exe = `TokenWorks-${version}-win-x64.exe`, sha = 'a'.repeat(64)
    const pem = privateKey.export({format: 'pem', type: 'pkcs8'})
    const result = run(['windows', repo, version, '-', exe, '1234', `${sha}  ${exe}`, link('aa11')], pem)
    assert.equal(result.status, 0, result.stderr)
    const [release, latest] = bothFeeds(repo, 'latest-windows-amd64.json', {currentVersion: '0.2.200', highestVersion: null})
    assert.equal(release.artifact.url, `${ID}/stable/${version}/${exe}`)
    assert.equal(latest.artifact.url, `${TW}/stable/${version}/${exe}`)
    // 新域名目录里只有签名清单，其余文件两边共用 static/desktop/。
    assert.equal(existsSync(join(repo, `static/desktop-tw/stable/${version}`)), false)
    assert.equal(readFileSync(join(repo, `static/desktop/stable/${version}/${exe}.sha256`), 'utf8'), `${sha}  ${exe}\n`)
    const map = parseUpdateMap(readFileSync(join(repo, 'nginx/tokenworks-updates-map.conf'), 'utf8'))
    assert.equal(map.get(`/claude/tokenworks-updates/desktop/stable/${version}/${exe}`), link('aa11'))
    assert.equal(release.artifact.sha512, undefined)
    // 差异下载：SHA-512 签进清单，blockmap 放在安装包旁边。
    const sha512 = Buffer.alloc(64, 9).toString('base64')
    const next = '0.2.202', nextExe = `TokenWorks-${next}-win-x64.exe`
    const differential = run(['windows', repo, next, '-', nextExe, '1234', `${sha}  ${nextExe}`, link('bb22'), `sha512=${sha512}`, `${nextExe}.blockmap=${link('cc33')}`], pem)
    assert.equal(differential.status, 0, differential.stderr)
    for (const signed of bothFeeds(repo, 'latest-windows-amd64.json', {currentVersion: '0.2.201', highestVersion: null})) assert.equal(signed.artifact.sha512, sha512)
    assert.equal(parseUpdateMap(readFileSync(join(repo, 'nginx/tokenworks-updates-map.conf'), 'utf8'))
      .get(`/claude/tokenworks-updates/desktop/stable/${next}/${nextExe}.blockmap`), link('cc33'))
    assert.notEqual(run(['windows', repo, next, '-', nextExe, '1234', `${sha}  ${nextExe}`, link('bb22'), 'sha512=short'], pem).status, 0)
    assert.notEqual(run(['windows', repo, next, '-', nextExe, '1234', `${sha}  ${nextExe}`, link('bb22'), `other.blockmap=${link('cc33')}`], pem).status, 0)
    assert.notEqual(run(['windows', repo, '0.2.109', '-', exe, '1', `${sha}  ${exe}`, link('aa11')], pem).status, 0)
    assert.notEqual(run(['windows', repo, version, '-', 'Setup.exe', '1', `${sha}  Setup.exe`, link('aa11')], pem).status, 0)
  } finally { rmSync(repo, {recursive: true, force: true}) }
})

test('Linux manifest is signed with an expiry and binds the AppImage size and SHA-256', () => {
  const repo = repository()
  try {
    const appimage = `TokenWorks-${version}-linux-x86_64.AppImage`, sha = 'b'.repeat(64)
    const pem = privateKey.export({format: 'pem', type: 'pkcs8'})
    const sha512 = Buffer.alloc(64, 7).toString('base64')
    const result = run(['linux', repo, version, '-', appimage, '4321', `${sha}  ${appimage}`, link('dd44'), `sha512=${sha512}`], pem)
    assert.equal(result.status, 0, result.stderr)
    const manifest = JSON.parse(readFileSync(join(repo, 'static/desktop/stable/latest-linux-x64.json')))
    assert.ok(Date.parse(manifest.expiresAt) > Date.now())
    const [release, latest] = bothFeeds(repo, 'latest-linux-x64.json', {currentVersion: '0.2.200', highestVersion: null})
    assert.equal(latest.artifact.url, `${TW}/stable/${version}/${appimage}`)
    assert.equal(release.format, 'appimage')
    assert.deepEqual([release.artifact.bytes, release.artifact.sha256], [4321, sha])
    // electron-updater checks a downloaded AppImage by sha512 only; without it every start downloads again.
    assert.equal(manifest.artifacts[0].sha512, sha512)
    assert.equal(release.artifact.sha512, sha512)
    assert.equal(parseUpdateMap(readFileSync(join(repo, 'nginx/tokenworks-updates-map.conf'), 'utf8'))
      .get(`/claude/tokenworks-updates/desktop/stable/${version}/${appimage}`), link('dd44'))
    assert.notEqual(run(['linux', repo, version, '-', appimage, '4321', `${sha}  ${appimage}`, link('dd44'), 'sha512=short'], pem).status, 0)
    assert.notEqual(run(['linux', repo, version, '-', appimage, '4321', `${sha}  ${appimage}`, link('dd44'), `${appimage}.blockmap=${link('ee55')}`], pem).status, 0)
    assert.notEqual(run(['linux', repo, version, '-', 'TokenWorks.AppImage', '1', `${sha}  TokenWorks.AppImage`, link('dd44')], pem).status, 0)
  } finally { rmSync(repo, {recursive: true, force: true}) }
})

test('macOS manifest is signed with an expiry, binds the ZIP and its SHA-512, and keeps the feed\'s addresses', () => {
  const repo = repository()
  try {
    const zip = `TokenWorks-${version}-mac-arm64.zip`, sha = 'c'.repeat(64)
    const pem = privateKey.export({format: 'pem', type: 'pkcs8'})
    const sha512 = Buffer.alloc(64, 5).toString('base64')
    const result = run(['mac', repo, version, '-', zip, '5678', `${sha}  ${zip}`, link('ff66'), `sha512=${sha512}`, `${zip}.blockmap=${link('ab12')}`], pem)
    assert.equal(result.status, 0, result.stderr)
    assert.ok(Date.parse(JSON.parse(readFileSync(join(repo, 'static/desktop/stable/latest-darwin-arm64.json'))).expiresAt) > Date.now())
    const [release, latest] = bothFeeds(repo, 'latest-darwin-arm64.json', {currentVersion: '0.2.200', highestVersion: null})
    assert.equal(latest.artifact.url, `${TW}/stable/mac-arm64/${zip}`)
    assert.equal(release.format, 'mac-zip')
    assert.deepEqual([release.artifact.bytes, release.artifact.sha256, release.artifact.sha512], [5678, sha, sha512])
    assert.equal(release.artifact.url, `${ID}/stable/mac-arm64/${zip}`)
    assert.equal(readFileSync(join(repo, `static/desktop/stable/mac-arm64/${zip}.sha256`), 'utf8'), `${sha}  ${zip}\n`)
    const map = parseUpdateMap(readFileSync(join(repo, 'nginx/tokenworks-updates-map.conf'), 'utf8'))
    assert.equal(map.get(`/claude/tokenworks-updates/desktop/stable/mac-arm64/${zip}`), link('ff66'))
    assert.equal(map.get(`/claude/tokenworks-updates/desktop/stable/mac-arm64/${zip}.blockmap`), link('ab12'))
    // The feed for 0.2.205 and earlier writes the same redirects; publishing both is allowed.
    const dir = mkdtempSync(join(tmpdir(), 'tokenworks-yml-'))
    const yml = join(dir, 'stable-mac.yml')
    writeFileSync(yml, `version: ${version}\nfiles:\n  - url: ${zip}\n    sha512: ${sha512}\n    size: 5678\npath: ${zip}\nsha512: ${sha512}\n`)
    assert.equal(run(['feed', repo, version, 'mac-arm64', yml, `${zip}=${link('ff66')}`, `${zip}.blockmap=${link('ab12')}`]).status, 0)
    rmSync(dir, {recursive: true, force: true})
    assert.notEqual(run(['mac', repo, version, '-', zip, '5678', `${sha}  ${zip}`, link('ff66')], pem).status, 0)
    assert.notEqual(run(['mac', repo, version, '-', zip, '5678', `${sha}  ${zip}`, link('ff66'), 'sha512=short'], pem).status, 0)
    assert.notEqual(run(['mac', repo, version, '-', `TokenWorks-${version}-mac-arm64.dmg`, '1', `${sha}  x`, link('ff66'), `sha512=${sha512}`], pem).status, 0)
  } finally { rmSync(repo, {recursive: true, force: true}) }
})

test('macOS and Linux feeds publish the built yml and route only the files it names', () => {
  const repo = repository()
  try {
    const zip = `TokenWorks-${version}-mac-arm64.zip`
    const dir = mkdtempSync(join(tmpdir(), 'tokenworks-yml-'))
    const yml = join(dir, 'stable-mac.yml')
    writeFileSync(yml, `version: ${version}\nfiles:\n  - url: ${zip}\n    sha512: x\n    size: 1\npath: ${zip}\nsha512: x\n`)
    assert.equal(run(['feed', repo, version, 'mac-arm64', yml, `${zip}=${link('bb22')}`, `${zip}.blockmap=${link('cc33')}`]).status, 0)
    assert.equal(readFileSync(join(repo, 'static/desktop/stable/mac-arm64/stable-mac.yml'), 'utf8'), readFileSync(yml, 'utf8'))
    const map = parseUpdateMap(readFileSync(join(repo, 'nginx/tokenworks-updates-map.conf'), 'utf8'))
    assert.equal(map.get(`/claude/tokenworks-updates/desktop/stable/mac-arm64/${zip}.blockmap`), link('cc33'))
    assert.notEqual(run(['feed', repo, version, 'mac-arm64', yml, `other.zip=${link('dd44')}`]).status, 0)
    assert.notEqual(run(['feed', repo, '0.2.202', 'mac-arm64', yml, `${zip}=${link('bb22')}`]).status, 0)
    assert.notEqual(run(['feed', repo, version, 'linux-x64', yml, `${zip}=${link('bb22')}`]).status, 0)
    rmSync(dir, {recursive: true, force: true})
  } finally { rmSync(repo, {recursive: true, force: true}) }
})

test('nightly feeds remain isolated and reject late publishes from old pipelines', () => {
  const repo = repository()
  try {
    const build = nightlyBuildVersion('0.2.204', {CI_PIPELINE_CREATED_AT: '2026-11-19T01:30:00+08:00', CI_PIPELINE_IID: '20'})
    assert.equal(build, '0.2.204-nightly.20261118.20')
    const previous = '0.2.204-nightly.20261118.19'
    const pem = privateKey.export({format: 'pem', type: 'pkcs8'})
    const sha = 'f'.repeat(64)
    const windows = (version, id) => {
      const exe = `TokenWorks-Nightly-${version}-win-x64.exe`
      return run(['windows', repo, version, '-', exe, '1234', `${sha}  ${exe}`, link(id)], pem)
    }
    const result = windows(build, 'aa11')
    assert.equal(result.status, 0, result.stderr)
    assert.match(windows(previous, 'bb22').stderr, /已有更高版本/u)
    assert.equal(existsSync(join(repo, 'static/desktop/stable')), false)
    const root = join(repo, 'static/desktop/nightly')
    const body = readFileSync(join(root, 'latest-windows-amd64.json'))
    const signature = readFileSync(join(root, 'latest-windows-amd64.json.sig'))
    const options = {publicKey: raw, distribution: 'tokenworks-desktop-nightly'}
    const base = TW
    assert.ok(existsSync(join(repo, 'static/desktop-tw/nightly/latest-windows-amd64.json')))
    const twRoot = join(repo, 'static/desktop-tw/nightly')
    const latest = {body: readFileSync(join(twRoot, 'latest-windows-amd64.json')), signature: readFileSync(join(twRoot, 'latest-windows-amd64.json.sig'))}
    const nightly = softwareUpdateSource({...options, manifestURL: `${base}/nightly/latest-windows-amd64.json`})
    const stable = softwareUpdateSource({...options, manifestURL: `${base}/stable/latest-windows-amd64.json`})
    const update = {selectedChannel: 'nightly', currentVersion: previous, highestVersion: null}
    assert.equal(verifiedSoftwareRelease(latest.body, latest.signature, {...update, source: nightly}).available, true)
    const legacy = softwareUpdateSource({...options, manifestURL: `${ID}/nightly/latest-windows-amd64.json`})
    assert.equal(verifiedSoftwareRelease(body, signature, {...update, source: legacy}).available, true)
    assert.throws(() => verifiedSoftwareRelease(latest.body, latest.signature, {...update, source: stable}), /invalid-channel/)
    assert.throws(() => verifiedSoftwareRelease(latest.body, latest.signature, {...update, source: nightly, selectedChannel: 'stable'}), /invalid-channel/)

    const zip = `TokenWorks-Nightly-${build}-mac-arm64.zip`
    const yml = join(repo, 'nightly-mac.yml')
    writeFileSync(yml, `version: ${build}\npath: ${zip}\n`)
    const mac = run(['feed', repo, build, 'mac-arm64', yml, `${zip}=${link('cc33')}`])
    assert.equal(mac.status, 0, mac.stderr)
    assert.equal(readFileSync(join(root, 'mac-arm64/nightly-mac.yml'), 'utf8'), readFileSync(yml, 'utf8'))
  } finally { rmSync(repo, {recursive: true, force: true}) }
})

test('mirror copies an already published id manifest to the new domain without touching the id copy', () => {
  const repo = repository()
  try {
    const pem = privateKey.export({format: 'pem', type: 'pkcs8'})
    const exe = `TokenWorks-${version}-win-x64.exe`, sha = 'd'.repeat(64)
    assert.equal(run(['windows', repo, version, '-', exe, '99', `${sha}  ${exe}`, link('aa11')], pem).status, 0)
    // 模拟上线前的状态：id 上已发布，新域名还没有。
    const tw = join(repo, 'static/desktop-tw')
    const before = readFileSync(join(tw, 'stable/latest-windows-amd64.json'))
    rmSync(tw, {recursive: true, force: true})
    const idBody = readFileSync(join(repo, 'static/desktop/stable/latest-windows-amd64.json'))
    const result = run(['mirror', repo, version, '-'], pem)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(readFileSync(join(repo, 'static/desktop/stable/latest-windows-amd64.json')), idBody)
    // 发布时间、有效期照抄，所以与发版时直接写出的那份逐字节相同。
    assert.deepEqual(readFileSync(join(tw, 'stable/latest-windows-amd64.json')), before)
    bothFeeds(repo, 'latest-windows-amd64.json', {currentVersion: '0.2.200', highestVersion: null})
    assert.match(run(['mirror', repo, '0.2.202', '-'], pem).stderr, /没有 0\.2\.202 的签名清单/u)
    // id 上的清单被改过（签名对不上）就不转写。
    writeFileSync(join(repo, 'static/desktop/stable/latest-windows-amd64.json'), idBody.toString().replace('"bytes": 99', '"bytes": 98'))
    assert.match(run(['mirror', repo, version, '-'], pem).stderr, /验签失败/u)
    const other = generateKeyPairSync('ed25519').privateKey.export({format: 'pem', type: 'pkcs8'})
    assert.notEqual(run(['mirror', repo, version, '-'], other).status, 0)
  } finally { rmSync(repo, {recursive: true, force: true}) }
})
