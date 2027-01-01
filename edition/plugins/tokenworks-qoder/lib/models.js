// 用户账号可用的 Qoder 模型、每个模型的开关，以及是否已同意把整段对话发给 Qoder。
// 存在插件自己的 Qoder 目录里，关闭 Qoder 时随目录一起删除。不含账号信息。
import { readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const FILE = '.tokenworks-models.json'
/** Qoder CLI 的上下文档位（token），见 https://docs.qoder.cn/cli/models 。没设置过的模型用 1M。 */
export const CONTEXT_WINDOWS = [200_000, 400_000, 1_000_000]
const DEFAULT_CONTEXT = 1_000_000
/** 自动选模型的两项不显示：用户看不出实际用的是哪个模型。 */
const HIDDEN = new Set(['auto', 'fast'])
export const isShown = id => !HIDDEN.has(id)
const EMPTY = { agreed: false, enabled: [], models: [], contexts: {} }
const EFFORT_OPTION = 'reasoning_effort'
// 实测 Qoder 给的顺序不固定（同一批模型里有的把 xhigh 排第一），按推理深度排好，界面上才看得懂。不认识的档位保持原顺序排在最后。
const DEPTH = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
const depth = id => { const at = DEPTH.indexOf(id); return at < 0 ? DEPTH.length : at }

const usable = rows => [...new Map(rows.filter(row => typeof row?.id === 'string' && row.id && typeof row?.name === 'string' && row.name).map(row => [row.id, { id: row.id, name: row.name }])).values()]

/** ACP 的配置项里，思考强度按当前模型给出；没有这一项说明这个模型不支持。 */
export function readEfforts(configOptions) {
  const option = (Array.isArray(configOptions) ? configOptions : []).find(row => row?.id === EFFORT_OPTION)
  const efforts = usable((option?.options ?? []).map(row => ({ id: row?.value, name: row?.name }))).sort((a, b) => depth(a.id) - depth(b.id))
  if (efforts.length === 0) return undefined
  return { efforts, ...(efforts.some(row => row.id === option.currentValue) ? { defaultEffort: option.currentValue } : {}) }
}

/** ACP 只在说明文字里给倍率和能力，如 “Reasoning · Vision · New · 0.40x Credit”。 */
export function readModel(row) {
  if (typeof row?.modelId !== 'string' || !row.modelId || typeof row.name !== 'string' || !row.name) return undefined
  const rate = /(\d+(?:\.\d+)?)x Credit/i.exec(row.description ?? '')?.[1]
  const model = {
    id: row.modelId.slice(0, 200),
    name: row.name.replace(/\s*\(default\)$/i, '').slice(0, 100),
    rate: rate === undefined ? null : Number(rate),
    // Qoder 在说明里标出会看图的模型；没标出的不能发图片，否则会被网关拒绝。
    vision: /\bVision\b/i.test(String(row.description ?? '')),
  }
  const efforts = usable(Array.isArray(row.efforts) ? row.efforts : [])
  if (efforts.length > 0) {
    model.efforts = efforts
    if (efforts.some(item => item.id === row.defaultEffort)) model.defaultEffort = row.defaultEffort
  }
  return model
}

export function createModels(root) {
  const file = join(root, FILE)
  let value = EMPTY
  function load() {
    value = EMPTY
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(saved.models) && Array.isArray(saved.enabled)) value = { agreed: saved.agreed === true, enabled: saved.enabled.filter(id => typeof id === 'string'), models: saved.models.filter(row => typeof row?.id === 'string' && typeof row.name === 'string' && isShown(row.id)),
        contexts: Object.fromEntries(Object.entries(saved.contexts ?? {}).filter(([, size]) => CONTEXT_WINDOWS.includes(size))) }
    } catch { /* 还没有，或文件损坏：当作都没开 */ }
  }
  let writing = Promise.resolve()
  const save = next => {
    value = next
    const text = JSON.stringify(next)
    writing = writing.catch(() => {}).then(async () => { await writeFile(`${file}.tmp`, text, { mode: 0o600 }); await rename(`${file}.tmp`, file) })
    return writing
  }
  load()
  const context = id => Object.hasOwn(value.contexts, id) ? value.contexts[id] : DEFAULT_CONTEXT
  return {
    load,
    forget() { value = EMPTY },
    all: () => value.models.map(row => ({ ...row, enabled: value.enabled.includes(row.id), context: context(row.id) })),
    enabled: () => value.models.filter(row => value.enabled.includes(row.id)),
    agreed: () => value.agreed,
    context,
    setContext: (id, size) => save({ ...value, contexts: { ...value.contexts, [id]: size } }),
    /** 账号里没有了的模型自动关掉。 */
    replace: rows => save({ ...value, models: rows, enabled: value.enabled.filter(id => rows.some(row => row.id === id)) }),
    set: (id, on) => save({ ...value, agreed: value.agreed || on, enabled: on ? [...new Set([...value.enabled, id])] : value.enabled.filter(row => row !== id) }),
    settled: () => writing.catch(() => {}),
  }
}
