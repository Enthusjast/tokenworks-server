// “插件 → Qoder”页面。手写，不经打包：react、zod 和界面组件由应用的 ModuleLoader 提供。
window.__ModuleLoader__.load({ id: '@ustc/tokenworks-qoder-pilot', factory: require => {
  const React = require('react')
  const { z } = require('zod')
  const { Button, StateDot, Switch } = require('@deepseek-ai/dsh-client-ui-primitives')
  const h = React.createElement

  const NS = 'tokenworksQoder'
  const INSTALL_URL = 'https://docs.qoder.cn/cli/installation'
  const TERMS_URL = 'https://terms.alicdn.com/legal-agreement/terms/c_platform_service_agreement/20231023213402278/20231023213402278.html'
  const USAGE_URL = 'https://qoder.cn/account/usage'
  // 学校统一采购的 Qoder 共享额度，用统一身份认证登录领取。
  const CLAIM_URL = 'https://tokenworks.ustc.edu.cn/qoder/'
  const POLL_MS = 1500

  // 与 typert-schemas.js 相同的调用，由单测核对一致。
  const PACKAGE = '@ustc/tokenworks-qoder-pilot'
  const schema = z.unknown()
  const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${PACKAGE}#${name}`, schema })
  const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
  const parameters = {
    setModel: [parameter('id', z.string().min(1).max(200)), parameter('enabled', z.boolean()), parameter('agreed', z.boolean())],
    sessionUsage: [parameter('sessionId', z.string().min(1).max(256))],
    quota: [parameter('fresh', z.boolean())],
    setContext: [parameter('id', z.string().min(1).max(200)), parameter('size', z.number())],
  }
  const result = codec('QoderState', schema)
  const descriptors = ['status', 'signIn', 'signInWithTerminal', 'turnOff', 'refreshModels', 'setModel', 'sessionUsage', 'quota', 'setContext', 'installCli', 'cancelInstall', 'removeCli'].map(method => ({
    id: `${PACKAGE}#tokenworksQoder/${method}`, service: 'tokenworksQoder', namespace: 'tokenworksQoder', method, parameters: parameters[method] ?? [], result,
    invocation: { kind: 'direct' }, sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },
  }))

  const zh = {
    title: 'Qoder',
    summary: '用你自己的 Qoder 账号，在模型列表里直接使用 Qoder 模型，或让学校模型请它帮忙。',
    credits: '使用你自己的 Qoder 账号和额度。', claimText: '学校统一采购了 Qoder 共享额度，师生可以按需领取。', claim: '领取学校共享额度',
    offTitle: '未开启', offText: '登录你自己的 Qoder 账号后就能用。',
    incompleteText: '上次登录没有完成，可以再试一次。',
    noticeTitle: '登录前请先看',
    noticeSent: '你确认发送的内容，以及选用 Qoder 模型时的整段对话（含图片），会发到 Qoder 的云端。Qoder 使用第三方模型时，也会发给对应的厂商。',
    noticeShared: '共享模式已开启：Qoder 可能把去除身份信息后的内容用于改进服务。',
    noticeNever: '不要发送涉密内容、未公开的研究数据或他人的个人信息。',
    noticeTerms: 'Qoder 由第三方公司运营，学校只提供共享额度。登录即表示你同意按它的用户协议使用。', terms: '查看 Qoder 用户协议',
    signIn: '同意并登录',
    missingTitle: '没有找到 Qoder CLI', missingText: '需要先在这台电脑上安装 Qoder CLI。装好后回到这里。',
    installTitle: '先安装 Qoder CLI', installText: 'Qoder 模型要通过它的官方程序 Qoder CLI 使用。词元工坊可以替你下载并安装，不需要管理员权限。',
    installSource: '从 Qoder 官网下载 {version} 版，约 {size} MB，核对校验值后只装在词元工坊自己的目录里，不改系统设置。Qoder CLI 是第三方程序，安装即表示你同意按它的用户协议使用。',
    installCli: '下载并安装', installRetry: '重新安装', installManual: '自己安装',
    downloadingTitle: '正在下载 Qoder CLI', downloadingText: '已下载 {percent}%。可以离开这一页，下载会继续。',
    unpackingTitle: '正在安装 Qoder CLI', unpackingText: '正在解压和检查，马上就好。', cancelInstall: '取消',
    installOffline: '下载没有完成，请检查网络后重试。', installDamaged: '下载的文件没有通过校验，没有安装。请重试。', installSpace: '磁盘空间不够，请先清出约 500 MB。',
    installBlocked: 'Qoder CLI 装好后不能运行，可能被安全软件拦截，或系统版本太旧。请检查安全软件的拦截记录后重试。', installFailed: '安装没有成功，请重试，或按安装说明自己安装。',
    removeCli: '删除 Qoder CLI',
    outdatedTitle: 'Qoder CLI 需要更新', outdatedText: '现在用的是 {version}，词元工坊测试过的是 {tested}。旧版本在读文件或运行命令时可能出错。',
    outdatedManual: '请按安装说明更新，更新后这条提示会自动消失。', updateSource: '词元工坊可以从 Qoder 官网下载 {version} 版（约 {size} MB），核对校验值后只给自己用，不改动你电脑上原来的 Qoder CLI。', updateCli: '下载新版', updateManual: '自己更新',
    install: '安装说明', check: '重新检查',
    signingTitle: '正在登录', browserText: '请在浏览器里完成登录。完成后这里会自动更新。',
    signingText: '请在打开的终端窗口里完成登录。完成后这里会自动更新。',
    fellBackText: '浏览器登录没能开始，已改用终端窗口。请在那里完成登录，完成后这里会自动更新。',
    browserAgain: '再次打开浏览器', useTerminal: '改用终端登录',
    commandText: '在终端运行下面的命令并完成登录。完成后这里会自动更新。',
    openAgain: '重新打开', newCommand: '换一条命令', cancel: '取消', copy: '复制命令', copied: '已复制',
    onTitle: '已登录', onText: '打开下面的模型，就能在对话的模型列表里选用。也可以继续用学校模型，在对话里说“请 Qoder 看看这段代码”，你确认后才会发送。',
    runningTitle: '正在回答', runningText: '可以在对话的“后台任务”里停止。',
    turnOff: '关闭并删除登录', turnOffHint: '会删除词元工坊里的 Qoder 登录和日志。你平时用的 Qoder 不受影响。',
    expiredTitle: '登录已过期', expiredText: '重新登录后就能继续用。', signInAgain: '同意并重新登录',
    unsupportedTitle: '暂不支持这个系统', unsupportedText: '支持 macOS、Linux 和 Windows。',
    modelsTitle: '在模型列表中显示', refreshModels: '刷新模型', refreshing: '正在读取模型…', noModels: '还没有读到模型，点“刷新模型”再试。', refreshFailed: '没有读到最新的模型，请稍后再试。',
    enabledCount: '已打开 {count} 个', nameColumn: '模型', contextColumn: '上下文', rateColumn: '额度倍率', contextOf: '{model} 的上下文大小',
    contextHint: '上下文越大，长对话记得越完整，用的额度也越多。改动从下一轮回答开始生效。', effortHint: '思考强度在对话的模型列表里选择。',
    rate: '{rate}x', used: '本次打开应用后，Qoder 模型共用了 {used} 额度。', details: '在 Qoder 查看明细',
    quotaTitle: '额度', quotaUsed: '已用 {used} / {total} · 剩余 {left}', expires: '{date} 到期', planRefresh: '套餐额度 {date} 刷新', refresh: '刷新', reading: '正在读取额度…',
    quotaFailed: '暂时读不到额度，可以在 Qoder 查看。', quotaGone: '额度已用完。请领取更多额度，或在对话里换回学校模型。', claimMore: '领取更多额度',
    agreeTitle: '使用 Qoder 模型前请先看', agreeWhole: '选用后，整段对话都会发给 Qoder，包括之前的内容、图片、引用到的本地记忆和模型读到的文件，不再逐次确认。中途切换过来也一样。',
    agreeTools: '读写文件、运行命令仍由词元工坊执行，照常按你的权限设置确认。邮件、微信发送和记忆检索工具不提供给 Qoder 模型。', agreeCredits: '每轮回答都会用你自己的 Qoder 额度，长对话用得更多。',
    agree: '同意并打开', notNow: '暂不',
    sessionUsed: 'Qoder：上一轮 {last} 额度，本对话共 {total}',
    loading: '正在读取状态…', failed: '操作没有成功，请再试一次。', offline: '读不到 Qoder 的状态，正在重试。',
  }
  const en = {
    title: 'Qoder',
    summary: 'Use Qoder models from the model list with your own Qoder account, or let the school model ask Qoder for help.',
    credits: 'Uses your own Qoder account and credits.', claimText: 'USTC has bought shared Qoder credits, which students and staff can claim as needed.', claim: 'Claim shared credits',
    offTitle: 'Off', offText: 'Sign in with your own Qoder account to start using it.',
    incompleteText: 'The last sign-in did not finish. You can try again.',
    noticeTitle: 'Read this before you sign in',
    noticeSent: 'Text you confirm goes to the Qoder cloud, and so does the whole conversation (including images) when you pick a Qoder model. When Qoder uses a third-party model, that provider receives it too.',
    noticeShared: 'Sharing is on: Qoder may use your content, with identifying details removed, to improve its service.',
    noticeNever: 'Never send classified content, unpublished research data or other people’s personal information.',
    noticeTerms: 'Qoder is run by a third party; the university only provides shared credits. By signing in, you agree to use it under its user agreement.', terms: 'Read the Qoder user agreement (Chinese)',
    signIn: 'Agree and sign in',
    missingTitle: 'Qoder CLI not found', missingText: 'Install Qoder CLI on this computer first, then come back here.',
    installTitle: 'Install Qoder CLI first', installText: 'Qoder models run through Qoder CLI, its official program. TokenWorks can download and install it for you. No administrator rights needed.',
    installSource: 'Downloads version {version} from Qoder (about {size} MB), checks it, and keeps it in TokenWorks\u2019 own folder without changing system settings. Qoder CLI is a third-party program. By installing it, you agree to use it under its user agreement.',
    installCli: 'Download and install', installRetry: 'Install again', installManual: 'Install it yourself',
    downloadingTitle: 'Downloading Qoder CLI', downloadingText: '{percent}% downloaded. You can leave this page; the download continues.',
    unpackingTitle: 'Installing Qoder CLI', unpackingText: 'Unpacking and checking. Almost done.', cancelInstall: 'Cancel',
    installOffline: 'The download did not finish. Check your network and try again.', installDamaged: 'The downloaded file did not pass the check, so nothing was installed. Try again.', installSpace: 'Not enough disk space. Free up about 500 MB first.',
    installBlocked: 'Qoder CLI was installed but cannot run. Security software may have blocked it, or this system is too old. Check your security software and try again.', installFailed: 'The installation did not succeed. Try again, or follow the guide to install it yourself.',
    removeCli: 'Delete Qoder CLI',
    outdatedTitle: 'Update Qoder CLI', outdatedText: 'You are using {version}. TokenWorks was tested with {tested}. Older versions may fail when they read files or run commands.',
    outdatedManual: 'Update it with the installation guide. This notice then goes away by itself.', updateSource: 'TokenWorks can download version {version} from Qoder (about {size} MB), check it, and keep it for its own use. The Qoder CLI already on your computer is not changed.', updateCli: 'Download the update', updateManual: 'Update it yourself',
    install: 'How to install', check: 'Check again',
    signingTitle: 'Signing in', browserText: 'Finish signing in in your browser. This page updates by itself.',
    signingText: 'Finish signing in in the Terminal window. This page updates by itself.',
    fellBackText: 'Browser sign-in could not start, so a Terminal window has opened. Finish signing in there. This page updates by itself.',
    browserAgain: 'Open browser again', useTerminal: 'Use Terminal instead',
    commandText: 'Run this command in a terminal and finish signing in. This page updates by itself.',
    openAgain: 'Open again', newCommand: 'New command', cancel: 'Cancel', copy: 'Copy command', copied: 'Copied',
    onTitle: 'Signed in', onText: 'Turn on a model below to pick it from the model list in a chat. Or stay on a school model and say “ask Qoder to check this code”. Nothing is sent until you confirm.',
    runningTitle: 'Answering', runningText: 'You can stop it under Background jobs in the chat.',
    turnOff: 'Turn off and delete sign-in', turnOffHint: 'Deletes the Qoder sign-in and logs kept in TokenWorks. Your normal Qoder is not affected.',
    expiredTitle: 'Sign-in expired', expiredText: 'Sign in again to keep using it.', signInAgain: 'Agree and sign in again',
    unsupportedTitle: 'This system is not supported yet', unsupportedText: 'It works on macOS, Linux and Windows.',
    modelsTitle: 'Show in the model list', refreshModels: 'Refresh models', refreshing: 'Loading models…', noModels: 'No models loaded yet. Choose “Refresh models” to try again.', refreshFailed: 'Could not load the latest models. Try again later.',
    enabledCount: '{count} on', nameColumn: 'Model', contextColumn: 'Context', rateColumn: 'Credit rate', contextOf: 'Context size for {model}',
    contextHint: 'A larger context keeps more of a long conversation and uses more credits. Changes apply from the next reply.', effortHint: 'Pick the reasoning effort in the model list in a chat.',
    rate: '{rate}x', used: 'Qoder models have used {used} credits since you opened the app.', details: 'See details on Qoder',
    quotaTitle: 'Credits', quotaUsed: '{used} of {total} used · {left} left', expires: 'Expires {date}', planRefresh: 'Plan credits refresh {date}', refresh: 'Refresh', reading: 'Loading credits…',
    quotaFailed: 'Credits cannot be read right now. You can check them on Qoder.', quotaGone: 'Your credits are used up. Claim more credits, or switch to a school model in the chat.', claimMore: 'Claim more credits',
    agreeTitle: 'Read this before you use Qoder models', agreeWhole: 'Once you pick one, the whole conversation goes to Qoder, including earlier messages, images, any local memory it cites and files the model reads. You are not asked each time. This also applies if you switch in the middle of a conversation.',
    agreeTools: 'TokenWorks still reads and writes files and runs commands, with your usual permission settings. Email, WeChat sending and memory search tools are not offered to Qoder models.', agreeCredits: 'Every reply uses your own Qoder credits. Long conversations use more.',
    agree: 'Agree and turn on', notNow: 'Not now',
    sessionUsed: 'Qoder: {last} credits last turn, {total} in this conversation',
    loading: 'Checking status…', failed: 'That did not work. Please try again.', offline: 'Cannot read the Qoder status. Trying again.',
  }

  const label = token => `var(--dsw-alias-label-${token})`
  const text = { margin: 0, fontSize: 13, lineHeight: '20px', color: label('secondary') }
  const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }

  /** 登录前的显著提示。学校选择保留 Qoder 默认的共享模式，所以要在用户同意登录前说清楚。 */
  function Notice({ t, title = 'noticeTitle', lines = ['noticeSent', 'noticeShared', 'noticeNever', 'noticeTerms'], children }) {
    return h('section', { 'data-qoder-notice': '', 'aria-label': t(title), style: { padding: '12px 16px', borderRadius: 8, border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'var(--dsw-alias-state-warn-tertiary)', display: 'flex', flexDirection: 'column', gap: 8 } },
      h('div', { style: row }, h(StateDot, { state: 'warning' }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 600, color: label('primary') } }, t(title))),
      h('ul', { style: { margin: 0, paddingInlineStart: 20, display: 'flex', flexDirection: 'column', gap: 4 } },
        ...lines.map(key => h('li', { key, style: { ...text, color: label('primary') } }, t(key)))),
      h('a', { href: TERMS_URL, target: '_blank', rel: 'noopener noreferrer', style: { ...text, color: 'var(--dsw-alias-link)', alignSelf: 'flex-start' } }, t('terms')),
      children)
  }

  const credits = value => value > 0 && value < 0.01 ? '<0.01' : String(Math.round(value * 100) / 100)
  const fill = (template, values) => Object.entries(values).reduce((done, [key, value]) => done.replace(`{${key}}`, value), template)

  /** 额度：套餐、加购和组织共享合在一起显示一行。用到 80% 提醒，95% 变红；读不到时不显示旧数字。 */
  function Quota({ t, quota, used, busy, actions }) {
    const usage = quota?.usage
    const buckets = usage ? ['plan', 'extra', 'shared'].map(key => usage[key]).filter(Boolean) : []
    const total = buckets.reduce((sum, row) => sum + row.total, 0)
    const left = buckets.reduce((sum, row) => sum + row.left, 0)
    const level = buckets.length === 0 ? 'done' : left <= total * 0.05 ? 'error' : left <= total * 0.2 ? 'warning' : 'done'
    const number = value => Math.floor(value).toLocaleString('en-US')
    return h('section', { 'data-qoder-quota': '', 'aria-label': t('quotaTitle'), style: { display: 'flex', flexDirection: 'column', gap: 4 } },
      h('div', { style: { ...row, justifyContent: 'space-between' } },
        h('strong', { style: { fontSize: 13, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t('quotaTitle')),
        h(Button, { variant: 'ghost', size: 'sm', disabled: busy || quota === undefined, onClick: actions.refreshQuota }, t(quota === undefined ? 'reading' : 'refresh'))),
      buckets.length > 0 ? h('div', { style: row },
        level === 'done' ? null : h(StateDot, { state: level }),
        h('span', { style: { ...text, color: label('primary'), fontVariantNumeric: 'tabular-nums' } }, fill(t('quotaUsed'), { used: number(total - left), total: number(total), left: number(left) }))) : null,
      used > 0 ? h('p', { style: { ...text, fontSize: 12 } }, fill(t('used'), { used: credits(used) })) : null,
      usage?.exceeded || (buckets.length > 0 && left <= 0) ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t('quotaGone')) : null,
      quota && !usage ? h('p', { style: text }, t('quotaFailed')) : null,
      h('div', { style: row },
        usage?.expiresAt ? h('span', { style: { ...text, fontSize: 12, color: label('tertiary') } }, fill(t(usage.plan ? 'planRefresh' : 'expires'), { date: new Date(usage.expiresAt).toLocaleDateString('sv-SE') })) : null,
        h('a', { href: USAGE_URL, target: '_blank', rel: 'noopener noreferrer', style: { ...text, fontSize: 12, color: 'var(--dsw-alias-link)' } }, t('details')),
        h('a', { href: CLAIM_URL, target: '_blank', rel: 'noopener noreferrer', style: { ...text, fontSize: 12, color: 'var(--dsw-alias-link)' } }, t('claimMore'))))
  }

  const size = value => value >= 1_000_000 ? `${value / 1_000_000}M` : `${value / 1000}K`
  const CONTEXT_WIDTH = 72, RATE_WIDTH = 64, SWITCH_WIDTH = 36
  const cell = width => ({ ...text, fontSize: 12, width, flexShrink: 0, textAlign: 'right', color: label('tertiary'), fontVariantNumeric: 'tabular-nums' })

  /** 模型开关和上下文大小。第一次打开先看说明，同意后才生效。 */
  function Models({ t, now, busy, asking, actions }) {
    const rows = now.models ?? []
    return h('section', { 'aria-label': t('modelsTitle'), style: { display: 'flex', flexDirection: 'column', gap: 8 } },
      h('div', { style: { ...row, justifyContent: 'space-between' } },
        h('div', { style: row },
          h('strong', { style: { fontSize: 13, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t('modelsTitle')),
          rows.length ? h('span', { style: { ...text, fontSize: 12, color: label('tertiary') } }, fill(t('enabledCount'), { count: rows.filter(model => model.enabled).length })) : null),
        h(Button, { variant: 'ghost', size: 'sm', disabled: busy || now.refreshing, onClick: actions.refreshModels }, t(now.refreshing ? 'refreshing' : 'refreshModels'))),
      asking ? h(Notice, { t, title: 'agreeTitle', lines: ['agreeWhole', 'agreeTools', 'agreeCredits', 'noticeShared', 'noticeNever'] },
        h('div', { style: row },
          h(Button, { variant: 'primary', disabled: busy, onClick: actions.agree }, t('agree')),
          h(Button, { variant: 'ghost', disabled: busy, onClick: actions.decline }, t('notNow')))) : null,
      rows.length ? h('ul', { style: { listStyle: 'none', margin: 0, padding: 0, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8 } },
        h('li', { key: '', 'aria-hidden': true, style: { display: 'flex', alignItems: 'center', gap: 12, padding: '6px 12px' } },
          h('span', { style: { ...cell('auto'), flex: 1, textAlign: 'left' } }, t('nameColumn')), h('span', { style: cell(CONTEXT_WIDTH) }, t('contextColumn')), h('span', { style: cell(RATE_WIDTH) }, t('rateColumn')), h('span', { style: { width: SWITCH_WIDTH, flexShrink: 0 } })),
        ...rows.map(model => h('li', { key: model.id, style: { display: 'flex', alignItems: 'center', gap: 12, padding: '6px 12px', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
          h('span', { style: { ...text, flex: 1, minWidth: 0, overflowWrap: 'anywhere', color: label('primary') } }, model.name),
          h('select', { value: model.context, disabled: busy, 'aria-label': fill(t('contextOf'), { model: model.name }), onChange: event => actions.setContext(model.id, Number(event.target.value)),
            style: { ...cell(CONTEXT_WIDTH), boxSizing: 'border-box', height: 28, padding: '0 4px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'transparent', color: label('primary'), fontFamily: 'inherit' } },
            ...(now.contexts ?? []).map(value => h('option', { key: value, value }, size(value)))),
          h('span', { style: cell(RATE_WIDTH), title: t('rateColumn') }, model.rate === null ? '–' : fill(t('rate'), { rate: model.rate })),
          h('span', { style: { width: SWITCH_WIDTH, flexShrink: 0, display: 'flex', justifyContent: 'flex-end' } }, h(Switch, { checked: model.enabled, label: model.name, disabled: busy, onChange: on => actions.setModel(model.id, on) })))))
        : now.refreshing ? null : h('p', { style: text }, t(now.refreshFailed ? 'refreshFailed' : 'noModels')),
      rows.length ? h('p', { style: { ...text, fontSize: 12 } }, t('contextHint'), rows.some(model => model.efforts?.length) ? ` ${t('effortHint')}` : null) : null,
      now.refreshFailed && rows.length ? h('p', { role: 'alert', style: text }, t('refreshFailed')) : null)
  }

  /** Qoder CLI 比测试过的旧：请用户更新，不挡住其他操作。 */
  function Outdated({ t, old: { version, tested, install }, busy, actions }) {
    const stage = install?.stage, failed = install?.failed
    const link = (key, href) => h('a', { key, href, target: '_blank', rel: 'noopener noreferrer', style: { ...text, color: 'var(--dsw-alias-link)' } }, t(key))
    const line = (key, content) => h('p', { key, style: { ...text, color: label('primary') } }, content)
    return h('section', { 'data-qoder-outdated': '', 'aria-label': t('outdatedTitle'), style: { padding: '12px 16px', borderRadius: 8, border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'var(--dsw-alias-state-warn-tertiary)', display: 'flex', flexDirection: 'column', gap: 8 } },
      h('div', { style: row }, h(StateDot, { state: stage ? 'ongoing' : 'warning' }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 600, color: label('primary') } }, t(stage ? `${stage}Title` : 'outdatedTitle'))),
      line('text', fill(t(stage ? `${stage}Text` : 'outdatedText'), stage ? { percent: install.percent } : { version, tested })),
      stage ? h('progress', { max: 100, value: stage === 'downloading' ? install.percent : undefined, 'aria-label': t(`${stage}Title`), style: { width: '100%', maxWidth: 360, accentColor: 'var(--dsw-alias-brand-primary)' } })
        : line('how', install ? fill(t('updateSource'), { version: install.version, size: Math.ceil(install.size / 1_000_000) }) : t('outdatedManual')),
      failed && !stage ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t(`install${failed[0].toUpperCase()}${failed.slice(1)}`)) : null,
      h('div', { style: row }, ...(stage
        ? [h(Button, { key: 'cancelInstall', variant: 'ghost', disabled: busy, onClick: actions.cancelInstall }, t('cancelInstall'))]
        : [install && h(Button, { key: 'updateCli', variant: 'primary', disabled: busy, onClick: actions.installCli }, t(failed ? 'installRetry' : 'updateCli')), link(install ? 'updateManual' : 'install', INSTALL_URL)])))
  }

  /** 只按状态画界面，不发请求。actions：signIn、signInWithTerminal、turnOff、check、copy。 */
  function QoderView({ t, now, busy, error, copied, asking, quota, actions }) {
    if (!now) return h('p', { style: text, role: 'status' }, t(error ?? 'loading'))
    const button = (key, onClick, variant = 'outline') => h(Button, { key, variant, disabled: busy, onClick }, t(key))
    const panel = (dot, title, body, buttons, extra, values = {}) => h('div', { 'data-qoder-state': now.state, style: { display: 'flex', flexDirection: 'column', gap: 12 } },
      h('div', { role: 'status', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('div', { style: row }, h(StateDot, { state: dot }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t(title))),
        h('p', { style: text }, fill(t(body), values))),
      extra,
      buttons.length ? h('div', { style: row }, ...buttons) : null,
      error ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t(error)) : null,
      now.state === 'on' || now.signedIn ? h('p', { style: { ...text, fontSize: 12 } }, t('turnOffHint')) : null,
      h('p', { style: { ...text, fontSize: 12, color: label('tertiary') } }, t('credits')),
      now.state === 'unsupported' ? null : h('p', { 'data-qoder-claim': '', style: { ...text, fontSize: 12 } }, t('claimText'), ' ',
        h('a', { href: CLAIM_URL, target: '_blank', rel: 'noopener noreferrer', style: { color: 'var(--dsw-alias-link)' } }, t('claim'))))

    const old = now.outdated ? h(Outdated, { t, old: now.outdated, busy, actions }) : null
    switch (now.state) {
      case 'unsupported': return panel('idle', 'unsupportedTitle', 'unsupportedText', [])
      case 'missing': if (now.install) {
        const { version, size: bytes, stage, percent, failed } = now.install
        if (stage) return panel('ongoing', `${stage}Title`, `${stage}Text`, [button('cancelInstall', actions.cancelInstall, 'ghost')],
          h('progress', { max: 100, value: stage === 'downloading' ? percent : undefined, 'aria-label': t(`${stage}Title`), style: { width: '100%', maxWidth: 360, accentColor: 'var(--dsw-alias-brand-primary)' } }), { percent })
        return panel('warning', 'installTitle', 'installText', [
          button(failed ? 'installRetry' : 'installCli', actions.installCli, 'primary'),
          h('a', { key: 'install', href: INSTALL_URL, target: '_blank', rel: 'noopener noreferrer', style: { ...text, color: 'var(--dsw-alias-link)' } }, t('installManual')),
          button('check', actions.check, 'ghost'),
          now.signedIn && button('turnOff', actions.turnOff),
        ], [
          h('p', { key: 'source', style: { ...text, fontSize: 12 } }, fill(t('installSource'), { version, size: Math.ceil(bytes / 1_000_000) }), ' ',
            h('a', { href: TERMS_URL, target: '_blank', rel: 'noopener noreferrer', style: { color: 'var(--dsw-alias-link)' } }, t('terms'))),
          failed && h('p', { key: 'failed', role: 'alert', style: { ...text, color: label('primary') } }, t(`install${failed[0].toUpperCase()}${failed.slice(1)}`)),
        ].filter(Boolean))
      }
        return panel('warning', 'missingTitle', 'missingText', [
        h('a', { key: 'install', href: INSTALL_URL, target: '_blank', rel: 'noopener noreferrer', style: { ...text, color: 'var(--dsw-alias-link)', marginInlineEnd: 4 } }, t('install')),
        button('check', actions.check),
        now.signedIn && button('turnOff', actions.turnOff),
      ])
      case 'signing': if (now.via === 'browser') {
        return panel('ongoing', 'signingTitle', 'browserText', [
          now.link && button('browserAgain', actions.signIn),
          now.terminal && button('useTerminal', actions.signInWithTerminal),
          button('cancel', actions.turnOff, 'ghost'),
        ])
      }
        return panel('ongoing', 'signingTitle', now.command ? 'commandText' : now.fellBack ? 'fellBackText' : 'signingText', [
        now.command && button(copied ? 'copied' : 'copy', actions.copy, 'primary'),
        button(now.command ? 'newCommand' : 'openAgain', actions.signInWithTerminal),
        button('cancel', actions.turnOff, 'ghost'),
      ], now.command ? h('code', { style: { padding: '8px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-3)', fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere', userSelect: 'text' } }, now.command) : null)
      case 'on': {
        // 已登录：状态和额度一块、模型列表一块、关闭和一行说明一块，不再把提示散在各处。
        const [dot, title, body] = now.running ? ['ongoing', 'runningTitle', 'runningText'] : ['done', 'onTitle', 'onText']
        return h('div', { 'data-qoder-state': now.state, style: { display: 'flex', flexDirection: 'column', gap: 16 } },
          old,
          h('section', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            h('div', { role: 'status', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: row }, h(StateDot, { state: dot }), h('strong', { style: { fontSize: 14, lineHeight: '20px', fontWeight: 500, color: label('primary') } }, t(title))),
              h('p', { style: text }, t(body))),
            h(Quota, { t, quota, used: now.used, busy, actions })),
          h(Models, { t, now, busy, asking, actions }),
          h('section', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            h('div', { style: row }, button('turnOff', actions.turnOff)),
            h('p', { style: { ...text, fontSize: 12 } }, t('turnOffHint'))),
          error ? h('p', { role: 'alert', style: { ...text, color: label('primary') } }, t(error)) : null)
      }
      case 'expired': return panel('warning', 'expiredTitle', now.incomplete ? 'incompleteText' : 'expiredText', [button('signInAgain', actions.signIn, 'primary'), now.incomplete && now.terminal && button('useTerminal', actions.signInWithTerminal), button('turnOff', actions.turnOff), now.ownCli && button('removeCli', actions.removeCli, 'ghost')], [old, h(Notice, { key: 'notice', t })])
      default: return panel('idle', 'offTitle', now.incomplete ? 'incompleteText' : 'offText', [button('signIn', actions.signIn, 'primary'), now.incomplete && now.terminal && button('useTerminal', actions.signInWithTerminal), now.ownCli && button('removeCli', actions.removeCli, 'ghost')], [old, h(Notice, { key: 'notice', t })])
    }
  }

  function QoderPage({ t, remote }) {
    const [now, setNow] = React.useState()
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState()
    const [copied, setCopied] = React.useState(false)
    const [quota, setQuota] = React.useState() // undefined：正在读
    const [asking, setAsking] = React.useState() // 等用户同意后要打开的模型
    // 每次请求编号，晚到的旧结果不覆盖新状态。
    const latest = React.useRef(0)
    const acting = React.useRef(false)

    const call = React.useCallback(async (method, failure, ...values) => {
      const id = ++latest.current
      try {
        const response = await remote[method](...values)
        if (response?.ok !== true) throw new Error('remote call failed')
        if (id === latest.current) {
          setNow(response.value)
          // 自动刷新只清掉“读不到状态”，操作失败的提示留到下次操作。
          setError(shown => shown === 'offline' ? undefined : shown)
        }
      } catch { if (id === latest.current) setError(failure) }
    }, [remote])

    React.useEffect(() => {
      const refresh = () => { if (!acting.current) void call('status', 'offline') }
      refresh()
      const timer = setInterval(refresh, POLL_MS)
      return () => { clearInterval(timer); latest.current++ }
    }, [call])

    const readQuota = React.useCallback(async fresh => {
      setQuota(undefined)
      try { const response = await remote.quota(fresh); setQuota(response?.ok === true ? response.value : { usage: null }) } catch { setQuota({ usage: null }) }
    }, [remote])
    const signedIn = now?.state === 'on'
    React.useEffect(() => { if (signedIn) void readQuota(false) }, [signedIn, readQuota])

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
    const agree = async () => { const id = asking; await act('setModel', id, true, true)(); setAsking(undefined) }
    return h(QoderView, { t, now, busy, error, copied, asking, quota, actions: { refreshQuota: () => readQuota(true), setModel, setContext: (id, size) => act('setContext', id, size)(), agree, decline: () => setAsking(undefined), refreshModels: act('refreshModels'), signIn: act('signIn'), signInWithTerminal: act('signInWithTerminal'), turnOff: act('turnOff'), installCli: act('installCli'), cancelInstall: act('cancelInstall'), removeCli: act('removeCli'), check: act('status'), copy } })
  }

  function QoderItem({ view, t, remote }) {
    return view === 'summary' ? t('summary') : h(QoderPage, { t, remote })
  }

  /** 输入框下方的用量提示：只有这个对话用过 Qoder 模型时才显示。 */
  function SessionUsage({ sessionId: id, t, remote }) {
    const [used, setUsed] = React.useState(null)
    React.useEffect(() => {
      setUsed(null)
      if (!id) return undefined
      let alive = true
      const read = () => { void remote.sessionUsage(id).then(response => { if (alive && response?.ok === true) setUsed(response.value) }, () => {}) }
      read()
      const timer = setInterval(read, 5_000)
      return () => { alive = false; clearInterval(timer) }
    }, [id, remote])
    return used ? h('span', { 'data-qoder-usage': '', style: { ...text, fontSize: 12, whiteSpace: 'nowrap', color: label('tertiary') } }, fill(t('sessionUsed'), { last: credits(used.last), total: credits(used.total) })) : null
  }

  async function apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'tokenworks-qoder: texts')
    const unmount = await ctx.remote.$mount({ package: PACKAGE, descriptors })
    ctx.effect(() => unmount, 'tokenworks-qoder: remote calls')
    ctx.inject(['remote.tokenworksQoder'], scope => {
      const t = scope.locale.bind(NS)
      const remote = scope.remote.tokenworksQoder
      const show = () => scope.slots.inject('plugins.item', () => scope.slots.register({
        name: 'plugins.item', id: 'tokenworks-qoder', order: 60, label: () => t('title'), locale: NS, inject: () => ({ remote }),
      }, QoderItem))
      const showUsage = () => scope.slots.inject('conversation.composer.dock', () => scope.slots.register({
        name: 'conversation.composer.dock', id: 'tokenworks-qoder-usage', order: 90, locale: NS, inject: () => ({ remote }),
      }, SessionUsage))
      // 不支持的系统不显示这一项。读不到状态时照常显示，页面会自己重试。
      let alive = true
      scope.effect(() => () => { alive = false }, 'tokenworks-qoder: stop waiting for the first status')
      void remote.status().catch(() => undefined).then(first => {
        if (alive && !(first?.ok === true && first.value?.state === 'unsupported')) { show(); showUsage() }
      })
    })
  }

  return { inject: ['slots', 'remote', 'locale'], apply, QoderView, SessionUsage, descriptors, texts: { zh, en } }
} })
