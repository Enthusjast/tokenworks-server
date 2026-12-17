import test from 'node:test'
import assert from 'node:assert/strict'
import {autoNotice, importModel} from '../src/client-model.js'

for (const fails of [false,true]) test(`reconnect discards an old ${fails ? 'failed' : 'successful'} import response and reads status without repeating the write`, async t => {
  const pending = Promise.withResolvers(), accepted = [], current = {id:'new-host',state:'complete'}
  let writes = 0, reads = 0
  const model = importModel({
    importData:() => { writes++; return pending.promise },
    importStatus:async () => { reads++; return {ok:true,value:current} },
  }, async () => null)
  t.after(() => model.dispose())
  const unsubscribe = model.state.subscribe(() => accepted.push(model.state.getSnapshot().job?.id))
  t.after(unsubscribe)
  const operation = model.confirm('old-host')
  model.reset()
  if (fails) pending.reject(Error('old connection closed'))
  else pending.resolve({ok:true,value:{id:'old-host',state:'ready'}})
  await operation
  assert.equal(writes,1); assert.equal(reads,1)
  assert.deepEqual(model.state.getSnapshot(),{job:current,busy:false,failed:false,notice:null,plugins:null})
  assert.ok(!accepted.includes('old-host'))
})

test('a failed status read is visible and only an explicit refresh requests it again', async t => {
  let reads = 0
  const model = importModel({importStatus:async () => { reads++; throw Error('offline') }}, async () => null)
  t.after(() => model.dispose())
  await model.refresh()
  assert.equal(model.state.getSnapshot().failed,true); assert.equal(reads,1)
  await model.refresh(); assert.equal(reads,2)
})

test('disposal during a confirmed import never sends it again or publishes a late result', async () => {
  const pending = Promise.withResolvers()
  const model = importModel({importData:() => pending.promise}, async () => null)
  const operation = model.confirm('job')
  model.reset(); model.dispose()
  pending.resolve({ok:true,value:{id:'late',state:'complete'}})
  await operation
  assert.equal(model.state.getSnapshot().job,null)
})

test('a completed import refreshes the official session list; failed list refresh never repeats import', async t => {
  let writes = 0, refreshes = 0
  const job = {id:'imported',state:'complete',imported:1}
  const model = importModel({
    importData:async () => { writes++; return {ok:true,value:job} },
    importStatus:async () => ({ok:true,value:job}),
  }, async () => null, async () => { refreshes++; if (refreshes === 1) throw Error('list unavailable') })
  t.after(() => model.dispose())
  await model.confirm(job.id)
  assert.equal(model.state.getSnapshot().failed,true)
  assert.deepEqual(model.state.getSnapshot().job,job)
  await model.refresh()
  assert.equal(model.state.getSnapshot().failed,false)
  await model.refresh()
  assert.equal(writes,1); assert.equal(refreshes,2)
})

const flush = () => new Promise(done => setTimeout(done, 650))

test('detect asks the Host to import and reports the finished automatic import once', async t => {
  let calls = 0, reads = 0, sessions = 0
  const states = [{id:'j',auto:true,state:'ready',imported:0,failed:0,excluded:0},{id:'j',auto:true,state:'running',imported:0,failed:0,excluded:0},{id:'j',auto:true,state:'complete',imported:3,failed:0,excluded:0}]
  const remote = { autoImport:async () => { calls++; return {ok:true,value:{id:'j',auto:true,state:'scanning',imported:0,failed:0,excluded:0}} }, importStatus:async () => ({ok:true,value:states[Math.min(reads++,2)]}) }
  const model = importModel(remote, async () => null, async () => { sessions++ })
  t.after(() => model.dispose())
  await model.detect()
  assert.equal(calls, 1)
  await flush(); await flush(); await flush()
  assert.deepEqual(model.state.getSnapshot().notice, {kind:'done',imported:3})
  assert.equal(sessions, 1)
  model.dismissNotice()
  await model.detect()
  assert.equal(calls, 1, 'a finished job is not replaced')
  assert.equal(model.state.getSnapshot().notice, null)
})

test('a manual import shows no automatic notice, and an import blocked before scanning does', async t => {
  const manual = importModel({ importStatus:async () => ({ok:true,value:{id:'m',auto:false,state:'complete',imported:2,failed:0,excluded:0}}) }, async () => null, async () => {})
  t.after(() => manual.dispose())
  await manual.refresh()
  assert.equal(manual.state.getSnapshot().notice, null)
  const blocked = importModel({ autoImport:async () => ({ok:true,value:{id:'b',auto:true,state:'error',imported:0,failed:0,excluded:0}}) }, async () => null, async () => {})
  t.after(() => blocked.dispose())
  await blocked.detect()
  assert.deepEqual(blocked.state.getSnapshot().notice, {kind:'failed',imported:0})
})

test('autoNotice separates full, partial, empty and failed results', () => {
  assert.deepEqual(autoNotice({state:'complete',imported:2,failed:1,excluded:0}), {kind:'partial',imported:2})
  assert.deepEqual(autoNotice({state:'complete',imported:2,failed:0,excluded:1}), {kind:'partial',imported:2})
  assert.deepEqual(autoNotice({state:'error',imported:0,failed:2,excluded:0}), {kind:'failed',imported:0})
  assert.equal(autoNotice({state:'complete',imported:0,failed:0,excluded:0}), null)
})

test('detect failures stay out of the import card', async t => {
  for (const remote of [{ autoImport:async () => { throw Error('offline') } }, { autoImport:async () => ({ok:false}) }]) {
    const model = importModel(remote, async () => null)
    t.after(() => model.dispose())
    await model.detect()
    assert.deepEqual(model.state.getSnapshot(), {job:null,busy:false,failed:false,notice:null,plugins:null})
  }
})

test('旧版插件的重装结果：等 Host 走完再提示，点过「知道了」就告诉 Host 不再提示', async () => {
  const job = {id:'j',auto:false,state:'idle',imported:0,failed:0,excluded:0}
  const results = [{name:'dsh-alpha',outcome:'installed'},{name:'dsh-old',outcome:'incompatible'}]
  let acknowledged = 0, asked = 0, lastShown
  const remote = { importStatus:async () => ({ok:true,value:job}), autoImport:async () => ({ok:true,value:job}),
    pluginMigration:async () => ({ok:true,value:++asked === 1 ? {state:'running',acknowledged:false,results:[]} : {state:'done',acknowledged:false,results}}),
    acknowledgePluginMigration:async shown => { acknowledged++; lastShown = shown; return {ok:true,value:{state:'done',acknowledged:true,results}} } }
  const model = importModel(remote, async () => null, async () => {})
  await model.detect(); await new Promise(done => setImmediate(done))
  assert.equal(model.state.getSnapshot().plugins, null); assert.equal(asked, 1)
  model.dispose()
  // 第二次问到结果。
  const next = importModel({...remote, pluginMigration:async () => ({ok:true,value:{state:'done',acknowledged:false,results}})}, async () => null, async () => {})
  await next.detect(); await new Promise(done => setImmediate(done))
  assert.deepEqual(next.state.getSnapshot().plugins, {restart:false,released:[],archived:0,contained:[],paused:[],installed:['dsh-alpha'],incompatible:['dsh-old'],failed:[],manual:[]})
  next.dismissPlugins(); await new Promise(done => setImmediate(done))
  assert.equal(next.state.getSnapshot().plugins, null); assert.equal(acknowledged, 1)
  // 告诉 Host 用户看到了什么，Host 只把这些标为已读。
  assert.deepEqual(lastShown, {results:true, archived:0, released:[], contained:[], paused:[]})
  next.dispose()
})
