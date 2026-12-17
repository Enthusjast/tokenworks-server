import {test} from 'node:test'
import {primitiveSource} from './primitive-source.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {resolve,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

test('size steps save one change at a time and the buttons wait for the pending save',async()=>{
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
    const source=join(root,'edition/plugins/dsh-desktop-pet/src/client.js')
    const built=await build({stdin:{contents:readFileSync(source,'utf8'),resolveDir:dirname(source)},bundle:true,write:false,format:'cjs',platform:'browser',jsx:'automatic',external:['react','react/*'],loader:{'.module.css':'empty'},
      plugins:[{name:'official-controls',setup(build){
        build.onResolve({filter:/^@deepseek-ai\/dsh-client-ui-primitives$/},()=>({path:'controls',namespace:'test'}))
        build.onLoad({filter:/.*/,namespace:'test'},()=>({contents:['Button','Switch','Tag'].map(name=>`export {${name}} from ${JSON.stringify(primitiveSource(name))}`).join('\n'),resolveDir:root}))
      }}]})
    const module={exports:{}}
    vm.runInNewContext(built.outputFiles[0].text,{module,exports:module.exports,require})
    const pending=[],writes=[],listeners=new Set()
    let snapshot={status:'ready',writable:true,value:{enabled:true,size:100}}
    const scope={getSnapshot:()=>snapshot,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      set(key,value){writes.push({key,value});const task=Promise.withResolvers();pending.push({task,key,value});return task.promise}}
    const settle=async index=>React.act(async()=>{
      const {task,key,value}=pending[index]
      snapshot={...snapshot,value:{...snapshot.value,[key]:value}}
      for(const listener of listeners)listener()
      task.resolve(true)
    })
    const service={catalog:async()=>({supported:true,skins:[]})}
    await React.act(async()=>view.render(React.createElement(module.exports.PetSettings,{scope,service,t:key=>key})))
    const button=name=>document.querySelector(`button[aria-label="${name}"]`)
    assert.equal(document.querySelector('input[type="range"]'),null,'No native slider')
    await React.act(async()=>button('sizeUp').click())
    assert.deepEqual(writes,[{key:'size',value:120-10}])
    assert.equal(button('sizeUp').disabled,true,'Buttons wait while a size save is pending')
    assert.equal(button('sizeDown').disabled,true)
    assert.match(document.querySelector('[aria-live="polite"]').textContent,/110%/,'The choice shows at once')
    await settle(0)
    assert.equal(snapshot.value.size,110)
    assert.equal(button('sizeDown').disabled,false)
    await React.act(async()=>button('sizeDown').click())
    assert.deepEqual(writes,[{key:'size',value:110},{key:'size',value:100}])
    await settle(1)
    assert.equal(snapshot.value.size,100)
    assert.match(document.querySelector('[aria-live="polite"]').textContent,/100%/)
    assert.equal(document.querySelector('[role="alert"]'),null)
  }finally{await React.act(async()=>view.unmount());dom.window.close();Object.assign(globalThis,previous)}
})
