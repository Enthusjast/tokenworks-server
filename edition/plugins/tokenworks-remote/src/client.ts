// 「设置 → 远程控制」和紧挨着的「设置 → 微信控制」（MOBILE-BRIDGE.md §9.4、§9.7、§8.2、§16）：
// 远程控制只管 USTC 手机 App；微信控制开着时是 dsh-wechat 自己的设置页（原样嵌进来），停着时是我们补的占位页。写法照 docs/official-desktop/SETTINGS-UI.md：
// 不写页面标题；一级分组标题；开关即时生效；电脑名称是表单保存；移除要二次确认；颜色只用 --dsw 变量。
import React, { useEffect, useRef, useState } from 'react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import descriptors from '../lib/typert.remote-client.js'
import { wechatSectionSource } from '../lib/wechat-section.js'

const h = React.createElement
const { Button, Input, Switch } = primitives
const Tag = primitives.Tag ?? (({ children }: { children?: React.ReactNode }) => h('span', { className: 'tw-remote-tag' }, children))
const zh = () => document.documentElement.lang.toLowerCase().startsWith('zh')

const copy = () => zh() ? {
  intro: '登录同一学校账号的词元工坊手机端，可以查看这台电脑上的会话、发任务、处理审批。内容端到端加密，学校的中继看不到。',
  app: 'USTC 手机 App', allow: '允许 USTC 手机 App 远程控制', allowNote: '打开后，你信任过的手机可以操作这台电脑；关掉立即断开，已信任的手机保留。手机断线不会中止电脑上正在跑的任务。',
  wechat: '微信', wechatIntro: '用微信远程使用这台电脑上的助手。',
  wechatWarning: '微信由第三方维护，限制没有手机 App 严，例如不会拦住往已放开权限的会话发消息。',
  wechatOff: { app: '手机远程已开启，微信远程已停用。', off: '微信远程已停用。' },
  wechatBack: { app: '切回微信', off: '启用微信远程' }, wechatStop: '停用微信远程',
  wechatMissing: '这台电脑没有安装微信插件。', wechatLoading: '正在载入微信的设置…', wechatBroken: '微信的设置没能显示。可以重启词元工坊后再看；微信远程本身不受影响。',
  confirmTitle: { app: '打开手机远程', wechat: '切回微信' },
  confirmNote: {
    app: '打开后微信远程会停用，微信里发来的消息不再处理。',
    wechat: '启用后手机远程会关闭，手机 App 不能再连接这台电脑。已信任的手机保留，换回来后不用重新信任。',
  },
  confirmSwitch: '确认', cancel: '取消',
  identityUnreadable: '读不出这台电脑的远程身份（系统钥匙串不可用或已更换，例如换了 Mac、重置过钥匙串）。钥匙串只是暂时锁着的话，解锁后会自动恢复；确定找不回来，再重置。',
  resetIdentity: '重置远程身份', confirmReset: '确认重置',
  resetNote: '会给这台电脑换一个新的远程身份：已信任的手机都要重新信任，中继上的旧电脑会被移除。这一步不能撤销。',
  notices: {
    'wechat-still-on': '微信没能立即停用，为避免两边同时开着，手机远程没有打开。请重启词元工坊后再试一次。',
    'wechat-not-started': '微信要重启词元工坊后才会启动。',
    'wechat-enabled-elsewhere': '微信在「插件」页被启用，手机远程已关闭。',
    'wechat-disabled-elsewhere': '微信在「插件」页被停用。',
  },
  states: {
    disabled: '', paused: '已退出学校统一身份认证，手机远程暂停。重新登录同一账号后自动恢复，已信任的手机保留。', connecting: '正在连接…', online: '在线', offline: '暂时连不上中继，会自动重试', 'login-required': '需要先登录学校统一身份认证',
    'not-available': '学校还没有为这个版本开放手机远程', 'remote-disabled': '学校暂停了手机远程', blocked: '中继拒绝了这台电脑（账号不符或被停用）',
    replaced: '这台电脑的身份在别处登记了，已停止', 'host-limit': '这个账号在用手机远程的电脑已经到了学校设的上限。请先在手机上（我的 → 我的电脑）移除一台，或在另一台电脑上点「重置远程身份」，再把上面的开关关掉、重新打开。', hostLimitNamed: (names: string[]) => `这个账号已经有 ${names.length} 台电脑在用手机远程：${names.join('、')}。请先在手机上（我的 → 我的电脑）移除一台，或在那台电脑上点「重置远程身份」，再把上面的开关关掉、重新打开。`, error: '设备列表没有保存成功，远程已停止，请检查数据目录权限',
  },
  missingServices: '需要启用「桌面服务」：在「设置 → 内置插件」里打开它后再试。手机远程用它把电脑的密钥交给系统凭据存储保管。',
  noSecretStore: '本机的系统凭据存储不可用（Linux 上通常是没有密钥环），无法安全保存电脑的密钥，不能开启手机远程。',
  request: '有手机请求接入', requestNote: '对一下手机上显示的核对码，相同才点「信任」。', code: '核对码', trust: '信任', decline: '拒绝', expires: (s: number) => `${s} 秒后作废`,
  blockedNotice: '有手机多次请求接入被拒绝或超时，这台电脑 1 小时内不再接受新手机。', unblock: '解除',
  devices: '已信任的手机', none: '还没有信任过手机。在手机上登录同一学校账号，点这台电脑，按提示在这里确认。',
  connected: '已连接', trusted: '信任于', lastSeen: '最近连接', recent: '最近活动',
  activeNow: (names: string[]) => `远程中：${names.join('、')} 正在连接这台电脑。不是你本人在操作的话，立即移除对应的手机。`,
  activity: '最近操作', activityEvents: { 'phone-connect': '连接', 'phone-disconnect': '断开', 'phone-create': '新建会话', 'phone-prompt': '发消息', 'phone-cancel': '停止回合',
    'phone-approval': '处理审批', 'phone-approval-refused': '想批准只能在电脑上允许的审批，已拒绝', 'phone-question': '回答提问' },
  outcomes: { allowed: '允许', rejected: '拒绝' }, escalation: '⚠ 越出沙箱', remove: '移除', confirm: '确认移除', removeAll: '移除全部手机', confirmAll: '确认移除全部',
  computer: '这台电脑', name: '电脑名称', nameNote: '手机上的电脑列表显示这个名字。', save: '保存', saving: '保存中…', saved: '已保存，手机下次刷新时看到新名字',
  sameName: (count: number) => `已保存。这个账号下还有 ${count} 台同名的电脑，手机上会用标识尾号区分，建议换个名字。`,
  hostId: '电脑标识', hostIdNote: '和手机上「电脑详情」里的标识核对。',
  approvals: '手机发起的任务', approvalsNote: '手机发的任务只进需要审批的会话。只有你确定的工作区，才在这里放开。',
  openWorkspace: '允许跳过审批', noWorkspaces: '还没有工作区。',
  accountChanged: '换了学校账号，之前信任的手机已全部移除；手机需要在新账号下重新信任这台电脑。', auditFailed: '本地审计日志写不进去，请检查数据目录权限。',
  failed: '操作没有成功，请重试', platforms: { android: 'Android', ios: 'iPhone', harmony: '鸿蒙' },
  // 待确认（统一确认中心，计划 §10.4）：手机接入、owner 口令确认和审批按序号处理。
  pending: '待确认', pendingNote: '手机接入、owner 口令确认和审批都列在这里，按序号处理。',
  pendingNone: '现在没有待确认的事项。', pendingIndex: '序号',
  pendingType: { enrollment: '手机接入', 'owner-confirm': 'owner 确认', approval: '审批' },
  pendingPassphrase: 'owner 口令', pendingPassphraseNote: '口令只在点「确认」的那一刻用一次，不会保存。',
  pendingConfirm: '确认', pendingCancel: '取消', pendingExpires: '到期',
  pendingNeedsPassphrase: '需要 owner 口令', pendingNoPassphrase: '不需要口令',
} : {
  intro: 'TokenWorks Mobile signed in with the same school account can follow sessions on this computer, start tasks and answer approvals. Content is end-to-end encrypted; the school relay cannot read it.',
  app: 'USTC phone app', allow: 'Allow the USTC phone app to control this computer', allowNote: 'Phones you trusted can operate this computer while this is on; turning it off disconnects them at once and keeps them trusted. A phone losing its connection never stops a task here.',
  wechat: 'WeChat', wechatIntro: 'Use the assistant on this computer from WeChat.',
  wechatWarning: 'WeChat is maintained by a third party and is less strict than the phone app; for example, it does not stop messages into sessions whose permissions are opened up.',
  wechatOff: { app: 'Phone remote is on, so WeChat remote is off.', off: 'WeChat remote is off.' },
  wechatBack: { app: 'Switch back to WeChat', off: 'Turn on WeChat remote' }, wechatStop: 'Turn off WeChat remote',
  wechatMissing: 'The WeChat plugin is not installed on this computer.', wechatLoading: 'Loading WeChat settings…', wechatBroken: 'WeChat settings could not be shown. Restart TokenWorks to try again; WeChat remote itself is not affected.',
  confirmTitle: { app: 'Turn on phone remote', wechat: 'Switch back to WeChat' },
  confirmNote: {
    app: 'WeChat remote turns off; messages sent from WeChat are no longer handled.',
    wechat: 'Phone remote turns off and the phone app can no longer reach this computer. Trusted phones are kept; switching back needs no new trust.',
  },
  confirmSwitch: 'Confirm', cancel: 'Cancel',
  identityUnreadable: 'This computer\'s remote identity cannot be read (the system keychain is unavailable or was replaced, for example after moving to a new Mac or resetting the keychain). If the keychain is only locked, this recovers once it is unlocked; reset only if it is gone for good.',
  resetIdentity: 'Reset remote identity', confirmReset: 'Confirm reset',
  resetNote: 'Gives this computer a new remote identity: every trusted phone has to be trusted again, and the old computer is removed from the relay. This cannot be undone.',
  notices: {
    'wechat-still-on': 'WeChat could not be turned off right away, so phone remote stayed off to avoid both running. Restart TokenWorks and try again.',
    'wechat-not-started': 'WeChat starts after TokenWorks restarts.',
    'wechat-enabled-elsewhere': 'WeChat was turned on in the Plugins page, so phone remote turned off.',
    'wechat-disabled-elsewhere': 'WeChat was turned off in the Plugins page.',
  },
  states: {
    disabled: '', paused: 'Signed out of USTC Unified Identity, so phone remote is paused. It resumes when the same account signs in again; trusted phones are kept.', connecting: 'Connecting…', online: 'Online', offline: 'Cannot reach the relay; retrying', 'login-required': 'Sign in with USTC Unified Identity first',
    'not-available': 'The school has not opened phone remote for this version yet', 'remote-disabled': 'The school has paused phone remote', blocked: 'The relay refused this computer (account mismatch or blocked)',
    replaced: 'This computer\'s identity was registered elsewhere; stopped', 'host-limit': 'This account already has as many computers using phone remote as the school allows. Remove one first, on a phone (Me → My computers) or with Reset remote identity on another computer, then switch the toggle above off and on again.', hostLimitNamed: (names: string[]) => `This account already has ${names.length} computer${names.length === 1 ? '' : 's'} using phone remote: ${names.join(', ')}. Remove one first, on a phone (Me → My computers) or with Reset remote identity on that computer, then switch the toggle above off and on again.`, error: 'Could not save the device list; remote stopped. Check data folder permissions.',
  },
  missingServices: 'Turn on "Desktop services" in Settings → Built-in plugins, then try again. Phone remote uses it to keep this computer\'s keys in the system credential store.',
  noSecretStore: 'The system credential store is unavailable on this computer (on Linux usually no keyring), so its keys cannot be stored safely and phone remote cannot be turned on.',
  request: 'A phone asks to connect', requestNote: 'Compare the code with the one on the phone; trust only if they match.', code: 'Code', trust: 'Trust', decline: 'Decline', expires: (s: number) => `Expires in ${s}s`,
  blockedNotice: 'A phone was declined or timed out several times; this computer accepts no new phones for an hour.', unblock: 'Lift',
  devices: 'Trusted phones', none: 'No phone trusted yet. Sign in with the same school account on the phone, pick this computer and confirm here.',
  connected: 'Connected', trusted: 'Trusted', lastSeen: 'Last connected', recent: 'Last activity',
  activeNow: (names: string[]) => `Remote in use: ${names.join(', ')} connected to this computer. If this is not you, remove the phone now.`,
  activity: 'Recent operations', activityEvents: { 'phone-connect': 'Connected', 'phone-disconnect': 'Disconnected', 'phone-create': 'New session', 'phone-prompt': 'Sent a message', 'phone-cancel': 'Stopped a turn',
    'phone-approval': 'Answered an approval', 'phone-approval-refused': 'Tried to allow a computer-only approval; refused', 'phone-question': 'Answered a question' },
  outcomes: { allowed: 'allowed', rejected: 'rejected' }, escalation: '⚠ outside the sandbox', remove: 'Remove', confirm: 'Confirm removal', removeAll: 'Remove all phones', confirmAll: 'Confirm removing all',
  computer: 'This computer', name: 'Computer name', nameNote: 'Shown in the phone\'s computer list.', save: 'Save', saving: 'Saving…', saved: 'Saved; phones see it on their next refresh',
  sameName: (count: number) => `Saved. This account has ${count} other computer${count === 1 ? '' : 's'} with the same name; phones tell them apart by the identifier suffix, so consider another name.`,
  hostId: 'Computer identifier', hostIdNote: 'Compare with the identifier under computer details on the phone.',
  approvals: 'Tasks from phones', approvalsNote: 'Phone tasks only go into sessions that ask for approval. Open up only workspaces you are sure about.',
  openWorkspace: 'Allow skipping approvals', noWorkspaces: 'No workspaces yet.',
  accountChanged: 'A different school account signed in, so all trusted phones were removed; phones have to trust this computer again under the new account.', auditFailed: 'The local audit log cannot be written; check data folder permissions.',
  failed: 'That did not work, please try again', platforms: { android: 'Android', ios: 'iPhone', harmony: 'HarmonyOS' },
  pending: 'Waiting for you', pendingNote: 'Phone connections, owner confirmations and approvals are listed here; answer them by number.',
  pendingNone: 'Nothing is waiting for you right now.', pendingIndex: 'No.',
  pendingType: { enrollment: 'Phone connection', 'owner-confirm': 'Owner confirmation', approval: 'Approval' },
  pendingPassphrase: 'Owner passphrase', pendingPassphraseNote: 'The passphrase is used once when you press Confirm and is never stored.',
  pendingConfirm: 'Confirm', pendingCancel: 'Cancel', pendingExpires: 'Expires',
  pendingNeedsPassphrase: 'Needs the owner passphrase', pendingNoPassphrase: 'No passphrase needed',
}

type Text = ReturnType<typeof copy>
// ---- 类型：宿主端 tokenworksRemote 的状态（status()）与界面调用的方法 ----
type RemoteResult<T> = { ok?: boolean, value?: T, error?: { message?: string } } | null | undefined
type Channel = 'app' | 'wechat' | 'off'
interface RemoteStatus { state?: string, reason?: string, hosts?: string[] }
interface RemoteDevice { deviceId: string, name: string, platform: string, connected?: boolean, trustedAt?: number, lastConnectedAt?: number }
interface ActivityEntry { time: number, event: string, escalation?: boolean, toolName?: string, outcome?: string, sessionTitle?: string }
interface Enrollment { deviceId: string, name: string, platform: string, code: string, startedAt: number, expiresAt: number }
interface RemoteState {
  enabled?: boolean, channel?: Channel, name: string, hostId?: string, status?: RemoteStatus
  secretStore?: { available?: boolean, reason?: string }
  wechat?: { present: boolean, enabled?: boolean, managed?: boolean }
  channelNotice?: { code?: string }, auditFailed?: boolean, accountChangedAt?: number
  enrollment?: Enrollment | null, enrollBlockedUntil?: number
  devices: RemoteDevice[], recent?: Record<string, { time: number } | undefined>, activity?: Record<string, ActivityEntry[] | undefined>
}
interface Workspace { id: string, title: string, path: string, open: boolean }
/** 统一确认中心（pending()）的一项：序号从 1 开始，按创建时间排。 */
interface PendingItem {
  index: number, type: 'enrollment' | 'owner-confirm' | 'approval', id: string, kind: string, title: string, detail: string | null
  state: string, createdAt: string, expiresAt: string | null, requiresPassphrase: boolean, source: string | null
}
type Call<T = any> = Promise<RemoteResult<T>>
interface RemoteService {
  status(): Call<RemoteState>, offered(): Call<{ offered?: boolean }>, workspaces(): Call<{ items: Workspace[] }>
  sameNameHosts(name: string): Call<{ names: string[] }>, rename(name: string): Call<RemoteState>
  setChannel(channel: Channel): Call<RemoteState>, resetIdentity(): Call<RemoteState>
  decideEnrollment(deviceId: string, trust: boolean): Call<RemoteState>, clearEnrollBlock(): Call<RemoteState>
  removeDevice(deviceId: string): Call<RemoteState>, removeAllDevices(): Call<RemoteState>
  setWorkspaceOpen(id: string, open: boolean): Call<{ items: Workspace[] }>
  pending(): Call<{ items: PendingItem[], generatedAt: string }>
  confirmPending(index: number, passphrase?: string): Call<{ ok: boolean, type: string, id: string, outcome: string }>
  cancelPending(index: number): Call<{ ok: boolean, type: string, id: string, outcome: string }>
}
/** dsh-wechat 的设置页登记（lib/wechat-section.js）。 */
interface WechatSection { current(): { component: React.ComponentType<{ t: unknown }>, t: unknown } | undefined, subscribe(listener: () => void): () => void }
/** DSH 交给 apply 的上下文里用到的部分（cordis 的 Context，类型不在本仓）。 */
interface PluginContext {
  remote: { $mount(contribution: unknown): Promise<unknown> }
  effect(factory: () => unknown, label?: string): void
  inject(services: string[], callback: (scope: any) => void): void
}

const CSS = `
.tw-remote{color:var(--dsw-alias-label-primary)}
.tw-remote-embed{margin-top:8px}
.tw-remote-intro{margin:0 0 16px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.tw-remote-caption{margin:24px 0 4px;font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.tw-remote-row{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.tw-remote-row:last-child{border-bottom:0}
.tw-remote-label{font-size:14px;line-height:22px}
.tw-remote-note{margin-top:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.tw-remote-alert{margin:8px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-error)}
.tw-remote-muted{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.tw-remote-card{padding:12px 16px;margin-top:12px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.tw-remote-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.tw-remote-card-name{display:flex;align-items:center;gap:8px;min-width:0;font-size:14px;line-height:22px;font-weight:500}
.tw-remote-ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tw-remote-notice{margin:8px 0 0;padding:8px 12px;font-size:12px;line-height:18px;border-radius:var(--dsw-radius-l, 8px);background:var(--dsw-alias-settings-card-fill);border:.5px solid var(--dsw-alias-settings-card-stroke);color:var(--dsw-alias-label-secondary)}
.tw-remote-activity{margin-top:6px}
.tw-remote-activity summary{cursor:pointer}
.tw-remote-activity ul{margin:4px 0 0;padding-left:16px}
.tw-remote-actions{display:flex;gap:8px;flex-shrink:0}
.tw-remote-code{margin:8px 0 4px;font-family:var(--dsw-font-mono, ui-monospace, monospace);font-size:14px;line-height:22px;font-weight:500;letter-spacing:.2em}
.tw-remote-id{font-family:var(--dsw-font-mono, ui-monospace, monospace);font-size:12px;line-height:18px;word-break:break-all;user-select:text}
.tw-remote-danger{color:var(--dsw-alias-label-error)}
.tw-remote-activity li.tw-remote-escalation{color:var(--dsw-alias-label-error)}
.tw-remote-grow{min-width:0}
.tw-remote-form{display:flex;gap:8px;align-items:center;margin-top:6px}
.tw-remote-form > :first-child{flex:1;min-width:0}
.tw-remote-tag{font-size:11px;line-height:17px;font-weight:500;padding:0 6px;border-radius:999px;border:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
`

function useLanguage() {
  const [, tick] = useState(0)
  useEffect(() => {
    const observer = new MutationObserver(() => tick(value => value + 1))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => observer.disconnect()
  }, [])
}

const time = (value: number | string | null | undefined) => value ? new Date(value).toLocaleString(zh() ? 'zh-CN' : 'en', { dateStyle: 'short', timeStyle: 'short' }) : '—'
const grouped = (code: unknown) => String(code ?? '').replace(/^(\d{3})(\d{3})$/, '$1 $2')

/** 远程调用的结果是 {ok, value | error}。 */
async function unwrap<T = any>(promise: Promise<RemoteResult<T>>): Promise<T> {
  const response = await promise
  if (response?.ok !== true) throw Object.assign(new Error(response?.error?.message || copy().failed), { code: response?.error?.message })
  return response.value as T
}

function statusTag(state: RemoteState, text: Text) {
  if (state.status?.state === 'online') return h(Tag, { tone: 'success' }, text.states.online)
  if (state.status?.state === 'connecting') return h(Tag, { tone: 'info' }, text.states.connecting)
  return null
}

function statusLine(state: RemoteState, text: Text) {
  const status: RemoteStatus = state.status ?? {}
  if (status.state === 'unavailable') return status.reason === 'identity-unreadable' ? text.identityUnreadable : status.reason === 'desktop-services-missing' ? text.missingServices : text.noSecretStore
  if (status.state === 'not-available') return status.reason === 'remote-disabled' ? text.states['remote-disabled'] : text.states['not-available']
  if (status.state === 'host-limit' && state.enabled && status.hosts?.length) return text.states.hostLimitNamed(status.hosts)
  if (!state.enabled) {
    if (state.secretStore?.available === false) return state.secretStore.reason === 'desktop-services-missing' ? text.missingServices : text.noSecretStore
    return ''
  }
  return ['online', 'connecting', 'disabled'].includes(status.state as string) ? '' : (text.states as unknown as Record<string, string>)[status.state as string] ?? ''
}

export function RemoteSettings({ remote, wechatSection, part = 'app' }: { remote: RemoteService, wechatSection: WechatSection, part?: 'app' | 'wechat' }) {
  useLanguage()
  const text = copy()
  const [state, setState] = useState<RemoteState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState('')
  const [pendingChannel, setPendingChannel] = useState('')
  const [name, setName] = useState<string | null>(null)
  const [nameMessage, setNameMessage] = useState('')
  const [sameName, setSameName] = useState<string[]>([])
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [pendingItems, setPendingItems] = useState<PendingItem[]>([])
  // owner 口令只存在这一格的输入里，交出去就清空，不进任何存储。
  const [passphrase, setPassphrase] = useState('')
  const [now, setNow] = useState(Date.now())
  const mounted = useRef(true)

  const refresh = async () => {
    try {
      const value = await unwrap(remote.status())
      if (mounted.current) { setState(value); setError('') }
    } catch (failure) { if (mounted.current) setError((failure as Error).message) }
  }
  const refreshPending = async () => {
    try {
      const value = await unwrap(remote.pending())
      if (mounted.current) setPendingItems(value.items)
    } catch { if (mounted.current) setPendingItems([]) }
  }
  useEffect(() => {
    mounted.current = true
    void refresh()
    void refreshPending()
    void unwrap(remote.workspaces()).then(value => mounted.current && setWorkspaces(value.items), () => {})
    // 页面开着时每 2 秒刷新一次：新手机的请求要及时出现，倒计时要走；待确认清单跟着一起刷。
    const timer = setInterval(() => { void refresh(); void refreshPending(); setNow(Date.now()) }, 2000)
    return () => { mounted.current = false; clearInterval(timer) }
  }, [])

  /** 按序号确认或取消一项；口令用完就清空，失败时把宿主给的原因显示出来。 */
  const actPending = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await operation() }
    catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : text.failed) }
    finally {
      setPassphrase('')
      if (mounted.current) setBusy(false)
      void refresh(); void refreshPending()
    }
  }

  const act = async (operation: () => Promise<any>, after?: () => void) => {
    setBusy(true); setError('')
    try { const value = await operation(); if (value && mounted.current) { if (value.items) setWorkspaces(value.items); else setState(value) } after?.() }
    catch (failure: any) {
      setError(failure.code === 'desktop-services-missing' ? text.missingServices : failure.code === 'secret-store-unavailable' ? text.noSecretStore
        : (text.notices as Record<string, string>)[failure.code] ?? failure.message)
      void refresh()
    }
    finally { if (mounted.current) setBusy(false) }
  }

  if (!state) return h('section', { className: 'tw-remote' }, h('style', null, CSS), error ? h('p', { role: 'alert', className: 'tw-remote-alert' }, error) : null)

  const line = statusLine(state, text)
  const enrollment = state.enrollment
  const secondsLeft = enrollment ? Math.max(0, Math.round((enrollment.expiresAt - now) / 1000)) : 0
  const blockedUntil = state.enrollBlockedUntil
  const draft = name ?? state.name
  const saveName = async (event: { preventDefault(): void }) => {
    event.preventDefault()
    if (busy || !draft.trim() || draft === state.name) return
    try { setSameName((await unwrap(remote.sameNameHosts(draft))).names) } catch { setSameName([]) }
    await act(() => unwrap(remote.rename(draft)), () => { setName(null); setNameMessage(text.saved) })
  }

  // 远程控制（§16）：手机 App 和微信最多开一个。channel 是 app / wechat / off；还没定下来时按旧开关算。
  const channel = state.channel ?? (state.enabled ? 'app' : 'off')
  const phoneOn = channel === 'app' && state.enabled
  const wechat = state.wechat ?? { present: false }
  const wechatOn = wechat.enabled === true
  const notice = state.channelNotice?.code && (text.notices as Record<string, string>)[state.channelNotice.code]
  const wechatPending = channel === 'wechat' && wechat.present && wechat.enabled === false
  const switchChannel = (next: Channel) => {
    setPendingChannel('')
    void act(() => unwrap(remote.setChannel(next)))
  }
  // 会停掉另一边的操作先确认（§16.5）；另一边本来就没开就直接做。
  const ask = (next: 'app' | 'wechat') => {
    if (next === 'app' ? wechatOn : phoneOn) setPendingChannel(next)
    else switchChannel(next)
  }
  const confirmCard = (target: 'app' | 'wechat') => pendingChannel === target && h('div', { className: 'tw-remote-card', role: 'alertdialog', 'aria-label': text.confirmTitle[target] },
    h('div', { className: 'tw-remote-card-head' },
      h('div', { className: 'tw-remote-card-name' }, text.confirmTitle[target]),
      h('div', { className: 'tw-remote-actions' },
        h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: busy, onClick: () => setPendingChannel('') }, text.cancel),
        h(Button, { type: 'button', variant: 'primary', size: 'sm', disabled: busy, onClick: () => switchChannel(target) }, text.confirmSwitch))),
    h('div', { className: 'tw-remote-note' }, text.confirmNote[target]))

  return h('section', { className: 'tw-remote', 'data-tokenworks-remote': true },
    h('style', null, CSS),
    notice && h('p', { role: 'status', className: 'tw-remote-alert' }, notice),
    error && h('p', { role: 'alert', className: 'tw-remote-alert' }, error),
    state.auditFailed && h('p', { role: 'alert', className: 'tw-remote-alert' }, text.auditFailed),

    // ── 「远程控制」页：只管 USTC 手机 App（§16.5）──
    part === 'app' && h(React.Fragment, null,
    h('p', { className: 'tw-remote-intro' }, text.intro),
    h('div', { className: 'tw-remote-row' },
      h('div', null,
        h('div', { className: 'tw-remote-label' }, text.allow, ' ', phoneOn ? statusTag(state, text) : null),
        h('div', { className: 'tw-remote-note' }, text.allowNote),
        channel === 'app' && line && h('div', { role: 'status', className: 'tw-remote-alert' }, line)),
      // 打开：微信开着就先确认；关掉：只关手机远程，不动微信（app 状态下微信本来就是停的）。
      h(Switch, { checked: phoneOn || pendingChannel === 'app', label: text.allow, disabled: busy, onChange: (next: boolean) => { if (next) ask('app'); else if (pendingChannel === 'app') setPendingChannel(''); else switchChannel('off') } })),
    confirmCard('app'),
    // 待确认（统一确认中心，计划 §10.4）：手机接入、owner 口令确认和审批按序号列出来，口令只在这一刻用。
    h('div', { className: 'tw-remote-caption' }, text.pending),
    h('p', { className: 'tw-remote-note' }, text.pendingNote),
    h('label', { className: 'tw-remote-label', htmlFor: 'tw-remote-owner-passphrase' }, text.pendingPassphrase),
    h('div', { className: 'tw-remote-form' },
      h(Input, { id: 'tw-remote-owner-passphrase', type: 'password', autoComplete: 'off', value: passphrase, 'aria-label': text.pendingPassphrase,
        onChange: (event: { target: { value: string } }) => setPassphrase(event.target.value) })),
    h('div', { className: 'tw-remote-note' }, text.pendingPassphraseNote),
    pendingItems.length === 0 && h('p', { className: 'tw-remote-muted' }, text.pendingNone),
    pendingItems.map(item => h('div', { key: `${item.type}:${item.id}`, className: 'tw-remote-card' },
      h('div', { className: 'tw-remote-card-head' },
        h('div', { className: 'tw-remote-card-name' },
          h(Tag, { tone: 'neutral' }, `${text.pendingIndex} ${item.index}`),
          h('span', { className: 'tw-remote-ellipsis', title: item.title }, `${text.pendingType[item.type]} · ${item.title}`)),
        h('div', { className: 'tw-remote-actions' },
          h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void actPending(() => unwrap(remote.cancelPending(item.index))) } }, text.pendingCancel),
          h(Button, { type: 'button', variant: 'primary', size: 'sm', disabled: busy, onClick: () => { void actPending(() => unwrap(remote.confirmPending(item.index, passphrase || undefined))) } }, text.pendingConfirm))),
      item.detail && h('div', { className: 'tw-remote-note tw-remote-ellipsis', title: item.detail }, item.detail),
      h('div', { className: 'tw-remote-muted' },
        `${text.pendingExpires} ${time(item.expiresAt)} · ${item.requiresPassphrase ? text.pendingNeedsPassphrase : text.pendingNoPassphrase}`))),
    // 身份读不出来：只有用户点了才重置（§9.2），点之前写清后果。
    channel === 'app' && state.status?.reason === 'identity-unreadable' && (confirming === 'reset'
      ? h('div', { className: 'tw-remote-card', role: 'alertdialog', 'aria-label': text.resetIdentity },
        h('div', { className: 'tw-remote-card-head' },
          h('div', { className: 'tw-remote-card-name' }, text.resetIdentity),
          h('div', { className: 'tw-remote-actions' },
            h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: busy, onClick: () => setConfirming('') }, text.cancel),
            h(Button, { type: 'button', variant: 'outline', size: 'sm', className: 'tw-remote-danger', disabled: busy, onClick: () => { setConfirming(''); void act(() => unwrap(remote.resetIdentity())) } }, text.confirmReset))),
        h('div', { className: 'tw-remote-note' }, text.resetNote))
      : h('div', { className: 'tw-remote-row' },
        h('div', { className: 'tw-remote-note' }, text.resetNote),
        h(Button, { type: 'button', variant: 'outline', size: 'sm', className: 'tw-remote-danger', disabled: busy, onClick: () => setConfirming('reset') }, text.resetIdentity))),
    // 换账号的提示只在一周内显示（§9.6）。
    channel === 'app' && state.accountChangedAt! > 0 && Date.now() - state.accountChangedAt! < 7 * 86_400_000 && h('p', { className: 'tw-remote-muted' }, text.accountChanged),
    channel === 'app' && h(React.Fragment, null,

    // 新手机的请求：只在这里点，通知里没有「信任」按钮（§9.4）。
    enrollment && h('div', { className: 'tw-remote-card', role: 'alertdialog', 'aria-label': text.request },
      h('div', { className: 'tw-remote-card-head' },
        h('div', { className: 'tw-remote-card-name' }, h('span', { className: 'tw-remote-ellipsis', title: enrollment.name }, enrollment.name), h(Tag, { tone: 'warning' }, (text.platforms as Record<string, string>)[enrollment.platform] ?? enrollment.platform)),
        h('div', { className: 'tw-remote-actions' },
          h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void act(() => unwrap(remote.decideEnrollment(enrollment.deviceId, false))) } }, text.decline),
          h(Button, { type: 'button', variant: 'primary', size: 'sm', disabled: busy, onClick: () => { void act(() => unwrap(remote.decideEnrollment(enrollment.deviceId, true))) } }, text.trust))),
      h('div', { className: 'tw-remote-note' }, text.requestNote),
      h('div', { className: 'tw-remote-code', 'aria-label': `${text.code} ${enrollment.code}` }, `${text.code} ${grouped(enrollment.code)}`),
      h('div', { className: 'tw-remote-muted' }, `${time(enrollment.startedAt)} · ${text.expires(secondsLeft)}`)),
    blockedUntil! > 0 && h('div', { className: 'tw-remote-row' },
      h('div', { className: 'tw-remote-note' }, text.blockedNotice),
      h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: busy, onClick: () => { void act(() => unwrap(remote.clearEnrollBlock())) } }, text.unblock)),

    h('div', { className: 'tw-remote-caption' }, text.devices),
    // 远程中：哪几台手机正连着（remote-trust.md §4.4，评审中 4）。
    state.devices.some(device => device.connected) && h('div', { className: 'tw-remote-notice', role: 'status' },
      text.activeNow(state.devices.filter(device => device.connected).map(device => device.name))),
    state.devices.length === 0 && h('p', { className: 'tw-remote-muted' }, text.none),
    state.devices.map(device => h('div', { key: device.deviceId, className: 'tw-remote-card' },
      h('div', { className: 'tw-remote-card-head' },
        h('div', { className: 'tw-remote-card-name' },
          h('span', { className: 'tw-remote-ellipsis', title: device.name }, device.name),
          h(Tag, { tone: 'neutral' }, (text.platforms as Record<string, string>)[device.platform] ?? device.platform),
          device.connected && h(Tag, { tone: 'success' }, text.connected)),
        confirming === device.deviceId
          ? h(Button, { type: 'button', variant: 'outline', size: 'sm', className: 'tw-remote-danger', disabled: busy, onClick: () => { setConfirming(''); void act(() => unwrap(remote.removeDevice(device.deviceId))) } }, text.confirm)
          : h(Button, { type: 'button', variant: 'outline', size: 'sm', className: 'tw-remote-danger', disabled: busy, onClick: () => setConfirming(device.deviceId) }, text.remove)),
      h('div', { className: 'tw-remote-muted' },
        `${text.trusted} ${time(device.trustedAt)} · ${text.lastSeen} ${time(device.lastConnectedAt)}`,
        state.recent?.[device.deviceId] ? ` · ${text.recent} ${time(state.recent[device.deviceId]!.time)}` : ''),
      state.activity?.[device.deviceId]?.length! > 0 && h('details', { className: 'tw-remote-activity' },
        h('summary', { className: 'tw-remote-muted' }, text.activity),
        // 越出沙箱的申请（审计 M-2(a)）单独标出来，带工具名；手机批准的这类审批用醒目的颜色。
        h('ul', null, state.activity![device.deviceId]!.map((entry, index) => h('li', { key: index, className: entry.escalation ? 'tw-remote-muted tw-remote-escalation' : 'tw-remote-muted' },
          [time(entry.time), (text.activityEvents as Record<string, string>)[entry.event] ?? entry.event, entry.escalation ? text.escalation : '', entry.toolName ?? '',
            entry.outcome ? (text.outcomes as Record<string, string>)[entry.outcome] ?? entry.outcome : '', entry.sessionTitle ?? ''].filter(Boolean).join(' · '))))))),
    state.devices.length > 1 && h('div', { className: 'tw-remote-row' },
      h('span'),
      confirming === '*'
        ? h(Button, { type: 'button', variant: 'outline', size: 'sm', className: 'tw-remote-danger', disabled: busy, onClick: () => { setConfirming(''); void act(() => unwrap(remote.removeAllDevices())) } }, text.confirmAll)
        : h(Button, { type: 'button', variant: 'outline', size: 'sm', className: 'tw-remote-danger', disabled: busy, onClick: () => setConfirming('*') }, text.removeAll)),

    // 电脑名称：表单保存，和上面的开关分开（SETTINGS-UI §5）。
    h('div', { className: 'tw-remote-caption' }, text.computer),
    h('form', { onSubmit: saveName },
      h('label', { className: 'tw-remote-label', htmlFor: 'tw-remote-name' }, text.name),
      h('div', { className: 'tw-remote-form' },
        h(Input, { id: 'tw-remote-name', value: draft, maxLength: 64, 'aria-label': text.name, onChange: (event: { target: { value: string } }) => { setName(event.target.value); setNameMessage(''); setSameName([]) } }),
        h(Button, { type: 'submit', variant: 'outline', size: 'sm', disabled: busy || !draft.trim() || draft === state.name }, busy ? text.saving : text.save)),
      // 同名只提示、不阻止（§9.7）：和「已保存」合成一句，用普通说明的样式，不用错误色，免得看成保存失败。
      h('div', { role: 'status', className: 'tw-remote-note' }, sameName.length > 0 && nameMessage ? text.sameName(sameName.length) : nameMessage || text.nameNote)),
    state.hostId && h('div', { className: 'tw-remote-row' },
      h('div', null,
        h('div', { className: 'tw-remote-label' }, text.hostId),
        h('div', { className: 'tw-remote-id', title: state.hostId }, state.hostId),
        h('div', { className: 'tw-remote-note' }, text.hostIdNote))),

    // §8.2：按工作区放开「手机发起的任务必须走审批」。默认都不放开。
    h('div', { className: 'tw-remote-caption' }, text.approvals),
    h('p', { className: 'tw-remote-note' }, text.approvalsNote),
    workspaces.length === 0 && h('p', { className: 'tw-remote-muted' }, text.noWorkspaces),
    workspaces.map(workspace => h('div', { key: workspace.id, className: 'tw-remote-row' },
      h('div', { className: 'tw-remote-grow' },
        h('div', { className: 'tw-remote-label tw-remote-ellipsis', title: workspace.title }, workspace.title),
        h('div', { className: 'tw-remote-muted tw-remote-ellipsis', title: workspace.path }, workspace.path)),
      h(Switch, { checked: workspace.open, label: `${text.openWorkspace}：${workspace.title}`, disabled: busy, onChange: (next: boolean) => { void act(() => unwrap(remote.setWorkspaceOpen(workspace.id, next))) } })))),),

    // ── 「微信控制」页：微信开着就是 dsh-wechat 自己的设置，停着是我们补的占位（§16.6）──
    part === 'wechat' && h(React.Fragment, null,
      h('p', { className: 'tw-remote-intro' }, text.wechatIntro, ' ', text.wechatWarning),
      !wechat.present ? h('p', { className: 'tw-remote-muted' }, text.wechatMissing) : wechatOn
        ? h(React.Fragment, null,
          h('div', { className: 'tw-remote-row' },
            h('span'),
            h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: busy || !wechat.managed, onClick: () => switchChannel('off') }, text.wechatStop)),
          h(WechatPanel, { wechatSection, text }))
        : h(React.Fragment, null,
          h('div', { className: 'tw-remote-row' },
            h('div', { className: 'tw-remote-note' }, wechatPending ? text.notices['wechat-not-started'] : text.wechatOff[phoneOn ? 'app' : 'off']),
            h(Button, { type: 'button', variant: phoneOn ? 'outline' : 'primary', size: 'sm', disabled: busy || !wechat.managed, onClick: () => ask('wechat') }, text.wechatBack[phoneOn ? 'app' : 'off'])),
          confirmCard('wechat'))))
}

/** 微信的设置出错时只坏这一块，不连累上面的手机远程。 */
class WechatBoundary extends React.Component<{ text: Text, children?: React.ReactNode }, { failed: boolean }> {
  constructor(props: { text: Text, children?: React.ReactNode }) { super(props); this.state = { failed: false } }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? h('p', { className: 'tw-remote-muted' }, this.props.text.wechatBroken) : this.props.children }
}

/**
 * 把 dsh-wechat 自己注册的设置页原样画在这里（§16.6）：不改它的源码。它的组件只要一个 t（按它的词典命名空间绑定）。
 * 微信刚被启用时它的界面还没载入，先显示「正在载入」。
 */
function WechatPanel({ wechatSection, text }: { wechatSection: WechatSection, text: Text }) {
  const entry = React.useSyncExternalStore(wechatSection.subscribe, wechatSection.current)
  if (!entry) return h('p', { className: 'tw-remote-muted' }, text.wechatLoading)
  return h('div', { className: 'tw-remote-embed', 'data-tokenworks-remote-wechat': true },
    h(WechatBoundary, { text }, h(entry.component, { t: entry.t })))
}

export const inject = ['slots', 'remote', 'locale']

export async function apply(ctx: PluginContext) {
  const unmount = await ctx.remote.$mount(descriptors)
  ctx.effect(() => unmount, 'tokenworks-remote: remote descriptors')
  // 托盘或桌宠里点开「手机远程」的通知：打开「远程控制」页（只打开页面，不做操作）。
  ctx.inject(['notificationActions', 'slots'], (scope: any) => {
    scope.effect(() => scope.notificationActions.register('tokenworks-remote', async () => {
      const settings = scope.slots.entries?.('sidebar.settings')?.[0]?.store?.create?.()
      if (!settings?.actions?.openSection) return false
      settings.actions.openSection('tokenworks-remote')
    }), 'tokenworks-remote: notification actions')
  })
  ctx.inject(['remote.tokenworksRemote'], (scope: any) => {
    const remote: RemoteService = scope.remote.tokenworksRemote
    // 能读插槽账本才能把 dsh-wechat 的设置画进「微信控制」。
    const canEmbed = typeof scope.slots.entries === 'function' && typeof scope.slots.subscribe === 'function' && typeof scope.locale?.bind === 'function'
    const wechatSection: WechatSection = canEmbed ? wechatSectionSource(scope.slots, scope.locale) : { current: () => undefined, subscribe: () => () => {} }
    // 学校开放之前两页都不显示（负责人 2026-11-27 定）：取配置里有 remote 或者远程已经开着，才注册。
    // 「微信控制」（id tokenworks-wechat）紧挨在「远程控制」下面，替代导航里 dsh-wechat 自己的「微信」一项：
    // 微信停用时它自己的页面没了，导航位置也不能空，所以这一项由我们注册，开着时里面画它的设置（§16.6）。
    const pages = new Map<string, { dispose(): void }>()
    const page = (id: string, label: () => string, part: 'app' | 'wechat', visible: boolean) => {
      if (visible && !pages.has(id)) {
        pages.set(id, scope.plugin({
          name: `tokenworks-remote-settings-${part}`,
          apply: (inner: any) => {
            inner.slots.inject('settings.section', () => inner.slots.register({
              name: 'settings.section', id, order: part === 'app' ? 16 : 17, label, inject: () => ({ remote, wechatSection, part }),
            }, RemoteSettings))
            // 排序服务由 tokenworks-desktop 提供，可能比这里晚到；等它到了再隐藏原来的「微信」，这一页撤掉时自动恢复。
            if (part === 'wechat') inner.inject(['settingsSectionOrder'], (order: any) => order.effect(() => order.settingsSectionOrder.hide?.('wechat') ?? (() => {}), 'tokenworks-remote: WeChat control replaces the WeChat entry'))
          },
        }))
      } else if (!visible && pages.has(id)) { pages.get(id)!.dispose(); pages.delete(id) }
    }
    const show = (visible: boolean, wechatPresent: boolean) => {
      page('tokenworks-remote', () => (zh() ? '远程控制' : 'Remote control'), 'app', visible)
      // 读不了插槽账本（官方改了接口）就不接管，微信照旧是它自己的一项。
      page('tokenworks-wechat', () => (zh() ? '微信控制' : 'WeChat control'), 'wechat', visible && wechatPresent && canEmbed)
    }
    const check = async () => {
      let offered: boolean
      try { offered = (await unwrap(remote.offered())).offered === true } catch { return /* 取不到就保持现状 */ }
      // 状态取不到只影响「微信控制」一页，「远程控制」照样出来（页面里会显示错误）。
      let wechatPresent = false
      if (offered) try { wechatPresent = (await unwrap(remote.status())).wechat?.present === true } catch { /* 当作没装微信 */ }
      show(offered, wechatPresent)
    }
    void check()
    const timer = setInterval(() => { void check() }, 5 * 60_000)
    scope.effect(() => () => { clearInterval(timer); for (const entry of pages.values()) entry.dispose(); pages.clear() }, 'tokenworks-remote: settings page')
    scope.effect(() => scope.remote.$on('credentials/reference-updated', () => { void check() }), 'tokenworks-remote: account changes')
  })
}
