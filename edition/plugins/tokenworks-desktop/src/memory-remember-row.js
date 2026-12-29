// 对话里「记忆」工具那一行：保存后显示「已记住：……」和「撤销」，撤销后 25 秒内可以「恢复」（审计 2026-11-24 A5 的界面一半）。
// 只在记忆插件的远程服务可用时注册；记忆插件被停用时退回官方的通用工具行。
import {createElement as h,useEffect,useState} from 'react'
import {Button,DisclosureRow,IconSparkleRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {RESTORE_WINDOW_MS,rememberRowState,summary,undoRequest} from './memory-remember-model.js'

const NS='tokenworks.memoryRow'
const messages={
  zh:{searching:'正在检索历史对话…',indexing:'正在更新历史对话索引',searched:'已检索历史对话',searchFailed:'历史对话检索未完成',running:'正在记住…',saved:'已记住',merged:'已更新一条记忆',refused:'没有记住',undo:'撤销',undone:'已撤销，这条不会再自动记住',
    restore:'恢复',restored:'已恢复',gone:'这条记忆已经不在了',busy:'处理中…',failed:'操作没有完成，请到「设置 → 记忆」里处理',
    mergedHint:'合并进了已有的记忆，可在「设置 → 记忆」里修改或删除',undoneExplicit:'已撤销'},
  en:{searching:'Searching past chats…',indexing:'Updating conversation index',searched:'Searched past chats',searchFailed:'Conversation search did not complete',running:'Remembering…',saved:'Remembered',merged:'Updated a memory',refused:'Not remembered',undo:'Undo',undone:'Undone. This will not be remembered automatically again',
    restore:'Restore',restored:'Restored',gone:'This memory no longer exists',busy:'Working…',failed:'Could not complete. Use Settings → Memory instead',
    mergedHint:'Merged into an existing memory; edit or delete it in Settings → Memory',undoneExplicit:'Undone'},
}
const noop=()=>{}
const line={fontSize:12,lineHeight:'18px',color:'var(--dsw-alias-label-secondary)',overflowWrap:'anywhere'}

async function value(call){
  const result=await call
  if(result?.ok===true)return result.value
  throw Error(result?.error?.message||result?.error?.code||'Memory service unavailable')
}

function MemoryRememberRow(props){
  const {t,service}=props
  const view=props.phase==='preparing'?{state:'running'}:rememberRowState(props.block)
  const [action,setAction]=useState({kind:'idle'})
  useEffect(()=>{
    if(action.kind!=='undone')return
    const timer=setTimeout(()=>setAction(current=>current===action?{...action,expired:true}:current),RESTORE_WINDOW_MS)
    return ()=>clearTimeout(timer)
  },[action])
  const record=view.record
  const undo=async()=>{
    setAction({kind:'busy'})
    try{
      const result=await value(service.deleteRecord(undoRequest(record)))
      setAction(result.deleted?{kind:'undone',token:result.undoToken,expired:!result.undoToken}:{kind:'gone'})
    }catch{setAction({kind:'failed'})}
  }
  const restore=async()=>{
    const token=action.token
    setAction({kind:'busy'})
    try{await value(service.undoDelete(token));setAction({kind:'restored'})}
    catch{setAction({kind:'failed'})}
  }
  const title=t(view.state)
  let detail='',accessory=null
  if(view.state==='refused')detail=view.reason||''
  else if(record){
    detail=summary(record.content)
    if(view.state==='merged')detail+=' · '+t('mergedHint')
  }
  if(action.kind==='busy')detail=t('busy')
  else if(action.kind==='undone'){
    detail=record?.explicit?t('undoneExplicit'):t('undone')
    if(!action.expired)accessory=h(Button,{variant:'ghost',size:'sm',onClick:restore},t('restore'))
  }
  else if(action.kind==='restored')detail=t('restored')+(record?'：'+summary(record.content):'')
  else if(action.kind==='gone')detail=t('gone')
  else if(action.kind==='failed')detail=t('failed')
  else if(view.state==='saved'&&record)accessory=h(Button,{variant:'ghost',size:'sm',onClick:undo},t('undo'))
  return h('div',{'data-tool':'memory_remember','data-state':action.kind==='idle'?view.state:action.kind},
    h(DisclosureRow,{title,icon:h(IconSparkleRegular,{size:14}),open:false,expandable:false,onToggle:noop,
      running:view.state==='running',headerAccessory:accessory,
      collapsedContent:detail?h('span',{style:line},detail):undefined}))
}

/** 在记忆插件的远程服务可用时，为 memory_remember 注册对话行。 */
export function registerMemoryRememberRow(ctx){
  ctx.effect(()=>ctx.locale.register(NS,messages))
  ctx.inject(['remote.localMemories','remote.tokenworksHistoryIndex'],scope=>{
    scope.slots.inject('tool.call.toolview',()=>scope.slots.register(
      {name:'tool.call.toolview',key:'memory_search_threads',locale:NS,inject:()=>({progressService:scope.remote.tokenworksHistoryIndex})},MemorySearchRow))
  })
  ctx.inject(['remote.localMemories'],scope=>{
    const service=scope.remote.localMemories
    scope.slots.inject('tool.call.toolview',()=>scope.slots.register(
      {name:'tool.call.toolview',key:'memory_remember',locale:NS,inject:()=>({service})},MemoryRememberRow))
  })
}

function MemorySearchRow({phase,block,callId,t,progressService,inspect}) {
  const [progress,setProgress]=useState(null)
  useEffect(()=>{
    setProgress(null)
    if(phase!=='start')return
    let stopped=false,timer
    async function poll(){
      try{
        const result=await value(progressService.progress(callId))
        if(!stopped)setProgress(result)
      }catch{return}
      if(!stopped)timer=setTimeout(poll,500)
    }
    timer=setTimeout(poll,350)
    return ()=>{stopped=true;clearTimeout(timer)}
  },[phase,callId,progressService])
  const done=phase==='result'
  const title=done?t(block.isError||block.error?'searchFailed':'searched')
    :progress?.total>0&&progress.processed<progress.total
      ?t('indexing')+' '+progress.processed+' / '+progress.total:t('searching')
  return h(DisclosureRow,{title,icon:h(IconSparkleRegular,{size:14}),open:false,
    expandable:!!inspect,onToggle:inspect??noop,running:!done})
}
