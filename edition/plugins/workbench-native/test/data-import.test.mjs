import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, symlink, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { zstdCompressSync } from 'node:zlib'
import { DataImporter, findImportHomes } from '../lib/data-import.js'
import { inspectSession, loadImportFormats } from '../lib/import-inspection.js'

const runtime = process.env.EDUWORK_TEST_RUNTIME
test('legacy v0 descriptor v2 imports losslessly and remains usable by the current subagent runtime', {skip:!runtime},async t=>{
 const req=createRequire(join(runtime,'package.json')),load=name=>import(pathToFileURL(req.resolve(name)))
 const [{Context},jsonlModule,{sessionFormatCatalog:formats},{foldSubagentDescriptor}]=await Promise.all([load('@deepseek-ai/cordis'),load('@deepseek-ai/dsh-session-persistence-jsonl'),load('@deepseek-ai/dsh-session-format-catalog'),load('@deepseek-ai/dsh-subagent')])
 const Jsonl=jsonlModule.default??jsonlModule
 const root=await mkdtemp(join(tmpdir(),'eduwork-descriptor-v2-'));t.after(()=>rm(root,{recursive:true,force:true}))
 const source=join(root,'old'),home=join(root,'new'),cwd=join(root,'workspace')
 await mkdir(home);await mkdir(cwd)
 const dir=join(source,'data/dsh/sessions/project/child');await mkdir(dir,{recursive:true})
 const file=join(dir,'session.jsonl.zstd'),header={type:'session',version:0,id:'child',createdAt:100,cwd,delegationDepth:1,parentSession:'parent',agentPreset:'standard'}
 const descriptor={version:2,mode:'continuable',provider:'spawn',label:'Historical child',agentProvider:'provider',agentModel:'model',persona:'Keep this persona',toolFilter:{deny:['write']}}
 const row=data=>({type:'subagent/descriptor',seq:0,time:100,data})
 const encode=data=>zstdCompressSync(Buffer.from([header,row(data)].map(r=>JSON.stringify(r)).join('\n')+'\n'))
 const bytes=encode(descriptor);await writeFile(file,bytes)
 const openStore=async path=>{const ctx=new Context();await ctx.plugin(Jsonl,{root:path,compression:'zstd'});return {persistence:ctx.sessionPersistence,close:()=>ctx.fiber.dispose()}}
 const dst=await openStore(join(home,'sessions')),importer=new DataImporter({home,persistence:dst.persistence,openStore,loadFormats:()=>loadImportFormats(load)})
 try {
  importer.preview(source);await importer.running;assert.equal(importer.status().excluded,0,JSON.stringify(importer.status()));assert.equal(importer.status().total,1)
  importer.start(importer.status().id);await importer.running;assert.equal(importer.status().imported,1,JSON.stringify(importer.status()))
  const handle=await dst.persistence.open('child','read')
  try{const {events}=await handle.read();assert.deepEqual(foldSubagentDescriptor(events),{...descriptor,version:3});assert.equal(handle.header.parentSession,'parent')}finally{await handle.close()}
  assert.deepEqual(await readFile(file),bytes)
  for(const invalid of [{...descriptor,version:4},{...descriptor,futureComposition:true},{...descriptor,toolFilter:{deny:[42]}},{...descriptor,label:undefined}]){
   await writeFile(file,encode(invalid))
   await assert.rejects(inspectSession({path:file,version:0,compression:'zstd'},formats))
  }
 }finally{await importer.close();await dst.close()}
})

for (const location of ['external', 'inside-program']) test(`missing ${location} workspace preserves and registers the conversation in a new empty directory`, {skip:!runtime},async t=>{
 const req=createRequire(join(runtime,'package.json')),load=name=>import(pathToFileURL(req.resolve(name)))
 const [{Context},jsonlModule,{sessionFormatCatalog:formats}]=await Promise.all([load('@deepseek-ai/cordis'),load('@deepseek-ai/dsh-session-persistence-jsonl'),load('@deepseek-ai/dsh-session-format-catalog')])
 const Jsonl=jsonlModule.default??jsonlModule
 const root=await mkdtemp(join(tmpdir(),'eduwork-cross-machine-'));t.after(()=>rm(root,{recursive:true,force:true}))
 const source=join(root,'old'),home=join(root,'new'),missing=join(location==='external'?root:source,'not-on-this-machine','project')
 await mkdir(home)
 const openStore=async path=>{const ctx=new Context();await ctx.plugin(Jsonl,{root:path,compression:'zstd'});return{persistence:ctx.sessionPersistence,close:()=>ctx.fiber.dispose()}}
 const src=await openStore(join(source,'data/dsh/sessions')),dst=await openStore(join(home,'sessions'))
 const registered=[],indexed=[]
 // 列表缓存这一步失败不能影响导入结果。
 const importer=new DataImporter({home,persistence:dst.persistence,openStore,loadFormats:()=>loadImportFormats(load),register:async(cwd,id)=>registered.push({cwd,id}),
  index:async id=>{indexed.push(id);throw Error('synthetic cache failure')}})
 try{
  const h=await src.persistence.create({version:formats.currentVersion,id:'cross-machine-fixture',createdAt:100,cwd:missing,isSeeded:false,delegationDepth:0,agentPreset:'standard'})
  await h.append([{seq:0,type:'session/title',time:100,data:{title:'Retained history',source:{kind:'user'},messageSeqs:[]}}]);await h.flush();await h.close()
  importer.preview(source);await importer.running;assert.equal(importer.status().total,1)
  importer.start(importer.status().id);await importer.running
  assert.equal(importer.status().imported,1,JSON.stringify(importer.status()))
  assert.ok(importer.status().warnings.some(w=>w.includes('原工作区不在此机器上')))
  assert.deepEqual(indexed,['cross-machine-fixture'])
  const restored=await dst.persistence.open('cross-machine-fixture','read')
  try{assert.notEqual(restored.header.cwd,missing);assert.equal((await stat(restored.header.cwd)).isDirectory(),true);assert.deepEqual(await readdir(restored.header.cwd),[]);assert.equal((await restored.read()).events[0].data.title,'Retained history');assert.deepEqual(registered,[{cwd:restored.header.cwd,id:'cross-machine-fixture'}])}finally{await restored.close()}
 }finally{await importer.close();await src.close();await dst.close()}
})
test('imports old and current logs through official persistence, keeps conflicts and skips repeats', { skip: !runtime }, async () => {
 const req=createRequire(join(runtime,'package.json')),load=name=>import(pathToFileURL(req.resolve(name)))
 const [{Context},jsonlModule]=await Promise.all([load('@deepseek-ai/cordis'),load('@deepseek-ai/dsh-session-persistence-jsonl')])
 const Jsonl=jsonlModule.default??jsonlModule
 const loadFormats=()=>loadImportFormats(load)
 const formats=await loadFormats()
 const runImport=async(importer,source)=>{importer.preview(source);await importer.running;assert.equal(importer.status().state,'ready',JSON.stringify(importer.status()));assert.ok(importer.status().total,JSON.stringify(importer.status()));importer.start(importer.status().id);await importer.running}
 const openStore=async(root,compression='zstd')=>{const ctx=new Context();await ctx.plugin(Jsonl,{root,compression});return {persistence:ctx.sessionPersistence,close:()=>ctx.fiber.dispose()}}
 const root=await mkdtemp(join(tmpdir(),'eduwork-import-test-')),source=join(root,'旧版 客户端'),home=join(root,'新客户端','data','dsh'),srcHome=join(source,'data','dsh'),workspace=join(source,'workspace')
 await mkdir(home,{recursive:true});await mkdir(workspace,{recursive:true});await writeFile(join(workspace,'notes.md'),'# 资料')
 await mkdir(join(srcHome,'attachments'),{recursive:true});await writeFile(join(srcHome,'attachments','中文.txt'),'attachment')
 await writeFile(join(home,'settings.yaml'),'keep-model-config')
 const src=await openStore(join(srcHome,'sessions')),dst=await openStore(join(home,'sessions'))
 const header={version:formats.currentVersion,id:'session-import-fixture',createdAt:100,cwd:workspace,isSeeded:false,delegationDepth:0,agentPreset:'standard'}
 const event=title=>({seq:0,type:'session/title',time:100,data:{title,messageSeqs:[],source:{kind:'user'}}})
 let handle
 try {
  handle=await src.persistence.create(header);await handle.append([event('跨机的会话')]);await handle.flush();await handle.close()
  const importer=new DataImporter({home,persistence:dst.persistence,openStore,loadFormats});await runImport(importer,source)
  assert.equal(importer.status().state,'complete',JSON.stringify(importer.status()));assert.equal(importer.status().imported,1,JSON.stringify(importer.status()))
  handle=await dst.persistence.open(header.id,'read');const imported=await handle.read();assert.equal(imported.events[0].data.title,'跨机的会话');assert.notEqual(handle.header.cwd,workspace);assert.equal(await readFile(join(handle.header.cwd,'notes.md'),'utf8'),'# 资料');await handle.close()
  await runImport(importer,source);assert.equal(importer.status().skipped,1);assert.equal(importer.status().imported,0)
  // A second copy of the same ID with different history is retained separately.
  const other=join(root,'other');await mkdir(join(other,'data','dsh'),{recursive:true});const branch=await openStore(join(other,'data','dsh','sessions'))
  try{handle=await branch.persistence.create({...header,cwd:join(root,'unavailable','project')});await handle.append([event('另一个分支')]);await handle.flush();await handle.close()}finally{await branch.close()}
  await runImport(importer,other);assert.equal(importer.status().imported,1);assert.equal(importer.status().conflicts,1);assert.equal((await dst.persistence.list()).length,2)
  assert.match(importer.status().warnings.join('\n'),/原工作区/)
  await runImport(importer,other);assert.equal(importer.status().skipped,1);assert.equal((await dst.persistence.list()).length,2)
  assert.equal(await readFile(join(home,'settings.yaml'),'utf8'),'keep-model-config')
  assert.equal(await readFile(join(workspace,'notes.md'),'utf8'),'# 资料')
  const legacy=join(root,'legacy-v1'),legacyHome=join(legacy,'data','dsh'),legacyStore=await openStore(join(legacyHome,'sessions'))
  try{handle=await legacyStore.persistence.create({...header,id:'session-v1-fixture'});await handle.flush();await handle.close()}finally{await legacyStore.close()}
  const folders=await readdir(join(legacyHome,'sessions'),{recursive:true})
  const file=folders.find(f=>f.endsWith('.jsonl.zstd'));assert.ok(file)
  const physical=join(legacyHome,'sessions',file),v1=physical.replace(/session\.v\d+\.jsonl\.zstd$/,'session.v1.jsonl')
  assert.notEqual(v1,physical)
  const oldText=JSON.stringify({type:'session',version:1,id:'session-v1-fixture',createdAt:100,cwd:workspace,delegationDepth:0,agentPreset:'standard'})+'\n'+JSON.stringify({...event('旧版 v1 会话'),data:{title:'旧版 v1 会话',messageSeqs:[],source:{kind:'user'}}})+'\n'
  await rm(physical);await writeFile(v1,oldText)
  await runImport(importer,legacy);assert.equal(importer.status().imported,1,JSON.stringify(importer.status()));assert.equal(await readFile(v1,'utf8'),oldText)
  // A pre-existing junction must not redirect imported attachments elsewhere.
  const linkRoot=join(root,'linked'),outside=join(root,'outside');await mkdir(linkRoot);await mkdir(outside)
  await symlink(outside,join(linkRoot,'attachments'),'junction')
  const linked=new DataImporter({home:linkRoot,persistence:dst.persistence,openStore,loadFormats});linked.preview(source);await linked.running
  assert.equal(linked.status().state,'error');assert.match(linked.status().message,/链接/);assert.deepEqual(await readdir(outside),[])
  await assert.rejects(findImportHomes(join(root,'新客户端'),home),/自身/)
  await assert.rejects(findImportHomes(join(root,'other','data'),home),/根目录/)
 }finally{await handle?.close();await src.close();await dst.close();await rm(root,{recursive:true,force:true})}
})

test('preflight accounts for future, malformed, mixed-generation and compressed logs before writing sessions', { skip: !runtime }, async () => {
 const req=createRequire(join(runtime,'package.json')),load=name=>import(pathToFileURL(req.resolve(name)))
 const [{Context},jsonlModule,{sessionFormatCatalog:formats}]=await Promise.all([load('@deepseek-ai/cordis'),load('@deepseek-ai/dsh-session-persistence-jsonl'),load('@deepseek-ai/dsh-session-format-catalog')])
 const Jsonl=jsonlModule.default??jsonlModule
 const openStore=async(root,compression='zstd')=>{const ctx=new Context();await ctx.plugin(Jsonl,{root,compression});return {persistence:ctx.sessionPersistence,close:()=>ctx.fiber.dispose()}}
 const root=await mkdtemp(join(tmpdir(),'eduwork-import-preflight-')),source=join(root,'旧客户端'),home=join(root,'target'),workspace=join(source,'workspace')
 await mkdir(home);await mkdir(workspace,{recursive:true});await writeFile(join(source,'release.json'),'{"version":"0.2.0-dev.20260909.3"}')
 const sessions=join(source,'data/dsh/sessions'),target=await openStore(join(home,'sessions'))
 const header=id=>({type:'session',version:3,id,createdAt:100,cwd:workspace,isSeeded:false,delegationDepth:0,agentPreset:'standard'})
 const event=(seq,title)=>({seq,type:'session/title',time:100+seq,data:{title,messageSeqs:[],source:{kind:'user'}}})
 const write=async(id,name,bytes)=>{const dir=join(sessions,'project',id);await mkdir(dir,{recursive:true});const file=join(dir,name);await writeFile(file,bytes);return file}
 const text=(id,version=3)=>JSON.stringify({...header(id),version})+'\n'+JSON.stringify(event(0,id))+'\n'
 const importer=new DataImporter({home,persistence:target.persistence,openStore,loadFormats:()=>loadImportFormats(load)})
 try {
  const futureVersion=formats.currentVersion+1
  await write('future',`session.v${futureVersion}.jsonl`,text('future',futureVersion))
  await write('future','session.v3.jsonl',text('future')) // must not silently use this older generation
  await write('broken','session.v3.jsonl',JSON.stringify(header('broken'))+'\n{bad\n')
  await write('mismatch','session.v2.jsonl',text('mismatch'))
  await write('v2','session.v2.jsonl',text('v2',2))
  const compressed=await write('compressed','session.v3.jsonl.zstd',Buffer.concat([
   zstdCompressSync(Buffer.from(JSON.stringify(header('compressed'))+'\n')),
   zstdCompressSync(Buffer.from(JSON.stringify(event(0,'first'))+'\n')),
   zstdCompressSync(Buffer.from(JSON.stringify(event(1,'second'))+'\n')),
  ]))
  const original=await readFile(compressed)
  await write('torn','session.v3.jsonl.zstd',Buffer.concat([zstdCompressSync(Buffer.from(text('torn'))),Buffer.from([0x28,0xb5,0x2f])]))
  await writeFile(join(sessions,'obsolete.jsonl'),text('obsolete'))
  assert.throws(()=>importer.start(source),/先检查/)
  importer.preview(source);await importer.running
  const job=importer.status()
  assert.equal(job.state,'ready',JSON.stringify(job));assert.equal(job.sourceVersion,'0.2.0-dev.20260909.3')
  assert.deepEqual(job.formats,[2,3,futureVersion]);assert.equal(job.total,2,JSON.stringify(job));assert.equal(job.excluded,5);assert.equal(job.found,7);assert.equal(job.scanned,7);assert.equal(job.olderCopies,1)
  assert.equal((await target.persistence.list()).length,0,'preflight must not merge live sessions')
  assert.ok(job.issues.some(row=>row.category==='unsupported'&&/更新客户端/.test(row.reason)))
  assert.ok(job.issues.some(row=>/第 2 行/.test(row.reason)))
  assert.throws(()=>importer.start('stale-preview'),/先检查/)
  importer.start(job.id);await importer.running
  assert.equal(importer.status().imported,2,JSON.stringify(importer.status()));assert.match(importer.status().message,/有未导入项/)
  const read=await target.persistence.open('compressed','read');try{assert.deepEqual((await read.read()).events.map(e=>e.data.title),['first','second'])}finally{await read.close()}
  assert.deepEqual(await readFile(compressed),original)
  const report=JSON.parse(await readFile(importer.status().report,'utf8'));assert.equal(report.issues.length,5)
  importer.preview(source);await importer.running;const stage=importer.prepared.staging;await importer.cancel();await assert.rejects(readFile(join(stage,'missing')),/ENOENT/)
 } finally {await importer.cleanup();await target.close();await rm(root,{recursive:true,force:true})}
})

test('旧数据位置：优先用 0.2.109 的记录，坏记录退回默认位置', async t => {
  const { mkdtemp, mkdir, writeFile: write, rm } = await import('node:fs/promises')
  const { findMigrationSource, migrationSourceFile } = await import('../lib/migration-source.js')
  const base = await mkdtemp(join(tmpdir(), 'tw-source-')); t.after(() => rm(base, { recursive: true, force: true }))
  // 0.2.109 写记录的位置（它随包的 tokenworks-bootstrap/lib/migration.js，dev 里已于 2026-12-15 删除）：两边必须一致。
  const written = { win32R: join('R', 'tokenworks-migration', 'source.json'), win32: join('H', 'AppData', 'Roaming', 'tokenworks-migration', 'source.json'),
    darwin: join('H', 'Library', 'Application Support', 'tokenworks-migration', 'source.json'), linux: join('H', '.config', 'tokenworks-migration', 'source.json'), linuxX: join('X', 'tokenworks-migration', 'source.json') }
  for (const [platform, env, expected] of [['win32', { APPDATA: 'R' }, written.win32R], ['win32', {}, written.win32], ['darwin', {}, written.darwin], ['linux', {}, written.linux], ['linux', { XDG_CONFIG_HOME: 'X' }, written.linuxX]])
    assert.equal(migrationSourceFile(platform, env, 'H'), expected, platform)
  const dataHome = join(base, 'Application Support', 'tokenworks-electron', 'dsh'), other = join(base, 'elsewhere', 'dsh'), file = join(base, 'source.json'), none = async () => []
  await mkdir(join(dataHome, 'sessions'), { recursive: true }); await mkdir(join(other, 'sessions'), { recursive: true })
  for (const bad of ['{', '{"schemaVersion":2}', JSON.stringify({ schemaVersion: 1, product: 'tokenworks', dataHome: 'relative' }), JSON.stringify({ schemaVersion: 1, product: 'tokenworks', dataHome: join(base, 'missing', 'tokenworks-electron', 'dsh') }), JSON.stringify({ schemaVersion: 1, product: 'tokenworks', dataHome: other })]) {
    await write(file, bad); assert.equal(await findMigrationSource({ file, findDefaults: none }), null, bad)
  }
  assert.deepEqual(await findMigrationSource({ file, findDefaults: async () => [join(base, 'absent'), dataHome] }), { source: dataHome, version: '' })
  assert.equal(await findMigrationSource({ file, findDefaults: async () => { throw Error('reg failed') } }), null)
  await write(file, JSON.stringify({ schemaVersion: 1, product: 'tokenworks', version: '0.2.109', dataHome }))
  assert.deepEqual(await findMigrationSource({ file, findDefaults: none }), { source: dataHome, version: '0.2.109' })
  const target = join(base, 'new'); await mkdir(target)
  assert.equal((await findImportHomes(dataHome, target)).homes.length, 1)
})

test('默认位置：Windows 先查 %LOCALAPPDATA%，再查安装目录', async () => {
  const { defaultDataHomes, parseUninstallRoot } = await import('../lib/migration-source.js')
  const both = root => [join(root, 'tokenworks-electron', 'dsh'), join(root, 'tokenworks-electron-alpha', 'dsh')]
  assert.deepEqual(await defaultDataHomes({ platform: 'darwin', home: 'H', env: {} }), both(join('H', 'Library', 'Application Support')))
  assert.deepEqual(await defaultDataHomes({ platform: 'linux', home: 'H', env: {} }), both(join('H', '.local', 'share')))
  assert.deepEqual(await defaultDataHomes({ platform: 'linux', home: 'H', env: { XDG_DATA_HOME: 'X' } }), both('X'))
  assert.deepEqual(await defaultDataHomes({ platform: 'win32', home: 'H', env: { LOCALAPPDATA: 'L' }, uninstallRoot: async () => 'D:/T', privateTree: async () => true }), [...both('L'), ...both(join('D:/T', 'data'))])
  // 安装目录别人也能写、或检查不了时不用，只留 %LOCALAPPDATA%。
  assert.deepEqual(await defaultDataHomes({ platform: 'win32', home: 'H', env: { LOCALAPPDATA: 'L' }, uninstallRoot: async () => 'D:/T', privateTree: async () => false }), both('L'))
  assert.deepEqual(await defaultDataHomes({ platform: 'win32', home: 'H', env: { LOCALAPPDATA: 'L' }, uninstallRoot: async () => 'D:/T', privateTree: async () => { throw Error('x') } }), both('L'))
  assert.deepEqual(await defaultDataHomes({ platform: 'win32', home: 'H', env: { LOCALAPPDATA: 'L' }, uninstallRoot: async () => 'relative', privateTree: async () => true }), both('L'))
  assert.deepEqual(await defaultDataHomes({ platform: 'win32', home: 'H', env: {}, uninstallRoot: async () => null }), both(join('H', 'AppData', 'Local')))
  assert.equal(parseUninstallRoot('    UninstallString    REG_SZ    "C:\\t\\EduWork-Updater.exe" uninstall --root "D:\\USTC-agent\\词元 工坊"\r\n'), 'D:\\USTC-agent\\词元 工坊')
  assert.equal(parseUninstallRoot('ERROR'), null)
})

test('自动导入：走完后不再运行，中断可重试，最多三次，空间不足改为提示', async t => {
  const { mkdtemp, mkdir, readFile: read, rm, writeFile: write } = await import('node:fs/promises')
  const { startAutoImport, enoughSpace } = await import('../lib/migration-source.js')
  const base = await mkdtemp(join(tmpdir(), 'tw-auto-')); t.after(() => rm(base, { recursive: true, force: true }))
  const source = join(base, 'tokenworks-electron', 'dsh'), targetHome = join(base, 'new'), file = join(base, 'none.json')
  await mkdir(join(source, 'sessions'), { recursive: true }); await mkdir(join(targetHome, 'imports', '.staging-old'), { recursive: true }); await mkdir(join(targetHome, 'imports', 'backup-kept'))
  const fake = result => { const calls = { preview: [], start: [], cancel: 0, blocked: [] }; let job = { state: 'idle', id: '', total: 0 }
    return { calls, running: Promise.resolve(), status() { return job }, preview(path, options) { calls.preview.push([path, options]); job = result() }, start(id) { calls.start.push(id); job = { ...job, state: 'complete' } }, async cancel() { calls.cancel++; job = { state: 'idle', id: '', total: 0 } }, blocked(path) { calls.blocked.push(path); job = { state: 'error', id: 'b', total: 0 } } } }
  const options = { targetHome, file, findDefaults: async () => [source], hasSpace: async () => true }
  const settle = () => new Promise(done => setTimeout(done, 20))
  const state = async () => JSON.parse(await read(join(targetHome, '.tokenworks-migration-import.json'), 'utf8'))

  const failing = fake(() => ({ state: 'error', id: 'e', total: 0 }))
  for (let attempt = 1; attempt <= 3; attempt++) { failing.status = () => ({ state: 'idle', id: '', total: 0 }); await startAutoImport({ ...options, importer: failing }); await settle(); assert.equal((await state()).attempts, attempt) }
  assert.equal(failing.calls.preview.length, 3)
  assert.deepEqual(failing.calls.preview[0], [source, { auto: true }])
  assert.equal(await (await startAutoImport({ ...options, importer: failing })).settled, false, '三次都失败，不清理旧程序')
  assert.equal(failing.calls.preview.length, 3, '三次之后不再尝试')
  assert.deepEqual((await (await import('node:fs/promises')).readdir(join(targetHome, 'imports'))), ['backup-kept'])

  await write(join(targetHome, '.tokenworks-migration-import.json'), '{}')
  const working = fake(() => ({ state: 'ready', id: 'j', total: 2 }))
  assert.equal(await (await startAutoImport({ ...options, importer: working })).settled, true, '导入走完才清理旧程序')
  assert.deepEqual(working.calls.start, ['j'])
  assert.deepEqual(await state(), { attempts: 1, done: true })
  const again = fake(() => ({ state: 'ready', id: 'x', total: 1 }))
  assert.equal(await (await startAutoImport({ ...options, importer: again })).settled, true)
  assert.equal(again.calls.preview.length, 0)
  await write(join(targetHome, '.tokenworks-migration-import.json'), '{}')
  assert.equal(await (await startAutoImport({ ...options, importer: again, findDefaults: async () => [] })).settled, true, '没有旧数据也可以清理')
  assert.equal(again.calls.preview.length, 0)

  await write(join(targetHome, '.tokenworks-migration-import.json'), '{}')
  const empty = fake(() => ({ state: 'ready', id: 'z', total: 0 }))
  await startAutoImport({ ...options, importer: empty }); await settle()
  assert.equal(empty.calls.cancel, 1); assert.deepEqual(empty.calls.start, [])
  assert.equal((await state()).done, true)

  await write(join(targetHome, '.tokenworks-migration-import.json'), '{}')
  const full = fake(() => ({ state: 'ready', id: 'n', total: 1 }))
  assert.equal(await (await startAutoImport({ ...options, importer: full, hasSpace: async () => false })).settled, false, '空间不足，不清理旧程序')
  assert.deepEqual(full.calls.blocked, [source]); assert.equal(full.calls.preview.length, 0)

  await write(join(source, 'sessions', 'a'), Buffer.alloc(1000))
  assert.equal(await enoughSpace(source, targetHome, async () => 3000 + 512 * 1024 * 1024), true)
  assert.equal(await enoughSpace(source, targetHome, async () => 2999 + 512 * 1024 * 1024), false)
  assert.equal(await enoughSpace(source, targetHome, async () => { throw Error('statfs') }), true)
})

test('自动导入用真实导入器走完全程：不用确认，旧数据不变，下次启动不重复', { skip: !runtime }, async t => {
  const { startAutoImport } = await import('../lib/migration-source.js')
  const req = createRequire(join(runtime, 'package.json')), load = name => import(pathToFileURL(req.resolve(name)))
  const [{ Context }, jsonlModule] = await Promise.all([load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-session-persistence-jsonl')])
  const Jsonl = jsonlModule.default ?? jsonlModule, loadFormats = () => loadImportFormats(load), formats = await loadFormats()
  const openStore = async (root, compression = 'zstd') => { const ctx = new Context(); await ctx.plugin(Jsonl, { root, compression }); return { persistence: ctx.sessionPersistence, close: () => ctx.fiber.dispose() } }
  const root = await mkdtemp(join(tmpdir(), 'tw-auto-real-')); t.after(() => rm(root, { recursive: true, force: true }))
  const dataHome = join(root, 'Local', 'tokenworks-electron', 'dsh'), home = join(root, 'new', 'dsh'), workspace = join(root, 'project'), file = join(root, 'source.json')
  await mkdir(home, { recursive: true }); await mkdir(workspace); await mkdir(join(dataHome, 'attachments'), { recursive: true }); await writeFile(join(dataHome, 'attachments', 'a.txt'), 'attachment')
  await writeFile(file, JSON.stringify({ schemaVersion: 1, product: 'tokenworks', version: '0.2.109', dataHome }))
  const src = await openStore(join(dataHome, 'sessions')), dst = await openStore(join(home, 'sessions'))
  t.after(async () => { await src.close(); await dst.close() })
  const handle = await src.persistence.create({ version: formats.currentVersion, id: 'old-session', createdAt: 100, cwd: workspace, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' })
  await handle.append([{ seq: 0, type: 'session/title', time: 100, data: { title: '旧会话', messageSeqs: [], source: { kind: 'user' } } }]); await handle.flush(); await handle.close()
  const before = (await readdir(join(dataHome, 'sessions'), { recursive: true })).sort()
  const importer = new DataImporter({ home, persistence: dst.persistence, openStore, loadFormats })
  const options = { targetHome: home, file, findDefaults: async () => [], hasSpace: async () => true }
  await startAutoImport({ ...options, importer })
  assert.equal(importer.status().auto, true)
  while (!['complete', 'error'].includes(importer.status().state)) await new Promise(done => setTimeout(done, 20))
  assert.equal(importer.status().state, 'complete', JSON.stringify(importer.status()))
  assert.equal(importer.status().imported, 1)
  const imported = await dst.persistence.open('old-session', 'read'); assert.equal((await imported.read()).events[0].data.title, '旧会话'); await imported.close()
  assert.deepEqual((await readdir(join(dataHome, 'sessions'), { recursive: true })).sort(), before)
  await new Promise(done => setTimeout(done, 50))
  assert.deepEqual(JSON.parse(await readFile(join(home, '.tokenworks-migration-import.json'), 'utf8')), { attempts: 1, done: true })
  const next = new DataImporter({ home, persistence: dst.persistence, openStore, loadFormats })
  await startAutoImport({ ...options, importer: next })
  assert.equal(next.status().state, 'idle')
})

test('安装目录权限：只有当前用户和系统管理身份能写才算可信，其余一律不可信', async () => {
  const { privateTreeFromAcl } = await import('../lib/migration-source.js')
  const me = 'S-1-5-21-1-2-3-1001', other = 'S-1-5-21-1-2-3-1002'
  const item = (owner, rules) => ({ owner, rules })
  const own = [{ sid: me, allow: true, rights: 2032127 }, { sid: 'S-1-5-18', allow: true, rights: 2032127 }, { sid: 'S-1-5-32-544', allow: true, rights: 2032127 }]
  const acl = (items, extra = {}) => JSON.stringify({ me, reparse: false, items, ...extra })
  assert.equal(privateTreeFromAcl(acl([item(me, own), item(me, own)])), true)
  // 单个元素时 PowerShell 不输出数组。
  assert.equal(privateTreeFromAcl(acl(item(me, own[0]))), true)
  // Users 只读可以，能写不行；所有者不是当前用户不行；有链接不行；输出异常不行。
  assert.equal(privateTreeFromAcl(acl([item(me, [...own, { sid: 'S-1-5-32-545', allow: true, rights: 1179817 }])])), true)
  assert.equal(privateTreeFromAcl(acl([item(me, [...own, { sid: 'S-1-5-11', allow: true, rights: 1245631 }])])), false)
  assert.equal(privateTreeFromAcl(acl([item(me, [...own, { sid: 'S-1-1-0', allow: true, rights: 268435456 }])])), false)
  assert.equal(privateTreeFromAcl(acl([item(me, [...own, { sid: other, allow: true, rights: 4 }])])), false)
  assert.equal(privateTreeFromAcl(acl([item(me, [...own, { sid: other, allow: false, rights: 2032127 }])])), true)
  assert.equal(privateTreeFromAcl(acl([item(me, own), item(other, own)])), false)
  assert.equal(privateTreeFromAcl(acl([item(me, own)], { reparse: true })), false)
  assert.equal(privateTreeFromAcl(acl([])), false)
  assert.equal(privateTreeFromAcl(acl([item(me, [{ sid: me, allow: 'yes', rights: 1 }])])), false)
  assert.equal(privateTreeFromAcl(JSON.stringify({ me: 'S-1-5-18', reparse: false, items: [item('S-1-5-18', [])] })), false)
  assert.equal(privateTreeFromAcl('not json'), false)
  assert.equal(privateTreeFromAcl(''), false)
})
