import test from 'node:test'
import assert from 'node:assert/strict'
import {checkSources} from '../upstream/check-sources.mjs'

test('source declarations reject silent edits, unregistered additions and stale paths',()=>{
  const path='edition/plugins/example/lib/index.js'
  const registry={files:[{path,upstreamSHA256:'original'}],communityPackages:[],addedFiles:[]}
  const files=[{path,sha256:'edited'},{path:'edition/plugins/example/lib/new.js',sha256:'new'}]
  assert.equal(checkSources(registry,files).length,2)
  registry.files[0].localChange='Use the official tool pipeline.'
  registry.addedFiles.push({path:files[1].path,source:'TokenWorks',description:'Private desktop bridge.'})
  assert.deepEqual(checkSources(registry,files),[])
  assert.match(checkSources(registry,files.slice(1)).join('\n'),/registered file is missing/)
  registry.addedFiles[0].source=''
  assert.match(checkSources(registry,files).join('\n'),/needs its source/)
  registry.addedFiles[0].source='TokenWorks'
  // 新条目按 path 插到排好序的位置，不追加在末尾。
  const earlier={path:'edition/plugins/example/lib/a.js',source:'TokenWorks',description:'Sorted before new.js.'}
  const more=[...files,{path:earlier.path,sha256:'a'}]
  registry.addedFiles.push(earlier)
  assert.match(checkSources(registry,more).join('\n'),/a\.js: addedFiles must stay sorted by path; move this entry before edition\/plugins\/example\/lib\/new\.js/)
  registry.addedFiles.sort((x,y)=>Buffer.compare(Buffer.from(x.path),Buffer.from(y.path)))
  assert.deepEqual(checkSources(registry,more),[])
})

test('every plugin directory is either registered or declared first-party',()=>{
  const upstream='edition/plugins/upstream/lib/index.js',own='edition/plugins/own/lib/index.js'
  const registry={files:[{path:upstream,upstreamSHA256:'u'}],communityPackages:[],addedFiles:[],firstPartyPlugins:['own']}
  const files=[{path:upstream,sha256:'u'},{path:own,sha256:'o'}]
  assert.deepEqual(checkSources(registry,files),[])
  // 没登记也没声明的目录（例如新引入的第三方插件）要报错。
  assert.match(checkSources(registry,[...files,{path:'edition/plugins/stray/lib/client.js',sha256:'s'}]).join('\n'),/edition\/plugins\/stray: plugin has no source registration/)
  // 声明为自研的目录不能同时有上游来源行，也不能已经不存在。
  assert.match(checkSources({...registry,firstPartyPlugins:['own','upstream']},files).join('\n'),/upstream: listed in firstPartyPlugins but has upstream source rows/)
  assert.match(checkSources({...registry,firstPartyPlugins:['own','gone']},files).join('\n'),/gone: listed in firstPartyPlugins but the directory is missing/)
  // 旧登记表没有这个字段时，没登记的目录同样报错。
  assert.match(checkSources({files:[],communityPackages:[],addedFiles:[]},[{path:own,sha256:'o'}]).join('\n'),/own: plugin has no source registration/)
})
