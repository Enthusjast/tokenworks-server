// profile 初始化（§5.1）：首次 start 时用官方 app-boot 的 initProfile 写 profile 目录，
// bundle 组成与桌面端同源（web 模板 + 校园包）。已存在时只补齐缺的 bundle，不动用户自己装的依赖。
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PROFILE_BUNDLES } from './paths.mjs'

export const profileManifestFile = layout => path.join(layout.profileDir, 'package.json')

/** profile 的 package.json；不存在或不是 JSON 对象时返回 null。 */
export async function readProfileManifest(layout) {
  let manifest
  try { manifest = JSON.parse(await readFile(profileManifestFile(layout), 'utf8')) } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  return manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : null
}

/** 补上缺的 bundle；一个都不缺返回 null。 */
export function manifestWithBundles(manifest) {
  const bundles = manifest?.dsh?.profile?.bundles
  const missing = PROFILE_BUNDLES.filter(bundle => !Array.isArray(bundles) || !bundles.includes(bundle))
  if (missing.length === 0) return null
  return {
    added: missing,
    manifest: {
      ...manifest,
      dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: [...(Array.isArray(bundles) ? bundles : []), ...missing] } },
    },
  }
}

/**
 * @returns {Promise<{created: boolean, added?: string[]}>}
 */
export async function ensureProfile(layout) {
  const manifest = await readProfileManifest(layout)
  if (manifest === null) {
    const require = createRequire(path.join(layout.runtimeTree, 'package.json'))
    const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
    boot.initProfile(layout.profileDir, PROFILE_BUNDLES)
    return { created: true }
  }
  const next = manifestWithBundles(manifest)
  if (next === null) return { created: false }
  await writeFile(profileManifestFile(layout), `${JSON.stringify(next.manifest, null, 2)}\n`)
  return { created: false, added: next.added }
}
