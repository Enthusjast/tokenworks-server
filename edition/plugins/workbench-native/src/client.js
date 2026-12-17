import {createElement as h, useState} from 'react'
import {Button, Checkbox} from '@deepseek-ai/dsh-client-ui-primitives'
import {TYPERT_REMOTE} from '../lib/typert.remote-client.js'
import {importModel} from './client-model.js'
import {pluginNoticeText} from './plugin-notice.js'
import {diagnosticModel} from './diagnostic-model.js'

export const inject = ['slots','locale','remote','uiWorkspace','sessions','fileActions']
const NS = 'tokenworks.import'
const messages = {
  zh:{nav:'导入旧会话', intro:'把旧版会话和附件合并到当前应用，保留已有会话、模型设置和登录状态。',
    sourceHint:'选择旧程序目录（含 data），或直接选择包含 sessions 的旧数据目录。外部项目继续使用原路径，缺失项目会建立空工作区。',
    stopped:'我已退出旧客户端，导入期间不会重新打开', choose:'选择旧数据目录', inspectAgain:'重新选择并检查', confirm:'备份并导入', cancel:'取消本次检查', refresh:'刷新状态',
    failed:'操作或读取未完成。请刷新状态确认结果；不要重复点击导入。', loading:'正在读取导入状态…',
    idle:'请选择旧数据目录。', scanning:'正在检查并保存来源快照…', ready:'检查完成，请确认导入范围。', running:'正在保留备份并合并会话…', complete:'导入已结束。', error:'导入未完成，请查看详情。',
    found:'发现', eligible:'可导入', excluded:'未通过检查', imported:'新增', skipped:'重复跳过', conflicts:'冲突副本', files:'复制文件', progress:'已处理', mergeFailed:'合并失败',
    source:'来源', backup:'备份目录', report:'检查记录', detail:'详情', issues:'未导入项与提示',
    backupHint:'确认后先保留原始会话与待复制文件的备份，再导入检查时的快照。不会覆盖原文件，不导入账号凭据。',
    doneHint:'关闭设置，在侧栏打开导入的工作区和会话。',
    noticeDone:'已自动导入 {n} 个旧会话。账号登录、邮箱专用密码和微信绑定不会迁移，需要重新设置。', noticePartial:'已自动导入 {n} 个旧会话，还有部分没有导入，请到「设置 → 导入旧会话」查看。账号登录、邮箱专用密码和微信绑定不会迁移，需要重新设置。', noticeTaskbar:'任务栏上固定的旧图标已失效，请从开始菜单重新固定。', noticeFailed:'旧会话没有自动导入，请到「设置 → 导入旧会话」查看。', noticeClose:'知道了',
    pluginsInstalled:'已重新安装旧版的 {n} 个插件：{names}。', pluginsRestart:'重新打开词元工坊后生效。', pluginsIncompatible:'与新版不兼容、没有安装：{names}。请等插件更新后在「插件」页重新安装。', pluginsFailed:'没有装上：{names}。可在「插件」页重新安装。', pluginsManual:'来源不是插件市场的版本号，没有自动安装：{names}。确认来源可信后可在「插件」页手动安装。', pluginsSettings:'插件的设置和凭据不会迁移。',
    pluginsBuiltin:'{names} 已内置在词元工坊里。您自己安装的那份与内置的冲突，已停用，用内置的即可。',
    pluginsPaused:'词元工坊升级到了新的底座版本。您安装的插件 {names} 没有说明支持哪些版本，为避免出错已先暂停。确认插件已适配新版本后，可在「插件」页重新打开。',
    pluginsContained:'您安装的插件 {names} 与当前版本不兼容，运行时出错或没有响应，已停用，其他功能不受影响。请等插件更新后在「插件」页更新并重新启用。',
    archiveRestored:'已按旧版的归档状态归档了 {n} 个对话，可在「设置 → 归档会话」里恢复。',
    diagnostics:'故障诊断', diagnosticHint:'诊断包保存在本机，包含版本、组件状态、导入计数、更新阶段和近期脱敏崩溃报告。分享前请检查日志内容。',
    diagnosticSave:'导出诊断包', diagnosticBusy:'正在生成并保存…', diagnosticSaved:'已保存：', diagnosticRequested:'已请求下载，请在下载目录确认文件。', diagnosticCancelled:'已取消保存。', diagnosticFailed:'诊断包未能保存，请重试。',
  },
  en:{nav:'Import old conversations', intro:'Merge old conversations and attachments while keeping current conversations, model settings and sign-in state.',
    sourceHint:'Choose the old program folder containing data, or a data folder containing sessions. External projects stay in place; missing projects get an empty workspace.',
    stopped:'I have closed the old client and will keep it closed during import', choose:'Choose old data folder', inspectAgain:'Choose and inspect again', confirm:'Back up and import', cancel:'Cancel inspection', refresh:'Refresh status',
    failed:'The operation or status request did not finish. Refresh to check the result before trying import again.', loading:'Loading import status…',
    idle:'Choose an old data folder.', scanning:'Inspecting and snapshotting source files…', ready:'Inspection complete. Confirm the import scope.', running:'Retaining the backup and merging conversations…', complete:'Import finished.', error:'Import did not complete. See details.',
    found:'Found', eligible:'Ready to import', excluded:'Excluded', imported:'Added', skipped:'Duplicates skipped', conflicts:'Conflict copies', files:'Files copied', progress:'Processed', mergeFailed:'Merge failures',
    source:'Source', backup:'Backup folder', report:'Inspection report', detail:'Details', issues:'Excluded items and notices',
    backupHint:'Confirmation retains original logs and files before importing the inspected snapshot. Original files stay unchanged; account credentials are excluded.',
    doneHint:'Close settings and open imported workspaces and conversations in the sidebar.',
    noticeDone:'Imported {n} old conversations automatically. Sign-ins, email app passwords and WeChat binding are not migrated and need to be set up again.', noticePartial:'Imported {n} old conversations automatically; some were not imported. See Settings → Import old conversations. Sign-ins, email app passwords and WeChat binding are not migrated and need to be set up again.', noticeTaskbar:' Taskbar pins of the old app no longer work. Pin the app again from the Start menu.', noticeFailed:'Old conversations were not imported automatically. See Settings → Import old conversations.', noticeClose:'Got it',
    pluginsInstalled:'Reinstalled {n} plugins from the previous version: {names}. ', pluginsRestart:'They take effect after TokenWorks is reopened. ', pluginsIncompatible:'Not compatible with this version and not installed: {names}. Reinstall them from the Plugins page once they are updated. ', pluginsFailed:'Could not be installed: {names}. Reinstall them from the Plugins page. ', pluginsManual:'Not installed automatically because they did not come from a registry version: {names}. Install them from the Plugins page if you trust the source. ', pluginsSettings:'Plugin settings and credentials are not migrated.',
    pluginsBuiltin:'{names} is built into TokenWorks. The copy you installed conflicts with it and has been disabled; use the built-in one. ',
    pluginsPaused:'TokenWorks moved to a new runtime version. The plugin {names} you installed does not state which versions it supports, so it has been paused to avoid errors. Once you know it works with the new version, turn it back on from the Plugins page. ',
    pluginsContained:'The plugin {names} you installed is not compatible with this version: it failed or stopped responding while running. It has been disabled; everything else keeps working. Update it from the Plugins page once a new version is out, then turn it back on. ',
    archiveRestored:'{n} conversations were archived as they were in the previous version; restore them from Settings → Archived sessions. ',
    diagnostics:'Diagnostics', diagnosticHint:'Save a local archive of versions, component status, import counts, update phases and recent redacted crash reports. Review the logs before sharing.',
    diagnosticSave:'Export diagnostics', diagnosticBusy:'Generating and saving…', diagnosticSaved:'Saved: ', diagnosticRequested:'Download requested. Check your downloads folder.', diagnosticCancelled:'Save cancelled.', diagnosticFailed:'The diagnostic archive could not be saved. Please try again.',
  },
}
const note = {fontSize:13,lineHeight:1.6,color:'var(--dsw-alias-label-secondary)',overflowWrap:'anywhere'}
const controls = {display:'flex',flexWrap:'wrap',gap:8,margin:'16px 0'}
const rowNote = {margin:'4px 0 0',fontSize:12,lineHeight:'18px',color:'var(--dsw-alias-label-secondary)',overflowWrap:'anywhere'}
// 挂在「关于」页的「维护」分组里，按设置行的样式排：左边名称和说明，右边一个按钮。
export function Diagnostics({useDiagnostics,save,t}) {
  const {phase,path}=useDiagnostics(value=>value)
  const key={busy:'diagnosticBusy',saved:'diagnosticSaved',requested:'diagnosticRequested',cancelled:'diagnosticCancelled',failed:'diagnosticFailed'}[phase]
  return h('div',{'data-tokenworks-diagnostics':true,style:{display:'flex',alignItems:'center',gap:24,padding:'12px 0'}},
    h('div',{style:{flex:1,minWidth:0}},
      h('div',{style:{fontSize:14,lineHeight:'22px',color:'var(--dsw-alias-label-primary)'}},t('diagnostics')),
      h('p',{style:rowNote},t('diagnosticHint')),
      key?h('p',{role:phase==='failed'?'alert':'status',style:{...rowNote,...phase==='failed'?{color:'var(--dsw-alias-state-error-primary)'}:{}}},t(key)+path):null),
    h(Button,{variant:'outline',size:'sm',disabled:phase==='busy',onClick:save},t('diagnosticSave')))
}
const windows = typeof navigator !== 'undefined' && /Windows/u.test(navigator.userAgent)
function ImportNotice({useImport, dismiss, text}) {
  const notice = useImport(value => value.notice)
  if (!notice) return null
  const key = {done:'noticeDone',partial:'noticePartial',failed:'noticeFailed'}[notice.kind]
  return h('div',{role:'status',style:{position:'fixed',right:24,bottom:24,zIndex:1000,maxWidth:380,display:'flex',alignItems:'center',gap:12,padding:'12px 16px',borderRadius:8,
    fontSize:13,lineHeight:1.6,background:'var(--dsw-alias-bg-base)',color:'var(--dsw-alias-label-primary)',border:'1px solid var(--dsw-alias-border-l2)',boxShadow:'0 8px 24px rgba(0,0,0,.18)'}},
    // 只有从旧版升级的人才会看到自动导入的提示；Windows 上旧版的程序已被替换，任务栏里固定的旧图标会失效。
    h('span',{style:{flex:1,minWidth:0}},text(key).replace('{n}',String(notice.imported))+(windows&&notice.kind!=='failed'?text('noticeTaskbar'):'')),
    // 按钮不参与压缩，否则文字一长按钮就被挤成一列。
    h('span',{style:{flex:'none',whiteSpace:'nowrap'}},h(Button,{variant:'outline',onClick:dismiss},text('noticeClose'))))
}
// 旧版插件重装的结果。两件事完成的时间不同，所以和会话导入的提示分开；会话提示还在时先不显示，一次只说一件事。
function PluginNotice({useImport, dismiss, text}) {
  const notice = useImport(value => value.plugins), above = useImport(value => value.notice)
  if (!notice || above) return null
  return h('div',{role:'status',style:{position:'fixed',right:24,bottom:24,zIndex:1000,maxWidth:380,display:'flex',alignItems:'center',gap:12,padding:'12px 16px',borderRadius:8,
    fontSize:13,lineHeight:1.6,background:'var(--dsw-alias-bg-base)',color:'var(--dsw-alias-label-primary)',border:'1px solid var(--dsw-alias-border-l2)',boxShadow:'0 8px 24px rgba(0,0,0,.18)'}},
    h('span',{style:{flex:1,minWidth:0,overflowWrap:'anywhere'}},pluginNoticeText(notice,text)),
    h('span',{style:{flex:'none',whiteSpace:'nowrap'}},h(Button,{variant:'outline',onClick:dismiss},text('noticeClose'))))
}
function ImportSettings({useImport, choose, confirm, cancel, refresh, t}) {
  const {job,busy,failed} = useImport(value => value), [stopped,setStopped] = useState(false)
  const processing = job && ['scanning','running'].includes(job.state)
  return h('div',null,
    h('p',{style:note},t('intro')), h('p',{style:note},t('sourceHint')),
    h(Checkbox,{checked:stopped,onChange:setStopped,label:t('stopped'),disabled:busy || processing}),
    h('div',{style:controls},
      h(Button,{variant:'outline',disabled:!job || !stopped || busy || processing,onClick:choose},t(job?.state === 'idle' ? 'choose' : 'inspectAgain')),
      h(Button,{variant:'outline',disabled:busy,onClick:refresh},t('refresh'))),
    failed && h('p',{role:'alert',style:note},t('failed')),
    h('p',{role:'status'},t(job ? job.state : 'loading')),
    job && job.state !== 'idle' && h('div',null,
      h('p',{style:note},`${t('source')}: ${job.source}`),
      h('dl',{style:{display:'grid',gridTemplateColumns:'minmax(120px, 1fr) 1fr',gap:8,fontSize:13}},
        ...[['found',job.found],['eligible',job.total],['excluded',job.excluded],['progress',job.completed],['imported',job.imported],['skipped',job.skipped],['conflicts',job.conflicts],['files',job.files],['mergeFailed',job.failed]].flatMap(([name,value])=>[h('dt',{key:name},t(name)),h('dd',{key:name+'-value',style:{margin:0}},value)])),
      job.state === 'ready' && h('div',null,h('p',{style:note},t('backupHint')),
        h('div',{style:controls},h(Button,{variant:'primary',disabled:!stopped || busy || failed || job.total === 0,onClick:()=>confirm(job.id)},t('confirm')),
          h(Button,{variant:'outline',disabled:busy,onClick:cancel},t('cancel')))),
      job.backup && h('p',{style:note},`${t('backup')}: ${job.backup}`),
      job.report && h('p',{style:note},`${t('report')}: ${job.report}`),
      job.state === 'complete' && h('p',{style:note},t('doneHint')),
      (job.message || job.warnings.length || job.issues.length) && h('details',null,h('summary',null,t('detail')),
        h('p',{style:note},job.message),
        ...job.warnings.map((warning,index)=>h('p',{key:'w'+index,style:note},warning)),
        ...job.issues.map((issue,index)=>h('p',{key:'i'+index,style:note},`${issue.path}: ${issue.reason}`)))))
}

export async function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS,messages))
  const unmount = await ctx.remote.$mount(TYPERT_REMOTE)
  ctx.effect(() => unmount)
  ctx.inject(['remote.workbench'], scope => {
    const model = importModel(scope.remote.workbench, () => scope.uiWorkspace.pickDirectory(), () => scope.sessions.refresh())
    scope.effect(() => () => model.dispose())
    scope.on('connection/reset',model.reset)
    const t = scope.locale.bind(NS)
    const diagnostics=diagnosticModel(scope.remote.workbench,scope.fileActions)
    scope.effect(()=>()=>diagnostics.dispose())
    scope.on('connection/reset',diagnostics.reset)
    // 故障诊断只有一个按钮，不单独占一个设置页，放进「关于」页的「维护」分组。
    scope.slots.inject('settings.about.maintenance',()=>scope.slots.register({
      name:'settings.about.maintenance',id:'tokenworks-diagnostics',order:10,locale:NS,
      inject:()=>({hooks:{diagnostics:diagnostics.state},save:diagnostics.save}),
    },Diagnostics))
    // 旧会话在首次启动时自动导入（lib/migration-source.js），设置里不再放手动导入页；ImportSettings 保留，需要时可重新挂上。
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name:'shell.overlay',id:'tokenworks-import-notice',inject:()=>({hooks:{import:model.state},dismiss:model.dismissNotice,text:t}),
    },ImportNotice))
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name:'shell.overlay',id:'tokenworks-plugin-migration-notice',inject:()=>({hooks:{import:model.state},dismiss:model.dismissPlugins,text:t}),
    },PluginNotice))
    void model.refresh().then(() => model.detect())
    // 运行中才出现的提示（用户自装的插件出错被停用）：隔一会儿再问一次 Host。
    const recheck = setInterval(() => model.recheckPlugins(), 30000)
    scope.effect(() => () => clearInterval(recheck))
  })
}
