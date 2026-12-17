import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {verifiedSoftwareRelease,requireNsisRelease,requireInstallableRelease,softwareUpdateSource,softwareTargetOf} from '../lib/software-update-protocol.mjs'
import {fixture} from './software-update-fixture.mjs'

test('the existing signed JSON protocol identifies an NSIS installer without inventing a new feed format',()=>{
  const f=fixture(),release=f.check()
  assert.equal(release.version,'0.2.109');assert.equal(release.available,true)
  assert.equal(requireNsisRelease(release).artifact.sha256,f.artifact.sha256)
  assert.equal(release.artifact.sha256Url,f.artifact.url+'.sha256')
  assert.equal(f.check(f.manifest,{currentVersion:'0.2.109'}).available,false)
})

test('signature verification binds raw bytes and rejects missing, forged and oversized inputs',()=>{
  const f=fixture(),[body,signature]=f.signed(f.manifest)
  assert.throws(()=>verifiedSoftwareRelease(Buffer.concat([body,Buffer.from('\n')]),signature,f.options),{code:'invalid-signature'})
  for(const invalid of [Buffer.alloc(0),Buffer.from('bad'),Buffer.from(Buffer.alloc(64).toString('base64'))])
    assert.throws(()=>verifiedSoftwareRelease(body,invalid,f.options),{code:'invalid-signature'})
  assert.throws(()=>verifiedSoftwareRelease(Buffer.alloc(1024*1024+1),signature,f.options),{code:'oversized-manifest'})
  assert.throws(()=>verifiedSoftwareRelease(body,Buffer.alloc(1025),f.options),{code:'oversized-manifest'})
})

test('wrong school, platform, channel and stable prereleases cannot become install targets',()=>{
  const f=fixture()
  for(const changes of [{distribution:'other-school'},{target:'windows-arm64'},{channel:'development'},{schemaVersion:2}])
    assert.throws(()=>f.check({...f.manifest,...changes}),{code:'wrong-edition'})
  assert.throws(()=>f.check({...f.manifest,version:'0.2.109-dev.1'}),{code:'prerelease-on-stable'})
  assert.throws(()=>f.check({...f.manifest,version:'0.2.0109'}),{code:'invalid-version'})
})

test('expired, undated and rolled-back releases fail',()=>{
  const f=fixture()
  assert.throws(()=>f.check({...f.manifest,expiresAt:'2026-11-01T00:00:00Z'}),{code:'expired'})
  for(const expiresAt of ['tomorrow','2026-11-31T00:00:00Z',7])
    assert.throws(()=>f.check({...f.manifest,expiresAt}),{code:'invalid-expiry'})
  for(const expiresAt of [undefined,'',null])
    assert.throws(()=>f.check({...f.manifest,expiresAt}),{code:'invalid-expiry'})
  assert.throws(()=>f.check(f.manifest,{highestVersion:'0.2.110'}),{code:'rollback'})
})

test('artifact URLs cannot escape the signed school channel through normalization or credentials',()=>{
  const f=fixture()
  const paths=['http://updates.example/school/stable/a.exe','https://other.example/school/stable/a.exe',
    'https://updates.example/school/development/a.exe','https://updates.example/school/stable/../a.exe',
    'https://updates.example/school/stable/%2e%2e/a.exe','https://updates.example/school/stable/%2Fa.exe',
    'https://updates.example/school/stable/\\a.exe','https://user:secret@updates.example/school/stable/a.exe',
    f.artifact.url.replace('/stable/', '/stable/%ZZ/'), f.artifact.url+'?secret=synthetic',f.artifact.url+'#fragment']
  for(const url of paths){
    assert.throws(()=>f.check({...f.manifest,artifacts:[{...f.artifact,url}]}),error=>['invalid-url','untrusted-artifact'].includes(error.code))
    assert.throws(()=>f.check({...f.manifest,artifacts:[{...f.artifact,sha256Url:url}]}),error=>['invalid-url','untrusted-artifact'].includes(error.code))
  }
})

test('signed metadata must still name one portable file with a positive size and a SHA-256 digest',()=>{
  const f=fixture()
  for(const changes of [{bytes:0},{bytes:1.5},{sha256:'bad'},{fileName:'CON.exe'},{fileName:'../app.exe'},
    {fileName:'app.exe:stream'},{fileName:'app.exe.'},{fileName:'different.exe'},{shell:'wails'}])
    assert.throws(()=>f.check({...f.manifest,artifacts:[{...f.artifact,...changes}]}),{code:'invalid-artifact'})
  assert.throws(()=>f.check({...f.manifest,artifacts:[f.artifact,f.artifact]}),{code:'invalid-artifact'})
})

test('authentic legacy ZIP metadata is readable but cannot be handed to the official NSIS installer',()=>{
  const f=fixture(),fileName='TokenWorks-0.2.109-windows-x64-electron.zip'
  const legacy=f.check({...f.manifest,artifacts:[{...f.artifact,fileName,url:`https://updates.example/school/stable/0.2.109/${fileName}`} ]})
  assert.equal(legacy.format,'legacy-zip')
  assert.throws(()=>requireNsisRelease(legacy),{code:'legacy-installer'})
})

test('build metadata is preserved in a release identity and ignored for version precedence',()=>{
  const f=fixture()
  const release=f.check({...f.manifest,version:'0.2.109+build-2'},{currentVersion:'0.2.109+earlier',highestVersion:'0.2.109+build.9'})
  assert.equal(release.version,'0.2.109+build-2')
  assert.equal(release.available,false)
  assert.throws(()=>f.check({...f.manifest,version:'0.2.109+bad..identifier'}),{code:'invalid-version'})
})

test('invalid midnight is rejected instead of extending the expiration into the following day',()=>{
  const f=fixture()
  assert.throws(()=>f.check({...f.manifest,expiresAt:'2026-12-05T24:00:00Z'}),{code:'invalid-expiry'})
})

test('the published 201 update source is a valid school route that old clients never read',async()=>{
  const {readFile}=await import('node:fs/promises')
  const {softwareUpdateSource}=await import('../lib/software-update-protocol.mjs')
  const config=JSON.parse(await readFile(new URL('../../../publisher/desktop-updates.json',import.meta.url),'utf8'))
  const publisher=JSON.parse(await readFile(new URL('../../../publisher/publisher-bootstrap.json',import.meta.url),'utf8'))
  const source=softwareUpdateSource({...config,manifestURL:`${config.baseURL}/stable/latest-windows-amd64.json`})
  assert.equal(source.baseURL,config.baseURL)
  // 0.2.109 及更早版本读旧地址；201 的清单放在别处，旧更新器不会把新底座当成自己的更新。
  assert.ok(!publisher.updates.manifestURL.startsWith(config.baseURL+'/'))
  assert.notEqual(config.distribution,'tokenworks')
})

test('a Linux source accepts only the signed AppImage of the linux-x64 manifest',()=>{
  const f=fixture('linux-x64')
  const release=f.check()
  assert.equal(release.format,'appimage')
  assert.equal(requireInstallableRelease(release,'linux-x64'),release)
  assert.throws(()=>requireInstallableRelease(release,'windows-amd64'),{code:'legacy-installer'})
  assert.throws(()=>f.check({...f.manifest,target:'windows-amd64'}),{code:'wrong-edition'})
  assert.throws(()=>f.check({...f.manifest,artifacts:[{...f.artifact,flavor:'offline'}]}),{code:'invalid-artifact'})
  const exe={...f.artifact,fileName:'TokenWorks-0.2.205-linux.exe',url:f.artifact.url.replace(/[^/]+$/,'TokenWorks-0.2.205-linux.exe')}
  assert.throws(()=>f.check({...f.manifest,artifacts:[exe]}),{code:'invalid-artifact'})
  // A Windows source never accepts the Linux manifest.
  const windows=fixture()
  assert.throws(()=>windows.check({...windows.manifest,target:'linux-x64'}),{code:'wrong-edition'})
})

test('a macOS source accepts only the signed ZIP of the darwin-arm64 manifest, with its SHA-512',()=>{
  const f=fixture('darwin-arm64')
  const release=f.check()
  assert.equal(release.format,'mac-zip')
  assert.equal(release.artifact.sha512,f.artifact.sha512)
  assert.equal(requireInstallableRelease(release,'darwin-arm64'),release)
  assert.throws(()=>requireInstallableRelease(release,'windows-amd64'),{code:'legacy-installer'})
  assert.throws(()=>requireInstallableRelease(fixture().check(),'darwin-arm64'),{code:'legacy-installer'})
  // MacUpdater checks the archive by SHA-512: a manifest without it is refused rather than downloaded unchecked.
  const {sha512,...withoutSha512}=f.artifact
  assert.ok(sha512)
  assert.throws(()=>f.check({...f.manifest,artifacts:[withoutSha512]}),{code:'invalid-artifact'})
  assert.throws(()=>f.check({...f.manifest,artifacts:[{...f.artifact,flavor:'offline'}]}),{code:'invalid-artifact'})
  const dmg={...f.artifact,fileName:'TokenWorks-0.2.109-mac-arm64.dmg',url:f.artifact.url.replace(/[^/]+$/,'TokenWorks-0.2.109-mac-arm64.dmg')}
  assert.throws(()=>f.check({...f.manifest,artifacts:[dmg]}),{code:'invalid-artifact'})
  assert.throws(()=>f.check({...f.manifest,target:'windows-amd64'}),{code:'wrong-edition'})
  // Neither the Windows nor the Linux source accepts the macOS manifest.
  for(const target of ['windows-amd64','linux-x64']){
    const other=fixture(target)
    assert.throws(()=>other.check({...other.manifest,target:'darwin-arm64'}),{code:'wrong-edition'})
  }
})

test('the runtime target follows the platform and the sealed route keeps its base',()=>{
  assert.equal(softwareTargetOf('win32','x64'),'windows-amd64')
  assert.equal(softwareTargetOf('linux','x64'),'linux-x64')
  assert.equal(softwareTargetOf('linux','arm64'),undefined)
  assert.equal(softwareTargetOf('darwin','arm64'),'darwin-arm64')
  assert.equal(softwareTargetOf('darwin','x64'),undefined)
  const f=fixture()
  const key=f.source.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')
  const linux=softwareUpdateSource({manifestURL:'https://updates.example/school/stable/latest-windows-amd64.json',publicKey:key,distribution:'tokenworks',target:'linux-x64'})
  assert.equal(linux.baseURL,'https://updates.example/school')
  assert.equal(linux.target,'linux-x64')
  assert.throws(()=>softwareUpdateSource({manifestURL:'https://updates.example/school/stable/latest-windows-amd64.json',publicKey:key,distribution:'tokenworks',target:'mac-arm64'}),{code:'invalid-source'})
})

test('a manifest signed by the offline backup key is accepted, any other key is not',()=>{
  const f=fixture()
  const raw=key=>key.export({format:'der',type:'spki'}).subarray(-32).toString('base64')
  const backup=generateKeyPairSync('ed25519'),stranger=generateKeyPairSync('ed25519')
  const manifestURL='https://updates.example/school/stable/latest-windows-amd64.json'
  const source=softwareUpdateSource({manifestURL,publicKey:raw(f.source.publicKey),backupPublicKey:raw(backup.publicKey),distribution:'tokenworks'})
  const body=Buffer.from(JSON.stringify(f.manifest))
  const by=key=>Buffer.from(sign(null,body,key).toString('base64')+'\n')
  assert.equal(verifiedSoftwareRelease(body,by(backup.privateKey),{...f.options,source}).version,'0.2.109')
  assert.equal(verifiedSoftwareRelease(...f.signed(f.manifest),{...f.options,source}).version,'0.2.109')
  assert.throws(()=>verifiedSoftwareRelease(body,by(stranger.privateKey),{...f.options,source}),{code:'invalid-signature'})
  // Without a sealed backup key the backup signature means nothing.
  assert.throws(()=>verifiedSoftwareRelease(body,by(backup.privateKey),f.options),{code:'invalid-signature'})
  assert.throws(()=>softwareUpdateSource({manifestURL,publicKey:raw(f.source.publicKey),backupPublicKey:raw(f.source.publicKey),distribution:'tokenworks'}),{code:'invalid-key'})
  assert.throws(()=>softwareUpdateSource({manifestURL,publicKey:raw(f.source.publicKey),backupPublicKey:'short',distribution:'tokenworks'}),{code:'invalid-key'})
})

test('the headless Runtime reads its own signed tarball feed and never an Electron installer',()=>{
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const key=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')
  const source=softwareUpdateSource({manifestURL:'https://tokenworks.ustc.edu.cn/runtime/stable/latest-runtime-linux-x64.json',publicKey:key,distribution:'tokenworks-runtime',target:'runtime-linux-x64'})
  assert.equal(source.baseURL,'https://tokenworks.ustc.edu.cn/runtime')
  assert.equal(source.target,'runtime-linux-x64')
  const fileName='tokenworks-runtime-0.3.4-linux-x64.tar.zst'
  const artifact={flavor:'tarball',shell:'runtime',fileName,bytes:123,sha256:createHash('sha256').update('synthetic tarball').digest('hex'),
    url:`https://tokenworks.ustc.edu.cn/runtime/stable/0.3.4/${fileName}`}
  const manifest={schemaVersion:1,distribution:'tokenworks-runtime',channel:'stable',target:'runtime-linux-x64',version:'0.3.4',
    publishedAt:'2026-12-18T00:00:00Z',expiresAt:'2027-03-18T00:00:00Z',artifacts:[artifact]}
  const signed=value=>{const body=Buffer.from(JSON.stringify(value));return [body,Buffer.from(sign(null,body,privateKey).toString('base64')+'\n')]}
  const options={source,selectedChannel:'stable',currentVersion:'0.3.3',highestVersion:null,now:Date.parse('2026-12-19T00:00:00Z')}
  const release=verifiedSoftwareRelease(...signed(manifest),options)
  assert.equal(release.format,'runtime-tarball');assert.equal(release.available,true)
  assert.equal(release.artifact.sha256Url,artifact.url+'.sha256')
  assert.equal(verifiedSoftwareRelease(...signed(manifest),{...options,currentVersion:'0.3.4'}).available,false)
  // 桌面安装包不能冒充 Runtime 包，Runtime 包也不能交给桌面更新器去装。
  assert.throws(()=>verifiedSoftwareRelease(...signed({...manifest,artifacts:[{...artifact,shell:'electron'}]}),options),{code:'invalid-artifact'})
  assert.throws(()=>verifiedSoftwareRelease(...signed({...manifest,artifacts:[{...artifact,fileName:'TokenWorks-0.3.4-linux-x86_64.AppImage'}]}),options),{code:'invalid-artifact'})
  assert.throws(()=>requireInstallableRelease(release,'linux-x64'),{code:'legacy-installer'})
  // 测试包（带预发布后缀）只能走 development 渠道。
  const development=softwareUpdateSource({manifestURL:'https://tokenworks.ustc.edu.cn/runtime/development/latest-runtime-linux-x64.json',publicKey:key,distribution:'tokenworks-runtime',target:'runtime-linux-x64'})
  const pre={...manifest,channel:'development',version:'0.3.4-test.20261218.1',artifacts:[{...artifact,url:artifact.url.replace('/stable/','/development/')}]}
  assert.equal(verifiedSoftwareRelease(...signed(pre),{...options,source:development,selectedChannel:'development'}).version,'0.3.4-test.20261218.1')
  assert.throws(()=>verifiedSoftwareRelease(...signed(pre),options),{code:'wrong-edition'})
})

test('the published stable source seals a backup key that nightly builds do not inherit',async()=>{
  const {desktopUpdateConfig}=await import('../../../../tools/build/desktop-identity.mjs')
  const stable=desktopUpdateConfig('stable')
  const source=softwareUpdateSource({manifestURL:`${stable.baseURL}/stable/latest-windows-amd64.json`,publicKey:stable.publicKey,backupPublicKey:stable.backupPublicKey,distribution:stable.distribution})
  assert.ok(source.backupPublicKey)
  const nightlyKey=generateKeyPairSync('ed25519').publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')
  assert.equal(desktopUpdateConfig('nightly',{TOKENWORKS_NIGHTLY_PUBLIC_KEY:nightlyKey}).backupPublicKey,undefined)
})

test('the published source seals the Windows publisher for stable and nightly, and rejects a malformed one',async()=>{
  const {desktopUpdateConfig}=await import('../../../../tools/build/desktop-identity.mjs')
  const stable=desktopUpdateConfig('stable')
  const manifestURL=`${stable.baseURL}/stable/latest-windows-amd64.json`
  const source=softwareUpdateSource({manifestURL,publicKey:stable.publicKey,windowsPublisher:stable.windowsPublisher,distribution:stable.distribution})
  assert.equal(source.windowsPublisher.organization,'中国科学技术大学')
  assert.equal(source.windowsPublisher.trustedKeys.length,1)
  const nightlyKey=generateKeyPairSync('ed25519').publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')
  assert.deepEqual(desktopUpdateConfig('nightly',{TOKENWORKS_NIGHTLY_PUBLIC_KEY:nightlyKey}).windowsPublisher,stable.windowsPublisher)
  assert.equal(softwareUpdateSource({manifestURL,publicKey:stable.publicKey,distribution:stable.distribution}).windowsPublisher,undefined)
  assert.throws(()=>softwareUpdateSource({manifestURL,publicKey:stable.publicKey,windowsPublisher:{organization:'x'},distribution:stable.distribution}),{code:'invalid-publisher'})
})
