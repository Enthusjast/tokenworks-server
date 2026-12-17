import test from 'node:test'
import assert from 'node:assert/strict'
import {pluginAuthoringPolicy,sectionOrderWithVisibility} from '../src/extension-policy.js'
import {settingsSectionOrder} from '../src/settings-order.js'

function observable(value) {
  const listeners=new Set()
  return {getSnapshot:()=>value,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    set(next){value=next;for(const fn of [...listeners])fn()},listeners}
}

test('plugin authoring is open once the settings load unless saved as false, and only real changes notify',()=>{
  const form=observable({status:'loading',value:undefined})
  const policy=pluginAuthoringPolicy(form)
  assert.equal(policy.getSnapshot(),false,'读不到配置按关闭处理')
  let calls=0
  const off=policy.subscribe(()=>{calls+=1})
  form.set({status:'ready',value:{allowPluginAuthoring:false}})
  assert.equal(policy.getSnapshot(),false)
  assert.equal(calls,0)
  form.set({status:'ready',value:{}})
  assert.equal(policy.getSnapshot(),true,'没保存过就是默认值：打开')
  assert.equal(calls,1)
  form.set({status:'ready',value:{allowPluginAuthoring:true,other:1}})
  assert.equal(calls,1)
  form.set({status:'ready',value:{allowPluginAuthoring:false}})
  assert.equal(policy.getSnapshot(),false)
  assert.equal(calls,2)
  off()
  assert.equal(form.listeners.size,0)
})

test('the built-in plugin list shows in settings only while developer tools are on',()=>{
  const order=sectionOrderWithVisibility(settingsSectionOrder)
  assert.equal(order('general'),settingsSectionOrder('general'))
  assert.equal(order.hidden('plugins'),true,'开发者工具状态到位之前不显示')
  assert.equal(order.hidden('mail-assistant'),false)
  let calls=0
  const off=order.subscribe(()=>{calls+=1})
  const developerTools=observable(false)
  const disconnect=order.connect(developerTools)
  assert.equal(calls,0)
  const before=order.version()
  developerTools.set(true)
  assert.equal(order.hidden('plugins'),false)
  assert.equal(calls,1)
  assert.ok(order.version()>before)
  developerTools.set(true)
  assert.equal(calls,1,'没有变化不通知')
  disconnect()
  assert.equal(order.hidden('plugins'),true)
  assert.equal(calls,2)
  assert.equal(developerTools.listeners.size,0)
  off()
})

test('another page can fold a section into itself; it shows again once every hide is undone',()=>{
  const order=sectionOrderWithVisibility(settingsSectionOrder)
  let calls=0
  order.subscribe(()=>{calls+=1})
  assert.equal(order.hidden('wechat'),false)
  const first=order.hide('wechat')
  assert.equal(order.hidden('wechat'),true)
  assert.equal(calls,1)
  const second=order.hide('wechat')
  assert.equal(calls,1,'已经隐藏，不再通知')
  first()
  first()
  assert.equal(order.hidden('wechat'),true,'还有一处在隐藏；同一个取消函数调两次只算一次')
  second()
  assert.equal(order.hidden('wechat'),false)
  assert.equal(calls,2)
  assert.equal(order.hidden('mail-assistant'),false)
})
