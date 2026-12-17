import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {ConfigurationUpdates} from '../lib/configuration-updates.js'
import {ConfigurationStartup} from '../lib/configuration-startup.js'
import {fixture} from './configuration-fixture.mjs'

test('development choice survives restart and switching back preserves the accepted revision floor',async t=>{
  const f=await fixture(t),manager=await f.open()
  await manager.importOffline(f.release(1).offline);await f.activate(manager)
  f.release(2);await manager.check()
  const requests=f.requests.length
  await manager.selectPolicy('development')
  assert.equal(f.requests.length,requests);assert.equal(manager.offer,null)
  assert.equal(manager.snapshot().availableRevision,0)
  const dev=f.release(4,{channel:'development'})
  await manager.check();assert.match(f.requests.at(-1),/development\/latest.json$/)
  await manager.importOffline(dev.offline);await manager.close()
  const restarted=await f.open()
  assert.equal(restarted.snapshot().policy,'development')
  assert.equal((await restarted.prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-4')
  await restarted.ready();await restarted.selectPolicy('stable')
  const stable=await f.open();assert.equal(stable.snapshot().policy,'stable')
  assert.equal((await stable.prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-4')
  assert.equal((await stable.importOffline(f.release(3).offline)).issue,'rollback')
  assert.equal(stable.state.highest,4)
})

test('failed channel writes retain the previous selection on disk and in memory',async t=>{
  const f=await fixture(t),manager=await f.open()
  await manager.selectPolicy('stable')
  const before=await readFile(manager.statePath,'utf8')
  manager.save=async()=>{throw Object.assign(Error('synthetic full disk'),{code:'ENOSPC'})}
  const failed=await manager.selectPolicy('development')
  assert.equal(failed.issue,'storage');assert.equal(failed.policy,'stable')
  assert.equal(await readFile(manager.statePath,'utf8'),before)
  assert.equal((await f.open()).snapshot().policy,'stable')
})

test('invalid persisted channels fail closed without rewriting the journal',async t=>{
  const f=await fixture(t),manager=await f.open()
  for(const policy of [null,'preview',{},7]){
    const bytes=JSON.stringify({...manager.state,policy})
    await writeFile(manager.statePath,bytes)
    await assert.rejects(f.open(),{code:'invalid-state'})
    assert.equal(await readFile(manager.statePath,'utf8'),bytes)
  }
})

test('Host channel selection leaves live configuration alone and waits for pending startup confirmation',async t=>{
  const f=await fixture(t);f.release(1)
  const updates=new ConfigurationUpdates(f.options),published=[]
  const startup=new ConfigurationStartup({updates,seed:join(f.home,'absent.json'),healthy:()=>true,publish:value=>published.push(value)})
  await startup.start()
  assert.equal((await startup.selectPolicy('development')).policy,'stable')
  await startup.confirmStartup()
  const requests=f.requests.length
  assert.equal((await startup.selectPolicy('development')).policy,'development')
  assert.equal(f.requests.length,requests);assert.equal(published.length,1)
  f.release(2,{channel:'development'});await startup.check(false);await startup.download()
  assert.equal((await startup.selectPolicy('stable')).policy,'development')
  assert.equal(startup.status().restartRequired,true)
  await startup.close()
})
