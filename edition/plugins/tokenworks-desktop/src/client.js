import {createElement as h,useEffect,useState} from 'react'
import {Button,Checkbox,SegmentedControl} from '@deepseek-ai/dsh-client-ui-primitives'
import {TYPERT_REMOTE} from '../lib/typert.remote-client.js'
import {GATE_PANEL_MS,GATE_SPINNER_MS,configurationModel,gateView} from './client-model.js'
import {issueText} from './configuration-issue.js'
import {registerSettingsNavigationIcons} from './settings-navigation-icons.js'
import {settingsSectionOrder} from './settings-order.js'
import {DESKTOP_NAMESPACE,pluginAuthoringPolicy,sectionOrderWithVisibility} from './extension-policy.js'
import {registerPluginAuthoringRow} from './plugin-authoring-row.js'
import {registerMcpPanel} from './mcp-panel.js'
import {registerAcpContextMeter} from './acp-context-meter.js'
import {registerWorkspaceSkillsDock} from './workspace-skills-dock.js'
import {registerMemoryRememberRow} from './memory-remember-row.js'

export const inject=['slots','locale','remote']
const NS='tokenworks.configuration'
const messages={
  zh:{nav:'校园配置',title:'正在准备学校登录',intro:'学校登录参数通过签名配置安全下发。更新下载后，在下次启动时应用。',
    channel:'配置更新通道',stable:'正式',development:'开发',channelHint:'通常使用正式通道。仅在管理员要求时选择开发通道；切回正式通道不会降级已接受的配置。',
    offline:'导入签名配置文件',offlineHint:'选择管理员提供的 JSON 签名配置包。文件只在本机读取和验签，不会上传。',offlineRetry:'允许重试曾回退的版本，或修复缺失的当前配置',
    pickerUnavailable:'无法打开文件选择器，请使用本机桌面应用重试。',invalidFile:'无法读取此配置文件，请选择有效的 JSON 签名配置包。',importVerified:'离线配置已通过校验。',importCancelled:'已取消文件选择。',
    loading:'正在读取配置状态…',check:'检查更新',retry:'重新检查被回退的版本',repair:'重新下载配置',download:'下载并校验',refresh:'刷新状态',
    starting:'正在启动…',ready:'学校登录配置已加载。',waiting:'正在启动学校登录服务…',missing:'尚未加载可用的学校配置。请连接网络后检查并下载。',
    available:'有可用的配置更新。',current:'已检查，校园配置已是最新版本。',restart:'更新已保存。请退出并重新打开词元工坊以应用。',busy:'正在处理…',
    failed:'无法读取操作结果。请刷新状态后再试。',error:'配置操作未完成。',revision:'当前配置版本：',
    network:'无法连接配置服务，请检查网络后重试。',missingCache:'本机配置文件缺失，请重新下载配置。',timeout:'配置服务响应超时，请重试。',downloadError:'配置下载失败，请稍后重试。',
    invalid:'配置未通过校验，未应用。请重试或联系管理员。',invalidContent:'收到的内容不是学校签发的配置，未应用。可能被网络出口、代理或安全软件替换；请换一个网络或关闭代理后点「重新下载配置」。',damaged:'本机保存的配置已损坏。请点「重新下载配置」。',unusable:'本机的配置记录无法使用，请导出下方代码并联系管理员。',code:'代码：',storage:'无法读写本机配置，请检查磁盘空间和目录权限后重启。',
    rollback:'服务器配置版本低于已接受的版本，未应用。',rejected:'该配置曾启动失败并被回退。可在管理员确认修复后重新检查。',
    software:'此配置需要更新版本的词元工坊。',cancelled:'配置操作已取消。',expired:'服务器上的配置已过有效期，未应用；当前配置照常使用。请联系管理员重新签发。'},
  en:{nav:'School configuration',title:'Preparing school sign-in',intro:'School sign-in settings arrive in signed configuration. Downloaded updates apply at the next start.',
    channel:'Configuration update channel',stable:'Stable',development:'Development',channelHint:'Use Stable unless your administrator asks you to test Development. Switching back does not downgrade accepted configuration.',
    offline:'Import signed configuration file',offlineHint:'Choose the signed JSON configuration package supplied by your administrator. The file is read and verified locally; nothing is uploaded.',offlineRetry:'Allow retry of a rolled-back version or repair of missing current configuration',
    pickerUnavailable:'Cannot open the file picker. Try again in the local desktop application.',invalidFile:'Cannot read this configuration file. Choose a valid signed JSON configuration package.',importVerified:'The offline configuration was verified.',importCancelled:'File selection was cancelled.',
    loading:'Loading configuration status…',check:'Check for updates',retry:'Retry the rolled-back version',repair:'Download configuration again',download:'Download and verify',refresh:'Refresh status',
    starting:'Starting…',ready:'School sign-in configuration is loaded.',waiting:'Starting school sign-in services…',missing:'No usable school configuration is loaded. Connect to the network, then check and download.',
    available:'A configuration update is available.',current:'Checked: school configuration is up to date.',restart:'The update is saved. Quit and reopen TokenWorks to apply it.',busy:'Working…',
    failed:'Unable to read the result. Refresh the status before trying again.',error:'The configuration operation did not complete.',revision:'Current configuration revision: ',
    network:'Cannot connect to the configuration service. Check the network and retry.',missingCache:'The local configuration file is missing. Download configuration again.',timeout:'The configuration service timed out. Please retry.',downloadError:'Configuration download failed. Please try again later.',
    invalid:'Configuration verification failed. It was not applied. Retry or contact your administrator.',invalidContent:'The content received was not issued by the school and was not applied. A network gateway, proxy or security product may have replaced it; switch networks or turn the proxy off, then choose Download configuration again.',damaged:'The configuration saved on this computer is damaged. Choose Download configuration again.',unusable:'The configuration record on this computer cannot be used. Send the code below to your administrator.',code:'Code: ',storage:'Cannot read or write local configuration. Check disk space and folder permissions, then restart.',
    rollback:'The server configuration is older than the accepted version. It was not applied.',rejected:'This configuration failed to start and was rolled back. Retry after your administrator confirms a fix.',
    software:'This configuration requires a newer version of TokenWorks.',cancelled:'The configuration operation was cancelled.',expired:'The configuration on the server has expired and was not applied; the current configuration stays in use. Ask your administrator to sign it again.'},
}
const note={fontSize:12,lineHeight:'18px',color:'var(--dsw-alias-label-secondary)'}
function ConfigurationPanel({useConfiguration,check,retry,download,refresh,importOffline,selectPolicy,t}) {
  const {status,busy,failed}=useConfiguration(value=>value)
  const [retryOffline,setRetryOffline]=useState(false)
  const working=busy||status?.busy
  return h('div',null,h('p',{style:note},t('intro')),
    h('p',{role:'status',style:note},t(!status?'loading':status.restartRequired?'restart':status.state==='available'?'available':!status.active?'missing':!status.consumersReady?'waiting':status.state==='current'&&status.availableRevision>0?'current':'ready')),
    status?.active&&h('p',{style:note},t('revision')+status.revision),
    h('div',{style:{padding:'16px 0',borderBottom:'0.5px solid var(--dsw-alias-border-l2)'}},
      h('div',{style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:16,flexWrap:'wrap'}},
        h('span',{style:{fontSize:14,lineHeight:'20px'}},t('channel')),
        h(SegmentedControl,{id:'tokenworks-configuration-channel',label:t('channel'),value:status?.policy??'stable',options:[{value:'stable',label:t('stable')},{value:'development',label:t('development')}],
          disabled:working||!status||status.restartRequired||status.awaitingConfirmation,onChange:selectPolicy})),
      h('p',{style:note},t('channelHint'))),
    h('div',{style:{display:'flex',gap:8,flexWrap:'wrap',margin:'16px 0'}},
      h(Button,{variant:'outline',disabled:working,onClick:check},t('check')),
      status?.state==='available'&&h(Button,{variant:'primary',disabled:working,onClick:download},t('download')),
      (status?.issue==='rejected'||status&&!status.active)&&h(Button,{variant:'outline',disabled:working,onClick:retry},t(status.issue==='rejected'?'retry':'repair')),
      h(Button,{variant:'outline',disabled:working,onClick:refresh},t('refresh'))),
    h('p',{role:failed||status?.issue?'alert':'status',style:{...note,minHeight:18,color:failed||status?.issue?'var(--dsw-alias-state-error-primary)':'var(--dsw-alias-label-secondary)'}},
      failed?t('failed'):status?.issue?issueText(t,status.issue):working?t('busy'):status?.lastImport?t(status.lastImport==='verified'?'importVerified':'importCancelled'):''),
    h('details',null,h('summary',{style:note},t('offline')),h('p',{style:note},t('offlineHint')),
      h(Checkbox,{checked:retryOffline,onChange:setRetryOffline,label:t('offlineRetry'),disabled:working}),
      h('div',{style:{marginTop:16}},h(Button,{variant:'outline',disabled:working||!status||status.restartRequired||status.awaitingConfirmation,
        onClick:()=>importOffline(retryOffline)},t('offline')))))
}
const delay=ms=>{const [done,setDone]=useState(false);useEffect(()=>{const timer=setTimeout(()=>setDone(true),ms);return()=>clearTimeout(timer)},[]);return done}
const SPINNER_KEYFRAMES='@keyframes tokenworks-gate-spin{to{transform:rotate(360deg)}}'
function ConfigurationGate(props) {
  const {status}=props.useConfiguration(value=>value)
  const showSpinner=delay(GATE_SPINNER_MS),waitedLong=delay(GATE_PANEL_MS)
  const view=gateView(status,waitedLong)
  if(view==='none')return null
  const style={position:'fixed',inset:0,zIndex:2147483100,display:'flex',alignItems:'center',justifyContent:'center',overflow:'auto'}
  // Same colour as the boot page: a normal start reads as the boot page lasting a moment longer; a slow one
  // gets a spinner and one line, not the configuration panel.
  if(view==='cover')return h('div',{'aria-busy':true,style:{...style,background:'var(--dsw-alias-bg-base,Canvas)'}},
    showSpinner&&h('div',{role:'status',style:{display:'flex',flexDirection:'column',alignItems:'center',gap:12,...note}},
      h('style',null,SPINNER_KEYFRAMES),
      h('span',{'aria-hidden':true,style:{width:20,height:20,borderRadius:'50%',border:'2px solid var(--dsw-alias-border-l2)',
        borderTopColor:'var(--dsw-alias-label-secondary)',animation:'tokenworks-gate-spin 0.9s linear infinite'}}),
      props.t('starting')))
  return h('div',{role:'dialog','aria-modal':true,'aria-label':props.t('title'),style:{...style,background:'var(--dsw-alias-bg-layer-1)'}},
    h('div',{style:{maxWidth:560,padding:32}},h('h1',{style:{fontSize:20}},props.t('title')),h(ConfigurationPanel,props)))
}
// 预设卡片在「词元工坊预设」分组里，标题不再重复括号里的来源；对话框的模式菜单里没有分组，仍显示全名。
export const presetCardName=name=>name.replace(/\s*[（(](?:词元工坊|TokenWorks)[）)]$/u,'')

export async function apply(ctx) {
  registerSettingsNavigationIcons(ctx)
  // 设置菜单按四组排序（settings-order.js），在等待宿主连接前提供，打开设置时已经生效。
  // 「内置插件」只在打开开发者工具后出现在设置导航里（extension-policy.js）。
  const sectionOrder=sectionOrderWithVisibility(settingsSectionOrder)
  ctx.provide('settingsSectionOrder',sectionOrder)
  // Agent 预设页把学校预设（ustc-*）单独成组放在最前，卡片标签显示 USTC。
  ctx.provide('agentPresetDistribution',{title:()=>String(document.documentElement.lang||navigator.language||'zh').toLowerCase().startsWith('zh')?'词元工坊预设':'TokenWorks presets',
    tag:'USTC',owns:id=>id.startsWith('ustc-'),cardName:presetCardName,
    // 四个学校预设目前都从官方的标准模式复制而来，「模式说明」和「如何使用」用标准模式的内容（test/preset-card-name.test.mjs 检查 base 仍是 standard）。
    guideOf:id=>id.startsWith('ustc-')?'standard':undefined})
  // 通用设置底部的「当前版本」是官方底座的版本，产品版本在「关于」页，这一行不显示。
  ctx.provide('settingsVersionRow',{hidden:true})
  // 侧栏不要「更多」：它和「插件」页重复（浏览、添加、创建插件），而且能把入口收进去。去掉后每个入口都固定显示。
  ctx.provide('sidebarMoreMenuPolicy',{hidden:()=>true})
  registerMcpPanel(ctx)
  // 对话里「记忆」工具那一行显示记住了什么，并可撤销（审计 A5）。
  registerMemoryRememberRow(ctx)
  ctx.effect(()=>ctx.locale.register(NS,messages))
  // 放在等待宿主连接之前注册。
  ctx.inject(['configForms'],scope=>{
    scope.effect(()=>sectionOrder.connect(scope.configForms.developerTools.enabled))
    // 安装第三方插件和让 Agent 创建插件默认不开放，由通用设置里的一个开关控制。
    const form=scope.configForms.get(DESKTOP_NAMESPACE)
    scope.provide('pluginAuthoringPolicy',pluginAuthoringPolicy(form))
    registerPluginAuthoringRow(scope,form)
  })
  const unmount=await ctx.remote.$mount(TYPERT_REMOTE)
  ctx.effect(()=>unmount)
  // 项目文件夹里带的技能，输入框上方列出，用户允许后才生效（审计 A4）。
  registerWorkspaceSkillsDock(ctx)
  registerAcpContextMeter(ctx)
  ctx.inject(['remote.tokenworksUpdates'],scope=>{
    const model=configurationModel(scope.remote.tokenworksUpdates,()=>window.location.reload()),t=scope.locale.bind(NS)
    scope.provide('tokenworksConfigurationClient',{ready:model.schoolViewReady})
    scope.effect(()=>()=>model.dispose())
    scope.on('connection/reset',model.reset)
    const inject=()=>({hooks:{configuration:model.state},check:model.check,retry:model.retry,download:model.download,refresh:model.refresh,importOffline:model.importOffline,selectPolicy:model.selectPolicy})
    scope.slots.inject('shell.overlay',()=>scope.slots.register({name:'shell.overlay',id:'tokenworks-configuration-gate',locale:NS,inject},ConfigurationGate))
    void model.refresh()
  })
}
