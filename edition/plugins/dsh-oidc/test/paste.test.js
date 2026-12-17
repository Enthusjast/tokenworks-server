import assert from 'node:assert/strict'
import test from 'node:test'
import { beginResult, completeLoginResult, loginResult } from '../src/host/typert-schemas.js'
import { fixture } from './helpers/paste-fixture.js'

const rejects = async (promise, code) => {
  await assert.rejects(promise, error => { assert.equal(error.code, code); return true })
}

test('粘贴回调完成登录：PKCE、state、一次性消费，结果里没有令牌', async t => {
  const f = await fixture(t)
  const { begin, callback } = await f.authorization()
  assert.equal(begin.mode, 'redirect')
  assert.equal(beginResult.schema.safeParse(begin).success, true)
  assert.equal(typeof begin.loginID, 'string')
  // 授权链接本来就带 state（浏览器要原样带回）；凭据只在 PKCE 校验之后才产生。
  assert.equal(new URL(begin.authorizationURL).searchParams.get('state'), new URL(callback).searchParams.get('state'))
  assert.equal(new URL(callback).origin, f.callbackBaseURL)
  assert.equal(new URL(callback).pathname, f.callbackPath)

  const status = await f.backend.completeLogin(begin.loginID, callback)
  assert.equal(status.state, 'connected')
  assert.equal(status.profileID, f.profile.id)
  assert.equal(completeLoginResult.schema.safeParse(status).success, true)
  assert.equal(JSON.stringify(status).includes('<ACCESS_TOKEN>'), false)
  assert.equal(f.records.has('DSH_OIDC_PASTE_TEST_SESSION'), true)
  assert.equal(f.tokenCalls(), 1)

  const result = f.backend.loginStatus(begin.loginID)
  assert.equal(result.state, 'completed')
  assert.equal(loginResult.schema.safeParse(result).success, true)
  assert.equal(f.backend.flows.size, 0)

  // 重复提交：state 已被取走，attempt 也已结算。
  await rejects(f.backend.completeLogin(begin.loginID, callback), 'oidc_login_cancelled')
  assert.equal(f.tokenCalls(), 1)
})

test('state 不匹配、重复 state、origin 或路径不对、userinfo、hash 都不消费 attempt', async t => {
  const f = await fixture(t)
  const { begin, callback } = await f.authorization()
  const wrongState = new URL(callback); wrongState.searchParams.set('state', 'wrong')
  const duplicate = new URL(callback); duplicate.searchParams.append('state', duplicate.searchParams.get('state'))
  const foreign = new URL(callback); foreign.host = '127.0.0.1:1'
  const otherPath = new URL(callback); otherPath.pathname = '/oauth/other'
  const withUser = new URL(callback); withUser.username = 'someone'
  const withHash = new URL(callback); withHash.hash = '#token'
  for (const url of [wrongState, duplicate, foreign, otherPath, withUser, withHash]) {
    await rejects(f.backend.completeLogin(begin.loginID, url.toString()), 'oidc_callback_invalid')
  }
  await rejects(f.backend.completeLogin(begin.loginID, 'not a url'), 'oidc_callback_invalid')
  await rejects(f.backend.completeLogin(begin.loginID, ''), 'oidc_callback_invalid')
  await rejects(f.backend.completeLogin('unknown-login-id', callback), 'oidc_login_unknown')
  assert.equal(f.backend.loginStatus(begin.loginID).state, 'pending')
  assert.equal(f.tokenCalls(), 0)
  assert.equal(f.records.has('DSH_OIDC_PASTE_TEST_SESSION'), false)

  // 正确的地址仍然可用。
  const status = await f.backend.completeLogin(begin.loginID, callback)
  assert.equal(status.state, 'connected')
  assert.equal(f.tokenCalls(), 1)
})

test('授权被拒绝（error 参数）以 oidc_authorization_rejected 结束', async t => {
  const f = await fixture(t)
  const { begin, callback } = await f.authorization()
  const rejected = new URL(callback)
  rejected.searchParams.delete('code')
  rejected.searchParams.set('error', 'access_denied')
  await rejects(f.backend.completeLogin(begin.loginID, rejected.toString()), 'oidc_authorization_rejected')
  const result = f.backend.loginStatus(begin.loginID)
  assert.equal(result.state, 'failed')
  assert.equal(result.errorCode, 'oidc_authorization_rejected')
  assert.equal(f.tokenCalls(), 0)
  assert.equal(f.records.has('DSH_OIDC_PASTE_TEST_SESSION'), false)
})

test('过期的 attempt 不再接受回调', async t => {
  const f = await fixture(t)
  const { begin, callback } = await f.authorization()
  f.backend.attempts.get(begin.loginID).expiresAt = new Date(Date.now() - 1000).toISOString()
  await rejects(f.backend.completeLogin(begin.loginID, callback), 'oidc_login_expired')
  assert.equal(f.backend.loginStatus(begin.loginID).state, 'expired')
  assert.equal(f.tokenCalls(), 0)
})

test('取消后不能完成；同一 profile 重新 begin 会取消上一次', async t => {
  const f = await fixture(t)
  const first = await f.authorization()
  const second = await f.backend.begin(f.profile.id)
  assert.equal(f.backend.loginStatus(first.begin.loginID).state, 'cancelled')
  await rejects(f.backend.completeLogin(first.begin.loginID, first.callback), 'oidc_login_cancelled')
  assert.equal(f.tokenCalls(), 0)
  await f.backend.cancelLogin(second.loginID)
  assert.equal(f.backend.loginStatus(second.loginID).state, 'cancelled')
})

test('本机浏览器走 web 回调路由时与粘贴共用同一份 flows，谁先到谁消费', async t => {
  const f = await fixture(t)
  const { begin, callback } = await f.authorization()
  const response = await f.webCallback(callback)
  assert.equal(response.status, 302)
  assert.equal(f.backend.loginStatus(begin.loginID).state, 'completed')
  assert.equal(f.backend.loginStatus(begin.loginID).status.state, 'connected')
  assert.equal(f.backend.flows.size, 0)
  assert.equal(f.tokenCalls(), 1)
  // 粘贴同一地址已经无效。
  await rejects(f.backend.completeLogin(begin.loginID, callback), 'oidc_login_cancelled')
  assert.equal(f.tokenCalls(), 1)
})

test('web 回调路由失败时 attempt 结算为 failed，粘贴也拿不到 state', async t => {
  const f = await fixture(t, { wrongNonce: true })
  const { begin, callback } = await f.authorization()
  const response = await f.webCallback(callback)
  assert.equal(response.status, 302)
  assert.match(String(response.headers.location), /dsh_oidc=oidc_id_token_invalid/)
  const result = f.backend.loginStatus(begin.loginID)
  assert.equal(result.state, 'failed')
  assert.equal(result.errorCode, 'oidc_id_token_invalid')
  assert.equal(f.records.has('DSH_OIDC_PASTE_TEST_SESSION'), false)
  await rejects(f.backend.completeLogin(begin.loginID, callback), 'oidc_login_cancelled')
})

test('ID Token nonce 不对时粘贴登录不落凭据', async t => {
  const f = await fixture(t, { wrongNonce: true })
  const { begin, callback } = await f.authorization()
  await rejects(f.backend.completeLogin(begin.loginID, callback), 'oidc_id_token_invalid')
  assert.equal(f.backend.loginStatus(begin.loginID).state, 'failed')
  assert.deepEqual([...f.records.keys()], ['PERSONAL_API_KEY'])
})

test('退出登录会取消待完成的 attempt', async t => {
  const f = await fixture(t)
  const { begin } = await f.authorization()
  await f.backend.logout(f.profile.id)
  assert.equal(f.backend.loginStatus(begin.loginID).state, 'cancelled')
  assert.equal(f.backend.flows.size, 0)
})
