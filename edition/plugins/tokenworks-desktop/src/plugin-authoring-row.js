// 通用设置里的「允许安装和创建插件」一行。默认打开；打开时「插件」页出现「添加插件」，模式里出现「创造模式」（侧栏「更多」0.2.204 起已去掉）。
import {createElement as h,useEffect,useState} from 'react'
import {Switch} from '@deepseek-ai/dsh-client-ui-primitives'
import {DESKTOP_NAMESPACE,PLUGIN_AUTHORING_FIELD,pluginAuthoringAllowed} from './extension-policy.js'

const NS='tokenworks.pluginAuthoring'
const messages={
  zh:{title:'允许安装和创建插件',
    description:'打开时可以在「插件」页安装第三方插件，并出现「创造模式」，可以让 Agent 创建插件。插件是程序，与本应用权限相同，只安装可信来源。',
    failed:'设置没有保存，请重试。'},
  en:{title:'Allow installing and creating plugins',
    description:'When on, you can install third-party plugins on the Plugins page, and Creator mode appears so the agent can create plugins. Plugins are programs with the same rights as this app; install only from sources you trust.',
    failed:'The setting was not saved. Please try again.'},
}
const note={margin:'4px 0 0',fontSize:12,lineHeight:'18px',color:'var(--dsw-alias-label-secondary)'}

function PluginAuthoringRow({t,useSettings,write}) {
  const snapshot=useSettings(value=>value)
  const saved=pluginAuthoringAllowed(snapshot)
  const [pending,setPending]=useState(null),[failed,setFailed]=useState(false)
  useEffect(()=>{if(pending===saved)setPending(null)},[saved,pending])
  const change=async next=>{
    setPending(next);setFailed(false)
    let accepted=false
    try{accepted=await write(next)!==false}catch(error){/* 下面提示。 */}
    if(!accepted){setPending(null);setFailed(true)}
  }
  return h('section',{'data-tokenworks-plugin-authoring':true,style:{display:'flex',alignItems:'center',gap:24,padding:'16px 0',borderBottom:'.5px solid var(--dsw-alias-border-l2)'}},
    h('div',{style:{flex:1,minWidth:0}},
      h('div',{style:{fontSize:14,lineHeight:'22px'}},t('title')),
      h('p',{style:note},t('description')),
      failed?h('p',{role:'alert',style:{...note,color:'var(--dsw-alias-state-error-primary)'}},t('failed')):null),
    h(Switch,{label:t('title'),checked:pending??saved,disabled:snapshot.status!=='ready'||snapshot.writable===false||pending!==null,onChange:next=>{void change(next)}}))
}

/** 在通用设置里注册这一行，排在官方「开发者工具」之后。 */
export function registerPluginAuthoringRow(ctx,form) {
  ctx.effect(()=>ctx.locale.register(NS,messages))
  ctx.effect(()=>ctx.configForms.whileServed([DESKTOP_NAMESPACE],()=>ctx.slots.inject('settings.general.item',()=>ctx.slots.register({
    name:'settings.general.item',id:'tokenworks-plugin-authoring',order:16,locale:NS,
    inject:()=>({hooks:{settings:form},write:next=>form.set(PLUGIN_AUTHORING_FIELD,next)}),
  },PluginAuthoringRow))))
}
