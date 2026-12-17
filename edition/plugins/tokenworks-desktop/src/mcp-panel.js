// 侧栏「MCP」入口：先占位，页面只说明它是什么、即将推出。
// 侧栏顺序：插件（官方 0）→ 技能（3，dsh-skill-manager）→ MCP（6）→ 自动化任务（官方 10）。
import {createElement as h} from 'react'
import {IconApiOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'

export const MCP_PANEL_ID='tokenworks-mcp'
export const MCP_PANEL_ORDER=6
const NS='tokenworks.mcp'
const messages={
  zh:{nav:'MCP',soon:'即将推出',
    intro:'MCP（Model Context Protocol，模型上下文协议）是连接 AI 与外部工具、数据的通用接口。接上 MCP 服务后，智能体可以在对话里直接查询和操作这些系统，比如学校的业务系统、数据库或常用的在线服务。',
    plan:'词元工坊会先接入经过学校审核的 MCP 服务，在这里统一查看和开关。上线后会在更新说明里告诉你。'},
  en:{nav:'MCP',soon:'Coming soon',
    intro:'MCP (Model Context Protocol) is a common way to connect AI to outside tools and data. With an MCP service connected, the agent can look things up and act in those systems right from the conversation, such as school systems, databases or everyday online services.',
    plan:'TokenWorks will start with MCP services reviewed by the university, listed and switched on here. The release notes will say when it is ready.'},
}
const text={margin:'8px 0 0',fontSize:14,lineHeight:'22px',color:'var(--dsw-alias-label-secondary)'}

export function McpPage({t}) {
  return h('div',{'data-tokenworks-mcp':true,style:{height:'100%',overflowY:'auto',padding:24,boxSizing:'border-box'}},
    h('div',{style:{maxWidth:920,margin:'0 auto'}},
      h('div',{style:{display:'flex',alignItems:'center',gap:12,margin:'0 0 16px'}},
        h('h1',{style:{margin:0,fontSize:20,lineHeight:'28px'}},t('nav')),
        h('span',{style:{fontSize:12,lineHeight:'20px',padding:'0 8px',borderRadius:10,color:'var(--dsw-alias-label-secondary)',border:'.5px solid var(--dsw-alias-border-l2)'}},t('soon'))),
      h('p',{style:text},t('intro')),
      h('p',{style:text},t('plan'))))
}

function McpIcon({size}) { return h(IconApiOutlineRegular,{size}) }

/** 注册侧栏入口和主区页面。 */
export function registerMcpPanel(ctx) {
  ctx.effect(()=>ctx.locale.register(NS,messages))
  const t=ctx.locale.bind(NS)
  ctx.effect(()=>ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:MCP_PANEL_ID,locale:NS,inject:()=>({})},McpPage)))
  ctx.effect(()=>ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({
    name:'sidebar.panellist',id:MCP_PANEL_ID,order:MCP_PANEL_ORDER,locale:NS,label:()=>t('nav'),
  },McpIcon)))
}
