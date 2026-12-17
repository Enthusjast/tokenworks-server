import test from 'node:test'
import assert from 'node:assert/strict'
import { inventoryModel } from '../src/client/model.js'
const release={productName:'Synthetic product',productVersion:'fixture',plugins:{builtin:['@institution/example'],community:[{name:'community-plugin',version:'1',repository:null}]}}

test('plugin inventory failure is visible and an explicit retry restores all four origin groups',async()=>{
 let failed=true
 const model=inventoryModel({list:async()=>({ok:true,value:{release,components:[]}})},{list:async()=>{
  if(failed)throw Error('Synthetic private error')
  return {ok:true,value:{entries:[{moduleName:'@deepseek-ai/dsh-base'},{moduleName:'@institution/example'},{moduleName:'community-plugin'},{moduleName:'user-plugin'}]}}
 }})
 await model.load()
 assert.equal(model.state.getSnapshot().status,'ready')
 assert.equal(model.state.getSnapshot().pluginsStatus,'error')
 assert.doesNotMatch(JSON.stringify(model.state.getSnapshot()),/private error/)
 failed=false;await model.loadPlugins()
 assert.equal(model.state.getSnapshot().pluginsStatus,'ready')
 assert.deepEqual(model.state.getSnapshot().groups.map(g=>g.packages.length),[1,1,1,1])
 model.dispose()
})
test('component failure is retryable and disposal ignores a late remote response',async()=>{
 let resolve,failed=true
 const model=inventoryModel({list:async()=>{
  if(failed)return {ok:false,error:{message:'Private local path'}}
  return new Promise(done=>{resolve=done})
 }},{list:async()=>{throw Error('Must not request plugins after disposal')}})
 await model.load();assert.equal(model.state.getSnapshot().status,'error')
 failed=false;const pending=model.load();model.dispose();resolve({ok:true,value:{release,components:[]}});await pending
 assert.equal(model.state.getSnapshot().value,null)
})
test('reconnection discards an in-flight old response and performs one fresh read',async()=>{
 let resolve,calls=0
 const model=inventoryModel({list:async()=>{
  calls++;if(calls===1)return new Promise(done=>{resolve=done})
  return {ok:true,value:{release:{...release,productVersion:'fresh'},components:[]}}
 }},{list:async()=>({ok:true,value:{entries:[]}})})
 const first=model.load(),reset=model.reset()
 resolve({ok:true,value:{release:{...release,productVersion:'stale'},components:[]}})
 await Promise.all([first,reset])
 assert.equal(calls,2)
 assert.equal(model.state.getSnapshot().value.release.productVersion,'fresh')
 model.dispose()
})
