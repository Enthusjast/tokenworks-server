// 0.2.109 的清单判定规则（tools/migration/migration-rules.mjs）：搬自 bootstrap 的 migration.test.mjs 中判定清单的部分。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash, generateKeyPairSync, sign} from 'node:crypto'
import {evaluateManifest, versionBefore} from '../migration/migration-rules.mjs'

const {publicKey, privateKey} = generateKeyPairSync('ed25519')
const PUBLIC = publicKey.export({type: 'spki', format: 'der'}).subarray(-32).toString('base64')
const NOW = Date.parse('2026-11-08T00:00:00Z')
const SHA = createHash('sha256').update(Buffer.alloc(4096, 7)).digest('hex')
const manifest = (changes = {}) => ({schemaVersion: 1, product: 'tokenworks', channel: 'stable', state: 'remind', targetVersion: '0.2.201', expiresAt: '2026-12-01T00:00:00Z',
  notes: {zh: '说明', en: 'notes'}, artifacts: {
    'windows-x64': {kind: 'installer', url: 'https://example.edu/a.exe', fileName: 'TokenWorks-Setup.exe', sha256: SHA, bytes: 4096},
    'macos-arm64': {kind: 'link', url: 'https://example.edu/a.dmg'}}, ...changes})
const signed = value => { const document = Buffer.from(JSON.stringify(value)); return {document, signature: sign(null, document, privateKey).toString('base64')} }
const judge = (value, extra = {}) => evaluateManifest({...signed(value), publicKey: PUBLIC, version: '0.2.109', platform: 'windows-x64', now: NOW, ...extra})

test('提醒与强制按清单生效，Mac 走下载链接', () => {
  assert.equal(judge(manifest()).state, 'remind')
  assert.equal(judge(manifest({state: 'required'})).state, 'required')
  const mac = judge(manifest(), {platform: 'macos-arm64'})
  assert.deepEqual([mac.install, mac.link], ['link', 'https://example.edu/a.dmg'])
  const windows = judge(manifest())
  assert.deepEqual(windows.artifact, {kind: 'installer', url: 'https://example.edu/a.exe', fileName: 'TokenWorks-Setup.exe', sha256: SHA, bytes: 4096})
  assert.deepEqual(windows.notes, {zh: '说明', en: 'notes'})
  assert.equal(windows.targetVersion, '0.2.201')
})

test('link 条目带的 sha256 / bytes：格式对就保留，格式错整条不用，不带照旧可用', () => {
  const mac = link => judge(manifest({artifacts: {'macos-arm64': {kind: 'link', url: 'https://example.edu/a.dmg', ...link}}}), {platform: 'macos-arm64'})
  const full = mac({sha256: SHA, bytes: 4096})
  assert.equal(full.state, 'remind')
  assert.deepEqual(full.artifact, {kind: 'link', url: 'https://example.edu/a.dmg', sha256: SHA, bytes: 4096})
  assert.deepEqual(mac({}).artifact, {kind: 'link', url: 'https://example.edu/a.dmg'})
  for (const bad of [{sha256: 'x'}, {sha256: SHA.toUpperCase()}, {sha256: 1}, {bytes: 0}, {bytes: -1}, {bytes: 1.5}, {bytes: '4096'}, {sha256: SHA, bytes: null}])
    assert.equal(mac(bad).state, 'off', JSON.stringify(bad))
})

test('任何不符合的清单都判为不提示', () => {
  const cases = {关闭: {state: 'off'}, 未知状态: {state: 'force'}, 过期: {expiresAt: '2026-11-01T00:00:00Z'}, 无有效期: {expiresAt: undefined}, 别的产品: {product: 'x'}, 别的渠道: {channel: 'development'},
    新版已装: {targetVersion: '0.2.109'}, 目标版本更低: {targetVersion: '0.2.108'}, 版本格式错: {targetVersion: 'latest'}, 模式版本错: {schemaVersion: 2},
    非HTTPS: {artifacts: {'windows-x64': {kind: 'link', url: 'http://example.edu/a'}}}, 校验值错: {artifacts: {'windows-x64': {kind: 'installer', url: 'https://example.edu/a.exe', fileName: 'a.exe', sha256: 'x', bytes: 1}}},
    路径穿越: {artifacts: {'windows-x64': {kind: 'installer', url: 'https://example.edu/a.exe', fileName: '..\\a.exe', sha256: SHA, bytes: 1}}}, 无此平台: {artifacts: {}}}
  for (const [name, change] of Object.entries(cases)) assert.equal(judge(manifest(change)).state, 'off', name)
  const good = signed(manifest({state: 'required'}))
  assert.equal(evaluateManifest({...good, document: Buffer.from(good.document.toString().replace('required', 'remind  ')), publicKey: PUBLIC, version: '0.2.109', platform: 'windows-x64', now: NOW}).state, 'off', '内容被改')
  assert.equal(evaluateManifest({...good, signature: 'AAAA', publicKey: PUBLIC, version: '0.2.109', platform: 'windows-x64', now: NOW}).state, 'off', '签名错')
  const other = generateKeyPairSync('ed25519').publicKey.export({type: 'spki', format: 'der'}).subarray(-32).toString('base64')
  assert.equal(evaluateManifest({...good, publicKey: other, version: '0.2.109', platform: 'windows-x64', now: NOW}).state, 'off', '别的密钥')
  assert.equal(evaluateManifest({...signed(manifest()), publicKey: PUBLIC, version: '0.2.201', platform: 'windows-x64', now: NOW}).state, 'off', '新底座自身')
})

test('版本比较和内测渠道', () => {
  assert.ok(versionBefore('0.2.109', '0.2.201'))
  assert.ok(versionBefore('0.2.109-dev.20261108.494', '0.2.201'))
  assert.ok(!versionBefore('0.2.201', '0.2.201'))
  assert.ok(!versionBefore('0.2.201', '0.2.109'))
  assert.ok(versionBefore('0.2.201', '0.3.0'))
  assert.ok(!versionBefore('latest', '0.2.201'))
  assert.equal(judge(manifest({channel: 'development'}), {version: '0.2.109-dev.20261108.494'}).state, 'remind')
})
