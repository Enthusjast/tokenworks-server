import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountEmail, applyDefaults as apply, fillSchoolEmail, missingServers, schoolEmail, MAIL_NS, SCHOOL_SERVERS, USERINFO_URL } from '../src/host/defaults.js'

const jwt = claims => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.')

test('only verified school addresses are accepted', () => {
  assert.equal(schoolEmail(jwt({ email: 'Zhang3' + '@USTC.edu.cn' })), 'zhang3' + '@ustc.edu.cn')
  assert.equal(schoolEmail(jwt({ email: 'li4' + '@mail.ustc.edu.cn', email_verified: true })), 'li4' + '@mail.ustc.edu.cn')
  assert.equal(schoolEmail(jwt({ email: 'li4' + '@mail.ustc.edu.cn', email_verified: false })), undefined)
  assert.equal(schoolEmail(jwt({ email: 'x' + '@gmail.com' })), undefined)
  assert.equal(schoolEmail(jwt({ email: 'x' + '@evilustc.edu.cn' })), undefined)
  assert.equal(schoolEmail(jwt({})), undefined)
  assert.equal(schoolEmail('not a token'), undefined)
  assert.equal(schoolEmail(undefined), undefined)
})

function fakes({ email = '', token = jwt({ email: 'zhang3' + '@ustc.edu.cn' }), present = true } = {}) {
  const writes = []
  return {
    writes,
    settings: {
      describe: () => present ? [{ ns: 'other', value: {} }, { ns: MAIL_NS, value: { email }, revision: 7 }] : [],
      update: async (...args) => { writes.push(args) },
    },
    oidcAccounts: { identityToken: async () => ({ token, expiresAt: 0 }) },
  }
}

test('an empty mail address is filled once with the expected revision', async () => {
  const f = fakes()
  assert.equal(await fillSchoolEmail(f, 'ustc'), true)
  assert.deepEqual(f.writes, [[MAIL_NS, { email: 'zhang3' + '@ustc.edu.cn' }, 7]])
})

test('a user-entered address, a missing mail plugin or a non-school token is left alone', async () => {
  for (const f of [fakes({ email: 'me@example.com' }), fakes({ present: false }), fakes({ token: jwt({ email: 'x' + '@gmail.com' }) })]) {
    assert.equal(await fillSchoolEmail(f, 'ustc'), false)
    assert.deepEqual(f.writes, [])
  }
})

test('fills only when the configured profile connects, and logs no token on failure', async () => {
  const handlers = [], warnings = [], f = fakes()
  const effect = fn => { fn() }
  f.oidcAccounts.identityToken = async () => { const e = new Error('token eyJsecret'); e.code = 'oidc_reauth_required'; throw e }
  apply({ ...f, effect, logger: { warn: m => warnings.push(m) }, on: (name, fn) => handlers.push([name, fn]) })
  await new Promise(resolve => setImmediate(resolve))
  // 启动时的那次：服务器照样补上，邮箱失败只记错误码。
  assert.deepEqual(f.writes, [[MAIL_NS, { ...SCHOOL_SERVERS, readEnabled: true }, 7]])
  warnings.length = 0
  const [[event, handler]] = handlers
  assert.equal(event, 'oidc/accounts-changed')
  handler({ profileID: 'other', state: 'connected' })
  handler({ profileID: 'ustc', state: 'disconnected' })
  handler({ profileID: 'ustc', state: 'connected' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(warnings, ['dsh-mail-assistant: 未能预填邮箱：oidc_reauth_required'])
})

test('empty servers are filled together with the address; a host the user set is kept', async () => {
  const f = fakes()
  assert.equal(await fillSchoolEmail(f, 'ustc', { servers: true }), true)
  assert.deepEqual(f.writes, [[MAIL_NS, { ...SCHOOL_SERVERS, readEnabled: true, email: 'zhang3' + '@ustc.edu.cn' }, 7]])
  const g = fakes()
  g.settings.describe = () => [{ ns: MAIL_NS, value: { email: 'a' + '@b.c', imapHost: 'mail.ustc.edu.cn', smtpHost: 'smtp.example.com', readEnabled: false }, user: { readEnabled: false }, revision: 3 }]
  assert.equal(await fillSchoolEmail(g, 'ustc', { servers: true }), false)
  assert.deepEqual(g.writes, [])
  // 只空着一个时只补那一个。
  assert.deepEqual(missingServers({ imapHost: 'mail.ustc.edu.cn', smtpHost: ' ' }), { smtpHost: 'mail.ustc.edu.cn', smtpPort: 465, smtpTls: 'implicit' })
})

test('an upgraded install whose mail row loads later still gets its servers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fakes({ email: 'zhang3' + '@ustc.edu.cn', present: false }), cleanups = []
  apply({ ...f, effect: fn => { cleanups.push(fn()) }, logger: { warn() {} }, on() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.writes, [])
  // 0.2.105 的上游页面把空服务器写进了用户层；邮件助手三秒后才激活。
  f.settings.describe = () => [{ ns: MAIL_NS, value: { email: 'zhang3' + '@ustc.edu.cn', imapHost: '', smtpHost: '', readEnabled: true }, user: { imapHost: '', smtpHost: '', readEnabled: true }, revision: 2 }]
  t.mock.timers.tick(3000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.writes, [[MAIL_NS, { ...SCHOOL_SERVERS }, 2]])
  // 补过就不再查。
  t.mock.timers.tick(10_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.writes.length, 1)
  for (const cleanup of cleanups) cleanup?.()
})

test('identity-only sign-in reads the address from UserInfo', async () => {
  const calls = []
  const unavailable = Object.assign(new Error('no id token'), { code: 'oidc_identity_token_unavailable' })
  const accounts = (body, ok = true) => ({
    identityToken: async () => { throw unavailable },
    authorizedFetch: async (...args) => { calls.push(args); return { ok, status: ok ? 200 : 401, json: async () => body } },
  })
  assert.equal(await accountEmail(accounts({ sub: 'x', email: 'Wang' + '@Mail.USTC.edu.cn' }), 'ustc'), 'wang' + '@mail.ustc.edu.cn')
  assert.equal(calls[0][0], 'ustc'); assert.equal(calls[0][1], USERINFO_URL)
  assert.equal(await accountEmail(accounts({ sub: 'x', email: 'x' + '@gmail.com' }), 'ustc'), undefined)
  await assert.rejects(accountEmail(accounts({}, false), 'ustc'), error => error.code === 'userinfo_401')
  const other = { identityToken: async () => { throw Object.assign(new Error('x'), { code: 'oidc_login_required' }) }, authorizedFetch: async () => assert.fail('no fallback') }
  await assert.rejects(accountEmail(other, 'ustc'), error => error.code === 'oidc_login_required')
})

test('the read switch defaults on once and a user choice is kept', async () => {
  const f = fakes({ email: 'a' + '@ustc.edu.cn' })
  f.settings.describe = () => [{ ns: MAIL_NS, value: { email: 'a' + '@ustc.edu.cn', imapHost: 'mail.ustc.edu.cn', smtpHost: 'mail.ustc.edu.cn', readEnabled: false }, user: {}, revision: 2 }]
  assert.equal(await fillSchoolEmail(f, 'ustc', { servers: true }), true)
  assert.deepEqual(f.writes, [[MAIL_NS, { readEnabled: true }, 2]])
  const g = fakes({ email: 'a' + '@ustc.edu.cn' })
  g.settings.describe = () => [{ ns: MAIL_NS, value: { email: 'a' + '@ustc.edu.cn', imapHost: 'mail.ustc.edu.cn', smtpHost: 'mail.ustc.edu.cn', readEnabled: false }, user: { readEnabled: false }, revision: 2 }]
  assert.equal(await fillSchoolEmail(g, 'ustc', { servers: true }), false)
})

test('换了登录账号：删掉授权码，邮箱地址换成当前账号的', async () => {
  const { resetSchoolMail, PASSWORD_REF } = await import('../src/host/defaults.js')
  const unset = []
  const credentials = { unset: async ref => { unset.push(ref) } }
  const f = fakes({ email: 'old' + '@mail.ustc.edu.cn', token: jwt({ email: 'new' + '@ustc.edu.cn' }) })
  await resetSchoolMail({ ...f, credentials }, 'ustc')
  assert.deepEqual(unset, [PASSWORD_REF])
  assert.deepEqual(f.writes, [[MAIL_NS, { email: 'new' + '@ustc.edu.cn' }, 7]])
})

test('换了登录账号：取不到新邮箱就清空；地址本来就对时不写设置；邮件助手没加载也照样删授权码', async () => {
  const { resetSchoolMail } = await import('../src/host/defaults.js')
  const unset = []
  const credentials = { unset: async ref => { unset.push(ref) } }
  const failing = fakes({ email: 'old' + '@mail.ustc.edu.cn' })
  failing.oidcAccounts.identityToken = async () => { throw Object.assign(new Error('x'), { code: 'network' }) }
  await resetSchoolMail({ ...failing, credentials }, 'ustc')
  assert.deepEqual(failing.writes, [[MAIL_NS, { email: '' }, 7]])
  const same = fakes({ email: 'zhang3' + '@ustc.edu.cn' })
  await resetSchoolMail({ ...same, credentials }, 'ustc')
  assert.deepEqual(same.writes, [])
  const absent = fakes({ present: false })
  await resetSchoolMail({ ...absent, credentials }, 'ustc')
  assert.deepEqual(absent.writes, [])
  assert.equal(unset.length, 3)
  // 凭据服务不在时不报错。
  await resetSchoolMail({ ...fakes({ email: 'zhang3' + '@ustc.edu.cn' }), credentials: undefined }, 'ustc')
})
