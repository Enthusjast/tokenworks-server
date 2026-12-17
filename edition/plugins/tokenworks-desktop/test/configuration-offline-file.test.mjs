import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {writeFile,open} from 'node:fs/promises'
import {fixture} from './configuration-fixture.mjs'

test('native selection imports signed bytes without fetching or returning the path or deployment data',async t=>{
  const f=await fixture(t),release=f.release(1),manager=await f.open(),file=join(f.home,'offline.json')
  await writeFile(file,release.offline);f.responses.clear()
  const result=await manager.importSelected(async()=>file)
  assert.equal(result.state,'ready');assert.equal(result.lastImport,'verified');assert.equal(f.requests.length,0)
  assert.equal(manager.state.current,null)
  assert.equal(JSON.stringify(result).includes(file),false)
  assert.equal(JSON.stringify(result).includes('SYNTHETIC-ID'),false)
  assert.equal((await manager.prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
  await manager.ready();assert.equal(manager.state.pending,null)
})

test('cancelling selection preserves an online offer; invalid or oversized files do not change the revision floor',async t=>{
  const f=await fixture(t);f.release(1)
  const manager=await f.open();await manager.check()
  const prior=manager.snapshot()
  assert.deepEqual(await manager.importSelected(async()=>null),{...prior,lastImport:'cancelled'})
  const invalid=join(f.home,'invalid.json');await writeFile(invalid,'{"credential":"synthetic-secret"}')
  assert.equal((await manager.importSelected(async()=>invalid)).issue,'invalid-content')
  const large=join(f.home,'large.json'),handle=await open(large,'w')
  await handle.truncate(24*1024*1024+1);await handle.close()
  assert.equal((await manager.importSelected(async()=>large)).issue,'invalid-file')
  assert.equal((await manager.importSelected(async()=>f.home)).issue,'invalid-file')
  assert.equal((await manager.importSelected(async()=>join(f.home,'missing.json'))).issue,'invalid-file')
  assert.equal(manager.state.highest,0);assert.equal(manager.state.pending,null)
})

test('closing while the native picker is open aborts the Host request and cannot stage a late result',async t=>{
  const f=await fixture(t),manager=await f.open(),opened=Promise.withResolvers()
  const operation=manager.importSelected(signal=>new Promise((resolve,reject)=>{
    opened.resolve();signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
  }))
  await opened.promise;await manager.close()
  assert.equal((await operation).issue,'cancelled')
  assert.equal(manager.state.highest,0);assert.equal(manager.state.pending,null)
})

test('a forged offline file and an older signed revision cannot replace accepted configuration',async t=>{
  const f=await fixture(t),old=f.release(1),current=f.release(2),manager=await f.open(),file=join(f.home,'offline.json')
  await manager.importOffline(current.offline);await f.activate(manager)
  await writeFile(file,old.offline)
  assert.equal((await manager.importSelected(async()=>file,{retryFailed:true})).issue,'rollback')
  await writeFile(file,JSON.stringify({schemaVersion:1,manifest:current.envelope,bundle:Buffer.from('{}').toString('base64')}))
  assert.equal((await manager.importSelected(async()=>file,{retryFailed:true})).issue,'invalid-content')
  assert.equal(manager.state.highest,2);assert.equal(manager.state.pending,null)
})
