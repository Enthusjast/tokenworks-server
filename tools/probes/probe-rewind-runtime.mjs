// Real official profile, Agent, editor, command registry and disk; no model or credentials.
import assert from 'node:assert/strict'
import {authenticatedEntryUrl} from './probe-host-compat.mjs'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,writeFile,readFile,readdir,symlink,stat} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

async function main(){
if(!process.argv[2])throw Error('Provide the built campus directory')
const build=resolve(process.argv[2]),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const home=await mkdtemp(join(root,'.local/rewind-host-probe-'))
process.env.DSH_HOME=home
process.env.DSH_TELEMETRY_DISABLED='1'
const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
const load=name=>import(pathToFileURL(require.resolve(name)).href)
const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
const {createUserMessage}=await load('@deepseek-ai/dsh-llm')
const project=join(home,'profiles/rewind')
boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])
for(const [name,target]of[['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],['dsh-rewind-plugin',join(build,'node_modules/dsh-rewind-plugin')]]){
 const dest=join(project,'node_modules',name);await mkdir(dirname(dest),{recursive:true});await symlink(target,dest,'junction')
}
await writeFile(join(project,'cordis.patch.yml'),JSON.stringify([{insert:[
 {id:'dsh-rewind-plugin',name:'dsh-rewind-plugin',config:{autoCleanupEnabled:true,autoCleanupMaxAgeDays:30}},
]},{id:'tool-fs',disabled:false}]))
const installAnchor=require.resolve('@deepseek-ai/dsh/package.json')
const profile=boot.loadProfileDirectory('dsh',project,installAnchor)
const app=await runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'rewind',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
try{
 const entry=[...app.ctx.loader.entries()].find(e=>e.id==='include:dsh-rewind-plugin')
 assert.equal(entry?.fiber?.state,2,'Rewind must activate in official Host')
 const workspace=join(home,'synthetic-workspace');await mkdir(workspace)
 const handle=await app.ctx.agents.create({sessionId:'rewind-official-probe',meta:{cwd:workspace}})
 const agent=handle.agent,session=agent.session,signal=new AbortController().signal
 try{
  // 0.28.0 registers no Host commands: /rewind and /undo are client contributions and
  // /snapshot-auto-cleanup (with its settings writer that dropped "off") is gone.
  for(const name of ['rewind','undo','snapshot-auto-cleanup'])assert.equal(app.ctx.commands.find(agent,name),undefined,`Host command /${name} must not be registered by the plugin`)
  const {agentEvents}=await load('@deepseek-ai/dsh-agent')
  let step=0
  // The Agent loop proposes each user message through agent/pre-step; the plugin takes its checkpoint there.
  const append=async text=>{
   const event=session.append('user/message',createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}),{surfaceOp:'append'})
   const messages=[event.data]
   await agentEvents(app.ctx,agent).waterfall('agent/pre-step',{modelSelection:{provider:'probe',model:'probe'},messages,turn:++step,step:1,signal},()=>Promise.resolve({kind:'enter',messages}))
   return event
  }
  const retained=await append('Synthetic turn retained by rewind')
  const target=await append('Synthetic turn reverted by rewind')
  const existing=join(workspace,'existing.txt'),created=join(workspace,'created.txt')
  await writeFile(existing,'before synthetic edit\n')
  let call=0
  const tool=async (name,args)=>{
   const result=(await app.ctx.tools.execute({calls:[{type:'tool-call',id:`rewind-${++call}`,name,arguments:JSON.stringify(args)}],agent,signal})).results[0].result
   assert.equal(result.isError,false,JSON.stringify(result))
  }
  await tool('read',{file_path:existing})
  await tool('edit',{file_path:existing,old_string:'before synthetic edit',new_string:'after synthetic edit'})
  await tool('write',{file_path:created,content:'created synthetic file'})
  // 0.28.0 also tracks apply_patch (default-on since DSH 0.2.3-alpha.2).
  const patched=join(workspace,'patched.txt')
  await tool('apply_patch',{input:'*** Begin Patch\n*** Add File: patched.txt\n+patched synthetic file\n*** End Patch\n'})
  assert.equal(await readFile(patched,'utf8'),'patched synthetic file\n')
  assert.equal(await readFile(existing,'utf8'),'after synthetic edit\n')
  const origin=app.ctx.webServer.getOrigin()
  const query=(endpoint,payload,cookie)=>fetch(`${origin}/api/dsh-rewind/${endpoint}`,{
   method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(payload),
  })
  for(const endpoint of ['v1/preview','v1/commit']){
   const unauthenticated=await query(endpoint,{sessionId:session.id,seq:target.seq,headSeq:session.seq-1,mode:'both'})
   assert.equal(unauthenticated.status,401,`Rewind ${endpoint} route must be registered and require authentication`)
   await unauthenticated.body?.cancel()
  }
  // 0.3.0-rc.1 keeps the browser token inside host-authentication-token and publishes the login URL through webserver/entry-url.
  const loginUrl=authenticatedEntryUrl(app.ctx,origin+'/')
  const login=await fetch(loginUrl,{redirect:'manual'})
  assert.equal(login.status,303)
  const cookie=login.headers.get('set-cookie').split(';',1)[0]
  await login.body?.cancel()
  const raw=async(endpoint,payload)=>{
   const response=await query(endpoint,payload,cookie)
   return {status:response.status,body:await response.json()}
  }
  const api=async(endpoint,payload)=>{
   const {status,body}=await raw(endpoint,payload)
   assert.equal(status,200,JSON.stringify(body))
   return body
  }
  const crossSite=await fetch(`${origin}/api/dsh-rewind/v1/commit`,{
   method:'POST',headers:{'content-type':'application/json',cookie,origin:'https://cross-site.invalid'},
   body:JSON.stringify({sessionId:session.id,seq:target.seq,headSeq:session.seq-1,mode:'both'}),
  })
  assert.notEqual(crossSite.status,200,'A cross-site commit is refused by the host')
  await crossSite.body?.cancel()
  assert.equal(await readFile(existing,'utf8'),'after synthetic edit\n')
  const preview=await api('v1/preview',{sessionId:session.id,seq:target.seq})
  assert.equal(preview.ok,true,JSON.stringify(preview))
  assert.equal(preview.value.files.available,true,JSON.stringify(preview))
  assert.deepEqual(preview.value.files.changes.map(item=>item.path).sort(),[existing,created,patched].sort())
  assert.equal(preview.value.withdraw.text,'Synthetic turn reverted by rewind')
  // 0.28.0: the message action targets by durable message id instead of seq.
  const byId=await api('v1/preview',{sessionId:session.id,messageId:target.data.id})
  assert.deepEqual(byId.value.files.changes.map(item=>item.path).sort(),[existing,created,patched].sort())
  const both=await raw('v1/preview',{sessionId:session.id,seq:target.seq,messageId:target.data.id})
  assert.equal(both.status,400)
  const candidates=await api('candidates',{sessionId:session.id})
  assert.equal(candidates.ok,true,JSON.stringify(candidates))
  assert.ok(candidates.value.candidates.some(item=>item.seq===target.seq))
  const invalidPreview=await raw('v1/preview',{sessionId:session.id,seq:'invalid'})
  assert.equal(invalidPreview.status,400)
  assert.equal(invalidPreview.body.error.code,'bad-request')
  const commit=payload=>raw('v1/commit',{sessionId:session.id,seq:target.seq,mode:'both',...payload})
  const stale=await commit({headSeq:preview.value.headSeq-1})
  assert.equal(stale.status,409)
  assert.equal(stale.body.error.code,'head-changed')
  assert.ok(session.surface.nodes.includes(target.seq),'A stale head changes nothing')
  assert.equal(await readFile(existing,'utf8'),'after synthetic edit\n')
  const {SnapshotStore}=await import(pathToFileURL(join(build,'node_modules/dsh-rewind-plugin/lib/index.js')))
  const preserveCurrent=SnapshotStore.prototype.preserveCurrent
  assert.equal(typeof preserveCurrent,'function','The adapted package keeps pre-restore copies')
  SnapshotStore.prototype.preserveCurrent=async()=>{throw Error('synthetic preserve failure')}
  try{
   const rejected=await commit({headSeq:session.seq-1})
   assert.equal(rejected.status,500)
   assert.equal(rejected.body.ok,false)
   assert.match(rejected.body.error.message,/synthetic preserve failure/)
   assert.ok(session.surface.nodes.includes(target.seq),'Failed restore leaves the selected turn available for retry')
   assert.equal(await readFile(existing,'utf8'),'after synthetic edit\n')
   assert.equal(await readFile(created,'utf8'),'created synthetic file')
   assert.equal(await readFile(patched,'utf8'),'patched synthetic file\n')
  }finally{SnapshotStore.prototype.preserveCurrent=preserveCurrent}
  const observed=new Map()
  const stopObserving=app.ctx.on('fs/observed',(path,state,actor)=>{
   if(actor.agent===agent)observed.set(path.displayPath,state)
  },{global:true})
  const before=session.snapshotEvents()
  const rewind=await api('v1/commit',{sessionId:session.id,seq:target.seq,headSeq:session.seq-1,mode:'both'})
  assert.equal(rewind.value.conversation?.rewound,true,JSON.stringify(rewind))
  assert.equal(rewind.value.files?.applied,true,JSON.stringify(rewind))
  assert.deepEqual(rewind.value.files.failed,[])
  assert.ok(session.surface.nodes.includes(retained.seq))
  assert.ok(!session.surface.nodes.includes(target.seq))
  assert.deepEqual(session.snapshotEvents().slice(0,before.length),before,'Rewind preserves the original append-only history')
  assert.equal(await readFile(existing,'utf8'),'before synthetic edit\n','Official editor changes must be restored')
  await assert.rejects(stat(created),{code:'ENOENT'})
  await assert.rejects(stat(patched),{code:'ENOENT'})
  stopObserving()
  for(const path of [existing,created,patched]){
   const info=await app.ctx.fs.stat(await app.ctx.fs.resolve(path))
   assert.deepEqual(observed.get(path),info===undefined?{kind:'absent'}:{kind:'present',version:info.version},'Restore refreshes file observations from actual disk')
  }
  const sets=await readdir(join(home,'rewind-snapshots',session.id,'pre-restore'))
  assert.equal(sets.length,1,'One pre-restore set is kept for the successful restore')
  const kept=(await readFile(join(home,'rewind-snapshots',session.id,'pre-restore',sets[0],'index.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line).path)
  assert.deepEqual(kept.sort(),[existing,created,patched].sort())
  const invalid=await raw('v1/commit',{sessionId:session.id,seq:999999,headSeq:session.seq-1,mode:'both'})
  assert.equal(invalid.status,404)
  assert.equal(invalid.body.error.code,'target-missing')
  await app.ctx.sessions.flush(session)
  console.log('REWIND_OFFICIAL_HOST_READY: authenticated HTTP preview, commit and candidates; unauthenticated, cross-site, stale-head and invalid payload refused; no Host commands; apply_patch tracked; message-id target; failed pre-restore copy preserves files and conversation; retry restores files, keeps pre-restore copies, refreshes observations and rewinds surface; history retained; invalid target refused')
 }finally{await handle.dispose()}
}finally{await app.shutdown.shutdown(0)}
}
await main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)})
