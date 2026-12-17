import test from 'node:test'
import assert from 'node:assert/strict'
import {SETTINGS_GROUPS,settingsSectionOrder} from '../src/settings-order.js'

test('settings sections fall into four groups of a hundred, in the listed order',()=>{
  assert.deepEqual(SETTINGS_GROUPS.map(([name])=>name),['常用','功能','数据','维护'])
  const ids=SETTINGS_GROUPS.flatMap(([,list])=>list)
  assert.equal(new Set(ids).size,ids.length,'每个菜单项只出现一次')
  SETTINGS_GROUPS.forEach(([,list],group)=>{
    const orders=list.map(settingsSectionOrder)
    assert.ok(orders.every(order=>Math.floor(order/100)===group),`${list} 都在第 ${group} 组`)
    assert.deepEqual(orders,[...orders].sort((a,b)=>a-b))
  })
  assert.equal(settingsSectionOrder('general'),0)
  assert.equal(settingsSectionOrder('tokenworks-about'),300)
})

test('an unlisted section joins the end of the feature group',()=>{
  const order=settingsSectionOrder('some-new-plugin')
  assert.equal(Math.floor(order/100),1)
  assert.ok(SETTINGS_GROUPS[1][1].every(id=>settingsSectionOrder(id)<order))
})

test('WeChat control sits right below Remote control, ahead of the desktop pet (MOBILE-BRIDGE §16.5)',()=>{
  const features=SETTINGS_GROUPS[1][1]
  const at=id=>features.indexOf(id)
  assert.equal(at('tokenworks-wechat'),at('tokenworks-remote')+1)
  assert.ok(at('tokenworks-wechat')<at('desktop-pet'))
  assert.ok(settingsSectionOrder('tokenworks-wechat')<settingsSectionOrder('wechat'),'学校没开放时微信自己的一项排在同一处')
  assert.ok(settingsSectionOrder('wechat')<settingsSectionOrder('desktop-pet'))
})
