import { readFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeFileAtomic } from './atomic-write.mjs'
import { contentUpdateSource, verifiedManifest, validateBundle, incompatible, fetchContent, checkConfigurationTargets, manifestExpired } from './content-update-protocol.mjs'

/** Verify the publisher's existing signed format before using any deployment fields. */
export function verifyConfiguration(document, source, environment) {
  const manifest = verifiedManifest(document.manifest, source, 'stable')
  const reason = incompatible(manifest.requires, environment)
  if (reason) throw Error(reason)
  const bundle = validateBundle(Buffer.from(document.bundle, 'base64'), manifest, environment)
  if (!Array.isArray(bundle.configuration?.organizations)) throw Error('签名配置缺少机构登录目录')
  checkConfigurationTargets(bundle.configuration, source)
  return { manifest, configuration: bundle.configuration }
}

/** Keep only signed configuration on disk; credentials and gateway keys are never inputs. */
export async function loadConfiguration({ publisher, file, environment, fetchImpl = fetch, onOffline = () => {} }) {
  const source = contentUpdateSource(publisher.contentUpdates)
  let cached
  try { cached = verifyConfiguration(JSON.parse(await readFile(file, 'utf8')), source, environment) }
  catch (error) { if (error.code !== 'ENOENT') throw Error('本机签名配置校验失败；请恢复有效配置', { cause: error }) }
  let manifestBytes
  try {
    manifestBytes = await fetchContent(`${source.baseURL}/stable/latest.json`, 100000, { fetchImpl, signal: AbortSignal.timeout(20000) })
  } catch (error) {
    if (!cached) throw Error('无法取得学校签名配置，请检查网络后重新启动', { cause: error })
    onOffline()
    return cached.configuration
  }
  const envelope = JSON.parse(manifestBytes.toString('utf8'))
  const manifest = verifiedManifest(envelope, source, 'stable')
  if (cached && manifest.revision < cached.manifest.revision) throw Error('学校签名配置修订号回退')
  if (cached && manifest.revision === cached.manifest.revision) {
    if (manifest.bundle.sha256 !== cached.manifest.bundle.sha256) throw Error('同一配置修订号出现不同内容')
    return cached.configuration
  }
  if (manifestExpired(manifest)) {
    if (!cached) throw Error('学校签名配置已过期，请联系管理员')
    onOffline()
    return cached.configuration
  }
  const bytes = await fetchContent(manifest.bundle.url, manifest.bundle.bytes, { fetchImpl, signal: AbortSignal.timeout(20000) })
  const document = { manifest: envelope, bundle: bytes.toString('base64') }
  const verified = verifyConfiguration(document, source, environment)
  await mkdir(dirname(file), { recursive: true })
  await writeFileAtomic(file, JSON.stringify(document) + '\n')
  return verified.configuration
}
