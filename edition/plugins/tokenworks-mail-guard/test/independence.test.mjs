// 0.3.3 起发信确认与学校邮箱预设是同一个插件。当初分开是为了发信确认不被登录服务、设置服务拖累；
// 这里用一个按 cordis 规则注入的假上下文核对合并后仍然如此：服务缺席或预设部分出错时，拦截照样注册、照样拦下。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import plugin, { apply, inject, REMINDER_CHECK, SIGN_IN_REQUIRED, MAIL_TOOLS, MAIL_NS } from '../lib/index.js'

const SCHOOL = { email: 'a@mail.ustc.edu.cn', imapHost: 'mail.ustc.edu.cn', smtpHost: 'mail.ustc.edu.cn', imapPort: 993, smtpPort: 465, imapTls: 'implicit', smtpTls: 'implicit', sendEnabled: true }
const settingsWith = (value = SCHOOL) => {
  const writes = []
  return { writes, describe: () => [{ ns: MAIL_NS, value, user: { readEnabled: true }, revision: 1 }], update: async (...args) => { writes.push(args) } }
}
const connected = { status: async profileID => ({ profileID, state: 'connected' }), identityToken: async () => ({ token: 'x.e30.y' }) }

/**
 * 假的 cordis 上下文：ctx.inject(deps, fn) 只在 deps 全部在场时调用 fn，与插件声明的可选注入一致；
 * on(name, fn, true) 插到最前面；tools/pre-execute 按注册后的顺序串起来，最后是邮件助手自己的判断。
 */
function host(services, { failing } = {}) {
  const hooks = new Map(), warnings = [], injected = []
  const ctx = {
    ...services,
    logger: { warn: message => warnings.push(message) },
    get: name => services[name],
    on(name, fn, prepend) { const list = hooks.get(name) ?? []; prepend ? list.unshift(fn) : list.push(fn); hooks.set(name, list) },
    effect: fn => { fn() },
    // 每次注入得到自己的子上下文；failing 指定的那组注入里 effect 抛错（模拟预设部分启动失败）。
    inject(deps, fn) {
      if (!deps.every(dep => services[dep] !== undefined)) return
      injected.push(deps.join(','))
      fn(deps.join(',') === failing ? { ...ctx, effect() { throw Object.assign(new Error('boom'), { code: 'effect_failed' }) } } : ctx)
    },
  }
  const preExecute = (exec, upstream) => {
    const list = hooks.get('tools/pre-execute') ?? []
    const step = index => index < list.length ? list[index](exec, () => step(index + 1)) : upstream()
    return step(0)
  }
  const reminder = () => hooks.get(REMINDER_CHECK)?.[0]?.()
  return { ctx, hooks, warnings, injected, preExecute, reminder }
}

const agent = { session: {} }
const send = { name: 'mail_send', agent, arguments: { to: ['b@ustc.edu.cn'], subject: 's', text: '正文' } }
// 「完全访问」下邮件助手自己的判断是放行。
const fullAccess = async () => ({ kind: 'allow' })

test('合并后的插件不声明必需服务，缺了哪个服务都能激活', () => {
  assert.deepEqual(inject, [])
  assert.deepEqual(plugin.inject, [])
  assert.equal(plugin.name, 'tokenworks-mail-guard')
})

test('设置、登录服务都不在：拦截照样注册，邮件工具一律拒绝，预设部分不运行', async () => {
  const h = host({})
  apply(h.ctx)
  assert.deepEqual(h.injected, [], '预设部分等服务，不运行')
  assert.equal(h.hooks.get('tools/pre-execute').length, 3)
  for (const name of MAIL_TOOLS) assert.equal((await h.preExecute({ name, agent }, fullAccess)).kind, 'deny', name)
  assert.equal(typeof await h.reminder(), 'string', '新邮件提醒暂停')
  assert.equal((await h.preExecute({ name: 'shell', agent }, fullAccess)).kind, 'allow', '别的工具不受影响')
})

test('设置服务不可用时，发信确认照样弹：发信监听器本身从不因读不到设置而放行', async () => {
  const h = host({ oidcAccounts: connected })
  apply(h.ctx)
  // 整条链：读不到设置时学校邮箱拦截先拒绝（比确认更严）。
  assert.equal((await h.preExecute(send, fullAccess)).kind, 'deny')
  // 单看发信确认：读不到「允许发信」开关也照样弹确认，正文在确认框里。
  const sendListener = h.hooks.get('tools/pre-execute').at(1)
  const asked = await sendListener(send, fullAccess)
  assert.equal(asked.kind, 'ask')
  assert.match(asked.displayReason.zh, /正文/)
  // 设置服务在、但读取出错：同样拒绝。
  const broken = host({ oidcAccounts: connected, settings: { describe() { throw new Error('settings down') }, update: async () => {} } })
  apply(broken.ctx)
  assert.equal((await broken.preExecute(send, fullAccess)).kind, 'deny')
  assert.equal((await broken.hooks.get('tools/pre-execute').at(1)(send, fullAccess)).kind, 'ask')
})

test('登录服务不在：预设部分不运行，邮件工具按没登录拒绝', async () => {
  const settings = settingsWith()
  const h = host({ settings })
  apply(h.ctx)
  assert.deepEqual(h.injected, ['settings'], '只有拦截的可选注入拿到了设置')
  const decision = await h.preExecute(send, fullAccess)
  assert.equal(decision.kind, 'deny')
  assert.equal(decision.reason, SIGN_IN_REQUIRED)
  assert.deepEqual(settings.writes, [])
})

test('预设部分启动时出错只记日志，发信确认照常', async () => {
  const settings = settingsWith()
  const h = host({ settings, oidcAccounts: connected }, { failing: 'settings,oidcAccounts' })
  assert.doesNotThrow(() => apply(h.ctx))
  assert.deepEqual(h.warnings, ['tokenworks-mail-defaults: 学校邮箱预设未能启动：effect_failed'])
  const decision = await h.preExecute(send, fullAccess)
  assert.equal(decision.kind, 'ask', '完全访问下发信仍要确认')
  assert.equal((await h.preExecute({ name: 'mail_read', agent }, fullAccess)).kind, 'allow')
})

test('服务都在：两部分都运行，完全访问下发信要确认', async () => {
  const settings = settingsWith({ ...SCHOOL, imapHost: '', smtpHost: '' })
  const h = host({ settings, oidcAccounts: connected })
  apply(h.ctx)
  assert.deepEqual(h.injected, ['settings', 'oidcAccounts', 'settings,oidcAccounts'])
  await new Promise(resolve => setImmediate(resolve))
  // 预设：空着的服务器补上。
  assert.equal(settings.writes.length, 1)
  assert.equal(settings.writes[0][1].imapHost, 'mail.ustc.edu.cn')
  // 拦截：服务器还空着时先拒绝并说明。
  assert.match((await h.preExecute(send, fullAccess)).reason, /not filled in yet/)
  const ready = host({ settings: settingsWith(), oidcAccounts: connected })
  apply(ready.ctx)
  assert.equal((await ready.preExecute(send, fullAccess)).kind, 'ask')
})
