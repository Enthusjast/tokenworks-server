import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire,registerHooks} from 'node:module'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {directoryPicker} from '../lib/electron/configuration-picker.mjs'
import {startPetBridge} from '../lib/electron/bridge.mjs'

test('native folder picker belongs to the main window, opens directories only and serializes requests',async()=>{
  let requests=0,focused=0
  const selected=Promise.withResolvers(),window={isDestroyed:()=>false}
  const picker=directoryPicker({getWindow:()=>window,locale:()=> 'zh-CN',focus:()=>focused++,dialog:{showOpenDialog:(owner,options)=>{
    requests++;assert.equal(owner,window);assert.ok(options.properties.includes('openDirectory'));assert.ok(!options.properties.includes('openFile'))
    return selected.promise
  }}})
  const first=picker.pick(),second=picker.pick()
  assert.equal(requests,1);assert.equal(focused,1)
  selected.resolve({canceled:false,filePaths:['C:\\synthetic\\old-data']})
  assert.deepEqual(await first,{path:'C:\\synthetic\\old-data'});assert.deepEqual(await second,await first)
  const cancelled=directoryPicker({getWindow:()=>window,locale:()=> 'en',focus:()=>{},dialog:{showOpenDialog:async()=>({canceled:true,filePaths:[]})}})
  assert.deepEqual(await cancelled.pick(),{path:null})
  cancelled.close();await assert.rejects(cancelled.pick(),/closed/)
})

test('folder selection is a private fixed operation, not a browser-supplied path',async t=>{
  let calls=0
  const bridge=await startPetBridge({pet:()=>{},attention:()=>{},configuration:async()=>({path:null}),directory:async()=>{calls++;return{path:'/synthetic/old'}},log:()=>{}})
  t.after(()=>bridge.close())
  const url=bridge.baseURL+'/v1/directory/pick',headers={authorization:'Bearer '+bridge.token,'content-type':'application/json'}
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,origin:'http://localhost'},body:'{}'})).status,403)
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,authorization:'Bearer '+'0'.repeat(64)},body:'{}'})).status,403)
  assert.equal((await fetch(url,{method:'POST',headers,body:'{"path":"/etc"}'})).status,400)
  assert.equal((await fetch(url,{method:'GET',headers})).status,405)
  assert.equal(calls,0)
  const result=await fetch(url,{method:'POST',headers,body:'{}'})
  assert.equal(result.status,200);assert.deepEqual(await result.json(),{path:'/synthetic/old'});assert.equal(calls,1)
  const without=await startPetBridge({pet:()=>{},attention:()=>{},configuration:async()=>({path:null}),log:()=>{}})
  t.after(()=>without.close())
  assert.equal((await fetch(without.baseURL+'/v1/directory/pick',{method:'POST',headers:{...headers,authorization:'Bearer '+without.token},body:'{}'})).status,404)
})

const runtime=process.env.EDUWORK_TEST_RUNTIME
test('desktop services pickDirectory returns the shell-picked folder or null, and fails closed',{skip:!runtime},async t=>{
  const hook=registerHooks({resolve(name,context,next){return next(name,name.startsWith('@deepseek-ai/')||name==='zod'?{...context,parentURL:pathToFileURL(join(runtime,'package.json')).href}:context)}})
  const {default:Desktop}=await import('../lib/desktop-services.js')
  hook.deregister()
  let answer={path:'/synthetic/old'}
  const bridge=await startPetBridge({pet:()=>{},attention:()=>{},configuration:async()=>({path:null}),directory:async()=>answer,log:()=>{}})
  t.after(()=>bridge.close())
  const services={bridge:{baseURL:bridge.baseURL,token:bridge.token}}
  const pick=()=>Desktop.prototype.pickDirectory.call(services)
  assert.equal(Desktop.prototype.canPickDirectory.call(services),true)
  assert.equal(await pick(),'/synthetic/old')
  answer={path:null};assert.equal(await pick(),null)
  answer={path:'/x',extra:1};await assert.rejects(pick(),{code:'NATIVE_DIRECTORY_PICKER'})
  services.bridge={...services.bridge,token:'0'.repeat(64)};await assert.rejects(pick(),{code:'NATIVE_DIRECTORY_PICKER'})
  const none={bridge:{}}
  assert.equal(Desktop.prototype.canPickDirectory.call(none),false)
  await assert.rejects(Desktop.prototype.pickDirectory.call(none),{code:'NATIVE_DIRECTORY_PICKER'})
})
