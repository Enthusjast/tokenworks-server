import {test} from 'node:test'
import {primitiveSource} from './primitive-source.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

test('rapid notification choices retain both writes and keep each pending switch disabled',async()=>{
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
    const built=await build({entryPoints:[join(root,'edition/plugins/dsh-desktop-pet/src/notification-settings.js')],bundle:true,write:false,format:'cjs',platform:'browser',jsx:'automatic',
      alias:{'@deepseek-ai/dsh-client-ui-primitives':primitiveSource('Switch')},external:['react','react/*'],loader:{'.module.css':'empty'}})
    const module={exports:{}}
    vm.runInNewContext(built.outputFiles[0].text,{module,exports:module.exports,require})
    const pending=[],writes=[]
    const fixture=value=>{
      const snapshot={status:'ready',writable:true,value},listeners=new Set()
      return {getSnapshot:()=>snapshot,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
        set(key,next){writes.push({key,next});const task=Promise.withResolvers();pending.push(task);return task.promise},
        mutate(ops){writes.push(...ops);const task=Promise.withResolvers();pending.push(task);return task.promise}}
    }
    const scope=fixture({enabled:true,sound:false}),pluginScope=fixture({events:{}})
    const native={desktop:true,pluginProtocol:1,sources:[{id:'studio',label:'Studio',enabled:true,events:[{id:'first',label:'First',enabled:true},{id:'second',label:'Second',enabled:true}]}]}
    const status={getSnapshot:()=>native,subscribe:()=>()=>{}}
    await React.act(async()=>view.render(React.createElement(module.exports.NotificationSettings,{scope,pluginScope,status,t:key=>key})))
    const button=label=>document.querySelector(`button[aria-label="${label}"]`)
    await React.act(async()=>{button('First').click();button('Second').click()})
    assert.equal(button('First').disabled,true);assert.equal(button('Second').disabled,true)
    assert.deepEqual(JSON.parse(JSON.stringify(writes)),[{op:'set',path:['events','studio/first'],value:false},{op:'set',path:['events','studio/second'],value:false}])
    await React.act(async()=>pending[0].resolve(true))
    assert.equal(button('First').disabled,false);assert.equal(button('Second').disabled,true)
    assert.equal(document.querySelector('[role="alert"]'),null,'Accepted writes need not be present in a superseded snapshot')
    await React.act(async()=>pending[1].resolve(true))
    assert.equal(button('Second').disabled,false)
    await React.act(async()=>{button('notification_enabled').click();button('notification_sound').click()})
    await React.act(async()=>pending[2].resolve(true))
    assert.equal(button('notification_sound').disabled,true)
    assert.equal(document.querySelector('[role="alert"]'),null)
    await React.act(async()=>pending[3].resolve(false))
    assert.equal(document.querySelector('[role="alert"]').textContent,'saveFailed')
  }finally{await React.act(async()=>view.unmount());dom.window.close();Object.assign(globalThis,previous)}
})
