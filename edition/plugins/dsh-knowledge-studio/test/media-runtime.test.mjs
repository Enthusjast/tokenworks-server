import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,mkdir,writeFile,rm,realpath,readFile,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {preparePinnedBrowser} from '../packages/artifact-services/lib/media-browser.js'
import {canPrepareBrowser,findMediaBrowser,ensureMediaBrowser,createMediaRuntime,inspectMediaRuntime} from '../packages/artifact-services/lib/runtime.js'
import {renderMedia} from '../packages/artifact-services/lib/media.js'
import {prepareComposition} from '../packages/artifact-services/lib/remotion.js'
import {mediaParameters} from '../lib/capabilities.js'

test('capability discovery does not download a browser and silent video is an explicit selection',async()=>{
  const missing=await inspectMediaRuntime({environment:{},platform:'unsupported'})
  assert.equal(missing.available,false)
  assert.match(missing.reason,/^本机媒体/)
  const invalid=await inspectMediaRuntime({environment:{DSH_MEDIA_NODE_ENV:'relative'}})
  assert.equal(invalid.available,false)
  assert.doesNotMatch(invalid.reason,/relative/)
  const silent=mediaParameters('video',{speech:[],music:[]}).find(parameter=>parameter.id==='narration')
  assert.equal(silent.default,'off')
  assert.deepEqual(silent.options.map(option=>option.value),['off'])
  const voiced=mediaParameters('video',{speech:[{id:'local',available:true,voices:[{id:'voice',title:'Voice'}]}],music:[]}).find(parameter=>parameter.id==='narration')
  assert.equal(voiced.default,'on')
  assert.deepEqual(voiced.options.map(option=>option.value),['on','off'])
})

test('managed media uses the supplied browser and rejects incomplete or mixed runtime versions',async t=>{
  const root=await mkdtemp(join(tmpdir(),'artifact-runtime-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const browser=join(root,'chrome.exe')
  await writeFile(browser,'fixture')
  await writeFile(join(root,'package.json'),'{}')
  for(const name of ['remotion','@remotion/bundler','@remotion/renderer','@remotion/media','@remotion/captions','mediabunny','react','react-dom']) {
    const directory=join(root,'node_modules',name)
    await mkdir(directory,{recursive:true})
    await writeFile(join(directory,'package.json'),JSON.stringify({name,version:name==='mediabunny'?'1.55.5':name.startsWith('react')?'18.3.1':'4.0.520'}))
  }
  const environment={DSH_MEDIA_NODE_ENV:root,DSH_MEDIA_BROWSER:browser}
  const runtime=await createMediaRuntime({environment})
  assert.equal(runtime.browserExecutable,await realpath(browser))
  assert.equal(runtime.nodeEnv,await realpath(root))
  await assert.rejects(createMediaRuntime({environment:{DSH_MEDIA_NODE_ENV:root}}),/requires absolute/)
  await writeFile(join(root,'node_modules','remotion','package.json'),'{"version":"4.0.499"}')
  await assert.rejects(createMediaRuntime({environment}),/version mismatch/)
  await assert.rejects(createMediaRuntime({environment,signal:AbortSignal.abort()}),{name:'AbortError'})
})

test('the packaged Studio template bundles without a webpack cache beside the installed package',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'artifact-media-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const bundles=[]
  const renderer={selectComposition:async()=>({}),makeCancelSignal:()=>({cancelSignal:()=>{},cancel:()=>{}}),renderMedia:async()=>{}}
  const runtime={browserExecutable:process.execPath,managedRequire:name=>name==='@remotion/bundler'?{bundle:async options=>{bundles.push(options);return 'serve-url'}}:renderer}
  const request={id:'cache',kind:'video',title:'Synthetic',segments:[{heading:'Synthetic',bullets:['Synthetic'],narration:''}],options:{narration:'off',subtitles:'off'}}
  await renderMedia(request,directory,undefined,()=>{},undefined,{runtime})
  await prepareComposition({entryPoint:join(directory,'src/index.ts'),id:'EcnuVideo',runtime})
  assert.deepEqual(bundles.map(options=>options.enableCaching),[false,true])
})

test('browser discovery is offline and supports overrides, installed browsers and the pinned platforms', async t => {
  const root = await mkdtemp(join(tmpdir(), 'browser-discovery-'))
  t.after(() => rm(root, {recursive:true,force:true}))
  const edge = join(root, 'Microsoft/Edge/Application/msedge.exe')
  const override = join(root, 'custom.exe')
  await mkdir(join(root, 'Microsoft/Edge/Application'), {recursive:true})
  await Promise.all([writeFile(edge, 'Edge'), writeFile(override, 'custom')])
  const environment = {ProgramFiles:root, DSH_HOME:root}
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network') })
  const options = {platform:'win32', arch:'x64', environment}
  assert.equal(findMediaBrowser(options), edge)
  assert.equal(await ensureMediaBrowser(options), edge)
  environment.DSH_MEDIA_BROWSER = override
  assert.equal(await ensureMediaBrowser(options), override)
  for (const [platform,arch] of [['win32','x64'],['darwin','arm64'],['linux','x64']]) {
    assert.equal(canPrepareBrowser({platform,arch}), true)
  }
  await assert.rejects(ensureMediaBrowser({platform:'unsupported',environment:{}}), /浏览器/)
  await assert.rejects(ensureMediaBrowser({...options,signal:AbortSignal.abort()}), {name:'AbortError'})
  assert.equal(network.mock.callCount(), 0)
})

test('verified cache is published once, survives concurrent cancellation and rejects mismatched bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'browser-cache-'))
  t.after(() => rm(root, {recursive:true,force:true}))
  // Stored ZIP with a single inert text file named fixture/chrome.
  const bytes = Buffer.from('UEsDBBQAAAAAAAAAAAAQKhOHDwAAAA8AAAAOAAAAZml4dHVyZS9jaHJvbWVmaXh0dXJlIGJyb3dzZXJQSwECAAAUAAAAAAAAAAAAECoThw8AAAAPAAAADgAAAAAAAAAAAAAAAAAAAAAAZml4dHVyZS9jaHJvbWVQSwUGAAAAAAEAAQA8AAAAOwAAAAAA', 'base64')
  const asset = {url:'https://example.invalid/test.zip',sha256:createHash('sha256').update(bytes).digest('hex'),executable:'fixture/chrome'}
  const network = t.mock.method(globalThis, 'fetch', async (url,{redirect}) => {
    assert.equal(url, asset.url)
    assert.equal(redirect, 'error')
    return new Response(bytes)
  })
  await assert.rejects(preparePinnedBrowser({...asset,sha256:'0'.repeat(64)},root), /SHA-256/)
  assert.deepEqual(await readdir(root), [])
  await assert.rejects(preparePinnedBrowser({...asset,executable:'absent'},root), /可执行文件/)
  assert.deepEqual(await readdir(root), [])
  const controller = new AbortController()
  const first = preparePinnedBrowser(asset,root,controller.signal)
  const second = preparePinnedBrowser(asset,root)
  controller.abort()
  await assert.rejects(first,{name:'AbortError'})
  const path = await second
  assert.equal(await readFile(path,'utf8'), 'fixture browser')
  assert.equal(await preparePinnedBrowser(asset,root),path)
  assert.deepEqual(await readdir(root),[asset.sha256])
  assert.equal(network.mock.callCount(),3)
})

test('Remotion retries a system browser startup failure exactly once with the verified fallback', async () => {
  const attempted = []
  let failure = 'Failed to launch the browser process!'
  const renderer = {selectComposition:async ({browserExecutable}) => {
    attempted.push(browserExecutable)
    if (browserExecutable === 'system') throw Error(failure)
    return {id:'fixture'}
  }}
  const runtime = {browserExecutable:'system',fallbackBrowser:async ()=>'verified',
    managedRequire:name=>name==='@remotion/bundler'?{bundle:async()=> 'https://example.invalid/'}:renderer}
  const prepared = await prepareComposition({id:'fixture',runtime})
  assert.equal(prepared.browserExecutable, 'verified')
  assert.deepEqual(attempted,['system','verified'])
  failure='composition not found'
  await assert.rejects(prepareComposition({id:'fixture',runtime}), /composition not found/)
  assert.deepEqual(attempted,['system','verified','system'])
})
