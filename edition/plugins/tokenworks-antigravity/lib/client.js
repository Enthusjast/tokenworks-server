// “插件 → Antigravity”设置与登录页面。手写，不经打包：react、zod 和界面组件由应用的 ModuleLoader 提供。
window.__ModuleLoader__.load({ id: '@ustc/tokenworks-antigravity-pilot', factory: require => {
  const React = require('react')
  const { z } = require('zod')
  const { Button, StateDot, Switch } = require('@deepseek-ai/dsh-client-ui-primitives')
  const h = React.createElement

  const NS = 'tokenworksAntigravity'
  const INSTALL_URL = 'https://antigravity.google/docs/cli/reference'
  const TERMS_URL = 'https://policies.google.com/terms'
  const POLL_MS = 1500

  // 与 lib/typert-schemas.js 保持完全一致，由单测核对。
  const PACKAGE = '@ustc/tokenworks-antigravity-pilot'
  const schema = z.unknown()
  const codec = (name, s) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${PACKAGE}#${name}`, schema: s })
  const parameter = (name, s) => ({ name, wire: name, source: 'json', codec: codec(name, s) })
  const parameters = {
    setModel: [parameter('id', z.string().min(1).max(200)), parameter('enabled', z.boolean()), parameter('agreed', z.boolean())],
  }
  const result = codec('AntigravityState', schema)
  const descriptors = ['status', 'signIn', 'signInWithTerminal', 'agree', 'turnOff', 'refreshModels', 'setModel', 'quota', 'installCli'].map(method => ({
    id: `${PACKAGE}#tokenworksAntigravity/${method}`,
    service: 'tokenworksAntigravity',
    namespace: 'tokenworksAntigravity',
    method,
    parameters: parameters[method] ?? [],
    result,
    invocation: { kind: 'direct' },
    sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },
  }))

  const zh = {
    title: 'Antigravity',
    summary: '使用你本机自行安装的官方 Antigravity CLI（agy）与个人额度，在模型列表或旁问中使用 Antigravity 模型。',
    credits: '使用你自己的 Google 账号与个人 Antigravity 额度。',
    offTitle: '未开启',
    offText: '连接你本机已安装的官方 Antigravity CLI 并登录后即可使用。',
    noticeTitle: '开启前请先看',
    noticeScope: '本插件仅面向账号归属地在 Antigravity 支持地区、年满 18 岁、使用个人额度的用户自选开启。',
    noticeSent: '你确认发送的内容，以及选用 Antigravity 模型时的对话内容，将发送至 Google（适用 Google 消费者服务条款）。',
    noticeDegraded: '当前隔离等级为 degraded：agy CLI 启动期无法完全禁用内置联网与子代理，一旦检测到这类活动就立即停止回答，请勿发送涉密或未公开研究数据。两条路径都不传入工作区：ask_antigravity 旁问不提供任何工具；在模型列表里选用 Antigravity 模型时，词元工坊会经本机 127.0.0.1 工具桥提供除邮件、微信、本地记忆和旁问之外的工具，调用仍由词元工坊确认并执行。',
    noticeTerms: '登录与认证完全由官方 agy CLI 自身完成，词元工坊绝不读取你的系统钥匙串或 OAuth 凭据。',
    terms: '查看 Google 服务条款',
    signIn: '同意并连接登录',
    useTerminal: '在终端登录（agy login）',
    missingTitle: '没有找到官方 Antigravity CLI（agy）',
    missingText: '点“一键下载并安装”即可下载经校验的官方锁定版本（不改 PATH）；也可以自行安装后点“重新检查”。',
    missingManualText: '当前平台暂未内置自动下载包，请按官方文档自行安装后点“重新检查”。',
    installNow: '一键下载并安装',
    downloading: '正在下载官方包（{pct}%）…',
    unpacking: '正在校验并安装…',
    installFailed: '自动安装失败，请重试或前往官网手动安装。',
    install: '查看官方 CLI 文档',
    check: '重新检查',
    signingTitle: '正在登录 Antigravity',
    signingBrowserText: '请打开 Google 登录页。远程访问时，如回调指向 localhost，请将对应端口通过 SSH 转发到服务器。',
    openLogin: '打开 Google 登录页',
    signingWaitingLinkText: '正在准备 Google 登录链接，请稍候…',
    openPageAgain: '再次打开登录页',
    switchToTerminal: '改用终端登录',
    commandText: '请在终端运行下面的命令完成 `agy login` 登录，完成后这里会自动更新。',
    openAgain: '重新生成命令',
    copy: '复制命令',
    copied: '已复制',
    cancel: '取消',
    signInFailed: '登录未完成或登录状态验证失败，请重试或改用终端登录。',
    onTitle: '已登录',
    onText: '打开下面的模型，就能在对话的模型列表里选用；也可以在对话里使用 ask_antigravity 旁问工具（每次外发都会先由你确认）。',
    runningTitle: '正在回答',
    runningText: 'Antigravity 正在处理当前请求，可以在对话中随时停止。',
    turnOff: '关闭并断开连接',
    turnOffHint: '会关闭词元工坊里的 Antigravity 开关并清除已保存的模型配置；你平时单独使用的 agy CLI 与系统钥匙串不受影响。',
    expiredTitle: '登录已过期',
    expiredText: '请重新登录你的 Antigravity 账号后继续使用。',
    signInAgain: '同意并重新登录',
    modelsTitle: '在模型列表中显示',
    refreshModels: '刷新模型',
    refreshing: '正在读取模型…',
    noModels: '还没有读到模型，点“刷新模型”再试。',
    refreshFailed: '没有读到最新的模型，请稍后再试。',
    enabledCount: '已打开 {count} 个',
    nameColumn: '模型',
    effortHint: '支持思考强度的模型可在对话的模型列表里选择档位（Low / Medium / High / Extra）。',
    quotaTitle: '额度（agy usage）',
    quotaBucket: '{name}：剩余 {percent}%',
    refresh: '刷新',
    reading: '正在读取额度…',
    quotaFailed: '暂时读不到额度。',
    agreeTitle: '在模型列表中开启 Antigravity 前请先看',
    agreeWhole: '选用后，该对话的文本内容将发送至 Google（消费者服务条款），并使用你的个人 Antigravity 额度。',
    agreeIsolated: '词元工坊不向 Antigravity 传入工作区文件，也不提供邮件、微信、本地记忆与旁问工具；其余工具经本机工具桥提供。',
    agree: '同意并打开',
    notNow: '暂不',
    loading: '正在读取状态…',
    failed: '操作没有成功，请再试一次。',
    offline: '读不到 Antigravity 的状态，正在重试。',
  }

  const en = {
    title: 'Antigravity',
    summary: 'Use your own installed official Antigravity CLI (agy) and personal quota from the model list or via ask_antigravity.',
    credits: 'Uses your own Google account and personal Antigravity quota.',
    offTitle: 'Off',
    offText: 'Connect your installed official Antigravity CLI and sign in to start using it.',
    noticeTitle: 'Read this before enabling',
    noticeScope: 'Opt-in only for users in Antigravity-supported regions, age 18+, using personal quota.',
    noticeSent: 'Confirmed prompts and messages sent to Antigravity models go to Google under the Google Consumer Terms of Service.',
    noticeDegraded: 'Current isolation level is degraded: built-in web search and subagents cannot be fully disabled at startup in agy CLI, and any such activity stops the reply at once. Never send classified or unpublished data. Neither path passes your workspace: ask_antigravity offers no tools, while picking an Antigravity model from the model list lets TokenWorks offer its tools through a local 127.0.0.1 tool bridge (excluding email, WeChat, local memory and side-question tools); calls are still confirmed and run by TokenWorks.',
    noticeTerms: 'Authentication is handled solely by the official agy CLI; TokenWorks never reads your OS keychain or OAuth tokens.',
    terms: 'Read Google Terms of Service',
    signIn: 'Agree and sign in',
    useTerminal: 'Sign in with Terminal (agy login)',
    missingTitle: 'Official Antigravity CLI (agy) not found',
    missingText: 'Click Download & install to fetch the checksum-verified official release (no PATH changes), or install it yourself and choose Check again.',
    missingManualText: 'Automatic download is unavailable on this platform. Install the official CLI manually and choose Check again.',
    installNow: 'Download & install',
    downloading: 'Downloading official package ({pct}%)…',
    unpacking: 'Verifying checksum and installing…',
    installFailed: 'Automatic install did not finish. Try again or install manually.',
    install: 'Official CLI documentation',
    check: 'Check again',
    signingTitle: 'Signing in to Antigravity',
    signingBrowserText: 'Open the Google sign-in page. For a remote localhost callback, forward its port to the server over SSH.',
    openLogin: 'Open Google sign-in page',
    signingWaitingLinkText: 'Preparing Google sign-in link…',
    openPageAgain: 'Open sign-in page again',
    switchToTerminal: 'Use terminal instead',
    commandText: 'Run the command below in a terminal to complete `agy login`. This page updates automatically.',
    openAgain: 'Regenerate command',
    copy: 'Copy command',
    copied: 'Copied',
    cancel: 'Cancel',
    signInFailed: 'Sign-in did not complete or could not be verified. Please try again or use terminal sign-in.',
    onTitle: 'Signed in',
    onText: 'Turn on a model below to pick it from the chat model list, or use ask_antigravity for per-call confirmed side-questions.',
    runningTitle: 'Answering',
    runningText: 'Antigravity is currently answering a request. You can stop it in the chat.',
    turnOff: 'Turn off and disconnect',
    turnOffHint: 'Turns off Antigravity in TokenWorks and clears saved model toggles. Your standalone agy CLI and OS keychain are not affected.',
    expiredTitle: 'Sign-in expired',
    expiredText: 'Sign in again to keep using Antigravity.',
    signInAgain: 'Agree and sign in again',
    modelsTitle: 'Show in the model list',
    refreshModels: 'Refresh models',
    refreshing: 'Loading models…',
    noModels: 'No models loaded yet. Choose “Refresh models” to try again.',
    refreshFailed: 'Could not load the latest models. Try again later.',
    enabledCount: '{count} on',
    nameColumn: 'Model',
    effortHint: 'Models with thinking levels can be adjusted in the chat model picker (Low / Medium / High / Extra).',
    quotaTitle: 'Quota (agy usage)',
    quotaBucket: '{name}: {percent}% remaining',
    refresh: 'Refresh',
    reading: 'Loading quota…',
    quotaFailed: 'Quota is temporarily unavailable.',
    agreeTitle: 'Read this before turning on Antigravity models',
    agreeWhole: 'Messages sent to this model go to Google under Google Consumer Terms of Service and use your personal Antigravity quota.',
    agreeIsolated: 'TokenWorks does not pass your workspace files to Antigravity and does not offer email, WeChat, local memory or side-question tools; other tools are offered through the local tool bridge.',
    agree: 'Agree and turn on',
    notNow: 'Not now',
    loading: 'Checking status…',
    failed: 'That did not work. Please try again.',
    offline: 'Cannot read Antigravity status. Trying again.',
  }

  const label = token => `var(--dsw-alias-label-${token})`
  const text = { margin: 0, fontSize: 13, lineHeight: '20px', color: label('secondary') }
  const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }
  const fill = (template, values) => Object.entries(values).reduce((done, [key, value]) => done.replace(`{${key}}`, value), template)

  function Notice({ t, title = 'noticeTitle', lines = ['noticeScope', 'noticeSent', 'noticeDegraded', 'noticeTerms'], children }) {
    return h('section', {
      'data-antigravity-notice': '',
      'aria-label': t(title),
      style: {
        padding: '12px 16px',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-state-warn-primary)',
        background: 'var(--dsw-alias-state-warn-tertiary)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      },
    },
      h('div', { style: row }, h(StateDot, { state: 'warning' }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 600, color: label('primary') } }, t(title))),
      h('ul', { style: { margin: 0, paddingInlineStart: 20, display: 'flex', flexDirection: 'column', gap: 4 } },
        ...lines.map(key => h('li', { key, style: { ...text, color: label('primary') } }, t(key)))),
      h('a', { href: TERMS_URL, target: '_blank', rel: 'noopener noreferrer', style: { ...text, color: 'var(--dsw-alias-link)', alignSelf: 'flex-start' } }, t('terms')),
      children)
  }

  function Quota({ t, quota, busy, actions }) {
    const groups = quota?.status === 'ok' && Array.isArray(quota.groups) ? quota.groups : []
    return h('section', { 'data-antigravity-quota': '', 'aria-label': t('quotaTitle'), style: { display: 'flex', flexDirection: 'column', gap: 4 } },
      h('div', { style: { ...row, justifyContent: 'space-between' } },
        h('strong', { style: { fontSize: 13, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t('quotaTitle')),
        h(Button, { variant: 'ghost', size: 'sm', disabled: busy || quota === undefined, onClick: actions.refreshQuota }, t(quota === undefined ? 'reading' : 'refresh'))),
      groups.length > 0
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            ...groups.map(group => h('div', { key: group.name, style: row },
              h('strong', { style: { ...text, fontSize: 12, color: label('primary') } }, group.name),
              ...group.buckets.map(bucket => {
                const pct = Math.round((bucket.remainingFraction ?? 0) * 100)
                const level = pct <= 5 ? 'error' : pct <= 20 ? 'warning' : 'done'
                return h('span', { key: bucket.id, style: { ...row, gap: 4 } },
                  level === 'done' ? null : h(StateDot, { state: level }),
                  h('span', { style: { ...text, fontSize: 12, fontVariantNumeric: 'tabular-nums' } }, fill(t('quotaBucket'), { name: bucket.window, percent: pct })))
              }))))
        : quota ? h('p', { style: text }, t('quotaFailed')) : null)
  }

  function Models({ t, now, busy, asking, actions }) {
    const rows = now.models ?? []
    return h('section', { 'aria-label': t('modelsTitle'), style: { display: 'flex', flexDirection: 'column', gap: 8 } },
      h('div', { style: { ...row, justifyContent: 'space-between' } },
        h('div', { style: row },
          h('strong', { style: { fontSize: 13, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t('modelsTitle')),
          rows.length ? h('span', { style: { ...text, fontSize: 12, color: label('tertiary') } }, fill(t('enabledCount'), { count: rows.filter(m => m.enabled).length })) : null),
        h(Button, { variant: 'ghost', size: 'sm', disabled: busy || now.refreshing, onClick: actions.refreshModels }, t(now.refreshing ? 'refreshing' : 'refreshModels'))),
      asking ? h(Notice, { t, title: 'agreeTitle', lines: ['agreeWhole', 'agreeIsolated', 'noticeDegraded'] },
        h('div', { style: row },
          h(Button, { variant: 'primary', disabled: busy, onClick: actions.agree }, t('agree')),
          h(Button, { variant: 'ghost', disabled: busy, onClick: actions.decline }, t('notNow')))) : null,
      rows.length
        ? h('ul', { style: { listStyle: 'none', margin: 0, padding: 0, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8 } },
            h('li', { key: '', 'aria-hidden': true, style: { display: 'flex', alignItems: 'center', gap: 12, padding: '6px 12px' } },
              h('span', { style: { ...text, fontSize: 12, flex: 1, color: label('tertiary') } }, t('nameColumn'))),
            ...rows.map(model => h('li', { key: model.id, style: { display: 'flex', alignItems: 'center', gap: 12, padding: '6px 12px', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
              h('span', { style: { ...text, flex: 1, minWidth: 0, overflowWrap: 'anywhere', color: label('primary') } }, model.name),
              h('span', { style: { width: 36, flexShrink: 0, display: 'flex', justifyContent: 'flex-end' } },
                h(Switch, { checked: model.enabled, label: model.name, disabled: busy, onChange: on => actions.setModel(model.id, on) })))))
        : now.refreshing ? null : h('p', { style: text }, t(now.refreshFailed ? 'refreshFailed' : 'noModels')),
      rows.length && rows.some(m => m.efforts?.length) ? h('p', { style: { ...text, fontSize: 12 } }, t('effortHint')) : null,
      now.refreshFailed && rows.length ? h('p', { role: 'alert', style: text }, t('refreshFailed')) : null)
  }

  function AntigravityView({ t, now, busy, error, copied, asking, quota, actions }) {
    if (!now) return h('p', { style: text, role: 'status' }, t(error ?? 'loading'))
    const button = (key, onClick, variant = 'outline') => h(Button, { key, variant, disabled: busy, onClick }, t(key))
    const panel = (dot, title, body, buttons, extra) => h('div', { 'data-antigravity-state': now.state, style: { display: 'flex', flexDirection: 'column', gap: 12 } },
      h('div', { role: 'status', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('div', { style: row }, h(StateDot, { state: dot }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t(title))),
        h('p', { style: text }, t(body))),
      extra,
      buttons.length ? h('div', { style: row }, ...buttons) : null,
      error ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t(error)) : null,
      now.signedIn ? h('p', { style: { ...text, fontSize: 12 } }, t('turnOffHint')) : null,
      h('p', { style: { ...text, fontSize: 12, color: label('tertiary') } }, t('credits')))

    switch (now.state) {
      case 'missing': {
        const inst = now.install
        const stage = inst?.stage
        const title = stage === 'downloading'
          ? fill(t('downloading'), { pct: inst.percent ?? 0 })
          : stage === 'unpacking'
            ? t('unpacking')
            : t('missingTitle')
        const body = inst?.failed ? t('installFailed') : t(inst ? 'missingText' : 'missingManualText')
        return h('div', { 'data-antigravity-state': now.state, style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('div', { role: 'status', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h('div', { style: row }, h(StateDot, { state: stage ? 'ongoing' : 'warning' }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, title)),
            h('p', { style: text }, body)),
          h('div', { style: row },
            ...[
              inst && !stage && button('installNow', actions.install, 'primary'),
              h('a', { key: 'install', href: INSTALL_URL, target: '_blank', rel: 'noopener noreferrer', style: { ...text, color: 'var(--dsw-alias-link)', marginInlineEnd: 4 } }, t('install')),
              button('check', actions.check),
              now.signedIn && button('turnOff', actions.turnOff),
            ].filter(Boolean)),
          error ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t(error)) : null,
          h('p', { style: { ...text, fontSize: 12, color: label('tertiary') } }, t('credits')))
      }
      case 'signing':
        if (now.via === 'browser') {
          return panel('ongoing', 'signingTitle', now.link ? 'signingBrowserText' : 'signingWaitingLinkText', [
            now.loginURL ? h('a', { key: 'login', href: now.loginURL, target: '_blank', rel: 'noopener noreferrer', style: { ...text, color: 'var(--dsw-alias-link)' } }, t('openLogin'))
              : now.link && button('openPageAgain', actions.signIn, 'primary'),
            button('switchToTerminal', actions.signInWithTerminal),
            button('cancel', actions.turnOff, 'ghost'),
          ].filter(Boolean))
        }
        return panel('ongoing', 'signingTitle', 'commandText', [
          now.command && button(copied ? 'copied' : 'copy', actions.copy, 'primary'),
          button('openAgain', actions.signInWithTerminal),
          button('cancel', actions.turnOff, 'ghost'),
        ].filter(Boolean),
        now.command ? h('code', { style: { padding: '8px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-3)', fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere', userSelect: 'text' } }, now.command) : null)
      case 'on': {
        const [dot, title, body] = now.running ? ['ongoing', 'runningTitle', 'runningText'] : ['done', 'onTitle', 'onText']
        return h('div', { 'data-antigravity-state': now.state, style: { display: 'flex', flexDirection: 'column', gap: 16 } },
          h('section', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            h('div', { role: 'status', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: row }, h(StateDot, { state: dot }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t(title))),
              h('p', { style: text }, t(body))),
            h(Quota, { t, quota, busy, actions })),
          h(Models, { t, now, busy, asking, actions }),
          h('section', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            h('div', { style: row }, button('turnOff', actions.turnOff)),
            h('p', { style: { ...text, fontSize: 12 } }, t('turnOffHint'))),
          error ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t(error)) : null)
      }
      case 'expired':
        return panel('warning', 'expiredTitle', 'expiredText', [
          button('signInAgain', actions.signIn, 'primary'),
          button('useTerminal', actions.signInWithTerminal),
          button('turnOff', actions.turnOff),
        ], h(Notice, { t }))
      default:
        return panel('idle', 'offTitle', 'offText', [
          button('signIn', actions.signIn, 'primary'),
          button('useTerminal', actions.signInWithTerminal),
        ], h(React.Fragment, null,
          now.signInFailed && !error ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t('signInFailed')) : null,
          h(Notice, { t })))
    }
  }

  function AntigravityPage({ t, remote }) {
    const [now, setNow] = React.useState()
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState()
    const [copied, setCopied] = React.useState(false)
    const [quota, setQuota] = React.useState()
    const [asking, setAsking] = React.useState()
    const latest = React.useRef(0)
    const acting = React.useRef(false)

    const call = React.useCallback(async (method, failure, ...values) => {
      const id = ++latest.current
      try {
        const response = await remote[method](...values)
        if (response?.ok !== true) throw new Error('remote call failed')
        if (id === latest.current) {
          const next = response.value
          setNow(previous => method === 'status' && next.link && previous?.loginURL ? { ...next, loginURL: previous.loginURL } : next)
          setError(shown => shown === 'offline' ? undefined : shown)
        }
      } catch {
        if (id === latest.current) setError(failure)
      }
    }, [remote])

    React.useEffect(() => {
      const refresh = () => { if (!acting.current) void call('status', 'offline') }
      refresh()
      const timer = setInterval(refresh, POLL_MS)
      return () => { clearInterval(timer); latest.current++ }
    }, [call])

    const readQuota = React.useCallback(async () => {
      setQuota(undefined)
      try {
        const response = await remote.quota()
        setQuota(response?.ok === true ? response.value : { status: 'unavailable', groups: [] })
      } catch {
        setQuota({ status: 'unavailable', groups: [] })
      }
    }, [remote])

    const signedIn = now?.state === 'on'
    React.useEffect(() => { if (signedIn) void readQuota() }, [signedIn, readQuota])

    const act = (method, ...values) => async () => {
      if (acting.current) return
      acting.current = true
      setBusy(true)
      setCopied(false)
      setError(undefined)
      await call(method, 'failed', ...values)
      acting.current = false
      setBusy(false)
    }

    const copy = async () => {
      try { await navigator.clipboard.writeText(now.command); setCopied(true) } catch { setError('failed') }
    }

    const setModel = (id, on) => {
      if (on && !now.agreed) { setAsking(id); return undefined }
      setAsking(undefined)
      return act('setModel', id, on, false)()
    }

    const agree = async () => {
      const id = asking
      await act('setModel', id, true, true)()
      setAsking(undefined)
    }

    return h(AntigravityView, {
      t,
      now,
      busy,
      error,
      copied,
      asking,
      quota,
      actions: {
        refreshQuota: () => readQuota(),
        install: act('installCli'),
        setModel,
        agree,
        decline: () => setAsking(undefined),
        refreshModels: act('refreshModels'),
        signIn: act('signIn'),
        signInWithTerminal: act('signInWithTerminal'),
        turnOff: act('turnOff'),
        check: act('status'),
        copy,
      },
    })
  }

  function AntigravityItem({ view, t, remote }) {
    return view === 'summary' ? t('summary') : h(AntigravityPage, { t, remote })
  }

  async function apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'tokenworks-antigravity: texts')
    const unmount = await ctx.remote.$mount({ package: PACKAGE, descriptors })
    ctx.effect(() => unmount, 'tokenworks-antigravity: remote calls')
    ctx.inject(['remote.tokenworksAntigravity'], scope => {
      const t = scope.locale.bind(NS)
      const remote = scope.remote.tokenworksAntigravity
      scope.slots.inject('plugins.item', () => scope.slots.register({
        name: 'plugins.item',
        id: 'tokenworks-antigravity',
        order: 65,
        label: () => t('title'),
        locale: NS,
        inject: () => ({ remote }),
      }, AntigravityItem))
    })
  }

  return { inject: ['slots', 'remote', 'locale'], apply, AntigravityView, descriptors, texts: { zh, en } }
} })
