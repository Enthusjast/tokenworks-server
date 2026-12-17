// 迁移清单工具和旧更新源冻结：写出来的清单客户端必须接受，新底座版本不能写进旧更新源。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {generateKeyPairSync} from 'node:crypto'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {evaluateManifest} from '../migration/migration-rules.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const tool = join(root, 'tools/migration/migration-manifest.mjs')
const {privateKey, publicKey} = generateKeyPairSync('ed25519')
const pem = privateKey.export({type: 'pkcs8', format: 'pem'})
const raw = publicKey.export({type: 'spki', format: 'der'}).subarray(-32).toString('base64')
const artifacts = {'windows-x64': {kind: 'installer', url: 'https://example.edu/s.exe', fileName: 'TokenWorks-Setup.exe', sha256: 'a'.repeat(64), bytes: 10}, 'macos-arm64': {kind: 'link', url: 'https://example.edu/a.dmg', sha256: 'b'.repeat(64), bytes: 20}, 'linux-x64': {kind: 'link', url: 'https://example.edu/a.AppImage', sha256: 'c'.repeat(64), bytes: 30}}
function run(t, state, spec, channel = 'stable') {
  const dir = mkdtempSync(join(tmpdir(), 'tw-manifest-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const specFile = join(dir, 'spec.json')
  writeFileSync(specFile, JSON.stringify(spec))
  return {dir, result: spawnSync(process.execPath, [tool, dir, channel, state, specFile, '-'], {input: pem, encoding: 'utf8', env: {...process.env, MIGRATION_TEST_PUBLIC_KEY: raw}})}
}

test('生成的清单能被客户端接受，签名文件格式符合同步脚本的检查', t => {
  const {dir, result} = run(t, 'required', {targetVersion: '0.2.201', artifacts})
  assert.equal(result.status, 0, result.stderr)
  const document = readFileSync(join(dir, 'static/stable/latest-migration.json'))
  const signature = readFileSync(join(dir, 'static/stable/latest-migration.json.sig'), 'utf8')
  assert.match(signature, /^[A-Za-z0-9+/]{86}==\n$/)
  for (const platform of Object.keys(artifacts)) assert.equal(evaluateManifest({document, signature, publicKey: raw, version: '0.2.109', platform, now: Date.now()}).state, 'required')
})

test('平台名称写错或正式渠道缺平台时拒绝，内测渠道可以只测一个平台', t => {
  const windows = {'windows-x64': artifacts['windows-x64']}
  assert.match(run(t, 'remind', {targetVersion: '0.2.201', artifacts: {...artifacts, 'windows-amd64': artifacts['windows-x64']}}).result.stderr, /平台名称不对/)
  assert.match(run(t, 'remind', {targetVersion: '0.2.201', artifacts: windows}).result.stderr, /缺少平台/)
  assert.equal(run(t, 'remind', {targetVersion: '0.2.201', artifacts: windows}, 'development').result.status, 0)
})

test('私钥和安装包公钥不一致时拒绝', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-manifest-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const specFile = join(dir, 'spec.json')
  writeFileSync(specFile, JSON.stringify({targetVersion: '0.2.201', artifacts}))
  const result = spawnSync(process.execPath, [tool, dir, 'stable', 'remind', specFile, '-'], {input: pem, encoding: 'utf8'})
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /不匹配/)
})

test('无效条目、过长有效期不写文件', t => {
  assert.notEqual(run(t, 'remind', {targetVersion: '0.2.201', artifacts: {'windows-x64': {kind: 'link', url: 'http://x'}}}).result.status, 0)
  assert.notEqual(run(t, 'remind', {targetVersion: '0.2.201', validDays: 365, artifacts}).result.status, 0)
  assert.notEqual(run(t, 'remind', {targetVersion: '0.2.109', artifacts}).result.status, 0)
})

test('目标版本高于 0.2.201 时拒绝：201–205 也跑迁移检查，会被提示需要完整安装（审计 11-28 下午第 9 条）', t => {
  for (const targetVersion of ['0.2.202', '0.2.206', '0.3.0']) {
    const {dir, result} = run(t, 'remind', {targetVersion, artifacts})
    assert.notEqual(result.status, 0, targetVersion)
    assert.match(result.stderr, /高于 0\.2\.201/)
    assert.throws(() => readFileSync(join(dir, 'static/stable/latest-migration.json')))
  }
  assert.match(run(t, 'remind', {targetVersion: '0.2.201-dev.20261201.1', artifacts}).result.stderr, /正式版本号/)
  assert.match(run(t, 'remind', {artifacts}).result.stderr, /正式版本号/)
})

test('发版脚本生成的迁移清单草稿目标版本固定为 0.2.201', () => {
  const script = readFileSync(join(root, 'ci/release-desktop.sh'), 'utf8')
  assert.match(script, /json\.dump\(\{'targetVersion': '0\.2\.201'/)
  assert.doesNotMatch(script, /'targetVersion': version/)
})

test('新底座的安装包不再带 109 迁移清单的地址和公钥（迁移通知已于 2026-12-15 删除）', () => {
  const plugin = JSON.parse(readFileSync(join(root, 'edition/distribution.json'), 'utf8')).plugins.find(row => row.id === 'tokenworks-bootstrap').config
  assert.equal(plugin.migrationUrl, undefined)
  assert.equal(plugin.migrationPublicKey, undefined)
})
