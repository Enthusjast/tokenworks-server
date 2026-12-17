// Real official Loader/Agent with an isolated profile and a synthetic native shell.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdtemp,mkdir,writeFile,readFile,symlink,cp} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {authenticatedEntryUrl} from './probe-host-compat.mjs'
import {startPetBridge} from '../../edition/plugins/dsh-desktop-pet/lib/electron/bridge.mjs'
import {TaskNotifications} from '../../edition/plugins/dsh-desktop-pet/lib/electron/task-notifications.mjs'

// build-campus 的 buildDesktopPet 把 edition/pet-skins 里的学校形象拷进打包后的插件 skins/。
// 完整的 campus 构建因此自带学校形象，缺了就是打包回归，由 status() 断言原来的 nuozi/littlenico 抓住；
// 手工组装的目录没有跑那一步（没有 .build/builds.json），按同一份 distribution.petSkins 补齐后再测，
// 补件只落在探针的临时 home 里，不改动被探测的 campus 目录。
async function stagePetPlugin(build,root,home){
 const shipped=join(build,'node_modules/@eduwork/dsh-desktop-pet')
 const {petSkins}=JSON.parse(await readFile(join(root,'edition/distribution.json'),'utf8'))
 const missing=petSkins.filter(({id})=>!existsSync(join(shipped,'skins',id)))
 if(missing.length===0||existsSync(join(build,'.build/builds.json')))return shipped
 const staged=join(home,'pet-plugin')
 await cp(shipped,staged,{recursive:true})
 for(const {id,source}of missing)await cp(join(root,source),join(staged,'skins',id),{recursive:true})
 // 插件从自己的目录解析 @deepseek-ai/*，和 app 用同一份工作区依赖。
 await symlink(join(root,'node_modules'),join(staged,'node_modules'),'junction')
 return staged
}

async function main(){
 if(!process.argv[2])throw Error('Provide the built campus directory')
 const build=resolve(process.argv[2]),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
 const home=await mkdtemp(join(root,'.local/pet-host-probe-'))
 const petPlugin=await stagePetPlugin(build,root,home)
 const petRequests=[],bridgeErrors=[]
 const shell=new TaskNotifications({foreground:()=>false,show(){},publish(){},dismiss(){},changed(){}})
 const bridge=await startPetBridge({pet:body=>{petRequests.push(body);return {supported:true}},attention:body=>shell.handle(body),log:error=>bridgeErrors.push(error)})
 process.send({baseURL:bridge.baseURL,token:bridge.token})
 process.env.DSH_HOME=home
 process.env.DSH_TELEMETRY_DISABLED='1'
 try{
  const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
  const load=name=>import(pathToFileURL(require.resolve(name)).href)
  const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
  const project=join(home,'profiles/pet')
  boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])
  for(const [name,target]of[['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],['@eduwork/dsh-desktop-pet',petPlugin]]){
   const dest=join(project,'node_modules',name);await mkdir(dirname(dest),{recursive:true});await symlink(target,dest,'junction')
  }
  await writeFile(join(project,'cordis.patch.yml'),JSON.stringify([{insert:[
   {id:'eduwork-desktop-services',name:'@eduwork/dsh-desktop-pet/desktop-services'},
   {id:'eduwork-plugin-notifications',name:'@eduwork/dsh-desktop-pet/notifications'},
   {id:'eduwork-desktop-pet',name:'@eduwork/dsh-desktop-pet',config:{enabled:true,skin:'nuozi'}},
  ]},{id:'llm-retry',disabled:true},{id:'session-title-llm',disabled:true}]))
  const installAnchor=require.resolve('@deepseek-ai/dsh/package.json'),profile=boot.loadProfileDirectory('dsh',project,installAnchor)
  const app=await runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'pet',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
  try{
   const settle=async()=>{for(const runtime of app.ctx.registry.values())for(const fiber of runtime.fibers)await fiber.await();await app.ctx.desktopPet.applied}
   await settle()
   for(const id of ['eduwork-desktop-services','eduwork-plugin-notifications','eduwork-desktop-pet'])assert.equal([...app.ctx.loader.entries()].find(e=>e.id==='include:'+id)?.fiber?.state,2,id)
   assert.equal(process.env.TOKENWORKS_DESKTOP_BRIDGE_FD,undefined)
   assert.equal(JSON.stringify(process.env).includes(bridge.token),false)
   const status=await app.ctx.desktopPet.status()
   assert.equal(status.supported,true)
   for(const id of ['nuozi','littlenico'])assert.ok(status.skins.some(skin=>skin.id===id),id)
   for(const id of ['eduwork-page','eduwork-page-blue','ecnu-huashi'])assert.ok(!status.skins.some(skin=>skin.id===id),`Removed brand skin must not ship: ${id}`)
   assert.equal(petRequests.at(-1).skin,'nuozi');assert.equal(petRequests.at(-1).enabled,true)
   await app.ctx.settings.update('eduwork-desktop-pet',{skin:'eduwork-page'});await settle()
   assert.equal(petRequests.at(-1).skin,'dafeiyu','A saved, removed skin must resolve to a bundled character')
   await app.ctx.settings.update('eduwork-desktop-pet',{skin:'nuozi'});await settle()
   await app.ctx.settings.update('eduwork-desktop-pet',{enabled:false});await settle()
   assert.equal(petRequests.at(-1).enabled,false)
   await app.ctx.settings.update('eduwork-desktop-pet',{enabled:true});await settle()
   assert.equal(petRequests.at(-1).enabled,true)
   await app.ctx.desktopPet.resetPosition();assert.equal(petRequests.at(-1).action,'reset-position')
   const origin=app.ctx.webServer.getOrigin()
   const rpc=(payload,cookie)=>fetch(origin+'/tokenworks-desktop/notification-view',{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify({type:'client-request',rpcId:'pet-probe',method:'notification-view',payload})})
   const denied=await rpc({sessionId:''});assert.equal(denied.status,401);await denied.body?.cancel()
   // 0.3 moved the signed login URL into host-authentication-token (webserver/entry-url).
   const login=await fetch(authenticatedEntryUrl(app.ctx,origin+'/'),{redirect:'manual'})
   assert.equal(login.status,303)
   const cookie=login.headers.get('set-cookie').split(';',1)[0];await login.body?.cancel()
   const invalid=await rpc({sessionId:42},cookie);assert.equal((await invalid.json()).result.ok,false)
   const {LlmAdapter,LlmError,createUserMessage}=await load('@deepseek-ai/dsh-llm')
   class SyntheticAdapter extends LlmAdapter{
    async resolveModel(provider,model){return {provider,id:model,name:model}}
    async *stream(){throw new LlmError('Synthetic credential failure','INVALID_CREDENTIAL')}
   }
   const registration=app.ctx.llm.registerAdapter(['pet-probe'],new SyntheticAdapter())
   const handle=await app.ctx.agents.create({sessionId:'pet-probe-session',meta:{cwd:home},agentOptions:{provider:'pet-probe',model:'failure'}})
   try{
    handle.agent.followup(createUserMessage({content:[{type:'text',text:'Synthetic notification probe'}],source:{kind:'user'}}))
    await handle.agent.whenIdle();await app.ctx.desktopServices.attention.flush()
    const item=[...shell.items.values()].find(item=>item.sessionId===handle.agent.id)
    assert.equal(item?.kind,'failed','A real Agent failure must reach the shell')
    shell.activate(item.key)
    const response=await rpc({sessionId:''},cookie);assert.equal(response.status,200)
    const result=(await response.json()).result
    assert.equal(result.ok,true);assert.equal(result.value.target.sessionId,handle.agent.id)
    assert.equal(JSON.stringify(result).includes(bridge.token),false)
    const seen=await rpc({sessionId:handle.agent.id,openedKey:item.key},cookie);assert.equal((await seen.json()).result.ok,true)
    await app.ctx.desktopServices.attention.flush()
    assert.equal(shell.items.has(item.key),false)
   }finally{await handle.dispose();registration()}
  }finally{await app.shutdown.shutdown(0)}
  assert.equal(petRequests.at(-1).enabled,false,'Plugin shutdown must hide the pet')
  assert.deepEqual(bridgeErrors,[])
  console.log('PET_OFFICIAL_READY: Loader configuration, school skins, hide/show/reset, authenticated navigation, Agent failure notification and acknowledgement, credential environment removal, shutdown hide. Synthetic native shell; real UI acceptance remains required.')
 }finally{shell.close();await bridge.close()}
}
if(process.argv[3]==='--pipe-child'){
 await main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)})
}else{
 const child=spawn(process.execPath,[fileURLToPath(import.meta.url),process.argv[2],'--pipe-child'],{
  env:{...process.env,TOKENWORKS_DESKTOP_BRIDGE_FD:'4'},stdio:['ignore','inherit','inherit','ipc','pipe'],
 })
 child.once('message',connection=>child.stdio[4].end(JSON.stringify(connection)))
 child.once('error',error=>{console.error(error);process.exitCode=1})
 child.once('exit',code=>{process.exitCode=code??1})
}
