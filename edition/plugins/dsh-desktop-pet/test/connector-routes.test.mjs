import {test} from 'node:test'
import assert from 'node:assert/strict'
import {startPetBridge} from '../lib/electron/bridge.mjs'

const headers=token=>({authorization:'Bearer '+token,'content-type':'application/json'})
const bridgeOptions=connector=>({pet:()=>{},attention:()=>{},log:()=>{},...(connector?{connector}:{})})

test('connector routes answer only when the desktop shell provides a connector',async t=>{
  const without=await startPetBridge(bridgeOptions())
  t.after(()=>without.close())
  for(const path of ['/v1/connector/status','/v1/connector/migrate']){
    assert.equal((await fetch(without.baseURL+path,{method:'POST',headers:headers(without.token),body:'{}'})).status,404)
  }

  const calls=[]
  const connector={
    status:()=>({state:'ready',deviceId:'device-1',capabilities:['confirm']}),
    migrate:async(kind,bundle)=>{calls.push({kind,bundle});return {ok:true,outcome:'migrated'}},
  }
  const bridge=await startPetBridge(bridgeOptions(connector))
  t.after(()=>bridge.close())
  const status=await fetch(bridge.baseURL+'/v1/connector/status',{method:'POST',headers:headers(bridge.token),body:'{}'})
  assert.equal(status.status,200)
  assert.deepEqual(await status.json(),{state:'ready',deviceId:'device-1',capabilities:['confirm']})

  const bundle={accessToken:'synthetic-token',expiresAt:1234,identity:{sub:'student-1'}}
  const migrated=await fetch(bridge.baseURL+'/v1/connector/migrate',{method:'POST',headers:headers(bridge.token),body:JSON.stringify({kind:'oidc',bundle})})
  assert.equal(migrated.status,200)
  assert.deepEqual(await migrated.json(),{ok:true,outcome:'migrated'})
  assert.deepEqual(calls,[{kind:'oidc',bundle}])
})

test('connector migrate rejects malformed and oversized bundles before dispatch',async t=>{
  const calls=[]
  const bridge=await startPetBridge(bridgeOptions({status:()=>({state:'offline'}),migrate:async()=>{calls.push(true);return {ok:true}}}))
  t.after(()=>bridge.close())
  const post=body=>fetch(bridge.baseURL+'/v1/connector/migrate',{method:'POST',headers:headers(bridge.token),body:JSON.stringify(body)})
  for(const body of [{kind:'password',bundle:{}},{kind:'oidc'},{kind:'oidc',bundle:[]},{kind:'oidc',bundle:null},{kind:'oidc',bundle:{},extra:true}]){
    assert.equal((await post(body)).status,400)
  }
  const oversizedBody=JSON.stringify({kind:'oidc',bundle:{data:'x'.repeat(65536)}})
  const oversized=await fetch(bridge.baseURL+'/v1/connector/migrate',{method:'POST',headers:headers(bridge.token),body:oversizedBody})
  assert.equal(oversized.status,413)
  assert.deepEqual(calls,[])
})
