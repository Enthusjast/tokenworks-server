// 用户自己装进插件目录的插件条目 id。错误上报里「哪个插件启动失败」只报随包条目的名字：
// 用户自装或自写的插件名是用户自己起的，不发给学校，统一记成 user-plugin。
// 判断方式与 workbench-native 的隔离（plugin-containment.js）一致：插件管理器里「装在用户目录、不是随包的包」。
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

/** 随包的包名：校园元包 @ustc/tokenworks-desktop 及其依赖。读不到时为空集。 */
export async function bundledPackageNames(resolve = createRequire(import.meta.url).resolve) {
  try {
    const manifest = JSON.parse(await readFile(resolve('@ustc/tokenworks-desktop/package.json'), 'utf8'))
    return new Set([manifest.name, ...Object.keys(manifest.dependencies ?? {})].filter(name => typeof name === 'string'))
  } catch { return new Set() }
}

/**
 * @param {object[]} bundles 插件管理器 listBundles() 的结果。
 * @param {Set<string>} bundled 随包的包名。
 * @returns {Set<string>} 用户自装包的条目 id。
 */
export function userEntryIds(bundles, bundled = new Set()) {
  const ids = new Set()
  for (const bundle of Array.isArray(bundles) ? bundles : []) {
    if (bundle?.installed !== true || bundle.availability !== 'profile' || typeof bundle.name !== 'string' || bundled.has(bundle.name)) continue
    for (const row of Array.isArray(bundle.rows) ? bundle.rows : []) if (typeof row?.entryId === 'string') ids.add(row.entryId)
  }
  return ids
}
