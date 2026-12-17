// 旧版里用户自己装的插件不随会话导入：插件是程序，旧版的文件带着旧运行时的依赖，不能直接拷过来。
// 这里读旧版的安装清单，交给新版的插件管理器重新安装。兼容性由插件管理器判断：与当前运行时不兼容的不会装上，
// 记下来提示用户；需要运行安装脚本的不替用户批准。插件的设置和凭据不迁移。旧数据只读不改。
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_ATTEMPTS = 3
const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
// 旧底座自己生成或随包提供的包，不是用户装的。
const PRODUCT = name => name.startsWith('@eduwork/generated-profile')
// 只接受注册表里的普通版本号或版本范围（如 ^1.2.0、~1.2、>=1 <2、1.x、*、latest）。npm: 别名、git/URL、github:、
// file:/link:、压缩包等来源可能来自被他人改过的旧数据，自动导入不替用户装，列进“需要手动重新安装”。
const VERSION = /^(?:[\^~]|[<>]=?|=)?v?\d{1,9}(?:\.(?:\d{1,9}|[xX*])){0,2}(?:-[0-9A-Za-z.-]{1,64})?(?:\+[0-9A-Za-z.-]{1,64})?$/
export function isRegistryRange(value) {
  if (typeof value !== 'string' || value.length > 256) return false
  if (/^\s*(?:\*|latest|x|X)?\s*$/.test(value)) return value.trim() !== ''
  return value.split('||').every(part => {
    const tokens = part.trim().split(/\s+/).filter(Boolean)
    if (!tokens.length) return false
    // 连字符范围：1.2.3 - 2.3.4
    if (tokens.length === 3 && tokens[1] === '-') return VERSION.test(tokens[0]) && VERSION.test(tokens[2]) && !/^[\^~<>=]/.test(tokens[0] + tokens[2])
    return tokens.every(token => token === '*' || VERSION.test(token))
  })
}

async function manifest(dir) {
  try {
    const info = await lstat(dir)
    if (!info.isDirectory() || info.isSymbolicLink()) return null
    const text = await readFile(join(dir, 'package.json'), 'utf8')
    if (text.length > 1024 * 1024) return null
    return JSON.parse(text)
  } catch { return null }
}

/**
 * 旧版用户装过的插件：名字、重新安装用的 spec、当时是否启用。
 * @param {string} oldHome 旧版数据目录（…/tokenworks-electron/dsh）。
 * @returns {Promise<{name:string,spec:string|null,kind:'registry'|'manual',enabled:boolean}[]>}
 */
export async function readLegacyPlugins(oldHome) {
  const profiles = join(oldHome, 'profiles'), found = new Map()
  for (const profile of await readdir(profiles).catch(() => [])) {
    const dir = join(profiles, profile), row = await manifest(dir)
    const dependencies = row?.dependencies
    if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) continue
    const bundles = Array.isArray(row?.dsh?.profile?.bundles) ? row.dsh.profile.bundles : []
    for (const [name, value] of Object.entries(dependencies)) {
      if (!NAME.test(name) || name.length > 214 || PRODUCT(name) || typeof value !== 'string' || !value || value.length > 2048 || value.startsWith('-')) continue
      if (value.startsWith('workspace:')) continue
      const registry = isRegistryRange(value)
      const spec = registry ? `${name}@${value.trim()}` : null, kind = registry ? 'registry' : 'manual'
      const enabled = bundles.includes(name), previous = found.get(name)
      if (!previous || (enabled && !previous.enabled)) found.set(name, { name, spec, kind, enabled })
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

async function readState(path) {
  try {
    const row = JSON.parse(await readFile(path, 'utf8'))
    if (row?.schemaVersion !== 1 || !Array.isArray(row.results)) throw Error('unexpected')
    return { schemaVersion: 1, attempts: Number.isInteger(row.attempts) ? row.attempts : 0, done: row.done === true, acknowledged: row.acknowledged === true,
      results: row.results.filter(item => typeof item?.name === 'string' && typeof item.outcome === 'string').map(({ name, outcome }) => ({ name, outcome })) }
  } catch { return { schemaVersion: 1, attempts: 0, done: false, acknowledged: false, results: [] } }
}
const writeState = (path, state) => writeFile(path, JSON.stringify(state), { mode: 0o600 })

function outcomeOf(result) {
  if (result?.error?.code === 'incompatible-version') return 'incompatible'
  if (result?.error?.code === 'already-installed') return 'present'
  if (result?.pendingBuilds?.length) return 'needs-approval'
  if (result?.error || !['applied', 'restart-required'].includes(result?.application)) return 'failed'
  return result.application === 'restart-required' ? 'restart' : 'installed'
}

async function installOne(manager, plugin) {
  if (plugin.kind !== 'registry' || plugin.spec === null) return 'manual'
  const options = { enabled: plugin.enabled }
  let outcome = outcomeOf(await manager.installBundle(plugin.spec, options))
  // 旧清单里的版本范围多半只认旧运行时；同名插件的最新版可能已经支持新版。
  if (outcome === 'incompatible' && plugin.kind === 'registry' && plugin.spec !== `${plugin.name}@latest`) {
    outcome = outcomeOf(await manager.installBundle(`${plugin.name}@latest`, options))
  }
  return outcome
}

const view = (state, running) => ({ state: running ? 'running' : state.done ? 'done' : 'idle', acknowledged: state.acknowledged, results: state.results })

/**
 * 每个数据目录只走完一次。因网络等原因没装上的，下次启动再试，最多三次；其余结果不重试。
 * @returns {{status():object, acknowledge():Promise<void>, settled:Promise<void>}}
 */
export function startPluginMigration({ home, findSource, pluginManager, bundled = new Set(), log = () => {} }) {
  const path = join(home, '.tokenworks-plugin-migration.json')
  let state = { schemaVersion: 1, attempts: 0, done: false, acknowledged: false, results: [] }, running = true
  const settled = (async () => {
    state = await readState(path)
    if (state.done || !pluginManager) return
    const source = await findSource()
    if (!source) { state = { ...state, done: true, acknowledged: true }; await writeState(path, state); return }
    const known = new Set((await pluginManager.listBundles()).filter(bundle => bundle.installed || bundle.availability !== 'missing').map(bundle => bundle.name))
    const settledBefore = new Map(state.results.filter(item => item.outcome !== 'failed').map(item => [item.name, item.outcome]))
    // 已内置的（插件管理器不把它们列为插件）不装用户那份：同名的用户包会被桌面后台停用，见 released-packages.js。
    const plugins = (await readLegacyPlugins(source)).filter(plugin => !known.has(plugin.name) && !bundled.has(plugin.name) && !settledBefore.has(plugin.name))
    const before = JSON.stringify(state.results), acknowledged = state.acknowledged
    state = { ...state, attempts: state.attempts + 1, results: state.results.filter(item => item.outcome !== 'failed') }
    await writeState(path, state)
    for (const plugin of plugins) {
      let outcome
      try { outcome = await installOne(pluginManager, plugin) } catch { outcome = 'failed' }
      if (outcome !== 'present') state = { ...state, results: [...state.results, { name: plugin.name, outcome }] }
      await writeState(path, state)
    }
    const failed = state.results.some(item => item.outcome === 'failed')
    // 结果和上次一样、用户已经看过的，不再提示一遍。
    state = { ...state, done: !failed || state.attempts >= MAX_ATTEMPTS,
      acknowledged: state.results.length === 0 || (acknowledged && JSON.stringify(state.results) === before) }
    await writeState(path, state)
    // 只有计数，不含插件名和路径。
    const count = outcome => state.results.filter(item => item.outcome === outcome).length
    log(`tokenworks-plugins: installed=${count('installed') + count('restart')} incompatible=${count('incompatible')} failed=${count('failed')} manual=${count('manual')} other=${count('missing-source') + count('needs-approval')}`)
  })().catch(error => log(`tokenworks-plugins: did not finish: ${error?.code ?? 'error'}`)).finally(() => { running = false })
  return {
    settled,
    status: () => view(state, running),
    async acknowledge() { await settled; state = { ...state, acknowledged: true }; await writeState(path, state) },
  }
}
