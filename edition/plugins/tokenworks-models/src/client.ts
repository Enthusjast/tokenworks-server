import React, { useEffect, useState, useSyncExternalStore } from 'react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import descriptors from '../lib/typert.remote-client.js'
// 学校常量在 edition/shared/campus.mjs，打包时内联进 lib/client.js。
import { LLM_PLATFORM_URL } from '../../../shared/campus.mjs'

const h = React.createElement
// Tag、StateDot 自 DSH 0.3 起由官方基础组件提供（插件下限 >=0.3.0-rc.2）。
const { Button, Input, Tag, StateDot } = primitives
const zh = () => document.documentElement.lang.toLowerCase().startsWith('zh')
const copy = () => zh() ? {
  title: '模型详情', heading: '学校模型', imageHeading: '生图模型', imageHint: '在对话中让 Agent 画图即可使用，每次生成前会请你确认；不能在上方选为对话模型。', imageSizes: '尺寸', imageDefaultSize: '由服务决定', source: '模型信息由大模型公共服务平台下发：', platform: '大模型公共服务平台', hint: '本机上下文上限只影响这台电脑，保存后在下一次请求生效；调小会更早压缩历史，也可能丢失细节，并不保证减少用量。',
  loading: '正在读取模型…', personal: '当前使用你自己添加的模型。登录统一身份认证后可以使用学校提供的模型，默认模型会换回学校模型；你添加的模型和会话都会保留。', schoolAccount: '学校账号', signedOut: '未登录', signIn: '登录统一身份认证', signInFailed: '没能切换到学校登录，请重试。', empty: '登录后查看学校模型；已登录时请等待配置下发或重试。', retry: '重试', name: '模型', modelId: '模型 ID', context: '学校提供的上下文上限', output: '学校提供的最大输出', effective: '当前生效上下文', local: '本机上下文上限',
  default: '默认：跟随学校', save: '保存', reset: '恢复默认', expand: '详情', collapse: '收起', localTag: '已设本机上限', saving: '保存中…', saved: '已保存，下一次请求生效', unspecified: '未下发', tokens: 'tokens',
  unavailable: '上下文或最大输出上限未下发，或没有安全的下调空间，暂不能修改。', ignored: '已保存的本机值不适用于当前学校配置，现已跟随学校上限。',
  issues: {
    'llm-enrollment': '你还没有在大模型公共服务平台完成注册（或已超过 24 小时未登录平台），暂时无法分配模型。请在浏览器打开平台并登录一次，词元工坊会在 10 分钟内自动恢复。',
    'llm-key-unusable': '你在大模型公共服务平台的 API Key 已停用或过期。请登录平台处理后，词元工坊会在 10 分钟内自动恢复。',
  }, openPlatform: '打开大模型公共服务平台',
  states: { healthy: '正常', unhealthy: '拥塞', unknown: '状态未知' }, platformStatus: '平台状态', checkedAt: '平台检测于', busyHint: '大模型公共服务平台检测为拥塞，可换其他模型',
  range: '可设置范围', tools: '工具调用', reasoning: '推理', vision: '支持图片', contextLength: '上下文长度', efforts: '推理等级', preferred: '默认等级', failed: '模型信息读取失败', invalid: '请输入范围内的整数',
} : {
  title: 'Model details', heading: 'School models', imageHeading: 'Image models', imageHint: 'Ask the agent to draw in a conversation; each generation asks for your approval first. These cannot be chosen as chat models.', imageSizes: 'Sizes', imageDefaultSize: 'Chosen by the service', source: 'Model information is provided by the USTC public LLM platform: ', platform: 'USTC public LLM platform', hint: 'Local context limits apply only to this computer and take effect on the next request. Smaller limits compact history sooner, may lose detail, and do not guarantee lower usage.',
  loading: 'Loading models…', personal: 'You are using models you added. Sign in with USTC Unified Identity to use school models; the default switches back to a school model, and your own models and conversations are kept.', schoolAccount: 'School account', signedOut: 'Signed out', signIn: 'Sign in with USTC Unified Identity', signInFailed: 'Could not switch to USTC sign-in. Please try again.', empty: 'Sign in to view school models. If signed in, wait for configuration or retry.', retry: 'Retry', name: 'Model', modelId: 'Model ID', context: 'School-provided context limit', output: 'School-provided max output', effective: 'Effective context', local: 'Local context limit',
  default: 'Default: follow school', save: 'Save', reset: 'Restore default', expand: 'Details', collapse: 'Hide', localTag: 'Local limit set', saving: 'Saving…', saved: 'Saved; applies to the next request', unspecified: 'Not provided', tokens: 'tokens',
  unavailable: 'Context/output limits are missing, or no safe adjustment range is available.', ignored: 'The saved local limit does not fit the current school configuration; following the school default.',
  issues: {
    'llm-enrollment': 'You have not registered on the USTC public LLM platform yet (or have not signed in there in the last 24 hours), so no models can be assigned. Sign in to the platform once in your browser; TokenWorks recovers automatically within 10 minutes.',
    'llm-key-unusable': 'Your API key on the USTC public LLM platform is disabled or expired. Fix it on the platform; TokenWorks recovers automatically within 10 minutes.',
  }, openPlatform: 'Open the USTC public LLM platform',
  states: { healthy: 'Normal', unhealthy: 'Congested', unknown: 'Status unknown' }, platformStatus: 'Platform status', checkedAt: 'checked by the platform at', busyHint: 'The USTC public LLM platform reports this model as congested; consider another model',
  range: 'Allowed range', tools: 'Tools', reasoning: 'Reasoning', vision: 'Images', contextLength: 'Context length', efforts: 'Reasoning levels', preferred: 'Default level', failed: 'Could not load model information', invalid: 'Enter an integer in the allowed range',
}
const number = (value: number | null) => value === null ? copy().unspecified : new Intl.NumberFormat(zh() ? 'zh-CN' : 'en').format(value)
const compactContext = (value: number) => {
  const scale = value >= 1_000_000 ? 1_000_000 : value >= 1_000 ? 1_000 : 1
  return new Intl.NumberFormat(zh() ? 'zh-CN' : 'en', { maximumFractionDigits: 1 }).format(value / scale) + (scale === 1_000_000 ? 'M' : scale === 1_000 ? 'K' : '')
}
// 平台检测时间按本机时区显示时:分
const clock = (iso: string) => new Intl.DateTimeFormat(zh() ? 'zh-CN' : 'en', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
const warn = 'var(--dsw-alias-state-warn-label,var(--dsw-alias-label-secondary))'
const congested = (row: ModelRow) => row.status?.state === 'unhealthy'
// 与宿主侧 tokenworks-bootstrap/lib/model-status.js 的 MAX_AGE_MS 一致：界面每 60 秒才刷新一次，渲染时再按检测时间判断。
const STATUS_MAX_AGE_MS = 15 * 60_000
const capabilities = (row: ModelRow) => (['tools', 'reasoning', 'vision'] as const).filter(key => row.capabilities[key]).map(key => copy()[key])

// ---- 类型：宿主端 list() 的快照（lib/index.js 的 snapshot）与界面用到的远程服务 ----
type StatusState = 'healthy' | 'unhealthy' | 'unknown'
interface ModelStatus { state: StatusState, checkedAt: string }
export interface ModelRow {
  id: string, name: string, description?: string, details?: string, badge?: string | null
  capabilities: { tools?: boolean, reasoning?: boolean, vision?: boolean }
  contextWindow: number | null, maxOutputTokens: number | null, effectiveContext: number | null
  minimumContext: number | null, savedContext: number | null, overrideApplied: boolean, adjustable: boolean
  reasoningEfforts: string[], defaultReasoningEffort?: string | null, status?: ModelStatus | null
}
interface ImageModel { id: string, name: string, sizes: string[] }
interface ModelSnapshot {
  provider?: string, ready?: boolean, issue?: string | null, preferencesError?: string
  models?: ModelRow[], imageModels?: ImageModel[], personal?: boolean
}
export interface StoreState { value: ModelSnapshot | null, loading: boolean, error: string, personal: boolean }
type RemoteResult<T> = { ok?: boolean, value?: T, error?: { message?: string } } | null | undefined
interface ModelsRemote {
  list(): Promise<RemoteResult<ModelSnapshot>>
  setContext(id: string, limit: number | null | undefined): Promise<RemoteResult<ModelSnapshot>>
}
/** tokenworks-bootstrap 的远程服务 tokenworksAccount（这里只用 setPersonal）。 */
interface AccountRemote { setPersonal(active: boolean): Promise<RemoteResult<{ active?: boolean }>> }
type ModelStore = ReturnType<typeof createModelStore>

// One store drives the settings detail view and the composer model picker labels.
// account() 返回 tokenworks-bootstrap 的远程服务 tokenworksAccount（还没挂上时为 null），只用于「登录统一身份认证」。
export function createModelStore(remote: ModelsRemote, account: () => AccountRemote | null = () => null) {
  let state: StoreState = { value: null, loading: true, error: '', personal: false }
  let generation = 0
  let pending: Promise<void> | null = null
  let saving = false
  let mutations = Promise.resolve()
  const listeners = new Set<() => void>()
  const update = (next: StoreState) => { state = next; for (const listener of listeners) listener() }
  const unwrap = async <T>(promise: Promise<RemoteResult<T>>): Promise<T> => {
    const response = await promise
    if (response?.ok !== true) throw new Error(response?.error?.message || copy().failed)
    return response.value as T
  }
  return {
    subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) },
    getSnapshot() { return state },
    reset() { generation++; pending = null; update({ value: null, loading: true, error: '', personal: state.personal }) },
    refresh(): Promise<void> {
      if (saving) return Promise.resolve()
      if (pending) return pending
      const current = generation
      // 个人模型（登录页「使用个人模型」）时学校模型本来就没有，设置页据此换掉「登录后查看」和重试。
      // 是否个人模型随 list() 一起回来（宿主端读 tokenworks-bootstrap 的状态），没有这个字段时按学校模式。
      const request = unwrap(remote.list()).then(value => {
        if (current === generation) update({ value, loading: false, error: '', personal: value?.personal === true })
      }).catch(error => {
        if (current === generation) update({ ...state, loading: false, error: error.message })
      }).finally(() => { if (current === generation) pending = null })
      pending = request
      return request
    },
    // 设置页「登录统一身份认证」：和左下角账户菜单一样只关掉个人模型，登录页随即出现；已加的模型和会话都保留。
    // 通知 tokenworks-bootstrap 立即重读状态，不必等下一轮轮询。
    // tokenworksAccount 没挂上时直接失败，界面显示「没能切换到学校登录」。
    leavePersonal() {
      const target = account()
      if (!target) return Promise.reject(new Error(copy().signInFailed))
      return unwrap(target.setPersonal(false)).then(value => {
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('tokenworks:personal-changed'))
        update({ ...state, personal: value?.active === true })
      })
    },
    save(id: string, limit: number | null | undefined) {
      const operation = mutations.then(async () => {
        // Discard reads dispatched before this mutation; serialize all row saves.
        const current = ++generation
        pending = null
        saving = true
        try {
          const value = await unwrap(remote.setContext(id, limit))
          if (current === generation) update({ value, loading: false, error: '', personal: state.personal })
        } finally { saving = false }
      })
      mutations = operation.catch(() => {})
      return operation
    },
  }
}

function useLanguage() {
  const [, tick] = useState(0)
  useEffect(() => {
    const observer = new MutationObserver(() => tick(value => value + 1))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => observer.disconnect()
  }, [])
}

// 模型下拉框（官方 ui-model-selection 的 conversation.input.model.label）里要显示的平台状态：
// 只认学校模型（provider 与 store 一致、模型 id 精确匹配），只给「正常 / 拥塞」，个人模型、未知、取不到或超过 15 分钟都返回 null。
export function menuStatus(state: StoreState | null | undefined, provider: string | undefined, model: string | undefined, now = Date.now()) {
  if (state?.personal || state?.value?.provider !== provider) return null
  // 类型检查发现：provider 为 undefined 且快照还没到（value 为 null）时这里会抛错；本提交只补类型、不改行为，见回报。
  const status = state!.value!.models?.find(item => item.id === model)?.status
  if (status?.state !== 'healthy' && status?.state !== 'unhealthy') return null
  const at = Date.parse(status.checkedAt)
  if (!Number.isFinite(at) || now - at > STATUS_MAX_AGE_MS) return null
  return status
}
// 目录角标的文字可能是按语言给的对象：按当前界面语言取，取不到用英文（同官方 locale.resolveText 的退路）。
const badgeText = (text: string | Record<string, string> | null | undefined) => {
  if (typeof text === 'string') return text
  const lang = document.documentElement.lang || 'en'
  return text?.[lang] ?? text?.[lang.split('-')[0]] ?? text?.en ?? Object.values(text ?? {})[0] ?? ''
}
// 扩展位会同时替换名称和角标，所以照官方的样子画回来：按钮里角标在名称前，菜单里在名称后；名称过长截断，角标和状态始终可见。
// 正常：菜单行名称后一个官方 StateDot 绿点；拥塞：菜单行加 warning 色调的「拥塞」Tag，输入框按钮只在名称前加一个告警点。
// 用词和色调同设置卡片（正常 success / 拥塞 warning）；悬停显示平台检测时间。状态只是提示，选择、点击、键盘都由官方菜单负责。
export function ModelLabel({ store, provider, model, placement }: { store: ModelStore, provider?: { id?: string }, model: { id?: string, name: string, badge?: { tone?: string, text?: string | Record<string, string> } }, placement?: string }) {
  useLanguage()
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const status = menuStatus(state, provider?.id, model?.id)
  const text = copy()
  const trigger = placement === 'trigger'
  const badge = model.badge ? h(Tag, { key: 'badge', tone: model.badge.tone, style: { flex: 'none' } }, badgeText(model.badge.text)) : null
  const mark = status === null ? null
    : status.state === 'unhealthy'
      ? trigger ? h(StateDot, { key: 'status', state: 'warning' }) : h(Tag, { key: 'status', tone: 'warning', style: { flex: 'none' } }, text.states.unhealthy)
      : trigger ? null : h(StateDot, { key: 'status', state: 'done' })
  if (!badge && !mark) return model.name
  const name = h('span', { key: 'name', style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, model.name)
  const title = status && [model.name, `${text.platformStatus}${zh() ? '：' : ': '}${text.states[status.state]} · ${text.checkedAt} ${clock(status.checkedAt)}`,
    ...(status.state === 'unhealthy' ? [text.busyHint] : [])].join('\n')
  return h('span', { 'data-tokenworks-model-status': status?.state, title: title || undefined,
    style: { display: 'inline-flex', alignItems: 'center', maxWidth: '100%', gap: 4, verticalAlign: 'baseline', whiteSpace: 'nowrap' } },
  ...(trigger ? [mark, badge, name] : [name, badge, mark]).filter(Boolean))
}

// 一张卡片一个模型：平时只有名称、一句说明和能力；模型 ID、上限和本机上下文上限收在「详情」里。
// 输入框只暂存，整组共用底部一个保存按钮（见 SchoolModels）。
export function ModelRow({ row, draft, error = '', readonly = false, busy = false, onEdit }: { row: ModelRow, draft: string, error?: string, readonly?: boolean, busy?: boolean, onEdit: (id: string, value: string) => void }) {
  const text = copy()
  const [open, setOpen] = useState(false)
  const facts = [...capabilities(row), ...(row.effectiveContext === null ? [] : [`${text.contextLength} ${compactContext(row.effectiveContext)}`])]
  const locked = busy || readonly || !row.adjustable
  const inputId = `tw-model-context-${row.id}`
  return h('article', { 'data-tokenworks-model': row.id, className: 'tw-model-card' },
    h('div', { className: 'tw-model-head' },
      h('div', { className: 'tw-model-name' }, row.name,
        row.badge && h(Tag, { tone: 'neutral' }, h('span', { 'data-tokenworks-model-badge': true }, row.badge)),
        row.overrideApplied && h(Tag, { tone: 'info' }, text.localTag),
        row.status && h(Tag, { tone: row.status.state === 'healthy' ? 'success' : row.status.state === 'unhealthy' ? 'warning' : 'neutral' },
          h('span', { 'data-tokenworks-model-status': row.status.state, title: `${text.checkedAt} ${clock(row.status.checkedAt)}` }, text.states[row.status.state]))),
      h(Button, { type: 'button', variant: 'ghost', size: 'sm', 'aria-expanded': open, onClick: () => setOpen(value => !value) }, open ? text.collapse : text.expand)),
    (row.details || row.description) && h('p', { className: open ? 'tw-model-desc tw-model-desc-open' : 'tw-model-desc' }, open ? row.details || row.description : row.description || row.details),
    facts.length > 0 && h('p', { className: 'tw-model-facts' }, facts.join(' · ')),
    congested(row) && h('p', { role: 'status', className: 'tw-model-note', style: { color: warn } }, text.busyHint),
    row.savedContext !== null && !row.overrideApplied && h('p', { role: 'status', className: 'tw-model-note' }, text.ignored),
    open && h('div', { className: 'tw-model-detail' },
      h('dl', { className: 'tw-model-stats' },
        h('dt', null, text.modelId), h('dd', null, h('code', { className: 'tw-model-id' }, row.id)),
        ...(row.status ? [h('dt', { key: 'status' }, text.platformStatus), h('dd', { key: 'status-value' }, `${text.states[row.status.state]} · ${text.checkedAt} ${clock(row.status.checkedAt)}`)] : []),
        ...([[text.context, row.contextWindow], [text.output, row.maxOutputTokens], [text.effective, row.effectiveContext]] as [string, number | null][]).flatMap(([label, value]) => [h('dt', { key: label }, label), h('dd', { key: `${label}-value` }, number(value))]),
        ...(row.reasoningEfforts.length > 0 ? [h('dt', { key: 'efforts' }, text.efforts), h('dd', { key: 'efforts-value' }, `${row.reasoningEfforts.join(' / ')}${row.defaultReasoningEffort ? ` · ${text.preferred}：${row.defaultReasoningEffort}` : ''}`)] : [])),
      h('div', { className: 'tw-model-field' },
        h('div', { className: 'tw-model-field-head' },
          h('label', { htmlFor: inputId }, text.local),
          draft !== '' && !locked && h('button', { type: 'button', className: 'tw-model-reset', onClick: () => onEdit(row.id, '') }, text.reset)),
        h(Input, { id: inputId, type: 'number', step: 1, min: row.minimumContext ?? undefined, max: row.contextWindow ?? undefined,
          value: draft, placeholder: text.default, disabled: locked, 'aria-invalid': error ? true : undefined,
          onChange: (event: { target: { value: string } }) => onEdit(row.id, event.target.value) }),
        error ? h('p', { role: 'alert', className: 'tw-model-note tw-model-error' }, error)
          : h('p', { className: 'tw-model-note' }, row.adjustable ? `${text.range}：${number(row.minimumContext)}–${number(row.contextWindow)} ${text.tokens}` : text.unavailable))))
}
const sizeText = (sizes: string[]) => sizes.length ? sizes.map(size => size.replace('x', '×')).join(' / ') : copy().imageDefaultSize

// 生图模型只作展示：不进对话模型列表，也不能在这里选。
export function ImageModels({ models }: { models?: ImageModel[] }) {
  const text = copy()
  if (!models?.length) return null
  return h('section', { 'aria-label': text.imageHeading, 'data-tokenworks-image-models': true },
    h('div', { className: 'tw-model-caption' }, text.imageHeading),
    h('p', { className: 'tw-model-intro' }, text.imageHint),
    h('div', { className: 'tw-model-list' },
      models.map(model => h('article', { key: model.id, 'data-tokenworks-image-model': model.id, className: 'tw-model-card' },
        h('div', { className: 'tw-model-name' }, model.name),
        h('p', { className: 'tw-model-facts' }, `${text.modelId}：`, h('code', { className: 'tw-model-id' }, model.id), ` · ${text.imageSizes}：${sizeText(model.sizes)}`)))))
}


// 尺寸、圆角和颜色取官方设置页的写法：卡片同账号页，小标题同通用设置的分组标题。
const CSS = `
.tw-models{margin-top:16px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.tw-model-caption{margin:16px 0 4px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;font-weight:500}
.tw-model-intro{margin:0 0 12px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.tw-model-intro a,.tw-model-alert a{color:var(--dsw-alias-link);text-decoration:none}
.tw-model-alert{margin:0 0 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.tw-model-list{display:flex;flex-direction:column;gap:12px}
.tw-model-card{min-width:0;padding:12px 16px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl,16px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-3))}
.tw-model-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.tw-model-name{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0;font-size:14px;line-height:22px;font-weight:500;overflow-wrap:anywhere}
.tw-model-desc{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tw-model-desc-open{display:block;white-space:pre-wrap}
.tw-model-facts,.tw-model-note{margin:4px 0 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.tw-model-error{color:var(--dsw-alias-state-error-primary)}
.tw-model-id{font-family:var(--dsw-font-markdown-code-font-family);user-select:all}
.tw-model-detail{margin-top:12px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l2)}
.tw-model-stats{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 16px;margin:0;font-size:12px;line-height:18px}
.tw-model-stats dt{color:var(--dsw-alias-label-secondary)}
.tw-model-stats dd{margin:0;text-align:right;overflow-wrap:anywhere}
.tw-model-field{display:flex;flex-direction:column;gap:6px;margin-top:12px}
.tw-model-field-head{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;line-height:20px;font-weight:500}
.tw-model-reset{border:0;padding:0;background:none;color:var(--dsw-alias-link);font:inherit;font-weight:400;font-size:12px;cursor:pointer}
.tw-model-field .tw-model-note{margin:0}
.tw-model-footer{display:flex;align-items:center;justify-content:flex-end;gap:12px;padding-top:16px}
.tw-model-status{flex:1;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.tw-model-status.tw-model-error{color:var(--dsw-alias-state-error-primary)}
`
const baseDraft = (row: ModelRow) => row.overrideApplied ? String(row.effectiveContext) : ''
// 输入不合法时返回 undefined；空着表示跟随学校。
const parseDraft = (row: ModelRow, draft: string) => {
  const value = draft.trim() === '' ? null : Number(draft)
  if (value !== null && (!/^\d+$/.test(draft.trim()) || !Number.isSafeInteger(value) || value < (row.minimumContext as number) || value > (row.contextWindow as number))) return undefined
  return value
}

export function SchoolModels({ store }: { store: ModelStore }) {
  useLanguage()
  const text = copy()
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  // 只记用户改过的输入；没改过的跟随已保存的值，保存成功后清掉。
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [failure, setFailure] = useState('')
  const models = state.value?.models ?? []
  const personal = state.personal && !models.length
  const readonly = !!state.value?.preferencesError
  const draftOf = (row: ModelRow) => edits[row.id] ?? baseDraft(row)
  // 个人模型时这一栏只剩一行学校账号（见 PersonalSchoolRow），hooks 已全部调用过，可以提前返回。
  if (personal) return h(PersonalSchoolRow, { store })
  const changed = models.filter(row => row.adjustable && draftOf(row).trim() !== baseDraft(row))
  const invalid = new Set(changed.filter(row => parseDraft(row, draftOf(row)) === undefined).map(row => row.id))
  const edit = (id: string, value: string) => { setEdits(current => ({ ...current, [id]: value })); setMessage(''); setFailure('') }
  const save = async (event: { preventDefault(): void }) => {
    event.preventDefault()
    if (busy || readonly || changed.length === 0 || invalid.size > 0) return
    setBusy(true); setMessage(''); setFailure('')
    try {
      // 逐个保存：一个失败就停下，已保存的清掉暂存，没保存的留着输入。
      for (const row of changed) {
        await store.save(row.id, parseDraft(row, draftOf(row)))
        setEdits(current => { const next = { ...current }; delete next[row.id]; return next })
      }
      setMessage(copy().saved)
    } catch (error) { setFailure((error as Error).message) }
    finally { setBusy(false) }
  }
  return h('section', { 'aria-label': text.title, 'data-tokenworks-model-details': true, className: 'tw-models' },
    h('style', null, CSS),
    h('div', { className: 'tw-model-caption' }, text.heading),
    h('p', { className: 'tw-model-intro' }, text.source,
      h('a', { href: LLM_PLATFORM_URL, target: '_blank', rel: 'noopener noreferrer' }, text.platform)),
    state.loading && h('p', { role: 'status', className: 'tw-model-intro' }, text.loading),
    state.error && h('p', { role: 'alert', className: 'tw-model-alert' }, state.error),
    state.value?.preferencesError && h('p', { role: 'alert', className: 'tw-model-alert' }, state.value.preferencesError),
    state.value?.issue && (text.issues as Record<string, string>)[state.value.issue] && h('p', { role: 'alert', 'data-tokenworks-issue': state.value.issue, className: 'tw-model-alert' },
      (text.issues as Record<string, string>)[state.value.issue], ' ',
      h('a', { href: LLM_PLATFORM_URL, target: '_blank', rel: 'noopener noreferrer' }, text.openPlatform)),
    !state.loading && !state.error && !state.value?.issue && !models.length && h('p', { className: 'tw-model-intro' }, text.empty),
    // 只在出错或还没有模型时给重试。
    !state.loading && (state.error || !models.length) && h(Button, { type: 'button', variant: 'outline', size: 'sm', onClick: () => { void store.refresh() } }, text.retry),
    models.length > 0 && h('form', { onSubmit: save },
      h('div', { className: 'tw-model-list' },
        models.map(row => h(ModelRow, { key: row.id, row, draft: draftOf(row), error: invalid.has(row.id) ? text.invalid : '', readonly, busy, onEdit: edit }))),
      // 没有改动时不占一行；有改动才出现保存按钮和说明。
      (changed.length > 0 || message || failure) && h('div', { className: 'tw-model-footer' },
        h('div', { role: failure ? 'alert' : 'status', className: failure ? 'tw-model-status tw-model-error' : 'tw-model-status' }, failure || message || text.hint),
        changed.length > 0 && h(Button, { type: 'submit', variant: 'primary', size: 'md', disabled: busy || readonly || invalid.size > 0 }, busy ? text.saving : text.save))),
    h(ImageModels, { models: state.value?.imageModels }))
}
// 个人模型时「设置 → 模型」底部只留一行学校账号：上面是用户自己的模型，学校的登录卡片（dsh-oidc）一并收起，
// 回到学校统一走登录页，和左下角账户菜单是同一个入口、同样的说明。
const PERSONAL_CSS = '[data-dsh-oidc-managed-provider]{display:none}'
export function PersonalSchoolRow({ store }: { store: ModelStore }) {
  useLanguage()
  const text = copy()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const signIn = () => {
    setBusy(true); setFailed(false)
    store.leavePersonal().catch(() => setFailed(true)).finally(() => setBusy(false))
  }
  return h('section', { 'aria-label': text.schoolAccount, 'data-tokenworks-personal-school': true, className: 'tw-models' },
    h('style', null, CSS + PERSONAL_CSS),
    h('article', { className: 'tw-model-card' },
      h('div', { className: 'tw-model-head' },
        h('div', { className: 'tw-model-name' }, text.schoolAccount, h(Tag, { tone: 'neutral' }, text.signedOut)),
        h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: busy, onClick: signIn }, text.signIn)),
      h('p', { className: 'tw-model-desc tw-model-desc-open' }, text.personal),
      failed && h('p', { role: 'alert', className: 'tw-model-note tw-model-error' }, text.signInFailed)))
}
/** DSH 交给 apply 的上下文里用到的部分（cordis 的 Context，类型不在本仓）。 */
interface Scope {
  remote: Record<string, any>
  slots: { inject(name: string, factory: () => unknown): void, register(options: Record<string, unknown>, Component: React.ComponentType<any>): unknown }
  effect(factory: () => unknown, label?: string): void
  on(event: string, callback: () => void): unknown
}
interface PluginContext extends Scope {
  inject(services: string[], callback: (scope: Scope) => void): void
}
export const inject = ['slots', 'remote']
export async function apply(ctx: PluginContext) {
  const unmount = await ctx.remote.$mount(descriptors)
  ctx.effect(() => unmount, 'tokenworks-models: remote descriptors')
  // 切回学校登录要调 tokenworks-bootstrap 的远程服务（由它的界面挂上）；它不在时只有这个按钮报错，模型信息照常显示。
  let account: AccountRemote | null = null
  ctx.inject(['remote.tokenworksAccount'], scope => {
    const current: AccountRemote = scope.remote.tokenworksAccount
    account = current
    scope.effect(() => () => { if (account === current) account = null }, 'tokenworks-models: account remote')
  })
  ctx.inject(['remote.tokenworksModels'], scope => {
    const store = createModelStore(scope.remote.tokenworksModels, () => account)
    // 输入框下方的模型下拉框：官方扩展位，按钮、根菜单当前值和每个模型行都经过这里。
    scope.slots.inject('conversation.input.model.label', () => scope.slots.register({
      name: 'conversation.input.model.label', inject: () => ({ store }),
    }, ModelLabel))
    // 学校模型详情直接挂在「设置 → 模型」底部，紧跟登录卡片（order -100）之后。
    // 已发布的 dsh-oidc 机构卡片没有模型详情接口，不再依赖它。
    scope.slots.inject('settings.models.footer', () => scope.slots.register({
      name: 'settings.models.footer', id: 'tokenworks-school-models', order: -90, inject: () => ({ store }),
    }, SchoolModels))
    const refresh = () => { void store.refresh() }
    const reset = () => { store.reset(); refresh() }
    scope.effect(() => scope.remote.$on('llm/adapters-updated', refresh), 'tokenworks-models: adapter changes')
    scope.effect(() => scope.remote.$on('credentials/reference-updated', reset), 'tokenworks-models: account changes')
    scope.on('connection/reset', reset)
    // 目录同步完成前 10 秒一刷；正常后 60 秒；出错时从 10 秒起加倍，最长 2 分钟。
    // 账号与适配器变化另有事件触发刷新。
    let delay = 10_000
    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    const tick = async () => {
      await store.refresh()
      if (disposed) return
      const snapshot = store.getSnapshot()
      delay = snapshot.error ? Math.min(delay * 2, 120_000) : snapshot.value?.ready && !snapshot.value.issue ? 60_000 : 10_000
      timer = setTimeout(tick, delay)
    }
    timer = setTimeout(tick, delay)
    scope.effect(() => () => { disposed = true; clearTimeout(timer) }, 'tokenworks-models: refresh')
    refresh()
  })
}
