// Mail, pet, activity, plugin and WeChat artwork adapted from EduWork
// 1d375d8834a91dca6d954d954cd0ba9850eaf5b5, scripts/{settings-navigation-icons,native-settings-navigation}.mjs.
// MulanPSL-2.0; see THIRD_PARTY_NOTICES.md. Navigation uses the official icon slot.
import {createElement as h} from 'react'
import {
  IconSkillOutlineMedium, IconShieldOutlineMedium, IconFolderOpenOutlineMedium,
  IconInspectOutlineMedium, IconInfoOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives'

const stroke={fill:'none',stroke:'currentColor',strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true,focusable:false}
const paths={
  'activity-insights':'M4 20V11h4v9M10 20V4h4v16M16 20v-6h4v6',
  plugins:'M4 4h6a2 2 0 1 1 4 0h6v6a2 2 0 1 0 0 4v6h-6a2 2 0 1 1-4 0H4v-6a2 2 0 1 0 0-4Z',
  // 「远程控制」（tokenworks-remote）：一部手机。
  'tokenworks-remote':'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM11 18h2',
  wechat:'M14 15a5 5 0 0 1-5 1l-4 2 1-4a6 6 0 1 1 12-4M17 12a5 5 0 0 1 4 7l1 3-3-1a5 5 0 1 1-2-9Z',
}
// 「微信控制」（tokenworks-wechat）用微信的图标。
paths['tokenworks-wechat']=paths.wechat
function Mail({size}) {
  return h('svg',{...stroke,width:size,height:size,viewBox:'0 0 16 16',strokeWidth:1.3},
    h('rect',{x:1.5,y:3,width:13,height:10,rx:1.5}),h('path',{d:'m2 4 6 4.5L14 4'}))
}
function Pet({size}) {
  return h('svg',{...stroke,width:size,height:size,viewBox:'0 0 16 16',strokeWidth:1.3},
    h('ellipse',{cx:3,cy:6,rx:1.3,ry:1.7,transform:'rotate(-20 3 6)'}),
    h('ellipse',{cx:6.3,cy:3.8,rx:1.3,ry:1.7}),h('ellipse',{cx:9.7,cy:3.8,rx:1.3,ry:1.7}),
    h('ellipse',{cx:13,cy:6,rx:1.3,ry:1.7,transform:'rotate(20 13 6)'}),
    h('path',{d:'M8 8c-1.5 0-1.9 1.3-3.2 2.3-1.1.9-1.4 2.2-.6 3 .9.9 2.5 0 3.8 0s2.9.9 3.8 0c.8-.8.5-2.1-.6-3C9.9 9.3 9.5 8 8 8Z'}))
}
export function registerSettingsNavigationIcons(ctx) {
  const icons={
    'mail-assistant':Mail,'desktop-pet':Pet,
    'tokenworks-skills':IconSkillOutlineMedium,'tokenworks-configuration':IconShieldOutlineMedium,
    'tokenworks-import':IconFolderOpenOutlineMedium,'tokenworks-diagnostics':IconInspectOutlineMedium,
    'tokenworks-about':IconInfoOutlineMedium,
  }
  for(const [id,d] of Object.entries(paths)) icons[id]=({size})=>h('svg',{
    ...stroke,width:size,height:size,viewBox:'0 0 24 24',strokeWidth:1.7,
  },h('path',{d}))
  for(const [id,Icon] of Object.entries(icons)) ctx.slots.inject('settings.section.icon',()=>
    ctx.slots.register({name:'settings.section.icon',id},Icon))
}
