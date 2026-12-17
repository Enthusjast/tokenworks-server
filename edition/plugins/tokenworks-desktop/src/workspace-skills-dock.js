// 输入框上方的「这个文件夹带了技能」确认条（审计 2026-11-24 A4）。
// 项目文件夹里 .dsh/skills、.agents/skills 下的技能，用户点「允许」之前不进模型的技能列表（dsh-skill-control）。
// 「暂不启用」只在本次运行里收起，不落盘；技能内容改了会重新出现。
import {createElement as h,useEffect,useState,useSyncExternalStore} from 'react'
import {Button} from '@deepseek-ai/dsh-client-ui-primitives'
import {dockView} from './workspace-skills-model.js'

const NS='tokenworks.workspaceSkills'
const messages={
  zh:{title:'这个文件夹带了 {count} 个技能，允许后才会生效',intro:'技能会成为模型的工作说明。来自别人的仓库或压缩包时，先看一眼内容再允许。',
    shadows:'会替换同名的内置或个人技能',tooLarge:'技能文件夹太大（超过 1000 个文件或 32 MB），无法确认，不会启用',allow:'允许',allowAll:'全部允许',later:'暂不启用',busy:'正在处理…',failed:'没有记下，请重试'},
  en:{title:'This folder brings {count} skill(s). They take effect only after you allow them',intro:'Skills become working instructions for the model. If this folder came from someone else, check them before allowing.',
    shadows:'Replaces a built-in or personal skill with the same name',tooLarge:'This skill folder is too large to check (over 1,000 files or 32 MB) and will not be enabled',allow:'Allow',allowAll:'Allow all',later:'Not now',busy:'Working…',failed:'Not saved. Please try again'},
}

async function value(call){
  const result=await call
  if(result?.ok===true)return result.value
  throw Error(result?.error?.message||result?.error?.code||'Workspace skills unavailable')
}

// skills/change 时让所有确认条重新查询。
function changeSignal(){
  let version=0
  const listeners=new Set()
  return {
    bump(){version++;for(const listener of listeners)listener()},
    subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener)},
    get(){return version},
  }
}

// 本次运行里点过「暂不启用」的（项目文件夹 + 技能名 + 指纹）。
const postponed=new Set()

function WorkspaceSkillsDock({session,service,changes,t}){
  const sessionId=session?.sessionId
  const version=useSyncExternalStore(changes.subscribe,changes.get)
  const [state,setState]=useState({data:null,busy:false,failed:false})
  const [,rerender]=useState(0)
  useEffect(()=>{
    if(!sessionId||session?.subagent)return
    let live=true
    value(service.pending(sessionId)).then(data=>{if(live)setState({data,busy:false,failed:false})},()=>{if(live)setState({data:null,busy:false,failed:false})})
    return ()=>{live=false}
  },[sessionId,version])
  const view=dockView(state.data,postponed)
  if(!view||session?.subagent)return null
  const allow=async skills=>{
    setState(current=>({...current,busy:true,failed:false}))
    try{
      const data=await value(service.allow(JSON.stringify({sessionId,skills:skills.map(({name,sha256})=>({name,sha256}))})))
      setState({data,busy:false,failed:false})
    }catch{setState(current=>({...current,busy:false,failed:true}))}
  }
  const later=()=>{for(const skill of view.skills)postponed.add(skill.key);rerender(n=>n+1)}
  const title=String(t('title')).replace('{count}',String(view.skills.length))
  const muted={fontSize:12,lineHeight:'18px',color:'var(--dsw-alias-label-secondary)'}
  return h('div',{'data-tokenworks-workspace-skills':'',role:'region','aria-label':title,
    style:{border:'1px solid var(--dsw-alias-border-l2)',borderRadius:12,padding:'10px 12px',margin:'0 0 8px',background:'var(--dsw-alias-bg-layer-1)'}},
    h('div',{style:{fontSize:13,lineHeight:'20px',fontWeight:600,color:'var(--dsw-alias-label-primary)'}},title),
    h('div',{style:{...muted,marginTop:2}},t('intro')),
    h('ul',{style:{listStyle:'none',padding:0,margin:'8px 0 0',display:'grid',gap:6,maxHeight:180,overflowY:'auto'}},
      view.skills.map(skill=>h('li',{key:skill.key,style:{display:'flex',gap:8,alignItems:'flex-start'}},
        h('div',{style:{flex:1,minWidth:0}},
          h('div',{style:{fontSize:13,lineHeight:'20px',color:'var(--dsw-alias-label-primary)',overflowWrap:'anywhere'}},skill.name),
          skill.description&&h('div',{style:{...muted,overflowWrap:'anywhere'}},skill.description),
          h('div',{style:{...muted,fontFamily:'var(--dsw-font-markdown-code-font-family)',overflowWrap:'anywhere'}},skill.path),
          skill.shadows&&h('div',{style:{fontSize:12,lineHeight:'18px',color:'var(--dsw-alias-state-error-primary)'}},t('shadows')),
          skill.tooLarge&&h('div',{style:{fontSize:12,lineHeight:'18px',color:'var(--dsw-alias-state-error-primary)'}},t('tooLarge'))),
        !skill.tooLarge&&h(Button,{variant:'outline',size:'sm',disabled:state.busy,onClick:()=>allow([skill])},t('allow'))))),
    h('div',{style:{display:'flex',gap:8,alignItems:'center',marginTop:10}},
      view.allowable.length>1&&h(Button,{variant:'primary',size:'sm',disabled:state.busy,onClick:()=>allow(view.allowable)},t('allowAll')),
      h(Button,{variant:'ghost',size:'sm',disabled:state.busy,onClick:later},t('later')),
      state.busy&&h('span',{style:muted},t('busy')),
      state.failed&&h('span',{style:{...muted,color:'var(--dsw-alias-state-error-primary)'}},t('failed'))))
}

/** 在宿主的确认服务可用时，往输入框上方注册确认条。 */
export function registerWorkspaceSkillsDock(ctx){
  const changes=changeSignal()
  ctx.effect(()=>ctx.locale.register(NS,messages))
  ctx.inject(['remote.tokenworksWorkspaceSkills'],scope=>{
    const service=scope.remote.tokenworksWorkspaceSkills
    // 技能目录变了（允许之后、文件改动）就重新查询。
    const off=scope.remote.$on?.('skills/change',()=>changes.bump())
    if(typeof off==='function')scope.effect(()=>off)
    scope.on?.('connection/reset',()=>changes.bump())
    scope.slots.inject('conversation.input.dock',()=>scope.slots.register(
      {name:'conversation.input.dock',id:'tokenworks-workspace-skills',order:5,locale:NS,inject:()=>({service,changes})},WorkspaceSkillsDock))
  })
}
