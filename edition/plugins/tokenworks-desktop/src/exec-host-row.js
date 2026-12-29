// 通用设置里的「SSH 远程执行」一行：默认关；开启前确认框讲清远端执行、主机来源、host-key 与手机远程叠加。
// 状态经宿主服务读官方插件管理（exec-host 是隐藏 bundle，插件页无卡片，入口唯一在这里）。
import {createElement as h,useEffect,useState,useSyncExternalStore} from 'react'
import {Button,Modal,Switch} from '@deepseek-ai/dsh-client-ui-primitives'

const NS='tokenworks.execHost'
const messages={
  zh:{title:'SSH 远程执行',
    off:'工具调用在本机运行。打开后，新建会话时可以选择一台 SSH 主机，该会话的工具调用在那台主机上执行。',
    on:'新建会话时可选执行主机；文件树、终端和差异仍显示本机上的项目。',
    absent:'此版本未包含 SSH 远程执行组件。',
    unmanaged:'暂时读不到插件管理状态，请稍后重试。',
    failed:'设置没有生效，请重试。',
    confirmTitle:'开启 SSH 远程执行？',
    confirmBody:'开启后请注意：',
    point1:'所选会话的工具调用（读写文件、运行命令）将在远端 SSH 主机上执行；文件树、终端和差异仍显示本机。',
    point2:'主机列表来自你自己的 ~/.ssh/config；首次连接需核对主机密钥，不受信任的主机不会连接。',
    point3:'远端为 Windows 时仅支持 cmd/PowerShell，不支持远端 Bash 与沙箱限制。',
    point4:'与手机远程同时开启时，手机发起的任务若进入已选远端主机的会话，命令会在远端执行。手机不能为新会话选择远端主机。',
    confirm:'开启',cancel:'取消'},
  en:{title:'SSH remote execution',
    off:'Tool calls run on this machine. When on, new sessions can choose an SSH host whose machine runs that session’s tool calls.',
    on:'New sessions can choose an execution host; the file tree, terminals and diffs still show the local project.',
    absent:'This build does not include the SSH remote execution component.',
    unmanaged:'Plugin management state is unavailable. Try again later.',
    failed:'The change did not take effect. Please try again.',
    confirmTitle:'Enable SSH remote execution?',
    confirmBody:'Before you enable it:',
    point1:'Tool calls (file reads/writes, commands) of a selected session run on the remote SSH host; the file tree, terminals and diffs stay local.',
    point2:'Hosts come from your own ~/.ssh/config. The first connection asks you to verify the host key; untrusted hosts are not connected.',
    point3:'A Windows destination supports cmd/PowerShell only, without remote Bash or sandbox confinement.',
    point4:'With phone remote also on, phone tasks sent into a session that already chose a remote host run there. Phones cannot choose a remote host for new sessions.',
    confirm:'Enable',cancel:'Cancel'},
}
const note={margin:'4px 0 0',fontSize:12,lineHeight:'18px',color:'var(--dsw-alias-label-secondary)'}

export function createExecHostModel(remote) {
  let state={present:true,enabled:false,managed:false,reason:'loading'}
  const listeners=new Set()
  const emit=()=>{for (const listener of listeners) listener()}
  // typert remote 方法返回 RemoteResult 信封 {ok,value}，状态在 value 里；不解包会把信封当状态，present 恒为 undefined。
  const failedState={present:true,enabled:false,managed:false,reason:'status-failed'}
  let revision=0
  const refresh=async()=>{
    const request=++revision
    let next=failedState
    try{
      const result=await remote.status()
      if(result?.ok&&result.value)next=result.value
    }catch{/* 保持状态不可用，等待下次刷新。 */}
    // 注册、挂载和写后回读可能重叠，迟到的响应不能覆盖最新读数。
    if(request!==revision)return
    state=next
    emit()
  }
  return {
    refresh,
    useExecHost:selector=>useSyncExternalStore(listener=>{listeners.add(listener);return()=>listeners.delete(listener)},()=>selector(state)),
    setEnabled:async next=>{
      ++revision
      let result
      try{result=await remote.setEnabled(next)}finally{await refresh()}
      return result?.ok&&state.present&&state.managed&&state.enabled===next?result.value:{ok:false}
    },
  }
}

export function ExecHostRow({t,useExecHost,setEnabled,refresh}) {
  const state=useExecHost(value=>value)
  const enabled=state?.enabled===true
  const [pending,setPending]=useState(null),[failed,setFailed]=useState(false),[confirming,setConfirming]=useState(false)
  // 设置打开、本行挂载时重读一次当前状态，避免注入时的首读早于 bundle 注册而留下过期读数。
  useEffect(()=>{void refresh()},[refresh])
  const apply=async next=>{
    setPending(next);setFailed(false)
    let result
    try{result=await setEnabled(next)}catch{result={ok:false}}
    setPending(null)
    setFailed(!result?.ok)
  }
  const change=next=>{
    if(next&&!enabled){setConfirming(true);return}
    void apply(next)
  }
  const description=!state?.present?t('absent'):!state?.managed?t('unmanaged'):enabled?t('on'):t('off')
  return h('section',{'data-tokenworks-exec-host':true,style:{display:'flex',alignItems:'center',gap:24,padding:'16px 0',borderBottom:'.5px solid var(--dsw-alias-border-l2)'}},
    h('div',{style:{flex:1,minWidth:0}},
      h('div',{style:{fontSize:14,lineHeight:'22px'}},t('title')),
      h('p',{style:note},description),
      failed?h('p',{role:'alert',style:{...note,color:'var(--dsw-alias-state-error-primary)'}},t('failed')):null),
    h(Switch,{label:t('title'),checked:pending??enabled,disabled:!state?.present||!state?.managed||pending!==null,onChange:change}),
    h(Modal,{open:confirming,onClose:()=>setConfirming(false),title:t('confirmTitle'),closeLabel:t('cancel'),tone:'warning'},
      h('p',{style:note},t('confirmBody')),
      h('ul',{style:{...note,paddingLeft:18,margin:'8px 0'}},
        h('li',null,t('point1')),h('li',null,t('point2')),h('li',null,t('point3')),h('li',null,t('point4'))),
      h('div',{style:{display:'flex',justifyContent:'flex-end',gap:8,marginTop:16}},
        h(Button,{variant:'outline',onClick:()=>setConfirming(false)},t('cancel')),
        h(Button,{variant:'primary',onClick:()=>{setConfirming(false);void apply(true)}},t('confirm')))))
}

/** 在通用设置里注册这一行，排在「允许安装和创建插件」之后。 */
export function registerExecHostRow(ctx) {
  ctx.effect(()=>ctx.locale.register(NS,messages))
  ctx.inject(['remote.tokenworksExecHost'],scope=>{
    const model=createExecHostModel(scope.remote.tokenworksExecHost)
    scope.effect(()=>scope.slots.inject('settings.general.item',()=>scope.slots.register({
      name:'settings.general.item',id:'tokenworks-exec-host',order:17,locale:NS,
      inject:()=>({useExecHost:model.useExecHost,setEnabled:model.setEnabled,refresh:model.refresh}),
    },ExecHostRow)))
    void model.refresh()
  })
}