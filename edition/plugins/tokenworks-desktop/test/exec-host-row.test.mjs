import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {resolve,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

// typert remote 方法返回 RemoteResult 信封 {ok,value}，状态在 value 里。设置行必须解包：
// 直接把信封当状态会让 present 恒为 undefined，GUI 锁死「此版本未包含」、开关置灰。这里在 jsdom 里渲染真实组件验证。
async function withRow(run){
  assert.ok(process.env.TOKENWORKS_UPSTREAM_ROOT,'Provide the official source root')
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..')
  const require=createRequire(join(root,'package.json'))
  const upstream=createRequire(join(process.env.TOKENWORKS_UPSTREAM_ROOT,'package.json'))
  const {JSDOM}=upstream('jsdom'),React=require('react'),{build}=require('esbuild')
  const dom=new JSDOM('<div id="root"></div>')
  const previous={window:globalThis.window,document:globalThis.document,IS_REACT_ACT_ENVIRONMENT:globalThis.IS_REACT_ACT_ENVIRONMENT}
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true})
  const {createRoot}=require('react-dom/client'),view=createRoot(document.getElementById('root'))
  try{
    const source=join(root,'edition/plugins/tokenworks-desktop/src/exec-host-row.js')
    const built=await build({stdin:{contents:readFileSync(source,'utf8'),resolveDir:dirname(source)},bundle:true,write:false,format:'cjs',platform:'browser',external:['react','react/*'],
      plugins:[{name:'stub-primitives',setup(build){
        build.onResolve({filter:/^@deepseek-ai\/dsh-client-ui-primitives$/},()=>({path:'primitives',namespace:'stub'}))
        build.onLoad({filter:/.*/,namespace:'stub'},()=>({loader:'js',resolveDir:root,contents:`
          import {createElement as h} from 'react'
          export const Switch=({label,checked,disabled,onChange})=>h('button',{'aria-label':label,role:'switch','aria-checked':checked,disabled,onClick:()=>onChange(!checked)})
          export const Modal=({open,title,children})=>open?h('div',{role:'dialog','aria-label':title},children):null
          export const Button=({onClick,children})=>h('button',{onClick},children)
        `}))
      }}]})
    const module={exports:{}}
    vm.runInNewContext(built.outputFiles[0].text,{module,exports:module.exports,require})
    const {createExecHostModel,ExecHostRow}=module.exports

    const settle=()=>React.act(async()=>{await new Promise(resolve=>setImmediate(resolve))})
    const mount=async model=>{
      await React.act(async()=>view.render(React.createElement(ExecHostRow,{t:key=>key,...model})))
      await settle()
    }
    await run({React,createExecHostModel,mount,settle})
  }finally{await React.act(async()=>view.unmount());dom.window.close();Object.assign(globalThis,previous)}
}

test('the row unwraps the RemoteResult envelope so a present host shows off and the switch is usable',async()=>{
  await withRow(async({React,createExecHostModel,mount,settle})=>{
    let enabled=false
    const remote={
      status:async()=>{return {ok:true,value:{present:true,enabled,managed:true}}},
      setEnabled:async next=>{enabled=next;return {ok:true,value:{ok:true,enabled:next}}},
    }
    const model=createExecHostModel(remote)
    await mount(model)
    const section=document.querySelector('[data-tokenworks-exec-host]')
    const description=()=>section.querySelector('p').textContent
    const toggle=()=>section.querySelector('button[aria-label="title"]')
    assert.equal(description(),'off','The unwrapped present:true reading shows off, not absent')
    assert.equal(toggle().disabled,false,'The switch is usable once the envelope is unwrapped')

    await React.act(async()=>toggle().click())
    assert.ok(section.querySelector('[role="dialog"]'),'Turning on opens the confirmation dialog first')
    assert.equal(enabled,false,'Nothing is enabled before the user confirms')
    const confirm=[...section.querySelectorAll('[role="dialog"] button')].find(button=>button.textContent==='confirm')
    await React.act(async()=>confirm.click())
    await settle()
    assert.equal(enabled,true,'Confirming enables the bundle')
    assert.equal(description(),'on','The row reflects the enabled state')
    await React.act(async()=>toggle().click())
    await settle()
    assert.equal(enabled,false)
    assert.equal(description(),'off')
  })
})

test('a failed status envelope disables the switch without latching absent',async()=>{
  await withRow(async({createExecHostModel,mount})=>{
    await mount(createExecHostModel({status:async()=>({ok:false})}))
    assert.equal(document.querySelector('p').textContent,'unmanaged')
    assert.equal(document.querySelector('button[role=switch]').disabled,true)
  })
})

test('an absent bundle stays disabled even when an older status arrives late',async()=>{
  await withRow(async({React,createExecHostModel,mount})=>{
    const old=Promise.withResolvers()
    let reads=0
    const model=createExecHostModel({status:async()=>++reads===1?old.promise:
      {ok:true,value:{present:false,enabled:false,managed:true}}})
    const first=model.refresh()
    await mount(model)
    const toggle=document.querySelector('button[role=switch]')
    assert.equal(toggle.disabled,true)
    await React.act(async()=>{
      old.resolve({ok:true,value:{present:true,enabled:true,managed:true}})
      await first
    })
    assert.equal(document.querySelector('p').textContent,'absent')
    assert.equal(toggle.disabled,true)
    assert.equal(toggle.getAttribute('aria-checked'),'false')
  })
})

test('a mismatched readback clears pending and lets the user retry',async()=>{
  await withRow(async({React,createExecHostModel,mount})=>{
    const model=createExecHostModel({
      status:async()=>({ok:true,value:{present:true,managed:true,enabled:true}}),
      setEnabled:async()=>({ok:true,value:{ok:true,enabled:false}}),
    })
    await mount(model)
    const toggle=document.querySelector('button[role=switch]')
    await React.act(async()=>toggle.click())
    assert.equal(toggle.disabled,false)
    assert.equal(toggle.getAttribute('aria-checked'),'true')
    assert.equal(document.querySelector('[role=alert]').textContent,'failed')
  })
})
