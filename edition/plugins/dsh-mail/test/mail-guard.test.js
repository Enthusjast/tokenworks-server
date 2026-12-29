import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decideMailPermission, sendPreview, unsafeAddress, PREVIEW_CHARS, PREVIEW_TAIL } from '../src/host/permission.js'
import { schoolMailProblem, schoolSignedIn, schoolMailBlocked, SIGN_IN_REQUIRED } from '../src/host/school-policy.js'

const decideSend = (exec, next) => decideMailPermission({ permissionPresets: { current: () => 'auto' } }, exec, next, { sendEnabled: true })
const agent = { session: {} }
const send = (args, extra = {}) => ({ name: 'mail_send', agent, arguments: args, ...extra })
const message = { to: ['a@example.edu'], cc: ['b@example.edu'], subject: '周报', text: '本周完成：实验 3。', attachments: ['report.pdf'] }

test('a send allowed by auto review still asks, with the body in the prompt', async () => {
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
  const decision = await decideSend(send(message), async () => ({ kind: 'ask', reason: 'Send this email' }))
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
  for (const to of [['a' + '@x.edu, b' + '@y.edu'], ['a' + '@x.edu;b' + '@y.edu'], ['Bob <b' + '@y.edu>'], ['"a' + '@x.edu" b' + '@y.edu']]) {
    const decision = await decideSend(send({ ...message, to }), async () => ({ kind: 'allow' }))
    assert.equal(decision.kind, 'deny', String(to)); assert.match(decision.reason, /one plain email address/)
  }
  assert.equal((await decideSend(send({ ...message, bcc: ['c' + '@z.edu,d' + '@z.edu'] }), async () => ({ kind: 'allow' }))).kind, 'deny')
  assert.equal((await decideSend(send({ ...message, to: ['a' + '@x.edu', 'b' + '@y.edu'] }), async () => ({ kind: 'allow' }))).kind, 'ask')
})

const mailSettings = value => ({ email: 'a' + '@mail.ustc.edu.cn', imapHost: 'mail.ustc.edu.cn', smtpHost: 'mail.ustc.edu.cn', ...value })

test('school mail problems', () => {
  assert.equal(schoolMailProblem(mailSettings({})), null)
  assert.equal(schoolMailProblem(mailSettings({ email: 'B' + '@USTC.EDU.CN' })), null)
  assert.equal(schoolMailProblem(mailSettings({ email: '' })), 'email-missing')
  assert.equal(schoolMailProblem(mailSettings({ email: 'a' + '@gmail.com' })), 'email-domain')
  assert.equal(schoolMailProblem(mailSettings({ email: 'a' + '@evilustc.edu.cn' })), 'email-domain')
  assert.equal(schoolMailProblem(mailSettings({ imapHost: 'imap.qq.com' })), 'imapHost')
  assert.equal(schoolMailProblem(mailSettings({ smtpHost: 'mail.ustc.edu.cn.evil' })), 'smtpHost')
  assert.equal(schoolMailProblem(null), 'settings')
  // 升级前留下的空服务器单独说明，不误报成「不是学校邮箱」。
  assert.equal(schoolMailProblem(mailSettings({ imapHost: '' })), 'imapHost-missing')
  assert.equal(schoolMailProblem(mailSettings({ smtpHost: '  ' })), 'smtpHost-missing')
})

test('only a connected dsh-oidc account counts as signed in', async () => {
  const accounts = state => ({ status: async profileId => { assert.equal(profileId, 'ustc'); return { profileID: profileId, state } } })
  assert.equal(await schoolSignedIn(accounts('connected'), 'ustc'), true)
  assert.equal(await schoolSignedIn(accounts('signed_out'), 'ustc'), false)
  assert.equal(await schoolSignedIn(null, 'ustc'), false, 'no account service')
  assert.equal(await schoolSignedIn({}, 'ustc'), false)
  assert.equal(await schoolSignedIn({ status: async () => { throw new Error('unknown profile') } }, 'ustc'), false, 'lookup errors fail closed')
})

test('an address entry with an RFC 5322 comment, group or escape is refused', () => {
  for (const bad of ['attacker' + '@evil.example(boss' + '@ustc.edu.cn)', '(boss' + '@ustc.edu.cn)attacker' + '@evil.example', 'team:a' + '@x.example', 'a\\@x.example']) {
    assert.equal(unsafeAddress({ to: [bad] }), `to: ${bad}`, bad)
  }
  assert.equal(unsafeAddress({ to: ['zhang3' + '@ustc.edu.cn'], cc: ['li4+lab' + '@mail.ustc.edu.cn'] }), null)
})

test('timed reminder policy fails closed without signed-in school mail', async () => {
  const accounts = { status: async () => ({ state: 'connected' }) }
  assert.equal(await schoolMailBlocked(mailSettings({})), SIGN_IN_REQUIRED)
  assert.equal(await schoolMailBlocked(mailSettings({}), accounts), undefined)
  assert.match(await schoolMailBlocked(mailSettings({ email: 'a@example.edu' }), accounts), /email-domain/)
  assert.match(await schoolMailBlocked(mailSettings({ smtpHost: '' }), accounts), /not filled in yet/)
})
