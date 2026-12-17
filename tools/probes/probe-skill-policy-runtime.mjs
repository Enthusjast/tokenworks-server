// Real campus composition, official settings, Agent scopes and tools; no model request or login.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,readFile,writeFile,symlink} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {importLegacyData} from '../migration/import-legacy-data.mjs'
import {load as loadYaml} from 'js-yaml'

async function main(){
 if(!process.argv[2]||!process.argv[3])throw Error('Provide campus and official source directories')
 const build=resolve(process.argv[2]),upstream=resolve(process.argv[3]),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
 const fixture=await mkdtemp(join(root,'.local/skill-policy-probe-'))
 const old=join(fixture,'old'),home=join(fixture,'new')
 await mkdir(join(old,'sessions'),{recursive:true});await mkdir(join(old,'profiles/desktop-017'),{recursive:true})
 await writeFile(join(old,'profiles/desktop-017/cordis.patch.yml'),JSON.stringify([{id:'chatecnu-skills',config:{disabled:['grill-me']}}]))
 await importLegacyData(old,home)
 process.env.DSH_HOME=home;process.env.DSH_AGENTS_HOME=join(home,'shared-agents');process.env.DSH_TELEMETRY_DISABLED='1'
 // The bundled runtime lives under .desktop-build/targets/<target>/…, the same layout packaging uses.
 // TOKENWORKS_DESKTOP_TARGET / TOKENWORKS_DESKTOP_RUNTIME / _PYTHON / _NODE override them.
 const windows=process.platform==='win32'
 const target=process.env.TOKENWORKS_DESKTOP_TARGET??(windows?'win-x64':process.platform==='darwin'?`mac-${process.arch}`:`linux-${process.arch}`)
 const runtime=process.env.TOKENWORKS_DESKTOP_RUNTIME??join(upstream,`apps/desktop/.desktop-build/targets/${target}/runtime/primary-runtime`)
 process.env.DSH_OFFICE_PYTHON=process.env.TOKENWORKS_DESKTOP_PYTHON??join(runtime,'dependencies/python',windows?'python.exe':'bin/python3')
 process.env.DSH_OFFICE_NODE=process.env.TOKENWORKS_DESKTOP_NODE??join(runtime,'dependencies/node/bin',windows?'node.exe':'node')
 const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
 const load=name=>import(pathToFileURL(require.resolve(name)))
 const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
 const project=join(home,'profiles/desktop')
 boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@ustc/tokenworks-desktop'])
 const packages=JSON.parse(await readFile(join(build,'packages.json'),'utf8'))
 for(const [id,target]of[['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],...packages.map(name=>[name,join(build,'node_modules',name)])]){
  const dest=join(project,'node_modules',id);await mkdir(dirname(dest),{recursive:true});await symlink(target,dest,'junction')
 }
 const installAnchor=require.resolve('@deepseek-ai/dsh/package.json'),profile=boot.loadProfileDirectory('dsh',project,installAnchor)
 const app=await runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'skills',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
 try{
  const entry=[...app.ctx.loader.entries()].find(row=>row.id==='include:chatecnu-skills')
  assert.equal(entry?.fiber?.state,2)
  const cwd=join(home,'workspace');await mkdir(cwd)
  const handle=await app.ctx.agents.create({sessionId:'skill-policy-probe',meta:{cwd},setup:async agentCtx=>{await app.ctx.agentPresets.mount(agentCtx)}})
  try{
   const lookup={cwd,scope:handle.agent},names=async()=>(await app.ctx.skills.list(lookup)).map(skill=>skill.name)
   const expected=['tokenworks-help','grill-me','browser','skill-creator','artifact-documents','artifact-spreadsheets','artifact-presentations','artifact-pdfs','artifact-speech','artifact-video','knowledge-studio']
   for(const name of expected.filter(name=>name!=='grill-me'))assert.ok((await names()).includes(name),name)
   assert.ok(!(await names()).includes('grill-me'),'Imported disabled preference must apply')
   assert.ok(!(await names()).includes('cad-drawings'))
   assert.ok(!(await names()).includes('artifact-images'),'No configured image provider in this isolated profile')
   const owner=app.ctx.connection.createPeer({principal:{kind:'owner'}})
   const guest=app.ctx.connection.createPeer({principal:{kind:'skill-catalog-guest',id:'synthetic'}})
   const catalogCall=peer=>app.ctx.typertGateway.invoke({peer,namespace:'skillManager',method:'catalog',args:{}})
   await assert.rejects(catalogCall(guest),{code:'remote-access/denied'})
   const catalog=await catalogCall(owner)
   assert.equal(catalog.skills.filter(row=>row.source==='builtin').length,13)
   assert.ok(catalog.skills.some(row=>row.name==='cad-drawings'&&row.available))
   assert.ok(catalog.skills.some(row=>row.name==='grill-me'))
   assert.ok(catalog.skills.some(row=>row.name==='artifact-images'&&!row.available&&row.requirement==='serviceRequired'))
   const gated=join(home,'gated-source');await mkdir(gated)
   await writeFile(join(gated,'SKILL.md'),'---\nname: personal-gated\ndescription: Synthetic gated skill\nmetadata:\n  eduwork:\n    credentialRef: SYNTHETIC_UNCONFIGURED_SERVICE\n---\n\nNever call an unconfigured service.\n')
   await app.ctx.skillManager.importDirectory(gated)
   const personalCatalog=await catalogCall(owner)
   assert.ok(personalCatalog.skills.some(row=>row.name==='personal-gated'&&row.source==='personal'&&!row.available&&row.requirement==='serviceRequired'))
   assert.ok(!(await names()).includes('personal-gated'))
   const video=await app.ctx.skills.get('artifact-video',lookup)
   assert.match(await readFile(join(video.resourceBase.path,'../shared/references/media.md'),'utf8'),/./)
   await app.ctx.skillManager.create({name:'personal-probe',description:'Synthetic personal skill',instructions:'Return PERSONAL-PROBE only.'})
   const deadline=Date.now()+8000
   while(!(await names()).includes('personal-probe')){assert.ok(Date.now()<deadline,'Personal skill must be discovered');await new Promise(resolve=>setTimeout(resolve,100))}
   await app.ctx.settings.update('chatecnu-skills',{disabled:['artifact-documents','artifact-spreadsheets','artifact-presentations','tokenworks-help','personal-probe']})
   assert.ok(!(await names()).includes('cad-drawings'),'Unrelated toggle changes must retain the CAD default')
   for(const name of ['artifact-documents','artifact-spreadsheets','artifact-presentations','tokenworks-help','personal-probe','office-recalculate']){
    assert.ok(!(await names()).includes(name),`Disabled skill leaked: ${name}`)
    assert.equal(await app.ctx.skills.get(name,lookup),undefined)
   }
   const result=(await app.ctx.tools.execute({calls:[{type:'tool-call',id:'disabled-skill',name:'skill',arguments:JSON.stringify({name:'personal-probe'})}],agent:handle.agent,signal:new AbortController().signal})).results[0].result
   assert.equal(result.isError,true,'The skill tool must refuse a disabled definition')
   await app.ctx.settings.update('chatecnu-skills',{disabled:[],enabled:['cad-drawings']})
   for(const name of [...expected,'personal-probe','cad-drawings'])assert.ok((await names()).includes(name),name)
   assert.equal((await app.ctx.skills.get('cad-drawings',lookup)).invocation.modelInvocable,true)
   const saved=loadYaml(await readFile(join(project,'cordis.patch.yml'),'utf8'))
   assert.ok(saved.some(row=>row.id==='chatecnu-skills'&&row.config.enabled.includes('cad-drawings')))
   console.log('SKILL_POLICY_OFFICIAL_READY: complete campus composition, bundled references, personal discovery, durable disable/enable, CAD default-off, no image capability without provider, scoped catalog/get and actual skill-tool refusal. No model request or real UI acceptance.')
  }finally{await handle.dispose()}
 }finally{await app.shutdown.shutdown(0)}
}
await main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)})
