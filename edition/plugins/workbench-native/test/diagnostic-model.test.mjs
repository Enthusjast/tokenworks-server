import test from 'node:test'
import assert from 'node:assert/strict'
import {diagnosticModel} from '../src/diagnostic-model.js'
import {diagnosticZip} from '../lib/diagnostics.js'
const response={ok:true,value:{filename:'TokenWorks-diagnostics-test.zip',archive:diagnosticZip([['test.txt','synthetic diagnostic']]).toString('base64')}}

test('save uses the official file carrier and reports actual completion, cancellation and failure',async()=>{
  let calls=0
  const model=diagnosticModel({exportDiagnostics:async()=>response},{canSaveAs:true,async save(source,mode){
    assert.equal(mode,'saveAs');assert.equal(source.name,response.value.filename)
    const blob=await source.read();assert.equal(blob.type,'application/zip');assert.equal(new Uint8Array(await blob.arrayBuffer())[0],0x50)
    if(++calls===1)return {status:'saved',path:'C:/isolated/test.zip'}
    if(calls===2)return {status:'cancelled'}
    throw Error('disk full')
  }})
  await model.save();assert.deepEqual(model.state.getSnapshot(),{phase:'saved',path:'C:/isolated/test.zip'})
  await model.save();assert.equal(model.state.getSnapshot().phase,'cancelled')
  await model.save();assert.equal(model.state.getSnapshot().phase,'failed')
  model.dispose()
})

test('reconnect and disposal discard old archives without opening a native save dialog',async()=>{
  const pending=Promise.withResolvers();let reads=0,saves=0
  const model=diagnosticModel({exportDiagnostics:()=>++reads===1?pending.promise:Promise.resolve(response)},{canSaveAs:false,async save(){saves++;return {status:'requested'}}})
  const old=model.save();await model.save();assert.equal(reads,1)
  model.reset();await model.save();assert.equal(reads,2);assert.equal(saves,1)
  pending.resolve(response);await old;assert.equal(saves,1);assert.equal(model.state.getSnapshot().phase,'requested')
  model.dispose();await model.save();assert.equal(reads,2)
  const late=Promise.withResolvers(),disposed=diagnosticModel({exportDiagnostics:()=>late.promise},{async save(){saves++}})
  const task=disposed.save();disposed.dispose();late.resolve(response);await task;assert.equal(saves,1)
})

test('bad archive and remote failure never trigger a download',async()=>{
  for(const result of [{ok:false}, {ok:true,value:{...response.value,archive:'not-a-zip'}},{ok:true,value:{...response.value,filename:'../escape.zip'}}]){
    const model=diagnosticModel({exportDiagnostics:async()=>result},{async save(){assert.fail('must not save')}})
    await model.save();assert.equal(model.state.getSnapshot().phase,'failed');model.dispose()
  }
})
