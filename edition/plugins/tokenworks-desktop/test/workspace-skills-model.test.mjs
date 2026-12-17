import test from 'node:test'
import assert from 'node:assert/strict'
import {dockView,skillKey} from '../src/workspace-skills-model.js'

const skill=(name,sha='a'.repeat(64),extra={})=>({name,description:'d',path:`.dsh/skills/${name}/SKILL.md`,sha256:sha,shadows:false,...extra})

test('no card without pending skills',()=>{
  for(const data of [null,undefined,{},{projectRoot:null,skills:[]},{projectRoot:'/p',skills:[{name:'x',sha256:''}]}])assert.equal(dockView(data),null)
})

test('lists pending skills with stable keys',()=>{
  const view=dockView({projectRoot:'/p',skills:[skill('a'),skill('b','b'.repeat(64),{shadows:true})]})
  assert.deepEqual(view.skills.map(row=>[row.name,row.shadows]),[['a',false],['b',true]])
  assert.equal(view.skills[0].key,skillKey('/p',skill('a')))
})

test('"not now" hides only the same folder, name and content',()=>{
  const data={projectRoot:'/p',skills:[skill('a'),skill('b')]}
  const postponed=new Set([skillKey('/p',skill('a'))])
  assert.deepEqual(dockView(data,postponed).skills.map(row=>row.name),['b'])
  assert.deepEqual(dockView({projectRoot:'/p',skills:[skill('a','c'.repeat(64))]},postponed).skills.map(row=>row.name),['a'],'changed content asks again')
  assert.deepEqual(dockView({projectRoot:'/q',skills:[skill('a')]},postponed).skills.map(row=>row.name),['a'],'another folder asks again')
  postponed.add(skillKey('/p',skill('b')))
  assert.equal(dockView(data,postponed),null)
})

test('oversized folders are listed but cannot be allowed',()=>{
  const view=dockView({projectRoot:'/p',skills:[skill('a'),skill('big','',{tooLarge:true}),skill('c','c'.repeat(64))]})
  assert.deepEqual(view.skills.map(row=>[row.name,row.tooLarge]),[['a',false],['big',true],['c',false]])
  assert.deepEqual(view.allowable.map(row=>row.name),['a','c'])
  assert.equal(dockView({projectRoot:'/p',skills:[skill('big','',{tooLarge:true})]}).allowable.length,0)
})
