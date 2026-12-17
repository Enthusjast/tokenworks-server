// 旧版（0.2.109 及以前）里用户在「设置 → 模型」自己添加的模型服务（个人 API、中转站等），存在旧数据目录
// profiles/desktop-017/cordis.patch.yml 的 llm-pi-ai 一行（config.providers）。0.2.201 换底座时自动导入只带会话和附件，
// 这一行没有带过来，升级后自定义模型就不见了；旧数据目录原样保留，数据还在。
//
// 这里把旧版的服务商定义经配置编辑器（与设置页同一条写入路径，带校验和回滚）合并进新版的 llm-pi-ai：
// 只添加新版里还没有的服务商 ID，已有的（用户在新版里重新加过的）一律不动；学校路由的 ID 不导入。
// API Key 在旧版存于系统凭据库，新版读不到，也不迁移：恢复的服务商保留原来的凭据引用名，用户在设置页重新填 Key 即可。
// 旧数据只读不改；每个数据目录只做一次（已经导入过会话的 0.2.201–0.2.208 用户在下次启动时补上），出现读写失败的最多再试两次。
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MARKER = '.tokenworks-model-migration.json'
const MAX_ATTEMPTS = 3
const ENTRY_ID = 'llm-pi-ai'
// 0.2.1xx 的 Electron 桌面用 desktop-017，更早的同一数据目录可能还留着 desktop；先找前者。
export const LEGACY_PROFILES = Object.freeze(['desktop-017', 'desktop'])
const MAX_PATCH_BYTES = 4 * 1024 * 1024
const MAX_PROVIDERS = 64
// 与官方设置页的 Provider ID 规则一致（小写，开头为字母或数字）。
const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

async function readState(path) {
  try {
    const row = JSON.parse(await readFile(path, 'utf8'))
    if (row?.schemaVersion !== 1) throw Error('unexpected')
    return { attempts: Number.isInteger(row.attempts) ? row.attempts : 0, done: row.done === true }
  } catch { return { attempts: 0, done: false } }
}

async function defaultParse(text) {
  const { parse } = await import('yaml')
  // 旧文件里可能有 !!js 表达式等自定义标签：只取普通数据，标签按字符串读，不执行。
  return parse(text, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => String(value) }] })
}

/**
 * 读旧版 profile 里用户配置的 llm-pi-ai 服务商。文件不存在、不是普通文件或格式不对时按没有算。
 * @param {string} oldHome 旧版数据目录（…/tokenworks-electron/dsh）。
 * @param {(text: string) => unknown | Promise<unknown>} [parse] YAML 解析，测试可替换。
 * @returns {Promise<{ providers: Record<string, object>, profile: string } | null>} 没有自定义服务商时为 null。
 */
export async function readLegacyProviders(oldHome, parse = defaultParse) {
  for (const profile of LEGACY_PROFILES) {
    const path = join(oldHome, 'profiles', profile, 'cordis.patch.yml')
    let info
    try { info = await lstat(path) } catch (error) { if (error?.code === 'ENOENT') continue; throw error }
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_PATCH_BYTES) continue
    const rows = await parse(await readFile(path, 'utf8'))
    if (!Array.isArray(rows)) continue
    // 与 Loader 相同：同一 id 的最后一条带 config 的行生效。
    const row = rows.findLast(row => plain(row) && row.id === ENTRY_ID && row.insert === undefined && Object.hasOwn(row, 'config'))
    const providers = plain(row?.config) && plain(row.config.providers) ? row.config.providers : null
    if (!providers) continue
    const kept = {}
    for (const [id, value] of Object.entries(providers)) {
      if (Object.keys(kept).length >= MAX_PROVIDERS) break
      if (PROVIDER_ID.test(id) && plain(value)) kept[id] = structuredClone(value)
    }
    if (Object.keys(kept).length) return { providers: kept, profile }
  }
  return null
}

/**
 * 把旧服务商加进当前 llm-pi-ai 配置：只加当前没有的 ID，不改已有的；reserved 里的 ID 不导入。
 * @returns {{ config: object, added: string[], present: string[], reserved: string[] }}
 */
export function mergeProviders(current, legacy, reserved = []) {
  const base = plain(current) ? current : {}
  const providers = plain(base.providers) ? { ...base.providers } : {}
  const added = [], present = [], blocked = []
  for (const [id, value] of Object.entries(legacy)) {
    if (reserved.includes(id)) blocked.push(id)
    else if (Object.hasOwn(providers, id)) present.push(id)
    else { providers[id] = structuredClone(value); added.push(id) }
  }
  return { config: { ...base, providers }, added, present, reserved: blocked }
}

/**
 * 把旧版的自定义模型服务恢复到新数据目录。
 * @param {{ home: string, findSource: () => Promise<string|null>,
 *   editor: () => ({ edit(change: (current: object) => object): Promise<void> } | null),
 *   reserved?: string[], parse?: (text: string) => unknown, log?: (message: string) => void }} options
 *   editor 返回 llm-pi-ai 的配置编辑入口；配置编辑器或该插件还没起来时返回 null，这次不做、不计次数。
 * @returns {Promise<{ added: number, present: number, skipped: number, failed: number } | null>} 没有做时为 null。
 */
export async function migrateLegacyModels({ home, findSource, editor, reserved = [], parse, log = () => {} }) {
  const marker = join(home, MARKER), state = await readState(marker)
  if (state.done) return null
  const source = await findSource()
  if (!source) return null
  const result = { added: 0, present: 0, skipped: 0, failed: 0 }
  let legacy = null
  try { legacy = await readLegacyProviders(source, parse) }
  catch { result.failed++ }
  if (legacy) {
    const target = editor()
    if (!target) return null
    const ids = Object.keys(legacy.providers)
    // 先一起写；新版校验不过（比如某个旧字段已不再支持）时逐个写，坏的一个不连累其他。
    const write = async subset => {
      let merged
      await target.edit(current => {
        merged = mergeProviders(current, Object.fromEntries(subset.map(id => [id, legacy.providers[id]])), reserved)
        return merged.config
      })
      return merged
    }
    const count = merged => { result.added += merged.added.length; result.present += merged.present.length; result.skipped += merged.reserved.length }
    try { count(await write(ids)) }
    catch {
      for (const id of ids) {
        try { count(await write([id])) }
        catch (error) {
          // 配置编辑器在写入期间被重新加载等暂时性问题下次再试；校验不过的不会自己变好，不再重试。
          if (/no longer (available|active)|changed during reload/.test(error?.message ?? '')) result.failed++
          else result.skipped++
        }
      }
    }
  }
  const attempts = state.attempts + 1, done = result.failed === 0 || attempts >= MAX_ATTEMPTS
  await writeFile(marker, JSON.stringify({ schemaVersion: 1, attempts, done, ...result }) + '\n', { mode: 0o600 }).catch(() => {})
  log(`tokenworks-import: models added=${result.added} present=${result.present} skipped=${result.skipped} failed=${result.failed}`)
  return result
}

/**
 * 用官方配置编辑器包出 llm-pi-ai 的编辑入口（与设置页同一路径）；配置编辑器或该条目不在时为 null。
 * @param {{ entries(): Array<{ options: { id: string } }>, edit(entry: object, change: (current: object) => object): Promise<void> } | undefined} configEditor
 */
export function piAiEditor(configEditor) {
  if (typeof configEditor?.entries !== 'function' || typeof configEditor.edit !== 'function') return null
  const entry = configEditor.entries().find(entry => entry?.options?.id === ENTRY_ID)
  return entry ? { edit: change => configEditor.edit(entry, current => change(current)) } : null
}
