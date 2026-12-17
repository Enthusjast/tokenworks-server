import test from 'node:test'
import assert from 'node:assert/strict'
import {configurationPicker} from '../lib/electron/configuration-picker.mjs'
import {startPetBridge} from '../lib/electron/bridge.mjs'

test('native picker belongs to the main window and serializes concurrent requests',async()=>{
  let requests=0,focused=0
  const selected=Promise.withResolvers(),window={isDestroyed:()=>false}
  const picker=configurationPicker({getWindow:()=>window,locale:()=> 'zh-CN',focus:()=>focused++,dialog:{showOpenDialog:(owner,options)=>{
    requests++;assert.equal(owner,window);assert.deepEqual(options.properties,['openFile']);return selected.promise
  }}})
  const first=picker.pick(),second=picker.pick()
  assert.equal(requests,1);assert.equal(focused,1)
  selected.resolve({canceled:false,filePaths:['C:\\synthetic\\signed.json']})
  assert.deepEqual(await first,{path:'C:\\synthetic\\signed.json'});assert.deepEqual(await second,await first)
})

test('cancel and a closed picker return no selected path',async()=>{
  const selected=Promise.withResolvers(),picker=configurationPicker({getWindow:()=>({isDestroyed:()=>false}),locale:()=> 'en',focus:()=>{},
    dialog:{showOpenDialog:()=>selected.promise}})
  const pending=picker.pick();picker.close()
  selected.resolve({canceled:false,filePaths:['C:\\synthetic\\signed.json']})
  assert.deepEqual(await pending,{path:null})
  await assert.rejects(picker.pick(),/closed/)
  const cancelled=configurationPicker({getWindow:()=>({isDestroyed:()=>false}),locale:()=> 'en',focus:()=>{},
    dialog:{showOpenDialog:async()=>({canceled:true,filePaths:[]})}})
  assert.deepEqual(await cancelled.pick(),{path:null})
})

test('file selection is a private fixed operation, not a browser-supplied file path',async t=>{
  let calls=0
  const bridge=await startPetBridge({pet:()=>{},attention:()=>{},configuration:async()=>{calls++;return{path:null}},log:()=>{}})
  t.after(()=>bridge.close())
  const url=bridge.baseURL+'/v1/configuration/pick',headers={authorization:'Bearer '+bridge.token,'content-type':'application/json'}
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,origin:'http://localhost'},body:'{}'})).status,403)
  assert.equal((await fetch(url,{method:'POST',headers,body:'{"path":"C:\\\\secret.json"}'})).status,400)
  assert.equal(calls,0)
  const result=await fetch(url,{method:'POST',headers,body:'{}'})
  assert.equal(result.status,200);assert.deepEqual(await result.json(),{path:null});assert.equal(calls,1)
})
