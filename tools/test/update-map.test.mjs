import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { addImmutableRedirect, parseUpdateMap } from '../release/update-map.mjs'
const route='/claude/tokenworks-updates/stable/0.2.3/TokenWorks-0.2.3-macos-arm64.zip'
const link='https://pan.ustc.edu.cn/seafile/seafhttp/f/abc123/'
const empty='map $uri $tokenworks_update_redirect {\n    default "";\n}\n'
const previous=addImmutableRedirect(empty,route,link)
test('same artifact is idempotent; new versions append and conflicting routes fail',()=>{
 assert.equal(addImmutableRedirect(previous,route,link),previous)
 assert.throws(()=>addImmutableRedirect(previous,route,link.replace('abc123','deadbeef')),/不能改指向/)
 const next=addImmutableRedirect(previous,route.replaceAll('0.2.3','0.2.4'),link)
 assert.equal(parseUpdateMap(next).size,2)
 assert.throws(()=>parseUpdateMap(previous.replace('\n}',`\n    ${route} ${link};\n}`)),/重复/)
})
test('deployment rejects removals and retargeting before sync; rollback of latest pointers stays separate',()=>{
 const root=mkdtempSync(join(tmpdir(),'tokenworks-map-test-'))
 try {
  const old=join(root,'old'),next=join(root,'next');writeFileSync(old,previous)
  const check=text=>{writeFileSync(next,text);return spawnSync('python3',['deploy/validate-update-map.py',next,old],{encoding:'utf8'})}
  assert.equal(check(previous).status,0)
  assert.equal(check(addImmutableRedirect(previous,route.replaceAll('0.2.3','0.2.4'),link)).status,0)
  assert.equal(check(empty).status,1)
  assert.equal(check(previous.replace('abc123','deadbeef')).status,1)
  assert.equal(check(previous.replace('\n}',`\n    ${route} ${link};\n}`)).status,1)
  const script=readFileSync('deploy/sync-updates.sh','utf8')
  assert.ok(script.indexOf('validate-update-map.py')<script.indexOf('# 1.'))
  assert.ok(script.includes('for g in "$f.sig" "$f"'))
 }finally{rmSync(root,{recursive:true,force:true})}
})

test('only the three public installer aliases can move; versioned routes remain protected', async()=>{
 const {downloadRoutes,setDownloadRedirect}=await import('../release/update-map.mjs')
 const root=mkdtempSync(join(tmpdir(),'tokenworks-alias-test-'))
 try {
  let old=previous
  for(const alias of Object.values(downloadRoutes)) old=setDownloadRedirect(old,alias,link)
  let next=old
  for(const alias of Object.values(downloadRoutes)) next=setDownloadRedirect(next,alias,link.replace('abc123','deadbeef'))
  const oldFile=join(root,'old'),newFile=join(root,'next')
  writeFileSync(oldFile,old);writeFileSync(newFile,next)
  const check=()=>spawnSync('python3',['deploy/validate-update-map.py',newFile,oldFile],{encoding:'utf8'})
  assert.equal(check().status,0)
  assert.equal(parseUpdateMap(next).get(route),link)
  assert.throws(()=>setDownloadRedirect(old,route,link),/不是固定/)
  assert.throws(()=>setDownloadRedirect(old,downloadRoutes.macos,'https://example.com/'),/无效/)
  writeFileSync(newFile,next.replace(`${route} ${link}`,`${route} ${link.replace('abc123','deadbeef')}`))
  assert.equal(check().status,1)
  writeFileSync(newFile,next.split('\n').filter(l=>!l.includes(downloadRoutes.macos)).join('\n'))
  assert.equal(check().status,1)
 }finally{rmSync(root,{recursive:true,force:true})}
})
test('installer CLI validates the whole batch before writing and leaves missing platforms alone',()=>{
 const root=mkdtempSync(join(tmpdir(),'tokenworks-installer-test-'))
 try{
  const map=join(root,'nginx','tokenworks-updates-map.conf')
  mkdirSync(join(root,'nginx'))
  writeFileSync(map,previous)
  const run=(version,...specs)=>spawnSync(process.execPath,['tools/release/update-downloads.mjs',root,version,...specs],{encoding:'utf8'})
  assert.equal(run('0.2.9',`TokenWorks-0.2.9-macos-arm64.dmg=${link}`,`TokenWorks-0.2.9-windows-x64-setup.exe=https://example.com/`).status,1)
  assert.equal(readFileSync(map,'utf8'),previous)
  assert.equal(run('0.2.9-dev.20261011.1',`TokenWorks-0.2.9-macos-arm64.dmg=${link}`).status,1)
  assert.equal(run('0.2.9',`TokenWorks-0.2.9-windows-x64-electron.zip=${link}`).status,1)
  assert.equal(run('0.2.9',`TokenWorks-0.2.9-macos-arm64.dmg=${link}`,`TokenWorks-0.2.9-windows-x64-setup.exe=${link}`,`TokenWorks-0.2.9-x86_64.AppImage=${link}`).status,0)
  const old=readFileSync(map,'utf8')
  assert.equal(run('0.2.10',`TokenWorks-0.2.10-macos-arm64.dmg=${link.replace('abc123','deadbeef')}`).status,0)
  const next=parseUpdateMap(readFileSync(map,'utf8'))
  assert.equal([...next.values()].filter(v=>v===link.replace('abc123','deadbeef')).length,1)
  assert.equal(next.size,parseUpdateMap(old).size)
 }finally{rmSync(root,{recursive:true,force:true})}
})
test('new-base desktop routes share the map and its immutability rules',()=>{
 const desktop='/claude/tokenworks-updates/desktop/stable/mac-arm64/TokenWorks-0.2.201-mac-arm64.zip'
 const nightly='/claude/tokenworks-updates/desktop/nightly/mac-arm64/TokenWorks-Nightly-0.2.204-nightly.20261119.1-mac-arm64.zip'
 const next=addImmutableRedirect(addImmutableRedirect(previous,desktop,link),nightly,link)
 assert.equal(parseUpdateMap(next).get(desktop),link)
 assert.equal(parseUpdateMap(next).get(nightly),link)
 assert.throws(()=>addImmutableRedirect(previous,'/claude/tokenworks-updates/desktop/mac-arm64/x.zip',link),/无效/)
 const root=mkdtempSync(join(tmpdir(),'tokenworks-map-test-'))
 try {
  const old=join(root,'old'),candidate=join(root,'next');writeFileSync(old,next);writeFileSync(candidate,next)
  assert.equal(spawnSync('python3',['deploy/validate-update-map.py',candidate,old],{encoding:'utf8'}).status,0)
  writeFileSync(candidate,previous)
  assert.equal(spawnSync('python3',['deploy/validate-update-map.py',candidate,old],{encoding:'utf8'}).status,1)
 } finally { rmSync(root,{recursive:true,force:true}) }
})
test('nightly fixed download entries can be repointed like the stable ones, and pass the server-side validator',async()=>{
 const {nightlyDownloadRoutes,setDownloadRedirect}=await import('../release/update-map.mjs')
 let text=previous
 for(const route of Object.values(nightlyDownloadRoutes)) text=setDownloadRedirect(text,route,link)
 const moved=link.replace('abc123','deadbeef')
 text=setDownloadRedirect(text,nightlyDownloadRoutes.windows,moved)
 const entries=parseUpdateMap(text)
 assert.equal(entries.get(nightlyDownloadRoutes.windows),moved)
 assert.equal(entries.get(nightlyDownloadRoutes.macos),link)
 const dir=mkdtempSync(join(tmpdir(),'nightly-map-'))
 try{
  const file=join(dir,'map.conf'); writeFileSync(file,text)
  const r=spawnSync('python3',['-I','deploy/validate-update-map.py',file,join(dir,'installed.conf')],{encoding:'utf8'})
  assert.equal(r.status,0,r.stderr)
  // 第二次发布：服务器上已装的跳转表里固定入口指向上一版，改指到新版必须通过（0.2.206-nightly.20261201.799 曾被拒）。
  let installed=previous
  for(const route of Object.values(nightlyDownloadRoutes)) installed=setDownloadRedirect(installed,route,link)
  writeFileSync(join(dir,'installed.conf'),installed)
  const again=spawnSync('python3',['-I','deploy/validate-update-map.py',file,join(dir,'installed.conf')],{encoding:'utf8'})
  assert.equal(again.status,0,again.stderr)
 }finally{rmSync(dir,{recursive:true,force:true})}
})

test('the mobile Android fixed entry can be added and repointed, and passes the server-side validator (2026-12-11)',async()=>{
 const {mobileDownloadRoutes,setDownloadRedirect,parseUpdateMap}=await import('../release/update-map.mjs')
 const base='map $uri $tokenworks_update_redirect {\n    default "";\n}\n'
 const first='https://pan.ustc.edu.cn/seafile/seafhttp/f/3f034bac330e47e38a7e/'
 const second='https://pan.ustc.edu.cn/seafile/seafhttp/f/aaaaaaaaaaaaaaaaaaaa/'
 const dir=mkdtempSync(join(tmpdir(),'mobile-map-'))
 const installed=setDownloadRedirect(base,mobileDownloadRoutes.android,first)
 writeFileSync(join(dir,'installed.conf'),installed)
 const next=setDownloadRedirect(installed,mobileDownloadRoutes.android,second)
 assert.equal(parseUpdateMap(next).get(mobileDownloadRoutes.android),second)
 writeFileSync(join(dir,'next.conf'),next)
 const r=spawnSync('python3',['-I','deploy/validate-update-map.py',join(dir,'next.conf'),join(dir,'installed.conf')],{encoding:'utf8'})
 assert.equal(r.status,0,r.stderr)
 // Other mobile paths are not fixed entries: once published they cannot be repointed.
 const other='/claude/tokenworks-updates/mobile/0.1.4/TokenWorks-Mobile-0.1.4-android.apk'
 writeFileSync(join(dir,'a.conf'),installed.replace('}\n',`    ${other} ${first};\n}\n`))
 writeFileSync(join(dir,'b.conf'),installed.replace('}\n',`    ${other} ${second};\n}\n`))
 assert.equal(spawnSync('python3',['-I','deploy/validate-update-map.py',join(dir,'b.conf'),join(dir,'a.conf')],{encoding:'utf8'}).status,1)
})

test('both server sync scripts accept the mobile fixed entry line, like the validator (2026-12-11 sync stall)',()=>{
 const line='    /claude/tokenworks-updates/mobile/download/TokenWorks-Mobile-android.apk https://pan.ustc.edu.cn/seafile/seafhttp/f/d5a35cc618d54e22b6d6/;'
 for(const script of ['deploy/sync-updates.sh','deploy/sync-desktop-tw.sh']){
  const text=readFileSync(script,'utf8')
  const pattern=/-e '\^\[\[:space:\]\]\+(\/claude\/tokenworks-updates\/[^']*)'/.exec(text)
  assert.ok(pattern,script)
  const r=spawnSync('grep',['-E','-x','^[[:space:]]+'+pattern[1]],{input:line+'\n',encoding:'utf8'})
  assert.equal(r.status,0,`${script} rejects the mobile line`)
 }
})

test('headless Runtime routes share the map, its immutability rules and both server sync scripts',()=>{
 const runtime='/claude/tokenworks-updates/runtime/stable/0.3.4/tokenworks-runtime-0.3.4-linux-x64.tar.zst'
 const development='/claude/tokenworks-updates/runtime/development/0.3.4-test.20261218.1/tokenworks-runtime-0.3.4-test.20261218.1-linux-x64.tar.zst'
 const next=addImmutableRedirect(addImmutableRedirect(previous,runtime,link),development,link)
 assert.equal(parseUpdateMap(next).get(runtime),link)
 assert.equal(parseUpdateMap(next).get(development),link)
 assert.throws(()=>addImmutableRedirect(next,runtime,link.replace('abc123','deadbeef')),/不能改指向/)
 assert.throws(()=>addImmutableRedirect(previous,'/claude/tokenworks-updates/runtime/0.3.4/tokenworks-runtime-0.3.4-linux-x64.tar.zst',link),/无效/)
 const dir=mkdtempSync(join(tmpdir(),'runtime-map-'))
 try{
  const file=join(dir,'map.conf'); writeFileSync(file,next)
  const check=spawnSync('python3',['-I','deploy/validate-update-map.py',file,join(dir,'installed.conf')],{encoding:'utf8'})
  assert.equal(check.status,0,check.stderr)
  writeFileSync(join(dir,'installed.conf'),next)
  writeFileSync(file,previous)
  assert.equal(spawnSync('python3',['-I','deploy/validate-update-map.py',file,join(dir,'installed.conf')],{encoding:'utf8'}).status,1)
  const line=`    ${runtime} ${link};`
  for(const script of ['deploy/sync-updates.sh','deploy/sync-desktop-tw.sh']){
   const text=readFileSync(script,'utf8')
   const pattern=/-e '\^\[\[:space:\]\]\+(\/claude\/tokenworks-updates\/[^']*)'/.exec(text)
   assert.ok(pattern,script)
   const r=spawnSync('grep',['-E','-x','^[[:space:]]+'+pattern[1]],{input:line+'\n',encoding:'utf8'})
   assert.equal(r.status,0,`${script} rejects the runtime line`)
  }
 }finally{rmSync(dir,{recursive:true,force:true})}
})

