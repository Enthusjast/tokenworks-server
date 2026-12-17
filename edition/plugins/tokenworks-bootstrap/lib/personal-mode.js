// 个人模型：不登录统一身份认证，使用用户在「设置 → 模型」里自己配置的模型服务。
//
// 部署开关与 Claude Desktop 的 deploymentMode 同义：any（默认）时登录页可以选择「使用个人模型」；
// school 时只能登录学校（对应 Claude 的 1p）。选择记在数据目录的 tokenworks-personal.json，
// 登录页、账户入口和「配置尚未获取」的提示都读这一份。登录学校成功（取到学校配置）后自动退出个人模型。

import { readFileSync } from 'node:fs'
import { writeFileAtomicSync } from './atomic-write.mjs'

export const DEPLOYMENT_MODES = Object.freeze(['any', 'school'])

export function personalModeStore(file, log = {}) {
  return {
    load() {
      try { return JSON.parse(readFileSync(file, 'utf8')).active === true }
      catch { return false }
    },
    save(active) {
      try { writeFileAtomicSync(file, JSON.stringify({ active }) + '\n') }
      catch (error) { log.warn?.(`tokenworks-bootstrap: 无法记录个人模型设置：${error?.message ?? error}`); throw error }
    },
  }
}

/**
 * 默认模型还停在学校路由（或没有）时，换成用户配置的第一个可用模型。用户已选了别的模型时不动。
 * @param {{ currentSelection(): { provider: string, model: string }, saveSelection(next: object): Promise<void> } | undefined} defaults
 * @param {{ listProviders(): { id: string }[], listModels(id: string): Promise<{ id: string }[]> } | undefined} llm
 * @returns {Promise<{ provider: string, model: string } | null>}
 */
export async function adoptPersonalDefault(defaults, llm, routeId) {
  if (!defaults || !llm) return null
  let current
  try { current = defaults.currentSelection() } catch { current = null }
  if (current?.provider && current.provider !== routeId && current.model) return null
  for (const provider of llm.listProviders()) {
    if (!provider?.id || provider.id === routeId) continue
    let models
    try { models = await llm.listModels(provider.id) } catch { continue }
    const model = models?.find(candidate => typeof candidate?.id === 'string' && candidate.id)
    if (!model) continue
    const next = { provider: provider.id, model: model.id }
    await defaults.saveSelection(next)
    return next
  }
  return null
}

/**
 * 当前默认模型是个人服务商的哪个模型；还停在学校路由、没有默认或读不到时为 null。
 * @param {{ currentSelection(): { provider: string, model: string } } | undefined} defaults
 * @param {string} routeId - 学校路由的服务商 ID。
 * @returns {string | null}
 */
export function personalDefaultModel(defaults, routeId) {
  let current
  try { current = defaults?.currentSelection() } catch { return null }
  return current?.provider && current.provider !== routeId && typeof current.model === 'string' && current.model ? current.model : null
}

/**
 * @param {{ mode: 'any' | 'school', store: ReturnType<typeof personalModeStore>, adopt?: () => Promise<unknown>,
 *   current?: () => string | null, onChange?: (active: boolean) => void, log?: object }} options
 * current 返回当前默认模型（只在它是个人服务商的模型时；还停在学校路由或没有时为 null），
 * 界面据此提示「先添加一个模型」或「已设为默认模型」。
 */
export function createPersonalMode({ mode, store, adopt = async () => null, current = () => null, onChange = () => {}, log = {} }) {
  const available = mode === 'any'
  let active = available && store.load()
  let adopting = null
  // 界面轮询时顺带调用：用户在「设置 → 模型」里刚加好服务商，下一轮就把默认模型换过去，不必再手动选。
  const nudge = () => {
    if (!active || adopting) return adopting
    adopting = Promise.resolve().then(adopt)
      .catch(error => log.warn?.(`tokenworks-bootstrap: 个人模型设为默认失败：${error?.message ?? error}`))
      .finally(() => { adopting = null })
    return adopting
  }
  const model = () => { try { return current() ?? null } catch { return null } }
  // 只在个人模型时带 model，学校模式的状态保持原样。
  const status = () => active ? { available, active, model: model() } : { available, active }
  return {
    status,
    active: () => active,
    nudge,
    set(next) {
      const value = available && next === true
      if (value === active) return status()
      store.save(value)
      active = value
      onChange(active)
      if (active) void nudge()
      return status()
    },
  }
}
