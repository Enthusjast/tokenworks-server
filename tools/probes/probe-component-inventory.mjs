// Real official Gateway and actual local payload. No model, account or network operation.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,writeFile,symlink} from 'node:fs/promises'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {desktopIdentity} from '../build/desktop-identity.mjs'

const build=resolve(process.argv[2]),upstream=resolve(process.argv[3]),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const home=await mkdtemp(join(root,'.local/inventory-probe-'))
process.env.DSH_HOME=home;process.env.DSH_TELEMETRY_DISABLED='1'
// The built Python lives under .desktop-build/targets/<target>/…, the same layout packaging uses.
// Windows keeps its previous default; TOKENWORKS_DESKTOP_TARGET / TOKENWORKS_DESKTOP_PYTHON override it.
const target=process.env.TOKENWORKS_DESKTOP_TARGET??(process.platform==='win32'?'win-x64':process.platform==='darwin'?`mac-${process.arch}`:`linux-${process.arch}`)
process.env.DSH_OFFICE_PYTHON=process.env.TOKENWORKS_DESKTOP_PYTHON??join(upstream,`apps/desktop/.desktop-build/targets/${target}/runtime/primary-runtime/dependencies/python`,process.platform==='win32'?'python.exe':'bin/python3')
const require=createRequire(join(root,'node_modules/@deepseek-ai/dsh/package.json'))
const load=name=>import(pathToFileURL(require.resolve(name)).href)
const boot=await load('@deepseek-ai/dsh-app-boot'),{runProfile}=await load('@deepseek-ai/dsh/profile-boot')
const project=join(home,'profiles/inventory'),name='@chatecnu-work/dsh-component-inventory-native'
boot.initProfile(project,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])
for(const [id,target]of[['@deepseek-ai',join(root,'node_modules/@deepseek-ai')],[name,join(build,'node_modules',name)]]){
 const dest=join(project,'node_modules',id);await mkdir(dirname(dest),{recursive:true});await symlink(target,dest,'junction')
}
await writeFile(join(project,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'component-inventory',name}]}]))
const installAnchor=require.resolve('@deepseek-ai/dsh/package.json'),profile=boot.loadProfileDirectory('dsh',project,installAnchor)
const app=await runProfile({environment:boot.loadLayeredEnv('dsh'),profile:'inventory',resolvedProfile:{profile,installAnchor},patchFiles:[],args:['--no-open','--host','127.0.0.1','--port','0']})
try{
 const owner=app.ctx.connection.createPeer({principal:{kind:'owner'}}),guest=app.ctx.connection.createPeer({principal:{kind:'inventory-probe-guest',id:'synthetic'}})
 const call=peer=>app.ctx.typertGateway.invoke({peer,namespace:'productComponents',method:'list',args:{}})
 await assert.rejects(call(guest),{code:'remote-access/denied'})
 const snapshot=await call(owner)
 assert.equal(snapshot.release.productName,desktopIdentity().productName)
 assert.equal(snapshot.release.dshVersion,JSON.parse(await (await import('node:fs/promises')).readFile(join(upstream,'package.json'),'utf8')).version)
 for(const id of ['python','office-suite','browser-automation','video-production','local-asr'])assert.equal(snapshot.components.find(x=>x.id===id).status,'ready',id)
 assert.equal(snapshot.release.plugins.builtin.length+snapshot.release.plugins.community.length,JSON.parse(await (await import('node:fs/promises')).readFile(join(build,'packages.json'),'utf8')).length)
 assert.ok(snapshot.release.plugins.community.some(x=>x.name==='@ustc/dsh-mermaid'))
 assert.ok(!JSON.stringify(snapshot).includes(home));assert.ok(!JSON.stringify(snapshot).includes(upstream))
 const original=process.env.DSH_OFFICE_PYTHON
 process.env.DSH_OFFICE_PYTHON=join(home,'missing-python.exe')
 const missing=await call(owner)
 assert.equal(missing.components.find(x=>x.id==='office-suite').status,'missing')
 process.env.DSH_OFFICE_PYTHON=original
 process.env.DSH_MEDIA_NODE_ENV=home;process.env.DSH_MEDIA_BROWSER=join(home,'missing-browser.exe')
 const missingMedia=await call(owner)
 assert.equal(missingMedia.components.find(x=>x.id==='video-production').status,'missing')
 delete process.env.DSH_MEDIA_NODE_ENV;delete process.env.DSH_MEDIA_BROWSER
 console.log('COMPONENT_INVENTORY_READY: owner/guest access, real packaged component files, public metadata, missing Office/media visibility. No capability execution or UI acceptance implied.')
}finally{await app.shutdown.shutdown(0)}
