// profile 初始化（§5.1）：首次 start 时用官方 app-boot 的 initProfile 写 profile 目录，
// bundle 组成与桌面端同源（web 模板 + 校园包）。已存在时只补齐缺的 bundle，不动用户自己装的依赖。
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PROFILE_BUNDLES } from './paths.mjs'

/**
 * @returns {Promise<{created: boolean, added?: string[]}>}
 */
export async function ensureProfile(layout) {
  const manifestPath = path.join(layout.profileDir, 'package.json')
  let manifest = null
  try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')) } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (manifest === null) {
    const require = createRequire(path.join(layout.runtimeTree, 'package.json'))
    const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
    boot.initProfile(layout.profileDir, PROFILE_BUNDLES)
    return { created: true }
  }
  const bundles = manifest?.dsh?.profile?.bundles
  const missing = PROFILE_BUNDLES.filter(bundle => !Array.isArray(bundles) || !bundles.includes(bundle))
  if (missing.length === 0) return { created: false }
  const next = {
    ...manifest,
    dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: [...(Array.isArray(bundles) ? bundles : []), ...missing] } },
  }
  await writeFile(manifestPath, `${JSON.stringify(next, null, 2)}\n`)
  return { created: false, added: missing }
}
