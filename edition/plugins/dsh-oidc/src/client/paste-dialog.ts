// 粘贴登录对话框（无头 Runtime 的 WebUI 入口）。
// Runtime 所在机器上没有浏览器：授权链接要在别的设备上打开，认证结束后浏览器停在回调地址上，
// 用户把地址栏里的完整地址粘回来，这里 POST 给同源的 /oauth/paste。
// 回调地址只留在输入框的 state 里，不打印、不进日志。
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

const h = React.createElement
const border = 'var(--dsw-alias-border-l2, #e5d4cc)'
const button = {
  border: `1px solid ${border}`, borderRadius: 9, padding: '8px 12px', cursor: 'pointer',
  background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'var(--dsw-alias-label-primary, #241a18)',
}
const primary = { ...button, background: 'var(--dsw-alias-state-business-primary, #5157af)', color: 'white', borderColor: 'transparent' }
const secondary = 'var(--dsw-alias-label-secondary, #69717f)'

/** begin 在粘贴模式下返回的形状：redirect 之外多带 loginID 与到期时间。 */
export interface PasteLogin {
  authorizationURL: string
  loginID: string
  expiresAt?: string
}

interface PasteDialogProps {
  authorizationURL: string
  expiresAt?: string
  submit: (callbackURL: string) => Promise<void>
  close: (completed: boolean) => void
}

let translate: (key: string) => string = key => key
let active: ((completed: boolean) => void) | null = null

/** 由 apply() 注入翻译函数：对话框不在任何组件树里，拿不到 t。 */
export function configurePasteDialog(t: (key: string) => string) {
  translate = t
}

async function submitPaste(loginID: string, callbackURL: string) {
  const response = await fetch('/oauth/paste', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginID, callbackURL }),
  })
  let payload: unknown = null
  try { payload = await response.json() } catch { payload = null }
  const accepted = response.ok && typeof payload === 'object' && payload !== null && 'ok' in payload && payload.ok === true
  if (accepted) return payload
  const error = typeof payload === 'object' && payload !== null && 'error' in payload ? payload.error : undefined
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'oidc_paste_failed'
  const message = typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : translate('paste.failed')
  throw Object.assign(new Error(message), { code })
}

function PasteLoginDialog({ authorizationURL, expiresAt, submit, close }: PasteDialogProps) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  const expires = Date.parse(expiresAt ?? '')
  const run = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await submit(value)
      close(true)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : translate('paste.failed'))
      setBusy(false)
    }
  }
  return h('div', { style: { position: 'fixed', inset: 0, zIndex: 12000, display: 'grid', placeItems: 'center', padding: 24, background: 'rgba(28, 24, 23, .32)', backdropFilter: 'blur(4px)', boxSizing: 'border-box' } },
    h('form', {
      role: 'dialog', 'aria-modal': 'true', 'aria-label': translate('paste.title'), onSubmit: run,
      style: { boxSizing: 'border-box', width: 'min(540px, 100%)', maxHeight: 'calc(100vh - 48px)', overflow: 'auto', border: `1px solid ${border}`, borderRadius: 16, padding: 26, background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'var(--dsw-alias-label-primary, #241a18)', boxShadow: '0 24px 80px rgba(42, 28, 24, .22)' },
    },
    h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 650 } }, translate('paste.title')),
    h('p', { style: { margin: '14px 0 0', color: secondary, fontSize: 13, lineHeight: 1.7 } }, translate('paste.description')),
    h('p', { style: { margin: '14px 0 0', fontSize: 13 } },
      h('a', { href: authorizationURL, target: '_blank', rel: 'noopener noreferrer', style: { color: 'var(--dsw-alias-state-business-primary, #5157af)', wordBreak: 'break-all' } }, translate('paste.link'))),
    Number.isFinite(expires) && h('p', { style: { margin: '10px 0 0', color: secondary, fontSize: 12 } }, `${translate('paste.expires')} ${new Date(expires).toLocaleString()}`),
    h('label', { htmlFor: 'dsh-oidc-paste-callback', style: { display: 'block', margin: '16px 0 6px', fontSize: 12, color: secondary } }, translate('paste.input')),
    h('input', {
      id: 'dsh-oidc-paste-callback', ref: input, type: 'text', value, disabled: busy, autoComplete: 'off', spellCheck: false, inputMode: 'url',
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValue(event.currentTarget.value),
      style: { boxSizing: 'border-box', width: '100%', border: `1px solid ${border}`, borderRadius: 9, padding: '9px 11px', font: 'inherit', fontSize: 13, background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'inherit' },
    }),
    error && h('p', { role: 'alert', style: { margin: '10px 0 0', color: 'var(--dsw-alias-state-error-primary, #a82332)', fontSize: 12 } }, error),
    h('div', { style: { marginTop: 18, display: 'flex', gap: 9, flexWrap: 'wrap' } },
      h('button', { type: 'submit', disabled: busy || value.trim() === '', style: primary }, busy ? translate('paste.submitting') : translate('paste.submit')),
      h('button', { type: 'button', disabled: busy, style: button, onClick: () => close(false) }, translate('paste.cancel')))))
}

/**
 * 打开粘贴对话框；任何登录入口（登录遮盖、账户菜单、设置）都走这里，所以全局只留一个。
 * @returns 用户是否提交成功；取消或中止时为 false，由调用方去取消这次登录。
 */
export function openPasteDialog(options: {
  service: { status: (profileID: string) => Promise<unknown> }
  profileID: string
  result: PasteLogin
  signal?: AbortSignal
}): Promise<boolean> {
  if (active) active(false)
  if (typeof document === 'undefined' || options.signal?.aborted) return Promise.resolve(false)
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  let finished = false
  const onAbort = () => finish(false)
  function finish(completed: boolean) {
    if (finished) return
    finished = true
    options.signal?.removeEventListener('abort', onAbort)
    if (active === finish) active = null
    root.unmount()
    container.remove()
    resolve(completed)
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  active = finish
  root.render(h(PasteLoginDialog, {
    authorizationURL: options.result.authorizationURL,
    expiresAt: options.result.expiresAt,
    // 成功后刷新账户状态：所有消费方共用同一份快照。
    submit: async (callbackURL: string) => {
      await submitPaste(options.result.loginID, callbackURL)
      await options.service.status(options.profileID)
    },
    close: finish,
  }))
  return promise
}
