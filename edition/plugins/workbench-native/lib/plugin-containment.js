// 用户自己装的插件在事件监听里出程序错误（典型是调用了新底座已删掉的接口，如 0.2.2-rc.2 删掉的 agents.roots()）时，
// 不让它连累新建会话这类核心操作：事件总线跳过这个监听（官方树 vendor/cordis/src/events.ts 的 contain），这里决定
// 哪些监听算“用户自装的”、哪些错误可以跳过，并把这个插件停用、记下来告诉用户。
// 只管用户装进插件配置目录的包：安装包自带的插件出错照旧暴露。只跳过 TypeError / ReferenceError：插件有意抛出的
// 错误（比如按策略拒绝创建）照旧生效。监听一直不返回时，只对列在 TIMEOUTS 里的事件限时：到时间不再等它，同样停用。
// 同一进程里没有沙箱：同步死循环、改全局状态、原生模块崩溃都拦不住。
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const RECORD = '.tokenworks-contained-plugins.json'
const SEEN = '.tokenworks-contained-notice.json'
const PROGRAMMING = new Set(['TypeError', 'ReferenceError'])
// 等用户自装插件的监听最多多久（毫秒）。只列有人在等、而且正常情况下很快的事件：新建或打开会话。
// 没列的事件不限时，比如回合结束时跑用户脚本的钩子本来就可能很久。
export const TIMEOUTS = Object.freeze({ 'agent/created': 30_000 })
const key = entry => `${entry.name}@${entry.containedAt}`

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return null }
}

/** 错误是不是程序错误。按名字认：插件可能运行在另一个模块实例里，instanceof 不可靠。 */
export function isProgrammingError(error) {
  return error instanceof TypeError || error instanceof ReferenceError
    || (error !== null && typeof error === 'object' && PROGRAMMING.has(error.name))
}

/**
 * 用户自装的包名对应的插件条目：{条目 id → 包名}。条目 id 取自插件管理器的 listBundles。
 * @param {object[]} bundles listBundles() 的结果。
 * @param {Set<string>} bundled 产品内置的包名（校园包）。
 * @returns {Map<string,string>}
 */
export function userPluginEntries(bundles, bundled = new Set()) {
  const entries = new Map()
  for (const bundle of Array.isArray(bundles) ? bundles : []) {
    // 用户装进 profile、安装包不带的：installed 且文件在 profile 里。安装包也带的那些 availability 是 installation。
    if (bundle?.installed !== true || bundle.availability !== 'profile' || typeof bundle.name !== 'string' || bundled.has(bundle.name)) continue
    for (const row of Array.isArray(bundle.rows) ? bundle.rows : []) if (typeof row?.entryId === 'string') entries.set(row.entryId, bundle.name)
  }
  return entries
}

/** @returns {Promise<{name:string, containedAt:string, disabled:boolean}[]>} */
export async function readContainedPlugins(home) {
  const record = await readJson(join(home, RECORD))
  if (!Array.isArray(record?.contained)) return []
  return record.contained.filter(entry => typeof entry?.name === 'string' && entry.name.length <= 214 && typeof entry.containedAt === 'string')
    .map(({ name, containedAt, disabled }) => ({ name, containedAt, disabled: disabled === true }))
}

/** 提示条：还没告诉过用户的被停用插件。与 released-packages.js 的做法相同。 */
export function containedNotice({ home }) {
  const seenPath = join(home, SEEN)
  return {
    async pending() {
      const [entries, seen] = await Promise.all([readContainedPlugins(home), readJson(seenPath)])
      const shown = new Set(Array.isArray(seen?.seen) ? seen.seen : [])
      return [...new Set(entries.filter(entry => !shown.has(key(entry))).map(entry => entry.name))].slice(0, 100)
    },
    async acknowledge(shown = []) {
      const [entries, seen] = await Promise.all([readContainedPlugins(home), readJson(seenPath)])
      const names = new Set(shown)
      const keys = new Set([...(Array.isArray(seen?.seen) ? seen.seen.filter(item => typeof item === 'string') : []),
        ...entries.filter(entry => names.has(entry.name)).map(key)])
      await writeFile(seenPath, JSON.stringify({ seen: [...keys].slice(-200) }) + '\n', { mode: 0o600 })
    },
  }
}

/**
 * @param {{
 *   home: string, listBundles: () => Promise<object[]>, bundled?: Set<string> | (() => Promise<Set<string>>),
 *   disable?: (name: string) => Promise<unknown>, report?: (event: {type:string, reason:string}) => unknown,
 *   log?: (message: string) => void, now?: () => number, wait?: () => Promise<void>, timeouts?: Record<string, number>,
 * }} deps disable 停用一个包（插件管理器），等当前这次事件分发走完（wait）再做；report 记一条错误上报，只有事件名和错误类别，不含插件名。
 * @returns {{applies(ctx:object):boolean, timeout(ctx:object, name:string|symbol):number|undefined, absorb(ctx:object, error:unknown, name:string|symbol):boolean, refresh():Promise<void>, settled():Promise<void>}}
 */
export function createPluginContainment({ home, listBundles, bundled = new Set(), disable, report, log = () => {}, now = Date.now, timeouts = TIMEOUTS, wait = () => new Promise(resolve => setTimeout(resolve, 1000)) }) {
  let entries = new Map(), owners = new WeakMap(), tail = Promise.resolve()
  const handled = new Set()
  // 条目 id 用 ":" 分层：插件自己再加载的子插件，条目 id 以它的 id 为前缀。
  const ownerOf = ctx => {
    const fiber = ctx?.fiber
    if (fiber === null || typeof fiber !== 'object') return undefined
    if (owners.has(fiber)) return owners.get(fiber)
    let id = fiber.entry?.id, name
    while (typeof id === 'string' && id && name === undefined) {
      name = entries.get(id)
      const cut = id.lastIndexOf(':')
      id = cut > 0 ? id.slice(0, cut) : ''
    }
    owners.set(fiber, name)
    return name
  }
  const enqueue = task => { tail = tail.then(task).catch(error => log(`tokenworks-plugins: containment record failed: ${error?.code ?? 'error'}`)) }
  return {
    applies: ctx => entries.size > 0 && ownerOf(ctx) !== undefined,
    timeout: (ctx, name) => typeof name === 'string' && Object.hasOwn(timeouts, name) && ownerOf(ctx) !== undefined ? timeouts[name] : undefined,
    absorb(ctx, error, name) {
      const plugin = ownerOf(ctx)
      const stuck = error?.name === 'ListenerTimeoutError'
      if (plugin === undefined || (!stuck && !isProgrammingError(error))) return false
      if (!handled.has(plugin)) {
        handled.add(plugin)
        const event = typeof name === 'string' ? name : 'symbol'
        // 日志只在本机，写明插件名和报错，方便用户和开发者对上；上报只带事件名和错误类别。
        log(`tokenworks-plugins: contained ${plugin} on ${event}: ${String(error?.name ?? 'Error')}: ${String(error?.message ?? '').slice(0, 200)}`)
        const kind = stuck ? 'timeout' : String(error?.name ?? 'error').toLowerCase()
        try { void Promise.resolve(report?.({ type: 'plugin-contained', reason: `${event.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}/${kind}` })).catch(() => {}) } catch { /* 上报不影响隔离 */ }
        enqueue(async () => {
          let disabled = false
          try { if (disable) { await wait(); disabled = await disable(plugin) !== false } } catch (failure) { log(`tokenworks-plugins: could not disable ${plugin}: ${failure?.code ?? 'error'}`) }
          const record = await readJson(join(home, RECORD))
          const contained = [...(Array.isArray(record?.contained) ? record.contained : []), { name: plugin, containedAt: new Date(now()).toISOString(), disabled }].slice(-100)
          await writeFile(join(home, RECORD), JSON.stringify({ contained }) + '\n', { mode: 0o600 })
        })
      }
      return true
    },
    async refresh() {
      try { entries = userPluginEntries(await listBundles(), typeof bundled === 'function' ? await bundled() : bundled) } catch (error) { log(`tokenworks-plugins: containment list failed: ${error?.code ?? 'error'}`) }
      owners = new WeakMap()
    },
    settled: () => tail,
  }
}
