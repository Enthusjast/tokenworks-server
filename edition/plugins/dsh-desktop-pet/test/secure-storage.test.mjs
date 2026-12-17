import {test} from 'node:test'
import assert from 'node:assert/strict'
import {startPetBridge} from '../lib/electron/bridge.mjs'
import {createSecureStorage,validateSecureData} from '../lib/electron/secure-storage.mjs'

// A stand-in for Electron safeStorage: reversible, and observable.
function fakeSafeStorage({available=true,backend}={}){
  return {
    isEncryptionAvailable:()=>available,
    ...(backend?{getSelectedStorageBackend:()=>backend}:{}),
    encryptString:text=>Buffer.from('sealed:'+text),
    decryptString:buffer=>{const text=buffer.toString();if(!text.startsWith('sealed:'))throw Error('bad');return text.slice(7)},
  }
}

test('secure storage round-trips bytes through safeStorage',()=>{
  const storage=createSecureStorage({safeStorage:fakeSafeStorage(),platform:'darwin'})
  assert.deepEqual(storage.status(),{available:true,backend:'system'})
  const secret=Buffer.from([1,2,3,250])
  const sealed=storage.encrypt({data:secret})
  const opened=storage.decrypt(validateSecureData({data:sealed.data}))
  assert.deepEqual(Buffer.from(opened.data,'base64'),secret)
})

test('plaintext Linux fallback and missing keyrings count as unavailable',()=>{
  for(const options of [{available:false},{backend:'basic_text'},{backend:'unknown'}]){
    const storage=createSecureStorage({safeStorage:fakeSafeStorage(options),platform:'linux'})
    assert.equal(storage.status().available,false)
    assert.throws(()=>storage.encrypt({data:Buffer.from([1])}),/unavailable/)
    assert.throws(()=>storage.decrypt({data:Buffer.from([1])}),/unavailable/)
  }
  assert.equal(createSecureStorage({safeStorage:fakeSafeStorage({backend:'gnome_libsecret'}),platform:'linux'}).status().available,true)
})

test('secure storage requests accept only one bounded base64 field',()=>{
  for(const body of [null,[],{},{data:''},{data:'not base64!'},{data:'AA=='+'A'},{data:'AAAA',extra:1},{data:Buffer.alloc(5000).toString('base64')}]){
    assert.throws(()=>validateSecureData(body))
  }
  assert.deepEqual(validateSecureData({data:'AQID'}).data,Buffer.from([1,2,3]))
})

test('the private bridge serves secure storage only to the bearer holder',async t=>{
  const bridge=await startPetBridge({pet:()=>({}),attention:()=>{},secureStorage:createSecureStorage({safeStorage:fakeSafeStorage(),platform:'darwin'}),log:()=>{}})
  t.after(()=>bridge.close())
  const headers={authorization:'Bearer '+bridge.token,'content-type':'application/json'}
  const post=(path,body,extra={})=>fetch(bridge.baseURL+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)})
  assert.equal((await post('/v1/secure-storage/status',{},{authorization:'Bearer '+'0'.repeat(64)})).status,403)
  assert.equal((await post('/v1/secure-storage/status',{},{origin:'https://example.com'})).status,403)
  assert.deepEqual(await (await post('/v1/secure-storage/status',{})).json(),{available:true,backend:'system'})
  const sealed=await (await post('/v1/secure-storage/encrypt',{data:'AQID'})).json()
  const opened=await (await post('/v1/secure-storage/decrypt',{data:sealed.data})).json()
  assert.equal(opened.data,'AQID')
  assert.equal((await post('/v1/secure-storage/encrypt',{data:'AQID',more:1})).status,400)
})

test('without secure storage the routes do not exist',async t=>{
  const bridge=await startPetBridge({pet:()=>({}),attention:()=>{},log:()=>{}})
  t.after(()=>bridge.close())
  const response=await fetch(bridge.baseURL+'/v1/secure-storage/status',{method:'POST',headers:{authorization:'Bearer '+bridge.token,'content-type':'application/json'},body:'{}'})
  assert.equal(response.status,404)
})
