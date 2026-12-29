import test from 'node:test'
import assert from 'node:assert/strict'
import {EXEC_HOST_BUNDLE,ExecHostSwitch} from '../lib/exec-host-switch.js'

const managerOf=({rows=[],setEnabled,listed}={})=>({
  listBundles:async()=>{if(listed==='throw')throw Error('boom');return rows},
  setBundleEnabled:setEnabled??(async()=>{}),
})
const row=enabled=>({name:EXEC_HOST_BUNDLE,enabled})

test('status reports unmanaged when plugin management is absent',async()=>{
  const view=await new ExecHostSwitch(()=>undefined).status()
  assert.equal(view.managed,false)
  assert.equal(view.reason,'plugin-manager-unavailable')
})

test('status reports absent bundle as not installed',async()=>{
  const view=await new ExecHostSwitch(()=>managerOf()).status()
  assert.equal(view.present,false)
  assert.equal(view.managed,true)
  assert.equal(view.reason,'not-installed')
})

test('status reads the enabled flag of the exec-host bundle',async()=>{
  const view=await new ExecHostSwitch(()=>managerOf({rows:[row(true)]})).status()
  assert.deepEqual(view,{present:true,enabled:true,managed:true})
})

test('status surfaces listing failures instead of guessing',async()=>{
  const view=await new ExecHostSwitch(()=>managerOf({listed:'throw'})).status()
  assert.equal(view.managed,false)
  assert.match(view.reason,/^list-failed:/)
})

test('setEnabled confirms by re-reading and reports success',async()=>{
  const calls=[]
  let enabled=false
  const manager={listBundles:async()=>[row(enabled)],setBundleEnabled:async(name,next)=>{calls.push([name,next]);enabled=next}}
  const result=await new ExecHostSwitch(()=>manager).setEnabled(true)
  assert.deepEqual(calls,[[EXEC_HOST_BUNDLE,true]])
  assert.deepEqual(result,{ok:true,enabled:true})
})

test('setEnabled reports overridden when the re-read disagrees',async()=>{
  const manager={listBundles:async()=>[row(false)],setBundleEnabled:async()=>{}}
  const result=await new ExecHostSwitch(()=>manager).setEnabled(true)
  assert.equal(result.ok,false)
  assert.equal(result.reason,'overridden')
})

test('setEnabled reports management failures without half-applying',async()=>{
  const manager={listBundles:async()=>[row(false)],setBundleEnabled:async()=>{throw Error('refused')}}
  const result=await new ExecHostSwitch(()=>manager).setEnabled(true)
  assert.equal(result.ok,false)
  assert.match(result.reason,/^set-failed:/)
})

test('setEnabled refuses when the bundle is not installed',async()=>{
  const result=await new ExecHostSwitch(()=>managerOf()).setEnabled(true)
  assert.equal(result.ok,false)
  assert.equal(result.reason,'not-installed')
})