// Exercise the built importer through the official Loader/Gateway with synthetic files only.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,writeFile,readFile,symlink} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),build=resolve(process.argv[2])
const fixture=await mkdtemp(join(root,'.local/workbench-host-')),home=join(fixture,'target'),source=join(fixture,'old')
await mkdir(home)
process.env.DSH_HOME=home;process.env.DSH_TELEMETRY_DISABLED='1'
const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
const load=name=>import(pathToFileURL(require.resolve(name)))
const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
const {Context}=await load('@deepseek-ai/cordis')
const {MemorySessionDataService,createUnpublishedSession}=await load('@deepseek-ai/dsh-agent-loop-testkit')
const {createUserMessage,createAssistantMessage,createSystemMessage,LlmAdapter}=await load('@deepseek-ai/dsh-llm')
const {openImportStore}=await import('../../edition/plugins/workbench-native/lib/data-import.js')
const project=join(home,'profiles/import'),name='@eduwork/workbench-native',inventoryName='@chatecnu-work/dsh-component-inventory-native'
boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])
for(const [id,target] of [['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],[name,join(build,'node_modules',name)],[inventoryName,join(build,'node_modules',inventoryName)]]){
  const destination=join(project,'node_modules',id);await mkdir(dirname(destination),{recursive:true});await symlink(target,destination,'junction')
}
await writeFile(join(project,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'tokenworks-component-inventory',name:inventoryName},{id:'eduwork-workbench-native',name}]}]))
const installAnchor=require.resolve('@deepseek-ai/dsh/package.json')
const start=()=>runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'import',resolvedProfile:{profile:boot.loadProfileDirectory('dsh',project,installAnchor),installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
const workspace=join(source,'TW-MERGE-20261104'),sourceHome=join(source,'data/dsh'),attachment=join(sourceHome,'attachments/acceptance.txt')
await mkdir(workspace,{recursive:true});await mkdir(dirname(attachment),{recursive:true})
await writeFile(attachment,'TW-MERGE-ATTACHMENT-20261104\n')
await writeFile(join(workspace,'acceptance.md'),'# TW-MERGE-20261104\n\nThis is a synthetic migration acceptance file.\n')
await writeFile(join(source,'release.json'),JSON.stringify({version:'0.2.108-synthetic'}))
const sessionId='tw-merge-system-20261104'
// 0.3 has no Session.create: a detached log comes from writable Session data of a
// provider, so a bare Context mints the source log before any app starts.
const sessionContext=new Context()
await sessionContext.plugin(MemorySessionDataService)
const session=await createUnpublishedSession(sessionContext,{id:sessionId,meta:{createdAt:Date.now(),cwd:workspace,delegationDepth:0,agentPreset:'standard'}})
session.append('turn/start',{turn:1})
session.append('step/start',{turn:1,step:1})
// Agent histories reserve their first surface node for the system prompt, even empty.
session.append('system/message',{turn:1,step:1,message:createSystemMessage('')},{surfaceOp:'append'})
session.append('user/message',createUserMessage({content:[{type:'text',text:'TW-MERGE-20261104：请保留这条合成历史会话及验收附件。'}],source:{kind:'user'}}),{surfaceOp:'append'})
session.append('assistant/message',{turn:1,step:1,message:createAssistantMessage({content:[{type:'text',text:`这是一条合成回复，用于验收旧会话合并。\n\n[验收附件](${attachment.replaceAll('\\','/')})\n\n[工作区说明](acceptance.md)`}],source:{provider:'synthetic',model:'migration-fixture'}}),stream:[]},{surfaceOp:'append'})
session.append('step/end',{turn:1,step:1})
session.append('turn/end',{turn:1,reason:{kind:'completed'}})
const src=await openImportStore(join(sourceHome,'sessions'))
try {
  const handle=await src.persistence.create(session.header)
  try{await handle.append(session.snapshotEvents());await handle.flush()}finally{await handle.close()}
}finally{await src.close();await sessionContext.fiber.dispose()}
let app=await start(),owner,guest,finalStatus
try{
  assert.equal([...app.ctx.loader.entries()].find(row=>row.id==='include:eduwork-workbench-native')?.fiber?.state,2)
  owner=app.ctx.connection.createPeer({principal:{kind:'owner'}})
  guest=app.ctx.connection.createPeer({principal:{kind:'import-probe-guest',id:'synthetic'}})
  const call=(method,args={},peer=owner)=>app.ctx.typertGateway.invoke({peer,namespace:'workbench',method,args})
  for(const method of ['inspectImport','importData','cancelImport','importStatus','exportDiagnostics'])
    await assert.rejects(call(method,method==='inspectImport'?{source}:method==='importData'?{jobId:'00000000-0000-4000-8000-000000000000'}:{},guest),{code:'remote-access/denied'})
  await assert.rejects(call('inspectImport',{source:''}))
  assert.equal((await call('importStatus')).state,'idle')
  const diagnostic=await call('exportDiagnostics')
  assert.match(diagnostic.filename,/^TokenWorks-diagnostics-/u)
  assert.equal(Buffer.from(diagnostic.archive,'base64').readUInt32LE(),0x04034b50)
  assert.equal(JSON.parse(diagnostic.report).privacy.includesCredentialStore,false)
  await call('inspectImport',{source});await app.ctx.workbench.importer.running
  const ready=await call('importStatus')
  assert.equal(ready.state,'ready',JSON.stringify(ready));assert.equal(ready.total,1)
  assert.equal(await app.ctx.sessionPersistence.stat(sessionId),undefined)
  await assert.rejects(call('importData',{jobId:'00000000-0000-4000-8000-000000000000'}))
  await call('importData',{jobId:ready.id});await app.ctx.workbench.importer.running
  finalStatus=await call('importStatus')
  assert.equal(finalStatus.imported,1,JSON.stringify(finalStatus));assert.equal(finalStatus.warnings.length,0)
  const imported=await app.ctx.sessionPersistence.open(sessionId,'read')
  try{
    assert.notEqual(imported.header.cwd,workspace)
    assert.match(await readFile(join(imported.header.cwd,'acceptance.md'),'utf8'),/TW-MERGE-20261104/)
    assert.ok(app.ctx.workspaceRegistry.list().some(row=>row.sessionIds.includes(sessionId)))
    const assistant=(await imported.read()).events.find(row=>row.type==='assistant/message').data.message.content[0].text
    const path=assistant.match(/\[验收附件\]\(([^)]+)\)/)[1]
    assert.notEqual(path,attachment.replaceAll('\\','/'))
    assert.equal(await readFile(path,'utf8'),'TW-MERGE-ATTACHMENT-20261104\n')
  }finally{await imported.close()}
  assert.ok(JSON.parse(await readFile(join(finalStatus.backup,'snapshot.json'),'utf8')).length >= 3)
  await call('inspectImport',{source});await app.ctx.workbench.importer.running
  await call('importData',{jobId:(await call('importStatus')).id});await app.ctx.workbench.importer.running
  assert.equal((await call('importStatus')).skipped,1)
  class SyntheticAdapter extends LlmAdapter {
    async resolveModel(provider,id){return {provider,id,name:id}}
    async *stream(){
      const text='TW-MERGE-CONTINUED'
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  }
  const unregister=app.ctx.llm.registerAdapter(['import-probe'],new SyntheticAdapter())
  const live=await app.ctx.agents.resume({resumeSessionId:sessionId,agentOptions:{provider:'import-probe',model:'synthetic'}})
  try {
    live.agent.followup(createUserMessage({content:[{type:'text',text:'Continue imported synthetic history.'}],source:{kind:'user'}}))
    await live.agent.whenIdle()
  } finally {await live.dispose();unregister()}
}finally{await owner?.dispose();await guest?.dispose();await app.shutdown.shutdown(0)}
app=await start()
try{
  assert.ok(await app.ctx.sessionPersistence.stat(sessionId))
  assert.ok(app.ctx.workspaceRegistry.list().some(row=>row.sessionIds.includes(sessionId)))
  const continued=await app.ctx.sessionPersistence.open(sessionId,'read')
  try {
    const {events}=await continued.read()
    assert.ok(events.some(row=>row.type==='assistant/message' && row.data.message.content.some(block=>block.type==='text' && block.text==='TW-MERGE-CONTINUED')))
  } finally {await continued.close()}
}finally{await app.shutdown.shutdown(0)}
const report={success:true,scope:'actual official Loader/Gateway/Agent/persistence; synthetic model, conversation and files; no school model',fixture,home,source,sessionId,backup:finalStatus.backup,checks:['guest RPC denial','wire validation','preview without session writes','wrong job refusal','source snapshot retained','attachment and workspace copied','workspace registration','repeat skipped','Agent continuation and restart read']}
await writeFile(join(fixture,'report.json'),JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify(report,null,2))
