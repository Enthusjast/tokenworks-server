// 「设置 → 邮件助手」的词元工坊页面，替换 dsh-mail 自带的表单（同一 id、更高优先级）。
// 依次是学校邮箱、客户端专用密码、生成步骤（可折叠），以及常驻的读信、发信、新邮件提醒开关；
// 服务器由 host 端预填，不再展示；仍空着时（升级前的设置）打开本页也会补上。读信默认打开，发信默认关闭。
// 没保存专用密码时开关照样能改，说明里提示要先保存密码才会生效。
// 读信默认打开：第一次打开本页时如果还关着就打开一次，之后以用户的选择为准。
// 开关不进入保存状态，避免保存、修改按钮跟着闪。
// 只接受学校邮箱（@ustc.edu.cn、@mail.ustc.edu.cn），没读到或不是学校邮箱时提示；
// 工具调用的拦截在本插件的 lib/guard.js。
// 控件用 DSH 的共享组件，行样式与「通用设置」一致。

import { createElement as h, Fragment, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { Button, DisclosureRow, IconQuestionOutlineRegular, Input, SettingsSecretField, Switch } from '@deepseek-ai/dsh-client-ui-primitives'

export const inject = ['slots', 'configForms', 'remote', 'remote.credentials']

import { MAIL_NS as NS, MAIL_URL, PASSWORD_REF, SCHOOL_MAIL, SCHOOL_SERVERS, SERVER_GROUPS as SERVER_KEYS } from '../lib/school-mail.js'

const READ_DEFAULT_KEY = 'tokenworks-mail-read-default-v1'
// 与 host 端同一份 SCHOOL_SERVERS，按组拆开：每组第一个键是主机。
const SERVER_GROUPS: Record<string, unknown>[] = SERVER_KEYS.map(keys => Object.fromEntries(keys.map(key => [key, SCHOOL_SERVERS[key as keyof typeof SCHOOL_SERVERS]])))
export const missingServerOps = value => SERVER_GROUPS.flatMap(group => {
  const [host] = Object.keys(group)
  return String(value[host] ?? '').trim() ? [] : Object.entries(group).map(([key, item]) => ({ op: 'set', path: [key], value: item }))
})

const zh = () => String(document.documentElement.lang || navigator.language || 'zh').toLowerCase().startsWith('zh')
const copy = () => zh() ? {
  nav: '邮件助手', groupAccount: '账号', groupAccess: 'Agent 权限',
  intro: '让 Agent 用你的学校邮箱检索邮件；每封邮件发送前都需你确认。只需填写客户端专用密码。',
  email: '你的邮箱', emailHint: '来自统一身份认证的登录信息。', emailMissing: '登录后自动填入；也可以手动填写完整地址。',
  emailPlaceholder: '教工 name@ustc.edu.cn，学生 name@mail.ustc.edu.cn',
  password: '客户端专用密码', passwordSet: '已保存在本机凭据存储，不会显示。留空保存不会改变。', passwordUnset: '尚未设置。', stateSet: '已设置', stateUnset: '未设置',
  checkingPassword: '正在读取密码状态…', passwordUnavailable: '暂时无法读取密码状态。', retry: '重新读取',
  save: '保存', saving: '保存中…', saved: '已保存', clear: '清除密码', failed: '保存失败，请稍后重试', change: '修改', cancel: '取消',
  guide: '如何生成客户端专用密码',
  steps: [
    ['用浏览器打开 ', MAIL_URL, ' ，登录个人邮箱，点击左下角「设置」。'],
    ['进入「设置 → 安全设置 → 客户端专用密码 → 生成专用密码」。'],
    ['输入一个便于区分的密码名称（例如「词元工坊」），点击「生成」。'],
    ['专用密码为 16 位（显示时每 4 位用空格隔开，空格不算在内），只在生成时可见，点击右侧复制按钮复制。'],
    ['回到这里，粘贴到上方「客户端专用密码」并保存。'],
  ],
  needPassword: '保存客户端专用密码后生效。',
  notSchool: '只能使用学校邮箱：教工 @ustc.edu.cn，学生 @mail.ustc.edu.cn。',
  noEmail: '没有从登录信息读到学校邮箱，请在下方填写。填好之前邮件助手不可用。',
  wrongEmail: '当前邮箱不是学校邮箱，邮件助手不可用。请改成 @ustc.edu.cn 或 @mail.ustc.edu.cn 地址。',
  read: '允许 Agent 读取邮件', readHint: '只读检索收件箱，不会移动、删除或标记邮件。',
  send: '允许 Agent 发送邮件', sendHint: '每封邮件都需要你确认，完全访问模式也不例外。',
  notify: '新邮件提醒', notifyHint: '收件箱有新邮件时提醒你，应用在后台时用系统通知。每 2 分钟只读检查一次，不会标记已读。', notifyNeedRead: '需要先允许 Agent 读取邮件。',
  unavailable: '邮件助手插件未加载，暂时无法设置。', readOnly: '本部署的设置为只读。',
} : {
  nav: 'Mail assistant', groupAccount: 'Account', groupAccess: 'Agent access',
  intro: 'Lets the agent search your school mail; every send requires your approval. You only need a client password.',
  email: 'Your address', emailHint: 'From your USTC sign-in.', emailMissing: 'Filled in after sign-in; you can also enter the full address.',
  emailPlaceholder: 'Staff name@ustc.edu.cn, students name@mail.ustc.edu.cn',
  password: 'Client password', passwordSet: 'Stored in the local credential store and never shown. Saving with this empty keeps it.', passwordUnset: 'Not set.', stateSet: 'Set', stateUnset: 'Not set',
  checkingPassword: 'Checking password status…', passwordUnavailable: 'Could not read the password status.', retry: 'Try again',
  save: 'Save', saving: 'Saving…', saved: 'Saved', clear: 'Remove password', failed: 'Could not save. Please try again later.', change: 'Change', cancel: 'Cancel',
  guide: 'How to create a client password',
  steps: [
    ['Open ', MAIL_URL, ' in a browser, sign in, and click Settings at the bottom left.'],
    ['Go to Settings → Security → Client passwords → Create password.'],
    ['Enter a name you will recognise (for example "TokenWorks") and click Create.'],
    ['The password has 16 characters (the spaces only group them for display) and is shown once; copy it with the button on the right.'],
    ['Come back here, paste it into Client password above and save.'],
  ],
  needPassword: ' Takes effect after you save a client password.',
  notSchool: 'Only school mail works: staff @ustc.edu.cn, students @mail.ustc.edu.cn.',
  noEmail: 'No school address came with your sign-in. Enter it below; the mail assistant stays off until then.',
  wrongEmail: 'This is not a school address, so the mail assistant is off. Use an @ustc.edu.cn or @mail.ustc.edu.cn address.',
  read: 'Allow the agent to read mail', readHint: 'Read-only search; never moves, deletes or flags messages.',
  send: 'Allow the agent to send mail', sendHint: 'Every message requires your approval, including in Full Access mode.',
  notify: 'New mail reminders', notifyHint: 'Tells you when new mail arrives, with a system notification while the app is in the background. Checks read-only every 2 minutes and never marks mail as read.', notifyNeedRead: ' Allow the agent to read mail first.',
  unavailable: 'The mail assistant plugin is not loaded.', readOnly: 'Settings are read-only in this deployment.',
}

const CSS = `
.tw-mail{display:flex;flex-direction:column;width:100%;color:var(--dsw-alias-label-primary)}
.tw-mail-intro{margin:0;padding:0 0 8px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.tw-mail-row{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.tw-mail-row.tw-mail-stack{flex-direction:column;align-items:stretch;gap:10px}
.tw-mail-title{font-size:14px;line-height:20px}
.tw-mail-desc{margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.tw-mail-value{font-size:14px;line-height:20px;overflow-wrap:anywhere;text-align:right}
.tw-mail-email{display:flex;align-items:center;gap:12px;min-width:0}
.tw-mail-field{display:flex;gap:8px;align-items:center}
.tw-mail-field>:first-child{flex:1;min-width:0}
.tw-mail-steps{margin:0;padding-left:20px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.tw-mail-steps a{color:var(--dsw-alias-link)}
.tw-mail-status{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.tw-mail-warn{margin:0 0 8px;padding:8px 12px;border-radius:8px;background:var(--dsw-alias-state-error-secondary, rgba(220,38,38,.08));color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.tw-mail-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.tw-mail-sub{padding:10px 0 0 20px}
.tw-mail-row.tw-mail-last{border-bottom:none}
.tw-mail-group{margin:24px 0 4px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;font-weight:500}
.tw-mail-group:first-of-type{margin-top:8px}
`
function ensureStyle() {
  if (typeof document === 'undefined' || document.querySelector('style[data-plugin-css="@ustc/tokenworks-mail-guard"]')) return
  const tag = document.createElement('style')
  tag.dataset.pluginCss = '@ustc/tokenworks-mail-guard'
  tag.textContent = CSS
  document.head.appendChild(tag)
}

async function unwrap(operation) {
  const result = await operation
  if (result?.ok === true) return result.value
  throw new Error(result?.error?.message || result?.error?.code || 'failed')
}

function Row({ title, desc, children, stack = false, className = '' }) {
  return h('div', { className: `tw-mail-row${stack ? ' tw-mail-stack' : ''} ${className}` },
    h('div', null, h('div', { className: 'tw-mail-title' }, title), desc && h('div', { className: 'tw-mail-desc' }, desc)),
    children)
}

export function MailPage({ form, credentials }) {
  const text = copy()
  const getSnapshot = form.getSnapshot.bind(form)
  const snapshot = useSyncExternalStore(form.subscribe.bind(form), getSnapshot, getSnapshot)
  const value = snapshot.value ?? {}
  const [credentialState, setCredentialState] = useState('loading')
  const configured = credentialState === 'set'
  const [password, setPassword] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
  const [editingEmail, setEditingEmail] = useState(false)

  const readCredential = useCallback(async () => {
    setCredentialState('loading')
    try {
      const rows = await unwrap(credentials.describe([PASSWORD_REF]))
      setCredentialState(rows[PASSWORD_REF].configured ? 'set' : 'unset')
    } catch {
      setCredentialState('error')
    }
  }, [credentials])
  useEffect(() => { void readCredential() }, [readCredential])
  useEffect(() => { if (credentialState === 'unset') setGuideOpen(true) }, [credentialState])
  // 服务器空着（升级前的设置）就补上学校服务器，用户填过的不动；读信默认打开只做一次，用户之后关掉就不再改。
  // 两项合成一次写入：分开写会用同一个 revision，后一次必然冲突。
  useEffect(() => {
    if (snapshot.status !== 'ready' || snapshot.writable === false) return
    const ops = missingServerOps(snapshot.value ?? {})
    let first = false
    try { first = localStorage.getItem(READ_DEFAULT_KEY) !== '1' } catch {}
    if (first) {
      try { localStorage.setItem(READ_DEFAULT_KEY, '1') } catch {}
      if (snapshot.value?.readEnabled !== true) ops.push({ op: 'set', path: ['readEnabled'], value: true })
    }
    if (ops.length) void form.mutate(ops, snapshot.revision)
  }, [snapshot.status, snapshot.revision])

  // DisclosureRow 是 memo 组件，回调要稳定。
  const toggleGuide = useCallback(() => setGuideOpen(open => !open), [])

  if (snapshot.status !== 'ready') return h('div', { className: 'tw-mail' }, h('p', { className: 'tw-mail-intro' }, snapshot.status === 'unavailable' ? text.unavailable : ''))
  const writable = snapshot.writable !== false
  const typedEmail = email.trim().toLowerCase()
  const typedBad = typedEmail !== '' && !SCHOOL_MAIL.test(typedEmail)
  const savedEmail = String(value.email ?? '').trim().toLowerCase()
  const warning = !savedEmail ? text.noEmail : SCHOOL_MAIL.test(savedEmail) ? '' : text.wrongEmail

  const run = async (work) => {
    setBusy(true); setError(''); setNotice('')
    try { await work(); setNotice(text.saved) } catch (caught) { setError(caught?.message === text.notSchool ? text.notSchool : text.failed) } finally { setBusy(false) }
  }
  const emailInput = !value.email || editingEmail
  const saveEmail = async () => {
    if (!emailInput || !typedEmail || typedEmail === value.email) return
    if (!SCHOOL_MAIL.test(typedEmail)) throw new Error(text.notSchool)
    if (await form.mutate([{ op: 'set', path: ['email'], value: typedEmail }], snapshot.revision) === false) throw new Error(text.failed)
    setEmail(''); setEditingEmail(false)
  }
  const save = () => run(async () => {
    await saveEmail()
    if (password.trim()) {
      // 专用密码显示时每 4 位一组，粘贴进来可能带空格。
      await unwrap(credentials.set(PASSWORD_REF, password.replace(/\s+/g, '')))
      setPassword('')
      setCredentialState('set')
    }
  })
  const clear = () => run(async () => { await unwrap(credentials.unset(PASSWORD_REF)); setCredentialState('unset') })
  // 开关不走 run()：不改 busy，不显示「已保存」，按钮不会跟着闪。
  const toggle = async (field, next) => {
    if (field === 'readEnabled') { try { localStorage.setItem(READ_DEFAULT_KEY, '1') } catch {} }
    setError('')
    try { if (await form.mutate([{ op: 'set', path: [field], value: next }], snapshot.revision) === false) setError(text.failed) } catch { setError(text.failed) }
  }

  return h('div', { className: 'tw-mail' },
    h('p', { className: 'tw-mail-intro' }, writable ? text.intro : text.readOnly),
    warning && h('div', { className: 'tw-mail-warn', role: 'alert' }, warning),
    // 账号一组用保存按钮，权限一组的开关改了就生效，两组分开，看得出哪些要点保存。
    h('div', { className: 'tw-mail-group' }, text.groupAccount),
    !emailInput
      ? h(Row, { title: text.email, desc: text.emailHint },
        h('div', { className: 'tw-mail-email' }, h('div', { className: 'tw-mail-value' }, value.email),
          writable && h(Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { setEmail(value.email); setEditingEmail(true) } }, text.change)))
      : h(Row, { title: text.email, desc: typedBad ? h('span', { className: 'tw-mail-error' }, text.notSchool) : value.email ? text.emailHint : text.emailMissing, stack: true },
        h('div', { className: 'tw-mail-field' },
          h(Input, { type: 'email', value: email, placeholder: text.emailPlaceholder, disabled: busy || !writable, onChange: event => setEmail(event.currentTarget.value) }),
          editingEmail && h(Button, { variant: 'primary', size: 'md', disabled: busy || !typedEmail || typedBad || typedEmail === value.email, onClick: () => run(saveEmail) }, busy ? text.saving : text.save),
          editingEmail && h(Button, { variant: 'outline', size: 'md', disabled: busy, onClick: () => { setEmail(''); setEditingEmail(false) } }, text.cancel))),
    // 密码用 DSH 的只写凭据控件：只显示是否已设置，值不回传，不让浏览器自动填充。
    h('div', { className: 'tw-mail-row tw-mail-stack' },
      credentialState === 'loading' ? h('div', { role: 'status' }, text.checkingPassword)
      : credentialState === 'error' ? h('div', { className: 'tw-mail-field' },
        h('span', { role: 'alert' }, text.passwordUnavailable),
        h(Button, { variant: 'outline', size: 'sm', onClick: readCredential }, text.retry))
      : h(Fragment, null,
        h(SettingsSecretField, { id: 'tw-mail-password', label: text.password, hint: configured ? text.passwordSet : text.passwordUnset,
          text: password, disabled: busy, onEdit: setPassword, configured, stateLabel: configured ? text.stateSet : text.stateUnset }),
        h('div', { className: 'tw-mail-field' },
          error ? h('div', { className: 'tw-mail-error', role: 'alert' }, error) : h('div', { className: 'tw-mail-status', role: 'status' }, notice),
          configured && h(Button, { variant: 'outline', size: 'md', disabled: busy, onClick: clear }, text.clear),
          h(Button, { variant: 'primary', size: 'md', disabled: busy || typedBad || !(password.trim() || (!value.email && typedEmail)), onClick: save }, busy ? text.saving : text.save)))),
    h('div', { className: 'tw-mail-row tw-mail-stack tw-mail-last' },
      h(DisclosureRow, { icon: h(IconQuestionOutlineRegular, { size: 14 }), title: text.guide, open: guideOpen, expandable: true, expandOnRowClick: true, onToggle: toggleGuide },
        h('ol', { className: 'tw-mail-steps tw-mail-sub' }, ...text.steps.map((parts, index) => h('li', { key: index },
          ...parts.map(part => part === MAIL_URL ? h('a', { href: MAIL_URL, target: '_blank', rel: 'noopener noreferrer' }, part) : part)))))),
    h('div', { className: 'tw-mail-group' }, text.groupAccess),
    h(Row, { title: text.read, desc: credentialState === 'unset' ? `${text.readHint}${text.needPassword}` : text.readHint },
      h(Switch, { checked: value.readEnabled === true, label: text.read, disabled: !writable, onChange: next => { void toggle('readEnabled', next) } })),
    h(Row, { title: text.send, desc: credentialState === 'unset' ? `${text.sendHint}${text.needPassword}` : text.sendHint },
      h(Switch, { checked: value.sendEnabled === true, label: text.send, disabled: !writable, onChange: next => { void toggle('sendEnabled', next) } })),
    // 新邮件提醒（dsh-mail 的 notifyEnabled，默认关闭）：只在读信打开时起作用；读信关着且提醒也关着时不让打开。
    // 定时检查同样受 lib/guard.js 管：非学校邮箱或没登录学校账号时不检查。
    h(Row, { title: text.notify, desc: value.readEnabled !== true ? `${text.notifyHint}${text.notifyNeedRead}` : credentialState === 'unset' ? `${text.notifyHint}${text.needPassword}` : text.notifyHint, className: 'tw-mail-last' },
      h(Switch, { checked: value.notifyEnabled === true, label: text.notify, disabled: !writable || (value.readEnabled !== true && value.notifyEnabled !== true), onChange: next => { void toggle('notifyEnabled', next) } })))
}

export function apply(ctx) {
  ensureStyle()
  const form = ctx.configForms.get(NS)
  const credentials = ctx.remote.credentials
  // 与 dsh-mail 的页面同 id；槽位按 priority 升序取第一个，-1 让这一页遮住上游页，菜单位置不变。
  ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'mail-assistant',
    priority: -1,
    order: 25,
    label: () => copy().nav,
    inject: () => ({ form, credentials }),
  }, MailPage))), 'tokenworks-mail-defaults: settings page')
}
