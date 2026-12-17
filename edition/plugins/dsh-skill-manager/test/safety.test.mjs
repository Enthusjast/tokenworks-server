import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,readdir,symlink,writeFile,rm} from 'node:fs/promises'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {PersonalSkillStore} from '../lib/core.js'
import {SkillManagerService} from '../lib/index.js'
import {Context} from '@deepseek-ai/cordis'

const local=fileURLToPath(new URL('../../../../.local/',import.meta.url))
const definition='---\nname: legacy-skill\ndescription: Synthetic fixture\n---\n\nPreserve these bytes.\n'
async function fixture(t){
 await mkdir(local,{recursive:true})
 const home=await mkdtemp(join(local,'skill-safety-'))
 t.after(async()=>{assert.equal(dirname(resolve(home)),resolve(local));await rm(home,{recursive:true})})
 return home
}
test('rejects creation and import when a flat file already declares the same skill name',async t=>{
 const home=await fixture(t),store=new PersonalSkillStore(home)
 await mkdir(store.root);await writeFile(join(store.root,'old-name.md'),definition)
 const source=join(home,'source');await mkdir(source);await writeFile(join(source,'SKILL.md'),definition)
 await assert.rejects(store.create({name:'legacy-skill',description:'Duplicate',instructions:'Overwrite'}),{code:'skill_exists'})
 await assert.rejects(store.importDirectory(source),{code:'skill_exists'})
 assert.equal(await readFile(join(store.root,'old-name.md'),'utf8'),definition)
 assert.deepEqual(await readdir(store.root),['old-name.md'])
})
test('refuses linked managed roots before moving or writing outside the profile',async t=>{
 for(const directory of ['skills','.skill-staging','.skill-trash']){
  const container=await fixture(t),home=join(container,'home'),outside=join(container,'outside')
  await mkdir(home);await mkdir(outside)
  const store=new PersonalSkillStore(home)
  if(directory==='.skill-trash')await store.create({name:'legacy-skill',description:'Original',instructions:'Keep'})
  if(directory==='skills')await writeFile(join(outside,'legacy.md'),definition)
  await symlink(outside,join(home,directory),process.platform==='win32'?'junction':'dir')
  const before=await readdir(outside)
  const action=directory==='skills'||directory==='.skill-trash'
   ?store.remove('legacy-skill'):store.create({name:'new-skill',description:'New',instructions:'No outside write'})
  await assert.rejects(action,{code:'skill_path_invalid'})
  assert.deepEqual(await readdir(outside),before)
  if(directory==='skills')assert.equal(await readFile(join(outside,'legacy.md'),'utf8'),definition)
  if(directory==='.skill-trash')assert.equal((await store.list()).skills.length,1)
 }
})
test('cancellation after staging preserves the source and prevents final installation',async t=>{
 const home=await fixture(t),store=new PersonalSkillStore(home),abort=new AbortController()
 await assert.rejects(store.install('legacy-skill',async stage=>{
  await writeFile(join(stage,'SKILL.md'),definition)
  abort.abort()
 },undefined,abort.signal),{name:'AbortError'})
 assert.deepEqual(await readdir(store.root),[])
 assert.deepEqual(await readdir(store.stagingRoot),[])
})
test('plugin disposal cancels its in-flight installation and waits for staging cleanup',async t=>{
 const home=await fixture(t),ctx=new Context()
 ctx.provide('profileContext',{home})
 ctx.provide('credentials',{describe:async()=>({configured:false})})
 const fiber=ctx.plugin(SkillManagerService);await fiber
 const service=ctx.skillManager
 let staged,release
 const reached=new Promise(resolve=>{staged=resolve}),held=new Promise(resolve=>{release=resolve})
 const pending=service.track(signal=>service.store.install('legacy-skill',async stage=>{
  await writeFile(join(stage,'SKILL.md'),definition);staged();await held
 },undefined,signal))
 const rejection=assert.rejects(pending,{name:'AbortError'})
 await reached
 const disposed=fiber.dispose()
 release();await disposed;await rejection
 assert.deepEqual(await readdir(service.store.root),[])
 assert.deepEqual(await readdir(service.store.stagingRoot),[])
 await ctx.fiber.dispose()
})
