// 词元工坊登录页（浏览器端）。
//
// 未登录（启动时、退出登录后）用不透明整页盖住应用，只留登录入口，版式参考 Claude Desktop 的
// 机构登录页。登录本身仍由 dsh-oidc 完成：这里只调用它挂载的 remote.oidcAccounts
// （configuration / status / begin / loginStatus / cancelLogin），不接触令牌。
// 由 tools/build/build-client-bundles.mjs 打包成 lib/client.js（DSH 客户端模块格式，产物入库）；改了这里要重建并提交产物。
import React, { useEffect, useRef, useState } from 'react'
import type { ComponentType, CSSProperties, ReactNode } from 'react'
// 学校常量在 edition/shared/campus.mjs，打包时内联进 lib/client.js。
import { CAMPUS_CHECK_URL, IWAN_URL, LLM_PLATFORM_URL, PROFILE_ID } from '../../../shared/campus.mjs'
// 本插件远程服务 tokenworksAccount 的挂载描述：格式只在 lib/account-schemas.js 定义一份，与宿主端共用；zod 由打包打进产物。
import accountRemote from '../lib/typert.remote-client.js'
// 词元工坊产品标识（由 tools/build/build-app-icons.py 生成，勿手改），打包时以 data URL 内联；校徽只用于机构身份。
import PRODUCT_MARK from './product-mark.png'

// 宿主 ModuleLoader 交给模块的 require。下面几处按需取（基础组件、react-dom）：保持只在用到时才取，
// 取不到时不影响模块加载。
declare const require: (id: string) => any

const h = React.createElement
// 除用户姓名外，所有文案随界面语言切换；机构与平台名称用规范的中英文名。
// 平台链接不带结尾斜杠（与手写时期相同）。
const PLATFORM_URL = LLM_PLATFORM_URL.replace(/\/$/, '')
// 登录按钮跟随当前皮肤的主按钮色（与 DSH Button primary 相同）。
const BLUE = 'var(--dsw-alias-button-primary-fill)'
// 跟随 DSH 当前界面语言（<html lang>），每次读取；取不到时回退到浏览器语言。
const uiZh = () => String((typeof document !== 'undefined' && document.documentElement.lang) || (typeof navigator !== 'undefined' ? navigator.language : 'zh')).toLowerCase().startsWith('zh')
const TEXT = {
  zh: {
    title: '欢迎使用词元工坊',
    description: '让每一位科大人，都拥有自己的 AI 工坊。',
    login: '登录中国科大统一身份认证', organization: '中国科学技术大学', nic: '网络信息中心', platform: '大模型公共服务平台',
    connecting: '正在打开浏览器…',
    preparing: '正在准备学校登录…',
    serviceUnavailable: '学校登录服务未就绪，请检查网络后完全退出并重新打开词元工坊。',
    updateInstalling: (version: string) => `正在安装更新${version ? ` ${version}` : ''}`,
    updateInstallingDetail: '需要一两分钟，请不要退出词元工坊，也不要关机。完成后会自动重新打开；如果没有，请手动打开。',
    waiting: '请在浏览器中完成登录…', cancel: '取消', retry: '重试',
    timeInvalid: '登录凭据的时间校验未通过，可能是电脑时间不准确或凭据已过期。请在系统设置中开启自动设置日期和时间并同步，然后重新登录。若仍失败，请联系管理员。',
    failed: '登录没有完成，请重试。', unavailable: '暂时无法连接学校服务，请稍后重试。',
    manual: '浏览器没有自动打开。请复制登录链接，粘贴到浏览器地址栏打开；登录完成后这里会自动继续。',
    copyLink: '复制登录链接', copied: '已复制', copyFailed: '复制失败，请手动选中上面的链接复制',
    pasteTitle: '粘贴回调地址', pasteDescription: '在浏览器中打开下面的授权链接并完成登录，然后把浏览器地址栏里最终停留的完整地址粘贴到下面。',
    pasteLink: '授权链接', pasteExpires: '本次登录有效期至', pasteInput: '回调地址', pasteSubmit: '提交', pasteSubmitting: '正在提交…', pasteCancel: '取消', pasteFailed: '提交失败，请核对地址后重试。',
    browserUnavailable: '无法打开浏览器登录。请检查默认浏览器设置，或看看安全软件是否拦截，然后重试。',
    campus: '校园网', offCampus: '非校园网', checking: '网络检测中', vpnHint: '请连接 iWAN 校园网隧道',
    'llm-enrollment': '正在开通大模型平台账号，请稍候', 'llm-key-unusable': '大模型平台 API Key 已停用，请到平台处理',
    'not-admitted': '词元工坊只对在校师生开放',
    'llm-enrollment-stuck': '平台账号开通超时，点此登录平台',
    'llm-enrollment-banner': '正在为你开通大模型公共服务平台账号，通常几分钟内自动完成，完成后即可使用模型。超过半小时仍未完成，请用同一个统一身份认证账号登录 llm.ustc.edu.cn 一次。',
    'llm-enrollment-stuck-banner': '大模型公共服务平台账号开通超出预期时间。请点此用同一个统一身份认证账号登录 llm.ustc.edu.cn 一次，之后会自动恢复；仍不行请在帮助中反馈问题，并附上诊断摘要。',
    'llm-key-unusable-banner': '你在大模型公共服务平台的 API Key 已停用，暂时无法使用模型。点此前往 llm.ustc.edu.cn 处理，完成后会自动恢复。',
    'not-admitted-banner': '词元工坊只对在校师生开放，你的账号暂不在开放范围内，无法使用模型服务。',
    // 已登录但模型列表是空的其余几种情况：都要说明原因和下一步，否则用户只看到「暂无可用模型」。
    'llm-key-pending': '正在创建大模型平台 API Key，请稍候', 'llm-no-models': '平台账号暂无可用模型，点此查看',
    'config-unavailable': '学校模型配置暂时取不到，正在重试', 'config-rejected': '模型配置无法使用，请更新词元工坊',
    'llm-key-pending-banner': '正在为你创建大模型公共服务平台的 API Key，完成后模型会自动出现，不用重新登录。超过十分钟仍未完成，请在帮助中反馈问题，并附上诊断摘要。',
    'llm-no-models-banner': '你在大模型公共服务平台的 API Key 目前没有可用模型的授权，所以模型列表是空的。请点此登录 llm.ustc.edu.cn 查看账号状态，或联系网络信息中心；授权恢复后会自动生效。',
    'config-unavailable-banner': '学校模型配置暂时取不到，所以模型列表是空的。正在自动重试，取到后模型会自动出现；请确认网络正常（校外需连接 iWAN）。持续出现请在帮助中反馈问题，并附上诊断摘要。',
    'config-rejected-banner': '学校下发的模型配置在这个版本上无法使用，所以模型列表是空的。请更新词元工坊到最新版本；已是最新版仍出现，请在帮助中反馈问题，并附上诊断摘要。',
    reportTitle: '错误上报',
    reportDescription: '应用崩溃、启动或更新失败、模型请求超时等情况下，把错误类型、原因码、版本和系统信息发送到学校服务器，帮助我们改进。附带一个随机生成的安装编号，登录后与你的账号关联。不包含对话、文件和路径。',
    reportFailed: '设置未保存，请重试。',
    switchTitle: '这台电脑上有其他账号的使用记录',
    switchBody: '词元工坊的数据保存在本机，不按登录账号分开。此前由另一个统一身份认证账号使用，对话记录、本地记忆和设置都还在，继续使用就能看到这些内容。',
    switchCleared: '原账号的微信绑定和邮箱授权码已自动清除。',
    switchAdvice: '多人共用一台电脑时，建议各自使用独立的系统账户登录电脑。',
    switchContinue: '继续使用', switchSignOut: '退出登录', switchFailed: '没有保存，请重试。',
    personal: '使用个人模型', personalBody: '不登录学校，改用你自己的模型服务，例如 DeepSeek、通义、Kimi 或本机运行的模型。下一步在「设置 → 模型」里填写 API Key 和接口地址。',
    personalNotice: '对话会直接发给你选择的服务商，请自行判断内容是否适合发出。学校模型、额度查询和图像、视频生成在这种方式下不可用。之后随时可以在左下角账户菜单里登录统一身份认证，登录后默认模型换回学校模型，你添加的模型和会话都会保留。',
    personalContinue: '继续', personalBack: '返回', personalFailed: '设置没有保存，请重试。',
    personalAccount: '个人模型', personalHint: '未登录学校', personalSignIn: '登录统一身份认证',
    personalNoModel: '还没有可用的模型：添加你自己的模型服务后就能开始对话。', personalAddModel: '添加模型',
    personalAdopted: (model: string) => `已把 ${model} 设为默认模型，可以开始对话了。`, personalClose: '关闭',
  },
  en: {
    title: 'Welcome to TokenWorks',
    description: 'Your own AI workshop, for everyone at USTC.',
    login: 'Sign in with USTC Unified Identity', organization: 'USTC', nic: 'Network Information Center', platform: 'USTC LLM Platform',
    connecting: 'Opening browser…',
    preparing: 'Preparing school sign-in…',
    serviceUnavailable: 'School sign-in is unavailable. Check your network, then fully quit and reopen TokenWorks.',
    updateInstalling: (version: string) => `Installing update${version ? ` ${version}` : ''}`,
    updateInstallingDetail: 'This takes a minute or two. Please do not quit TokenWorks or shut down. It reopens when done; if it does not, open it yourself.',
    waiting: 'Complete sign-in in your browser…', cancel: 'Cancel', retry: 'Retry',
    timeInvalid: 'The sign-in token failed its time check. Your computer clock may be inaccurate, or the token may have expired. Enable automatic date and time in system settings, synchronize your clock, then sign in again. If this continues, contact your administrator.',
    failed: 'Sign-in did not complete. Please try again.', unavailable: 'Campus service is unavailable. Please try again later.',
    manual: 'Your browser did not open. Copy the sign-in link and paste it into your browser\'s address bar; TokenWorks continues automatically once you sign in.',
    copyLink: 'Copy sign-in link', copied: 'Copied', copyFailed: 'Copy failed. Select the link above and copy it manually.',
    pasteTitle: 'Paste the callback URL', pasteDescription: 'Open the sign-in link below and finish signing in, then paste the full address your browser finally lands on.',
    pasteLink: 'Sign-in link', pasteExpires: 'This sign-in expires at', pasteInput: 'Callback URL', pasteSubmit: 'Submit', pasteSubmitting: 'Submitting…', pasteCancel: 'Cancel', pasteFailed: 'Submission failed. Check the address and try again.',
    browserUnavailable: 'The browser for sign-in could not be opened. Check your default browser or whether security software blocked it, then try again.',
    campus: 'Campus network', offCampus: 'Off campus', checking: 'Checking network', vpnHint: 'Connect the iWAN campus tunnel',
    'llm-enrollment': 'Setting up your LLM platform account…', 'llm-key-unusable': 'LLM platform API key disabled; fix it there',
    'not-admitted': 'TokenWorks is open to current USTC students and staff only',
    'llm-enrollment-stuck': 'Account setup is taking too long; sign in to the platform',
    'llm-enrollment-banner': 'Setting up your USTC LLM Platform account. This usually finishes automatically within a few minutes; models become available once it is done. If it takes more than half an hour, sign in to llm.ustc.edu.cn once with the same USTC identity.',
    'llm-enrollment-stuck-banner': 'Setting up your USTC LLM Platform account is taking longer than expected. Click to sign in to llm.ustc.edu.cn once with the same USTC identity; TokenWorks recovers automatically afterwards. If it still fails, report it from Help with the diagnostics summary.',
    'llm-key-unusable-banner': 'Your API key on the USTC LLM Platform is disabled, so models are unavailable. Click to fix it at llm.ustc.edu.cn; TokenWorks recovers automatically afterwards.',
    'not-admitted-banner': 'TokenWorks is open to current USTC students and staff only. Your account is not eligible, so model service is unavailable.',
    'llm-key-pending': 'Creating your LLM platform API key…', 'llm-no-models': 'No models authorized on the platform; click to check',
    'config-unavailable': 'School model configuration unavailable; retrying', 'config-rejected': 'Model configuration unusable; update TokenWorks',
    'llm-key-pending-banner': 'Creating your API key on the USTC LLM Platform. Models appear automatically once it is done; no need to sign in again. If it takes more than ten minutes, report it from Help with the diagnostics summary.',
    'llm-no-models-banner': 'Your API key on the USTC LLM Platform is not authorized for any model yet, so the model list is empty. Click to sign in to llm.ustc.edu.cn and check your account, or contact the Network Information Center; TokenWorks recovers automatically afterwards.',
    'config-unavailable-banner': 'The school model configuration cannot be fetched right now, so the model list is empty. TokenWorks is retrying and models appear automatically once it succeeds; check your network (connect iWAN when off campus). If this continues, report it from Help with the diagnostics summary.',
    'config-rejected-banner': 'This version cannot use the model configuration delivered by the school, so the model list is empty. Update TokenWorks to the latest version; if you are already up to date, report it from Help with the diagnostics summary.',
    reportTitle: 'Error reports',
    reportDescription: 'When the app crashes, fails to start or update, or a model request times out, send the error type, reason code, version and system information to the USTC server to help us improve. A randomly generated install ID is attached and, when you are signed in, linked to your account. Never includes conversations, files or paths.',
    reportFailed: 'The setting was not saved. Please try again.',
    switchTitle: 'This computer has another account\'s history',
    switchBody: 'TokenWorks keeps its data on this computer and does not separate it by sign-in. A different USTC account used it before: its conversations, local memory and settings are still here, and you will see them if you continue.',
    switchCleared: 'The previous account\'s WeChat link and mailbox app password were removed automatically.',
    switchAdvice: 'When several people share a computer, each should sign in to the computer with their own system account.',
    switchContinue: 'Continue', switchSignOut: 'Sign out', switchFailed: 'Not saved. Please try again.',
    personal: 'Use your own model', personalBody: 'Skip USTC sign-in and use your own model service, such as DeepSeek, Qwen, Kimi or a model running on this computer. Next, enter its API key and endpoint in Settings → Models.',
    personalNotice: 'Conversations go straight to the provider you choose, so decide for yourself what is fine to send. USTC models, quota and image or video generation are unavailable this way. You can sign in with USTC Unified Identity from the account menu at any time; the default then switches back to a school model, and your own models and conversations are kept.',
    personalContinue: 'Continue', personalBack: 'Back', personalFailed: 'The setting was not saved. Please try again.',
    personalAccount: 'Your own model', personalHint: 'Not signed in to USTC', personalSignIn: 'Sign in with USTC Unified Identity',
    personalNoModel: 'No model yet: add your own model service to start chatting.', personalAddModel: 'Add a model',
    personalAdopted: (model: string) => `${model} is now the default model. You can start chatting.`, personalClose: 'Close',
  },
}
type Copy = typeof TEXT.zh
/** 原因提示（issue）的文案键：侧栏一行和底部通栏（`<issue>-banner`）各一条。 */
type IssueKey = keyof Copy & string
// 与手写时期相同：按中文文案取值的真假判断（不是 hasOwn）。
const hasText = (key: string): key is IssueKey => Boolean((TEXT.zh as Record<string, unknown>)[key])
const text: Copy = new Proxy({} as Copy, { get: (_, key) => TEXT[uiZh() ? 'zh' : 'en'][key as keyof Copy] })
// 界面语言切换时重新渲染。
function useUiLanguage() {
  const [, bump] = useState(0)
  useEffect(() => {
    const observer = new MutationObserver(() => bump(value => value + 1))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => observer.disconnect()
  }, [])
}

// ---- 远程接口（宿主端经 ctx.remote 挂出来的服务）----

/** 远程调用的结果：成功时 value 是返回值，失败时 error 带原因码。 */
type RemoteResult<T> = { ok?: boolean, value?: T, error?: { code?: string, message?: string } } | null | undefined
type Call<T> = Promise<RemoteResult<T>>
type CodedError = Error & { code?: string }

/** dsh-oidc 的 remote.oidcAccounts（只用到这几个方法）。 */
interface OidcAccounts {
  configuration(): Call<{ profiles: { id: string, brand?: { primaryColor?: string } }[] }>
  status(profile: string): Call<{ state?: string | null, userName?: unknown } | null>
  begin(profile: string): Call<{ mode: string, loginID: string, expiresAt: string, browserOpened?: boolean, authorizationURL?: unknown }>
  loginStatus(loginID: string): Call<{ state: string, errorCode?: string }>
  cancelLogin(loginID: string): Promise<unknown>
  logout(profile: string): unknown
}
/** 个人模型状态（tokenworksAccount 的 PersonalModels）。 */
interface PersonalValue { available: boolean, active: boolean, model?: string | null }
/** 本插件的远程服务 tokenworksAccount（格式在 lib/account-schemas.js）。 */
interface AccountService {
  reportingStatus(): Call<{ available: boolean, enabled: boolean }>
  setReporting(enabled: boolean): Call<{ available: boolean, enabled: boolean }>
  personalStatus(): Call<PersonalValue>
  setPersonal(active: boolean): Call<PersonalValue>
  accountSwitchStatus(): Call<{ switched: boolean }>
  dismissAccountSwitch(): Call<{ switched: boolean }>
}
/** 组织公告（bootstrap 的 banner）。 */
interface Banner { text: string, url?: string | null, background?: string | null, color?: string | null, issue?: string }
/** tokenworks-models 的 remote.tokenworksModels：这里只读 list() 里的 issue、ready 和 banner。 */
interface ModelsService { list(): Call<{ ready?: boolean, issue?: unknown, banner?: { text?: unknown } & Partial<Banner> } | null> }

async function unwrap<T>(operation: Call<T> | RemoteResult<T>): Promise<T> {
  const result = await operation
  if (result?.ok === true) return result.value as T
  throw Object.assign(new Error(result?.error?.message || result?.error?.code || text.unavailable), { code: result?.error?.code })
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function Globe() {
  return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true },
    h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z' }))
}

// 退出登录时立即显示登录页，吊销令牌等在后台完成；完成前忽略轮询读到的旧"已连接"状态。
const SIGNED_OUT = 'tokenworks:signed-out'
// 登录刚完成时发出，watchIssues 据此提前重读（换账号提示）。
const SIGNED_IN = 'tokenworks:signed-in'
let signingOut: Promise<unknown> | null = null
function signOut(accounts: OidcAccounts) {
  signingOut = Promise.resolve(accounts.logout(PROFILE_ID)).catch(() => {}).finally(() => { signingOut = null })
  window.dispatchEvent(new Event(SIGNED_OUT))
}

// 安装更新前外壳会先停掉 Host，学校登录服务随之不可用，登录页整页盖上来。这段时间（Mac 上要一两分钟）
// 页面应当说明正在安装更新，而不是报登录服务未就绪：用户以为出错而强制退出，更新就装不上。
interface UpdatePresentation { phase?: string, version?: unknown }
interface DesktopUpdates { subscribe?(listener: (presentation: UpdatePresentation) => void): unknown, status?(): unknown }
function useInstallingUpdate() {
  const [installing, setInstalling] = useState<{ version: string } | null>(null)
  useEffect(() => {
    const carrier = (globalThis as { dshDesktop?: { protocolVersion?: number, updates?: DesktopUpdates } }).dshDesktop
    const updates = carrier?.protocolVersion === 1 ? carrier.updates : undefined
    if (typeof updates?.subscribe !== 'function') return undefined
    let alive = true
    const accept = (presentation: UpdatePresentation | null | undefined) => { if (alive) setInstalling(presentation?.phase === 'installing' ? { version: typeof presentation.version === 'string' ? presentation.version : '' } : null) }
    let unsubscribe: unknown
    try { unsubscribe = updates.subscribe(accept) } catch { return undefined }
    Promise.resolve().then(() => updates.status?.()).then(value => { if (value) accept(value as UpdatePresentation) }, () => {})
    return () => { alive = false; if (typeof unsubscribe === 'function') unsubscribe() }
  }, [])
  return installing
}

/** 粘贴模式（无头 Runtime）下 begin 返回的登录：授权链接、登录编号与到期时间。 */
interface PasteLogin { loginID: string, authorizationURL: string, expiresAt: string }

/**
 * 把回调地址交给 Host 的粘贴入口（dsh-oidc 的 PasteWebOidcBackend 注册的同源 POST /oauth/paste，
 * 与 `tokenworks login` 粘回终端后走的是同一个 completeLogin）。只带登录编号和回调地址；失败时抛出带 code 的错误。
 */
async function submitPaste(loginID: string, callbackURL: string): Promise<void> {
  let response: Response
  try {
    response = await fetch('/oauth/paste', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginID, callbackURL }),
    })
  } catch { throw Object.assign(new Error(text.pasteFailed), { code: 'oidc_paste_unreachable' }) }
  let payload: unknown = null
  try { payload = await response.json() } catch { payload = null }
  const record = payload !== null && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  if (response.ok && record.ok === true) return
  const error = record.error !== null && typeof record.error === 'object' ? record.error as Record<string, unknown> : {}
  throw Object.assign(new Error(typeof error.message === 'string' ? error.message : text.pasteFailed), { code: typeof error.code === 'string' ? error.code : 'oidc_paste_failed' })
}

/** 粘贴登录对话框：显示可点击的授权链接，接收用户粘回的回调地址。自己的状态自己管，不占登录页的 hook 序号。 */
function PasteDialog({ login, submit, close }: { login: PasteLogin, submit: (callbackURL: string) => Promise<void>, close: (completed: boolean) => void }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  const expires = Date.parse(login.expiresAt)
  const run = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await submit(value)
      close(true)
    } catch (cause) {
      setError((cause as CodedError)?.code ? (cause as Error).message : text.pasteFailed)
      setBusy(false)
    }
  }
  const secondary = 'var(--dsw-alias-label-secondary)'
  const plain = { minHeight: 40, padding: '8px 16px', borderRadius: 10, border: '1px solid var(--dsw-alias-border-l2)', cursor: 'pointer', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', fontSize: 14 }
  return h('div', {
    'data-tokenworks-paste': '',
    style: { position: 'fixed', inset: 0, zIndex: 2147483001, display: 'grid', placeItems: 'center', padding: 24, background: 'rgba(28, 24, 23, .32)', backdropFilter: 'blur(4px)', boxSizing: 'border-box' },
  }, h('form', {
    role: 'dialog', 'aria-modal': 'true', 'aria-label': text.pasteTitle, onSubmit: run,
    style: { boxSizing: 'border-box', width: 'min(540px, 100%)', maxHeight: 'calc(100vh - 48px)', overflow: 'auto', textAlign: 'left', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 16, padding: 26, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', boxShadow: '0 24px 80px rgba(42, 28, 24, .22)' },
  },
  h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 650 } }, text.pasteTitle),
  h('p', { style: { margin: '14px 0 0', color: secondary, fontSize: 13, lineHeight: 1.7 } }, text.pasteDescription),
  h('p', { style: { margin: '16px 0 0', fontSize: 12, color: secondary } }, text.pasteLink),
  h('p', { style: { margin: '6px 0 0', fontSize: 13 } },
    h('a', { href: login.authorizationURL, target: '_blank', rel: 'noopener noreferrer', 'data-tokenworks-paste-link': '', style: { color: 'var(--dsw-alias-state-business-primary)', wordBreak: 'break-all' } }, login.authorizationURL)),
  Number.isFinite(expires) && h('p', { style: { margin: '10px 0 0', color: secondary, fontSize: 12 } }, `${text.pasteExpires} ${new Date(expires).toLocaleString()}`),
  h('label', { htmlFor: 'tokenworks-paste-callback', style: { display: 'block', margin: '16px 0 6px', fontSize: 12, color: secondary } }, text.pasteInput),
  h('input', {
    id: 'tokenworks-paste-callback', ref: input, type: 'text', value, disabled: busy, autoComplete: 'off', spellCheck: false, inputMode: 'url',
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValue(event.currentTarget.value),
    style: { boxSizing: 'border-box', width: '100%', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 9, padding: '9px 11px', font: 'inherit', fontSize: 13, background: 'var(--dsw-alias-bg-base)', color: 'inherit' },
  }),
  error && h('p', { role: 'alert', style: { margin: '10px 0 0', color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error),
  h('div', { style: { marginTop: 18, display: 'flex', gap: 9, flexWrap: 'wrap' } },
    h('button', { type: 'submit', disabled: busy || value.trim() === '', style: { ...plain, border: 'none', cursor: busy || value.trim() === '' ? 'default' : 'pointer', opacity: busy || value.trim() === '' ? 0.6 : 1, background: 'var(--dsw-alias-button-primary-fill)', color: 'var(--dsw-alias-label-primary-foreground)', fontWeight: 600 } }, busy ? text.pasteSubmitting : text.pasteSubmit),
    h('button', { type: 'button', disabled: busy, onClick: () => close(false), style: plain }, text.pasteCancel))))
}

interface SignInGateProps {
  accounts: OidcAccounts
  onPrepared?: () => void
  subscribeReset?: (callback: () => void) => (() => void) | undefined
  personal?: PersonalState | null
}
export function SignInGate({ accounts, onPrepared, subscribeReset, personal = null }: SignInGateProps) {
  useUiLanguage()
  const [profile, setProfile] = useState<{ id: string, brand?: { primaryColor?: string } } | null>(null)
  const [state, setState] = useState<string | null>(null)
  const [phase, setPhase] = useState('idle') // idle | opening | waiting
  const [error, setError] = useState('')
  // 旧底座打不开系统浏览器时交回登录链接，由用户复制；新底座由原生层处理，不会走到这里。
  const [manualURL, setManualURL] = useState('')
  const [copy, setCopy] = useState('')
  const login = useRef<AbortController | null>(null)
  // 登录页检查按 useState 的调用顺序取状态：installing 第 7 个，个人模型的三个排在它后面。
  const installing = useInstallingUpdate()
  // 没有个人模型状态（旧调用方、测试）时按不可用算。
  const personalState = useIssue(personal) ?? (personal ? undefined : PERSONAL_UNAVAILABLE)
  const [personalStep, setPersonalStep] = useState('idle') // idle | confirm | saving
  const [personalError, setPersonalError] = useState('')
  // 粘贴登录（无头 Runtime）：begin 返回 redirect + loginID 时弹窗。放在最后，测试按调用顺序取前面的状态。
  const [paste, setPaste] = useState<PasteLogin | null>(null)
  const pasteDone = useRef<((completed: boolean) => void) | null>(null)
  const finishPaste = (completed: boolean) => {
    setPaste(null)
    const done = pasteDone.current
    pasteDone.current = null
    done?.(completed)
  }

  useEffect(() => {
    let alive = true, generation = 0
    // 状态查询是本地调用；未登录时勤查，已登录时慢查以发现"退出登录"。
    const poll = async (current: number) => {
      let configured: { id: string } | null = null
      const active = () => alive && current === generation
      while (active()) {
        let next: string | null = null
        try {
          if (configured === null) {
            const configuration = await unwrap(accounts.configuration())
            if (!active()) return
            configured = configuration.profiles.find(candidate => candidate.id === PROFILE_ID) ?? null
            setProfile(configured)
            if (configured === null) throw new Error(text.serviceUnavailable)
          }
          next = (await unwrap(accounts.status(PROFILE_ID)))?.state ?? null
          if (active()) setError(value => value === text.serviceUnavailable ? '' : value)
        } catch { if (active()) setError(text.serviceUnavailable) }
        if (!active()) return
        if (!(signingOut && next === 'connected')) setState(next)
        await sleep(next === 'connected' ? 4000 : 1500)
      }
    }
    const reset = () => {
      generation++;login.current?.abort();finishPaste(false);setProfile(null);setState(null);setPhase('idle');setError('')
      void poll(generation)
    }
    const unsubscribe = subscribeReset?.(reset)
    void poll(generation)
    const onSignedOut = () => setState('signed_out')
    window.addEventListener(SIGNED_OUT, onSignedOut)
    return () => { alive = false;unsubscribe?.();login.current?.abort();pasteDone.current?.(false);window.removeEventListener(SIGNED_OUT,onSignedOut) }
  }, [accounts, subscribeReset])

  // A successful public account read must reach a committed render before
  // the desktop marks its signed configuration trial as healthy.
  useEffect(() => {
    if (profile !== null && state !== null) onPrepared?.()
  }, [profile, state, onPrepared])

  if (profile !== null && state === 'connected') return null
  // 选了个人模型就不拦。状态还没读到时照常拦着（学校服务没响应时也不能露出没有模型的工作界面），
  // 只是上次用的是个人模型时先用空白页遮住，读到后直接撤下，不闪出登录内容。
  if (personalState?.active) return null
  if (personalState === undefined && personalHint()) {
    return h('div', { 'aria-hidden': true, 'data-tokenworks-personal-pending': '', style: { position: 'fixed', inset: 0, zIndex: 2147483000, background: 'var(--dsw-alias-bg-base)' } },
      h('div', { style: DRAG_REGION }))
  }

  const brand = profile?.brand ?? {}
  const begin = async () => {
    login.current?.abort()
    const controller = new AbortController()
    login.current = controller
    setError(''); setManualURL(''); setCopy(''); setPhase('opening')
    let loginID: string | null = null
    try {
      const started = await unwrap(accounts.begin(PROFILE_ID))
      if (started.mode === 'completed') return
      if (started.mode === 'redirect' && typeof started.loginID === 'string' && typeof started.authorizationURL === 'string') {
        // 无头 Runtime（粘贴模式）：浏览器不一定在这台机器上，弹窗里给授权链接，用户把回调地址粘回来。
        loginID = started.loginID
        if (controller.signal.aborted || login.current !== controller) return
        setPhase('waiting')
        const { promise, resolve } = Promise.withResolvers<boolean>()
        pasteDone.current = resolve
        setPaste({ loginID: started.loginID, authorizationURL: started.authorizationURL as string, expiresAt: started.expiresAt })
        const completed = await promise
        if (controller.signal.aborted || login.current !== controller) return
        if (!completed) return
        loginID = null
        setState('connected')
        window.dispatchEvent(new Event(SIGNED_IN))
        return
      }
      if (started.mode !== 'external') throw new Error(text.failed)
      loginID = started.loginID
      if (controller.signal.aborted || login.current !== controller) return
      if (started.browserOpened === false && typeof started.authorizationURL === 'string') setManualURL(started.authorizationURL)
      setPhase('waiting')
      const deadline = Math.min(Date.parse(started.expiresAt), Date.now() + 600_000)
      while (!controller.signal.aborted && Date.now() < deadline) {
        const next = await unwrap(accounts.loginStatus(loginID))
        if (controller.signal.aborted || login.current !== controller) return
        if (next.state === 'completed') { loginID = null; setState('connected'); window.dispatchEvent(new Event(SIGNED_IN)); return }
        if (next.state === 'cancelled') { loginID = null; return }
        if (next.state === 'failed' || next.state === 'expired') { loginID = null; throw new Error(next.errorCode === 'oidc_id_token_time_invalid' ? text.timeInvalid : text.failed) }
        await sleep(1000)
      }
    } catch (cause) {
      const failure = cause as CodedError | undefined
      if (!controller.signal.aborted) setError(failure?.code === 'oidc_browser_unavailable' ? text.browserUnavailable : failure?.message || text.failed)
    } finally {
      if (loginID !== null) accounts.cancelLogin(loginID).catch(() => {})
      if (login.current === controller) { login.current = null; setPhase('idle'); setManualURL('') }
    }
  }
  const cancel = () => { login.current?.abort(); finishPaste(false) }
  const usePersonal = () => {
    if (!personal?.account) return
    setPersonalStep('saving'); setPersonalError('')
    unwrap(personal.account.setPersonal(true)).then(value => {
      putPersonal(personal, value)
      setPersonalStep('idle')
      // 登录页撤下后打开「设置 → 模型」，用户接着填 API Key。
      if (value?.active) setTimeout(() => personal.openSettings?.('models'), 0)
    }, () => { setPersonalStep('confirm'); setPersonalError(text.personalFailed) })
  }
  const copyLink = () => {
    Promise.resolve().then(() => navigator.clipboard.writeText(manualURL)).then(() => setCopy('copied'), () => setCopy('failed'))
  }

  const prepared = profile !== null && state !== null
  const busy = !prepared || phase !== 'idle'
  const secondary = 'var(--dsw-alias-label-secondary)'
  return h('div', {
    role: 'dialog', 'aria-modal': 'true', 'aria-label': text.title,
    style: {
      position: 'fixed', inset: 0, zIndex: 2147483000, display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center', padding: '48px 24px', boxSizing: 'border-box',
      background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)',
    },
  },
  paste && h(PasteDialog, { login: paste, submit: (callbackURL: string) => submitPaste(paste.loginID, callbackURL), close: finishPaste }),
  // 顶部留出可拖动区域，整页遮罩下窗口仍可移动。
  h('div', { style: DRAG_REGION }),
  h('img', { src: PRODUCT_MARK, alt: 'TWorks', width: 120, height: 120, style: { marginBottom: 24, objectFit: 'contain' } }),
  h('h1', { style: { margin: 0, fontSize: 30, fontWeight: 600, letterSpacing: '0.01em', textAlign: 'center' } },
    text.title),
  h('section', {
    style: {
      marginTop: 40, width: 'min(420px, 100%)', boxSizing: 'border-box', padding: '28px 28px 26px',
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 24,
      background: 'var(--dsw-alias-bg-layer-1)', textAlign: 'center',
    },
  },
  installing && h('div', { role: 'status', 'data-tokenworks-update-installing': '' },
    h('p', { style: { margin: '0 0 10px', fontSize: 16, fontWeight: 600 } }, text.updateInstalling(installing.version)),
    h('p', { style: { margin: 0, color: secondary, fontSize: 14, lineHeight: 1.7 } }, text.updateInstallingDetail)),
  !installing && personalStep !== 'idle' && h('div', { 'data-tokenworks-personal-confirm': '', style: { textAlign: 'left' } },
    h('p', { style: { margin: '0 0 10px', fontSize: 16, fontWeight: 600, textAlign: 'center' } }, text.personal),
    h('p', { style: { margin: '0 0 10px', color: secondary, fontSize: 14, lineHeight: 1.7 } }, text.personalBody),
    h('p', { style: { margin: '0 0 20px', color: secondary, fontSize: 13, lineHeight: 1.7 } }, text.personalNotice),
    h('div', { style: { display: 'flex', gap: 10 } },
      h('button', { type: 'button', disabled: personalStep === 'saving', onClick: () => { setPersonalStep('idle'); setPersonalError('') },
        style: { flex: 1, minHeight: 42, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 12, cursor: 'pointer',
          background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', fontSize: 14 } }, text.personalBack),
      h('button', { type: 'button', disabled: personalStep === 'saving', onClick: usePersonal, 'data-tokenworks-personal-continue': '',
        style: { flex: 1, minHeight: 42, border: 'none', borderRadius: 12, cursor: personalStep === 'saving' ? 'default' : 'pointer', opacity: personalStep === 'saving' ? 0.75 : 1,
          background: brand.primaryColor || BLUE, color: 'var(--dsw-alias-label-primary-foreground)', fontSize: 14, fontWeight: 600 } }, text.personalContinue)),
    personalError && h('p', { role: 'alert', style: { margin: '12px 0 0', color: 'var(--dsw-alias-state-error-primary)', fontSize: 13, textAlign: 'center' } }, personalError)),
  !installing && personalStep === 'idle' && h('p', { style: { margin: '0 0 22px', color: secondary, fontSize: 14, lineHeight: 1.7 } }, text.description),
  installing || personalStep !== 'idle' ? null : phase === 'waiting'
    ? h('div', { role: 'status', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, minHeight: 46, fontSize: 14 } },
      h('span', null, text.waiting),
      h('button', { type: 'button', onClick: cancel, style: { border: 'none', background: 'none', color: secondary, textDecoration: 'underline', cursor: 'pointer', fontSize: 14, padding: 0 } }, text.cancel))
    : h('button', {
      type: 'button', disabled: busy, onClick: begin,
      style: {
        width: '100%', minHeight: 46, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
        border: 'none', borderRadius: 12, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.75 : 1,
        background: brand.primaryColor || BLUE, color: 'var(--dsw-alias-label-primary-foreground)', fontSize: 15, fontWeight: 600,
      },
    }, h(Globe), !prepared ? text.preparing : busy ? text.connecting : text.login),
  !installing && phase === 'waiting' && manualURL && h('div', { 'data-tokenworks-manual-login': '', style: { marginTop: 16, textAlign: 'left' } },
    h('p', { style: { margin: '0 0 10px', color: secondary, fontSize: 13, lineHeight: 1.6 } }, text.manual),
    h('input', {
      type: 'text', readOnly: true, value: manualURL, 'aria-label': text.copyLink, onFocus: (event: React.FocusEvent<HTMLInputElement>) => event.currentTarget.select(),
      style: { width: '100%', boxSizing: 'border-box', padding: '8px 10px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8,
        background: 'var(--dsw-alias-bg-base)', color: secondary, fontSize: 12, fontFamily: 'ui-monospace, monospace' },
    }),
    h('button', {
      type: 'button', onClick: copyLink,
      style: { marginTop: 10, width: '100%', minHeight: 38, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, cursor: 'pointer',
        background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', fontSize: 14 },
    }, copy === 'copied' ? text.copied : text.copyLink),
    copy === 'failed' && h('p', { role: 'alert', style: { margin: '8px 0 0', color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, text.copyFailed)),
  !installing && personalStep === 'idle' && error && h('p', { role: 'alert', style: { margin: '14px 0 0', color: 'var(--dsw-alias-state-error-primary)', fontSize: 13 } }, error)),
  h('div', { style: { marginTop: 28, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', textAlign: 'center' } },
    h('span', null, `${text.organization} · ${text.nic} · `,
      h('a', { href: PLATFORM_URL, target: '_blank', rel: 'noopener noreferrer', style: { color: 'inherit' } }, text.platform))),
  // 个人模型入口：有意做得不显眼（与页脚同色同字号、无下划线），只在部署允许、没在登录或安装更新时出现。
  personalState?.available && !installing && phase === 'idle' && personalStep === 'idle' && h('button', {
    type: 'button', onClick: () => setPersonalStep('confirm'), 'data-tokenworks-personal': '',
    style: { marginTop: 10, padding: '2px 6px', border: 'none', background: 'none', color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, cursor: 'pointer', opacity: 0.8 },
  }, text.personal))
}
// 整页遮罩顶部的可拖动区域（Electron 的 -webkit-app-region 不在 React 的样式类型里）。
const DRAG_REGION = { position: 'absolute', top: 0, left: 0, right: 0, height: 44, WebkitAppRegion: 'drag' } as CSSProperties

// DSH 的 Menu 把触发按钮包在 inline-flex 的 span 里，宽度随内容；UI_CSS 让这层撑满整行，否则右侧留空。
// 左下角账户入口（DSH 的 settings.launcher 位）：参照 Claude 桌面端，一行「姓名 + 学校 · 网络状态」，
// 点击弹出菜单：设置、大模型公共服务平台、退出登录。dsh-oidc 自带的账户区由样式隐藏。
const MENU = { zh: { settings: '设置', logout: '退出登录', account: '账户' }, en: { settings: 'Settings', logout: 'Sign out', account: 'Account' } }
type MenuCopy = typeof MENU.zh & { platform: string }
const menuText: MenuCopy = new Proxy({} as MenuCopy, { get: (_, key) => key === 'platform' ? text.platform : MENU[uiZh() ? 'zh' : 'en'][key as keyof typeof MENU.zh] })

function Chevron() {
  return h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': true },
    h('path', { d: 'M8 10l4-4 4 4M8 14l4 4 4-4' }))
}
function MenuIcon({ d }: { d: string }) {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true, style: { flex: 'none' } }, h('path', { d }))
}
const ICONS = {
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  platform: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  logout: 'M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4',
}

// 校园网状态：全局只查一份。启动、窗口回到前台或重新可见、网络恢复时立即查。
// 连 iWAN 隧道不会触发 online，窗口也可能一直在前台，所以不在校内时每 30 秒查一次，在校内每 5 分钟查一次。
// 检测地址连不上时为 unknown（显示「网络检测中」），不据此判断在校外。
type CampusState = 'campus' | 'off-campus' | 'unknown'
const campus: { state: CampusState, listeners: Set<(state: CampusState) => void>, flight: Promise<void> | null, timer: ReturnType<typeof setTimeout> | null | undefined, stop?: () => void } =
  { state: 'unknown', listeners: new Set(), flight: null, timer: null }
const campusInterval = (state: CampusState) => state === 'campus' ? 300_000 : 30_000
function scheduleCampus() {
  clearTimeout(campus.timer ?? undefined)
  if (campus.listeners.size > 0) campus.timer = setTimeout(checkCampus, campusInterval(campus.state))
}
function checkCampus() {
  campus.flight ??= fetch(CAMPUS_CHECK_URL, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    .then(response => response.ok ? response.json() : null)
    .then((body: { campus?: unknown } | null): CampusState => body?.campus === 1 ? 'campus' : body?.campus === 0 ? 'off-campus' : 'unknown', (): CampusState => 'unknown')
    .then(state => { campus.state = state; for (const listener of campus.listeners) listener(state) })
    .finally(() => { campus.flight = null; scheduleCampus() })
  return campus.flight
}
// 取配置失败且是用户自己能处理的（未在大模型平台注册等）：宿主快照的 issue 经 tokenworks-models 的 list() 读到。
// 该接口不可用时（旧版本或插件未加载）保持 null，侧栏不提示，不影响其它功能。
// 需要用户到平台处理的原因提示可点击，在系统浏览器打开平台。
const PLATFORM_ISSUES = new Set(['llm-key-unusable', 'llm-enrollment-stuck', 'llm-no-models'])
/** 界面共用的一份状态：取值、改值（不同才通知）、订阅。 */
export interface Feed<T> {
  get(): T
  set(next: T): void
  subscribe(listener: (value: T) => void): () => void
}
export function createIssueFeed<T = string | null>(): Feed<T> {
  let value = null as T
  const listeners = new Set<(value: T) => void>()
  return {
    get: () => value,
    set(next) { if (next === value) return; value = next; for (const listener of listeners) listener(next) },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  }
}
// 个人模型（登录页「使用个人模型」）的状态：undefined 表示还没读到，读不到（旧版本、远程接口不可用）按不可用算。
// 宿主端持久化，这里只是界面共用的一份。account 是本插件的远程服务 tokenworksAccount（挂上前为 null）；
// openSettings 由左下角账户入口登记，选好个人模型后直接打开「设置 → 模型」。
// 本机另记一个提示（PERSONAL_HINT_KEY）：上次是个人模型时，启动读到状态之前登录页先用空白遮住，不闪出登录内容；
// 提示只决定这一瞬间的样子，是否放行始终以宿主端状态为准。
const PERSONAL_UNAVAILABLE: PersonalValue = Object.freeze({ available: false, active: false })
const PERSONAL_HINT_KEY = 'tokenworks.personal.active'
const personalHint = () => { try { return localStorage.getItem(PERSONAL_HINT_KEY) === '1' } catch { return false } }
type OpenSettings = (page?: string) => void
export type PersonalState = Feed<PersonalValue | undefined> & { account: AccountService | null, openSettings: OpenSettings | null }
export function createPersonalState(): PersonalState {
  const feed = createIssueFeed<PersonalValue | undefined>()
  feed.set(undefined)
  return Object.assign(feed, { account: null, openSettings: null })
}
function putPersonal(personal: PersonalState, value: PersonalValue | null | undefined) {
  // model：个人模型时宿主端报的当前默认模型（null 表示还没有可用的个人模型），学校模式下不带。
  const next: PersonalValue = value?.available ? { available: true, active: value.active === true, ...(value.active === true && 'model' in value ? { model: value.model ?? null } : {}) } : PERSONAL_UNAVAILABLE
  try { if (next.active) localStorage.setItem(PERSONAL_HINT_KEY, '1'); else localStorage.removeItem(PERSONAL_HINT_KEY) } catch {}
  if (!samePersonal(personal.get(), next)) personal.set(next)
}
function refreshPersonal(personal: PersonalState | null): Promise<boolean | void> {
  if (!personal) return Promise.resolve()
  if (!personal.account) { if (personal.get() === undefined) personal.set(PERSONAL_UNAVAILABLE); return Promise.resolve() }
  // 结果为是否读到：读不到时 watchAccount 5 秒后再读（宿主端服务可能还在启动）。
  return unwrap(personal.account.personalStatus()).then(value => { putPersonal(personal, value); return true },
    () => { if (personal.get() === undefined) personal.set(PERSONAL_UNAVAILABLE); return false })
}
function samePersonal(a: PersonalValue | undefined, b: PersonalValue | undefined) { return a === b || (a && b && a.available === b.available && a.active === b.active && a.model === b.model) }
// 组织公告横幅与 issue 同一次轮询取到；只在内容变化时通知，避免每 30 秒重绘。
const sameBanner = (a: Banner | null, b: Banner | null) => a === b || (a && b && a.text === b.text && a.url === b.url && a.background === b.background && a.color === b.color)
// 平台自动开通通常几分钟（10-20 审计中位 3 分钟）；超过半小时仍未开通就不是「稍候」能解决的
// （#30：平台已有 Key 仍持续未注册 30 多小时），改为提示去平台登录并反馈。
const ENROLLMENT_STUCK_MS = 30 * 60_000
export function escalateIssue(issue: string | null, since: number | null, now: number) {
  return issue === 'llm-enrollment' && since !== null && now - since >= ENROLLMENT_STUCK_MS ? 'llm-enrollment-stuck' : issue
}
// 轮询骨架：run(alive) 返回下一轮的间隔，失败时 30 秒后再试；alive() 为假时已停止，不再写状态。窗口回到前台、个人模型切换、刚登录时提前读一次。
function watchPolling(run: (alive: () => boolean) => Promise<number> | number) {
  let alive = true, timer: ReturnType<typeof setTimeout> | null = null, inflight = false, rerun = false
  const poll = () => {
    if (!alive) return
    if (inflight) { rerun = true; return }
    inflight = true
    rerun = false
    clearTimeout(timer ?? undefined)
    timer = null
    Promise.resolve().then(() => run(() => alive)).then(delay => delay, () => 30_000).then(delay => {
      if (!alive) return
      clearTimeout(timer ?? undefined)
      timer = setTimeout(poll, delay)
    }).finally(() => {
      inflight = false
      if (alive && rerun) { rerun = false; poll() }
    })
  }
  const onFocus = () => { if (document.visibilityState !== 'hidden') poll() }
  window.addEventListener('focus', onFocus)
  document.addEventListener('visibilitychange', onFocus)
  // 设置页「登录统一身份认证」（tokenworks-models）关掉个人模型后立刻重读，登录页马上出现。
  window.addEventListener('tokenworks:personal-changed', poll)
  const soon: ReturnType<typeof setTimeout>[] = []
  const onSignedIn = () => { for (const delay of [1500, 5000]) soon.push(setTimeout(poll, delay)) }
  // 登录刚完成（SIGNED_IN）：宿主端这时才核对是否换了账号，过一两秒再读，换账号提示不必等下一轮。
  window.addEventListener('tokenworks:signed-in', onSignedIn)
  poll()
  return () => { alive = false; clearTimeout(timer ?? undefined); soon.forEach(clearTimeout); window.removeEventListener('tokenworks:signed-in', onSignedIn); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); window.removeEventListener('tokenworks:personal-changed', poll) }
}
// 取配置的原因提示和组织公告：读 tokenworks-models 的 list()（宿主快照）。
export function watchIssues(models: ModelsService, feed: Feed<string | null>, bannerFeed: Feed<Banner | null>) {
  let enrollmentSince: number | null = null, waiting = false
  return watchPolling(alive => unwrap(models.list()).then(snapshot => {
    if (!alive()) return null
    // 配置还没到（刚登录、正在重试）时也 5 秒一轮：原因一出现就显示，模型到了提示就消失，不用等 30 秒。
    waiting = snapshot?.ready === false
    const banner = snapshot?.banner && typeof snapshot.banner.text === 'string' ? snapshot.banner as Banner : null
    if (!sameBanner(banner, bannerFeed.get())) bannerFeed.set(banner)
    return typeof snapshot?.issue === 'string' ? snapshot.issue : null
  }, () => feed.get()).then(issue => {
    if (!alive()) return 30_000
    const raw = issue === 'llm-enrollment-stuck' ? 'llm-enrollment' : issue
    if (raw !== 'llm-enrollment') enrollmentSince = null
    else if (enrollmentSince === null) enrollmentSince = Date.now()
    feed.set(escalateIssue(raw, enrollmentSince, Date.now()))
    // 有问题时 5 秒一轮：宿主端已在重取（至多每分钟一次），处理好后通栏尽快消失
    return issue || waiting ? 5_000 : 30_000
  }))
}
// 个人模型状态与换账号提示：读本插件的远程服务 tokenworksAccount。都是读本机文件，平时 30 秒一轮；
// 读不到个人模型状态（宿主端可能还在启动）、或个人模型还没有默认模型时 5 秒一轮——用户在「设置 → 模型」加好服务商后，
// 宿主端随 tokenworks-models 的 list() 把默认模型换过去，底部提示要尽快从「先添加模型」变成「已设为默认」。
// 切换个人模型、刚登录时由上面的事件提前读。读失败时换账号提示保持原样（不出现），个人模型按 refreshPersonal 的规则处理。
export function watchAccount(account: AccountService, personal: PersonalState, accountSwitch: Feed<string | null>) {
  return watchPolling(alive => Promise.all([
    refreshPersonal(personal),
    unwrap(account.accountSwitchStatus()).then(value => { if (alive()) accountSwitch.set(value?.switched === true ? 'switched' : null) }, () => {}),
  ]).then(([read]) => !read || (personal.get()?.active === true && personal.get()!.model == null) ? 5_000 : 30_000))
}
function useIssue<T>(feed: Feed<T> | null | undefined): T | null {
  const [issue, setIssue] = useState<T | null>(() => feed?.get() ?? null)
  useEffect(() => { if (!feed) return; setIssue(feed.get()); return feed.subscribe(setIssue) }, [feed])
  return issue
}

function useCampusNetwork() {
  const [state, setState] = useState(campus.state)
  useEffect(() => {
    campus.listeners.add(setState)
    if (campus.listeners.size === 1) {
      const onFocus = () => { if (document.visibilityState !== 'hidden') void checkCampus() }
      window.addEventListener('focus', onFocus)
      window.addEventListener('online', onFocus)
      document.addEventListener('visibilitychange', onFocus)
      campus.stop = () => { window.removeEventListener('focus', onFocus); window.removeEventListener('online', onFocus); document.removeEventListener('visibilitychange', onFocus); clearTimeout(campus.timer ?? undefined) }
    }
    void checkCampus()
    return () => { campus.listeners.delete(setState); if (campus.listeners.size === 0) campus.stop?.() }
  }, [])
  return state
}
const CAMPUS_STYLE = {
  campus: { color: 'var(--dsw-alias-state-success-primary)', label: 'campus' },
  'off-campus': { color: 'var(--dsw-alias-state-warn-primary)', label: 'offCampus' },
  unknown: { color: 'var(--dsw-alias-label-tertiary)', label: 'checking' },
} as const
function CampusDot({ state }: { state: CampusState }) {
  return h('span', { 'aria-hidden': true, style: { display: 'inline-block', flex: 'none', width: 7, height: 7, borderRadius: '50%', background: CAMPUS_STYLE[state].color } })
}

// 随包插件注册 { id, Component }，按注册顺序显示在姓名与「设置」之间。
export interface AccountMenuEntry { id: string, Component: ComponentType<{ closeMenu: () => void }> }
export function createAccountMenuEntries() {
  const entries = new Map<string, AccountMenuEntry>()
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of [...listeners]) listener() }
  return {
    register(entry: AccountMenuEntry) {
      if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string' || entry.id === '' || typeof entry.Component !== 'function') {
        throw new TypeError('accountMenuEntries: 条目需要非空 id 与 Component')
      }
      const id = entry.id
      const registration = { ...entry }
      entries.set(id, registration)
      notify()
      return () => {
        if (entries.get(id) === registration && entries.delete(id)) notify()
      }
    },
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener) },
    list() { return [...entries.values()] },
  }
}
type AccountMenuEntries = ReturnType<typeof createAccountMenuEntries>

interface AccountLauncherProps {
  accounts: OidcAccounts
  menuEntries?: AccountMenuEntries | null
  issues?: Feed<string | null> | null
  personal?: PersonalState | null
  wide?: boolean
  settingsOpen?: boolean
  openSettings?: OpenSettings
  settingsShortcut?: { keys?: unknown[] }
}
function AccountLauncher({ accounts, menuEntries = null, issues = null, personal = null, wide = true, settingsOpen, openSettings, settingsShortcut }: AccountLauncherProps) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [extraEntries, setExtraEntries] = useState(() => (menuEntries ? menuEntries.list() : []))
  useUiLanguage()
  const network = useCampusNetwork()
  const issue = useIssue(issues)
  // 个人模型：没登录学校，不显示学校、校园网和取配置的原因提示，菜单里给「登录统一身份认证」。
  const personalMode = useIssue(personal)?.active === true
  const issueText = !personalMode && issue && hasText(issue) ? text[issue] as string : null
  // 登记「打开设置」，登录页选好个人模型后用它直接打开「设置 → 模型」。
  useEffect(() => {
    if (!personal || typeof openSettings !== 'function') return
    personal.openSettings = openSettings
    return () => { if (personal.openSettings === openSettings) personal.openSettings = null }
  }, [personal, openSettings])
  const networkLabel = text[CAMPUS_STYLE[network].label]
  const organization = text.organization
  const root = useRef(null)
  useEffect(() => {
    if (!menuEntries) return
    const update = () => setExtraEntries(menuEntries.list())
    const unsubscribe = menuEntries.subscribe(update)
    update()
    return unsubscribe
  }, [menuEntries])
  useEffect(() => {
    let alive = true
    // 登录刚完成时姓名可能还没到：先每 2 秒取一次，拿到后改为每 15 秒。
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = (): Promise<void> => unwrap(accounts.status(PROFILE_ID)).then(status => String(status?.userName ?? '').trim()).catch(() => '')
      .then(value => { if (!alive) return; setName(value); timer = setTimeout(refresh, value ? 15000 : 2000) })
    void refresh()
    return () => { alive = false; clearTimeout(timer) }
  }, [accounts])
  const { Menu, MenuItemButton } = require('@deepseek-ai/dsh-client-ui-primitives')
  const closeMenu = () => setOpen(false)

  const hover = 'var(--dsw-alias-interactive-bg-hover)'
  const item: CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, width: '100%', boxSizing: 'border-box', padding: '8px 10px', border: 'none', borderRadius: 8,
    background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 14, textAlign: 'left', textDecoration: 'none', cursor: 'pointer' }
  const onEnter = (event: React.MouseEvent<HTMLElement>) => { event.currentTarget.style.background = hover }
  const onLeave = (event: React.MouseEvent<HTMLElement>) => { event.currentTarget.style.background = 'transparent' }

  // 菜单用 DSH 的 Menu：外部点击、Esc、方向键与焦点返回由组件处理；随包条目拿到 closeMenu 自行收起。
  const trigger = h('button', {
    type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-label': menuText.account,
    onClick: () => setOpen(value => !value), onMouseEnter: onEnter, onMouseLeave: (event: React.MouseEvent<HTMLElement>) => { if (!open) onLeave(event) },
    style: { ...item, minWidth: 0, padding: wide ? '6px 8px' : 6, justifyContent: wide ? 'flex-start' : 'center', background: open || settingsOpen ? hover : 'transparent' },
  },
  !wide && !personalMode && h('span', { title: network === 'off-campus' ? `${networkLabel} · ${text.vpnHint}` : networkLabel, style: { display: 'flex' } }, h(CampusDot, { state: network })),
  !wide && personalMode && h('span', { title: text.personalAccount, style: { display: 'flex' } }, h(MenuIcon, { d: ICONS.settings })),
  wide && personalMode && h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', lineHeight: 1.3 } },
    h('span', { style: { fontSize: 14, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, text.personalAccount),
    h('span', { role: 'status', style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, text.personalHint)),
  wide && !personalMode && h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', lineHeight: 1.3 } },
    h('span', { style: { fontSize: 14, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name || organization),
    // 第二行：学校 · 网络状态。
    h('span', { role: 'status', style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', whiteSpace: 'nowrap' } },
      name && h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, `${organization} ·`),
      h(CampusDot, { state: network }), h('span', null, networkLabel))),
  wide && h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', display: 'flex' } }, h(Chevron)))

  const issueLink = issue !== null && PLATFORM_ISSUES.has(issue)
  // data-tokenworks-account：新手引导据此定位账户入口并判断是否已登录。
  return h('div', { ref: root, 'data-tokenworks-account': personalMode ? 'personal' : name ? 'signed-in' : 'signed-out',
    // 与官方设置按钮一样占剩余宽度并可收窄：边栏变窄时让出位置给旁边的连接状态和更新按钮。
    style: { position: 'relative', flex: '1 1 0', minWidth: 0 } },
  h(Menu, {
    open, anchor: trigger, onClose: closeMenu, side: 'top', align: 'start', portal: true, minWidthFromAnchor: wide,
    className: 'tokenworks-account-anchor', listClassName: 'tokenworks-account-menu',
    items: [{ type: 'label', id: 'tokenworks-account-name', text: personalMode ? text.personalAccount : name ? `${name} · ${organization}` : organization }],
  },
  ...extraEntries.map(entry => h(entry.Component, { key: entry.id, closeMenu })),
  h(MenuItemButton, { key: 'settings', icon: h(MenuIcon, { d: ICONS.settings }), shortcut: settingsShortcut?.keys?.length ? settingsShortcut : undefined,
    onSelect: () => { closeMenu(); openSettings?.() } }, menuText.settings),
  !personalMode && h(MenuItemButton, { key: 'platform', icon: h(MenuIcon, { d: ICONS.platform }),
    onSelect: () => { closeMenu(); window.open(PLATFORM_URL, '_blank', 'noopener,noreferrer') } }, menuText.platform),
  personalMode
    // 回到登录页：只关掉个人模型，已加的模型和会话都保留。
    ? h(MenuItemButton, { key: 'sign-in', icon: h(MenuIcon, { d: ICONS.logout }), separatorBefore: true,
      onSelect: () => { closeMenu(); unwrap(personal!.account!.setPersonal(false)).then(value => putPersonal(personal!, value), () => {}) } }, text.personalSignIn)
    : h(MenuItemButton, { key: 'logout', icon: h(MenuIcon, { d: ICONS.logout }), separatorBefore: true,
      onSelect: () => { closeMenu(); signOut(accounts) } }, menuText.logout)),
  // 校外时在账户按钮下方提示连接 iWAN（琥珀色是提醒，不是故障）；链接在系统浏览器打开。
  wide && !personalMode && network === 'off-campus' && h('a', {
    href: IWAN_URL, target: '_blank', rel: 'noopener noreferrer',
    style: { display: 'block', padding: '0 8px 4px', fontSize: 12, color: CAMPUS_STYLE['off-campus'].color, textDecoration: 'underline', textUnderlineOffset: 2,
      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  }, text.vpnHint),
  // 开通中、Key 停用、不在开放范围、配置取不到等：在账户按钮下方说明；需要用户到平台处理的才可点击。
  wide && issueText && h(issueLink ? 'a' : 'span', {
    ...(issueLink ? { href: PLATFORM_URL, target: '_blank', rel: 'noopener noreferrer' } : {}), role: 'alert', 'data-tokenworks-issue': issue,
    style: { display: 'block', padding: '0 8px 4px', fontSize: 12, color: CAMPUS_STYLE['off-campus'].color, textDecoration: 'underline', textUnderlineOffset: 2,
      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  }, issueText))
}

// 挂到 body：shell.overlay 层自身有较低的 z-index，已打开的对话框可能盖在它上面。取不到 react-dom 时在原位显示。
function bodyPortal(element: ReactNode) {
  try { return require('react-dom').createPortal(element, document.body) }
  catch { return element }
}

// 换账号提示（宿主端 account-switch.js）：登录的账号与上次不同，本机留着上一个人的数据。挡住界面直到用户选择。
// 继续使用：记下已读，不再提示。退出登录：回到登录页，提示保留到下次登录。
export function AccountSwitchNotice({ account, feed, shared }: { account: AccountService, feed: Feed<string | null>, shared: { accounts: OidcAccounts | null } }) {
  useUiLanguage()
  const switched = useIssue(feed) === 'switched'
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!switched) return null
  const proceed = () => {
    setBusy(true); setFailed(false)
    unwrap(account.dismissAccountSwitch()).then(() => feed.set(null), () => setFailed(true)).finally(() => setBusy(false))
  }
  const leave = () => { feed.set(null); if (shared.accounts) signOut(shared.accounts) }
  const button: CSSProperties = { flex: 1, minHeight: 40, borderRadius: 10, fontSize: 14, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.75 : 1 }
  const paragraph: CSSProperties = { margin: '0 0 10px', fontSize: 14, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary)' }
  return bodyPortal(h('div', { 'data-tokenworks-account-switch': '', style: { position: 'fixed', inset: 0, zIndex: 2147482900, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: 'var(--dsw-alias-bg-base)' } },
    h('div', { role: 'alertdialog', 'aria-modal': true, 'aria-labelledby': 'tokenworks-account-switch-title', style: { width: 'min(460px, 100%)', padding: 24, borderRadius: 14,
      background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l2)', boxShadow: 'var(--dsw-elevation-prominent)', color: 'var(--dsw-alias-label-primary)' } },
    h('h2', { id: 'tokenworks-account-switch-title', style: { margin: '0 0 12px', fontSize: 17, fontWeight: 600, lineHeight: 1.4 } }, text.switchTitle),
    h('p', { style: paragraph }, text.switchBody),
    h('p', { style: paragraph }, text.switchCleared),
    h('p', { style: { ...paragraph, margin: '0 0 20px' } }, text.switchAdvice),
    h('div', { style: { display: 'flex', gap: 12 } },
      h('button', { type: 'button', disabled: busy, onClick: leave, 'data-tokenworks-account-switch-signout': '',
        style: { ...button, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)' } }, text.switchSignOut),
      h('button', { type: 'button', disabled: busy, onClick: proceed, 'data-tokenworks-account-switch-continue': '',
        style: { ...button, border: 'none', background: BLUE, color: 'var(--dsw-alias-label-primary-foreground)', fontWeight: 600 } }, text.switchContinue)),
    failed && h('p', { role: 'alert', style: { margin: '12px 0 0', fontSize: 13, color: 'var(--dsw-alias-state-error-primary)' } }, text.switchFailed))))
}

// 组织公告通栏（bootstrap 的 banner）：占 DSH 框架的 shell.bottom，横跨三列，框架按其高度缩短各列；
// 没有公告时不渲染，不占空间。颜色用服务端下发的，没给就用琥珀提醒色；有链接时整条可点，在系统浏览器打开。
export function OrgBanner({ banners, issues = null, personal = null }: { banners: Feed<Banner | null>, issues?: Feed<string | null> | null, personal?: PersonalState | null }) {
  useUiLanguage()
  const banner = useIssue(banners)
  const raw = useIssue(issues)
  // 个人模型下学校取配置的原因与用户无关，不提示；改为个人模型自己的提示（PersonalStrip）。
  const personalMode = useIssue(personal)?.active === true
  const issue = personalMode ? null : raw
  // 未建档时 bootstrap 的创建请求会让平台自动开通（2026-10-20 审计：15 人全部在中位 3 分钟后拿到新建的 Key），
  // 只需告知稍候；Key 停用要用户到平台处理，才给链接。
  // 模型用不了的原因（开通中、Key 停用、不在开放范围）也走这条通栏：侧栏收起时账户入口下方的提示看不到，
  // 10-15 起新用户里这几类放弃的有 66 人。原因提示优先于组织公告。
  const bannerKey = issue ? `${issue}-banner` : ''
  const notice: Banner | null = issue && hasText(bannerKey)
    ? { text: text[bannerKey] as string, url: PLATFORM_ISSUES.has(issue) ? PLATFORM_URL : null, background: null, color: null, issue }
    : null
  // 组织公告可关闭，按文字和链接记住；公告换了内容会再次出现。原因提示关系到能否用模型，不给关。
  const key = banner ? `${banner.text}\n${banner.url ?? ''}` : ''
  const [dismissed, setDismissed] = useState(() => { try { return localStorage.getItem(BANNER_DISMISSED_KEY) } catch { return null } })
  const dismiss = () => { setDismissed(key); try { localStorage.setItem(BANNER_DISMISSED_KEY, key) } catch {} }
  return h(React.Fragment, null, notice && h(BannerStrip, { banner: notice }),
    personalMode && h(PersonalStrip, { personal: personal! }),
    banner && dismissed !== key && h(BannerStrip, { banner, onClose: dismiss }))
}
// 个人模型的底部提示：还没有可用的个人模型时一直提示去添加（点按钮打开「设置 → 模型」）；
// 这次运行中第一次有了默认模型（宿主端自动设的或用户自己选的），提示一句已设好，8 秒后或点关闭消失。
function PersonalStrip({ personal }: { personal: PersonalState }) {
  useUiLanguage()
  const state = useIssue(personal)
  const model = state?.active === true ? state.model : undefined
  const previous = useRef(model)
  const [adopted, setAdopted] = useState<string | null>(null)
  useEffect(() => {
    if (previous.current === null && typeof model === 'string') setAdopted(model)
    if (model === null) setAdopted(null)
    previous.current = model
  }, [model])
  useEffect(() => {
    if (!adopted) return
    const timer = setTimeout(() => setAdopted(null), 8_000)
    return () => clearTimeout(timer)
  }, [adopted])
  const colors = { background: 'var(--dsw-alias-state-business-tertiary)', color: 'var(--dsw-alias-state-business-primary)' }
  const strip: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, boxSizing: 'border-box', width: '100%', padding: '6px 16px', fontSize: 13, lineHeight: 1.5, ...colors }
  const button: CSSProperties = { border: 'none', borderRadius: 6, padding: '2px 10px', background: 'transparent', color: 'inherit', font: 'inherit', fontWeight: 600, textDecoration: 'underline', cursor: 'pointer' }
  if (model === null) {
    return h('div', { role: 'status', 'data-tokenworks-personal-banner': 'no-model', style: strip },
      h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, text.personalNoModel),
      h('button', { type: 'button', style: button, onClick: () => personal?.openSettings?.('models') }, text.personalAddModel))
  }
  if (!adopted) return null
  return h('div', { role: 'status', 'data-tokenworks-personal-banner': 'adopted', style: strip },
    h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, text.personalAdopted(adopted)),
    h('button', { type: 'button', style: button, onClick: () => setAdopted(null) }, text.personalClose))
}
const BANNER_DISMISSED_KEY = 'tokenworks.orgBanner.dismissed'
function BannerStrip({ banner, onClose = null }: { banner: Banner, onClose?: (() => void) | null }) {
  // 原因提示用琥珀提醒色；组织公告跟随皮肤主色（浅底 + 主色字，深浅模式都清楚），不用服务端下发的颜色。
  const colors = banner.issue
    ? { background: 'var(--dsw-alias-state-warn-primary)', color: 'var(--dsw-alias-label-primary-foreground)' }
    : { background: 'var(--dsw-alias-state-business-tertiary)', color: 'var(--dsw-alias-state-business-primary)' }
  const clip: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: 'none', color: 'inherit' }
  const style: CSSProperties = {
    display: 'block', boxSizing: 'border-box', width: '100%', padding: '6px 16px', fontSize: 13, lineHeight: 1.5, textAlign: 'center', ...clip, ...colors,
  }
  const marks = banner.issue ? { role: 'alert', 'data-tokenworks-issue-banner': banner.issue } : { role: 'note', 'data-tokenworks-banner': '' }
  const body = (extra: object, own: CSSProperties) => banner.url
    ? h('a', { href: banner.url, target: '_blank', rel: 'noopener noreferrer', title: banner.text, ...extra, style: { ...own, cursor: 'pointer' } }, banner.text)
    : h(onClose ? 'span' : 'div', { title: banner.text, ...extra, style: own }, banner.text)
  if (!onClose) return body(marks, style)
  const close = uiZh() ? '关闭公告' : 'Close announcement'
  return h('div', { ...marks, style: { ...style, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '6px 36px', position: 'relative' } },
    body({}, { ...clip, minWidth: 0 }),
    h('button', {
      type: 'button', 'aria-label': close, title: close, onClick: onClose,
      style: { position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', width: 22, height: 22, padding: 0, border: 'none', borderRadius: 4,
        background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 16, lineHeight: '22px', cursor: 'pointer', opacity: 0.7 },
    }, '×'))
}

// 「设置 → 通用」的错误上报开关（默认开启）。部署关闭上报时（reportUrl 为空）不显示。
export function ErrorReportRow({ account }: { account: AccountService }) {
  useUiLanguage()
  const [state, setState] = useState<{ available: boolean, enabled: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    unwrap(account.reportingStatus()).then(value => { if (alive) setState(value) }, () => {})
    return () => { alive = false }
  }, [account])
  if (!state?.available) return null
  const { Switch } = require('@deepseek-ai/dsh-client-ui-primitives')
  const change = (enabled: boolean) => {
    setBusy(true); setFailed(false)
    unwrap(account.setReporting(enabled)).then(setState, () => setFailed(true)).finally(() => setBusy(false))
  }
  // 分隔线在 UI_CSS 里：DSH「通用」页用 >:last-child 去掉最后一行的线，行内样式会盖过它。
  return h('div', { 'data-tokenworks-error-report': '', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 24, padding: '16px 0' } },
    h('div', null,
      h('div', { id: 'tokenworks-error-report-title', style: { fontSize: 14, lineHeight: '20px' } }, text.reportTitle),
      // 保存失败时说明换成错误提示，行高不变，右侧开关不移位。
      failed
        ? h('div', { role: 'alert', style: { marginTop: 4, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-error-primary)' } }, text.reportFailed)
        : h('div', { style: { marginTop: 4, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' } }, text.reportDescription)),
    h(Switch, { checked: state.enabled, disabled: busy, onChange: change, label: text.reportTitle, className: 'tokenworks-error-report-switch' }))
}

// 工作台样式：DSH 0.1.7 原生侧边栏已足够好，这里只做必要的覆盖。
// 第一条隐藏 dsh-oidc 自带的登录卡片，登录统一由上面的整页登录页负责；更新面板同样是带模糊遮罩的对话框，必须排除。
// 侧边栏底部只隐藏 dsh-oidc 的账户按钮；有更新时那里的「更新」入口要显示出来。
// DSH 0.3 起 list 插槽给每个注册项多套一层 [data-slot-item] 行根（升级指南 list-item-roots），两种层级都写上，新旧底座都能命中。
const UI_CSS = "div:has(> section[role=\"dialog\"][aria-modal=\"true\"])[style*=\"blur\"]:not(:has(> section[aria-label=\"更新\"], > section[data-eduwork-update-dialog])){display:none!important}\nhtml{-webkit-font-smoothing:antialiased}\n.tokenworks-account-anchor{display:flex;width:100%;min-width:0}\n[class*=\"_footerActions\"]:has([data-slot=\"sidebar.footer.action\"]):not(:has([data-slot=\"sidebar.footer.action\"] > :not(button[aria-haspopup=\"menu\"], [data-slot-item]), [data-slot=\"sidebar.footer.action\"] > [data-slot-item] > :not(button[aria-haspopup=\"menu\"]))){display:none!important}\n[data-slot=\"sidebar.footer.action\"] > button[aria-haspopup=\"menu\"], [data-slot=\"sidebar.footer.action\"] > [data-slot-item]:has(> button[aria-haspopup=\"menu\"]):not(:has(> :not(button[aria-haspopup=\"menu\"]))), [data-slot=\"sidebar.footer.action\"] > [data-slot-item] > button[aria-haspopup=\"menu\"]{display:none!important}\na[href^=\"https://github.com/ECNU/EduWork\"]:not([data-eduwork-upstream-project]){display:none!important}\nhtml:not([data-tokenworks-pet]) .nuozi-pet-root{display:none!important}\n[data-tokenworks-error-report]{border-bottom:.5px solid var(--dsw-alias-border-l2)}"

// 右侧文件栏右键「复制路径」。DSH rc.2 的文件栏没有右键菜单，也没有扩展点；
// 每行带上游提供的 data-files-path（绝对路径），只读取它，不改文件栏本身。
export function installFilePathMenu(doc: Document, { zh = uiZh, writeText }: { zh?: () => boolean, writeText?: (text: string) => unknown } = {}) {
  const view = doc.defaultView as Window & typeof globalThis
  const copyText = writeText ?? ((text: string) => view.navigator.clipboard.writeText(text))
  let menu: HTMLDivElement | null = null
  const close = () => { menu?.remove(); menu = null }
  const onContextMenu = (event: MouseEvent) => {
    const row = event.target instanceof view.Element ? event.target.closest('[data-files-path]') : null
    close()
    if (!row) return
    const path = row.getAttribute('data-files-path')
    if (!path) return
    event.preventDefault()
    const current = menu = doc.createElement('div')
    current.setAttribute('role', 'menu')
    current.setAttribute('data-tokenworks-file-menu', '')
    Object.assign(current.style, { position: 'fixed', left: event.clientX + 'px', top: event.clientY + 'px', zIndex: '2147483647', minWidth: '140px', padding: '4px',
      background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l2)',
      borderRadius: '8px', boxShadow: 'var(--dsw-elevation-prominent)', fontSize: '13px' })
    const item = doc.createElement('button')
    item.type = 'button'
    item.setAttribute('role', 'menuitem')
    item.textContent = zh() ? '复制路径' : 'Copy path'
    Object.assign(item.style, { display: 'block', width: '100%', padding: '6px 10px', border: '0', borderRadius: '6px', background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' })
    item.addEventListener('mouseenter', () => { item.style.background = 'var(--dsw-alias-interactive-bg-hover)' })
    item.addEventListener('mouseleave', () => { item.style.background = 'transparent' })
    item.addEventListener('click', () => { close(); Promise.resolve(copyText(path)).catch(() => {}) })
    current.append(item)
    doc.body.append(current)
    const { innerWidth, innerHeight } = view, box = current.getBoundingClientRect()
    if (box.right > innerWidth) current.style.left = Math.max(0, innerWidth - box.width - 4) + 'px'
    if (box.bottom > innerHeight) current.style.top = Math.max(0, innerHeight - box.height - 4) + 'px'
    item.focus()
  }
  const onPointerDown = (event: PointerEvent) => { if (menu && !menu.contains(event.target as Node)) close() }
  const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
  doc.addEventListener('contextmenu', onContextMenu, true)
  doc.addEventListener('pointerdown', onPointerDown, true)
  doc.addEventListener('keydown', onKeyDown, true)
  view.addEventListener('blur', close)
  doc.addEventListener('scroll', close, true)
  return () => {
    close()
    doc.removeEventListener('contextmenu', onContextMenu, true)
    doc.removeEventListener('pointerdown', onPointerDown, true)
    doc.removeEventListener('keydown', onKeyDown, true)
    view.removeEventListener('blur', close)
    doc.removeEventListener('scroll', close, true)
  }
}

// ---- 插件入口 ----

/** DSH 交给 apply 的上下文里用到的部分（cordis 的 Context，类型不在本仓）。 */
interface Slots {
  inject(name: string, factory: () => unknown): void
  register(options: Record<string, unknown>, Component: ComponentType<any>): unknown
}
interface Scope {
  remote: Record<string, any>
  slots: Slots
  effect(factory: () => unknown, label?: string): void
}
interface PluginContext extends Scope {
  remote: Record<string, any> & { $mount(contribution: unknown): Promise<unknown> }
  provide(name: string, value: unknown): void
  inject(services: string[], callback: (scope: Scope & { get(name: string): any, on(event: string, callback: () => void): () => void }) => void): void
}

export const inject = ['slots', 'remote']
export function apply(ctx: PluginContext) {
  const menuEntries = createAccountMenuEntries()
  ctx.provide('accountMenuEntries', menuEntries)
  const issues = createIssueFeed()
  const banners = createIssueFeed<Banner | null>()
  const personal = createPersonalState()
  const accountSwitch = createIssueFeed()
  const shared: { accounts: OidcAccounts | null } = { accounts: null }
  // 个人模型状态要等本插件的远程服务 tokenworksAccount 读到（见下）。正常几百毫秒内就有；这个计时只管服务一直不回话的情况
  // （宿主端卡住、旧底座）：5 秒后按不可用算。上次是个人模型时登录页先用空白遮住，到点必须撤，否则一直是空白页。
  // 挂不上、调用出错都会立即按不可用算，不等这 5 秒。
  const personalFallback = setTimeout(() => { if (personal.get() === undefined) personal.set(PERSONAL_UNAVAILABLE) }, 5000)
  ctx.effect(() => () => clearTimeout(personalFallback), 'tokenworks: personal model fallback')
  // dsh-oidc 在启动时遮住首页，未登录时 3 秒后才撤（等登录页接手）。个人模型不出登录页，读到就撤，免得每次启动白等。
  ctx.effect(() => personal.subscribe(value => { if (value?.active) document.getElementById('dsh-oidc-signin-cover')?.remove() }), 'tokenworks: personal model cover')
  // 挂上本插件的远程服务。不 await：挂载失败（描述不被接受等）不能拖住登录页，只记一条警告并按不可用算——
  // 错误上报开关、换账号提示不出现，登录页照常出现但不给「使用个人模型」入口。
  Promise.resolve().then(() => ctx.remote.$mount(accountRemote)).catch(error => {
    console.warn(`tokenworks: 账号远程服务没有挂上：${error?.message ?? error}`)
    if (personal.get() === undefined) personal.set(PERSONAL_UNAVAILABLE)
  })
  // 取配置的原因提示和组织公告仍来自 tokenworks-models 的 list()（模型快照）。
  ctx.inject(['remote.tokenworksModels'], scope => {
    scope.effect(() => watchIssues(scope.remote.tokenworksModels, issues, banners), 'tokenworks: model issues')
  })
  ctx.inject(['remote.tokenworksAccount'], scope => {
    const account: AccountService = scope.remote.tokenworksAccount
    personal.account = account
    scope.effect(() => () => { if (personal.account === account) personal.account = null }, 'tokenworks: personal model remote')
    scope.effect(() => watchAccount(account, personal, accountSwitch), 'tokenworks: account state')
    scope.slots.inject('settings.general.item', () => scope.slots.register({
      name: 'settings.general.item', id: 'tokenworks-error-report', order: 90, inject: () => ({ account }),
    }, ErrorReportRow))
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'tokenworks-account-switch', inject: () => ({ account, feed: accountSwitch, shared }),
    }, AccountSwitchNotice))
  })
  const style = document.createElement('style')
  style.id = 'tokenworks-ui'
  style.textContent = UI_CSS
  document.head.append(style)
  ctx.effect(() => () => style.remove(), 'tokenworks: workbench style')
  ctx.effect(() => installFilePathMenu(document), 'tokenworks: file path menu')
  // 侧栏产品名随界面语言切换（优先级低于 dsh-oidc 的 -100，数值越小越优先）。
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
    name: 'sidebar.brand.name', priority: -200,
  }, function ProductName() { useUiLanguage(); return h(React.Fragment, null, uiZh() ? '中国科大 词元工坊' : 'USTC TokenWorks') }))
  // 侧栏与新会话首页不放产品图标；「设置 → 关于」放完整的 TWorks 标志。
  for (const name of ['sidebar.brand.mark', 'conversation.hero.brand.mark']) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -200 }, function NoMark() { return null }))
  }
  ctx.slots.inject('settings.about.brand', () => ctx.slots.register({ name: 'settings.about.brand', priority: -200 },
    function AboutLogo() { return h('img', { src: PRODUCT_MARK, alt: 'TWorks', width: 96, height: 96, style: { objectFit: 'contain' } }) }))
  ctx.inject(['remote.oidcAccounts'], surfaceCtx => {
    const accounts: OidcAccounts = surfaceCtx.remote.oidcAccounts
    shared.accounts = accounts
    surfaceCtx.effect(() => () => { if (shared.accounts === accounts) shared.accounts = null }, 'tokenworks: account switch sign-out')
    surfaceCtx.slots.inject('shell.overlay', () => surfaceCtx.slots.register({
      name: 'shell.overlay', id: 'tokenworks-sign-in-gate',
      // The retained EduWork release does not install the desktop updater.
      inject: () => ({ accounts, onPrepared: () => surfaceCtx.get('tokenworksConfigurationClient')?.ready(),
        subscribeReset: (callback: () => void) => surfaceCtx.on('connection/reset',callback), personal }),
    }, SignInGate))
    surfaceCtx.slots.inject('settings.launcher', () => surfaceCtx.slots.register({
      name: 'settings.launcher', inject: () => ({ accounts, menuEntries, issues, personal }),
    }, AccountLauncher))
    surfaceCtx.slots.inject('shell.bottom', () => surfaceCtx.slots.register({
      name: 'shell.bottom', id: 'tokenworks-org-banner', inject: () => ({ banners, issues, personal }),
    }, OrgBanner))
  })
}
export const name = 'tokenworks-sign-in-gate'
