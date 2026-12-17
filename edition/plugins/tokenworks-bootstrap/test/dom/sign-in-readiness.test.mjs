import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import React,{act} from 'react'
import {createRoot} from 'react-dom/client'
import {JSDOM} from 'jsdom'

async function renderGate(t,accounts) {
  const dom=new JSDOM('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>',{url:'https://app.example/'})
  const previous=Object.fromEntries(['window','document','MutationObserver','IS_REACT_ACT_ENVIRONMENT'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,MutationObserver:dom.window.MutationObserver,IS_REACT_ACT_ENVIRONMENT:true})
  let loaded,confirms=0,reset
  dom.window.__ModuleLoader__={load:entry=>{loaded=entry.factory(name=>{if(name==='react')return React;throw Error(name)})}}
  new Function('window',readFileSync(new URL('../../lib/client.js',import.meta.url),'utf8'))(dom.window)
  const container=document.getElementById('root'),root=createRoot(container)
  const onPrepared=()=>{assert.equal(container.querySelector('button:not([disabled])')!==null,true);confirms++}
  t.after(async()=>{
    await act(async()=>root.unmount())
    for(const [key,descriptor]of Object.entries(previous)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key]}
    dom.window.close()
  })
  await act(async()=>{root.render(React.createElement(loaded.SignInGate,{accounts,onPrepared,subscribeReset:callback=>{reset=callback;return()=>{reset=null}}}))})
  return {container,confirms:()=>confirms,reset:()=>act(async()=>reset())}
}
const profileValue={ok:true,value:{profiles:[{id:'ustc',brand:{}}]}}
const accountValue={ok:true,value:{state:'signed_out'}}

test('the waiting view cannot confirm configuration; a loaded profile and account state reach the DOM before confirmation',async t=>{
  const profile=Promise.withResolvers(),account=Promise.withResolvers()
  const view=await renderGate(t,{configuration:()=>profile.promise,status:()=>account.promise})
  assert.equal(view.confirms(),0);assert.ok(view.container.querySelector('button[disabled]'))
  await act(async()=>{profile.resolve(profileValue)})
  assert.equal(view.confirms(),0)
  await act(async()=>{account.resolve(accountValue)})
  assert.equal(view.confirms(),1)
})

test('a mounted sign-in view recovers when configuration was initially unavailable',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let available=false,reads=0
  const view=await renderGate(t,{configuration:async()=>{reads++;if(!available)throw Error('service not ready');return profileValue},status:async()=>accountValue})
  assert.equal(view.confirms(),0);assert.equal(reads,1)
  available=true
  await act(async()=>{t.mock.timers.tick(1500)})
  assert.equal(reads,2);assert.equal(view.confirms(),1)
})

test('reconnection clears old profile and ignores a late old Host response before confirming the new render',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const old=Promise.withResolvers(),next=Promise.withResolvers();let reads=0
  const view=await renderGate(t,{configuration:()=>++reads===1?old.promise:next.promise,status:async()=>accountValue})
  await view.reset()
  await act(async()=>{old.resolve(profileValue)})
  assert.equal(view.confirms(),0)
  await act(async()=>{next.resolve(profileValue)})
  assert.equal(view.confirms(),1);assert.equal(reads,2)
  await view.reset()
  assert.equal(view.confirms(),2);assert.equal(reads,3)
})

test('an old in-flight login result cannot confirm a new Host before its account status returns',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const login=Promise.withResolvers(),nextStatus=Promise.withResolvers();let statusReads=0
  const view=await renderGate(t,{
    configuration:async()=>profileValue,status:()=>++statusReads===1?Promise.resolve(accountValue):nextStatus.promise,
    begin:async()=>({ok:true,value:{mode:'external',loginID:'synthetic-login',expiresAt:new Date(Date.now()+60000).toISOString()}}),
    loginStatus:()=>login.promise,cancelLogin:async()=>({ok:true,value:null}),
  })
  assert.equal(view.confirms(),1)
  await act(async()=>{view.container.querySelector('button:not([disabled])').dispatchEvent(new window.MouseEvent('click',{bubbles:true}))})
  await view.reset()
  await act(async()=>{login.resolve({ok:true,value:{state:'completed'}})})
  assert.equal(view.confirms(),1)
  await act(async()=>{nextStatus.resolve(accountValue)})
  assert.equal(view.confirms(),2)
})
