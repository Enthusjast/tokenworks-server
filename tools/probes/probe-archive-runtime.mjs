// Actual official Host and disk persistence; fresh synthetic sessions only, no credentials or model requests.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,readFile,writeFile,symlink,stat} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'
import {zstdDecompressSync} from 'node:zlib'
import {join,resolve,dirname,sep} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {authenticatedEntryUrl} from './probe-host-compat.mjs'
async function main() {
if (!process.argv[2]) throw Error('Provide the built campus directory')
const build=resolve(process.argv[2])
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const home=await mkdtemp(join(root,'.local/archive-host-probe-'))
process.env.DSH_HOME=home
process.env.DSH_TELEMETRY_DISABLED='1'
const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
const load=name=>import(pathToFileURL(require.resolve(name)).href)
// 0.3.0-rc.1 made ui-slots an `immediately` Client plugin: the package root now exports only the
// empty Host `apply`, and the registry moved to the `./client` bundle, which hands its exports to the
// Web Client through `window.__ModuleLoader__`. Load that shipped artifact the way the browser does.
const registrations=[]
const previousWindow=globalThis.window
globalThis.window={...(previousWindow??{}),__ModuleLoader__:{load:registration=>registrations.push(registration)}}
try { await load('@deepseek-ai/dsh-client-ui-slots/client') } finally {
  if(previousWindow===undefined) delete globalThis.window
  else globalThis.window=previousWindow
}
assert.equal(registrations.length,1,'The ui-slots Client bundle registers exactly one module')
const {SlotCore}=registrations[0].factory(()=>{throw Error('The ui-slots Client bundle must stay dependency-free')})
assert.equal(typeof SlotCore,'function','The ui-slots Client bundle still exports SlotCore')
const slots=new SlotCore()
slots.register({name:'root',children:{'contextMenu.content':{kind:'keyed',scope:'root'}}},()=>null)
const client=await readFile(join(build,'node_modules/@michengai/dsh-archive-manager/lib/client.js'),'utf8')
// Since 1.3.3 the plugin finds the official session menu on its own; the minified name changes between releases, the label does not.
// 1.8.0 minifies it to `$r`, so the name pattern must allow `$`.
const discoveryName=client.match(/e\(([\w$]+),"hostSidebarDeclaresSessionMenu"\)/)?.[1]
const discoveryStart=discoveryName===undefined?-1:client.indexOf('function '+discoveryName+'(){')
const discovery=discoveryStart<0?undefined:client.slice(discoveryStart,client.indexOf('e('+discoveryName+',"hostSidebarDeclaresSessionMenu")'))
assert.ok(discovery,'Published archive client menu discovery is present')
const menuKey='sidebar.workspaces.session.menu.item'
// The bundle keeps the menu key in a minified closure variable (M in 1.3.3, Z in 1.4.1, q in 1.8.0); bind whichever name it uses.
const menuVar=discovery.match(/children\?\.\[([\w$]+)\]/)?.[1]
assert.ok(menuVar,'Published archive client menu discovery names its menu key')
const discover=runInNewContext('('+discovery+')',{r:{slots,get:()=>undefined},[menuVar]:menuKey})
assert.equal(discover(),false)
const menuOwner=slots.register({name:'contextMenu.content',key:'session',children:{[menuKey]:{kind:'list',scope:'root'}}},()=>null)
assert.equal(discover(),true,'Archive client must discover the actual official menu owner')
menuOwner()
assert.equal(discover(),false)
const boot=await load('@deepseek-ai/dsh-app-boot')
const {runProfile}=await load('@deepseek-ai/dsh/profile-boot')
const {createUserMessage}=await load('@deepseek-ai/dsh-llm')
const project=join(home,'profiles/archive')
boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])
for(const [name,target]of[['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],
  ['@michengai/dsh-archive-manager',join(build,'node_modules/@michengai/dsh-archive-manager')]]) {
  const dest=join(project,'node_modules',name);await mkdir(dirname(dest),{recursive:true});await symlink(target,dest,'junction')
}
await writeFile(join(project,'cordis.patch.yml'),JSON.stringify([{insert:[
  {id:'ui-workspace-archive-manager',name:'@michengai/dsh-archive-manager',config:{updater:false}},
]}]))
const installAnchor=require.resolve('@deepseek-ai/dsh/package.json')
const profile=boot.loadProfileDirectory('dsh',project,installAnchor)
const app=await runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'archive',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
try {
  const entry=[...app.ctx.loader.entries()].find(e=>e.id==='include:ui-workspace-archive-manager')
  assert.equal(entry?.fiber?.state,2,'Archive plugin must activate in the official Host')
  // Since 1.3.3 no self-updater ships: the route must not exist even for a signed-in client.
  const origin=app.ctx.webServer.getOrigin()
  // 0.3 moved the signed login URL into host-authentication-token (webserver/entry-url).
  const login=await fetch(authenticatedEntryUrl(app.ctx,origin+'/'),{redirect:'manual'})
  assert.equal(login.status,303)
  const cookie=login.headers.get('set-cookie').split(';',1)[0]
  await login.body?.cancel()
  for(const method of ['GET','POST']) {
    const response=await fetch(origin+'/api/michengai/dsh-archive-manager/update',{method,headers:{cookie}})
    assert.equal(response.status,404)
    await response.body?.cancel()
  }
  const workspace=join(home,'synthetic-workspace');await mkdir(workspace)
  const registry=app.ctx.workspaceRegistry
  await registry.create(workspace)
  const userMessage=createUserMessage({content:[{type:'text',text:'Synthetic archive test TW-ARCHIVE-20261104'}],source:{kind:'user'}})
  let session
  if(typeof app.ctx.sessions?.create==='function'){
    session=app.ctx.sessions.create('archive-synthetic-test',{meta:{cwd:workspace}})
    session.append('turn/start',{turn:1})
    session.append('user/message',userMessage,{surfaceOp:'append'})
    session.append('turn/end',{turn:1,reason:{kind:'completed'}})
    const persisted=await app.ctx.sessionPersistence.create(session.header)
    try { await persisted.append(session.snapshotEvents()); await persisted.flush() } finally { await persisted.close() }
    await app.ctx.sessions.flush(session)
  } else {
    // DSH 0.3 removed SessionStore.create (upgrade guide session-construction-data): store the log directly,
    // as an imported Session would be, and let the archive plugin find it on disk.
    const {SESSION_FORMAT_VERSION}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session')))
    const time=Date.now(),header={version:SESSION_FORMAT_VERSION,id:'archive-synthetic-test',createdAt:time,cwd:workspace,isSeeded:false}
    const events=[{type:'turn/start',data:{turn:1}},{type:'user/message',data:userMessage,surfaceOp:'append'},{type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}]
      .map((event,seq)=>({...event,seq,time:time+seq}))
    const persisted=await app.ctx.sessionPersistence.create(header)
    try { await persisted.append(events); await persisted.flush() } finally { await persisted.close() }
    session={id:header.id,header}
  }
  assert.ok((await registry.setSessionFavorite({sessionId:session.id,favorite:true})).favoriteSessionIds.includes(session.id))
  await registry.archiveSession(session.id)
  assert.ok(registry.archivedSessionIds.includes(session.id))
  assert.ok((await registry.archivedSessionMetadata()).items.some(row=>row.sessionId===session.id))
  const search=await registry.searchArchivedContent({sessionIds:[session.id],query:'TW-ARCHIVE-20261104'})
  assert.deepEqual(search.failures,[])
  assert.equal(search.items.length,1)
  await registry.previewArchivedSession({sessionId:session.id,query:'TW-ARCHIVE-20261104'})
  await registry.unarchiveSession(session.id)
  assert.ok(!registry.archivedSessionIds.includes(session.id))
  const location=app.ctx.sessionPersistence.locate(session.header)
  assert.ok((await stat(location.path)).isFile())
  assert.ok(resolve(location.path).startsWith(home+sep), 'Delete only a session inside the fresh isolated probe home')
  const targetPath=join(home,'synthetic-target');await mkdir(targetPath)
  const target=await registry.create(targetPath)
  const targetLocation=app.ctx.sessionPersistence.locate({...session.header,cwd:targetPath})
  assert.ok(resolve(targetLocation.path).startsWith(home+sep), 'Move only into the fresh isolated probe home')
  assert.equal((await registry.moveSessionToWorkspace({sessionId:session.id,targetWorkspaceId:target.id})).moved,true)
  assert.equal((await app.ctx.sessionPersistence.stat(session.id)).header.cwd,targetPath)
  assert.equal(app.ctx.sessions.get(session.id),undefined)
  assert.deepEqual(await registry.deleteSession(session.id),{deleted:true})
  assert.equal(await app.ctx.sessionPersistence.stat(session.id),undefined)
  assert.equal(app.ctx.sessions.get(session.id),undefined)
  // 1.4.1 refuses a cross-directory move while the host holds the session. 1.8.0 releases Agents whose
  // creation it observed and resumes them in the target afterwards (sessionController.resolveAgent);
  // archive-official-lifecycle-v3 retires any other idle Agent first. Either way the log moves.
  const live=await app.ctx.agents.create({sessionId:'archive-live-agent',meta:{cwd:workspace}})
  try {
    live.agent.session.append('user/message',createUserMessage({content:[{type:'text',text:'Synthetic live move'}],source:{kind:'user'}}),{surfaceOp:'append'})
    await app.ctx.sessions.flush(live.agent.session)
    await registry.moveSessionToWorkspace({sessionId:live.agent.id,targetWorkspaceId:target.id})
    const resumed=app.ctx.agents.get(live.agent.id)
    if(resumed===undefined){
      const writer=await app.ctx.sessionPersistence.open(live.agent.id,'write')
      try {assert.equal(writer.header.cwd,targetPath)} finally {await writer.close()}
    } else {
      assert.notEqual(resumed,live.agent,'The moved session must not keep the pre-move Agent')
      assert.equal(resumed.session.header.cwd,targetPath)
    }
    assert.equal((await app.ctx.sessionPersistence.stat(live.agent.id)).header.cwd,targetPath)
  } finally {await live.dispose()}
  const entered=Promise.withResolvers(),canceled=Promise.withResolvers()
  const parent=await app.ctx.agents.create({sessionId:'archive-active-parent',meta:{cwd:workspace},
    agentOptions:{provider:'archive-probe',model:'synthetic'},setup(agentCtx){
      agentCtx.on('agent/pre-step',async ({signal})=>{
        signal.addEventListener('abort',()=>canceled.resolve(),{once:true})
        entered.resolve()
        await canceled.promise
        return {kind:'reject'}
      })
    }})
  const child=await app.ctx.agents.create({sessionId:'archive-active-child',meta:{cwd:workspace,parentSession:parent.agent.id,origin:'subagent'}})
  const fork=await app.ctx.agents.create({sessionId:'archive-independent-fork',meta:{cwd:workspace,parentSession:parent.agent.id}})
  try {
    for(const handle of [child,fork]){
      handle.agent.session.append('user/message',createUserMessage({content:[{type:'text',text:'Synthetic child or independent fork'}],source:{kind:'user'}}),{surfaceOp:'append'})
      await app.ctx.sessions.flush(handle.agent.session)
    }
    parent.agent.followup(createUserMessage({content:[{type:'text',text:'Synthetic active turn; no model call'}],source:{kind:'user'}}))
    await entered.promise
    assert.equal(parent.agent.status,'running')
    await assert.rejects(registry.moveSessionToWorkspace({sessionId:parent.agent.id,targetWorkspaceId:target.id}),/运行/)
    assert.equal(parent.agent.status,'running','Refused move must leave the active turn intact')
    await registry.deleteSession(parent.agent.id)
    for(const handle of [parent,child]){
      assert.equal(app.ctx.agents.get(handle.agent.id)===undefined,true,'Deleted Agent must leave the live registry')
      assert.equal(await app.ctx.sessionPersistence.stat(handle.agent.id),undefined)
    }
    assert.ok(await app.ctx.sessionPersistence.stat(fork.agent.id),'Independent fork must survive parent deletion')
    assert.equal(app.ctx.agents.get(fork.agent.id)===fork.agent,true)
  } finally {canceled.resolve();await Promise.all([parent.dispose(),child.dispose(),fork.dispose()])}
  const failing=await app.ctx.agents.create({sessionId:'archive-disposal-failure',meta:{cwd:workspace}})
  failing.agent.session.append('user/message',createUserMessage({content:[{type:'text',text:'Preserve this synthetic record on teardown failure'}],source:{kind:'user'}}),{surfaceOp:'append'})
  await app.ctx.sessions.flush(failing.agent.session)
  failing.agent.cancel=()=>{throw Error('synthetic teardown failure')}
  await assert.rejects(registry.deleteSession(failing.agent.id),/synthetic teardown failure/)
  assert.ok(await app.ctx.sessionPersistence.stat(failing.agent.id),'Failed teardown must not remove stored history')
  await assert.rejects(failing.dispose(),/synthetic teardown failure/)
  const rollback=await app.ctx.agents.create({sessionId:'archive-move-rollback',meta:{cwd:workspace}})
  rollback.agent.session.append('user/message',createUserMessage({content:[{type:'text',text:'Restore this synthetic record on move failure'}],source:{kind:'user'}}),{surfaceOp:'append'})
  await app.ctx.sessions.flush(rollback.agent.session)
  const originalPath=app.ctx.sessionPersistence.locate(rollback.agent.session.header).path
  const originalBytes=await readFile(originalPath)
  const attach=target.attachSession
  target.attachSession=async ()=>{throw Error('synthetic target attachment failure')}
  try {
    await assert.rejects(registry.moveSessionToWorkspace({sessionId:rollback.agent.id,targetWorkspaceId:target.id}),/synthetic target attachment failure/)
    // 0.3 records a resume marker (`session/end-seed`) when the Host re-resumes the Agent it released for
    // the attempt (agent-loop resume opens the stored log in restore mode). The pre-move log must therefore
    // survive as an exact byte prefix, and only that official marker may follow it.
    const restored=await readFile(originalPath)
    assert.deepEqual(restored.subarray(0,originalBytes.length),originalBytes,'Move rollback must preserve the exact transcript')
    const resumeFrame=restored.subarray(originalBytes.length)
    if(resumeFrame.length>0) {
      const appended=zstdDecompressSync(resumeFrame).toString('utf8').trim().split('\n').map(line=>JSON.parse(line))
      assert.ok(appended.length>0,'A resume frame must carry the resume marker')
      for(const event of appended) assert.deepEqual([event.type,event.data],['session/end-seed',{}],'Only the official resume marker may follow the preserved transcript')
    }
    assert.equal((await app.ctx.sessionPersistence.stat(rollback.agent.id)).header.cwd,workspace)
  } finally {target.attachSession=attach;await rollback.dispose()}
  const cascadeParent=await app.ctx.agents.create({sessionId:'archive-cascade-failure-parent',meta:{cwd:workspace}})
  const cascadeChild=await app.ctx.agents.create({sessionId:'archive-cascade-failure-child',meta:{cwd:workspace,parentSession:cascadeParent.agent.id,origin:'subagent'}})
  for(const handle of [cascadeParent,cascadeChild]){
    handle.agent.session.append('user/message',createUserMessage({content:[{type:'text',text:'Retain parent if child cannot be deleted'}],source:{kind:'user'}}),{surfaceOp:'append'})
    await app.ctx.sessions.flush(handle.agent.session)
  }
  cascadeChild.agent.cancel=()=>{throw Error('synthetic child teardown failure')}
  await assert.rejects(registry.deleteSession(cascadeParent.agent.id),/synthetic child teardown failure/)
  assert.ok(await app.ctx.sessionPersistence.stat(cascadeParent.agent.id),'Failed child deletion must retain the parent history')
  assert.ok(await app.ctx.sessionPersistence.stat(cascadeChild.agent.id),'Failed child deletion must retain the child history')
  await cascadeParent.dispose()
  await assert.rejects(cascadeChild.dispose(),/synthetic child teardown failure/)
  console.log('ARCHIVE_OFFICIAL_HOST_READY: no updater route; menu discovery; disk operations; live Agent move; running move refusal; active parent/child deletion with independent fork retained; teardown failure preserves history')
} finally {await app.shutdown.shutdown(0)}
}

await main().then(() => process.exit(0), error => {
  console.error(error)
  process.exit(1)
})
