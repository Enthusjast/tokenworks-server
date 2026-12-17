import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../../edition/plugins/dsh-oidc/test/helpers/desktop-fixture.js'
import {createLoginBrowser} from '../../edition/plugins/dsh-desktop-pet/lib/electron/login-browser.mjs'

test('copying after a browser failure preserves PKCE and completes the original desktop login',async t=>{
  let copied
  const browser=createLoginBrowser({shell:{async openExternal(){throw Error('Synthetic browser block')}},
    clipboard:{writeText:value=>{copied=value}},dialog:{async showMessageBox(){return {response:0}}},
    getWindow:()=>undefined,locale:()=>'zh-CN'})
  const f=await fixture(t,{openExternal:url=>browser({url})})
  const begin=await f.backend.begin(f.profile.id)
  assert.equal(f.backend.loginStatus(begin.loginID).state,'pending')
  assert.equal(JSON.stringify(begin).includes(copied),false)
  const authorization=await fetch(copied,{redirect:'manual'})
  assert.equal((await fetch(authorization.headers.get('location'))).status,200)
  assert.equal(f.backend.loginStatus(begin.loginID).state,'completed')
  assert.equal(f.tokenCalls(),1)
})
