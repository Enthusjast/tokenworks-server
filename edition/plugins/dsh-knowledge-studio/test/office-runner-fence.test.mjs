import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,readdir,realpath,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildOfficeInvocation,normalizeOfficeRequest,runOffice} from '../packages/artifact-services/lib/office.js'

// 本文件不依赖官方 Office/Python 运行时：围栏在子进程启动之前决定成败，参数断言用注入的 execFileImpl。
const makeRoot=()=>mkdtemp(join(tmpdir(),'office-runner-fence-'))
const fakeEnvironment=root=>({DSH_OFFICE_PYTHON:join(root,'unused-python')})
// normalizeOfficeRequest 是同步的：async 闭包把同步抛错转成拒绝，让 assert.rejects 的正则断言覆盖它。
const officeCall=(root,format,args,environment,execFileImpl)=>async()=>runOffice({projectPath:root,environment:environment??fakeEnvironment(root),execFileImpl,
  request:normalizeOfficeRequest(format,args)})

test('runner actions reject inputs that escape the workspace through a symlinked segment',async()=>{
  const root=await makeRoot(),outside=await makeRoot()
  await writeFile(join(outside,'secret.docx'),'sentinel')
  await symlink(outside,join(root,'link'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(officeCall(root,'document',{action:'inspect',input_path:'link/secret.docx'}),/outside/)
  assert.deepEqual(await readdir(outside),['secret.docx'])
})

test('runner actions reject outputs whose parent chain crosses a symlink',async()=>{
  const root=await makeRoot(),outside=await makeRoot()
  await symlink(outside,join(root,'link'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(officeCall(root,'document',{action:'create',output_path:'link/nested/out.docx',
    spec:{blocks:[{type:'paragraph',runs:[{text:'body'}]}]}}),/symbolic link/)
  await assert.rejects(officeCall(root,'document',{action:'create',output_path:'../escape.docx',spec:{blocks:[]}}),/inside the current project/)
  assert.deepEqual(await readdir(outside),[])
})

test('pdf merge runs every input through the fence before the runner starts',async()=>{
  const root=await makeRoot(),outside=await makeRoot()
  await writeFile(join(root,'one.pdf'),'%PDF-1.4\n')
  await writeFile(join(outside,'two.pdf'),'%PDF-1.4\n')
  await symlink(outside,join(root,'link'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(officeCall(root,'pdf',{action:'merge',output_path:'merged.pdf',
    input_paths_json:JSON.stringify(['one.pdf','link/two.pdf'])}),/outside/)
})

test('legit runner invocations carry fenced absolute paths and the report contract is unchanged',async()=>{
  const root=await makeRoot()
  await writeFile(join(root,'source.docx'),'placeholder')
  const seen=[]
  const execFileImpl=(command,args,options,callback)=>{seen.push({command,args});callback(null,JSON.stringify({ok:true}))}
  const result=await runOffice({projectPath:root,
    request:normalizeOfficeRequest('document',{action:'edit',input_path:'source.docx',output_path:'edited.docx',spec_json:'{"operations":[]}'}),
    environment:{DSH_OFFICE_PYTHON:join(root,'python','python.exe')},execFileImpl})
  assert.equal(seen.length,1)
  const {command,args}=seen[0]
  assert.equal(command,join(root,'python','python.exe'))
  const realRoot=await realpath(root)
  const input=args[args.indexOf('--input')+1],output=args[args.indexOf('--output')+1]
  assert.ok(input.startsWith(realRoot)&&input.endsWith(join('source.docx')))
  assert.ok(output.startsWith(realRoot)&&output.endsWith(join('edited.docx')))
  assert.deepEqual(result.report,{ok:true})
  assert.equal(result.invocation.artifact,'edited.docx')
})

test('buildOfficeInvocation keeps the plain-join fallback for callers without resolved paths',()=>{
  const request=normalizeOfficeRequest('document',{action:'inspect',input_path:'a/b.docx'})
  const invocation=buildOfficeInvocation(request,'C:\\proj')
  assert.equal(invocation.args[invocation.args.indexOf('--input')+1],join('C:\\proj','a','b.docx'))
  assert.equal(invocation.artifact,undefined)
})

test('validate keeps the 256 MiB limit on the fenced path',async()=>{
  const root=await makeRoot()
  const directory=join(root,'nested');await mkdir(directory,{recursive:true})
  await writeFile(join(directory,'large.docx'),'x'.repeat(40))
  const seen=[]
  const execFileImpl=(command,args,options,callback)=>{seen.push(args);callback(null,'{"valid":true}')}
  await runOffice({projectPath:root,environment:{DSH_OFFICE_PYTHON:join(root,'python','python.exe')},execFileImpl,
    request:normalizeOfficeRequest('document',{action:'validate',input_path:'nested/large.docx'})})
  const input=seen[0][seen[0].indexOf('--input')+1]
  assert.equal(input,await realpath(join(root,'nested','large.docx')))
})
