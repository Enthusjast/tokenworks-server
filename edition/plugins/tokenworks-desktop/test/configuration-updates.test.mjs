import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {mkdtemp,readFile,readdir,writeFile,mkdir,rename,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ConfigurationUpdates} from '../lib/configuration-updates.js'
import {digest} from '../lib/content-update-protocol.mjs'

import {fixture} from './configuration-fixture.mjs'

test('download waits for restart and health confirmation; status contains no deployment data',async t=>{
  const f=await fixture(t),one=f.release(1),manager=await f.open()
  assert.equal((await manager.check()).state,'available')
  assert.equal((await manager.download()).state,'ready')
  assert.equal(manager.state.current,null)
  const restarted=await f.open(),configuration=await restarted.prepare()
  assert.equal(configuration.organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
  assert.equal(restarted.state.current,null)
  await restarted.ready()
  assert.equal(restarted.snapshot().hasConfiguration,true)
  const cold=await f.open()
  assert.deepEqual(await cold.prepare(),configuration)
  assert.equal(JSON.stringify(cold.snapshot()).includes('SYNTHETIC-ID'),false)
  assert.equal(JSON.stringify(cold.snapshot()).includes('organizations'),false)
  assert.equal((await cold.check()).state,'current')
  assert.deepEqual(JSON.parse(await readFile(join(manager.root,manager.state.pending+'.json'),'utf8')),one.document)
})

test('an unconfirmed update restores the preceding configuration and requires explicit retry',async t=>{
  const f=await fixture(t);f.release(1)
  let manager=await f.open();await manager.check();await manager.download();await f.activate(manager)
  const two=f.release(2);await manager.check();await manager.download()
  manager=await f.open();await manager.prepare() // process ends before ready()
  manager=await f.open()
  assert.equal(manager.snapshot().issue,'rolled-back')
  assert.equal((await manager.prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
  assert.equal((await manager.check()).issue,'rejected')
  assert.equal((await manager.importOffline(two.offline)).issue,'rejected')
  assert.equal((await manager.check({retryFailed:true})).state,'available')
  await manager.download();await f.activate(manager)
  assert.equal((await (await f.open()).prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-2')
})

test('first-run and explicitly postponed local failures retain a retryable signed candidate',async t=>{
  const f=await fixture(t);f.release(1)
  let manager=await f.open();await manager.check();await manager.download();await manager.prepare()
  manager=await f.open();assert.equal(manager.snapshot().issue,'first-start-incomplete')
  await f.activate(manager)
  f.release(2);await manager.check();await manager.download();await manager.prepare();await manager.postpone()
  manager=await f.open();assert.equal(manager.snapshot().state,'ready')
  await f.activate(manager);assert.equal(manager.snapshot().revision,2)
})

test('reimporting a healthy current package creates no trial and cannot reject it after restart',async t=>{
  const f=await fixture(t),one=f.release(1),manager=await f.open()
  await manager.importOffline(one.offline);await f.activate(manager)
  assert.equal((await manager.importOffline(one.offline)).state,'current')
  assert.equal(manager.state.pending,null)
  const restarted=await f.open();await restarted.prepare()
  const cold=await f.open()
  assert.deepEqual(cold.state.rejected,[])
  assert.equal((await cold.check()).state,'current')
})

test('an unchanged configuration component cannot silently replace its content',async t=>{
  const f=await fixture(t),configuration={organizations:[{id:'one'}]},manager=await f.open()
  await manager.importOffline(f.release(1,{configuration}).offline);await f.activate(manager)
  const original=manager.state.current
  assert.equal((await manager.importOffline(f.release(2,{configurationRevision:1}).offline)).issue,'component-reused')
  assert.equal(manager.state.highest,1)
  assert.equal((await manager.importOffline(f.release(2,{configurationRevision:1,configuration}).offline)).state,'current')
  assert.equal(manager.state.highest,2)
  assert.notEqual(manager.state.current,original)
  assert.equal(manager.state.pending,null)
  assert.deepEqual(await manager.prepare(),configuration)
})

test('an unchanged component adopts its new compatible receipt and remains repairable',async t=>{
  const f=await fixture(t),configuration={organizations:[{id:'same'}]}
  f.options.environment={...f.options.environment,dshVersion:'0.2.1-rc.5'}
  let manager=await f.open()
  await manager.importOffline(f.release(1,{configuration,requires:{minClient:'0.2.0',dsh:'0.2.1-rc.5',capabilities:[]}}).offline)
  await f.activate(manager)
  f.options.environment={...f.options.environment,dshVersion:'0.2.2-alpha.3'}
  const updated=f.release(2,{configuration,configurationRevision:1})
  manager=await f.open()
  await assert.rejects(manager.prepare(),{code:'requires-software'})
  assert.equal((await manager.importOffline(updated.offline)).state,'current')
  assert.equal(manager.state.pending,null)
  assert.deepEqual(await manager.prepare(),configuration)
  await writeFile(join(manager.root,manager.state.current+'.json'),JSON.stringify({...updated.document,bundle:'e30='}))
  assert.equal((await manager.importOffline(updated.offline,{retryFailed:true})).state,'current')
  assert.deepEqual(await manager.prepare(),configuration)
})

test('explicit repair restores damaged current bytes without reopening its health trial',async t=>{
  const f=await fixture(t),one=f.release(1),manager=await f.open()
  await manager.importOffline(one.offline);await f.activate(manager)
  await writeFile(join(manager.root,manager.state.current+'.json'),JSON.stringify({...one.document,bundle:'e30='}))
  assert.equal((await manager.importOffline(one.offline)).issue,'invalid-content')
  assert.equal((await manager.importOffline(one.offline,{retryFailed:true})).state,'current')
  assert.equal(manager.state.pending,null)
  assert.equal((await manager.prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
})

test('offline packages keep the same signatures, exact identity, revision and component floors',async t=>{
  const f=await fixture(t),two=f.release(2),manager=await f.open()
  await manager.importOffline(two.offline);await f.activate(manager)
  for(const release of [f.release(1),f.release(2,{configuration:{organizations:[]}}),f.release(3,{configurationRevision:1})]) {
    assert.equal((await manager.importOffline(release.offline,{retryFailed:true})).issue,'rollback')
  }
  const tampered={...two.document,manifest:{...two.envelope,signature:Buffer.alloc(64).toString('base64url')}}
  assert.equal((await manager.importOffline(Buffer.from(JSON.stringify({schemaVersion:1,...tampered})),{retryFailed:true})).issue,'invalid-content')
  assert.equal(manager.state.highest,2)
  assert.equal(manager.snapshot().revision,2)
  assert.equal(f.requests.length,0)
})

test('foreign URLs, channel substitution, incompatible runtime and damaged bytes never become pending',async t=>{
  const f=await fixture(t),manager=await f.open()
  for(const options of [{channel:'development'}, {requires:{minClient:'99.0.0',capabilities:[]}},
    {manifestChanges:{publisher:'another-publisher'}}, {manifestChanges:{bundle:{url:'https://elsewhere.example/x',bytes:2,sha256:digest('{}')}}}]) {
    const release=f.release(1,options)
    assert.equal((await manager.importOffline(release.offline)).state,'error')
    assert.equal(manager.state.pending,null)
  }
  const valid=f.release(1)
  const damaged={schemaVersion:1,...valid.document,bundle:Buffer.from('{}').toString('base64')}
  assert.equal((await manager.importOffline(Buffer.from(JSON.stringify(damaged)))).issue,'invalid-content')
  assert.equal(manager.state.highest,0)
})

test('new runtime can replace older pinned content without lowering its signed component revision',async t=>{
  const f=await fixture(t),old=f.release(1,{requires:{minClient:'0.2.0',dsh:'0.2.1-rc.5',capabilities:[]}})
  f.options.environment={...f.options.environment,dshVersion:'0.2.1-rc.5'}
  let manager=await f.open();await manager.importOffline(old.offline);await f.activate(manager)
  f.options.environment={...f.options.environment,dshVersion:'0.2.2-alpha.3'}
  manager=await f.open();await assert.rejects(manager.prepare(),{code:'requires-software'})
  const latest=f.release(2)
  assert.equal((await manager.importOffline(latest.offline)).state,'ready')
  await f.activate(manager);assert.equal(manager.snapshot().revision,2)
})

test('a preceding journal without a saved channel cancels a development candidate under the stable default',async t=>{
  const f=await fixture(t);f.release(1)
  let manager=await f.open();await manager.check();await manager.download();await f.activate(manager)
  await manager.selectPolicy('development');const dev=f.release(4,{channel:'development'})
  await manager.importOffline(dev.offline)
  const preceding={...manager.state};delete preceding.policy
  await writeFile(manager.statePath,JSON.stringify(preceding))
  manager=await f.open();assert.equal((await manager.prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
  assert.equal(manager.state.pending,null);assert.equal(manager.state.highest,4)
  assert.equal((await manager.importOffline(f.release(3).offline)).issue,'rollback')
})

test('the preceding signed cache is adopted once and never overwrites newer accepted content',async t=>{
  const f=await fixture(t),seed=join(f.home,'signed-configuration.json'),one=f.release(1)
  await writeFile(seed,JSON.stringify(one.document))
  const manager=await f.open();await manager.seed(seed);await manager.prepare()
  assert.equal(manager.snapshot().revision,1)
  await manager.importOffline(f.release(2).offline);await f.activate(manager)
  await manager.seed(seed);assert.equal(manager.state.highest,2)
  assert.equal(await readFile(seed,'utf8'),JSON.stringify(one.document))
})

test('corrupt pending content rolls back while malformed journals fail without resetting their floor',async t=>{
  const f=await fixture(t),manager=await f.open()
  await manager.importOffline(f.release(1).offline);await f.activate(manager)
  await manager.importOffline(f.release(2).offline)
  await writeFile(join(manager.root,manager.state.pending+'.json'),'{ broken')
  const restarted=await f.open()
  assert.equal((await restarted.prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-1')
  assert.equal(restarted.snapshot().issue,'invalid-pending')
  assert.equal(restarted.state.highest,2)
  const invalid=JSON.stringify({...restarted.state,highest:-1})
  await writeFile(manager.statePath,invalid)
  await assert.rejects(f.open(),{code:'invalid-state'})
  assert.equal(await readFile(manager.statePath,'utf8'),invalid)
})

test('journal write failure leaves the prior receipt and candidate retryable',async t=>{
  const f=await fixture(t),manager=await f.open()
  await manager.importOffline(f.release(1).offline)
  const before=await readFile(manager.statePath,'utf8'),backup=manager.statePath+'.saved'
  await rename(manager.statePath,backup);await mkdir(manager.statePath)
  try { await assert.rejects(manager.prepare());assert.equal(manager.state.trial,null) }
  finally { await rm(manager.statePath,{recursive:true});await rename(backup,manager.statePath) }
  assert.equal(await readFile(manager.statePath,'utf8'),before)
  const restarted=await f.open();await f.activate(restarted);assert.equal(restarted.snapshot().revision,1)
})

test('a linked cache directory is rejected without writing outside the selected home',async t=>{
  const f=await fixture(t),outside=join(f.home,'unrelated')
  await mkdir(outside);await writeFile(join(outside,'keep.txt'),'keep')
  await symlink(outside,join(f.home,'tokenworks'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(f.open(),{code:'unsafe-cache'})
  assert.equal(await readFile(join(outside,'keep.txt'),'utf8'),'keep')
})

test('a data home moved elsewhere behind a link is accepted',async t=>{
  const f=await fixture(t),moved=`${f.home}-moved`,link=`${f.home}-link`
  t.after(()=>Promise.all([rm(link,{force:true}),rm(moved,{recursive:true,force:true})]))
  await mkdir(moved);await symlink(moved,link,process.platform==='win32'?'junction':'dir')
  const updates=await new ConfigurationUpdates({...f.options,home:link}).init()
  assert.equal(updates.snapshot().state,'current')
  assert.equal((await readdir(join(moved,'tokenworks'))).includes('configuration-updates'),true)
})

test('closing waits for the in-flight download and suppresses no unrelated programming error',async t=>{
  const f=await fixture(t),began=Promise.withResolvers(),finished=Promise.withResolvers()
  f.options.fetchImpl=(_url,{signal})=>new Promise((_resolve,reject)=>{
    signal.addEventListener('abort',()=>{finished.resolve();reject(signal.reason)},{once:true});began.resolve()
  })
  const manager=await f.open(),checking=manager.check()
  await began.promise;await assert.rejects(manager.check(),{code:'busy'})
  await manager.close();await finished.promise
  assert.equal((await checking).issue,'cancelled')
  await assert.rejects(manager.check(),{code:'closed'})
  const other=await new ConfigurationUpdates({...f.options,fetchImpl:()=>{throw Error('implementation bug')}}).init()
  await assert.rejects(other.check(),/implementation bug/)
})

test('closing during offline verification prevents the not-yet-started journal commit',async t=>{
  const f=await fixture(t),one=f.release(1),manager=await f.open()
  const verifying=Promise.withResolvers(),release=Promise.withResolvers(),accept=manager.acceptRevision.bind(manager)
  manager.acceptRevision=async(...args)=>{verifying.resolve();await release.promise;return accept(...args)}
  const importing=manager.importOffline(one.offline)
  await verifying.promise
  const closing=manager.close();release.resolve()
  await closing
  assert.equal((await importing).issue,'cancelled')
  const restarted=await f.open()
  assert.equal(restarted.state.highest,0)
  assert.equal(restarted.state.pending,null)
})

test('from revision 5 a manifest must carry an expiry, and an expired one is not adopted online (audit L1)',async t=>{
  const {verifiedManifest,manifestExpired,contentUpdateSource}=await import('../lib/content-update-protocol.mjs')
  const f=await fixture(t),source=contentUpdateSource(f.options.publisher.contentUpdates)
  const future='2099-01-01T00:00:00Z',past='2020-01-01T00:00:00Z'
  // Revisions 1-4 were signed before the field existed.
  assert.equal(verifiedManifest(f.release(4).envelope,source,'stable').revision,4)
  assert.throws(()=>verifiedManifest(f.release(5).envelope,source,'stable'),/缺少有效期/)
  assert.throws(()=>verifiedManifest(f.release(5,{manifestChanges:{expiresAt:'soon'}}).envelope,source,'stable'),/有效期无效/)
  const fresh=f.release(5,{manifestChanges:{expiresAt:future}})
  assert.equal(manifestExpired(verifiedManifest(fresh.envelope,source,'stable')),false)
  assert.equal(manifestExpired({expiresAt:past}),true)
  assert.equal(manifestExpired({}),false)

  // Online: a running revision stays; a newer but expired revision is refused with its own issue code.
  f.release(1)
  const manager=await f.open();await manager.check();await manager.download();await f.activate(manager)
  const stale=f.release(6,{manifestChanges:{expiresAt:past}})
  const refused=await manager.check()
  assert.equal(refused.issue,'expired')
  assert.equal(manager.state.current.split('-')[0],'1')
  // An administrator's offline package is the owner's explicit choice and is still accepted.
  assert.equal((await manager.importOffline(stale.offline)).lastImport,'verified')
  assert.equal(manager.state.pending.split('-')[0],'6')

  // A newer unexpired revision is adopted online as before.
  const g=await fixture(t);g.release(1)
  const other=await g.open();await other.check();await other.download();await g.activate(other)
  g.release(5,{manifestChanges:{expiresAt:future}})
  assert.equal((await other.check()).state,'available')
})

test('a signed configuration can only point at HTTPS school hosts and cannot enable insecure transport (audit L2)',async t=>{
  const {checkConfigurationTargets,contentUpdateSource}=await import('../lib/content-update-protocol.mjs')
  const school=org=>({organizations:[{id:'campus',oidc:{clientId:'x',issuer:'https://id.ustc.edu.cn/oidc'},...org}]})
  const source=contentUpdateSource({...(await fixture(t)).options.publisher.contentUpdates})
  assert.deepEqual(source.hostSuffixes,['.ustc.edu.cn'])
  checkConfigurationTargets(school({brand:{supportURL:'https://llm.ustc.edu.cn',contact:'mailto:help@ustc.edu.cn'}}),source)
  checkConfigurationTargets({...school(),remoteAccess:{relay:'wss://relay.ustc.edu.cn/r'}},source)
  for (const bad of [
    school({oidc:{issuer:'https://id.example.com/oidc'}}),
    school({oidc:{issuer:'http://id.ustc.edu.cn/oidc'}}),
    school({oidc:{issuer:'https://ustc.edu.cn.example.com/oidc'}}),
    school({oidc:{issuer:'https://user:pass@id.ustc.edu.cn/oidc'}}),
    school({allowInsecureDevelopment:true}),
    {...school(),media:{providers:[{baseURL:'https://api.example.com/v1'}]}},
  ]) assert.throws(()=>checkConfigurationTargets(bad,source))
  assert.throws(()=>contentUpdateSource({...source,publicKey:source.publicKey,hostSuffixes:['ustc.edu.cn']}),/hostSuffixes/)

  // Through the updater: such a configuration is not adopted.
  const f=await fixture(t)
  f.release(1,{configuration:school({oidc:{clientId:'x',issuer:'https://id.example.com/oidc'}})})
  const manager=await f.open();await manager.check()
  assert.equal((await manager.download()).issue,'invalid-content')
})
