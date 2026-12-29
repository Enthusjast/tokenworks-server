// 学校邮箱地址、专用密码和权限开关。服务器与首次读信默认由 Host 补齐，不覆盖原有选择。
import { copy } from './locale.js'
import type { ReactNode } from 'react'
import { createElement as h, Fragment, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { Button, DisclosureRow, IconQuestionOutlineRegular, Input, SettingsSecretField, Switch } from '@deepseek-ai/dsh-client-ui-primitives'

export const inject = ['slots', 'configForms', 'remote', 'remote.credentials']

import { MAIL_NS as NS, MAIL_URL, PASSWORD_REF, SCHOOL_MAIL } from '../host/school-mail.js'

type Snapshot = {
  status: string
  writable?: boolean
  revision: number
  value?: { email?: string, readEnabled?: boolean, sendEnabled?: boolean, notifyEnabled?: boolean }
}
type Form = {
  getSnapshot(): Snapshot
  subscribe(fn: () => void): () => void
  mutate(ops: { op: 'set', path: string[], value: string | boolean }[], revision: number): Promise<boolean>
}
type Response<T> = Promise<{ ok: true, value: T } | { ok: false, error?: { message?: string, code?: string } }>
type Credentials = {
  describe(keys: string[]): Response<Record<string, { configured: boolean, writable?: boolean }>>
  set(key: string, secret: string): Response<unknown>
  unset(key: string): Response<unknown>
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
  if (typeof document === 'undefined' || document.querySelector('style[data-plugin-css="@eduwork/dsh-mail"]')) return
  const tag = document.createElement('style')
  tag.dataset.pluginCss = '@eduwork/dsh-mail'
  tag.textContent = CSS
  document.head.appendChild(tag)
  return () => tag.remove()
}

async function unwrap<T>(operation: Response<T>) {
  const result = await operation
  if (result?.ok === true) return result.value
  throw new Error(result?.error?.message || result?.error?.code || 'failed')
}

function Row({ title, desc, children, stack = false, className = '' }: { title: string, desc: ReactNode, children?: ReactNode, stack?: boolean, className?: string }) {
  return h('div', { className: `tw-mail-row${stack ? ' tw-mail-stack' : ''} ${className}` },
    h('div', null, h('div', { className: 'tw-mail-title' }, title), desc && h('div', { className: 'tw-mail-desc' }, desc)),
    children)
}

export function MailPage({ form, credentials }: { form: Form, credentials: Credentials }) {
  const text = copy()
  const getSnapshot = form.getSnapshot.bind(form)
  const snapshot = useSyncExternalStore(form.subscribe.bind(form), getSnapshot, getSnapshot)
  const value = snapshot.value ?? {}
  const [credentialState, setCredentialState] = useState('loading')
  const [canWritePassword, setCanWritePassword] = useState(false)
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
      setCanWritePassword(rows[PASSWORD_REF].writable === true)
      setCredentialState(rows[PASSWORD_REF].configured ? 'set' : 'unset')
    } catch {
      setCredentialState('error')
    }
  }, [credentials])
  useEffect(() => { void readCredential() }, [readCredential])
  useEffect(() => { if (credentialState === 'unset') setGuideOpen(true) }, [credentialState])
  // DisclosureRow 是 memo 组件，回调要稳定。
  const toggleGuide = useCallback(() => setGuideOpen(open => !open), [])

  if (snapshot.status !== 'ready') return h('div', { className: 'tw-mail' }, h('p', { className: 'tw-mail-intro' }, snapshot.status === 'unavailable' ? text.unavailable : ''))
  const writable = snapshot.writable === true
  const typedEmail = email.trim().toLowerCase()
  const typedBad = typedEmail !== '' && !SCHOOL_MAIL.test(typedEmail)
  const savedEmail = String(value.email ?? '').trim().toLowerCase()
  const warning = !savedEmail ? text.noEmail : SCHOOL_MAIL.test(savedEmail) ? '' : text.wrongEmail

  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('')
    try { await work(); setNotice(text.saved) } catch (caught) { setError(caught instanceof Error && caught.message === text.notSchool ? text.notSchool : text.failed) } finally { setBusy(false) }
  }
  const emailInput = !value.email || editingEmail
  const saveEmail = async () => {
    if (!writable || !emailInput || !typedEmail || typedEmail === value.email) return
    if (!SCHOOL_MAIL.test(typedEmail)) throw new Error(text.notSchool)
    if (await form.mutate([{ op: 'set', path: ['email'], value: typedEmail }], snapshot.revision) === false) throw new Error(text.failed)
    setEmail(''); setEditingEmail(false)
  }
  const save = () => run(async () => {
    await saveEmail()
    if (password.trim() && canWritePassword) {
      // 专用密码显示时每 4 位一组，粘贴进来可能带空格。
      await unwrap(credentials.set(PASSWORD_REF, password.replace(/\s+/g, '')))
      setPassword('')
      setCredentialState('set')
    }
  })
  const clear = () => run(async () => { await unwrap(credentials.unset(PASSWORD_REF)); setCredentialState('unset') })
  // 开关不走 run()：不改 busy，不显示「已保存」，按钮不会跟着闪。
  const toggle = async (field: string, next: boolean) => {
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
          writable && h(Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => { setEmail(value.email ?? ''); setEditingEmail(true) } }, text.change)))
      : h(Row, { title: text.email, desc: typedBad ? h('span', { className: 'tw-mail-error' }, text.notSchool) : value.email ? text.emailHint : text.emailMissing, stack: true },
        h('div', { className: 'tw-mail-field' },
          h(Input, { type: 'email', value: email, placeholder: text.emailPlaceholder, disabled: busy || !writable, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setEmail(event.currentTarget.value) }),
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
          text: password, disabled: busy || !canWritePassword, onEdit: setPassword, configured, stateLabel: configured ? text.stateSet : text.stateUnset }),
        h('div', { className: 'tw-mail-field' },
          error ? h('div', { className: 'tw-mail-error', role: 'alert' }, error) : h('div', { className: 'tw-mail-status', role: 'status' }, notice),
          configured && h(Button, { variant: 'outline', size: 'md', disabled: busy || !canWritePassword, onClick: clear }, text.clear),
          h(Button, { variant: 'primary', size: 'md', disabled: busy || typedBad || (!canWritePassword && !!password.trim()) || !(password.trim() || (!value.email && typedEmail)), onClick: save }, busy ? text.saving : text.save)))),
    h('div', { className: 'tw-mail-row tw-mail-stack tw-mail-last' },
      h(DisclosureRow, { icon: h(IconQuestionOutlineRegular, { size: 14 }), title: text.guide, open: guideOpen, expandable: true, expandOnRowClick: true, onToggle: toggleGuide },
        h('ol', { className: 'tw-mail-steps tw-mail-sub' }, ...text.steps.map((parts, index) => h('li', { key: index },
          ...parts.map(part => part === MAIL_URL ? h('a', { href: MAIL_URL, target: '_blank', rel: 'noopener noreferrer' }, part) : part)))))),
    h('div', { className: 'tw-mail-group' }, text.groupAccess),
    h(Row, { title: text.read, desc: credentialState === 'unset' ? `${text.readHint}${text.needPassword}` : text.readHint },
      h(Switch, { checked: value.readEnabled === true, label: text.read, disabled: !writable, onChange: (next: boolean) => { void toggle('readEnabled', next) } })),
    h(Row, { title: text.send, desc: credentialState === 'unset' ? `${text.sendHint}${text.needPassword}` : text.sendHint },
      h(Switch, { checked: value.sendEnabled === true, label: text.send, disabled: !writable, onChange: (next: boolean) => { void toggle('sendEnabled', next) } })),
    // 新邮件提醒（dsh-mail 的 notifyEnabled，默认关闭）：只在读信打开时起作用；读信关着且提醒也关着时不让打开。
    // 定时检查同样受 school-policy.js 管：非学校邮箱或没登录学校账号时不检查。
    h(Row, { title: text.notify, desc: value.readEnabled !== true ? `${text.notifyHint}${text.notifyNeedRead}` : credentialState === 'unset' ? `${text.notifyHint}${text.needPassword}` : text.notifyHint, className: 'tw-mail-last' },
      h(Switch, { checked: value.notifyEnabled === true, label: text.notify, disabled: !writable || (value.readEnabled !== true && value.notifyEnabled !== true), onChange: (next: boolean) => { void toggle('notifyEnabled', next) } })))
}

export function apply(ctx: any) {
  ctx.effect(ensureStyle, 'dsh-mail-assistant: settings styles')
  const form = ctx.configForms.get(NS)
  const credentials = ctx.remote.credentials
  ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'mail-assistant',
    order: 25,
    label: () => copy().nav,
    inject: () => ({ form, credentials }),
  }, MailPage))), 'dsh-mail-assistant: settings page')
}
