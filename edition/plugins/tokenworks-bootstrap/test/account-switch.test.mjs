// 换账号提示：只记加盐哈希；账号变了才提示并通知清理；认不出账号时什么都不做。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { accountSubject, accountSwitchStore, createAccountSwitch, notifyAccountSwitch } from '../lib/account-switch.js'

const memory = (initial = null) => {
  let value = initial
  return { load: () => value, save: next => { value = next }, get value() { return value } }
}
const watch = (store, subjects, extra = {}) => {
  const switches = []
  const queue = [...subjects]
  const account = createAccountSwitch({ store, identify: async () => { const next = queue.shift(); if (next instanceof Error) throw next; return next },
    onSwitch: () => { switches.push(1) }, ...extra })
  return { account, switches }
}

test('本机记录：只有本人可读，不含账号原文', { skip: process.platform === 'win32' }, async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tw-account-')), 'tokenworks-account.json')
  const store = accountSwitchStore(file)
  assert.equal(store.load(), null)
  const { account } = watch(store, ['PB20000001'])
  await account.check()
  assert.equal(statSync(file).mode & 0o777, 0o600)
  // 原子写：临时文件改名后不留下
  assert.deepEqual(readdirSync(dirname(file)), [basename(file)])
  const text = readFileSync(file, 'utf8')
  assert.ok(!text.includes('PB20000001'))
  const saved = store.load()
  assert.match(saved.account, /^[0-9a-f]{64}$/)
  assert.match(saved.salt, /^[0-9a-f]{32}$/)
  assert.equal(saved.pending, false)
})

test('本机记录：文件损坏或字段不对按没有记录', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tw-account-')), 'tokenworks-account.json')
  writeFileSync(file, '{"salt":"x","account":"y","pending":true}')
  assert.equal(accountSwitchStore(file).load(), null)
  writeFileSync(file, 'not json')
  assert.equal(accountSwitchStore(file).load(), null)
})

test('第一次登录只记录，不提示也不清理', async () => {
  const store = memory()
  const { account, switches } = watch(store, ['alice'])
  await account.check()
  assert.deepEqual(account.status(), { switched: false })
  assert.equal(switches.length, 0)
  assert.ok(store.value)
})

test('同一个账号再次登录不提示', async () => {
  const store = memory()
  const { account, switches } = watch(store, ['alice', 'alice'])
  await account.check()
  await account.check()
  assert.deepEqual(account.status(), { switched: false })
  assert.equal(switches.length, 0)
})

test('换了账号：提示一次并通知清理；确认后不再提示；重启后提示仍在', async () => {
  const store = memory()
  const { account, switches } = watch(store, ['alice', 'bob'])
  await account.check()
  await account.check()
  assert.deepEqual(account.status(), { switched: true })
  assert.equal(switches.length, 1)
  // 重启：从同一份记录读出来，没确认过的提示还在，bob 再登录不重复清理。
  const again = watch(store, ['bob'])
  assert.deepEqual(again.account.status(), { switched: true })
  await again.account.check()
  assert.equal(again.switches.length, 0)
  assert.deepEqual(again.account.dismiss(), { switched: false })
  assert.equal(store.value.pending, false)
  assert.deepEqual(watch(store, []).account.status(), { switched: false })
})

test('原账号换回来同样提示：本机这时留着的是后一个人的数据', async () => {
  const store = memory()
  const { account, switches } = watch(store, ['alice', 'bob', 'alice'])
  await account.check(); await account.check()
  account.dismiss()
  await account.check()
  assert.deepEqual(account.status(), { switched: true })
  assert.equal(switches.length, 2)
})

test('认不出账号（请求失败、没有 sub）：不记录、不提示、不清理', async () => {
  const store = memory()
  const warnings = []
  const { account, switches } = watch(store, ['alice', Object.assign(new Error('x'), { code: 'userinfo_503' }), undefined, ''], { log: { warn: line => warnings.push(line) } })
  await account.check()
  const before = store.value
  await account.check(); await account.check(); await account.check()
  assert.equal(store.value, before)
  assert.equal(switches.length, 0)
  assert.equal(warnings.length, 1)
  assert.ok(warnings[0].includes('userinfo_503'))
})

test('记录写不进去：不提示也不清理（否则每次登录都会再清一遍）', async () => {
  let saved = null, fail = false
  const store = { load: () => saved, save: next => { if (fail) throw new Error('EACCES'); saved = next } }
  const { account, switches } = watch(store, ['alice', 'bob'])
  await account.check()
  fail = true
  await account.check()
  assert.deepEqual(account.status(), { switched: false })
  assert.equal(switches.length, 0)
})

test('清理出错不影响提示', async () => {
  const store = memory()
  const queue = ['alice', 'bob']
  const account = createAccountSwitch({ store, identify: async () => queue.shift(), onSwitch: () => { throw new Error('boom') } })
  await account.check(); await account.check()
  assert.deepEqual(account.status(), { switched: true })
})

test('同时多次检查只跑一个', async () => {
  const store = memory()
  let calls = 0
  const account = createAccountSwitch({ store, identify: async () => { calls += 1; return 'alice' } })
  await Promise.all([account.check(), account.check(), account.check()])
  assert.equal(calls, 1)
})

test('accountSubject：带登录令牌读 UserInfo 的 sub', async () => {
  const seen = []
  const accounts = body => ({ authorizedFetch: async (profile, url) => { seen.push([profile, url]); return body } })
  assert.equal(await accountSubject(accounts({ ok: true, json: async () => ({ sub: 'alice' }) }), 'ustc', 'https://id.example/oidc/userinfo'), 'alice')
  assert.deepEqual(seen[0], ['ustc', 'https://id.example/oidc/userinfo'])
  assert.equal(await accountSubject(accounts({ ok: true, json: async () => ({}) }), 'ustc', 'u'), undefined)
  await assert.rejects(accountSubject(accounts({ ok: false, status: 401 }), 'ustc', 'u'), { code: 'userinfo_401' })
})

test('换账号时即使邮件助手停用也清除邮箱授权码，失败仍通知微信及邮件助手', async () => {
  for (const fail of [true, false]) {
    const calls = []
    await notifyAccountSwitch({
      get: name => name === 'credentials' && { unset: async key => { calls.push(key); if (fail) throw new Error('offline') } },
      emit: (name, event) => calls.push([name, event]),
    }, 'ustc')
    assert.deepEqual(calls, ['DSH_MAIL_ASSISTANT_PASSWORD', ['tokenworks/account-switched', { profileID: 'ustc', mailPasswordCleared: !fail }]])
  }
})
