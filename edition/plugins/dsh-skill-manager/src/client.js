import { createElement as h, useState } from 'react'
import { Button, Input, Switch, Modal, ConfigField, IconSkillOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { TYPERT_REMOTE } from '../lib/typert.remote-client.js'
import { bundledSkillCatalog, skillCenterRows, skillGroups } from '../lib/view-model.js'
import { skillCenterModel } from './client-model.js'

export const inject = ['slots', 'locale', 'configForms', 'remote', 'remote.skills', 'uiWorkspace', 'uiSession']
const NS = 'tokenworks.skills'
const messages = {
  zh: {
    nav: '技能', intro: '管理随包、个人及当前会话可用的项目技能。开关立即保存，并刷新对话中的技能菜单。', search: '搜索技能',
    create: '创建技能', import: '导入文件夹', refresh: '刷新', remove: '移除', cancel: '取消', close: '关闭',
    removeTitle: '移除个人技能', removeHint: '技能将移到当前数据目录的 .skill-trash，可从该目录恢复。',
    name: '技能名称', nameHint: '使用小写字母、数字和连字符，最多 64 个字符。', description: '用途说明', instructions: '技能指令',
    invalid: '请检查名称、用途和指令。用途最多 1024 字符，指令最多 256 KiB。',
    failed: '操作或读取未完成。请刷新确认当前状态；创建时检查名称是否已存在，导入时检查 SKILL.md、文件大小和链接。',
    loading: '正在读取技能…', empty: '没有匹配的技能。', readOnly: '当前技能设置为只读。',
    builtin: '随包内置', personal: '个人技能', session: '当前会话可用', createGroup: '内容创作', research: '搜索与资料', organize: '成果管理', assist: '辅助工具', custom: '个人与项目技能',
    accountUnavailable: '机构账号服务暂不可用', signInRequired: '请登录或检查机构账号连接', serviceRequired: '需要配置相应服务', checkFailed: '暂时无法检查服务，请稍后刷新',
    reset: '重置', inherited: '继承',
    disabled: '已停用且当前未发现', disabledHint: '已保存停用设置。可重新启用；技能是否可用取决于当前项目及所需服务。',
  },
  en: {
    nav: 'Skills', intro: 'Manage bundled, personal and project skills available to the current conversation. Switches save immediately and refresh conversation skill menus.', search: 'Search skills',
    create: 'Create skill', import: 'Import folder', refresh: 'Refresh', remove: 'Remove', cancel: 'Cancel', close: 'Close',
    removeTitle: 'Remove personal skill', removeHint: 'The skill moves to .skill-trash in this profile’s data directory, where it can be recovered.',
    name: 'Skill name', nameHint: 'Use lowercase letters, digits and hyphens; up to 64 characters.', description: 'Description', instructions: 'Instructions',
    invalid: 'Check the name, description and instructions. Description: up to 1024 characters. Instructions: up to 256 KiB.',
    failed: 'The operation or read did not finish. Refresh to confirm the state. For creation, check for an existing name; for import, check SKILL.md, size limits and links.',
    loading: 'Loading skills…', empty: 'No matching skills.', readOnly: 'Skill settings are read-only.',
    builtin: 'Bundled', personal: 'Personal skill', session: 'Available to this conversation', createGroup: 'Creation', research: 'Search and research', organize: 'Deliverables', assist: 'Assistance', custom: 'Personal and project skills',
    accountUnavailable: 'Organization account service unavailable', signInRequired: 'Sign in or check the organization account connection', serviceRequired: 'Configure the required service', checkFailed: 'Service check failed; refresh to try again',
    reset: 'Reset', inherited: 'Inherited',
    disabled: 'Disabled and not currently discovered', disabledHint: 'A saved setting disables this skill. You can enable it again; availability depends on the current project and required services.',
  },
}
const english = {
  'tokenworks-help': ['TokenWorks school services', 'Help with school sign-in, models, quota and campus features.'],
  'grill-me': ['Challenge an idea', 'Clarify assumptions and find gaps through focused follow-up questions.'],
  'cad-drawings': ['CAD drawings', 'Inspect, preview and batch edit DWG/DXF drawings. Off by default; first use downloads about 30 MB of components.'],
  'artifact-documents': ['Word documents', 'Write and edit reports, proposals and notices.'],
  'artifact-pdfs': ['PDF tools', 'Read, merge, extract and create PDFs.'],
  'artifact-presentations': ['Presentations', 'Create PPTX slides with themes and layouts.'],
  'artifact-spreadsheets': ['Spreadsheets', 'Organize data, formulas and formatting in XLSX files.'],
  'artifact-images': ['Image creation', 'Generate illustrations, posters and covers.'],
  'artifact-speech': ['Speech and transcription', 'Create narration or transcribe recordings.'],
  'artifact-video': ['Video creation', 'Combine scenes, animation, narration and subtitles.'],
  'knowledge-studio': ['Studio deliverables', 'Save, organize, preview and download deliverables.'],
  browser: ['Web search and browsing', 'Find public information, read pages and interact with websites.'],
  'skill-creator': ['Skill creation', 'Turn repeatable tasks into reusable skill instructions.'],
}
for (const row of bundledSkillCatalog) {
  messages.zh[`label.${row.name}`] = row.label
  messages.zh[`description.${row.name}`] = row.description
  messages.en[`label.${row.name}`] = english[row.name]?.[0] ?? row.name
  messages.en[`description.${row.name}`] = english[row.name]?.[1] ?? row.description
}
const note = { margin: '4px 0 0', fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
const controls = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
// 分组小标题与官方通用设置里的写法一致。
// 卡片排列：宽窗口两到三列，窄窗口一列；简介最多两行，完整内容在悬停提示里。
const cardGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(260px, 100%), 1fr))', gap: 12 }
const card = { display: 'flex', flexDirection: 'column', minWidth: 0, padding: 16, borderRadius: 12, border: '.5px solid var(--dsw-alias-border-l2)', boxSizing: 'border-box' }
const clamp = { ...note, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }
const groupCaption = { margin: '24px 0 8px', fontSize: 12, lineHeight: '18px', fontWeight: 500, color: 'var(--dsw-alias-label-tertiary)' }

export function SkillSettings({ t, useSkills, usePreferences, create, remove, importDirectory, toggle, refresh }) {
  const state = useSkills(value => value), preferences = usePreferences(value => value)
  const [query, setQuery] = useState(''), [dialog, setDialog] = useState(null)
  const [draft, setDraft] = useState({ name: '', description: '', instructions: '' })
  const ready = state.loaded && !state.loading && !state.busy && !state.failed
  const writable = ready && preferences.status === 'ready' && preferences.writable
  const labels = bundledSkillCatalog.map(row => ({ ...row, label: t(`label.${row.name}`), description: t(`description.${row.name}`) }))
  const rows = skillCenterRows(state.catalog, preferences.value, labels).filter(row =>
    `${row.name} ${row.label} ${row.description}`.toLowerCase().includes(query.trim().toLowerCase()))
  const valid = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(draft.name) && draft.name.length <= 64
    && draft.description.trim().length > 0 && draft.description.length <= 1024
    && draft.instructions.trim().length > 0 && new TextEncoder().encode(draft.instructions).length <= 262144
  const close = () => { if (!state.busy) setDialog(null) }
  const error = state.failed ? h('p', { role: 'alert', style: { ...note, color: 'var(--dsw-alias-state-error-primary)' } }, t('failed')) : null
  return h('div', { 'data-tokenworks-skills': true },
    h('p', { style: note }, t('intro')),
    h('div', { style: { ...controls, margin: '16px 0' } },
      h(Input, { 'aria-label': t('search'), placeholder: t('search'), value: query, style: { flex: 1, minWidth: 120 }, onChange: event => setQuery(event.target.value) }),
      h(Button, { variant: 'outline', disabled: state.busy || state.loading, onClick: refresh }, t('refresh')),
      h(Button, { variant: 'outline', disabled: !writable, onClick: importDirectory }, t('import')),
      h(Button, { variant: 'primary', disabled: !writable, onClick: () => setDialog({ kind: 'create' }) }, t('create'))),
    state.loading ? h('p', { role: 'status', style: note }, t('loading')) : null,
    preferences.status === 'ready' && !preferences.writable ? h('p', { role: 'status', style: note }, t('readOnly')) : null,
    error,
    ...skillGroups.map(group => {
      const items = rows.filter(row => row.group === group.id)
      return items.length === 0 ? null : h('section', { key: group.id, 'aria-label': t(group.id === 'create' ? 'createGroup' : group.id) },
        h('p', { style: groupCaption }, t(group.id === 'create' ? 'createGroup' : group.id)),
        h('div', { style: cardGrid }, ...items.map(row => h('div', { key: row.name, 'data-skill-card': row.name, style: card },
          h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } },
            h('div', { style: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: '20px', fontWeight: 500 } }, row.label),
            h(Switch, { label: row.label, checked: row.enabled, disabled: !writable, onChange: enabled => toggle(row.name, enabled) })),
          h('p', { style: clamp, title: row.source === 'disabled' ? undefined : row.description }, row.source === 'disabled' ? t('disabledHint') : row.description),
          h('p', { style: { ...note, marginTop: 'auto', paddingTop: 8, color: 'var(--dsw-alias-label-tertiary)' } }, `${row.name} · ${t(row.source)}`),
          row.requirement ? h('p', { role: 'status', style: note }, t(row.requirement)) : null,
          row.removable || row.variants.length > 0 ? h('div', { style: { ...controls, marginTop: 8 } },
            row.removable ? h(Button, { variant: 'outline', size: 'sm', disabled: !writable, onClick: () => setDialog({ kind: 'remove', name: row.sourceName }) }, t('remove')) : null,
            ...row.variants.map(variant => h(Button, { key: variant.name, size: 'sm', variant: 'outline', disabled: !writable,
              onClick: () => setDialog({ kind: 'remove', name: variant.name }) }, `${t('remove')} · ${variant.name}`))) : null))))
    }),
    ready && rows.length === 0 ? h('p', { role: 'status', style: note }, t('empty')) : null,
    h(Modal, { open: dialog?.kind === 'create', onClose: close, title: t('create'), closeLabel: t('close') },
      ...['name', 'description', 'instructions'].map(field => h(ConfigField, { key: field, label: t(field), value: draft[field], secret: false, choices: [],
        disabled: state.busy, overridden: false, invalid: false, labels: { reset: t('reset'), inherited: t('inherited'), invalid: t('invalid') },
        onReset: () => {}, onChange: value => setDraft(old => ({ ...old, [field]: value })) })),
      h('p', { style: note }, t('nameHint')), !valid ? h('p', { role: 'status', style: note }, t('invalid')) : null, error,
      h('div', { style: { ...controls, marginTop: 16, justifyContent: 'flex-end' } },
        h(Button, { variant: 'outline', disabled: state.busy, onClick: close }, t('cancel')),
        h(Button, { variant: 'primary', disabled: !valid || state.busy, onClick: async () => {
          if (await create(draft)) { setDialog(null); setDraft({ name: '', description: '', instructions: '' }) }
        } }, t('create')))),
    h(Modal, { open: dialog?.kind === 'remove', onClose: close, title: t('removeTitle'), closeLabel: t('close'), tone: 'warning' },
      h('p', { style: note }, dialog?.name), h('p', { style: note }, t('removeHint')), error,
      h('div', { style: { ...controls, marginTop: 16, justifyContent: 'flex-end' } },
        h(Button, { variant: 'outline', disabled: state.busy, onClick: close }, t('cancel')),
        h(Button, { variant: 'primary', disabled: state.busy, onClick: async () => { if (await remove(dialog.name)) setDialog(null) } }, t('remove')))))
}

function SkillPage(props) {
  return h('div', { style: { height: '100%', overflowY: 'auto', padding: 24, boxSizing: 'border-box' } },
    h('div', { style: { maxWidth: 920, margin: '0 auto' } },
      h('h1', { style: { margin: '0 0 16px', fontSize: 20, lineHeight: '28px' } }, props.t('nav')),
      h(SkillSettings, props)))
}

function SkillIcon({ size }) { return h(IconSkillOutlineRegular, { size }) }

export async function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, messages))
  const unmount = await ctx.remote.$mount(TYPERT_REMOTE)
  ctx.effect(() => unmount)
  ctx.inject(['remote.skillManager'], scope => {
    const form = scope.configForms.get('chatecnu-skills')
    const current = scope.uiSession.adapter.current
    const model = skillCenterModel(form, scope.remote.skillManager, () => scope.uiWorkspace.pickDirectory(), { current, remote:scope.remote.skills })
    scope.effect(() => () => model.dispose())
    scope.remote.$on('skills/change', model.reload)
    scope.remote.$on('agent-preset/selected', id => { if (id === current.getSnapshot().key) void model.reload() })
    scope.remote.$on('plugin-manager/changed', model.reload)
    scope.on('connection/reset', model.reload)
    scope.effect(() => {
      let selected = current.getSnapshot().key
      return current.subscribe(() => {
        const next = current.getSnapshot().key
        if (next !== selected) { selected = next; void model.reload() }
      })
    })
    const t = scope.locale.bind(NS)
    const inject = () => ({ hooks: { skills: model.state, preferences: form }, create: model.create, remove: model.remove,
      importDirectory: model.importDirectory, toggle: model.toggle, refresh: model.reload })
    scope.effect(() => scope.configForms.whileServed(['chatecnu-skills'], () => {
      const dispose = [
        // 技能只在侧栏有入口；设置里不再重复放一页。侧栏顺序：插件（0）、技能（3）、MCP（6）、自动化任务（10）。
        scope.slots.inject('main', () => scope.slots.register({ name: 'main', key: 'tokenworks-skills', locale: NS, inject }, SkillPage)),
        scope.slots.inject('sidebar.panellist', () => scope.slots.register({
          name: 'sidebar.panellist', id: 'tokenworks-skills', order: 3, locale: NS, label: () => t('nav'),
        }, SkillIcon)),
      ]
      return () => { for (const off of dispose) off() }
    }))
    void model.reload()
  })
}
