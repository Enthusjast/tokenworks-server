import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {inflateRawSync,crc32} from 'node:zlib'
import {inspect} from 'node:util'
import {exportDiagnostics,redactDiagnostic,boundedFile} from '../lib/diagnostics.js'

// CRC/size assertions retained from the upstream diagnostics tests.
function unzip(base64) {
  const archive=Buffer.from(base64,'base64'),result=new Map();let offset=0
  while(archive.readUInt32LE(offset)===0x04034b50){
    const length=archive.readUInt32LE(offset+18),nameLength=archive.readUInt16LE(offset+26),extra=archive.readUInt16LE(offset+28)
    const name=archive.subarray(offset+30,offset+30+nameLength).toString('utf8'),start=offset+30+nameLength+extra
    const bytes=inflateRawSync(archive.subarray(start,start+length))
    assert.equal(crc32(bytes),archive.readUInt32LE(offset+14));assert.equal(bytes.length,archive.readUInt32LE(offset+22))
    result.set(name,bytes.toString('utf8'));offset=start+length
  }
  assert.equal(archive.readUInt32LE(offset),0x02014b50)
  return result
}
const crash='crash-2026-11-04T00-00-00-000Z-host.log'
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'tw-diagnostic-中文 ')),logs=join(root,'logs'),home=join(root,'home')
  t.after(()=>rm(root,{recursive:true,force:true}))
  await mkdir(logs);await mkdir(home)
  return {root,logs,home,
    inventory:{release:{productVersion:'0.2.108-test',dshVersion:'0.2.2-alpha.3',nodeVersion:process.versions.node,private:'hidden-release'},components:[{id:'python',version:'3.12',status:'ready',source:'release-bundled',path:'hidden-path'}]},
    importStatus:{state:'complete',imported:12,source:'hidden-source',message:'hidden-message',issues:['hidden-issue']},
  }
}

test('ZIP preserves diagnostic facts and public versions without reading private data or projecting extra fields',async t=>{
  const args=await fixture(t)
  await writeFile(join(args.logs,crash),'模型接口失败：duplicate field `reasoning`\nAuthorization: Bearer synthetic-secret\n'+JSON.stringify({message:'HTTP 400',requestBody:{messages:['private-prompt']},client_id:'private-client',access_token:'private-token'})+'\n')
  await writeFile(join(args.logs,'credentials.json'),'must-not-read')
  await writeFile(join(args.home,'signed-configuration.json'),'must-not-read')
  await mkdir(join(args.home,'sessions'));await writeFile(join(args.home,'sessions/private.log'),'must-not-read')
  const result=await exportDiagnostics(args),files=unzip(result.archive),all=[...files.values()].join('\n')
  assert.match(result.filename,/^TokenWorks-diagnostics-[\w-]+\.zip$/u)
  assert.equal(JSON.parse(files.get('components.json')).release.productVersion,'0.2.108-test')
  assert.equal(JSON.parse(files.get('import-status.json')).imported,12)
  assert.match(all,/duplicate field `reasoning`/);assert.match(all,/HTTP 400/)
  assert.doesNotMatch(all,/synthetic-secret|private-prompt|private-client|private-token|must-not-read|hidden-/)
  assert.equal(JSON.parse(result.report).files[0].status,'included')
})

test('multiline JSON and inspected error bodies are removed together with client IDs and callback credentials',()=>{
  const text='Authorization: Bearer abc-example\n"refresh_token": "def-example",\nhttps://id.example/cb?client_id=id-example&code=code-example&state=state-example\nBearer xyz-example\n'+
    'requestBody: {\n messages: [{content: "private-message"}],\n nested: {value: "private-nested"}\n},\nstatus: 400\n'+
    '"prompt": "private first\nprivate second",\nclientId=private-id\n'+
    JSON.stringify({message:'invalid_request_error',messages:[{content:'private text'}],api_key:'key-example'})+'\nC:\\Users\\Test\\项目\\app.js'
  const result=redactDiagnostic(text,{PROGRAM:'C:\\Users\\Test\\项目'})
  assert.doesNotMatch(result,/abc-example|def-example|id-example|code-example|state-example|xyz-example|key-example|private/)
  assert.match(result,/invalid_request_error/);assert.match(result,/<PROGRAM>/);assert.match(result,/status: 400/)
})

test('missing logs are explicit and oversized records never export a tail detached from its sensitive field',async t=>{
  const args=await fixture(t)
  const missing=await exportDiagnostics({...args,logs:join(args.root,'absent')})
  assert.equal(JSON.parse(missing.report).files[0].status,'missing')
  await writeFile(join(args.logs,crash),'requestBody: "'+ 'secret-body\n'.repeat(60000)+'"\n')
  const output=await exportDiagnostics(args),files=unzip(output.archive)
  assert.equal(JSON.parse(output.report).files[0].status,'too-large')
  assert.ok(!files.has('logs/'+crash));assert.doesNotMatch([...files.values()].join('\n'),/secret-body/)
  await rm(join(args.logs,crash));await mkdir(join(args.logs,crash))
  assert.equal(JSON.parse((await exportDiagnostics(args)).report).files[0].status,'not-regular')
})

test('owned-root checks reject traversal and intermediate directory junctions',async t=>{
  const args=await fixture(t),outside=join(args.root,'outside')
  await mkdir(outside);await writeFile(join(outside,'private.log'),'external-secret')
  await symlink(outside,join(args.logs,'redirect'),process.platform==='win32'?'junction':'dir')
  assert.equal((await boundedFile(args.logs,'redirect/private.log',1024,false)).status,'not-regular')
  assert.equal((await boundedFile(args.logs,'../outside/private.log',1024,false)).status,'outside-root')
})

test('only the five newest exact crash names are read; arbitrary logs and nested directories stay excluded',async t=>{
  const args=await fixture(t)
  for(let day=1;day<=7;day++)await writeFile(join(args.logs,`crash-2026-11-0${day}T00-00-00-000Z-renderer.log`),'phase: startup\n')
  await writeFile(join(args.logs,'other-private.log'),'private-arbitrary-file')
  await writeFile(join(args.logs,'crash-private-main.log'),'private-arbitrary-file')
  const files=unzip((await exportDiagnostics(args)).archive)
  assert.equal([...files.keys()].filter(name=>name.startsWith('logs/')).length,5)
  assert.ok(!files.has('logs/crash-2026-11-01T00-00-00-000Z-renderer.log'))
  assert.doesNotMatch([...files.values()].join('\n'),/private-arbitrary-file/)
})

test('exports update phases across rotation and configuration counters without private or malformed records', async t => {
  const args = await fixture(t)
  const dir = join(args.logs, 'campus-updates')
  await mkdir(dir)
  const row = { time:'2026-11-05T02:35:00.000Z', version:'0.2.108-test.20261105.2', targetVersion:'0.2.108',
    phase:'ready', message:'private-message', technicalDetails:'private-details' }
  await writeFile(join(dir,'operations.previous.jsonl'), JSON.stringify(row) + '\n')
  await writeFile(join(dir,'operations.jsonl'), [JSON.stringify({...row,phase:'installing'}),
    JSON.stringify({...row,version:['0.2.108']}), 'private-damaged-line'].join('\n'))
  const contentUpdate = {state:'current',policy:'stable',revision:7,highestRevision:7,issue:'private-issue'}
  const files = unzip((await exportDiagnostics({...args,contentUpdate})).archive)
  const update = JSON.parse(files.get('update-status.json'))
  assert.deepEqual(update.events.map(event=>event.phase), ['ready','installing'])
  assert.equal(update.events[1].targetVersion, '0.2.108')
  assert.equal(JSON.parse(files.get('content-update-status.json')).revision, 7)
  assert.equal(JSON.parse(files.get('summary.json')).files.at(-1).omittedRecords, 2)
  assert.doesNotMatch([...files.values()].join('\n'), /private-/)
})

test('unterminated or escaped sensitive structures cannot expose later payload lines',()=>{
  for(const body of ['requestBody: { nested: ["private-one", {value:"private-two"}]', 'prompt: "private-one\\\"\nprivate-two', "arguments: {x: 'private-one\\\'still-secret', y:'private-two'}"])
    assert.doesNotMatch(redactDiagnostic('phase: boot\n'+body),/private-one|private-two|still-secret/)
})

test('official crash inspect formatting cannot leak continuation fragments of sensitive strings',()=>{
  const error=Object.assign(Error('synthetic HTTP failure'),{requestBody:'private-first\n'+'private-continuation\n'.repeat(20),prompt:'private-prompt\n'.repeat(20),status:400})
  const log=inspect(error,{depth:6,maxStringLength:64*1024,maxArrayLength:100,breakLength:120})
  assert.match(log,/\+\n/u)
  const redacted=redactDiagnostic(log)
  assert.doesNotMatch(redacted,/private-first|private-continuation|private-prompt/)
  assert.match(redacted,/synthetic HTTP failure/);assert.match(redacted,/status: 400/)
})

test('exports nightly version and expanded updater error codes without leaking arbitrary strings', async t => {
  const args = await fixture(t)
  const dir = join(args.logs, 'campus-updates')
  await mkdir(dir)
  const rows = [
    { time: '2026-11-20T01:00:00.000Z', version: '0.2.205-nightly.20261120.1', targetVersion: '0.2.205-nightly.20261120.2', phase: 'error', failedOperation: 'download', errorCode: 'HTTP_503' },
    { time: '2026-11-20T01:01:00.000Z', version: '0.2.205-nightly.20261120.1', phase: 'error', failedOperation: 'check', errorCode: 'ECONNRESET' },
    { time: '2026-11-20T01:02:00.000Z', version: '0.2.205-nightly.20261120.1', phase: 'error', failedOperation: 'install', errorCode: 'EPERM' },
    { time: '2026-11-20T01:03:00.000Z', version: '0.2.205-nightly.20261120.1', phase: 'error', failedOperation: 'download', errorCode: 'ERR_NETWORK_CHANGED' },
    { time: '2026-11-20T01:04:00.000Z', version: '0.2.205-nightly.20261120.1', phase: 'error', failedOperation: 'download', errorCode: 'ERR_zhangsan_secret' },
  ]
  await writeFile(join(dir, 'operations.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  const files = unzip((await exportDiagnostics(args)).archive)
  const update = JSON.parse(files.get('update-status.json'))
  assert.equal(update.events.length, 5)
  assert.equal(update.events[0].version, '0.2.205-nightly.20261120.1')
  assert.equal(update.events[0].targetVersion, '0.2.205-nightly.20261120.2')
  assert.deepEqual(update.events.map(e => e.errorCode), ['HTTP_503', 'ECONNRESET', 'EPERM', 'ERR_NETWORK_CHANGED', undefined])
  assert.doesNotMatch([...files.values()].join('\n'), /zhangsan_secret/)
})
