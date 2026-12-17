// Real official Loader/Gateway, observations and persistence; synthetic events, no model or credentials.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,writeFile,readFile,symlink} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const marker='TW-ACTIVITY-PRIVATE-SYNTHETIC-20261104'

async function main(){
 if(!process.argv[2])throw Error('Provide the built campus directory')
 const build=resolve(process.argv[2]),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
 if(process.env.DSH_PROBE_PHASE==='restart')return await restartPhase(root)
 const home=await mkdtemp(join(root,'.local/activity-host-probe-'))
 process.env.DSH_HOME=home
 process.env.DSH_TELEMETRY_DISABLED='1'
 const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
 const load=name=>import(pathToFileURL(require.resolve(name)).href)
 const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
 const {createUserMessage}=await load('@deepseek-ai/dsh-llm')
 const {buildSessionHeader,checkSessionLog}=await load('@deepseek-ai/dsh-session')
 const {ArraySessionData,buildForkCreation}=await load('@deepseek-ai/dsh-session-data')
 const project=join(home,'profiles/activity'),name='@chatecnu-work/dsh-activity-insights-native'
 boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])
 for(const [id,target]of[['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],[name,join(build,'node_modules',name)]]){
  const dest=join(project,'node_modules',id);await mkdir(dirname(dest),{recursive:true});await symlink(target,dest,'junction')
 }
 await writeFile(join(project,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'activity-insights',name}]}]))
 const installAnchor=require.resolve('@deepseek-ai/dsh/package.json'),profile=boot.loadProfileDirectory('dsh',project,installAnchor)
 const options={environment:boot.loadLayeredEnv('dsh'),profile:'activity',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']}
 const app=await runProfile(options)
 try{
  assert.equal([...app.ctx.loader.entries()].find(e=>e.id==='include:activity-insights')?.fiber?.state,2)
  assert.ok(app.ctx.activityInsights.store.filename.startsWith(home))
  const owner=app.ctx.connection.createPeer({principal:{kind:'owner'}})
  const guest=app.ctx.connection.createPeer({principal:{kind:'activity-probe-guest',id:'synthetic'}})
  const call=(method,args={},peer=owner)=>app.ctx.typertGateway.invoke({peer,namespace:'activityInsights',method,args})
  const request=JSON.stringify({timeZone:'Asia/Shanghai',refresh:true})
  await assert.rejects(call('snapshot',{request},guest),{code:'remote-access/denied'})
  await assert.rejects(call('snapshot',{request:'[]'}))
  assert.equal((await call('snapshot',{request})).totals.chats,0)
  const workspace=join(home,'workspace');await mkdir(workspace)
  // 0.3 Host entry: writable Session data from ctx.sessionData, then the Store's own prepare/enter/announce lifecycle.
  const publish=data=>{
   const session=app.ctx.sessions.prepare(data,{mode:'create'})
   app.ctx.sessions.enter(session);app.ctx.sessions.announce(session)
   return session
  }
  const createSession=async(id,meta)=>publish(await app.ctx.sessionData.create(buildSessionHeader(id,meta)))
  const source=await createSession('activity-parent',{cwd:workspace})
  const append=(session,turn)=>{
   session.append('turn/start',{turn})
   session.append('user/message',createUserMessage({content:[{type:'text',text:marker}],source:{kind:'user'}}),{surfaceOp:'append'})
   session.append('turn/end',{turn,reason:{kind:'completed'}})
  }
  append(source,1)
  // 0.3 persists every provider-created Session, so the fork child stays an in-memory log: only the source survives the restart.
  const fork=buildForkCreation(source.readonlyView(),'activity-fork',{at:source.seq-1})
  const child=publish(new ArraySessionData(
   checkSessionLog('activity-fork',fork.header,fork.options.seed,fork.options.inheritedEventCount,'snapshot'),app.ctx.sessionData))
  assert.equal((await call('snapshot',{request})).totals.userMessages,1,'Inherited events must be excluded')
  append(child,2)
  let result=await call('snapshot',{request})
  assert.equal(result.totals.userMessages,2)
  assert.equal(result.totals.chats,2)
  assert.equal(result.skippedSessions,0)
  assert.equal(result.activity.length,365)
  assert.equal(JSON.stringify(result).includes(marker),false)
  append(source,2)
  result=await call('snapshot',{request})
  assert.equal(result.totals.userMessages,3)
  assert.equal((await call('progress')).state,'ready')
  await app.ctx.sessions.flush(source)
 }finally{await app.shutdown.shutdown(0)}
 // A cold restart is a new process. Re-entering runProfile in this one trips an unrelated
 // 0.3 client-modules composition race for the campus package's built client bundle.
 await new Promise((accept,reject)=>{
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),build],{env:{...process.env,DSH_PROBE_PHASE:'restart'},stdio:'inherit'})
  child.on('error',reject)
  child.on('exit',code=>code===0?accept():reject(Error(`cold restart phase exited with ${String(code)}`)))
 })
}

async function restartPhase(root){
 const home=process.env.DSH_HOME
 if(home===undefined)throw Error('The cold restart phase needs the DSH_HOME of the live phase')
 process.env.DSH_TELEMETRY_DISABLED='1'
 const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
 const load=name=>import(pathToFileURL(require.resolve(name)).href)
 const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
 const project=join(home,'profiles/activity')
 const installAnchor=require.resolve('@deepseek-ai/dsh/package.json'),profile=boot.loadProfileDirectory('dsh',project,installAnchor)
 const options={environment:boot.loadLayeredEnv('dsh'),profile:'activity',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']}
 const restarted=await runProfile(options)
 try{
  const service=restarted.ctx.activityInsights
  const value=await service.snapshot(JSON.stringify({timeZone:'Asia/Shanghai',refresh:true}))
  assert.equal(value.totals.userMessages,2)
  assert.equal(value.totals.chats,1)
  assert.equal(value.skippedSessions,0)
  const cache=await readFile(service.store.filename,'utf8')
  assert.equal(cache.includes(marker),false)
  assert.equal(cache.includes(workspaceMarker(home)),false)
  await service.snapshot(JSON.stringify({timeZone:'Asia/Shanghai',refresh:true}))
  const progress=await service.progress()
  assert.equal(progress.reusedSessions,1)
  assert.equal(progress.updatedSessions,0)
  console.log('ACTIVITY_OFFICIAL_READY: real Loader/Gateway, guest denial, immutable observations, fork exclusion, live append, cold restart, unchanged revision reuse and content-free cache. Synthetic events; real UI acceptance separate.')
 }finally{await restarted.shutdown.shutdown(0)}
}
function workspaceMarker(home){return join(home,'workspace')}
await main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)})
