// 桌面后台在加载插件之前停用的、与内置插件同名的用户安装包。记录由官方树的 apps/desktop-host/src/shadowed-packages.ts
// 写在插件配置目录（profile）里：{released:[{name, spec, releasedAt}]}。这里读出还没告诉过用户的那些，供插件提示条显示；
// 用户关掉提示后记在数据目录里，同一次停用不再提示。
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const RECORD = '.tokenworks-released-packages.json'
const SEEN = '.tokenworks-released-notice.json'
const key = entry => `${entry.name}@${entry.releasedAt}`

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return null }
}

/**
 * @param {string} profileDir 插件配置目录（profileContext.dir）。
 * @returns {Promise<{name:string, releasedAt:string}[]>} 停用过的包；没有记录或记录损坏时为空。
 */
export async function readReleasedPackages(profileDir) {
  const record = await readJson(join(profileDir, RECORD))
  if (!Array.isArray(record?.released)) return []
  return record.released.filter(entry => typeof entry?.name === 'string' && entry.name.length <= 214 && typeof entry.releasedAt === 'string')
    .map(({ name, releasedAt }) => ({ name, releasedAt }))
}

/** @returns {{pending():Promise<string[]>, acknowledge(shown?:string[]):Promise<void>}} */
export function releasedNotice({ profileDir, home }) {
  const seenPath = join(home, SEEN)
  return {
    async pending() {
      const [entries, seen] = await Promise.all([readReleasedPackages(profileDir), readJson(seenPath)])
      const shown = new Set(Array.isArray(seen?.seen) ? seen.seen : [])
      return entries.filter(entry => !shown.has(key(entry))).map(entry => entry.name).slice(0, 100)
    },
    /** @param shown - names the user was shown; releases recorded since stay pending. */
    async acknowledge(shown = []) {
      const [entries, seen] = await Promise.all([readReleasedPackages(profileDir), readJson(seenPath)])
      const names = new Set(shown)
      const keys = new Set([...(Array.isArray(seen?.seen) ? seen.seen.filter(item => typeof item === 'string') : []),
        ...entries.filter(entry => names.has(entry.name)).map(key)])
      await writeFile(seenPath, JSON.stringify({ seen: [...keys].slice(-200) }) + '\n', { mode: 0o600 })
    },
  }
}

/**
 * 产品内置的包名：@ustc/tokenworks-desktop 本身和它依赖的全部校园包（构建时写入，见 tools/build/build-campus.mjs）。
 * 读不到（开发环境、测试）时为空。
 * @returns {Promise<Set<string>>}
 */
export async function bundledPackageNames(resolve = createRequire(import.meta.url).resolve) {
  try {
    const manifest = JSON.parse(await readFile(resolve('@ustc/tokenworks-desktop/package.json'), 'utf8'))
    return new Set([manifest.name, ...Object.keys(manifest.dependencies ?? {})].filter(name => typeof name === 'string'))
  } catch { return new Set() }
}

// 底座换了版本线（0.3 → 0.4）后、加载插件之前停用的用户自装插件：没声明 engines.dsh、也没有 @deepseek-ai/dsh* peer 的那些。
// 记录由官方树的 apps/desktop-host/src/paused-plugins.ts 写在插件配置目录里：{paused:[{name, pausedAt, from, to}]}。
const PAUSED_RECORD = '.tokenworks-paused-plugins.json'
const PAUSED_SEEN = '.tokenworks-paused-notice.json'
const pausedKey = entry => `${entry.name}@${entry.pausedAt}`

/** @returns {Promise<{name:string, pausedAt:string}[]>} 暂停过的包；没有记录或记录损坏时为空。 */
export async function readPausedPlugins(profileDir) {
  const record = await readJson(join(profileDir, PAUSED_RECORD))
  if (!Array.isArray(record?.paused)) return []
  return record.paused.filter(entry => typeof entry?.name === 'string' && entry.name.length <= 214 && typeof entry.pausedAt === 'string')
    .map(({ name, pausedAt }) => ({ name, pausedAt }))
}

/** 提示条：还没告诉过用户的暂停插件。与 releasedNotice 的做法相同。 */
export function pausedNotice({ profileDir, home }) {
  const seenPath = join(home, PAUSED_SEEN)
  return {
    async pending() {
      const [entries, seen] = await Promise.all([readPausedPlugins(profileDir), readJson(seenPath)])
      const shown = new Set(Array.isArray(seen?.seen) ? seen.seen : [])
      return [...new Set(entries.filter(entry => !shown.has(pausedKey(entry))).map(entry => entry.name))].slice(0, 100)
    },
    async acknowledge(shown = []) {
      const [entries, seen] = await Promise.all([readPausedPlugins(profileDir), readJson(seenPath)])
      const names = new Set(shown)
      const keys = new Set([...(Array.isArray(seen?.seen) ? seen.seen.filter(item => typeof item === 'string') : []),
        ...entries.filter(entry => names.has(entry.name)).map(pausedKey)])
      await writeFile(seenPath, JSON.stringify({ seen: [...keys].slice(-200) }) + '\n', { mode: 0o600 })
    },
  }
}
