// Codex 账号可用模型、思考强度与用户同意状态持久化（原子 0600 写盘，默认全关）。
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { validWindow } from './acp-context.mjs'

const FILE = '.tokenworks-codex-models.json'
const DEPTH = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
const depth = id => { const at = DEPTH.indexOf(id); return at < 0 ? DEPTH.length : at }

const usable = rows => [
  ...new Map(
    (Array.isArray(rows) ? rows : [])
      .filter(row => typeof row?.id === 'string' && row.id && typeof row?.name === 'string' && row.name)
      .map(row => {
        const id = row.id.slice(0, 200)
        const name = row.name.slice(0, 100)
        const model = { id, name }
        if (validWindow(row.contextWindow)) model.contextWindow = row.contextWindow
        if (Array.isArray(row.efforts)) {
          const efforts = row.efforts
            .filter(item => typeof item?.id === 'string' && item.id && typeof item?.name === 'string' && item.name)
            .map(item => ({ id: item.id, name: item.name }))
          if (efforts.length > 0) {
            model.efforts = efforts
            if (efforts.some(item => item.id === row.defaultEffort)) model.defaultEffort = row.defaultEffort
          }
        }
        return [id, model]
      }),
  ).values(),
]

export function readModelsFromConfig(configOptions) {
  const option = (Array.isArray(configOptions) ? configOptions : []).find(
    row => row?.category === 'model' || row?.id === 'model',
  )
  return usable((option?.options ?? []).map(row => ({ id: row?.value, name: row?.name, contextWindow: row?.contextWindow })))
}

export function readThoughtLevels(configOptions) {
  const option = (Array.isArray(configOptions) ? configOptions : []).find(
    row => row?.category === 'thought_level' || row?.id === 'thought_level' || row?.id === 'reasoning_effort',
  )
  const levels = usable((option?.options ?? []).map(row => ({ id: row?.value, name: row?.name })))
    .sort((a, b) => depth(a.id) - depth(b.id))
  if (levels.length === 0) return undefined
  return {
    optionId: option.id,
    levels,
    ...(levels.some(row => row.id === option.currentValue) ? { defaultLevel: option.currentValue } : {}),
  }
}

export function createModels(root) {
  const file = join(root, FILE)
  let value = { connected: false, modelConsent: false, enabled: [], models: [] }

  function load() {
    value = { connected: false, modelConsent: false, enabled: [], models: [] }
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(saved.models) && Array.isArray(saved.enabled)) {
        const models = usable(saved.models)
        value = {
          // 旧版在登录时即保存 agreed，不能据此恢复整段对话授权。
          connected: saved.connected === true || saved.agreed === true,
          modelConsent: saved.modelConsent === true,
          models,
          enabled: saved.modelConsent !== true ? [] : saved.enabled.filter(id => typeof id === 'string' && models.some(m => m.id === id)),
        }
      }
    } catch { /* 默认全关 */ }
  }

  let writing = Promise.resolve()
  const save = next => {
    value = next
    const text = JSON.stringify(next)
    writing = writing.catch(() => {}).then(async () => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(`${file}.tmp`, text, { mode: 0o600 })
      await rename(`${file}.tmp`, file)
    })
    return writing
  }

  load()
  return {
    load,
    forget() { return save({ connected: false, modelConsent: false, enabled: [], models: [] }) },
    all: () => value.models.map(row => ({ ...row, enabled: value.enabled.includes(row.id) })),
    enabled: () => value.models.filter(row => value.enabled.includes(row.id)),
    connected: () => value.connected,
    connect: () => save({ ...value, connected: true }),
    agreed: () => value.modelConsent,
    replace: rows => {
      const models = usable(rows)
      return save({ ...value, models, enabled: value.enabled.filter(id => models.some(m => m.id === id)) })
    },
    set: (id, on) => save({
      ...value,
      modelConsent: value.modelConsent || on,
      enabled: on ? [...new Set([...value.enabled, id])] : value.enabled.filter(item => item !== id),
    }),
    settled: () => writing.catch(() => {}),
  }
}
