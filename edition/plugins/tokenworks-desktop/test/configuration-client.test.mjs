import test from 'node:test'
import assert from 'node:assert/strict'
import {GATE_PANEL_MS,GATE_SPINNER_MS,configurationModel,gateView} from '../src/client-model.js'
const response=value=>({ok:true,value})
const status={active:true,consumersReady:true,busy:false,awaitingConfirmation:true}

test('fetching status cannot confirm startup until a renderer has mounted',async t=>{
  let confirms=0
  const model=configurationModel({status:async()=>response(status),confirmStartup:async()=>{confirms++;return response({...status,awaitingConfirmation:false})}})
  t.after(()=>model.dispose())
  await model.refresh();assert.equal(confirms,0)
  model.schoolViewReady();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(confirms,1);assert.equal(model.state.getSnapshot().status.awaitingConfirmation,false)
})

test('reconnect discards an old response and never acknowledges the wrong Host trial',async t=>{
  const pending=Promise.withResolvers();let reads=0,confirms=0
  const model=configurationModel({status:()=>++reads===1?pending.promise:Promise.resolve(response({...status,awaitingConfirmation:false})),confirmStartup:async()=>{confirms++;return response(status)}})
  t.after(()=>model.dispose())
  model.schoolViewReady();model.reset();pending.resolve(response(status))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(confirms,0);assert.equal(reads,2)
  assert.equal(model.state.getSnapshot().status.awaitingConfirmation,false)
})

test('a failed operation is visible and disposal suppresses a late confirmation',async()=>{
  const pending=Promise.withResolvers();let confirms=0
  const model=configurationModel({status:()=>pending.promise,check:async()=>{throw Error('disconnected')},confirmStartup:async()=>{confirms++;return response(status)}})
  await model.check();assert.equal(model.state.getSnapshot().failed,true)
  model.schoolViewReady();model.dispose();pending.resolve(response(status))
  await new Promise(resolve=>setImmediate(resolve));assert.equal(confirms,0)
})

test('first-run recovery reloads all client consumers; an update to a live configuration does not',async t=>{
  for(const active of [false,true]) {
    let reloads=0,confirms=0
    const model=configurationModel({status:async()=>response({...status,active,consumersReady:active,awaitingConfirmation:false}),
      download:async()=>response({...status,active:true}),confirmStartup:async()=>{confirms++;return response(status)}},()=>{reloads++})
    t.after(()=>model.dispose())
    await model.refresh();await model.download()
    assert.equal(reloads,active?0:1);assert.equal(confirms,0)
  }
})

test('recovery waits for asynchronous Host consumers before reloading and never confirms in the old page',async t=>{
  let reloads=0,confirms=0,current={...status,active:false,consumersReady:false}
  const model=configurationModel({status:async()=>response(current),download:async()=>{
    current={...status,consumersReady:false};return response(current)
  },confirmStartup:async()=>{confirms++;return response(status)}},()=>{reloads++})
  t.after(()=>model.dispose())
  await model.refresh();await model.download()
  assert.equal(reloads,0);assert.equal(confirms,0)
  current={...status};await model.refresh()
  assert.equal(reloads,1);assert.equal(confirms,0)
})

test('startup gate covers silently until the configuration needs the user',()=>{
  const ready={active:true,consumersReady:true}
  assert.equal(gateView(ready,false),'none')
  assert.equal(gateView(ready,true),'none')
  // Unread status and starting services: a normal start shows no panel.
  for(const pending of [null,{active:true,consumersReady:false}])assert.equal(gateView(pending,false),'cover')
  // A slow start keeps the cover (spinner) far past the old 1.5 s; only a long wait or a state the user must act on shows the panel.
  assert.ok(GATE_SPINNER_MS<GATE_PANEL_MS&&GATE_PANEL_MS>=30_000)
  assert.equal(gateView(null,true),'panel')
  assert.equal(gateView({active:true,consumersReady:false},true),'panel')
  for(const needsUser of [{active:false},{active:true,consumersReady:false,restartRequired:true},{active:true,consumersReady:false,issue:'rejected'},{active:true,consumersReady:false,state:'available'}])
    assert.equal(gateView(needsUser,false),'panel')
})
