// profile schema 1 → 2：目录收紧到 0700，bundle 补齐到当前校园 profile 的组成。
import { manifestWithBundles, profileManifestFile, readProfileManifest } from '../profile.mjs'

export async function migrate({ layout, rewrite, setMode, note }) {
  if (await setMode(layout.profileDir, 0o700)) note('profile 目录权限收紧到 700')
  let manifest
  try { manifest = await readProfileManifest(layout) } catch {
    note('profile 的 package.json 读不了，留给 tokenworks start 报错')
    return
  }
  if (manifest === null) return
  const next = manifestWithBundles(manifest)
  if (next === null) return
  await rewrite(profileManifestFile(layout), `${JSON.stringify(next.manifest, null, 2)}\n`)
  note(`profile 补齐了 bundle：${next.added.join('、')}`)
}
