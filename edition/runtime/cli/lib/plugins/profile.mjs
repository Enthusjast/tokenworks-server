// profile 目录里的插件安装与回滚（计划 §11.1 第 8 步）：
// 动手之前先把 package.json、pnpm-lock.yaml 和已有的 node_modules/<名字> 挪到一边，
// 出问题（装不上、Host 起不来）就原样放回去。
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { failure } from '../errors.mjs'
import { profileManifestFile, readProfileManifest } from '../profile.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'

/** profile 里某个已安装插件的目录。 */
export function installedRoot(layout, name) {
  return path.join(layout.profileDir, 'node_modules', ...name.split('/'))
}

const exists = file => stat(file).then(() => true, () => false)

/**
 * 备份 profile 里会被改动的东西。
 * @returns {Promise<{directory: string, entries: Array<{kind: string, file?: string, name?: string, existed?: boolean}>}>}
 */
export async function backupProfile(layout, name) {
  const root = await ensurePrivateDir(path.join(layout.stateHome, 'plugin-backup'))
  const directory = path.join(root, `${name.replace('/', '+')}@${Date.now()}-${randomUUID().slice(0, 8)}`)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const entries = []
  for (const file of ['package.json', 'pnpm-lock.yaml']) {
    const source = path.join(layout.profileDir, file)
    if (!(await exists(source))) continue
    await copyFile(source, path.join(directory, file))
    entries.push({ kind: 'file', file })
  }
  const modules = installedRoot(layout, name)
  if (await exists(modules)) {
    await rename(modules, path.join(directory, 'node_modules'))
    entries.push({ kind: 'modules', name, existed: true })
  } else {
    entries.push({ kind: 'modules', name, existed: false })
  }
  return { directory, entries }
}

/** 把备份原样放回去：文件覆盖回去，node_modules/<名字> 要么还原、要么删掉新装的。 */
export async function restoreProfile(layout, backup) {
  for (const entry of backup.entries) {
    if (entry.kind === 'file') {
      const target = path.join(layout.profileDir, entry.file)
      await mkdir(path.dirname(target), { recursive: true })
      await copyFile(path.join(backup.directory, entry.file), target)
      continue
    }
    const target = installedRoot(layout, entry.name)
    await rm(target, { recursive: true, force: true })
    if (entry.existed === true) {
      await mkdir(path.dirname(target), { recursive: true })
      await rename(path.join(backup.directory, 'node_modules'), target)
    }
  }
  await rm(backup.directory, { recursive: true, force: true })
}

/** profile 里登记的 bundle 清单（没有就是空数组）。 */
export async function readBundles(layout) {
  const manifest = await readProfileManifest(layout)
  const bundles = manifest?.dsh?.profile?.bundles
  return Array.isArray(bundles) ? bundles.filter(entry => typeof entry === 'string') : []
}

async function writeBundles(layout, bundles) {
  const manifest = await readProfileManifest(layout)
  if (manifest === null) throw failure('profile-missing', `profile 还没有初始化：${profileManifestFile(layout)}（先执行 tokenworks start）`)
  const next = { ...manifest, dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles } } }
  await writeFile(profileManifestFile(layout), `${JSON.stringify(next, null, 2)}\n`)
}

/** 插件没进 dsh.profile.bundles 就补上（顺序不动，追加在最后）；补了返回 true。 */
export async function addBundle(layout, name) {
  const bundles = await readBundles(layout)
  if (bundles.includes(name)) return false
  await writeBundles(layout, [...bundles, name])
  return true
}

/** 从 dsh.profile.bundles 里去掉；改了返回 true。 */
export async function removeBundle(layout, name) {
  const bundles = await readBundles(layout)
  if (!bundles.includes(name)) return false
  await writeBundles(layout, bundles.filter(entry => entry !== name))
  return true
}
