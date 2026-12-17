import {test} from 'node:test'
import assert from 'node:assert/strict'
import {startPetBridge} from '../lib/electron/bridge.mjs'

test('private bridge rejects browser and invalid wire requests before desktop dispatch',async t=>{
  const calls=[],errors=[]
  const bridge=await startPetBridge({pet:body=>{calls.push(body);return {supported:true}},attention:()=>{},log:error=>errors.push(error)})
  t.after(()=>bridge.close())
  const url=bridge.baseURL+'/v1/extensions/pet'
  const headers={authorization:'Bearer '+bridge.token,'content-type':'application/json'}
  const body=JSON.stringify({action:'reset-position'})
  for(const options of [
    {headers:{'content-type':'application/json'}},
    {headers:{...headers,authorization:'Bearer '+'0'.repeat(64)}},
    {headers:{...headers,origin:'null'}},
  ])assert.equal((await fetch(url,{method:'POST',body,...options})).status,403)
  assert.equal((await fetch(url,{headers})).status,405)
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,'content-type':'text/plain'},body})).status,415)
  assert.equal((await fetch(url,{method:'POST',headers,body:'{'})).status,400)
  assert.equal((await fetch(url,{method:'POST',headers,body:'{}'})).status,400)
  assert.equal((await fetch(url,{method:'POST',headers,body:'x'.repeat(4097)})).status,413)
  assert.equal((await fetch(url+'?route=pet',{method:'POST',headers,body})).status,404)
  assert.deepEqual(calls,[])
  const result=await fetch(url,{method:'POST',headers,body})
  assert.equal(result.status,200)
  assert.deepEqual(await result.json(),{supported:true})
  assert.deepEqual(calls,[{action:'reset-position'}])
  assert.deepEqual(errors,[])
})

test('private bridge reports failed operations without returning error details',async t=>{
  const failure=Error('private diagnostic'),errors=[]
  const bridge=await startPetBridge({pet:()=>{throw failure},attention:()=>{},log:error=>errors.push(error)})
  t.after(()=>bridge.close())
  const response=await fetch(bridge.baseURL+'/v1/extensions/pet',{method:'POST',headers:{authorization:'Bearer '+bridge.token,'content-type':'application/json'},body:JSON.stringify({action:'reset-position'})})
  assert.equal(response.status,500)
  assert.deepEqual(await response.json(),{error:'desktop operation failed'})
  assert.deepEqual(errors,[failure])
})
