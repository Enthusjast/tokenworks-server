import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import ExecHostService from '../lib/exec-host-service.js'

// DSH 经 Proxy 视图调用服务方法（gateway callReceiver），JS 私有成员（#x）穿不过 Proxy。
// 经 RPC 调用的方法必须只用公有成员，否则报「Receiver must be an instance of class」。
const receiverOf=fields=>{
  const service=Object.create(ExecHostService.prototype)
  Object.assign(service,fields)
  return new Proxy(service,{get:(target,key)=>Reflect.get(target,key)})
}

test('setEnabled runs through a Proxy receiver without private-member brand failure',async()=>{
  const receiver=receiverOf({switch:{setEnabled:async next=>({ok:true,enabled:next})},auditDirectory:undefined})
  const result=await ExecHostService.prototype.setEnabled.call(receiver,true)
  assert.deepEqual(result,{ok:true,enabled:true})
})

test('setEnabled writes the daily audit through a Proxy receiver',async()=>{
  const home=await mkdtemp(join(tmpdir(),'tw-exechost-audit-'))
  try{
    const receiver=receiverOf({switch:{setEnabled:async next=>({ok:true,enabled:next})},auditDirectory:join(home,'audit')})
    await ExecHostService.prototype.setEnabled.call(receiver,true)
    const files=await readdir(join(home,'audit'))
    assert.equal(files.length,1)
    assert.match(files[0],/^\d{4}-\d{2}-\d{2}\.jsonl$/)
    const line=JSON.parse((await readFile(join(home,'audit',files[0]),'utf8')).trim())
    assert.equal(line.event,'exec-host-enable')
    assert.equal(line.ok,true)
  }finally{await rm(home,{recursive:true,force:true})}
})

test('status reads through a Proxy receiver',async()=>{
  const receiver=receiverOf({switch:{status:async()=>({present:true,enabled:false,managed:true})}})
  assert.deepEqual(await ExecHostService.prototype.status.call(receiver),{present:true,enabled:false,managed:true})
})
