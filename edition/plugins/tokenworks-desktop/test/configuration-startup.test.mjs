import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {writeFile,unlink} from 'node:fs/promises'
import {ConfigurationUpdates} from '../lib/configuration-updates.js'
import {ConfigurationStartup} from '../lib/configuration-startup.js'
import {fixture} from './configuration-fixture.mjs'

function host(f,{healthy=()=>true}={}) {
  const published=[],updates=new ConfigurationUpdates(f.options)
  const startup=new ConfigurationStartup({updates,seed:join(f.home,'preceding.json'),healthy,publish:value=>published.push(value)})
  return {startup,updates,published}
}

test('first-run network failure leaves a recoverable service; renderer and consumers must confirm activation',async t=>{
  const f=await fixture(t);let healthy=false
  const h=host(f,{healthy:()=>healthy})
  assert.equal((await h.startup.start()).issue,'download')
  assert.equal(h.published.length,0)
  f.release(1)
  assert.equal((await h.startup.check(false)).state,'available')
  const recovered=await h.startup.download()
  assert.equal(recovered.active,true);assert.equal(recovered.awaitingConfirmation,true)
  assert.equal(h.published.length,1);assert.equal(h.updates.state.current,null)
  await h.startup.confirmStartup();assert.equal(h.updates.state.current,null)
  healthy=true;await h.startup.confirmStartup()
  assert.equal(h.startup.status().hasConfiguration,true)
  assert.equal(h.startup.status().awaitingConfirmation,false)
  assert.ok(!JSON.stringify(h.startup.status()).includes('SYNTHETIC-ID'))
})

test('an update never replaces live configuration; the next startup requires its own health confirmation',async t=>{
  const f=await fixture(t);f.release(1)
  const h=host(f);await h.startup.start();await h.startup.confirmStartup()
  f.release(2);await h.startup.check(false)
  assert.equal((await h.startup.download()).restartRequired,true)
  await h.startup.confirmStartup()
  assert.equal(h.published.length,1);assert.equal(h.published[0].organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
  await h.startup.close()
  const next=host(f);await next.startup.start()
  assert.equal(next.published[0].organizations[0].oidc.clientId,'SYNTHETIC-ID-2')
  assert.equal(next.startup.status().awaitingConfirmation,true)
  await next.startup.close()
  const rolledBack=host(f);await rolledBack.startup.start()
  assert.equal(rolledBack.published[0].organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
  assert.equal((await rolledBack.startup.check(false)).issue,'rejected')
})

test('a corrupt journal cannot be bypassed through recovery operations',async t=>{
  const f=await fixture(t);f.release(1)
  const manager=await f.open();await writeFile(manager.statePath,'broken')
  const h=host(f)
  assert.equal((await h.startup.start()).issue,'invalid-cache')
  await h.startup.check(true);await h.startup.download();await h.startup.confirmStartup()
  assert.equal(h.published.length,0);assert.equal(f.requests.length,0)
})

test('closing an initial network request aborts it and cannot publish configuration afterward',async t=>{
  const f=await fixture(t);f.release(1)
  const requested=Promise.withResolvers()
  f.options.fetchImpl=async(url,{signal})=>{requested.resolve();await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))}
  const h=host(f),starting=h.startup.start()
  await requested.promise
  const duplicate=await h.startup.check(false)
  assert.equal(duplicate.busy,true)
  await h.startup.close();await starting
  assert.equal(h.published.length,0);assert.equal(h.startup.status().busy,false)
})

test('an existing signed cache starts offline without fetching or exposing deployment data',async t=>{
  const f=await fixture(t),one=f.release(1)
  await writeFile(join(f.home,'preceding.json'),JSON.stringify(one.document))
  f.responses.clear()
  const h=host(f)
  assert.equal((await h.startup.start()).active,true)
  assert.equal(f.requests.length,0);assert.equal(h.published.length,1)
  assert.equal(h.startup.status().awaitingConfirmation,false)
})

test('a missing current cache exposes recovery and can only repair the exact accepted receipt',async t=>{
  const f=await fixture(t);const one=f.release(1)
  const original=host(f);await original.startup.start();await original.startup.confirmStartup()
  const key=original.updates.state.current
  await unlink(join(original.updates.root,key+'.json'))
  const h=host(f)
  assert.equal((await h.startup.start()).issue,'missing-cache')
  assert.equal(h.startup.status().active,false)
  assert.equal((await h.startup.check(true)).state,'available')
  assert.equal((await h.startup.download()).active,true)
  assert.equal(h.updates.state.current,key)
  assert.equal(h.published[0].organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
  assert.equal(h.startup.status().awaitingConfirmation,false)
})

test('a valid preceding receipt for another runtime retains its floor and allows a compatible update',async t=>{
  const f=await fixture(t),old=f.release(3,{requires:{minClient:'0.2.0',maxClientExclusive:'0.2.100',capabilities:[]}})
  await writeFile(join(f.home,'preceding.json'),JSON.stringify(old.document))
  const h=host(f)
  assert.equal((await h.startup.start()).issue,'requires-software')
  assert.equal(h.updates.state.highest,3);assert.equal(h.published.length,0)
  f.release(2);assert.equal((await h.startup.check(false)).issue,'rollback')
  f.release(4);await h.startup.check(false)
  assert.equal((await h.startup.download()).active,true)
  assert.equal(h.published[0].organizations[0].oidc.clientId,'SYNTHETIC-ID-4')
})

test('a start that could not read its journal is repeated by the check button; a broken leftover seed is ignored',async t=>{
  const f=await fixture(t);f.release(1)
  const h=host(f)
  await writeFile(join(f.home,'preceding.json'),'{ broken')
  const init=h.updates.init.bind(h.updates);let busy=true
  h.updates.init=async()=>{ if(busy)throw Object.assign(new Error('busy'),{code:'EBUSY'});return init() }
  const failed=await h.startup.start()
  assert.equal(failed.issue,'storage');assert.equal(failed.active,false)
  busy=false
  const recovered=await h.startup.check(false)
  assert.equal(recovered.active,true);assert.equal(recovered.issue,null)
  assert.equal(h.published[0].organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
})
