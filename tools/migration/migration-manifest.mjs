#!/usr/bin/env node
// 生成并签名迁移清单（0.2.109 读取），写到 tokenworks-updates 的 static/<渠道>/latest-migration.json[.sig]，不提交。
//
//   security find-generic-password -a tokenworks -s tokenworks-sparkle-key -w |
//     node tools/migration/migration-manifest.mjs <更新仓库> <渠道> <off|remind|required> <spec.json> -
//
// 只改状态时用同一份 spec 重跑。私钥从标准输入读入、不落盘，与 Windows 更新清单共用一把（公钥在 edition/desktop/windows-updates.json）。
//
// spec.json：
//   { "targetVersion": "0.2.201", "validDays": 30, "notes": { "zh": "…", "en": "…" },
//     "artifacts": {
//       "windows-x64": { "kind": "installer", "url": "https://…", "fileName": "…-setup.exe", "sha256": "…", "bytes": 123 },
//       "macos-arm64": { "kind": "link", "url": "https://…dmg", "sha256": "…", "bytes": 123 },
//       "linux-x64":   { "kind": "link", "url": "https://…AppImage", "sha256": "…", "bytes": 123 } } }
//
// link 条目的 sha256（64 位小写十六进制）与 bytes（正整数）取自 CI 核对过的值（ci/release-desktop.sh 生成 spec 时写入），
// 支持的客户端打开链接前核对；不带这两项的 link 条目会警告（旧 spec 仍可重签）。
//
// 内测验收用 development 渠道：只有 X.Y.Z-dev 的包读这个渠道，用户不受影响。
import {createPrivateKey, createPublicKey, sign} from 'node:crypto'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {evaluateManifest, versionBefore} from './migration-rules.mjs'

const [repo, channel, state, specFile, keyFile] = process.argv.slice(2)
if (!repo || !['stable', 'development'].includes(channel) || !['off', 'remind', 'required'].includes(state) || !specFile || !keyFile) {
  console.error('用法：migration-manifest.mjs <更新仓库> <stable|development> <off|remind|required> <spec.json> <私钥|->')
  process.exit(2)
}
let pem = readFileSync(keyFile === '-' ? 0 : keyFile, 'utf8').trim()
if (/^[0-9a-f]+$/i.test(pem)) pem = Buffer.from(pem, 'hex').toString('utf8')
const key = createPrivateKey(pem)
if (key.asymmetricKeyType !== 'ed25519') throw Error('更新签名私钥应为 Ed25519')
const publicKey = createPublicKey(key).export({format: 'der', type: 'spki'}).subarray(-32).toString('base64')
const expected = process.env.MIGRATION_TEST_PUBLIC_KEY ?? JSON.parse(readFileSync(new URL('../../edition/desktop/windows-updates.json', import.meta.url), 'utf8')).publicKey
if (publicKey !== expected) throw Error('私钥与安装包里的公钥（edition/desktop/windows-updates.json）不匹配')

const spec = JSON.parse(readFileSync(specFile, 'utf8'))
// 目标版本最高 0.2.201：201–205 的新底座也跑这项检查（206 起才认出自己是新底座，原因见 docs/ops/MIGRATION-201.md），
// 目标高于本机版本时会对它们弹「需要完整安装」，并改写 109 记下的旧数据位置。安装包可以是更新的版本，目标版本只决定谁会看到提示。
// 等 205 及以下都不再受支持再放开，放开要改这里（经评审），不留命令行开关。
const MAX_TARGET_VERSION = '0.2.201'
if (typeof spec.targetVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(spec.targetVersion)) throw Error('targetVersion 应为 X.Y.Z 形式的正式版本号')
if (versionBefore(MAX_TARGET_VERSION, spec.targetVersion)) {
  throw Error(`targetVersion ${spec.targetVersion} 高于 ${MAX_TARGET_VERSION}：0.2.201–0.2.205 会被提示「需要完整安装」。写 ${MAX_TARGET_VERSION}，安装包地址照填新版本的（docs/ops/MIGRATION-201.md）`)
}
const days = spec.validDays ?? 30
if (!Number.isInteger(days) || days < 1 || days > 90) throw Error('validDays 应为 1 到 90 的整数：清单过期后客户端恢复为不提示')
const now = Date.now()
const manifest = {schemaVersion: 1, product: 'tokenworks', channel, state, targetVersion: spec.targetVersion, publishedAt: new Date(now).toISOString(),
  expiresAt: new Date(now + days * 86_400_000).toISOString(), notes: spec.notes ?? null, artifacts: spec.artifacts ?? {}}
const document = Buffer.from(JSON.stringify(manifest))
const signature = sign(null, document, key).toString('base64')

// 用 0.2.109 的判定规则（tools/migration/migration-rules.mjs）核对每个平台：写出来的清单必须能被 0.2.109 接受。
const version = channel === 'development' ? '0.2.109-dev.20000101.1' : '0.2.109'
const platforms = Object.keys(manifest.artifacts)
const known = new Set(['windows-x64', 'macos-arm64', 'macos-x64', 'linux-x64'])
const unknown = platforms.filter(platform => !known.has(platform))
if (unknown.length) throw Error(`平台名称不对：${unknown.join('、')}（客户端只认 ${[...known].join('、')}）`)
// 正式渠道漏掉平台，这个平台的用户会一直停在旧版且没有提示。内测渠道可以只测一个平台。
const missing = channel === 'stable' && state !== 'off' ? ['windows-x64', 'macos-arm64', 'linux-x64'].filter(platform => !platforms.includes(platform)) : []
if (missing.length) throw Error(`正式渠道缺少平台：${missing.join('、')}`)
if (state !== 'off' && platforms.length === 0) throw Error('spec 没有 artifacts')
for (const [platform, entry] of Object.entries(manifest.artifacts)) {
  if (entry?.kind !== 'link') continue
  const hasSha = entry.sha256 !== undefined, hasBytes = entry.bytes !== undefined
  if (!hasSha || !hasBytes) throw Error(`${platform} 的 link 条目必须带 sha256 与 bytes，否则云盘文件被替换时无从核对`)
  if (!/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) throw Error(`${platform} 的 sha256 应为 64 位小写十六进制`)
  if (!Number.isSafeInteger(entry.bytes) || entry.bytes <= 0) throw Error(`${platform} 的 bytes 应为正整数`)
}
for (const platform of platforms) {
  const result = evaluateManifest({document, signature, publicKey, version, platform, now})
  if (result.state !== state && !(state === 'off' && result.state === 'off')) throw Error(`${platform} 的条目无效，客户端会判为 ${result.state}`)
  console.log(`${platform}: ${result.state} ${result.install ?? ''} ${result.targetVersion ?? ''}`)
}
const directory = join(repo, 'static', channel)
mkdirSync(directory, {recursive: true})
writeFileSync(join(directory, 'latest-migration.json'), document)
writeFileSync(join(directory, 'latest-migration.json.sig'), `${signature}\n`)
console.log(`已写入 ${join('static', channel, 'latest-migration.json')}（有效期 ${days} 天，到期前要重签）`)
