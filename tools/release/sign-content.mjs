#!/usr/bin/env node
// 生成签名的内容配置（由 tools/release/sign-content.sh 调用，负责人在自己的 Mac 上运行；只写文件，不上传）。
// 原来直接调用 0.2.109 EduWork 核心的 scripts/create-content-update.mjs；该脚本不能给清单加有效期，
// 这里按它的做法重写，清单加上 expiresAt（审计 2026-11-24 L1），并用客户端自己的校验核对产物：
//   - 签名、发行身份、有效期：edition/shared/content-update-protocol.mjs 的 verifiedManifest
//   - 配置里的地址只能是学校域名下的 HTTPS（审计 L2）：checkConfigurationTargets
// 机构配置的结构仍用 EduWork 核心的 loadUserConfig 校验（--core 指向 eduwork-core-0.2.109 检出）。
//
//   node tools/release/sign-content.mjs --core <EduWork 检出> --config <publisher-bootstrap.json> --plan <plan.json> \
//     --key <私钥.pem | -> --output <新目录>
// --key - 从标准输入读私钥（tools/release/sign-content.sh 从钥匙串取出后经管道传入，不落盘）：PKCS#8 PEM，或 PKCS#8 DER 的 base64（一行）。
import { createPrivateKey, sign } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { checkConfigurationTargets, contentUpdateSource, digest, validateBundle, verifiedManifest, CONTENT_EXPIRY_REQUIRED_FROM } from '../../edition/shared/content-update-protocol.mjs'

// 365 天（负责人 2026-11-28 定）：配置很少变，过期只影响新装和还没拿到这个修订号的客户端（已在用的照常用）。到期前重新签一个更高的修订号续期。
export const CONTENT_VALID_DAYS = 365
/** PKCS#8 PEM, or one line of base64 PKCS#8 DER (how the keychain item stores it). */
export function signingKey(bytes) {
  const text = Buffer.from(bytes).toString('utf8').trim()
  if (!text) throw Error('签名私钥为空')
  return text.startsWith('-----BEGIN') ? createPrivateKey(text) : createPrivateKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'pkcs8' })
}
const readStdin = async () => { const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk); return Buffer.concat(chunks) }
const iso = date => date.toISOString().replace(/\.\d+Z$/, 'Z')

/** Produce immutable, signed content locally; never publish or run skill code. */
export async function createContentUpdate({ core, config, planFile, keyFile, keyData, output, now = new Date() }) {
  const { loadUserConfig } = await import(pathToFileURL(join(core, 'dsh-host/user-config.mjs')).href)
  const publisher = JSON.parse(await readFile(config, 'utf8'))
  const source = contentUpdateSource(publisher.contentUpdates)
  if (!source) throw Error('配置中没有 contentUpdates 更新源')
  loadUserConfig(config)
  const plan = JSON.parse(await readFile(planFile, 'utf8')), base = dirname(resolve(planFile))
  if (Object.keys(plan).some(k => !['channel', 'revision', 'requires', 'configuration', 'skills'].includes(k))) throw Error('发行计划含未知字段')
  if (!Number.isSafeInteger(plan.revision) || plan.revision < CONTENT_EXPIRY_REQUIRED_FROM) {
    throw Error(`修订号必须不小于 ${CONTENT_EXPIRY_REQUIRED_FROM}：更早的修订号已经发布过，不能复用`)
  }
  const components = {}, bundle = { schemaVersion: 1 }
  if (plan.configuration) {
    components.configuration = plan.configuration.revision
    bundle.configuration = JSON.parse(await readFile(resolve(base, plan.configuration.path), 'utf8'))
    loadUserConfig(config, { overlay: bundle.configuration })
    checkConfigurationTargets(bundle.configuration, source)
  }
  if (plan.skills) {
    components.skills = plan.skills.revision
    const root = resolve(base, plan.skills.path), files = []
    const walk = async (folder, prefix = '') => {
      for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
        if (entry.isSymbolicLink()) throw Error('Skills 发行目录不能包含符号链接')
        if (entry.isDirectory()) await walk(join(folder, entry.name), prefix + entry.name + '/')
        else if (entry.isFile()) {
          const bytes = await readFile(join(folder, entry.name))
          files.push({ path: prefix + entry.name, bytes: bytes.length, sha256: digest(bytes), data: bytes.toString('base64') })
        } else throw Error('Skills 发行目录包含非普通文件')
      }
    }
    await walk(root)
    bundle.skills = { entries: plan.skills.entries, files }
  }
  const bytes = Buffer.from(JSON.stringify(bundle)), sha256 = digest(bytes), filename = `content-${plan.revision}-${sha256}.json`
  const manifest = { schemaVersion: 1, publisher: source.publisher, channel: plan.channel, revision: plan.revision, requires: plan.requires, components,
    publishedAt: iso(now), expiresAt: iso(new Date(now.getTime() + CONTENT_VALID_DAYS * 864e5)),
    bundle: { url: `${source.baseURL}/bundles/${filename}`, bytes: bytes.length, sha256 } }
  const payload = Buffer.from(JSON.stringify(manifest)), key = signingKey(keyData ?? await readFile(keyFile))
  if (key.asymmetricKeyType !== 'ed25519') throw Error('签名私钥必须为 Ed25519')
  const envelope = { schemaVersion: 1, payload: payload.toString('base64url'), signature: sign(null, payload, key).toString('base64url') }
  verifiedManifest(envelope, source, plan.channel)
  // Dependency intersection is checked by clients. A publisher must state a
  // root requirement at least as strong as each skill's requirements.
  const environment = { version: plan.requires.minClient, dshVersion: plan.requires.dsh, capabilities: plan.requires.capabilities }
  for (const platform of plan.requires.platforms ?? ['win32', 'darwin', 'linux']) validateBundle(bytes, manifest, { ...environment, platform })
  for (const entry of bundle.skills?.entries ?? []) {
    if (entry.requires.maxClientExclusive && entry.requires.maxClientExclusive !== plan.requires.maxClientExclusive) throw Error('技能的客户端上限必须与发行计划一致')
  }
  await mkdir(output, { recursive: false })
  await mkdir(join(output, 'bundles'))
  await writeFile(join(output, 'bundles', filename), bytes, { flag: 'wx' })
  await mkdir(join(output, plan.channel))
  await writeFile(join(output, plan.channel, 'latest.json'), JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx' })
  await writeFile(join(output, `content-${plan.revision}-offline.json`), JSON.stringify({ schemaVersion: 1, manifest: envelope, bundle: bytes.toString('base64') }) + '\n', { flag: 'wx' })
  await writeFile(join(output, 'receipt.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  return manifest
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: Object.fromEntries(['core', 'config', 'plan', 'key', 'output'].map(name => [name, { type: 'string' }])) })
  if (Object.values(values).length !== 5) throw Error('用法：--core <EduWork 检出> --config <publisher-bootstrap.json> --plan <plan.json> --key <private.pem | -> --output <新目录>')
  const fromStdin = values.key === '-'
  const receipt = await createContentUpdate({ core: resolve(values.core), config: values.config, planFile: values.plan,
    keyFile: fromStdin ? undefined : values.key, keyData: fromStdin ? await readStdin() : undefined, output: resolve(values.output) })
  console.log(JSON.stringify({ revision: receipt.revision, components: receipt.components, sha256: receipt.bundle.sha256, bytes: receipt.bundle.bytes, expiresAt: receipt.expiresAt }))
}
