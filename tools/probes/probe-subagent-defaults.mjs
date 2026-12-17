// Official Loader, settings persistence and subagent activations. Model streams are synthetic.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,symlink} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),campus=resolve(process.argv[2])
const patch=JSON.parse(await readFile(join(campus,'node_modules/@ustc/tokenworks-desktop/cordis.patch.yml')))
const defaults=patch.find(row=>row.id==='subagent')
assert.equal(defaults?.config.maxActiveSubagents,2,'The shipped school bundle must set the old default of two children')
const home=await mkdtemp(join(root,'.local/subagent-defaults-'))
process.env.DSH_HOME=home;process.env.DSH_TELEMETRY_DISABLED='1'
const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
const load=name=>import(pathToFileURL(require.resolve(name)))
const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
const {LlmAdapter}=await load('@deepseek-ai/dsh-llm')
const project=join(home,'profiles/subagent-defaults'),bundle=join(project,'node_modules/subagent-default-fixture')
boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','subagent-default-fixture'])
await mkdir(bundle,{recursive:true})
await writeFile(join(bundle,'package.json'),JSON.stringify({name:'subagent-default-fixture',version:'1.0.0',private:true,dsh:{bundle:{patch:'cordis.patch.yml'}}}))
await writeFile(join(bundle,'cordis.patch.yml'),JSON.stringify([defaults]))
await symlink(join(root,'node_modules/@deepseek-ai'),join(project,'node_modules/@deepseek-ai'),'junction')
const installAnchor=require.resolve('@deepseek-ai/dsh/package.json')
const start=()=>runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'subagent-defaults',resolvedProfile:{profile:boot.loadProfileDirectory('dsh',project,installAnchor),installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
const release=Promise.withResolvers()
class SyntheticAdapter extends LlmAdapter {
 async resolveModel(provider,id){return {provider,id,name:id}}
 async *stream(){await release.promise;yield {type:'text',text:'synthetic child complete'};yield {type:'finish',reason:{kind:'stop'}}}
}
let app=await start()
try{
 const value=()=>app.ctx.settings.describe().find(row=>row.ns==='subagent').value.maxActiveSubagents
 assert.equal(value(),2)
 app.ctx.llm.registerAdapter(['capacity-probe'],new SyntheticAdapter())
 const handle=await app.ctx.agents.create({sessionId:'capacity-parent',meta:{cwd:home},agentOptions:{provider:'capacity-probe',model:'synthetic'}})
 const parent=handle.agent
 app.ctx.on('agent/pre-step',async ({agent},next)=>agent===parent?{kind:'reject'}:next())
 const spec={parent,provider:'spawn',label:'Synthetic capacity check',prompt:[{type:'text',text:'No external requests'}],delivery:'parent',signal:new AbortController().signal}
 const first=await app.ctx.subagents.startActivation(spec),second=await app.ctx.subagents.startActivation(spec)
 await assert.rejects(app.ctx.subagents.startActivation(spec),{code:'ACTIVATION_LIMIT_REACHED'})
 await app.ctx.settings.update('subagent',{maxActiveSubagents:3})
 assert.equal(value(),3)
 const third=await app.ctx.subagents.startActivation(spec)
 assert.equal(new Set([first.childId,second.childId,third.childId]).size,3)
 release.resolve()
 await Promise.all([first,second,third].map(child=>app.ctx.agents.get(child.childId).whenIdle()))
}finally{release.resolve();await app.shutdown.shutdown(0)}
app=await start()
try{
 assert.equal(app.ctx.settings.describe().find(row=>row.ns==='subagent').value.maxActiveSubagents,3,'Saved choice must override the bundled default after restart')
 console.log(JSON.stringify({success:true,home,scope:'real official subagent activations; synthetic model streams',checks:['school default two','third live child refused','live user change permits third child','saved choice survives restart and overrides bundle']},null,2))
}finally{await app.shutdown.shutdown(0)}
