import test from 'node:test'
import assert from 'node:assert/strict'
import { skillCenterModel as createModel } from '../src/client-model.js'
import { skillCenterRows } from '../lib/view-model.js'

const skillCenterModel = (form, remote, pickDirectory) => createModel(form, remote, pickDirectory, {
  current:{getSnapshot:()=>({key:undefined})}, remote:{list:()=>assert.fail('No session selected')},
})

const snapshot = { status: 'ready', writable: true, revision: 8, value: { disabled: ['browser'], enabled: [], defaultDisabled: ['cad-drawings'] } }
const ok = skills => ({ ok: true, value: { skills } })

test('switching sessions discards and aborts the old project catalog, with no retained project rows after leaving a session', async () => {
  let id = 'project-a'
  const pending = Promise.withResolvers(), started = Promise.withResolvers()
  let oldSignal
  const model = createModel({}, {catalog:async()=>ok([{name:'bundled',source:'builtin'}])}, async()=>null, {
    current:{getSnapshot:()=>({key:id})}, remote:{list:async(request,signal)=>{
      if(request.sessionId==='project-a'){oldSignal=signal;started.resolve();return pending.promise}
      return ok([{name:'project-b',description:'B'}])
    }},
  })
  const first=model.reload();await started.promise
  id='project-b';await model.reload()
  assert.equal(oldSignal.aborted,true)
  pending.resolve(ok([{name:'project-a',description:'A'}]));await first
  assert.deepEqual(model.state.getSnapshot().catalog.map(row=>row.name),['bundled','project-b'])
  assert.equal(model.state.getSnapshot().catalog[1].removable,false)
  id=undefined;await model.reload()
  assert.deepEqual(model.state.getSnapshot().catalog.map(row=>row.name),['bundled'])
  model.dispose()
})

test('disabled project skills remain manageable and can be enabled again after discovery excludes them', async () => {
  const preferences={...snapshot,value:{disabled:[],enabled:[],defaultDisabled:[]}}
  const form={getSnapshot:()=>preferences,mutate:async edits=>{
    for(const edit of edits)preferences.value[edit.path[0]]=edit.value
    preferences.revision++;return true
  }}
  const model=createModel(form,{catalog:async()=>ok([])},async()=>null,{
    current:{getSnapshot:()=>({key:'project'})},remote:{list:async()=>ok(preferences.value.disabled.includes('project-skill')?[]:[{name:'project-skill',description:'Project instructions'}])},
  })
  const rows=()=>skillCenterRows(model.state.getSnapshot().catalog,preferences.value)
  await model.reload();assert.equal(rows()[0].source,'session')
  assert.equal(await model.toggle('project-skill',false),true)
  assert.equal(rows()[0].source,'disabled');assert.equal(rows()[0].enabled,false);assert.equal(rows()[0].removable,false)
  assert.equal(await model.toggle('project-skill',true),true)
  assert.equal(rows()[0].source,'session');assert.equal(rows()[0].enabled,true)
  model.dispose()
})

test('a project catalog failure is visible, and disposal aborts its pending read', async () => {
  const pending=Promise.withResolvers(),started=Promise.withResolvers();let signal,fail=true
  const model=createModel({}, {catalog:async()=>ok([])},async()=>null,{
    current:{getSnapshot:()=>({key:'project'})},remote:{list:async(_request,abort)=>{
      if(fail)return {ok:false,error:{code:'unavailable'}}
      signal=abort;started.resolve();return pending.promise
    }},
  })
  assert.equal(await model.reload(),false);assert.equal(model.state.getSnapshot().failed,true)
  fail=false;const read=model.reload();await started.promise;model.dispose()
  assert.equal(signal.aborted,true)
  const before=model.state.getSnapshot();pending.resolve(ok([{name:'late'}]));await read
  assert.equal(model.state.getSnapshot(),before)
})

test('one toggle writes both preference fields at the observed revision and excludes concurrent mutations', async () => {
  const pending = Promise.withResolvers(), writes = []
  const form = { getSnapshot: () => snapshot, mutate: (...args) => { writes.push(args); return pending.promise } }
  const model = skillCenterModel(form, { catalog: async () => ok([]) })
  const toggle = model.toggle('cad-drawings', true)
  assert.equal(await model.toggle('browser', true), false)
  assert.deepEqual(writes, [[[
    { op: 'set', path: ['disabled'], value: ['browser'] },
    { op: 'set', path: ['enabled'], value: ['cad-drawings'] },
  ], 8]])
  pending.resolve(false)
  assert.equal(await toggle, false)
  assert.equal(model.state.getSnapshot().failed, true)
  assert.deepEqual(snapshot.value.enabled, [])
  model.dispose()
})

test('a stale catalog response cannot replace a refreshed catalog or publish after disposal', async () => {
  const replies = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()]
  let count = 0
  const model = skillCenterModel({}, { catalog: () => replies[count++].promise })
  const first = model.reload(), second = model.reload()
  replies[1].resolve(ok([{ name: 'new' }])); await second
  replies[0].resolve(ok([{ name: 'stale' }])); await first
  assert.equal(model.state.getSnapshot().catalog[0].name, 'new')
  const third = model.reload();model.dispose()
  const before = model.state.getSnapshot()
  replies[2].resolve(ok([{ name: 'disposed' }]));await third
  assert.equal(model.state.getSnapshot(), before)
})

test('successful creation closes its draft even when refresh fails, while a denied create stays editable', async () => {
  let accepted = false
  const model = skillCenterModel({}, { create: async () => ({ ok: accepted }), catalog: async () => ({ ok: false }) })
  assert.equal(await model.create({name:'synthetic'}), false)
  accepted = true
  assert.equal(await model.create({name:'synthetic'}), true)
  assert.equal(model.state.getSnapshot().failed, true)
  assert.equal(model.state.getSnapshot().busy, false)
  model.dispose()
})

test('cancelled or disposed folder selection never starts an import', async () => {
  const selected = Promise.withResolvers()
  let imports = 0
  const model = skillCenterModel({}, { importDirectory: () => { imports++;return {ok:true} }, catalog: async () => ok([]) }, () => selected.promise)
  const operation = model.importDirectory()
  model.dispose();selected.resolve('C:/synthetic-folder');await operation
  assert.equal(imports, 0)
  const cancelled = skillCenterModel({}, { importDirectory: () => { imports++;return {ok:true} }, catalog: async () => ok([]) }, async () => null)
  await cancelled.importDirectory()
  assert.equal(imports, 0)
  cancelled.dispose()
})
