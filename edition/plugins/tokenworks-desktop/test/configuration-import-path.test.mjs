// 无头 Runtime 的离线导入（docs/planning/TOKENWORKS-RUNTIME.md §9）：没有原生文件选择框，路径由命令给出。
import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {join} from 'node:path'
import {writeFile} from 'node:fs/promises'
import {fixture} from './configuration-fixture.mjs'

// configuration-service.js 依赖官方的 typert 包，本测试不装依赖：换成只提供用到的名字的替身。
const stub=`export class RemoteError extends Error { constructor(code,message,details){ super(message); this.code=code; this.details=details } }
export function Remote(){ return ()=>{} }
export class TypertRemoteService { constructor(ctx){ this.ctx=ctx } }`
registerHooks({
  resolve(specifier,context,next){
    if(specifier==='@deepseek-ai/dsh-typert-protocol') return {url:'data:text/javascript,'+encodeURIComponent(stub),shortCircuit:true}
    return next(specifier,context)
  },
})
const {default:ConfigurationService}=await import('../lib/configuration-service.js')

test('importPath 只接受绝对路径，并把它交给启动事务',async()=>{
  const calls=[]
  const service=Object.create(ConfigurationService.prototype)
  service.startup={importOffline:async(selectFile,retryFailed)=>{calls.push([await selectFile(),retryFailed]);return {state:'ready'}}}
  assert.deepEqual(await service.importPath('/srv/offline.json',true),{state:'ready'})
  assert.deepEqual(calls,[['/srv/offline.json',true]])
  for(const bad of ['', 'relative.json', '/'.repeat(4097), undefined, null, 42]) assert.throws(()=>service.importPath(bad,false),{code:'invalid-path'})
  assert.equal(calls.length,1)
})

test('importPath 走的是和原生选择框同一条校验：签名、版本回退、文件类型都照旧',async t=>{
  const f=await fixture(t),current=f.release(2),manager=await f.open(),file=join(f.home,'offline.json')
  await writeFile(file,current.offline);f.responses.clear()
  const startup={importOffline:(selectFile,retryFailed)=>manager.importSelected(selectFile,{retryFailed})}
  const service=Object.create(ConfigurationService.prototype)
  service.startup=startup
  const result=await service.importPath(file,false)
  assert.equal(result.state,'ready');assert.equal(result.lastImport,'verified');assert.equal(f.requests.length,0)
  assert.equal(JSON.stringify(result).includes(file),false)
  assert.equal((await manager.prepare()).organizations[0].oidc.clientId,'SYNTHETIC-ID-2')
  await manager.ready();assert.equal(manager.state.pending,null)

  const older=f.release(1),forged=join(f.home,'forged.json')
  await writeFile(forged,older.offline)
  assert.equal((await service.importPath(forged,true)).issue,'rollback')
  assert.equal((await service.importPath(join(f.home,'missing.json'),false)).issue,'invalid-file')
  assert.equal((await service.importPath(f.home,false)).issue,'invalid-file')
})
