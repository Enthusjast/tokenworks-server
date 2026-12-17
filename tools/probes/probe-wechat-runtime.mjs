// Verify the maintained bridge against an isolated official Host, without WeChat credentials.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,symlink,writeFile,readFile} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {authenticatedEntryUrl} from './probe-host-compat.mjs'

async function main(){
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
  const plugin=process.argv[2] ? join(resolve(process.argv[2]),'node_modules/@eduwork/dsh-wechat') : join(root,'edition/plugins/dsh-wechat')
  const home=await mkdtemp(join(root,'.local/wechat-host-probe-'))
  process.env.DSH_HOME=home
  process.env.DSH_TELEMETRY_DISABLED='1'
  const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
  const load=name=>import(pathToFileURL(require.resolve(name)).href)
  const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
  const project=join(home,'profiles/wechat')
  boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])
  for(const [name,target]of[['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],['@eduwork/dsh-wechat',plugin]]){
    const dest=join(project,'node_modules',name);await mkdir(dirname(dest),{recursive:true});await symlink(target,dest,'junction')
  }
  await writeFile(join(project,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'dsh-wechat',name:'@eduwork/dsh-wechat'}]},{id:'session-title-llm',disabled:true}]))
  const installAnchor=require.resolve('@deepseek-ai/dsh/package.json'),profile=boot.loadProfileDirectory('dsh',project,installAnchor)
  const app=await runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'wechat',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
  try{
    for(const runtime of app.ctx.registry.values())for(const fiber of runtime.fibers)await fiber.await()
    assert.equal([...app.ctx.loader.entries()].find(e=>e.id==='include:dsh-wechat')?.fiber?.state,2)
    const origin=app.ctx.webServer.getOrigin()
    const denied=await fetch(origin+'/wechat/api/status');assert.equal(denied.status,401);await denied.body?.cancel()
    // 0.3 moved the signed login URL into host-authentication-token (webserver/entry-url).
    const login=await fetch(authenticatedEntryUrl(app.ctx,origin+'/'),{redirect:'manual'})
    assert.equal(login.status,303)
    const cookie=login.headers.get('set-cookie').split(';',1)[0];await login.body?.cancel()
    const response=await fetch(origin+'/wechat/api/status',{headers:{cookie}})
    assert.equal(response.status,200)
    const status=await response.json();assert.equal(status.phase,'idle')
    assert.equal(status.config.cwd,join(home,'wechat/workspace'))
    assert.equal(status.qrUrl,undefined,'Fresh startup must not request WeChat login')
    const crossSite=await fetch(origin+'/wechat/api/status',{headers:{cookie,origin:'https://example.invalid'}})
    assert.equal(crossSite.status,403);await crossSite.body?.cancel()
    const method=await fetch(origin+'/wechat/api/config',{headers:{cookie}})
    assert.equal(method.status,405);await method.body?.cancel()
    const type=await fetch(origin+'/wechat/api/config',{method:'POST',headers:{cookie,'content-type':'text/plain'},body:'{}'})
    assert.equal(type.status,415);await type.body?.cancel()
    const save=await fetch(origin+'/wechat/api/config',{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({statusMode:'full'})})
    assert.equal(save.status,200);assert.equal((await save.json()).ok,true)
    assert.equal(JSON.parse(await readFile(join(home,'wechat/config.json'),'utf8')).statusMode,'full','Default persistence must use the isolated official profile home')
    const badSave=await fetch(origin+'/wechat/api/config',{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({statusMode:'brief',maxOutgoingFileBytes:null})})
    assert.equal(badSave.status,400);assert.equal((await badSave.json()).ok,false)
    assert.equal(JSON.parse(await readFile(join(home,'wechat/config.json'),'utf8')).statusMode,'full','Rejected patches must not partially update preferences')
    const help=await fetch(origin+'/wechat/api/help',{headers:{cookie}})
    assert.equal(help.status,200);assert.equal((await help.json()).ok,true)
    const {AgentStore}=await import(pathToFileURL(join(plugin,'lib/dsh/sessions.js')).href)
    const store=new AgentStore(app.ctx),user={userId:'synthetic-wechat-probe',sessionId:'',cwd:status.config.cwd}
    const {agent}=await store.ensure(user)
    assert.ok(agent,'WeChat must create an actual official Agent')
    try{
      assert.equal(agent.id,user.sessionId)
      const workspace=await app.ctx.workspaceRegistry.resolveByPath(status.config.cwd)
      assert.ok(workspace.sessionIds.includes(agent.id),'WeChat-created sessions belong to the workspace')
      const result=await app.ctx.commands.execute(agent,'/wechat',[],new AbortController().signal)
      assert.equal(result.result.kind,'error','Binding without WeChat login must report its unmet requirement')
      assert.match(result.result.text,/微信|登录/)
    }finally{
      // Neither 0.2.2-rc.5 nor 0.3 has agentLoop.disposeAgent; the Host-owned Agent is then released by the shutdown below.
      if(typeof app.ctx.agentLoop?.disposeAgent==='function')await app.ctx.agentLoop.disposeAgent(agent)
    }
    console.log('WECHAT_OFFICIAL_READY: isolated official Host activation, authenticated status/help, cross-origin and method rejection, no automatic QR login, real Agent/workspace creation and unconnected desktop command. No external WeChat login or messaging verified.')
  }finally{await app.shutdown.shutdown(0)}
}
await main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)})
