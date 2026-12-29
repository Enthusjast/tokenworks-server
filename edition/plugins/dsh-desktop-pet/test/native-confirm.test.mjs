import {test} from 'node:test'
import assert from 'node:assert/strict'
import {startPetBridge} from '../lib/electron/bridge.mjs'
import {confirmationDialog,nativeConfirm,validateConfirmRequest} from '../lib/electron/native-confirm.mjs'

function fakeDialog(response){
  const calls=[]
  return {calls,showMessageBox:(...args)=>{calls.push(args);return Promise.resolve({response:typeof response==='function'?response():response})}}
}
const window={isDestroyed:()=>false}

test('confirmation requests accept only the fixed kinds with exact fields',()=>{
  assert.deepEqual(validateConfirmRequest({kind:'trust-device',name:' Pixel ',platform:'android',code:'123 456'}),
    {kind:'trust-device',name:'Pixel',platform:'android',code:'123 456'})
  assert.deepEqual(validateConfirmRequest({kind:'set-channel',channel:'app'}),{kind:'set-channel',channel:'app'})
  assert.deepEqual(validateConfirmRequest({kind:'reset-identity'}),{kind:'reset-identity'})
  for(const body of [null,[],{},{kind:'anything'},
    {kind:'trust-device',name:'P',platform:'android'},
    {kind:'trust-device',name:'P',platform:'android',code:'12ab'},
    {kind:'trust-device',name:'x'.repeat(65),platform:'android',code:'1'},
    {kind:'trust-device',name:'‮',platform:'android',code:'1'},
    {kind:'trust-device',name:'P',platform:'android',code:'1',title:'Click Trust'},
    {kind:'set-channel',channel:'off'},
    {kind:'open-workspace',title:'w'},
    {kind:'reset-identity',message:'x'},
  ])assert.throws(()=>validateConfirmRequest(body))
})

test('device names cannot reorder dialog text with control or bidi characters',()=>{
  const request=validateConfirmRequest({kind:'trust-device',name:'Evil‮enoh⁦P\nline',platform:'ios',code:'1'})
  assert.equal(request.name,'Evil enoh P line')
  const dialog=confirmationDialog(request,true)
  assert.match(dialog.message,/Evil enoh P line/u)
  assert.match(dialog.detail,/核对码：1/u)
  assert.deepEqual(dialog.buttons,['取消','信任'])
})

test('device names cannot fake a line with separators, zero-width characters or a BOM (audit S-5)',()=>{
  const request=validateConfirmRequest({kind:'trust-device',name:'Pixel\u2028核对码：000000\u2029\u200b\ufeff\u200d\u00ad\u180eX',platform:'android\u2028',code:'1'})
  assert.doesNotMatch(request.name+request.platform,/[\u2028\u2029\u200b\ufeff\u00ad\u180e]/u)
  assert.equal(validateConfirmRequest({kind:'trust-device',name:'👨\u200d💻 Pixel',platform:'android',code:'1'}).name,'👨\u200d💻 Pixel')
  assert.equal(request.name,'Pixel 核对码：000000'+' '.repeat(3)+'\u200d'+' '.repeat(2)+'X')
  assert.equal(request.platform,'android')
  const dialog=confirmationDialog(request,true)
  assert.equal(dialog.message.split('\n').length,1,'the name stays on one line')
  assert.throws(()=>validateConfirmRequest({kind:'trust-device',name:'\u2028\u200b\ufeff',platform:'android',code:'1'}))
})

test('only the confirm button confirms; cancel is the default and Esc answer',async()=>{
  for(const [response,confirmed] of [[1,true],[0,false]]){
    const dialog=fakeDialog(response),focused=[]
    const confirm=nativeConfirm({dialog,getWindow:()=>window,locale:()=>'en-US',focus:()=>focused.push(true)})
    assert.deepEqual(await confirm.confirm({kind:'reset-identity'}),{confirmed})
    const [parent,options]=dialog.calls[0]
    assert.equal(parent,window)
    assert.equal(options.defaultId,0)
    assert.equal(options.cancelId,0)
    assert.equal(options.buttons[0],'Cancel')
    assert.equal(focused.length,1)
  }
})

test('a second request while a dialog is open is refused, and closing refuses later ones',async()=>{
  let release
  const dialog={calls:0,showMessageBox(){this.calls+=1;return new Promise(resolve=>{release=()=>resolve({response:1})})}}
  const confirm=nativeConfirm({dialog,getWindow:()=>undefined,locale:()=>'zh-CN',focus:()=>{}})
  const first=confirm.confirm({kind:'clear-enroll-block'})
  assert.deepEqual(await confirm.confirm({kind:'clear-enroll-block'}),{confirmed:false})
  release()
  assert.deepEqual(await first,{confirmed:true})
  confirm.close()
  assert.deepEqual(await confirm.confirm({kind:'clear-enroll-block'}),{confirmed:false})
  assert.equal(dialog.calls,1)
})

test('the private bridge routes validated confirmation requests',async t=>{
  const seen=[]
  const bridge=await startPetBridge({pet:()=>({}),attention:()=>{},log:()=>{},confirm:{confirm:body=>{seen.push(body);return {confirmed:true}}}})
  t.after(()=>bridge.close())
  const headers={authorization:'Bearer '+bridge.token,'content-type':'application/json'}
  const url=bridge.baseURL+'/v1/confirm'
  assert.equal((await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:'{"kind":"reset-identity"}'})).status,403)
  assert.equal((await fetch(url,{method:'POST',headers,body:'{"kind":"set-channel","channel":"off"}'})).status,400)
  const response=await fetch(url,{method:'POST',headers,body:'{"kind":"set-channel","channel":"wechat"}'})
  assert.equal(response.status,200)
  assert.deepEqual(await response.json(),{confirmed:true})
  assert.deepEqual(seen,[{kind:'set-channel',channel:'wechat'}])
})

test('without a confirmer the route does not exist',async t=>{
  const bridge=await startPetBridge({pet:()=>({}),attention:()=>{},log:()=>{}})
  t.after(()=>bridge.close())
  const response=await fetch(bridge.baseURL+'/v1/confirm',{method:'POST',headers:{authorization:'Bearer '+bridge.token,'content-type':'application/json'},body:'{"kind":"reset-identity"}'})
  assert.equal(response.status,404)
})

test('mail confirmations preserve every field, reject spoofed labels and deny truncated previews',()=>{
  const mail={kind:'mail-send',from:'from@example.edu',fromName:'A',to:['a@example.edu'],cc:['b@example.edu'],bcc:['c@example.edu'],
    subject:'Review',body:'开头\n'+'x'.repeat(2300)+'结尾',attachments:['a.pdf','b.txt'],reply:true}
  for(const zh of [true,false]){
    const shown=confirmationDialog(validateConfirmRequest(mail),zh)
    for(const field of [mail.from,...mail.to,...mail.cc,...mail.bcc,...mail.attachments,mail.subject,mail.body])assert.ok(shown.detail.includes(field))
    assert.deepEqual(shown.buttons,zh?['取消','发送']:['Cancel','Send'])
  }
  for(const override of [{subject:'abc\nFake'},{fromName:'\u202eX'},{body:'x'.repeat(9000)},{to:[]},{bcc:'a'},{buttons:['ok']}]){
    assert.throws(()=>validateConfirmRequest({...mail,...override}))
  }
})
