import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyGuard as apply, REMINDER_CHECK, decideAttachment, decideSend, sendEnabledOf, sendPreview, unsafeAddress, PREVIEW_CHARS, PREVIEW_TAIL } from '../lib/index.js'

const agent = { session: {} }
const send = (args, extra = {}) => ({ name: 'mail_send', agent, arguments: args, ...extra })
const message = { to: ['a@example.edu'], cc: ['b@example.edu'], subject: '周报', text: '本周完成：实验 3。', attachments: ['report.pdf'] }

test('a send allowed by Full Access still asks, with the body in the prompt', async () => {
  const decision = await decideSend(send(message), async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'ask')
  assert.match(decision.displayReason.zh, /收件人: a@example\.edu\n抄送: b@example\.edu\n主题: 周报\n附件: report\.pdf\n正文（共 10 字）:\n本周完成：实验 3。$/)
  assert.match(decision.displayReason.en, /Body \(10 characters\):\n本周完成/)
  // reason is written to the session log: fields only, no body.
  assert.match(decision.reason, /To: a@example\.edu/)
  assert.match(decision.reason, /Body: 10 characters/)
  assert.doesNotMatch(decision.reason, /本周完成/)
})

test('the plugin\'s own ask is replaced by one that shows the body', async () => {
  const decision = await decideSend(send(JSON.stringify(message)), async () => ({ kind: 'ask', reason: 'Send this email' }))
  assert.equal(decision.kind, 'ask')
  assert.match(decision.displayReason.zh, /本周完成/)
})

test('denials and cancellations are kept; other tools pass through untouched', async () => {
  assert.deepEqual(await decideSend(send(message), async () => ({ kind: 'deny', reason: 'x' })), { kind: 'deny', reason: 'x' })
  assert.deepEqual(await decideSend(send(message), async () => ({ kind: 'cancel' })), { kind: 'cancel' })
  assert.deepEqual(await decideSend({ name: 'mail_read', agent }, async () => ({ kind: 'allow' })), { kind: 'allow' })
  assert.equal((await decideSend(send(message, { agent: undefined }), async () => ({ kind: 'allow' }))).kind, 'deny')
})

test('long bodies show their start and their end and say what is left out', () => {
  const head = PREVIEW_CHARS - PREVIEW_TAIL
  const text = 'a'.repeat(head) + 'm'.repeat(700) + 'SECRET-AT-THE-END' + 'z'.repeat(PREVIEW_TAIL - 17)
  const { displayReason, reason } = sendPreview({ to: ['a@example.edu'], subject: 's', text })
  assert.ok(displayReason.zh.includes(`正文（共 ${text.length} 字，以下为开头 ${head} 字和结尾 ${PREVIEW_TAIL} 字）:\n${'a'.repeat(head)}\n……（中间 700 字未显示）……\nSECRET-AT-THE-END`))
  assert.ok(displayReason.en.includes(`first ${head} and last ${PREVIEW_TAIL} shown):\n${'a'.repeat(head)}\n... (700 characters in the middle not shown) ...\nSECRET-AT-THE-END`))
  assert.ok(!displayReason.zh.includes('m'.repeat(10)))
  assert.ok(!reason.includes('SECRET'))
  // Exactly at the limit: shown whole.
  assert.ok(sendPreview({ text: 'x'.repeat(PREVIEW_CHARS) }).displayReason.zh.endsWith(`正文（共 ${PREVIEW_CHARS} 字）:\n${'x'.repeat(PREVIEW_CHARS)}`))
  // Missing or malformed fields do not throw.
  assert.match(sendPreview({}).displayReason.zh, /正文（共 0 字）/)
})

test('recipient strings that hide extra addresses are refused', async () => {
  for (const to of [['a@x.edu, b@y.edu'], ['a@x.edu;b@y.edu'], ['Bob <b@y.edu>'], ['"a@x.edu" b@y.edu']]) {
    const decision = await decideSend(send({ ...message, to }), async () => ({ kind: 'allow' }))
    assert.equal(decision.kind, 'deny', String(to)); assert.match(decision.reason, /one per array entry/)
  }
  assert.equal((await decideSend(send({ ...message, bcc: ['c@z.edu,d@z.edu'] }), async () => ({ kind: 'allow' }))).kind, 'deny')
  assert.equal((await decideSend(send({ ...message, to: ['a@x.edu', 'b@y.edu'] }), async () => ({ kind: 'allow' }))).kind, 'ask')
})

test('saving an attachment drops a catch-all .gitignore into the mail folder', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'mail-guard-'))
  try {
    const exec = { name: 'mail_get_attachment', agent: { session: { header: { cwd } } } }
    assert.deepEqual(await decideAttachment(exec, async () => ({ kind: 'allow' })), { kind: 'allow' })
    assert.equal(await readFile(join(cwd, '.dsh-mail-assistant', '.gitignore'), 'utf8'), '*\n')
    // Existing file is kept; denied calls and other tools write nothing.
    await decideAttachment(exec, async () => ({ kind: 'allow' }))
    const other = await mkdtemp(join(tmpdir(), 'mail-guard-'))
    await decideAttachment({ ...exec, agent: { session: { header: { cwd: other } } } }, async () => ({ kind: 'deny', reason: 'off' }))
    await decideAttachment({ name: 'mail_read', agent: { session: { header: { cwd: other } } } }, async () => ({ kind: 'allow' }))
    await assert.rejects(readFile(join(other, '.dsh-mail-assistant', '.gitignore')))
    // A symlinked mail folder is not written through.
    const outside = await mkdtemp(join(tmpdir(), 'mail-guard-'))
    // Windows CI 没有建符号链接的权限；目录联接（junction）不需要，lstat 同样不是目录。
    await symlink(outside, join(other, '.dsh-mail-assistant'), 'junction')
    await decideAttachment({ ...exec, agent: { session: { header: { cwd: other } } } }, async () => ({ kind: 'allow' }))
    await assert.rejects(readFile(join(outside, '.gitignore')))
    await rm(other, { recursive: true }); await rm(outside, { recursive: true })
  } finally { await rm(cwd, { recursive: true }) }
})

test('a disabled send switch is refused before the user is asked', async () => {
  const form = (value, user) => ({ describe: () => [{ ns: 'dsh-mail-assistant', value, user }] })
  assert.equal(sendEnabledOf(form({ sendEnabled: false }, {})), false)
  assert.equal(sendEnabledOf(form({ sendEnabled: false }, { sendEnabled: true })), true)
  assert.equal(sendEnabledOf(form({}, undefined)), false)
  assert.equal(sendEnabledOf(null), undefined)
  assert.equal(sendEnabledOf({ describe: () => { throw new Error('x') } }), undefined)
  const off = await decideSend(send(message), async () => ({ kind: 'ask' }), () => false)
  assert.equal(off.kind, 'deny'); assert.match(off.reason, /disabled/)
  assert.equal((await decideSend(send(message), async () => ({ kind: 'ask' }), () => true)).kind, 'ask')
  assert.equal((await decideSend(send(message), async () => ({ kind: 'ask' }), () => undefined)).kind, 'ask')
})

test('the listener is prepended so it runs before the mail assistant decides', () => {
  const calls = []
  const sections = []
  apply({ on: (...args) => calls.push(args), inject: (deps, fn) => fn({ effect() {}, settings: null, systemPrompt: { section: s => sections.push(s) } }) })
  assert.equal(calls.length, 4)
  assert.equal(calls[3][0], REMINDER_CHECK)
  assert.equal(calls[1][0], 'tools/pre-execute'); assert.equal(calls[1][2], true)
  assert.equal(calls[0][0], 'tools/pre-execute'); assert.equal(calls[0][2], true)
  // The prompt corrects upstream's "Full Access proceeds without a prompt".
  assert.match(sections[0].text, /including under Full Access/)
})

import { decideSchoolMail, schoolMailProblem, schoolSignedIn, SIGN_IN_REQUIRED } from '../lib/index.js'

const mailSettings = value => ({ describe: () => [{ ns: 'dsh-mail-assistant', value: { email: 'a@mail.ustc.edu.cn', imapHost: 'mail.ustc.edu.cn', smtpHost: 'mail.ustc.edu.cn', ...value }, user: {} }] })

test('school mail problems', () => {
  assert.equal(schoolMailProblem(mailSettings({})), null)
  assert.equal(schoolMailProblem(mailSettings({ email: 'B@USTC.EDU.CN' })), null)
  assert.equal(schoolMailProblem(mailSettings({ email: '' })), 'email-missing')
  assert.equal(schoolMailProblem(mailSettings({ email: 'a@gmail.com' })), 'email-domain')
  assert.equal(schoolMailProblem(mailSettings({ email: 'a@evilustc.edu.cn' })), 'email-domain')
  assert.equal(schoolMailProblem(mailSettings({ imapHost: 'imap.qq.com' })), 'imapHost')
  assert.equal(schoolMailProblem(mailSettings({ smtpHost: 'mail.ustc.edu.cn.evil' })), 'smtpHost')
  assert.equal(schoolMailProblem(null), 'settings')
  // 升级前留下的空服务器单独说明，不误报成「不是学校邮箱」。
  assert.equal(schoolMailProblem(mailSettings({ imapHost: '' })), 'imapHost-missing')
  assert.equal(schoolMailProblem(mailSettings({ smtpHost: '  ' })), 'smtpHost-missing')
})

const signedIn = async () => true

test('every mail tool is denied without school mail', async () => {
  for (const name of ['mail_list_folders', 'mail_find', 'mail_read', 'mail_get_attachment', 'mail_send']) {
    const decision = await decideSchoolMail({ name }, async () => ({ kind: 'allow' }), () => 'email-domain', signedIn)
    assert.equal(decision.kind, 'deny')
  }
  assert.equal((await decideSchoolMail({ name: 'mail_read' }, async () => ({ kind: 'allow' }), () => null, signedIn)).kind, 'allow')
  const missing = await decideSchoolMail({ name: 'mail_find' }, async () => ({ kind: 'allow' }), () => 'imapHost-missing', signedIn)
  assert.equal(missing.kind, 'deny')
  assert.match(missing.reason, /not filled in yet/)
  assert.doesNotMatch(missing.reason, /only works with USTC/)
  assert.equal((await decideSchoolMail({ name: 'shell' }, async () => ({ kind: 'allow' }), () => 'settings')).kind, 'allow')
})

// 审计 2026-12-12 L-16：A 退出登录后 B 不登录（「使用个人模型」），A 的授权码还在；没登录学校账号时邮件工具一律拒绝。
test('every mail tool is denied while no school account is signed in', async () => {
  for (const name of ['mail_list_folders', 'mail_find', 'mail_read', 'mail_get_attachment', 'mail_send']) {
    const decision = await decideSchoolMail({ name }, async () => ({ kind: 'allow' }), () => null, async () => false)
    assert.equal(decision.kind, 'deny', name)
    assert.equal(decision.reason, SIGN_IN_REQUIRED)
    assert.match(decision.reason, /请先用统一身份认证登录/)
  }
  // 不传登录状态时按没登录处理。
  assert.equal((await decideSchoolMail({ name: 'mail_read' }, async () => ({ kind: 'allow' }), () => null)).kind, 'deny')
  // 别的工具不受影响。
  assert.equal((await decideSchoolMail({ name: 'shell' }, async () => ({ kind: 'allow' }), () => null, async () => false)).kind, 'allow')
})

test('only a connected dsh-oidc account counts as signed in', async () => {
  const accounts = state => ({ status: async profileId => { assert.equal(profileId, 'ustc'); return { profileID: profileId, state } } })
  assert.equal(await schoolSignedIn(accounts('connected'), 'ustc'), true)
  assert.equal(await schoolSignedIn(accounts('signed_out'), 'ustc'), false)
  assert.equal(await schoolSignedIn(null, 'ustc'), false, 'no account service')
  assert.equal(await schoolSignedIn({}, 'ustc'), false)
  assert.equal(await schoolSignedIn({ status: async () => { throw new Error('unknown profile') } }, 'ustc'), false, 'lookup errors fail closed')
})

test('the school mail listener asks dsh-oidc about the configured profile', async () => {
  const calls = []
  const asked = []
  const services = {
    settings: { describe: () => [{ ns: 'dsh-mail-assistant', value: { email: 'a@mail.ustc.edu.cn', imapHost: 'mail.ustc.edu.cn', smtpHost: 'mail.ustc.edu.cn' }, user: {} }] },
    oidcAccounts: { status: async profileID => { asked.push(profileID); return { profileID, state: state.value } } },
    systemPrompt: { section() {} },
  }
  const state = { value: 'signed_out' }
  apply({ on: (...args) => calls.push(args), inject: (deps, fn) => fn({ effect() {}, ...services }) }, { profileId: 'campus' })
  const listener = calls[1][1]
  assert.equal((await listener({ name: 'mail_read' }, async () => ({ kind: 'allow' }))).kind, 'deny')
  state.value = 'connected'
  assert.equal((await listener({ name: 'mail_read' }, async () => ({ kind: 'allow' }))).kind, 'allow')
  assert.deepEqual(asked, ['campus', 'campus'])
})

test('an address entry with an RFC 5322 comment, group or escape is refused', () => {
  for (const bad of ['attacker@evil.example(boss@ustc.edu.cn)', '(boss@ustc.edu.cn)attacker@evil.example', 'team:a@x.example', 'a\\@x.example']) {
    assert.equal(unsafeAddress({ to: [bad] }), `to: ${bad}`, bad)
  }
  assert.equal(unsafeAddress({ to: ['zhang3@ustc.edu.cn'], cc: ['li4+lab@mail.ustc.edu.cn'] }), null)
})

// 新邮件提醒的定时检查不走工具：同样的学校邮箱、学校账号判断经 dsh-mail/reminder-check 拦下。
test('the timed new-mail check is paused without school sign-in or school mail', async () => {
  const calls = []
  const state = { value: 'signed_out', email: 'a@mail.ustc.edu.cn' }
  const services = {
    settings: { describe: () => [{ ns: 'dsh-mail-assistant', value: { email: state.email, imapHost: 'mail.ustc.edu.cn', smtpHost: 'mail.ustc.edu.cn' }, user: {} }] },
    oidcAccounts: { status: async profileID => ({ profileID, state: state.value }) },
    systemPrompt: { section() {} },
  }
  apply({ on: (...args) => calls.push(args), inject: (deps, fn) => fn({ effect() {}, ...services }) }, {})
  const check = calls.find(([name]) => name === REMINDER_CHECK)?.[1]
  assert.equal(typeof check, 'function')
  assert.equal(await check(), SIGN_IN_REQUIRED)
  state.value = 'connected'
  assert.equal(await check(), undefined)
  state.email = 'someone@example.com'
  assert.match(await check(), /only works with USTC.*\(email-domain\)/)
})
