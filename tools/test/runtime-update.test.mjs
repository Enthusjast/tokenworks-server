// tools/release/runtime-update-source.mjs：把一个 Runtime 版本写进 tokenworks-updates，再按读这个地址的客户端和
// tools/release/verify-published-downloads.mjs 各自的方式核对一遍。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseUpdateMap } from '../release/update-map.mjs'
import { planPublished } from '../release/verify-published-downloads.mjs'
import { softwareUpdateSource, verifiedSoftwareRelease } from '../../edition/shared/software-update-protocol.mjs'

const tool = fileURLToPath(new URL('../release/runtime-update-source.mjs', import.meta.url))
const BASE = 'https://tokenworks.ustc.edu.cn/runtime'
const LINK = 'https://pan.ustc.edu.cn/seafile/seafhttp/f/abc123/'
const OTHER_LINK = 'https://pan.ustc.edu.cn/seafile/seafhttp/f/deadbeef/'
const PAYLOAD = Buffer.from('synthetic runtime tarball')
const SHA256 = createHash('sha256').update(PAYLOAD).digest('hex')
const fileName = version => `tokenworks-runtime-${version}-linux-x64.tar.zst`

function updatesRepo() {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-runtime-updates-'))
  mkdirSync(join(root, 'nginx'))
  writeFileSync(join(root, 'nginx/tokenworks-updates-map.conf'), 'map $uri $tokenworks_update_redirect {\n    default "";\n}\n')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  const config = join(root, 'publisher.json')
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, baseURL: BASE, distribution: 'tokenworks-runtime', channel: 'stable', publicKey: raw }))
  const key = join(root, 'key.pem')
  writeFileSync(key, privateKey.export({ format: 'pem', type: 'pkcs8' }))
  const publish = (version, { keyFile = key, link = LINK, bytes = PAYLOAD.length, sidecar = `${SHA256}  ${fileName(version)}`, name = fileName(version) } = {}) =>
    spawnSync(process.execPath, [tool, root, version, keyFile, name, String(bytes), sidecar, link],
      { encoding: 'utf8', env: { ...process.env, TOKENWORKS_RUNTIME_UPDATES_CONFIG: config } })
  return { root, publicKey, raw, publish, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('publishing writes the immutable redirect, the checksum file and a manifest the Runtime accepts', () => {
  const repo = updatesRepo()
  try {
    const result = repo.publish('0.3.4')
    assert.equal(result.status, 0, result.stderr)
    const map = parseUpdateMap(readFileSync(join(repo.root, 'nginx/tokenworks-updates-map.conf'), 'utf8'))
    assert.equal(map.get(`/claude/tokenworks-updates/runtime/stable/0.3.4/${fileName('0.3.4')}`), LINK)
    assert.equal(readFileSync(join(repo.root, `static/runtime/stable/0.3.4/${fileName('0.3.4')}.sha256`), 'utf8'), `${SHA256}  ${fileName('0.3.4')}\n`)
    const path = join(repo.root, 'static/runtime/stable/latest-runtime-linux-x64.json')
    const body = readFileSync(path)
    const signature = readFileSync(`${path}.sig`)
    const source = softwareUpdateSource({ manifestURL: `${BASE}/stable/latest-runtime-linux-x64.json`, publicKey: repo.raw, distribution: 'tokenworks-runtime', target: 'runtime-linux-x64' })
    const release = verifiedSoftwareRelease(body, signature, { source, selectedChannel: 'stable', currentVersion: '0.3.3', highestVersion: null })
    assert.equal(release.format, 'runtime-tarball')
    assert.equal(release.available, true)
    assert.equal(release.artifact.url, `${BASE}/stable/0.3.4/${fileName('0.3.4')}`)
    // 已发布内容核对：包在云盘直链上，期望值来自签名清单与 .sha256，签名清单进有效期清单。
    const plan = planPublished(repo.root, { keys: { desktop: [], legacy: [], content: [], runtime: [repo.publicKey] }, channels: ['stable'] })
    assert.deepEqual(plan.manifestProblems, [])
    const target = plan.targets.find(entry => entry.link === LINK)
    assert.ok(target, '计划里应有 Runtime 包')
    assert.deepEqual([...target.fileNames], [fileName('0.3.4')])
    assert.deepEqual([...new Set(target.sha256.values())], [SHA256])
    assert.deepEqual([...new Set(target.bytes.values())], [PAYLOAD.length])
    assert.ok(plan.expiry.some(item => item.name === 'static/runtime/stable/latest-runtime-linux-x64.json'))
  } finally { repo.cleanup() }
})

test('test packages go to the development channel and published paths stay immutable', () => {
  const repo = updatesRepo()
  try {
    assert.equal(repo.publish('0.3.4-test.20261218.1').status, 0)
    const path = join(repo.root, 'static/runtime/development/latest-runtime-linux-x64.json')
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).channel, 'development')
    assert.equal(existsSync(join(repo.root, 'static/runtime/stable/latest-runtime-linux-x64.json')), false)
    // 同一版本、同一地址再发一次不变；同一路径换地址被拒绝。
    const before = readFileSync(join(repo.root, 'nginx/tokenworks-updates-map.conf'), 'utf8')
    assert.equal(repo.publish('0.3.4-test.20261218.1').status, 0)
    assert.equal(readFileSync(join(repo.root, 'nginx/tokenworks-updates-map.conf'), 'utf8'), before)
    assert.notEqual(repo.publish('0.3.4-test.20261218.1', { link: OTHER_LINK }).status, 0)
    // stable 渠道不能收到比已发布版本更旧的包。
    assert.equal(repo.publish('0.3.4').status, 0)
    const older = repo.publish('0.3.3')
    assert.notEqual(older.status, 0)
    assert.match(older.stderr, /更高版本/)
  } finally { repo.cleanup() }
})

test('argument and key checks refuse everything that is not a Runtime tarball from the sealed key', () => {
  const repo = updatesRepo()
  try {
    const stranger = join(repo.root, 'stranger.pem')
    writeFileSync(stranger, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }))
    const cases = [
      ['版本号', repo.publish('0.3.4-nightly.1'), /版本应为/],
      ['文件名', repo.publish('0.3.4', { name: 'TokenWorks-0.3.4-linux-x86_64.AppImage' }), /文件名不对/],
      ['字节数', repo.publish('0.3.4', { bytes: 0 }), /字节数不对/],
      ['校验文件', repo.publish('0.3.4', { sidecar: `${SHA256}  other.tar.zst` }), /sha256/],
      ['下载地址', repo.publish('0.3.4', { link: 'https://example.com/x' }), /云盘分享地址/],
      ['私钥', repo.publish('0.3.4', { keyFile: stranger }), /不匹配/],
    ]
    for (const [label, result, pattern] of cases) {
      assert.notEqual(result.status, 0, `${label} 应被拒绝`)
      assert.match(result.stderr, pattern, label)
    }
    assert.equal(existsSync(join(repo.root, 'static')), false, '被拒绝的发布不写任何文件')
  } finally { repo.cleanup() }
})
