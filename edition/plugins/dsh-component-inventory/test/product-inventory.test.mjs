import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { productInventory, inventoryIdentity } from '../lib/product-inventory.js'
import { componentSnapshotResult } from '../lib/typert-schemas.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'tw-inventory-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const identity = inventoryIdentity.parse({ release: {productName:'词元工坊（开发）',productVersion:'0.2.fixture',dshVersion:'0.2.2-alpha.3',dshCommit:'fixture',nodeVersion:'locked-node',pnpmVersion:'11.28.5',packageFlavor:'development',distributionMode:'desktop-release',plugins:{builtin:['@ustc/example'],community:[{name:'community-plugin',version:'1',repository:'https://example.org/project'}]}},
    versions:{electron:'44.7.0',python:'3.12.14',chromium:'149',remotion:'4.0.520',playwright:'1.63'} })
  const options = {identity,coreRoot:join(root,'core'),artifactRoot:join(root,'artifacts'),browserRoot:join(root,'browser'),officePython:join(root,'private-runtime/python.exe'),nodeVersion:'actual-node',readiness:{mediaAvailable:true,office:{version:'office-engine'}}}
  const put = async path => { await mkdir(dirname(path),{recursive:true});await writeFile(path,'fixture') }
  for (const path of [join(options.coreRoot,'package.json'),options.officePython,
    join(options.artifactRoot,'media/browser/chrome-win64/chrome.exe'),join(options.artifactRoot,'node_modules/@remotion/compositor-win32-x64-msvc/ffmpeg.exe'),join(options.artifactRoot,'node_modules/remotion/package.json'),
    join(options.artifactRoot,'media/transcription/Release/whisper-cli.exe'),join(options.artifactRoot,'media/transcription/ggml-tiny-q5_1.bin'),join(options.browserRoot,'node_modules/playwright-core/package.json')]) await put(path)
  return {root,options}
}
test('official bundled resources report readiness without exposing local paths or confusing shell and product versions', async t => {
  const {root,options}=await fixture(t),snapshot=productInventory(options)
  componentSnapshotResult.schema.parse(snapshot)
  assert.equal(snapshot.release.nodeVersion,'actual-node')
  assert.equal(snapshot.release.productVersion,'0.2.fixture')
  assert.equal(snapshot.components.find(x=>x.id==='electron').version,'44.7.0')
  assert.equal(snapshot.components.find(x=>x.id==='electron').status,'available')
  for(const id of ['dsh-core','nodejs','python','office-suite','chromium','browser-automation','video-production','local-asr'])assert.equal(snapshot.components.find(x=>x.id===id).status,'ready')
  assert.ok(!JSON.stringify(snapshot).includes(root))
  assert.doesNotMatch(JSON.stringify(snapshot),/private-runtime/)
})
test('macOS arm64 reads the Chrome for Testing app bundle and the compiled whisper-cli', async t => {
  const {options}=await fixture(t)
  options.identity={...options.identity,release:{...options.identity.release,platform:'darwin-arm64'}}
  const status=()=>Object.fromEntries(productInventory(options).components.map(x=>[x.id,x.status]))
  assert.equal(status().chromium,'missing'); assert.equal(status()['local-asr'],'missing')
  options.artifactRoot=join(options.artifactRoot,'app.asar','dsh','node_modules','@eduwork','dsh-artifact-services')
  for (const path of ['../../../../../media-browser/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing','media/transcription/bin/whisper-cli','media/transcription/ggml-tiny-q5_1.bin']) {
    await mkdir(dirname(join(options.artifactRoot,path)),{recursive:true}); await writeFile(join(options.artifactRoot,path),'fixture')
  }
  assert.equal(status().chromium,'ready'); assert.equal(status()['local-asr'],'ready')
})
test('failed maintained capability checks and missing local files remain visible',async t=>{
  const {options}=await fixture(t)
  options.readiness={mediaAvailable:false,office:null}
  assert.equal(productInventory(options).components.find(x=>x.id==='video-production').status,'missing')
  assert.equal(productInventory(options).components.find(x=>x.id==='chromium').status,'ready')
  await rm(join(options.artifactRoot,'media/browser/chrome-win64/chrome.exe'))
  await rm(join(options.artifactRoot,'media/transcription/ggml-tiny-q5_1.bin'))
  await rm(options.officePython)
  const rows=productInventory(options).components
  for(const id of ['chromium','browser-automation','video-production','python','office-suite','local-asr'])assert.equal(rows.find(x=>x.id===id).status,'missing')
})
test('release origins remain distinct and persisted metadata rejects undeclared private fields',async t=>{
  const {options}=await fixture(t)
  assert.deepEqual(productInventory(options).release.plugins,options.identity.release.plugins)
  assert.throws(()=>inventoryIdentity.parse({...options.identity,accountToken:'private'}))
  assert.throws(()=>inventoryIdentity.parse({...options.identity,release:{...options.identity.release,home:'private'}}))
})
test('an absent Python environment has no system fallback',async t=>{
 const {options}=await fixture(t)
 const rows=productInventory({...options,officePython:undefined}).components
 assert.equal(rows.find(x=>x.id==='python').status,'missing')
 assert.equal(rows.find(x=>x.id==='office-suite').status,'missing')
})

test('system browser hides the pinned version and an unprepared download is not an installed binary', async t => {
  const { options, root } = await fixture(t)
  await rm(join(options.artifactRoot, 'media/browser/chrome-win64/chrome.exe'))
  for (const browserSource of ['system', 'managed-data', 'network-managed']) {
    const result = productInventory({ ...options, readiness: { ...options.readiness, browserSource } })
    componentSnapshotResult.schema.parse(result)
    const browser = result.components.find(item => item.id === 'chromium')
    assert.equal(browser.source, browserSource)
    assert.equal(browser.status, browserSource === 'network-managed' ? 'not-initialized' : 'ready')
    assert.equal(browser.version, browserSource === 'system' ? null : '149')
    assert.equal(browser.path, null)
    assert.ok(!JSON.stringify(result).includes(root))
  }
})
