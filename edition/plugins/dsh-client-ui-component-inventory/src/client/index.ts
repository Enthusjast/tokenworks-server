import React, { useEffect } from 'react'
import componentInventoryRemote from '@chatecnu-work/dsh-component-inventory-native/remote'
import { projectURL, feedbackURL, visibleComponents } from './about.js'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { inventoryModel } from './model.js'
const styles = {
 about: {width:'100%',maxWidth:820,color:'var(--dsw-alias-label-primary)'},
 product: {paddingBottom:24,borderBottom:'.5px solid var(--dsw-alias-border-l2)'},
 identity: {display:'flex',alignItems:'center',gap:16}, productText:{minWidth:0},
 productName:{margin:0,fontSize:14,lineHeight:'22px',fontWeight:500,overflowWrap:'anywhere'},
 version:{margin:'5px 0 0',color:'var(--dsw-alias-label-secondary)',fontSize:12},
 basedOn:{margin:'6px 0 0',color:'var(--dsw-alias-label-secondary)',fontSize:12,lineHeight:'18px'},
 links:{display:'flex',flexWrap:'wrap',gap:16,marginTop:20},
 link:{display:'inline-flex',alignItems:'center',gap:6,color:'var(--dsw-alias-link)',fontSize:12,lineHeight:'18px',textDecoration:'none'},
 inlineLink:{color:'var(--dsw-alias-link)',textDecoration:'none'},
 maintenance:{},
 // 分组小标题与官方通用设置一致；卡片与账号页卡片一致。
 componentsHeading:{margin:'24px 0 4px',fontSize:12,lineHeight:'18px',fontWeight:500,color:'var(--dsw-alias-label-tertiary)'},
 subHeading:{margin:'12px 0 8px',fontSize:12,lineHeight:'18px',fontWeight:400,color:'var(--dsw-alias-label-secondary)'},
 card:{minWidth:0,border:'.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2))',borderRadius:'var(--dsw-radius-xl, 16px)',background:'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-3))',overflow:'hidden'},
 cardName:{minWidth:0,fontSize:14,lineHeight:'22px',fontWeight:500},
 componentGrid:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(220px,100%),1fr))',gap:12,alignItems:'start'},
}

export const inject = ['slots', 'locale', 'remote']
const h = React.createElement
const NS = 'settings.tokenworksAbout'

const copy = {
  zh: {
    tab: '关于', title: '关于', lang: 'zh', components: '组件与版本', maintenance: '维护', basedOn: '使用 {dsh} 官方桌面底座',
    github: '项目源码', feedback: '反馈问题', external: '在浏览器中打开',
    runtimeGroup: '运行环境', runtimeHint: '应用界面、Agent 和脚本使用的核心组件。',
    capability: '能力环境', capabilityHint: '由插件或 Skills 按需使用的共享依赖环境。',
    loading: '正在读取组件…', failure: '暂时无法读取组件信息。', retry: '重试', updateNotice: '开发构建不连接软件更新源', unknown: '未声明',
    configuration: '配置状态',
    sourceMode: '源码 / Web', desktopMode: '绿色发行包', core: 'DSH Core', productName: '产品', runtime: '运行环境', commit: '提交',
    ready: '已就绪', available: '已随包提供', 'not-initialized': '尚未初始化', missing: '缺失', unavailable: '不可用',
    'release-bundled': '发行包内置', 'managed-data': '产品托管', 'offline-seed': '离线资源', 'network-managed': '按需准备', source: '源码环境', system: '系统环境',
    dependsOn: '依赖', usedBy: '使用方', componentPath: '位置', lockedVersion: '锁定版本', packageFlavor: '交付形态', online: '在线包', offline: '离线包', development: '开发构建',
    'dsh-core': 'DSH Core', electron: 'Electron', 'electron-desc': '提供应用窗口、界面渲染和桌面系统集成。', webview2: 'WebView2', nodejs: 'Node.js', python: 'Python',
    'office-suite': '办公文档环境', 'browser-automation': '浏览器自动化', 'video-production': '视频制作环境', chromium: '共享 Chromium',
    'desktop-ui': '桌面界面', 'agent-loop': 'Agent Loop', documents: '文档 Skill', pdfs: 'PDF Skill', presentations: '演示文稿 Skill', spreadsheets: '表格 Skill',
    'browser-plugin': '浏览器插件', 'browser-skill': '浏览器 Skill', 'web-search': '联网搜索', 'video-creation': '视频制作 Skill',
    'desktop-shell-desc': '当前桌面壳提供窗口、托盘、更新及系统能力。', 'dsh-core-desc': 'Agent Core、会话与插件组合。', 'webview2-desc': '桌面界面的私有 WebView2 渲染引擎。',
    'nodejs-desc': '执行 DSH Core、插件及 Node 工具。', 'python-desc': '执行办公文档和数据处理脚本。',
    'office-suite-desc': '文档、表格、演示文稿和 PDF 共用的 LibreOffice Kit 与 Python 环境。', 'browser-automation-desc': '浏览器插件、网页搜索和页面操作共用的 Playwright + Chromium。',
    'video-production-desc': 'Remotion 与 FFmpeg 视频生成、混音及编码环境。',
    'chromium-desc': '用于视频渲染的共享浏览器。', 'local-asr': '本地语音识别', 'local-asr-desc': 'Whisper.cpp 与随包提供的小型语音识别模型。',
    'system-tts': '系统语音合成', 'system-tts-desc': '使用系统已安装的声音，具体声音取决于系统配置。',
    'audio-transcription': '音频转写', 'audio-creation': '音频制作',
    managerTitle: '社区插件', managerSubtitle: '安装、更新或移除当前绿色版中的第三方 DSH Bundle。更改只作用于当前产品数据目录。',
    packagePlaceholder: 'npm 包名，例如 @example/dsh-plugin', installRegistry: '从 npm 安装', importArchive: '导入 .tgz', importDirectory: '导入源码目录',
    trust: '我了解第三方插件可在本机执行代码，只安装可信来源。', trustRequired: '请先确认第三方代码风险。', noCommunity: '尚未安装社区插件。',
    requested: '安装来源', localDirectory: '本地目录', localArchive: '本地包', registry: 'npm', unknownLocal: '本地来源',
    update: '更新', reinstall: '重新导入', remove: '移除', removeConfirm: '确定移除这个社区插件吗？', working: '正在处理插件…',
    pluginOrigins: '插件来源', packageCount: '{n} 个插件包', noPlugins: '暂无', disabledTag: '已停用', repository: '源码',
    'origin-dsh': 'DSH 官方', 'origin-dsh-hint': 'DeepSeek Harness 自带的插件。',
    'origin-builtin': '内置', 'origin-builtin-hint': '本发行版维护并随安装包更新的插件。',
    'origin-community': '内置 · 社区', 'origin-community-hint': '经审查、锁定版本后随安装包提供的第三方插件。',
    'origin-user': '自装', 'origin-user-hint': '在「插件」页自行安装的插件。第三方插件与应用权限相同，请只安装可信来源。',
    operationFailed: '插件操作失败。', operationDone: '插件配置已更新，重启后生效。', restart: '立即重启生效', output: '操作日志', installedVersion: '版本',
  },
  en: {
    tab: 'About', title: 'About', lang: 'en', components: 'Components & versions', maintenance: 'Maintenance', basedOn: 'Built on the official {dsh} desktop',
    github: 'Project source', feedback: 'Report an issue', external: 'Open in browser',
    runtimeGroup: 'Runtime environment', runtimeHint: 'Core components for the interface, agent and scripts.',
    capability: 'Capability environments', capabilityHint: 'Shared managed dependencies used on demand by plugins and skills.',
    loading: 'Reading components…', failure: 'Component information is temporarily unavailable.', retry: 'Retry', updateNotice: 'Development build; software updates are disconnected', unknown: 'Undeclared',
    configuration: 'Configuration',
    sourceMode: 'Source / Web', desktopMode: 'Desktop release', core: 'DSH Core', productName: 'Product', runtime: 'Runtime', commit: 'Commit',
    ready: 'Ready', available: 'Bundled', 'not-initialized': 'Not initialized', missing: 'Missing', unavailable: 'Unavailable',
    'release-bundled': 'Release bundled', 'managed-data': 'Product managed', 'offline-seed': 'Offline resource', 'network-managed': 'On demand', source: 'Source environment', system: 'System environment',
    dependsOn: 'Depends on', usedBy: 'Used by', componentPath: 'Path', lockedVersion: 'Locked version', packageFlavor: 'Package', online: 'Online', offline: 'Offline', development: 'Development',
    'dsh-core': 'DSH Core', electron: 'Electron', 'electron-desc': 'Application windows, UI rendering and desktop integration.', webview2: 'WebView2', nodejs: 'Node.js', python: 'Python',
    'office-suite': 'Office document environment', 'browser-automation': 'Browser automation', 'video-production': 'Video production', chromium: 'Shared Chromium',
    'desktop-ui': 'Desktop UI', 'agent-loop': 'Agent loop', documents: 'Documents skill', pdfs: 'PDF skill', presentations: 'Presentations skill', spreadsheets: 'Spreadsheets skill',
    'browser-plugin': 'Browser plugin', 'browser-skill': 'Browser skill', 'web-search': 'Web search', 'video-creation': 'Video creation skill',
    'desktop-shell-desc': 'Current desktop shell, tray, updates and system services.', 'dsh-core-desc': 'Agent Core, sessions and plugin composition.', 'webview2-desc': 'Private WebView2 renderer for the desktop UI.',
    'nodejs-desc': 'Runs DSH Core, plugins and Node tools.', 'python-desc': 'Runs office document and data-processing scripts.',
    'office-suite-desc': 'Shared LibreOffice Kit and Python environment for documents, spreadsheets, presentations and PDFs.', 'browser-automation-desc': 'Shared Playwright and Chromium for browser tools, web search and page operations.',
    'video-production-desc': 'Remotion and FFmpeg for video rendering, mixing and encoding.',
    'chromium-desc': 'Shared browser for video rendering.', 'local-asr': 'Local speech recognition', 'local-asr-desc': 'Whisper.cpp and the bundled small transcription model.',
    'system-tts': 'System speech synthesis', 'system-tts-desc': 'Uses installed system voices; availability depends on system configuration.',
    'audio-transcription': 'Audio transcription', 'audio-creation': 'Audio creation',
    managerTitle: 'Community plugins', managerSubtitle: 'Install, update or remove third-party DSH bundles in this desktop profile.',
    packagePlaceholder: 'npm package, e.g. @example/dsh-plugin', installRegistry: 'Install from npm', importArchive: 'Import .tgz', importDirectory: 'Import source folder',
    trust: 'I understand third-party plugins execute local code and will install only trusted sources.', trustRequired: 'Confirm the third-party code warning first.', noCommunity: 'No community plugins installed.',
    requested: 'Source', localDirectory: 'Local folder', localArchive: 'Local archive', registry: 'npm', unknownLocal: 'Local source',
    update: 'Update', reinstall: 'Re-import', remove: 'Remove', removeConfirm: 'Remove this community plugin?', working: 'Working on plugin…',
    pluginOrigins: 'Plugin origins', packageCount: '{n} packages', noPlugins: 'None', disabledTag: 'Disabled', repository: 'Source',
    'origin-dsh': 'DSH official', 'origin-dsh-hint': 'Plugins that ship with DeepSeek Harness.',
    'origin-builtin': 'Built-in', 'origin-builtin-hint': 'Plugins maintained by this distribution and updated with the app.',
    'origin-community': 'Built-in · community', 'origin-community-hint': 'Reviewed third-party plugins, locked to a version and shipped with the app.',
    'origin-user': 'Installed by you', 'origin-user-hint': 'Plugins you installed on the Plugins page. Third-party plugins run with the same rights as the app; install only trusted sources.',
    operationFailed: 'Plugin operation failed.', operationDone: 'Plugin profile updated. Restart to apply.', restart: 'Restart now', output: 'Operation log', installedVersion: 'Version',
  },
}

const border = 'var(--dsw-alias-border-l2)'
const primary = 'var(--dsw-alias-label-primary)'
const secondary = 'var(--dsw-alias-label-secondary)'
const tertiary = 'var(--dsw-alias-label-tertiary)'
const business = 'var(--dsw-alias-state-business-primary)'
const success = 'var(--dsw-alias-state-success-primary)'

// 组件状态用官方 Tag 的色调表示，不自己配色。
const statusTones = { ready: 'success', available: 'info', 'not-initialized': 'neutral', missing: 'danger', unavailable: 'neutral' }

function ComponentLayers({ components, t }) {
  const groups = [
    ['runtime', 'runtimeGroup', 'runtimeHint'],
    ['capability', 'capability', 'capabilityHint'],
  ]
  return h('div', { style: { display: 'grid', gap: 4 } },
    ...groups.map(([category, title, hint]) => {
      const rows = visibleComponents(components).filter(item => item.category === category)
      if (rows.length === 0) return null
      return h('section', { key: category },
        h('p', { style: styles.subHeading }, `${t(title)}：${t(hint)}`),
        h('div', { style: styles.componentGrid },
          ...rows.map(item => {
            const detailRows = [
              [t('lockedVersion'), item.version ?? t('unknown')],
              [t('configuration'), t(item.source)],
              ...(item.path ? [[t('componentPath'), item.path]] : []),
              ...(item.dependencies.length ? [[t('dependsOn'), item.dependencies.map(value => t(value)).join('、')]] : []),
              ...(item.consumers.length ? [[t('usedBy'), item.consumers.map(value => t(value)).join('、')]] : []),
              ...item.metadata.map(value => [value.key, value.value]),
            ]
            return h('details', { key: item.id, style: styles.card },
              h('summary', { style: { listStyle: 'none', cursor: 'pointer', padding: '12px 16px' } },
                h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 9 } },
                  h('span', { style: styles.cardName }, t(item.id)),
                  h(Tag, { tone: item.source === 'system' ? 'neutral' : statusTones[item.status] ?? 'neutral' }, t(item.source === 'system' ? 'system' : item.status))),
                h('p', { style: { margin: '4px 0 0', color: secondary, fontSize: 12, lineHeight: '18px' } }, t(`${item.id}-desc`)),
                h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 8, color: tertiary, fontSize: 12 } },
                  h('span', null, item.version ?? t('unknown')), h('span', null, t(item.source)))),
              h('div', { style: { borderTop: `.5px solid ${border}`, padding: '12px 16px' } },
                h('dl', { style: { display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: '6px 14px', margin: 0, color: secondary, fontSize: 12 } },
                  ...detailRows.flatMap(([label, value]) => [h('dt', { key: `${item.id}-${label}-dt` }, label), h('dd', { key: `${item.id}-${label}-dd`, title: value, style: { margin: 0, overflowWrap: 'anywhere', color: primary } }, value)]))))
          })))
    }))
}

function InventoryStatus({ state, retry, t }) {
  if (state.status === 'loading') return h('p', { role: 'status', style: { color: secondary, fontSize:12 } }, t('loading'))
  return h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)' } },
    h('span', null, t('failure')), ' ', h(Button, { onClick: retry }, t('retry')))
}

function ExternalArrow() {
  return h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
    h('path', { d: 'M8 5h11v11M19 5 5 19' }))
}

const originColors = {
  dsh: 'var(--dsw-alias-state-business-primary)',
  builtin: success,
  community: 'var(--dsw-alias-state-warn-primary)',
  user: tertiary,
}

function OriginTag({ children }) {
  return h(Tag, { tone: 'neutral' }, children)
}

// Plugins grouped by who ships them. Hidden when the Host offers no plugin inventory.
function PluginOrigins({ groups, pluginsStatus, retryPlugins, release, t, resolveText }) {
  if (pluginsStatus !== 'ready') return h('section', null,
    h('h3', {style:styles.componentsHeading}, t('pluginOrigins')),
    pluginsStatus === 'error' ? h('div',{role:'alert',style:{fontSize:12,color:'var(--dsw-alias-state-error-primary)'}},t('failure'),' ',h(Button,{onClick:retryPlugins},t('retry')))
      : h('p',{role:'status',style:{fontSize:12,color:secondary}},t('loading')))
  const edition = release.productName
  return h('section', null,
    h('h3', { style: styles.componentsHeading }, t('pluginOrigins')),
    h('div', { style: { display: 'grid', gap: 12, marginTop: 8 } },
      ...groups.map(group => h('details', { key: group.id, style: styles.card },
        h('summary', { style: { cursor: 'pointer', padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { 'aria-hidden': true, style: { flex: 'none', width: 7, height: 7, borderRadius: '50%', background: originColors[group.id] } }),
          h('span', { style: styles.cardName }, t(`origin-${group.id}`)),
          h('span', { style: { color: tertiary, fontSize: 12 } }, t('packageCount').replace('{n}', String(group.packages.length)))),
        h('div', { style: { borderTop: `.5px solid ${border}`, padding: '12px 16px' } },
          h('p', { style: { margin: '0 0 6px', color: tertiary, fontSize: 12, lineHeight: '18px' } }, t(`origin-${group.id}-hint`)),
          group.packages.length === 0
            ? h('p', { style: { margin: 0, color: tertiary, fontSize: 12 } }, t('noPlugins'))
            : h('ul', { style: { listStyle: 'none', margin: 0, padding: 0 } },
              ...group.packages.map(row => h('li', { key: row.name, style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, padding: '5px 0', fontSize: 12 } },
                h('span', { title: row.name, style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: primary } },
                  row.title ? resolveText(row.title) : row.bundledTitle?.[t('lang')] ?? row.name),
                row.maker ? h(OriginTag, null, edition) : null,
                row.version ? h(OriginTag, null, row.version) : null,
                row.repository ? h('a', { href: row.repository, target: '_blank', rel: 'noopener noreferrer', title: row.repository, style: { flex: 'none', color: secondary, fontSize: 12 } }, t('repository')) : null,
                row.enabled ? null : h(OriginTag, null, t('disabledTag'))))))))))
}

function About({ useInventory, load, retryPlugins, resolveText, t, renderSlot }) {
  const state = useInventory(value => value)
  useEffect(() => { void load() }, [load])
  const retry = load
  if (state.status !== 'ready') return h(InventoryStatus, { state, retry, t })
  const release = state.value.release
  const productName = release.productName
  return h('div', { style: styles.about },
    h('header', { style: styles.product },
      h('div', { style: styles.identity },
        renderSlot('settings.about.brand', { size: 48 }),
        h('div', { style: styles.productText },
          h('h4', { style: styles.productName }, productName),
          h('p', { style: styles.version }, release.productVersion),
          h('p', { style: styles.basedOn },
            ...t('basedOn').split(/(\{dsh\})/).map((part, index) =>
              part === '{dsh}'
                ? h('a', { key: index, style: styles.inlineLink, href: 'https://github.com/deepseek-ai/deepseek-harness',
                    target: '_blank', rel: 'noopener noreferrer', title: t('external') }, 'DeepSeek Harness')
                : part)))),
      h('div', { style: styles.links },
        h('a', { style: styles.link, href: projectURL, target: '_blank', rel: 'noopener noreferrer', title: t('external') }, t('github'), h(ExternalArrow)),
        h('a', { style: styles.link, href: feedbackURL(release), target: '_blank', rel: 'noopener noreferrer', title: t('external') }, t('feedback'), h(ExternalArrow)),
        (release.packageFlavor === 'development' || release.distributionMode !== 'desktop-release')
          ? h('span', {style:{fontSize:12,color:secondary}}, t('updateNotice')) : null)),
    h('h3', { style: styles.componentsHeading }, t('components')),
    h(ComponentLayers, { components: state.value.components, t }),
    h(PluginOrigins, { groups:state.groups, pluginsStatus:state.pluginsStatus, retryPlugins, release, t, resolveText }),
    // 维护类操作（导出诊断包等）由别的插件挂进来，各占一行。
    h('section', { style: styles.maintenance },
      h('h3', { style: styles.componentsHeading }, t('maintenance')),
      renderSlot('settings.about.maintenance', {})))
}

export async function apply(ctx) {
  const unmount = await ctx.remote.$mount(componentInventoryRemote)
  ctx.effect(() => unmount)
  ctx.effect(() => ctx.locale.register(NS, copy))
  ctx.inject(['remote.productComponents', 'remote.pluginInventory'], surface => {
    const model = inventoryModel(surface.remote.productComponents, surface.remote.pluginInventory)
    surface.effect(() => () => model.dispose())
    surface.on('connection/reset', model.reset)
    const t = surface.locale.bind(NS)
    const resolveText = text => typeof text === 'string' ? text : surface.locale.resolveText(text)
    surface.slots.inject('settings.section', () => surface.slots.register({
      name: 'settings.section', id: 'tokenworks-about', order: 100, label: () => t('tab'), locale: NS,
      children: { 'settings.about.brand': { kind:'single', scope:'root' }, 'settings.about.maintenance': { kind:'list', scope:'root' } },
      inject: () => ({ hooks:{inventory:model.state},load:model.load,retryPlugins:model.loadPlugins,resolveText }),
    }, About))
  })
}
