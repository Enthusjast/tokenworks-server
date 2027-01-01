// “插件 → Codex”设置与登录页面。手写，不经打包：react、zod 和界面组件由应用的 ModuleLoader 提供。
window.__ModuleLoader__.load({ id: '@ustc/tokenworks-codex', factory: require => {
  const React = require('react')
  const { z } = require('zod')
  const { Button, StateDot, Switch } = require('@deepseek-ai/dsh-client-ui-primitives')
  const h = React.createElement

  const NS = 'tokenworksCodex'
  const TERMS_URL = 'https://openai.com/policies/terms-of-use'
  const POLL_MS = 1500

  // 与 lib/typert-schemas.js 保持完全一致，由单测核对。
  const PACKAGE = '@ustc/tokenworks-codex'
  const schema = z.unknown()
  const codec = (name, s) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${PACKAGE}#${name}`, schema: s })
  const parameter = (name, s) => ({ name, wire: name, source: 'json', codec: codec(name, s) })
  const parameters = {
    setModel: [parameter('id', z.string().min(1).max(200)), parameter('enabled', z.boolean()), parameter('agreed', z.boolean())],
  }
  const result = codec('CodexState', schema)
  const descriptors = ['status', 'signIn', 'signInWithTerminal', 'turnOff', 'refreshModels', 'setModel', 'quota', 'installCli'].map(method => ({
    id: `${PACKAGE}#tokenworksCodex/${method}`,
    service: 'tokenworksCodex',
    namespace: 'tokenworksCodex',
    method,
    parameters: parameters[method] ?? [],
    result,
    invocation: { kind: 'direct' },
    sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },
  }))

  const zh = {
    title: 'Codex',
    summary: '使用你本机自行安装的 codex-acp 与个人 OpenAI 账号，在模型列表或旁问中使用 Codex 模型。',
    credits: '使用你自己的 OpenAI 账号与个人额度（专用目录 CODEX_HOME=~/.tokenworks-codex-acp）。',
    offTitle: '未开启',
    offText: '连接已安装的 codex-acp 适配器并登录后即可使用。',
    noticeTitle: '开启前请先看',
    noticeScope: '仅在你有权使用 OpenAI 服务且允许外发数据时开启，使用个人账号与额度。',
    noticeSent: '旁问会逐次确认问题。登录不会开启模型，首次打开模型时需另行同意发送整段对话。',
    noticeReadOnly: 'Codex 在空临时目录中以只读模式运行，仍可能读取并发送本地文件。只读限制不适用于词元工坊执行的工具。请勿处理敏感数据。',
    noticeTerms: '认证由官方 Codex CLI 在专用目录内完成，词元工坊绝不读取或导出你的凭据。',
    terms: '查看 OpenAI 服务条款',
    signIn: '同意并连接登录',
    useTerminal: '在终端登录（codex login）',
    missingTitle: '没有找到 codex-acp 2.18.0 适配器',
    missingText: '点“一键安装”即可自动安装独立适配器与 Codex CLI（~/.tw-codex-tools），不修改系统 PATH。',
    installNow: '一键安装',
    installing: '正在安装 Codex CLI…',
    installFailed: '自动安装没有成功，你也可以复制下面的命令在终端运行。',
    copyInstall: '复制安装命令',
    check: '重新检查',
    signingTitle: '正在登录 Codex',
    signingBrowserText: '请打开 OpenAI 登录页。远程访问时，如回调指向 localhost，请将对应端口通过 SSH 转发到服务器。',
    openLogin: '打开 OpenAI 登录页',
    signingWaitingLinkText: '正在准备 OpenAI 登录链接，请稍候…',
    openPageAgain: '再次打开登录页',
    switchToTerminal: '改用终端登录',
    commandText: '请在终端运行下面的命令完成登录，完成后这里会自动更新。',
    openAgain: '重新生成命令',
    copy: '复制命令',
    copied: '已复制',
    cancel: '取消',
    signInFailed: '登录未完成或登录状态验证失败，请重试或改用终端登录。',
    onTitle: '已登录',
    onText: '打开下面的模型，就能在对话的模型列表里选用；也可以继续用学校模型，通过 ask_codex 逐次确认旁问。',
    turnOff: '关闭并断开连接',
    turnOffHint: '会关闭词元工坊里的 Codex 开关并清除已保存的模型配置；你单独安装的 ~/.tw-codex-tools 与 ~/.tokenworks-codex-acp 凭据不会被删除。',
    expiredTitle: '登录已过期',
    expiredText: '请重新登录你的 OpenAI / Codex 账号后继续使用。',
    signInAgain: '同意并重新登录',
    modelsTitle: '在模型列表中显示',
    refreshModels: '刷新模型',
    refreshing: '正在读取模型…',
    noModels: '还没有读到模型，点“刷新模型”再试。',
    refreshFailed: '没有读到最新的模型，请稍后再试。',
    enabledCount: '已打开 {count} 个',
    nameColumn: '模型',
    effortHint: '支持思考强度的模型可在对话的模型列表里选择档位。',
    agreeTitle: '在模型列表中开启 Codex 前请先看',
    agreeWhole: '选用 Codex 模型后，整段对话文本、系统提示、工具定义和工具结果会发给 OpenAI，使用个人额度，不再逐次确认。此授权适用于之后开启的 Codex 模型，直到点击「关闭并断开连接」。',
    agreeIsolated: 'Codex 可请求词元工坊按当前权限设置执行工具，包括读写工作区文件和运行命令。不提供邮件、微信发送、本地记忆及外部旁问工具。',
    agree: '同意并打开',
    notNow: '暂不',
    loading: '正在读取状态…',
    failed: '操作没有成功，请再试一次。',
    offline: '读不到 Codex 的状态，正在重试。',
    quotaTitle: '额度与用量',
    quotaRefresh: '刷新用量',
    quotaLoading: '正在读取用量…',
    quotaUnavailable: '暂时读不到用量（不显示旧值）。',
    quotaUsed: '已用 {pct}%',
    quotaExhausted: '当前额度已达 100% 上限，暂时无法发送消息，请等待额度重置或换回学校模型。',
    quotaReset: '重置：{time}',
  }

  const en = {
    title: 'Codex',
    summary: 'Use your own installed codex-acp adapter and personal OpenAI account from the model list or via ask_codex.',
    credits: 'Uses your own OpenAI account and personal quota (isolated CODEX_HOME=~/.tokenworks-codex-acp).',
    offTitle: 'Off',
    offText: 'Connect your installed codex-acp adapter and sign in to start using it.',
    noticeTitle: 'Read this before enabling',
    noticeScope: 'Enable only if you are permitted to use OpenAI services and send data externally, using your personal account.',
    noticeSent: 'Each side question requires confirmation. Signing in leaves models off. Enabling a model requires separate consent to send conversation history.',
    noticeReadOnly: 'Codex runs read-only in a temporary directory but may still read and send local files. Read-only mode does not restrict tools run by TokenWorks. Avoid sensitive data.',
    noticeTerms: 'Authentication is handled solely by Codex CLI in its dedicated directory; TokenWorks never reads or exports your credentials.',
    terms: 'Read OpenAI Terms of Use',
    signIn: 'Agree and sign in',
    useTerminal: 'Sign in with Terminal (codex login)',
    missingTitle: 'codex-acp 2.18.0 adapter not found',
    missingText: 'Click Install to install the standalone adapter and Codex CLI into ~/.tw-codex-tools without modifying PATH.',
    installNow: 'Install now',
    installing: 'Installing Codex CLI…',
    installFailed: 'Automatic install did not finish. You can also copy the command below and run it in a terminal.',
    copyInstall: 'Copy install command',
    check: 'Check again',
    signingTitle: 'Signing in to Codex',
    signingBrowserText: 'Open the OpenAI sign-in page. For a remote localhost callback, forward its port to the server over SSH.',
    openLogin: 'Open OpenAI sign-in page',
    signingWaitingLinkText: 'Preparing OpenAI sign-in link…',
    openPageAgain: 'Open sign-in page again',
    switchToTerminal: 'Use terminal instead',
    commandText: 'Run the command below in a terminal to finish signing in. This page updates automatically.',
    openAgain: 'Regenerate command',
    copy: 'Copy command',
    copied: 'Copied',
    cancel: 'Cancel',
    signInFailed: 'Sign-in did not complete or could not be verified. Please try again or use terminal sign-in.',
    onTitle: 'Signed in',
    onText: 'Turn on a model below to pick it from the chat model list, or use ask_codex for per-call confirmed side-questions.',
    turnOff: 'Turn off and disconnect',
    turnOffHint: 'Turns off Codex in TokenWorks and clears saved model toggles. Your ~/.tw-codex-tools and ~/.tokenworks-codex-acp folders are not deleted.',
    expiredTitle: 'Sign-in expired',
    expiredText: 'Sign in again to keep using Codex.',
    signInAgain: 'Agree and sign in again',
    modelsTitle: 'Show in the model list',
    refreshModels: 'Refresh models',
    refreshing: 'Loading models…',
    noModels: 'No models loaded yet. Choose “Refresh models” to try again.',
    refreshFailed: 'Could not load the latest models. Try again later.',
    enabledCount: '{count} on',
    nameColumn: 'Model',
    effortHint: 'Models with reasoning effort can be adjusted in the chat model picker.',
    agreeTitle: 'Read this before turning on Codex models',
    agreeWhole: 'Using a Codex model sends conversation history, system instructions, tool definitions and results to OpenAI using your quota, without per-message confirmation. Consent covers subsequently enabled Codex models until you disconnect.',
    agreeIsolated: 'Codex can request tools such as workspace reads, edits and commands under current TokenWorks permissions. Mail, WeChat sending, local memory and external side-question tools are excluded.',
    agree: 'Agree and turn on',
    notNow: 'Not now',
    loading: 'Checking status…',
    failed: 'That did not work. Please try again.',
    offline: 'Cannot read Codex status. Trying again.',
    quotaTitle: 'Usage & quota',
    quotaRefresh: 'Refresh usage',
    quotaLoading: 'Loading usage…',
    quotaUnavailable: 'Usage is temporarily unavailable.',
    quotaUsed: '{pct}% used',
    quotaExhausted: 'Your Codex quota is at 100%. Sending is paused until reset, or switch to a school model.',
    quotaReset: 'Resets: {time}',
  }

  const label = token => `var(--dsw-alias-label-${token})`
  const text = { margin: 0, fontSize: 13, lineHeight: '20px', color: label('secondary') }
  const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }
  const fill = (template, values) => Object.entries(values).reduce((done, [key, value]) => done.replace(`{${key}}`, value), template)

  function Notice({ t, title = 'noticeTitle', lines = ['noticeScope', 'noticeSent', 'noticeReadOnly', 'noticeTerms'], children }) {
    return h('section', {
      'data-codex-notice': '',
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

  function Models({ t, now, busy, asking, actions }) {
    const rows = now.models ?? []
    return h('section', { 'aria-label': t('modelsTitle'), style: { display: 'flex', flexDirection: 'column', gap: 8 } },
      h('div', { style: { ...row, justifyContent: 'space-between' } },
        h('div', { style: row },
          h('strong', { style: { fontSize: 13, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t('modelsTitle')),
          rows.length ? h('span', { style: { ...text, fontSize: 12, color: label('tertiary') } }, fill(t('enabledCount'), { count: rows.filter(m => m.enabled).length })) : null),
        h(Button, { variant: 'ghost', size: 'sm', disabled: busy || now.refreshing, onClick: actions.refreshModels }, t(now.refreshing ? 'refreshing' : 'refreshModels'))),
      asking ? h(Notice, { t, title: 'agreeTitle', lines: ['agreeWhole', 'agreeIsolated', 'noticeReadOnly'] },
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

  function Quota({ t, quota, loading, onRefresh }) {
    const pools = quota?.status === 'ok' ? (quota.pools ?? []) : []
    const meters = pools.flatMap(pool => (pool.meters ?? []).map(meter => ({ pool, meter })))
    return h('section', { 'data-codex-quota': '', 'aria-label': t('quotaTitle'), style: { display: 'flex', flexDirection: 'column', gap: 8 } },
      h('div', { style: { ...row, justifyContent: 'space-between' } },
        h('strong', { style: { fontSize: 13, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t('quotaTitle')),
        h(Button, { variant: 'ghost', size: 'sm', disabled: loading, onClick: onRefresh }, t(loading ? 'quotaLoading' : 'quotaRefresh'))),
      quota?.exhausted
        ? h('div', {
            role: 'alert',
            style: {
              padding: '10px 12px',
              borderRadius: 8,
              border: '1px solid var(--dsw-alias-state-warn-primary)',
              background: 'var(--dsw-alias-state-warn-tertiary)',
              fontSize: 13,
              lineHeight: '20px',
              color: label('primary'),
            },
          }, t('quotaExhausted'))
        : null,
      meters.length > 0
        ? h('ul', { style: { listStyle: 'none', margin: 0, padding: 0, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8 } },
            ...meters.map(({ pool, meter }, idx) => h('li', {
              key: `${pool.poolId}:${meter.meterId}:${idx}`,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '6px 12px', ...(idx > 0 ? { borderTop: '1px solid var(--dsw-alias-border-l1)' } : {}) },
            },
              h('span', { style: { ...text, color: label('primary') } }, meter.label ?? meter.window ?? `${pool.label} · ${meter.meterId}`),
              h('span', { style: { ...text, fontSize: 12 } },
                [
                  meter.usedPercent !== undefined ? fill(t('quotaUsed'), { pct: Math.round(meter.usedPercent) }) : null,
                  meter.remaining !== undefined ? `${meter.remaining}${meter.unit ? ` ${meter.unit}` : ''}` : null,
                  meter.resetsAt ? fill(t('quotaReset'), { time: meter.resetsAt }) : null,
                ].filter(Boolean).join(' · ')))))
        : h('p', { style: { ...text, fontSize: 12 } }, t(loading ? 'quotaLoading' : 'quotaUnavailable')))
  }

  function CodexView({ t, now, busy, error, copied, asking, quota, quotaLoading, actions }) {
    if (!now) return h('p', { style: text, role: 'status' }, t(error ?? 'loading'))
    const button = (key, onClick, variant = 'outline') => h(Button, { key, variant, disabled: busy, onClick }, t(key))
    const codeBox = cmd => h('code', { style: { padding: '8px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-3)', fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere', userSelect: 'text' } }, cmd)
    const panel = (dot, title, body, buttons, extra) => h('div', { 'data-codex-state': now.state, style: { display: 'flex', flexDirection: 'column', gap: 12 } },
      h('div', { role: 'status', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('div', { style: row }, h(StateDot, { state: dot }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t(title))),
        h('p', { style: text }, t(body))),
      extra,
      buttons.length ? h('div', { style: row }, ...buttons) : null,
      error ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t(error)) : null,
      h('p', { style: { ...text, fontSize: 12, color: label('tertiary') } }, t('credits')))

    switch (now.state) {
      case 'missing': {
        const installing = now.install?.stage === 'installing'
        const canInstall = now.install?.available !== false
        return panel(installing ? 'ongoing' : 'warning', installing ? 'installing' : 'missingTitle', now.install?.failed ? 'installFailed' : 'missingText', [
          canInstall && !installing && button('installNow', actions.install, 'primary'),
          now.installCommand && button(copied ? 'copied' : 'copyInstall', actions.copyInstall, canInstall && !installing ? 'outline' : 'primary'),
          button('check', actions.check),
          now.signedIn && button('turnOff', actions.turnOff),
        ].filter(Boolean), now.installCommand ? codeBox(now.installCommand) : null)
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
        ].filter(Boolean), now.command ? codeBox(now.command) : null)
      case 'on':
        return h('div', { 'data-codex-state': now.state, style: { display: 'flex', flexDirection: 'column', gap: 16 } },
          h('section', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            h('div', { role: 'status', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: row }, h(StateDot, { state: 'done' }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t('onTitle'))),
              h('p', { style: text }, t('onText')))),
          h(Quota, { t, quota, loading: Boolean(quotaLoading), onRefresh: actions.refreshQuota }),
          h(Models, { t, now, busy, asking, actions }),
          h('section', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            h('div', { style: row }, button('turnOff', actions.turnOff)),
            h('p', { style: { ...text, fontSize: 12 } }, t('turnOffHint'))),
          error ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t(error)) : null)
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

  function CodexPage({ t, remote }) {
    const [now, setNow] = React.useState()
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState()
    const [copied, setCopied] = React.useState(false)
    const [asking, setAsking] = React.useState()
    const [quota, setQuota] = React.useState()
    const [quotaLoading, setQuotaLoading] = React.useState(false)
    const latest = React.useRef(0)
    const acting = React.useRef(false)
    const quotaLoadedForOn = React.useRef(false)

    const loadQuota = React.useCallback(async () => {
      setQuotaLoading(true)
      try {
        const response = await remote.quota()
        setQuota(response?.ok === true ? response.value : { status: 'unavailable', exhausted: false, pools: [] })
      } catch {
        setQuota({ status: 'unavailable', exhausted: false, pools: [] })
      } finally {
        setQuotaLoading(false)
      }
    }, [remote])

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

    React.useEffect(() => {
      if (now?.state === 'on' && !quotaLoadedForOn.current) {
        quotaLoadedForOn.current = true
        void loadQuota()
      } else if (now?.state !== 'on') {
        quotaLoadedForOn.current = false
        setQuota(undefined)
      }
    }, [now?.state, loadQuota])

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

    const copyText = value => async () => {
      try { await navigator.clipboard.writeText(value); setCopied(true) } catch { setError('failed') }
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

    return h(CodexView, {
      t,
      now,
      busy,
      error,
      copied,
      asking,
      quota,
      quotaLoading,
      actions: {
        setModel,
        agree,
        decline: () => setAsking(undefined),
        refreshModels: act('refreshModels'),
        refreshQuota: loadQuota,
        install: act('installCli'),
        signIn: act('signIn'),
        signInWithTerminal: act('signInWithTerminal'),
        turnOff: act('turnOff'),
        check: act('status'),
        copy: copyText(now?.command ?? ''),
        copyInstall: copyText(now?.installCommand ?? ''),
      },
    })
  }

  function CodexItem({ view, t, remote }) {
    return view === 'summary' ? t('summary') : h(CodexPage, { t, remote })
  }

  async function apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'tokenworks-codex: texts')
    const unmount = await ctx.remote.$mount({ package: PACKAGE, descriptors })
    ctx.effect(() => unmount, 'tokenworks-codex: remote calls')
    ctx.inject(['remote.tokenworksCodex'], scope => {
      const t = scope.locale.bind(NS)
      const remote = scope.remote.tokenworksCodex
      scope.slots.inject('plugins.item', () => scope.slots.register({
        name: 'plugins.item',
        id: 'tokenworks-codex',
        order: 70,
        label: () => t('title'),
        locale: NS,
        inject: () => ({ remote }),
      }, CodexItem))
    })
  }

  return { inject: ['slots', 'remote', 'locale'], apply, CodexView, descriptors, texts: { zh, en } }
} })
