import {test} from 'node:test'
import {primitiveSource} from './primitive-source.mjs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {resolve,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

// The settings page shows the current character; "Change character" opens the picker, which
// previews actions through the service and saves only on "Use this character".
test('the character picker previews through the service and saves only on confirm',async()=>{
  assert.ok(process.env.TOKENWORKS_UPSTREAM_ROOT,'Provide the official source root')
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..')
  const require=createRequire(join(root,'package.json'))
  const upstream=createRequire(join(process.env.TOKENWORKS_UPSTREAM_ROOT,'package.json'))
  const {JSDOM}=upstream('jsdom'),React=require('react'),{build}=require('esbuild')
  const dom=new JSDOM('<div id="root"></div>',{pretendToBeVisual:true})
  // JSDOM has no layout or media queries: a wide window, and a modal that only marks itself open.
  dom.window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}})
  dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')}
  dom.window.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')}
  const previous={window:globalThis.window,document:globalThis.document,matchMedia:globalThis.matchMedia,IS_REACT_ACT_ENVIRONMENT:globalThis.IS_REACT_ACT_ENVIRONMENT}
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,matchMedia:dom.window.matchMedia,IS_REACT_ACT_ENVIRONMENT:true})
  const {createRoot}=require('react-dom/client'),view=createRoot(document.getElementById('root'))
  try{
    const source=join(root,'edition/plugins/dsh-desktop-pet/src/client.js')
    const built=await build({stdin:{contents:readFileSync(source,'utf8'),resolveDir:dirname(source)},bundle:true,write:false,format:'cjs',platform:'browser',jsx:'automatic',external:['react','react/*'],loader:{'.module.css':'empty'},
      plugins:[{name:'official-controls',setup(build){
        build.onResolve({filter:/^@deepseek-ai\/dsh-client-ui-primitives$/},()=>({path:'controls',namespace:'test'}))
        build.onLoad({filter:/.*/,namespace:'test'},()=>({contents:['Button','Switch','Tag'].map(name=>`export {${name}} from ${JSON.stringify(primitiveSource(name))}`).join('\n'),resolveDir:root}))
      }}]})
    const module={exports:{}}
    // The picker reads the page globals (media queries, the document) as a browser client would.
    vm.runInNewContext(built.outputFiles[0].text,{module,exports:module.exports,require,window:dom.window,document:dom.window.document,matchMedia:dom.window.matchMedia})
    const writes=[],listeners=new Set()
    let snapshot={status:'ready',writable:true,value:{enabled:true,size:100,skin:'fish'}}
    const scope={getSnapshot:()=>snapshot,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      async set(key,value){writes.push({key,value});snapshot={...snapshot,value:{...snapshot.value,[key]:value}};for(const listener of listeners)listener();return true}}
    const preview={src:'data:image/png;base64,AA==',crop:null}
    const skin=(id,name,extra={})=>({id,name:{'zh-CN':name},preview,license:'MIT',states:{idle:['idle'],working:['think']},actions:['idle','think','busy','wave'],...extra})
    const previews=[]
    const service={
      catalog:async()=>({supported:true,skins:[skin('fish','大肥鱼',{author:'A'}),skin('nico','Nico')]}),
      previewAction:(...args)=>{previews.push(args);return new Promise(()=>{})},
    }
    await React.act(async()=>view.render(React.createElement(module.exports.PetSettings,{scope,service,t:key=>key==='locale'?'zh-CN':key})))
    const text=()=>document.body.textContent
    assert.match(text(),/current · 大肥鱼/,'The page shows the character in use')
    const button=label=>[...document.querySelectorAll('button')].find(item=>item.textContent===label)
    await React.act(async()=>button('change').click())
    const dialog=document.querySelector('dialog.eduwork-pet-picker')
    assert.ok(dialog?.hasAttribute('open'),'The picker opens as a modal dialog')
    assert.match(dialog.querySelector('style').textContent,/\.eduwork-pet-picker/,'The picker carries its own styles')
    assert.deepEqual(previews,[['fish','idle']],'The preview asks for (skinId, action) positionally')
    assert.equal(button('use').disabled,true,'The character in use cannot be saved again')
    // Choosing another character previews it; nothing is saved until confirmed.
    await React.act(async()=>dialog.querySelector('[data-skin-id="nico"]').click())
    assert.deepEqual(previews.at(-1),['nico','idle'])
    assert.deepEqual(writes,[])
    assert.ok(button('busy')&&button('wave'),'Action names without a translation still show')
    await React.act(async()=>button('wave').click())
    assert.deepEqual(previews.at(-1),['nico','wave'])
    await React.act(async()=>button('use').click())
    assert.deepEqual(writes,[{key:'skin',value:'nico'}])
    assert.ok(document.querySelector('dialog.eduwork-pet-picker'),'The picker stays open after saving')
    assert.equal(document.querySelector('[role="alert"]'),null)
    // Escape closes only the picker and does not reach the settings panel behind it.
    let reached=false
    const outer=event=>{reached=event.key==='Escape'}
    document.addEventListener('keydown',outer)
    await React.act(async()=>document.querySelector('dialog.eduwork-pet-picker').dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
    document.removeEventListener('keydown',outer)
    assert.equal(reached,false)
    assert.equal(document.querySelector('dialog.eduwork-pet-picker'),null)
    assert.match(text(),/current · Nico/)
  }finally{await React.act(async()=>view.unmount());dom.window.close();Object.assign(globalThis,previous)}
})
