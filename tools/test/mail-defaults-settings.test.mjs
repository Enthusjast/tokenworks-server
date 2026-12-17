// 学校版「设置 → 邮件助手」页的新邮件提醒开关：读信关着时不能打开，打开时写 dsh-mail 的 notifyEnabled。
// 官方控件换成最小替身，只验证本页的接线，不验证官方控件的样子。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const require=createRequire(join(root,'package.json'))
const React=require('react'),{build}=require('esbuild')

const STUB=`
import {createElement as h} from 'react'
export const Button=({children,onClick,disabled})=>h('button',{onClick,disabled},children)
export const Input=props=>h('input',props)
export const Switch=({checked,label,disabled,onChange})=>h('input',{type:'checkbox','aria-label':label,checked,disabled,onChange:event=>onChange(event.currentTarget.checked)})
export const DisclosureRow=({title,children})=>h('div',null,title,children)
export const SettingsSecretField=({label})=>h('div',null,label)
export const IconQuestionOutlineRegular=()=>null
`

async function page(value,run) {
  assert.ok(process.env.TOKENWORKS_UPSTREAM_ROOT,'Provide the official source root')
  const upstream=createRequire(join(process.env.TOKENWORKS_UPSTREAM_ROOT,'package.json'))
  const {JSDOM}=upstream('jsdom'),dom=new JSDOM('<html lang="zh-CN"><head></head><body><div id="root"></div></body></html>',{url:'http://localhost'})
  const previous={window:globalThis.window,document:globalThis.document,IS_REACT_ACT_ENVIRONMENT:globalThis.IS_REACT_ACT_ENVIRONMENT}
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true})
  const {createRoot}=require('react-dom/client')
  const view=createRoot(document.getElementById('root'))
  try {
    const built=await build({entryPoints:[join(root,'edition/plugins/tokenworks-mail-guard/src/client.ts')],bundle:true,write:false,format:'cjs',platform:'browser',
      external:['react','react/*','react-dom','react-dom/*'],plugins:[{name:'primitives',setup(b){
        b.onResolve({filter:/^@deepseek-ai\/dsh-client-ui-primitives$/},()=>({path:'stub',namespace:'stub'}))
        b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:STUB,loader:'js',resolveDir:root}))}}]})
    const mod={exports:{}}
    vm.runInNewContext(built.outputFiles[0].text,{module:mod,exports:mod.exports,require,window,document,navigator:window.navigator,localStorage:window.localStorage,console})
    window.localStorage.setItem('tokenworks-mail-read-default-v1','1')
    const writes=[],listeners=new Set()
    let snapshot={status:'ready',writable:true,revision:1,value:{email:'someone@mail.ustc.edu.cn',imapHost:'mail.ustc.edu.cn',smtpHost:'mail.ustc.edu.cn',sendEnabled:false,notifyEnabled:false,...value}}
    const form={getSnapshot:()=>snapshot,subscribe:fn=>(listeners.add(fn),()=>listeners.delete(fn)),
      async mutate(ops,revision){writes.push({ops,revision});const next={...snapshot.value};for(const op of ops)next[op.path[0]]=op.value;snapshot={...snapshot,revision:revision+1,value:next};listeners.forEach(fn=>fn());return true}}
    const credentials={describe:async()=>({ok:true,value:{DSH_MAIL_ASSISTANT_PASSWORD:{configured:true}}})}
    await React.act(async()=>view.render(React.createElement(mod.exports.MailPage,{form,credentials})))
    const notify=()=>document.querySelector('input[aria-label="新邮件提醒"]')
    await run({notify,writes,text:()=>document.body.textContent,click:node=>React.act(async()=>node.click())})
  } finally {
    await React.act(async()=>view.unmount())
    Object.assign(globalThis,previous)
  }
}

test('new-mail reminder switch stays off and locked while reading is off', async()=>{
  await page({readEnabled:false},async({notify,text})=>{
    assert.ok(notify(),'reminder switch is rendered')
    assert.equal(notify().checked,false)
    assert.equal(notify().disabled,true)
    assert.match(text(),/需要先允许 Agent 读取邮件/)
  })
})

test('new-mail reminder switch writes notifyEnabled once reading is on', async()=>{
  await page({readEnabled:true},async({notify,writes,click})=>{
    assert.equal(notify().disabled,false)
    await click(notify())
    assert.deepEqual(JSON.parse(JSON.stringify(writes.at(-1).ops)),[{op:'set',path:['notifyEnabled'],value:true}])
    assert.equal(notify().checked,true)
  })
})

test('a reminder left on can still be turned off after reading is switched off', async()=>{
  await page({readEnabled:false,notifyEnabled:true},async({notify,writes,click})=>{
    assert.equal(notify().disabled,false)
    await click(notify())
    assert.deepEqual(JSON.parse(JSON.stringify(writes.at(-1).ops)),[{op:'set',path:['notifyEnabled'],value:false}])
  })
})
