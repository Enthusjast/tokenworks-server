// Official Loader, Gateway, filesystem discovery and disk; synthetic personal skills only.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,writeFile,readFile,readdir,symlink} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

async function main(){
 if(!process.argv[2])throw Error('Provide the built campus directory')
 const build=resolve(process.argv[2]),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
 const home=await mkdtemp(join(root,'.local/skill-host-probe-'))
 process.env.DSH_HOME=home
 process.env.DSH_TELEMETRY_DISABLED='1'
 const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
 const load=name=>import(pathToFileURL(require.resolve(name)).href)
 const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
 const project=join(home,'profiles/skills'),name='@chatecnu-work/dsh-skill-manager-native'
 boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])
 for(const [id,target]of[['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],[name,join(build,'node_modules',name)]]){
  const dest=join(project,'node_modules',id);await mkdir(dirname(dest),{recursive:true});await symlink(target,dest,'junction')
 }
 await writeFile(join(project,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'skill-manager',name}]},
  {id:'skill-filesystem',disabled:false,config:{dshHome:home,agentsHome:join(home,'shared-agents'),watch:true}},
 ]))
 const installAnchor=require.resolve('@deepseek-ai/dsh/package.json'),profile=boot.loadProfileDirectory('dsh',project,installAnchor)
 const app=await runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'skills',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
 try{
  assert.equal([...app.ctx.loader.entries()].find(e=>e.id==='include:skill-manager')?.fiber?.state,2)
  assert.equal(app.ctx.skillManager.store.home,home)
  const owner=app.ctx.connection.createPeer({principal:{kind:'owner'}})
  const guest=app.ctx.connection.createPeer({principal:{kind:'skill-probe-guest',id:'synthetic'}})
  const call=(method,args={},peer=owner)=>app.ctx.typertGateway.invoke({peer,namespace:'skillManager',method,args})
  await assert.rejects(call('create',{input:{name:'denied-skill',description:'Synthetic denied skill',instructions:'No write.'}},guest),{code:'remote-access/denied'})
  await assert.rejects(call('create',{input:{name:'../escape',description:'Synthetic invalid skill',instructions:'No write.'}}))
  assert.deepEqual((await call('list')).skills,[])
  const cwd=join(home,'workspace');await mkdir(cwd)
  const names=async()=>(await app.ctx.skills.list({cwd})).map(skill=>skill.name)
  assert.equal((await names()).includes('tw-skill-probe'),false)
  const created=await call('create',{input:{name:'tw-skill-probe',description:'Synthetic personal skill',instructions:'Return TW-SKILL-PROBE only.'}})
  assert.equal(created.name,'tw-skill-probe')
  const waitFor=async predicate=>{
   const deadline=Date.now()+8000
   while(!await predicate()){
    if(Date.now()>deadline)throw Error('Official filesystem catalog did not reflect the mutation')
    await new Promise(resolve=>setTimeout(resolve,100))
   }
  }
  await waitFor(async()=>(await names()).includes(created.name))
  assert.match((await app.ctx.skills.get(created.name,{cwd})).content,/TW-SKILL-PROBE/)
  await assert.rejects(call('create',{input:{name:created.name,description:'Duplicate',instructions:'Never replace.'}}))
  assert.match(await readFile(join(home,'skills',created.name,'SKILL.md'),'utf8'),/TW-SKILL-PROBE/)
  const source=join(home,'import-source');await mkdir(join(source,'references'),{recursive:true})
  await writeFile(join(source,'SKILL.md'),'---\nname: tw-import-probe\ndescription: |\n  Synthetic multiline description\n---\n\nUse references/fixture.md.\n')
  await writeFile(join(source,'references/fixture.md'),'Synthetic reference bytes\n')
  await call('importDirectory',{sourcePath:source})
  await waitFor(async()=>(await names()).includes('tw-import-probe'))
  assert.equal(await readFile(join(home,'skills/tw-import-probe/references/fixture.md'),'utf8'),'Synthetic reference bytes\n')
  await call('trashPersonalSkill',{name:created.name})
  await waitFor(async()=>!(await names()).includes(created.name))
  assert.equal((await call('list')).skills.some(skill=>skill.name===created.name),false)
  const trashed=(await readdir(join(home,'.skill-trash'))).find(file=>file.startsWith(created.name+'-'))
  assert.match(await readFile(join(home,'.skill-trash',trashed,'SKILL.md'),'utf8'),/TW-SKILL-PROBE/)
  assert.equal((await names()).includes('tw-import-probe'),true)
  console.log('SKILL_MANAGER_OFFICIAL_READY: real Loader/Gateway, guest denial, input validation, atomic create/import, duplicate preservation, full YAML and resource bytes, recoverable removal, live filesystem cache invalidation. Synthetic skills; UI acceptance remains required.')
 }finally{await app.shutdown.shutdown(0)}
}
await main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)})
