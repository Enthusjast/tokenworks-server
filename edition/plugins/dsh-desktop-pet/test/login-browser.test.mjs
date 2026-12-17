import test from 'node:test'
import assert from 'node:assert/strict'
import {createLoginBrowser} from '../lib/electron/login-browser.mjs'
import {startPetBridge} from '../lib/electron/bridge.mjs'

test('blocked browser offers native copy without exposing the URL to the web response or dialog', async t=>{
  const url='https://login.example/authorize?client_id=synthetic&state=synthetic'
  const copied=[],messages=[],errors=[]
  const openLogin=createLoginBrowser({
    shell:{async openExternal(value){assert.equal(value,url);throw Error('blocked '+value)}},
    clipboard:{writeText:value=>copied.push(value)},
    dialog:{async showMessageBox(options){messages.push(options);return {response:0}}},
    getWindow:()=>undefined,locale:()=>'zh-CN',
  })
  const bridge=await startPetBridge({openLogin,log:error=>errors.push(error)})
  t.after(()=>bridge.close())
  const headers={authorization:'Bearer '+bridge.token,'content-type':'application/json'}
  const response=await fetch(bridge.baseURL+'/v1/login/open',{method:'POST',headers,body:JSON.stringify({url})})
  assert.equal(response.status,200)
  assert.deepEqual(await response.json(),{opened:false,copied:true})
  assert.deepEqual(copied,[url])
  assert.deepEqual(messages[0].buttons,['复制登录链接','取消'])
  assert.ok(!JSON.stringify(messages).includes('client_id'))
  assert.deepEqual(errors,[])
  for(const invalid of ['file:///C:/test','http://login.example','https://user:password@login.example']) {
    assert.equal((await fetch(bridge.baseURL+'/v1/login/open',{method:'POST',headers,body:JSON.stringify({url:invalid})})).status,400)
  }
  assert.equal(copied.length,1)
})

test('successful opening skips the dialog; cancelling copy does not leak browser error details',async()=>{
  const calls=[]
  const options={shell:{async openExternal(){calls.push('open')}},clipboard:{writeText:()=>calls.push('copy')},
    dialog:{async showMessageBox(){calls.push('dialog');return {response:1}}},getWindow:()=>undefined,locale:()=>'en'}
  assert.deepEqual(await createLoginBrowser(options)({url:'https://login.example'}),{opened:true})
  assert.deepEqual(calls,['open'])
  options.shell.openExternal=async()=>{throw Error('sensitive browser failure')}
  await assert.rejects(createLoginBrowser(options)({url:'https://login.example'}),/^Error: School sign-in browser cancelled$/)
  assert.deepEqual(calls,['open','dialog'])
})
