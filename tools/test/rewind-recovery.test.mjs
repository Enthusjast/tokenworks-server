import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,readdir,stat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'

const built=process.env.TOKENWORKS_REWIND_PACKAGE
if(!built)throw Error('Set TOKENWORKS_REWIND_PACKAGE to the adapted package')
const {SnapshotStore}=await import(pathToFileURL(join(resolve(built),'lib/index.js')))
const session={id:'probe',version:1,messageIds:['m1','m2']}
async function fixture(){
 const home=await mkdtemp(fileURLToPath(new URL('../../.local/rewind-recovery-',import.meta.url)))
 const work=join(home,'work'),file=join(work,'synthetic.txt'),created=join(work,'created.txt')
 await mkdir(work)
 const store=new SnapshotStore(join(home,'snapshots'))
 await writeFile(file,'original synthetic data')
 await store.loadSession(session)
 await store.createCheckpoints(session.id,session.version,['m1'])
 for(const path of [file,created])assert.equal((await store.captureFirstTouch(session.id,path)).recorded,true)
 await writeFile(file,'current synthetic data')
 await writeFile(created,'created synthetic data')
 return {home,file,created,store,preserved:join(store.sessionDir(session.id),'pre-restore')}
}
test('restore keeps a copy of each current file before replacing or deleting it',async()=>{
 const {file,created,store,preserved}=await fixture()
 const outcome=await store.restoreAfter(session.id,'m1')
 assert.deepEqual(outcome.failed,[])
 assert.deepEqual(outcome.restored,[file])
 assert.deepEqual(outcome.deleted,[created])
 assert.equal(await readFile(file,'utf8'),'original synthetic data')
 await assert.rejects(stat(created),{code:'ENOENT'})
 const sets=await readdir(preserved)
 assert.equal(sets.length,1)
 const rows=(await readFile(join(preserved,sets[0],'index.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line))
 assert.deepEqual(rows.map(row=>row.path).sort(),[created,file].sort())
 for(const row of rows)assert.equal(await readFile(join(preserved,sets[0],row.file),'utf8'),row.path===file?'current synthetic data':'created synthetic data')
})
test('a failed copy refuses the restore and leaves the current files in place',async()=>{
 const {file,created,store,preserved}=await fixture()
 // A regular file where the copy directory belongs makes every copy fail.
 await writeFile(preserved,'synthetic obstruction')
 const outcome=await store.restoreAfter(session.id,'m1')
 assert.deepEqual(outcome.restored,[])
 assert.deepEqual(outcome.deleted,[])
 assert.deepEqual(outcome.failed.map(item=>item.path).sort(),[created,file].sort())
 for(const item of outcome.failed)assert.match(item.message,/cannot preserve current file before restore/)
 assert.equal(await readFile(file,'utf8'),'current synthetic data')
 assert.equal(await readFile(created,'utf8'),'created synthetic data')
})
test('only the newest pre-restore sets are kept',async()=>{
 const {file,store,preserved}=await fixture()
 await mkdir(preserved)
 for(let index=0;index<12;index++)await mkdir(join(preserved,`2000-01-${String(index+1).padStart(2,'0')}T00-00-00-000Z`))
 await store.restoreAfter(session.id,'m1')
 const sets=(await readdir(preserved)).sort()
 assert.equal(sets.length,10)
 assert.ok(!sets.includes('2000-01-01T00-00-00-000Z'))
 assert.equal(await readFile(file,'utf8'),'original synthetic data')
})
