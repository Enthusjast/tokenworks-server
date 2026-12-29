/**
 * dsh-wechat client half — Settings → WeChat page.
 *
 * Authored directly in the DSH client module format (window.__ModuleLoader__),
 * the same delivery shape as dsh-mcp-manager's prebuilt client bundle: the
 * host-side client-modules service serves this file at /plugins/dsh-wechat/
 * client.js and the browser kernel loads it. Communicates with the host
 * through the plugin's own HTTP API (/wechat/api/*) registered on the GUI
 * webserver, with shared controls from the official client primitives.
 *
 * Layout: one status card (login state, QR, session actions) followed by
 * collapsible groups. A group owns the fields that belong together — the
 * 打字合并 switch and its three window parameters share one group — so the
 * page shows six one-line summaries instead of fifteen controls at once.
 * Collapse state is per-browser (localStorage), never persisted host-side.
 */
window.__ModuleLoader__.load({
	id: "@eduwork/dsh-wechat",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const createElement = react.createElement;
		const { Button, Input, Switch, SegmentedControl, Tooltip, IconChevronRightOutlineRegular, IconQuestionOutlineRegular } = require("@deepseek-ai/dsh-client-ui-primitives");

		const messages = {
		  "zh": {
		    "nav": "微信",
		    "catalogLanguage": "zh",
		    "binding": "微信会话绑定",
		    "bindingRunning": "正在绑定当前会话…",
		    "phaseIdle": "未登录",
		    "phaseWaiting": "等待扫码",
		    "phaseScanned": "已扫码，待确认",
		    "phaseLoggedIn": "已登录",
		    "phaseFailed": "登录失败",
		    "copyExample": "点击复制这条",
		    "copied": " · 已复制",
		    "collapseExamples": "收起示例",
		    "searchPlaceholder": "搜索指令，如「模型」「会话」「/merge」",
		    "searchCommands": "搜索指令",
		    "collapseAll": "全部收起",
		    "on": "开",
		    "unset": "未设置",
		    "allowlistUnlimited": "白名单 不限",
		    "done": "完成",
		    "restoredNumbers": "空白数字项已恢复为已保存的值",
		    "saved": "配置已保存",
		    "mergeOff": "已关闭 · 每条消息各自一轮",
		    "promptOff": "已关闭 · 不注入",
		    "remoteEscalation": "远程放宽权限",
		    "anyPath": "任意路径发送",
		    "loadingHelp": "正在加载命令帮助…",
		    "noHelp": "暂无命令说明",
		    "retry": "重试",
		    "monitorRunning": "监控运行中",
		    "helpTitle": "查看全部微信指令和说明",
		    "hideHelp": "收起指令",
		    "sendFirstMessage": "请在微信中给刚绑定的机器人发一条消息（任意内容），收到回复后连接才算完成；在此之前词元工坊无法向微信推送消息。",
		    "qrAlt": "扫码登录二维码",
		    "loadingQr": "正在获取二维码…",
		    "scanConfirm": "用微信扫描二维码，确认后自动登录",
		    "signIn": "扫码登录",
		    "signInHint": "点击后显示二维码，5 分钟内用微信扫码确认",
		    "scanAgain": "重新扫码",
		    "confirmLogout": "确定退出微信登录？",
		    "restartHint": "新安装或者更新本插件后，建议重启应用再使用",
		    "connectionTitle": "连接与默认行为",
		    "connectionDescription": "这里决定：新会话在哪个文件夹干活、它主动给你发消息每分钟能发多少条，以及谁能用微信指挥它。",
		    "cwd": "工作目录",
		    "cwdHelp": "微信里新开的会话，默认在哪个文件夹干活。已经用 /workspace 或 /session switch 切过项目的不受影响，仍用你切的。",
		    "rateLimit": "推送限流",
		    "rateLimitHelp": "它主动给你发消息（send_wechat 工具）每分钟最多几条，默认 10，填 0 = 不限。超了就当场失败并告诉它别刷屏，而不是继续轰炸你。留空 = 保持原来的值。",
		    "rateLimitUnit": "每分钟推送上限",
		    "allowlist": "入站白名单",
		    "allowlistHelp": "只允许扫码账号使用微信入口；名单可进一步限制该账号，一行一个 ID，也可用逗号分隔。留空仍不会接受其他账号。微信中发送 /status 可查看自己的 ID。",
		    "allowlistPlaceholder": "留空 = 不额外限制扫码账号",
		    "deliveryTitle": "消息推送",
		    "deliveryDescription": "决定微信里出现多少内容、什么时候出现。「工作步骤展示」从「标准」到「简洁」再到「极简」越来越安静。`/status` 的详细程度也在这一组。",
		    "crossSessionNotify": "跨会话决策推送",
		    "crossSessionNotifyHelp": "别的会话（不是你现在聊的这个）需要你拍板的权限卡、提问卡，也整张推到微信，你可以直接回复。默认关闭。",
		    "notifyTaskEvents": "跨会话任务完成提醒",
		    "notifyTaskEventsHelp": "别的会话的任务做完或者报错了，也用微信提醒你一声。跟上面的决策推送互相独立，默认关闭。",
		    "notifyTaskFullReply": "完整显示任务完成回复",
		    "notifyTaskFullReplyHelp": "默认关闭：完成提醒只带最后 80 字摘要，一眼看完，适合只要知道「做完了」的场景。打开后，提醒里带该会话这一轮回答的**全文**，不用切过去也知道结论——但长回答会占掉不少消息额度（微信一个窗口最多连发 10 条）。只在上面「跨会话任务完成提醒」打开时生效。",
		    "requiresTaskEvents": "仅在「跨会话任务完成提醒」开启时生效",
		    "workSteps": "工作步骤展示",
		    "workStepsHelp": "微信里能看到多少执行过程。「极简」整件事做完只发一条最终结论，多轮自动续跑也只发一条，权限卡、提问卡、报错照样立刻发，等不及就发 /flush 立刻取回；「简洁」每轮只发最后那段回复；「标准」把思考过程和工具调用合成一条「执行过程」一起发。微信端也能用 /steps 极简|简洁|标准 切换，和这里同一个值。",
		    "stepsMinimal": "极简",
		    "stepsConcise": "简洁",
		    "stepsStandard": "标准",
		    "statusDetail": "状态详细程度",
		    "statusDetailHelp": "微信发 /status 时，末尾「会话级状态」显示多少。选「简洁」只显示 [模式]（plan / goal 等）和 [后台任务]（这个会话还在跑的后台任务，没有就整段不出现）；选「详细」把用量、会话、其它几段也全列出来。默认简洁。上面的工作区、会话、模型、权限、各开关状态两种模式都一样。微信端也能用 /status brief|full 切换，和这里同一个值。",
		    "brief": "简洁",
		    "mergeTitle": "打字合并",
		    "mergeDescription": "一句话分几段发的时候，把连着几条合成一轮，免得每一段都单独跑一轮。默认关闭：打开后每条消息会多等几秒。",
		    "mergeHelp": "默认关闭：每条微信消息各自跑一轮。打开后，你连着发的几条会等你停手几秒再合成一轮（一句话分几段发不用跑好几轮）。消息末尾加 `..` 表示还要接着说，加 `!!` 表示马上提交；图片和文件不参与合并。微信端也能用 /merge on|off 切换，和这里同一个值。",
		    "requiresMerge": "开启「打字合并」后，下面这些参数才生效。",
		    "mergeSilence": "静默窗口",
		    "mergeSilenceHelp": "你停手多久之后就把已发的几条合成一轮，单位毫秒，默认 3000 = 3 秒。填 0 等于关掉合并（每条消息各自一轮，和 /merge off 一样）。",
		    "mergeSilenceUnit": "静默窗口（毫秒）",
		    "mergeMax": "条数上限",
		    "mergeMaxHelp": "一批最多攒几条，默认 10 条。攒够就立刻发出去，防止一直堆着不发。",
		    "mergeRelease": "强制放行",
		    "mergeReleaseHelp": "最多憋多久，单位毫秒，默认 180000 = 3 分钟。到点不管怎样都发出去，宁可分成两轮，也不会让你的消息一直卡着。",
		    "mergeReleaseUnit": "强制放行（毫秒）",
		    "mergeSuffix": "合并后缀 `..` / `!!`",
		    "mergeSuffixHelp": "要不要认消息末尾的 `..`（继续追加，先别发）和 `!!`（马上提交）。打开时这两个符号会从正文里去掉；关掉后它们只是普通文字。",
		    "mediaTitle": "图片与文件",
		    "mediaDescription": "图片或文件与随后一条文字合并为同一轮；并决定附件的呈现方式：可点击的 @引用，或一行文件路径。两者默认关闭。",
		    "mediaMerge": "图片/文件与文字合并发送",
		    "mediaMergeHelp": "默认关闭：图是图、话是话，分两轮跑，AI 先看到图再看到你的问题。打开后，没配文字的图片/文件/视频会先等一等，等你下一条文字到达时合成一轮发出去，AI 一次就同时拿到图和「图要它做什么」。图下面自带文字时照旧立刻发；语音不参与；等太久（见下面「附件等待」）就先单独发出去，不会一直挂着。微信端也能用 /media on|off 切换，和这里同一个值。",
		    "requiresMedia": "开启「图片/文件与文字合并发送」后，下面的等待时间才生效；交付措辞一直生效。",
		    "mediaWait": "附件等待",
		    "mediaWaitHelp": "图片/文件最多等你多久，单位毫秒，默认 180000 = 3 分钟。等到还没等来那句话就先单独发出去——没人提问的图也值得看一眼，通道更不能一直挂着。实际等待取它和「打字合并 → 强制放行」里更短的那个。",
		    "mediaWaitUnit": "附件等待（毫秒）",
		    "mediaAtRef": "以 @引用 方式交给 AI",
		    "mediaAtRefHelp": "关闭（默认）：附件写作「文件已保存到: 路径」一行普通路径，任何环境均可正常阅读。打开：写作 @路径（路径含空格时加引号），在桌面端是可点击的引用，但需要宿主挂载文件引用功能；未挂载时只会显示一行 @C:/…。两种写法都只告知 AI 文件位置，不会把文件内容写入对话，大文件同样如此。文件均先保存到本机。微信端可用 /media at|path 切换。",
		    "promptTitle": "微信渠道提示词",
		    "promptDescription": "给 AI 加一句「你现在是在微信里跟人聊天」的说明，它回话会更短、更像聊天。只在微信发来的那一轮生效，在桌面端打字时自动不生效。",
		    "promptHelp": "打开后，微信发来的那一轮会带上下面这段话，让它知道自己在微信里跟你聊天；在桌面端打字时不会带上。微信端也能用 /surface on|off 切换。",
		    "promptBody": "提示词正文",
		    "promptBodyHelp": "只在这个页面里改。微信发消息时这段文字会一起带给 AI；留空就等于不注入。",
		    "promptPlaceholder": "你正在通过微信(WeChat)与用户聊天…",
		    "securityTitle": "安全边界",
		    "securityDescription": "默认全部关着，也就是权限最小的状态。下面任何一项打开，都等于让一条微信消息获得更大的本机权限，请确认你真的需要。",
		    "allowEscalation": "允许微信放宽全局默认权限",
		    "allowEscalationHelp": "默认关闭：在微信里发 /perm default 只能把默认权限调严，不能调松（danger-full-access 这种放开的会被拒绝）。因为那个默认值是对所有新会话生效的，跟微信无关，属于提权，只该在本机设置页点。当前会话的 /perm switch 不受影响。确实需要远程改全局默认时才打开。",
		    "allowAnyPath": "允许 send_wechat 发送任意路径",
		    "allowAnyPathHelp": "默认关闭：AI 只能把你当前项目里的文件发到微信，别处的一律拒绝。打开后它能把电脑上任意文件发给你——只在你确实需要时才打开。",
		    "fileLimit": "外发文件上限",
		    "fileLimitHelp": "它发文件给你时的大小上限，单位字节，默认 20971520 = 20 MiB。超了就直接拒绝，不会先读进内存。",
		    "fileLimitUnit": "外发文件上限（字节）",
		    "save": "保存配置",
		    "dirty": "有未保存的修改",
		    "saveWithoutUser": "（暂无绑定用户也可保存，重新扫码后仍然生效）",
		    "limitsTitle": "已知限制",
		    "limitsSummary": "3 条微信平台限制",
		    "limitWindow": "微信 iLink 通道限制：bot 单窗口最多连续向同一用户发送 10 条消息，达到上限后必须由用户在微信端主动发一条消息才能解锁并继续推送（超过的部分会进 /next 缓存队列）。",
		    "limitTime": "用户最后一次在微信端发消息后的 24 小时内 bot 可以主动向其发送消息，超过 24 小时未互动则需要用户先在微信发一条消息才能继续接收 bot 回复（微信平台策略，非本插件限制）。",
		    "limitAudio": "发不出原生语音气泡：bot 发的语音条会被微信客户端整条丢弃——服务端返回成功、审计也记成已发送，手机端却什么都没有（连占位都没有），所以目前音频都当作普通文件发送。另外入站语音不受影响，会被微信自动转成文字，DSH 无需配置语音转文本。",
		    "expandExamples": "展开全部示例",
		    "expandAll": "全部展开",
		    "off": "关",
		    "monitorStopped": "监控未运行",
		    "help": "指令帮助",
		    "logout": "退出登录",
		    "full": "详细",
		    "exampleCount": "共 {count} 条示例，展开查看全部",
		    "exampleLabel": "查看 {command} 的用法示例",
		    "noMatches": "没有找到包含「{query}」的指令。换个说法试试，或者清空搜索框。",
		    "minutes": "{count} 分钟",
		    "seconds": "{count} 秒",
		    "allowlistCount": "白名单 {count} 个",
		    "loadFailed": "加载失败 (HTTP {status})",
		    "actionFailed": "失败 (HTTP {status})",
		    "saveFailed": "保存失败 (HTTP {status})",
		    "helpFailed": "无法加载命令帮助 (HTTP {status})",
		    "mergeSummary": "已开启 · 静默 {pause}ms · 上限 {max} 条 · 强制 {wait}",
		    "deliverySummary": "工作步骤 {steps} · 决策推送 {decisions} · 任务提醒 {tasks}{reply} · 状态 {status}",
		    "fullReply": "全文",
		    "summaryReply": "摘要",
		    "mediaOnSummary": "合并 开 · 等待 {wait} · {format}",
		    "mediaOffSummary": "合并 关 · 附件各自一轮 · {format}",
		    "references": "@引用",
		    "paths": "路径",
		    "connectionSummary": "{cwd} · 限流 {rate}/分 · {allowlist}",
		    "noFolder": "未设置目录",
		    "folderSet": "已设置目录",
		    "unlimited": "不限",
		    "promptSummary": "已开启 · {count} 字",
		    "fileLimitSummary": "文件上限 {size}",
		    "relaxedSummary": "已放宽：{options} · {limit}",
		    "restrictedSummary": "默认收紧 · {limit}",
		    "boundUsers": "已绑定微信用户: {count}"
		  },
		  "en": {
		    "nav": "WeChat",
		    "binding": "WeChat session binding",
		    "bindingRunning": "Binding the current session…",
		    "phaseIdle": "Not signed in",
		    "phaseWaiting": "Waiting for scan",
		    "phaseScanned": "Scanned; confirm in WeChat",
		    "phaseLoggedIn": "Signed in",
		    "phaseFailed": "Sign-in failed",
		    "copyExample": "Copy this example",
		    "copied": " · Copied",
		    "collapseExamples": "Collapse examples",
		    "searchPlaceholder": "Search commands, e.g. model, session or /merge",
		    "searchCommands": "Search commands",
		    "collapseAll": "Collapse all",
		    "on": "On",
		    "unset": "Not set",
		    "allowlistUnlimited": "Allowlist: unrestricted",
		    "done": "Done",
		    "restoredNumbers": "Empty numeric fields were restored to their saved values",
		    "saved": "Configuration saved",
		    "mergeOff": "Off · each message starts a turn",
		    "promptOff": "Off · no prompt added",
		    "remoteEscalation": "remote permission escalation",
		    "anyPath": "unrestricted file paths",
		    "loadingHelp": "Loading command help…",
		    "noHelp": "No command help available",
		    "retry": "Retry",
		    "monitorRunning": "Listening",
		    "helpTitle": "View all WeChat commands and descriptions",
		    "hideHelp": "Hide commands",
		    "sendFirstMessage": "Send the newly connected bot a message in WeChat. The connection is ready after you receive a reply; TokenWorks cannot push messages to WeChat before then.",
		    "qrAlt": "QR code for WeChat sign-in",
		    "loadingQr": "Getting a QR code…",
		    "scanConfirm": "Scan with WeChat and confirm to sign in",
		    "signIn": "Scan to sign in",
		    "signInHint": "Click to show a QR code, then confirm in WeChat within 5 minutes",
		    "scanAgain": "Scan again",
		    "confirmLogout": "Sign out of WeChat?",
		    "restartHint": "Restart the application after installing or updating this plugin",
		    "connectionTitle": "Connection and defaults",
		    "connectionDescription": "Choose the default folder for new sessions, outgoing message limit and allowed WeChat sender.",
		    "cwd": "Working folder",
		    "cwdHelp": "Default folder for new WeChat sessions. Sessions explicitly switched with /workspace or /session switch keep their chosen project.",
		    "rateLimit": "Push rate limit",
		    "rateLimitHelp": "Maximum send_wechat tool messages per minute; default 10. Use 0 for no limit. Excess requests fail immediately. Leave blank to keep the saved value.",
		    "rateLimitUnit": "Maximum pushes per minute",
		    "allowlist": "Incoming allowlist",
		    "allowlistHelp": "Optional additional restriction on the account that scanned the QR code. Enter one WeChat ID per line or separate IDs with commas. Other senders are always rejected. Use /status in WeChat to find your ID.",
		    "allowlistPlaceholder": "Leave blank for no additional restriction",
		    "deliveryTitle": "Message delivery",
		    "deliveryDescription": "Choose how much content reaches WeChat and when. Work steps get quieter from Standard to Concise to Minimal. This group also controls /status detail.",
		    "crossSessionNotify": "Decisions from other sessions",
		    "crossSessionNotifyHelp": "Forward approval and question cards from other sessions to WeChat so you can answer them there. Off by default.",
		    "notifyTaskEvents": "Task completion from other sessions",
		    "notifyTaskEventsHelp": "Notify you when a task in another session finishes or fails. Independent of decision forwarding; off by default.",
		    "notifyTaskFullReply": "Include the full completed reply",
		    "notifyTaskFullReplyHelp": "Off by default: completion notices include the last 80 characters. Enable to include the full reply, which can consume more of the 10-message WeChat window. Requires task completion notices.",
		    "requiresTaskEvents": "Requires task completion notices from other sessions",
		    "workSteps": "Work steps",
		    "workStepsHelp": "How much of the work reaches WeChat. Minimal sends one final result after the entire task, including automatic continuations; approval cards, questions and errors still arrive immediately, and /flush delivers now. Concise sends the last reply of each turn. Standard also sends reasoning and tool calls as a progress message. /steps minimal|concise|standard changes the same setting.",
		    "stepsMinimal": "Minimal",
		    "stepsConcise": "Concise",
		    "stepsStandard": "Standard",
		    "statusDetail": "Status detail",
		    "statusDetailHelp": "Controls the session detail at the end of /status. Brief shows modes (plan, goal) and background tasks when present. Full also shows usage and other session details. Workspace, model, permissions and switches appear in both. /status brief|full changes this setting.",
		    "brief": "Brief",
		    "mergeTitle": "Combine typed messages",
		    "mergeDescription": "Combine consecutive messages into one turn when you split a sentence across messages. Off by default; enabling it adds a short wait.",
		    "mergeHelp": "Off by default: each message starts a turn. Enable to wait briefly after typing and combine consecutive messages. End with `..` to keep adding, or `!!` to submit immediately. Images and files use the separate attachment setting. /merge on|off changes this setting.",
		    "requiresMerge": "These parameters apply when message combining is enabled.",
		    "mergeSilence": "Typing pause",
		    "mergeSilenceHelp": "Wait after the last message, in milliseconds. Default 3000 (3 seconds). Use 0 to send each message separately, as with /merge off.",
		    "mergeSilenceUnit": "Typing pause (ms)",
		    "mergeMax": "Message limit",
		    "mergeMaxHelp": "Maximum messages in a batch; default 10. Reaching the limit submits the batch immediately.",
		    "mergeRelease": "Maximum wait",
		    "mergeReleaseHelp": "Maximum hold time in milliseconds; default 180000 (3 minutes). Submit at the deadline even if more messages may follow.",
		    "mergeReleaseUnit": "Maximum wait (ms)",
		    "mergeSuffix": "Recognize `..` / `!!` suffixes",
		    "mergeSuffixHelp": "Recognize trailing `..` (keep adding) and `!!` (submit now). These suffixes are removed from the message when enabled; otherwise they remain ordinary text.",
		    "mediaTitle": "Images and files",
		    "mediaDescription": "Combine an attachment with the next text message, and choose plain file paths or clickable @references. Both options are off by default.",
		    "mediaMerge": "Combine attachments and text",
		    "mediaMergeHelp": "Off by default: attachments and text start separate turns. Enable to hold images, files or videos until the next text message, so the model receives the attachment and its instructions together. Attachments with captions send immediately. Voice messages are not held. Uncaptioned attachments send when the timeout expires. /media on|off changes this setting.",
		    "requiresMedia": "The wait applies when attachment combining is enabled. Reference formatting applies independently.",
		    "mediaWait": "Attachment wait",
		    "mediaWaitHelp": "Maximum attachment hold time in milliseconds; default 180000 (3 minutes). Use the shorter of this value and the typed-message maximum wait. An attachment sends on its own when the wait expires.",
		    "mediaWaitUnit": "Attachment wait (ms)",
		    "mediaAtRef": "Use @references for attachments",
		    "mediaAtRefHelp": "Off by default: describe attachments with a plain saved-file path. Enable for @path references, clickable when the desktop supports file references. Both formats identify a local file; neither embeds its contents into the message. /media at|path changes this setting.",
		    "promptTitle": "WeChat prompt",
		    "promptDescription": "Tell the model that this turn is coming from WeChat to encourage concise replies. Applies only to turns received from WeChat.",
		    "promptHelp": "Include the prompt below only on incoming WeChat turns. Desktop turns are unaffected. /surface on|off changes this setting.",
		    "promptBody": "Prompt text",
		    "promptBodyHelp": "Edit this text here. It accompanies messages from WeChat; leave it empty to add no prompt.",
		    "promptPlaceholder": "You are chatting with the user through WeChat…",
		    "securityTitle": "Security",
		    "securityDescription": "Both options are off by default. Enabling them gives WeChat messages more access to this computer. Enable only when needed.",
		    "allowEscalation": "Allow WeChat to relax global default permissions",
		    "allowEscalationHelp": "Off by default: /perm default can tighten global defaults but cannot relax them, for example to danger-full-access. Global defaults affect all new sessions. The current session’s /perm switch is separate. Enable only if you need to change global defaults remotely.",
		    "allowAnyPath": "Allow send_wechat to send any file path",
		    "allowAnyPathHelp": "Off by default: outgoing files must stay within the allowed project roots. Enable to allow files elsewhere on this computer.",
		    "fileLimit": "Outgoing file size limit",
		    "fileLimitHelp": "Maximum outgoing file size in bytes; default 20971520 (20 MiB). Oversized files are rejected before being read into memory.",
		    "fileLimitUnit": "Outgoing file size limit (bytes)",
		    "save": "Save configuration",
		    "dirty": "Unsaved changes",
		    "saveWithoutUser": "Settings can be saved before connecting a WeChat user and survive signing in again.",
		    "limitsTitle": "Known limits",
		    "limitsSummary": "3 WeChat platform limits",
		    "limitWindow": "The WeChat iLink channel allows up to 10 consecutive bot messages to the same user per window. Send a message in WeChat to unlock further replies. Excess messages wait in the /next queue.",
		    "limitTime": "The bot can send messages within 24 hours of your last WeChat message. After that, send another message in WeChat before receiving more replies.",
		    "limitAudio": "Native outgoing voice bubbles are not delivered by WeChat even if the server reports success, so audio is sent as an ordinary file. Incoming voice is transcribed by WeChat and needs no local speech-to-text configuration.",
		    "expandExamples": "Expand all examples",
		    "expandAll": "Expand all",
		    "off": "Off",
		    "monitorStopped": "Not listening",
		    "help": "Command help",
		    "logout": "Sign out",
		    "full": "Full",
		    "exampleCount": "{count} examples; expand to see all",
		    "exampleLabel": "Examples for {command}",
		    "noMatches": "No commands match “{query}”. Try another term or clear the search.",
		    "minutes": "{count} min",
		    "seconds": "{count} sec",
		    "allowlistCount": "Allowlist: {count}",
		    "loadFailed": "Could not load settings (HTTP {status})",
		    "actionFailed": "Request failed (HTTP {status})",
		    "saveFailed": "Could not save settings (HTTP {status})",
		    "helpFailed": "Could not load command help (HTTP {status})",
		    "mergeSummary": "On · pause {pause} ms · max {max} · wait {wait}",
		    "deliverySummary": "Work steps {steps} · decisions {decisions} · tasks {tasks}{reply} · status {status}",
		    "fullReply": "full reply",
		    "summaryReply": "summary",
		    "mediaOnSummary": "Combining on · wait {wait} · {format}",
		    "mediaOffSummary": "Combining off · separate turns · {format}",
		    "references": "@references",
		    "paths": "paths",
		    "connectionSummary": "{cwd} · {rate}/min · {allowlist}",
		    "noFolder": "No folder set",
		    "folderSet": "Folder set",
		    "unlimited": "unlimited",
		    "promptSummary": "On · {count} characters",
		    "fileLimitSummary": "Max file {size}",
		    "relaxedSummary": "Expanded: {options} · {limit}",
		    "restrictedSummary": "Restricted defaults · {limit}",
		    "boundUsers": "Connected WeChat users: {count}",
		    "catalogLanguage": "en",
		    "catalog.intro": "Messages starting with / are commands. Expand a command to see examples; click an example to copy it.",
		    "catalog.footer": "Native DSH commands such as /plan, /goal and /compact also work in WeChat. Send /help to see the commands registered in the current session.",
		    "catalog.group.basics.title": "Basics",
		    "catalog.group.basics.blurb": "Show help or status, or stop a task.",
		    "catalog.group.navigate.title": "Conversations and projects",
		    "catalog.group.navigate.blurb": "A conversation is an independent chat; a project is a working folder.",
		    "catalog.group.model.title": "Models and access",
		    "catalog.group.model.blurb": "Choose models, reasoning levels and which files can be read or changed.",
		    "catalog.group.pacing.title": "Reply timing",
		    "catalog.group.pacing.blurb": "Choose what reaches WeChat and when.",
		    "catalog.group.reference.title": "References and history",
		    "catalog.group.reference.blurb": "Reference conversations or files, or read earlier turns.",
		    "catalog.group.card.title": "Pending cards",
		    "catalog.group.card.blurb": "Dismiss permission and question cards awaiting a response.",
		    "catalog.help.summary": "Show commands and examples",
		    "catalog.help.usage": "/help | /help <command or alias> (also /h or /?)",
		    "catalog.help.note.0": "List all commands",
		    "catalog.help.note.1": "Show all examples for this command",
		    "catalog.help.note.2": "The full name works too",
		    "catalog.help.note.3": "Same as /help",
		    "catalog.help.note.4": "Same as /help",
		    "catalog.status.summary": "Show brief or full status",
		    "catalog.status.usage": "/status [brief|full]",
		    "catalog.status.note.0": "Show status using the saved display mode",
		    "catalog.status.note.1": "Show mode and background tasks only",
		    "catalog.status.note.2": "Show all four session status sections",
		    "catalog.stop.summary": "Stop the current task",
		    "catalog.stop.usage": "/stop",
		    "catalog.stop.note.0": "Files already changed are not rolled back",
		    "catalog.next.summary": "Send replies held by rate limits",
		    "catalog.next.usage": "/next",
		    "catalog.next.note.0": "Send messages held by the WeChat limit",
		    "catalog.session.summary": "List, switch, pin or create conversations (/new)",
		    "catalog.session.usage": "/session list [current] [all|count] | switch [current] <number> | pin [number] | unpin [number] | new | status (/s alone shows status)",
		    "catalog.session.note.0": "List the latest 20 conversations; pins are marked 📌",
		    "catalog.session.note.1": "List only conversations in this project",
		    "catalog.session.note.2": "List all conversations",
		    "catalog.session.note.3": "Switch to number 3 from /s list",
		    "catalog.session.note.4": "Switch to number 2 in the current project",
		    "catalog.session.note.5": "Pin number 3",
		    "catalog.session.note.6": "Pin the current conversation",
		    "catalog.session.note.7": "Unpin number 3",
		    "catalog.session.note.8": "Unpin the current conversation",
		    "catalog.session.note.9": "Create a conversation",
		    "catalog.session.note.10": "Create a conversation (same as /s new)",
		    "catalog.session.note.11": "Show the current conversation status",
		    "catalog.fork.summary": "Branch from a turn in this conversation",
		    "catalog.fork.usage": "/fork list [all|count] | show <number> | switch <number> (/fork alone lists turns)",
		    "catalog.fork.note.0": "List the latest 20 turns and the total count",
		    "catalog.fork.note.1": "Same as /fork",
		    "catalog.fork.note.2": "List the latest 50 turns",
		    "catalog.fork.note.3": "List every turn",
		    "catalog.fork.note.4": "Show the full question and reply for turn 3",
		    "catalog.fork.note.5": "Branch into a new conversation from turn 3",
		    "catalog.workspace.summary": "List, switch or add workspaces",
		    "catalog.workspace.usage": "/workspace list [all|count] | status | switch <number|path> | add <path> (/ws alone shows status)",
		    "catalog.workspace.note.0": "List the latest 20 workspaces",
		    "catalog.workspace.note.1": "List all workspaces",
		    "catalog.workspace.note.2": "Show the current workspace folder",
		    "catalog.workspace.note.3": "Switch to number 2",
		    "catalog.workspace.note.4": "Switch using a folder path",
		    "catalog.workspace.note.5": "Add a workspace and switch to it",
		    "catalog.preset.summary": "Change the current or default preset",
		    "catalog.preset.usage": "/preset list | switch <name|number> | default [name|number] | status (/p alone shows status)",
		    "catalog.preset.note.0": "List presets, marking the current and default choices",
		    "catalog.preset.note.1": "Change this conversation before its first message",
		    "catalog.preset.note.2": "Select a preset by name",
		    "catalog.preset.note.3": "Show the default for new conversations",
		    "catalog.preset.note.4": "Save the default for new conversations immediately",
		    "catalog.preset.note.5": "Show the current and default presets",
		    "catalog.model.summary": "List or switch models",
		    "catalog.model.usage": "/model list [provider] | switch <provider/model> | status (/model alone shows status)",
		    "catalog.model.note.0": "List providers",
		    "catalog.model.note.1": "List models from this example provider",
		    "catalog.model.note.2": "Switch immediately to this example model",
		    "catalog.model.note.3": "Show the current model",
		    "catalog.reasoning.summary": "Choose the reasoning level",
		    "catalog.reasoning.usage": "/reasoning [list | switch <level> | default]",
		    "catalog.reasoning.note.0": "Show the current and available levels",
		    "catalog.reasoning.note.1": "List levels supported by this model",
		    "catalog.reasoning.note.2": "Select high",
		    "catalog.reasoning.note.3": "Chinese level names are also accepted",
		    "catalog.reasoning.note.4": "Restore the model default",
		    "catalog.perm.summary": "Inspect or change file access",
		    "catalog.perm.usage": "/perm status | list | switch <name|number> | default [name|number] (/perm alone shows status)",
		    "catalog.perm.note.0": "List access modes",
		    "catalog.perm.note.1": "Show the current mode and the default for new conversations",
		    "catalog.perm.note.2": "Change this conversation immediately",
		    "catalog.perm.note.3": "Select an access mode by name for this conversation",
		    "catalog.perm.note.4": "Set mode 1 as the default for new conversations",
		    "catalog.perm.note.5": "Show the default for new conversations",
		    "catalog.team.summary": "Turn agent teamwork on or off",
		    "catalog.team.usage": "/team [on | off | toggle | status] (/team alone shows the status)",
		    "catalog.team.note.0": "Show the current status and shared task count",
		    "catalog.team.note.1": "Turn on: agents coordinate through a shared task board",
		    "catalog.team.note.2": "Turn off: teamwork tools stop, existing tasks are kept",
		    "catalog.team.note.3": "Switch between on and off",
		    "catalog.team.note.4": "Same as /team",
		    "catalog.enter.summary": "Choose how messages arrive during a task",
		    "catalog.enter.usage": "/enter [status | queue | steer]",
		    "catalog.enter.note.0": "Show the current delivery mode",
		    "catalog.enter.note.1": "Same as /enter",
		    "catalog.enter.note.2": "Insert the message into the running turn",
		    "catalog.enter.note.3": "Wait for the next turn",
		    "catalog.enter.note.4": "Chinese alias for queue",
		    "catalog.steps.summary": "Work steps: minimal / concise / standard",
		    "catalog.steps.usage": "/steps [minimal|concise|standard] (the Chinese mode names also work)",
		    "catalog.steps.note.0": "Current mode and held replies",
		    "catalog.steps.note.1": "One final result for the whole task",
		    "catalog.steps.note.2": "Final reply of each turn only",
		    "catalog.steps.note.3": "Progress and replies",
		    "catalog.flush.summary": "Send the result held in minimal mode now",
		    "catalog.flush.usage": "/flush (also /f)",
		    "catalog.flush.note.0": "Retrieve held replies",
		    "catalog.flush.note.1": "Same as /flush; not short for /steps",
		    "catalog.merge.summary": "Combine typed messages into one turn",
		    "catalog.merge.usage": "/merge on|off|status; end text with `..` to keep adding or `!!` to submit now",
		    "catalog.merge.note.0": "Enable combining after a typing pause",
		    "catalog.merge.note.1": "Disable and submit held messages",
		    "catalog.merge.note.2": "Show the window, limit and held count",
		    "catalog.merge.note.3": "Show the window, limit and held count",
		    "catalog.merge.note.4": "Keep adding without sending; requires /merge on",
		    "catalog.merge.note.5": "Submit immediately; requires /merge on",
		    "catalog.media.summary": "Combine attachments and text",
		    "catalog.media.usage": "/media on|off | at|path | status",
		    "catalog.media.note.0": "Combine attachments with the next text message",
		    "catalog.media.note.1": "Disable and submit held attachments",
		    "catalog.media.note.2": "Represent attachments as @references",
		    "catalog.media.note.3": "Represent attachments as saved file paths",
		    "catalog.media.note.4": "Show both settings",
		    "catalog.media.note.5": "Show both settings",
		    "catalog.notify.summary": "Notify about other conversations",
		    "catalog.notify.usage": "/notify on|off|status; /notify tasks on|off",
		    "catalog.notify.note.0": "Forward cards from other conversations to WeChat",
		    "catalog.notify.note.1": "Disable cross-conversation notifications",
		    "catalog.notify.note.2": "Also notify when tasks finish or fail",
		    "catalog.notify.note.3": "Disable task notifications only",
		    "catalog.notify.note.4": "Show both settings",
		    "catalog.notify.note.5": "Show both settings",
		    "catalog.surface.summary": "Toggle the WeChat channel prompt",
		    "catalog.surface.usage": "/surface on|off|status",
		    "catalog.surface.note.0": "Include the channel prompt",
		    "catalog.surface.note.1": "Disable the channel prompt",
		    "catalog.surface.note.2": "Show status; edit the text in settings",
		    "catalog.surface.note.3": "Show status; edit the text in settings",
		    "catalog.raw.summary": "Forward commands and text unchanged",
		    "catalog.raw.usage": "/raw on|off|once|status (only /raw is handled locally while enabled)",
		    "catalog.raw.note.0": "Forward following messages directly to the agent",
		    "catalog.raw.note.1": "Forward the next message, then disable",
		    "catalog.raw.note.2": "Disable; this command still works while enabled",
		    "catalog.raw.note.3": "Show whether direct forwarding is enabled",
		    "catalog.raw.note.4": "Same as /raw",
		    "catalog.at.summary": "Reference conversations or files",
		    "catalog.at.usage": "/at [s <number|keyword> | f <path> | rm <number> | clear]",
		    "catalog.at.note.0": "Show references; up to 3 conversations and 8 files",
		    "catalog.at.note.1": "Reference conversation number 2",
		    "catalog.at.note.2": "Search conversations by this example keyword",
		    "catalog.at.note.3": "Reference this example file",
		    "catalog.at.note.4": "Quote a path containing spaces",
		    "catalog.at.note.5": "Remove reference number 1",
		    "catalog.at.note.6": "Clear all references",
		    "catalog.history.summary": "Read previous turns",
		    "catalog.history.usage": "/history [list [all|count] | show <number>] (the default is 5 recent turns)",
		    "catalog.history.note.0": "Show the latest 5 turns and the full last turn",
		    "catalog.history.note.1": "List the latest 10 turns",
		    "catalog.history.note.2": "List all turns",
		    "catalog.history.note.3": "Show the full question and reply for turn 3",
		    "catalog.skill.summary": "Inspect skills for this conversation",
		    "catalog.skill.usage": "/skill [number or skill name]",
		    "catalog.skill.note.0": "List skills with numbers and short descriptions",
		    "catalog.skill.note.1": "Same as /skill",
		    "catalog.skill.note.2": "Show details for skill number 2",
		    "catalog.skill.note.3": "Show a skill by name",
		    "catalog.rq.summary": "Dismiss pending cards",
		    "catalog.rq.usage": "/rq; use P1=/rq for a specific card; /rp rejects permission cards only",
		    "catalog.rq.note.0": "Dismiss all cards for this conversation",
		    "catalog.rq.note.1": "Dismiss card number 1 only",
		    "catalog.rq.note.2": "Reject permission cards only"
		  }
		};

		const inject = ["slots", "locale"];

		/** localStorage key holding the set of expanded group ids. */
		const OPEN_KEY = "dsh-wechat/settings-open";
		/** localStorage key holding whether the 指令帮助 sheet was left open. */
		const HELP_OPEN_KEY = "dsh-wechat/help-open";

		const css = `
.wx_section{display:flex;flex-direction:column;gap:16px;padding:0 0 24px;color:var(--dsw-alias-label-primary)}
.wx_card{display:flex;flex-direction:column;gap:10px}
.wx_row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.wx_badge{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wx_badge.err,.wx_err{color:var(--dsw-alias-state-error-primary)}
.wx_btn{flex-shrink:0}
.wx_btn.danger{color:var(--dsw-alias-state-error-primary)}
.wx_meta,.wx_err,.wx_ok,.wx_dirty{font-size:12px;line-height:18px}
.wx_meta,.wx_ok,.wx_dirty{color:var(--dsw-alias-label-secondary)}
.wx_qr img{width:200px;height:200px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px}
.wx_form{display:flex;flex-direction:column}
.wx_form .wx_field{display:flex;flex-direction:column;gap:8px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);font-size:14px;line-height:20px}
.wx_form .wx_field:last-child{border-bottom:none}
.wx_form textarea{font:inherit;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:inherit;padding:8px;width:100%;box-sizing:border-box;min-height:88px;resize:vertical}
.wx_form textarea:disabled{opacity:.55}
.wx_field_label{display:flex;align-items:center;gap:6px;min-width:0}
.wx_disclosure_chevron{transition:transform .12s;flex:0 0 auto}
.wx_disclosure_chevron.open{transform:rotate(90deg)}
.wx_actions{margin-left:auto;display:flex;gap:8px;align-items:center}
.wx_help_btn{min-height:28px}
.wx_help_btn_icon{font-weight:600}
.wx_check{display:flex;align-items:center;gap:8px;font-size:14px;line-height:20px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.wx_check>[role="switch"]{order:2;margin-left:auto;flex-shrink:0}
.wx_check:last-child{border-bottom:none}
.wx_toggles{display:flex;flex-direction:column}
.wx_cell{display:flex;flex-direction:column;min-width:0}
.wx_dep{display:flex;flex-direction:column;gap:6px;margin-left:16px;padding-left:12px;border-left:.5px solid var(--dsw-alias-border-l2)}
.wx_dep_hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wx_help{flex-shrink:0;color:var(--dsw-alias-label-secondary);min-width:24px}
.wx_divider{height:.5px;background:var(--dsw-alias-border-l2)}
.wx_groups{display:flex;flex-direction:column}
.wx_group{border-bottom:.5px solid var(--dsw-alias-border-l2)}
.wx_group:last-child{border-bottom:none}
.wx_group_head{display:flex;align-items:center;gap:8px;width:100%;height:auto;white-space:normal;font-size:14px;line-height:20px;padding:16px 0;text-align:left;justify-content:flex-start}
.wx_group_title{font-weight:500;flex:0 0 auto}
.wx_group_summary{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;padding-left:10px}
.wx_group_body{display:flex;flex-direction:column;gap:8px;padding-bottom:16px}
.wx_group_desc,.wx_sub_off{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wx_sub{display:flex;flex-direction:column;gap:8px}
.wx_limits{display:flex;flex-direction:column;border-top:.5px solid var(--dsw-alias-border-l2)}
.wx_limits_title{font-size:14px;line-height:20px;display:flex;align-items:center;gap:6px}
.wx_limits ol{margin:0;padding-left:20px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wx_limits li{margin-bottom:8px}
.wx_help_panel{max-height:360px;overflow:auto;white-space:pre-wrap;font-size:12px;line-height:18px;padding:12px;background:var(--dsw-alias-bg-layer-2);border-radius:8px}
.wx_help_sheet{display:flex;flex-direction:column;gap:10px;max-height:440px;overflow:auto;padding:12px;background:var(--dsw-alias-bg-layer-2);border-radius:8px}
.wx_help_intro,.wx_help_empty,.wx_help_footer{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wx_help_tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;position:sticky;top:0;padding:8px 0;background:var(--dsw-alias-bg-layer-2);z-index:1}
.wx_help_search{flex:1 1 150px;min-width:0}
.wx_help_toggle{flex-shrink:0}
.wx_help_retry{margin-top:8px}
.wx_help_footer{border-top:.5px solid var(--dsw-alias-border-l2);padding-top:8px}
.wx_cmd_group{display:flex;flex-direction:column;gap:4px}
.wx_cmd_group_title{font-size:14px;line-height:20px;font-weight:500}
.wx_cmd_group_blurb{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.wx_cmd{border-bottom:.5px solid var(--dsw-alias-border-l2)}
.wx_cmd:last-child{border-bottom:none}
.wx_cmd_head{display:flex;align-items:center;gap:6px;width:100%;font-size:12px;line-height:18px;flex-wrap:wrap}
.wx_cmd_open{display:inline-flex;align-items:center;gap:5px}
.wx_cmd_name{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-weight:600;flex:0 0 auto}
.wx_cmd_alias{font-size:12px;color:var(--dsw-alias-label-secondary);flex:0 0 auto}
.wx_cmd_sum{flex:1 1 140px;min-width:0;font-size:12px;line-height:18px}
.wx_cmd_body{display:flex;flex-direction:column;gap:6px;padding:0 0 12px 12px}
.wx_cmd_usage{font-size:12px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--dsw-alias-label-secondary);line-height:18px;overflow-wrap:anywhere}
.wx_cmd_example{display:flex;flex-direction:column;gap:4px}
.wx_cmd_example_line{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:18px;white-space:normal;text-align:left;overflow-wrap:anywhere;width:100%;justify-content:flex-start}
.wx_cmd_example_note,.wx_cmd_copied{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}`;
		if (typeof document !== "undefined") {
			let tag = document.querySelector("style[data-plugin-css=\"dsh-wechat/section\"]");
			if (tag === null) {
				tag = document.createElement("style");
				tag.dataset.plugin = "dsh-wechat";
				tag.dataset.pluginCss = "dsh-wechat/section";
				document.head.appendChild(tag);
			}
			tag.textContent = css;
		}

		const PHASE_LABEL = {
			idle: "phaseIdle",
			"waiting-qr": "phaseWaiting",
			scaned: "phaseScanned",
			"logged-in": "phaseLoggedIn",
			failed: "phaseFailed",
		};

		/** Read one JSON value from localStorage. Storage failures are non-fatal. */
		function readStore(key) {
			try {
				if (typeof window === "undefined" || !window.localStorage) return null;
				const raw = window.localStorage.getItem(key);
				if (!raw) return null;
				return JSON.parse(raw);
			} catch (e) {
				return null;
			}
		}

		function writeStore(key, value) {
			try {
				if (typeof window === "undefined" || !window.localStorage) return;
				window.localStorage.setItem(key, JSON.stringify(value));
			} catch (e) {
				// Private mode / quota: the control still works, it just does not
				// remember across reloads.
			}
		}

		/** Expanded group ids, read once per mount. */
		function loadOpenGroups() {
			const parsed = readStore(OPEN_KEY);
			return parsed && typeof parsed === "object" ? parsed : {};
		}

		function storeOpenGroups(next) {
			writeStore(OPEN_KEY, next);
		}

		/** Whether 指令帮助 was left expanded; a settings page that forgets this
		 * re-collapses under the user every time they come back. */
		function loadHelpOpen() {
			return readStore(HELP_OPEN_KEY) === true;
		}

		function storeHelpOpen(open) {
			writeStore(HELP_OPEN_KEY, !!open);
		}

		function HelpTip(props) {
			return createElement(Tooltip, { label: props.text, portal: true, openOnClick: !props.onActivate, maxWidth: 340 },
				createElement(Button, { className: "wx_help", size: "sm", "aria-label": props.label || props.text,
					onClick: (event) => { event.stopPropagation(); props.onActivate?.(event); }
				}, createElement(IconQuestionOutlineRegular, { size: 16 })));
		}

		/**
		 * The tooltip body for one command row: the first two examples plus a
		 * count, because the full list can run to eleven lines and a hover
		 * bubble that tall is unreadable (and gets flipped off-screen).
		 */
		function tooltipFor(entry, t) {
			const shown = entry.examples.slice(0, 2);
			const lines = shown.map((example) => example.line + "  —  " + example.note);
			if (entry.examples.length > shown.length) {
				lines.push(t("exampleCount", { count: entry.examples.length }));
			}
			return lines.join("\n");
		}

		/** Copy helper: clipboard API, then the legacy path, then select the text. */
		function copyText(text, node) {
			const fallbackSelect = () => {
				try {
					const range = document.createRange();
					range.selectNodeContents(node);
					const selection = window.getSelection();
					if (!selection) return;
					selection.removeAllRanges();
					selection.addRange(range);
				} catch (e) {
					// Nothing left to try; the text is visible and selectable by hand.
				}
			};
			try {
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(text).catch(fallbackSelect);
					return;
				}
			} catch (e) {
				// Fall through to the legacy path.
			}
			try {
				const area = document.createElement("textarea");
				area.value = text;
				area.style.position = "fixed";
				area.style.opacity = "0";
				document.body.appendChild(area);
				area.select();
				document.execCommand("copy");
				area.remove();
			} catch (e) {
				fallbackSelect();
			}
		}

		/** One command row: header (click to expand) + the full example list. */
		function CommandRow(props) {
			const t = props.t;
			const entry = props.entry;
			const open = !!props.open;
			const [copied, setCopied] = react.useState("");
			const bodyId = "wx_cmd_" + entry.id;
			const copy = (example) => (e) => {
				e.stopPropagation();
				copyText(example.line, e.currentTarget);
				setCopied(example.line);
			};
			const examples = entry.examples.map((example, i) =>
				createElement("div", { className: "wx_cmd_example", key: entry.id + "_" + i },
					createElement(Button, {
						type: "button",
						className: "wx_cmd_example_line", style: { height: "auto" },
						onClick: copy(example),
						title: t("copyExample"),
					}, example.line),
					createElement("div", { className: "wx_cmd_example_note" },
						example.note,
						copied === example.line ? createElement("span", { className: "wx_cmd_copied" }, t("copied")) : null,
					),
				),
			);
			return createElement("div", { className: "wx_cmd" },
				createElement("div", {
					className: "wx_cmd_head",
					onClick: () => props.onToggle(entry.id),
				},
					createElement(Button, {
						type: "button",
						className: "wx_cmd_open",
						onClick: (e) => {
							e.stopPropagation();
							props.onToggle(entry.id);
						},
						"aria-expanded": open,
						"aria-controls": bodyId,
						title: open ? t("collapseExamples") : t("expandExamples"),
					},
						createElement(IconChevronRightOutlineRegular, { size: 16, className: "wx_disclosure_chevron" + (open ? " open" : "") }),
						createElement("span", { className: "wx_cmd_name" }, entry.command),
					),
					entry.aliases.length > 0
						? createElement("span", { className: "wx_cmd_alias" }, "(" + entry.aliases.join(", ") + ")")
						: null,
					createElement("span", { className: "wx_cmd_sum" }, entry.summary),
					createElement(HelpTip, {
						text: tooltipFor(entry, t),
						label: t("exampleLabel", { command: entry.command }),
						onActivate: () => props.onToggle(entry.id),
					}),
				),
				open
					? createElement("div", { className: "wx_cmd_body", id: bodyId },
						entry.usage ? createElement("div", { className: "wx_cmd_usage" }, entry.usage) : null,
						...examples,
					)
					: null,
			);
		}

		/**
		 * The 指令帮助 sheet.
		 *
		 * Renders the host's plain-language catalog (`/wechat/api/help` →
		 * `catalog`) grouped by what the user is trying to do. The old
		 * behaviour — dumping `formatHelp()`'s grammar table — stays as the
		 * fallback for a host that predates the catalog.
		 */
		function HelpSheet(props) {
			const t = props.t;
			// Keep command spelling, aliases and examples tied to the Host catalog.
			const catalog = t("catalogLanguage") === "zh" ? props.catalog : {
				intro: t("catalog.intro"), footer: t("catalog.footer"),
				groups: props.catalog.groups.map(group => ({ ...group,
					title: t("catalog.group." + group.id + ".title"), blurb: t("catalog.group." + group.id + ".blurb") })),
				commands: props.catalog.commands.map(entry => ({ ...entry,
					summary: t("catalog." + entry.id + ".summary"), usage: t("catalog." + entry.id + ".usage"),
					examples: entry.examples.map((example, index) => ({ ...example, note: t("catalog." + entry.id + ".note." + index) })) })),
			};
			const [query, setQuery] = react.useState("");
			const [expanded, setExpanded] = react.useState({});
			const [allOpen, setAllOpen] = react.useState(false);
			const needle = query.trim().toLowerCase().replace(/^\//, "");
			const matches = (entry) => {
				if (!needle) return true;
				const haystack = [
					entry.command,
					entry.aliases.join(" "),
					entry.summary,
					entry.usage,
					entry.examples.map((example) => example.line + " " + example.note).join(" "),
				].join(" ").toLowerCase();
				return haystack.includes(needle);
			};
			const groups = catalog.groups
				.map((group) => ({
					group,
					entries: catalog.commands.filter((entry) => entry.group === group.id && matches(entry)),
				}))
				.filter((bucket) => bucket.entries.length > 0);
			const isOpen = (id) => (allOpen ? true : !!expanded[id]);
			const toggle = (id) => {
				if (allOpen) {
					// Leaving "all open" keeps the row the user just clicked open,
					// so the click still feels like it did something.
					setAllOpen(false);
					setExpanded((prev) => ({ ...prev, [id]: true }));
					return;
				}
				setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
			};
			return createElement("div", { className: "wx_help_sheet" },
				createElement("div", { className: "wx_help_intro" }, catalog.intro),
				createElement("div", { className: "wx_help_tools" },
					createElement(Input, {
						className: "wx_help_search",
						value: query,
						onChange: (e) => setQuery(e.target.value),
						placeholder: t("searchPlaceholder"),
						"aria-label": t("searchCommands"),
					}),
					createElement(Button, {
						type: "button",
						className: "wx_help_toggle",
						onClick: () => {
							setAllOpen(!allOpen);
							setExpanded({});
						},
					}, allOpen ? t("collapseAll") : t("expandAll")),
				),
				groups.length === 0
					? createElement("div", { className: "wx_help_empty" }, t("noMatches", { query: query.trim() }))
					: null,
				groups.map((bucket) =>
					createElement("div", { className: "wx_cmd_group", key: bucket.group.id },
						createElement("div", { className: "wx_cmd_group_title" }, bucket.group.title),
						createElement("div", { className: "wx_cmd_group_blurb" }, bucket.group.blurb),
						bucket.entries.map((entry) =>
							createElement(CommandRow, {
								key: entry.id,
								entry: entry, t,
								open: isOpen(entry.id),
								onToggle: toggle,
							}),
						),
					),
				),
				createElement("div", { className: "wx_help_footer" }, catalog.footer),
			);
		}

		/**
		 * One collapsible settings group.
		 *
		 * The header is a real <button> (keyboard reachable, `aria-expanded`
		 * announced); the summary is what makes a collapsed group readable —
		 * it is derived from live form state, never a static string, so a
		 * collapsed page still reports the actual values.
		 */
		function Group(props) {
			const open = !!props.open;
			const bodyId = "wx_group_" + props.id;
			return createElement("div", { className: "wx_group" },
				createElement(Button, {
					type: "button",
					className: "wx_group_head", style: { height: "auto" },
					onClick: () => props.onToggle(props.id),
					"aria-expanded": open,
					"aria-controls": bodyId,
				},
					createElement(IconChevronRightOutlineRegular, { size: 16, className: "wx_disclosure_chevron" + (open ? " open" : "") }),
					createElement("span", { className: "wx_group_title" }, props.title),
					createElement("span", { className: "wx_group_summary" }, props.summary || ""),
				),
				open
					? createElement("div", { className: "wx_group_body", id: bodyId },
						props.desc ? createElement("div", { className: "wx_group_desc" }, props.desc) : null,
						props.children,
					)
					: null,
			);
		}

		function api(path, options) {
			return fetch("/wechat/api" + path, {
				headers: { "Content-Type": "application/json" },
				...options,
			}).then(async (resp) => ({ ok: resp.ok, status: resp.status, body: await resp.json() }));
		}

		/**
		 * The exact body posted to `/wechat/api/config`.
		 *
		 * Kept as one pure function of `form` for two reasons: the dirty
		 * marker has to compare like-for-like with what Save would send, and
		 * a field that is missing here silently saves nothing while the panel
		 * still reports success (see tests/client-panel-wiring.test.ts).
		 */
		/** The three work-steps modes; anything else is this fork's default, concise. */
		function normalizeWorkSteps(value) {
			return value === "minimal" || value === "standard" ? value : "concise";
		}

		function payloadOf(form) {
			return {
				cwd: form.cwd.trim(),
				crossSessionNotify: !!form.crossSessionNotify,
				notifyTaskEvents: !!form.notifyTaskEvents,
				notifyTaskFullReply: !!form.notifyTaskFullReply,
				workSteps: normalizeWorkSteps(form.workSteps),
				mergeEnabled: !!form.mergeEnabled,
				mergeSuffixTokens: !!form.mergeSuffixTokens,
				mediaMergeEnabled: !!form.mediaMergeEnabled,
				mediaAtRefEnabled: !!form.mediaAtRefEnabled,
				allowRemotePermissionEscalation: !!form.allowRemotePermissionEscalation,
				allowAnyFilePath: !!form.allowAnyFilePath,
				// Same blank-means-undefined rule as the rate limit: an
				// empty box must leave the stored value alone instead of
				// sending 0 (which is meaningful for mergeSilenceMs).
				mergeSilenceMs: form.mergeSilenceMs.trim() === "" ? undefined : Number(form.mergeSilenceMs),
				mergeMaxMsgs: form.mergeMaxMsgs.trim() === "" ? undefined : Number(form.mergeMaxMsgs),
				mergeForcedReleaseMs: form.mergeForcedReleaseMs.trim() === "" ? undefined : Number(form.mergeForcedReleaseMs),
				mediaHoldMs: form.mediaHoldMs.trim() === "" ? undefined : Number(form.mediaHoldMs),
				maxOutgoingFileBytes: form.maxOutgoingFileBytes.trim() === "" ? undefined : Number(form.maxOutgoingFileBytes),
				// An empty string must NOT become 0 (which means
				// "unlimited") — `Number("")` is 0, so the blank
				// case is mapped to undefined and the stored value
				// is left alone.
				sendWechatRateLimitPerMinute: form.sendWechatRateLimitPerMinute.trim() === ""
					? undefined
					: Number(form.sendWechatRateLimitPerMinute),
				allowedUsers: form.allowedUsers
					.split(/[\n,]+/)
					.map((entry) => entry.trim())
					.filter((entry) => entry !== ""),
				surfacePromptEnabled: !!form.surfacePromptEnabled,
				surfacePrompt: form.surfacePrompt,
				// A radio group has exactly two valid spellings; anything else
				// (an older host's missing value) must not silently become
				// "full" — the stored default is brief.
				statusMode: form.statusMode === "full" ? "full" : "brief",
			};
		}

		const onOff = (value, t) => (value ? t("on") : t("off"));
		const minutes = (ms, t) => {
			const n = Number(ms);
			if (!Number.isFinite(n) || n <= 0) return t("unset");
			return n % 60000 === 0 ? t("minutes", { count: n / 60000 }) : t("seconds", { count: Math.round(n / 1000) });
		};
		const bytes = (value, t) => {
			const n = Number(value);
			if (!Number.isFinite(n) || n <= 0) return t("unset");
			if (n % (1024 * 1024) === 0) return `${n / (1024 * 1024)} MiB`;
			return `${Math.round(n / 1024)} KiB`;
		};

		/** Allowlist size as the user sees it: blank means "no restriction". */
		function allowlistSummary(raw, t) {
			const ids = String(raw || "")
				.split(/[\n,]+/)
				.map((entry) => entry.trim())
				.filter((entry) => entry !== "");
			return ids.length === 0 ? t("allowlistUnlimited") : t("allowlistCount", { count: ids.length });
		}

		function formOf(config) {
			return {
				cwd: config.cwd ?? "",
				crossSessionNotify: !!config.crossSessionNotify,
				notifyTaskEvents: !!config.notifyTaskEvents,
				notifyTaskFullReply: !!config.notifyTaskFullReply,
				surfacePromptEnabled: !!config.surfacePromptEnabled,
				surfacePrompt: config.surfacePrompt ?? "",
				workSteps: normalizeWorkSteps(config.workSteps),
				mergeEnabled: !!config.mergeEnabled,
				mergeSilenceMs: String(config.mergeSilenceMs ?? ""),
				mergeMaxMsgs: String(config.mergeMaxMsgs ?? ""),
				mergeForcedReleaseMs: String(config.mergeForcedReleaseMs ?? ""),
				mergeSuffixTokens: !!config.mergeSuffixTokens,
				mediaMergeEnabled: !!config.mediaMergeEnabled,
				mediaHoldMs: String(config.mediaHoldMs ?? ""),
				mediaAtRefEnabled: !!config.mediaAtRefEnabled,
				allowRemotePermissionEscalation: !!config.allowRemotePermissionEscalation,
				allowAnyFilePath: !!config.allowAnyFilePath,
				maxOutgoingFileBytes: String(config.maxOutgoingFileBytes ?? ""),
				sendWechatRateLimitPerMinute: String(config.sendWechatRateLimitPerMinute ?? ""),
				allowedUsers: (config.allowedUsers ?? []).join("\n"),
				statusMode: config.statusMode === "full" ? "full" : "brief",
			};
		}

		function WechatSection({ t }) {
			const [status, setStatus] = react.useState(null);
			const [busy, setBusy] = react.useState("");
			const [msg, setMsg] = react.useState({ kind: "", text: "" });
			// Editable form state (initialized from status.config).
			const [form, setForm] = react.useState(null);
			const [openGroups, setOpenGroups] = react.useState(loadOpenGroups);
			const [helpOpen, setHelpOpen] = react.useState(loadHelpOpen);
			// `helpText` is the verbatim `/help` reply (the fallback panel);
			// `helpCatalog` is the plain-language view the sheet renders when
			// the host is new enough to send one.
			const [helpText, setHelpText] = react.useState("");
			const [helpCatalog, setHelpCatalog] = react.useState(null);
			const [helpBusy, setHelpBusy] = react.useState(false);
			const [helpError, setHelpError] = react.useState("");
			// Serialized payload the host last confirmed; `null` until the form
			// is filled. Refs do not re-render, so `dirty` is recomputed from
			// it on every render the form state triggers.
			const baselineRef = react.useRef(null);
			const savingRef = react.useRef(false);

			const refresh = react.useCallback(() => {
				api("/status").then((r) => {
					if (!r.ok) throw new Error(r.body.message || t("loadFailed", { status: r.status }));
					setStatus(r.body);
					setForm((prev) => prev ?? formOf(r.body.config));
				}).catch((error) => setMsg({ kind: "err", text: String(error) }));
			}, [t]);
			react.useEffect(() => {
				refresh();
			}, [refresh]);

			// Status polling preserves drafts; successful writes update only
			// the confirmed fields in the baseline.
			react.useEffect(() => {
				if (form && baselineRef.current === null) {
					baselineRef.current = JSON.stringify(payloadOf(form));
				}
			}, [form]);

			// Poll /status while the login flow is in flight. The host's
			// `/relogin` resets phase to `idle` synchronously and then fires
			// the async QR generation — a single refresh right after the
			// action returns still sees `idle` and the QR never appears
			// until the user manually refreshes. Same after a successful
			// scan: phase transitions `waiting-qr → scaned → logged-in`
			// happen on the host without any in-flight action the client
			// can wait on. Polling at 2s while in any non-terminal phase
			// (`idle` / `waiting-qr` / `scaned` / `failed`) keeps the
			// section in sync; the interval stops automatically once the
			// user reaches `logged-in` (the only true terminal state for
			// the login flow — `failed` is kept in the poll set so a
			// retried relogin picks up the next phase change).
			react.useEffect(() => {
				const phase = status?.phase;
				if (phase === "logged-in") return undefined;
				const id = setInterval(() => {
					refresh();
				}, 2000);
				return () => clearInterval(id);
			}, [status?.phase, refresh]);

			const run = async (action) => {
				setBusy(action);
				setMsg({ kind: "", text: "" });
				try {
					const r = await api(action, { method: "POST" });
					setMsg(r.ok && r.body.ok ? { kind: "ok", text: r.body.message || t("done") } : { kind: "err", text: r.body.message || t("actionFailed", { status: r.status }) });
					if (r.ok && r.body.ok) refresh();
				} catch (e) {
					setMsg({ kind: "err", text: String(e) });
				}
				setBusy("");
			};

			const saveConfig = async (fieldPatch) => {
				if (!form || savingRef.current) return;
				const baseline = JSON.parse(baselineRef.current);
				const payload = payloadOf(form);
				if (!fieldPatch) {
					const blanks = Object.keys(payload).filter((key) => payload[key] === undefined);
					if (blanks.length) {
						const confirmed = formOf(baseline);
						setForm((current) => {
							const next = { ...current };
							for (const key of blanks) if (current[key] === form[key]) next[key] = confirmed[key];
							return next;
						});
						setMsg({ kind: "ok", key: "restoredNumbers" });
					}
				}
				const patch = fieldPatch ?? Object.fromEntries(Object.entries(payload).filter(([key, value]) =>
					value !== undefined && JSON.stringify(value) !== JSON.stringify(baseline[key])));
				if (!Object.keys(patch).length) return;
				savingRef.current = true;
				setBusy("config");
				setMsg({ kind: "", text: "" });
				try {
					const r = await api("/config", { method: "POST", body: JSON.stringify(patch) });
					if (!r.ok || !r.body.ok) throw new Error(r.body.message || t("saveFailed", { status: r.status }));
					const confirmed = formOf(r.body.config);
					const accepted = payloadOf(confirmed);
					for (const key of Object.keys(patch)) baseline[key] = accepted[key];
					baselineRef.current = JSON.stringify(baseline);
					setForm((current) => {
						const next = { ...current };
						for (const key of Object.keys(patch)) {
							if (current[key] === form[key]) next[key] = confirmed[key];
						}
						return next;
					});
					setMsg({ kind: "ok", key: "saved" });
					refresh();
				} catch (error) {
					setMsg({ kind: "err", text: String(error) });
				} finally {
					savingRef.current = false;
					setBusy("");
				}
			};

			const toggleGroup = (id) => {
				setOpenGroups((prev) => {
					const next = { ...prev, [id]: !prev[id] };
					storeOpenGroups(next);
					return next;
				});
			};

			const phase = status?.phase ?? "idle";
			const badgeClass = phase === "logged-in" ? "ok" : phase === "failed" ? "err" : "wait";
			const set = (key) => (e) => setForm((current) => ({ ...current, [key]: e.target.value }));
			const isOpen = (id) => !!openGroups[id];
			const dirty = !!form && baselineRef.current !== null && JSON.stringify(payloadOf(form)) !== baselineRef.current;

			/**
			 * Fetch the help payload once, then reuse it.
			 *
			 * The host answers with `{ text, catalog }`: `catalog` drives the
			 * sheet, `text` is the verbatim `/help` reply kept as the fallback
			 * for a host that predates the catalog. A failed request keeps the
			 * error so the panel can offer a retry instead of silently showing
			 * an empty box.
			 */
			const loadHelp = react.useCallback(async () => {
				setHelpBusy(true);
				setHelpError("");
				try {
					const r = await api("/help");
					const body = r.body || {};
					if (r.ok && body.catalog && Array.isArray(body.catalog.commands)) {
						setHelpCatalog(body.catalog);
						if (typeof body.text === "string") setHelpText(body.text);
					} else if (r.ok && typeof body.text === "string" && body.text) {
						setHelpText(body.text);
					} else {
						setHelpError(body.message || t("helpFailed", { status: r.status }));
					}
				} catch (e) {
					setHelpError(String(e));
				}
				setHelpBusy(false);
			}, [t]);

			const toggleHelp = () => {
				const next = !helpOpen;
				setHelpOpen(next);
				storeHelpOpen(next);
				if (next && !helpCatalog && !helpText) loadHelp();
			};

			// The sheet's open state survives a reload, so a page that mounts
			// already-open has to fetch without waiting for a click.
			react.useEffect(() => {
				if (helpOpen && !helpCatalog && !helpText && !helpBusy && !helpError) loadHelp();
			}, [helpOpen, helpCatalog, helpText, helpBusy, helpError, loadHelp]);

			// Summaries use the same values as the expanded controls.
			const mergeSummary = !form ? "" : form.mergeEnabled
				? t("mergeSummary", { pause: form.mergeSilenceMs || "?", max: form.mergeMaxMsgs || "?", wait: minutes(form.mergeForcedReleaseMs, t) }) : t("mergeOff");
			const deliverySummary = !form ? "" : t("deliverySummary", {
				steps: t(form.workSteps === "minimal" ? "stepsMinimal" : form.workSteps === "standard" ? "stepsStandard" : "stepsConcise"), decisions: onOff(form.crossSessionNotify, t), tasks: onOff(form.notifyTaskEvents, t),
				reply: form.notifyTaskEvents ? " (" + t(form.notifyTaskFullReply ? "fullReply" : "summaryReply") + ")" : "",
				status: t(form.statusMode === "full" ? "full" : "brief"),
			});
			const mediaSummary = !form ? "" : t(form.mediaMergeEnabled ? "mediaOnSummary" : "mediaOffSummary", { wait: minutes(form.mediaHoldMs, t), format: t(form.mediaAtRefEnabled ? "references" : "paths") });
			const connectionSummary = !form ? "" : t("connectionSummary", { cwd: t(form.cwd ? "folderSet" : "noFolder"), rate: form.sendWechatRateLimitPerMinute === "0" ? t("unlimited") : form.sendWechatRateLimitPerMinute, allowlist: allowlistSummary(form.allowedUsers, t) });
			const promptSummary = !form ? "" : form.surfacePromptEnabled ? t("promptSummary", { count: form.surfacePrompt.trim().length }) : t("promptOff");
			const relaxed = !form ? [] : [form.allowRemotePermissionEscalation ? t("remoteEscalation") : "", form.allowAnyFilePath ? t("anyPath") : ""].filter(Boolean);
			const securitySummary = !form ? "" : t(relaxed.length ? "relaxedSummary" : "restrictedSummary", { options: relaxed.join(", "), limit: t("fileLimitSummary", { size: bytes(form.maxOutgoingFileBytes, t) }) });

			/**
			 * The expanded help area.
			 *
			 * Three states, in priority order: the plain-language sheet (host
			 * sent a catalog), the verbatim `/help` text (older host), and a
			 * loading/error box with a retry. The text fallback is deliberately
			 * kept — a settings page that renders nothing is indistinguishable
			 * from a broken plugin.
			 */
			const renderHelp = () => {
				if (helpCatalog) return createElement(HelpSheet, { catalog: helpCatalog, t });
				if (helpText) return createElement("div", { className: "wx_help_panel" }, helpText);
				if (helpBusy) return createElement("div", { className: "wx_help_panel" }, t("loadingHelp"));
				return createElement("div", { className: "wx_help_panel" },
					helpError || t("noHelp"),
					createElement("div", null,
						createElement(Button, { type: "button", className: "wx_help_retry", onClick: loadHelp }, t("retry")),
					),
				);
			};

			return createElement("div", { className: "wx_section" },
				createElement("div", { className: "wx_card" },
					// ── Status block: login state, QR, session actions ──
					createElement("div", { className: "wx_row" },

						createElement("span", { className: `wx_badge ${badgeClass}` }, t(PHASE_LABEL[phase])),
						status?.monitorRunning ? createElement("span", { className: "wx_meta" }, t("monitorRunning")) : createElement("span", { className: "wx_meta" }, t("monitorStopped")),
						createElement("div", { className: "wx_actions" },
							createElement(Button, {
								type: "button",
								className: "wx_help_btn" + (helpOpen ? " open" : ""),
								onClick: toggleHelp,
								"aria-expanded": helpOpen,
								title: t("helpTitle"),
							},
								createElement(IconQuestionOutlineRegular, { size: 16, className: "wx_help_btn_icon" }),
								helpOpen ? t("hideHelp") : t("help"),
							),
						),
					),
					helpOpen ? renderHelp() : null,
					status?.botId ? createElement("div", { className: "wx_meta" }, `Bot: ${status.botId}`) : null,
					status?.userCount ? createElement("div", { className: "wx_meta" }, t("boundUsers", { count: status.userCount })) : null,
					phase === "logged-in" && !status?.userCount ? createElement("div", { className: "wx_err" }, t("sendFirstMessage")) : null,
					status?.error ? createElement("div", { className: "wx_err" }, status.error) : null,
					phase === "waiting-qr" || phase === "scaned"
						? createElement("div", { className: "wx_qr" },
							status?.qrUrl
								? createElement("img", { src: "/wechat/api/qr-image?v=" + encodeURIComponent(status.qrUrl), alt: t("qrAlt") })
								: createElement("div", { className: "wx_meta" }, t("loadingQr")),
							createElement("div", { className: "wx_meta" }, t("scanConfirm")),
						)
						: phase === "idle" || phase === "failed"
							? createElement("div", { className: "wx_row" },
								createElement(Button, { className: "wx_btn", variant: "primary", onClick: () => run("/relogin"), disabled: busy !== "" }, busy === "/relogin" ? "…" : t("signIn")),
								createElement("span", { className: "wx_meta" }, t("signInHint")),
							)
							: null,
					phase === "logged-in" ? createElement("div", { className: "wx_row" },
						createElement(Button, { className: "wx_btn", onClick: () => run("/relogin"), disabled: busy !== "" }, busy === "/relogin" ? "…" : t("scanAgain")),
						createElement(Button, { className: "wx_btn danger", onClick: () => { if (confirm(t("confirmLogout"))) run("/logout"); }, disabled: busy !== "" }, busy === "/logout" ? "…" : t("logout")),
						createElement("span", { className: "wx_meta" }, t("restartHint")),
					) : null,

					createElement("div", { className: "wx_divider" }),

					// ── Collapsible settings groups ──
					form ? createElement("div", { className: "wx_groups" },
						createElement(Group, {
							id: "connection",
							title: t("connectionTitle"),
							summary: connectionSummary,
							desc: t("connectionDescription"),
							open: isOpen("connection"),
							onToggle: toggleGroup,
						},
							createElement("div", { className: "wx_form" },
								createElement("div", { className: "wx_field" },
									createElement("span", { className: "wx_field_label" }, t("cwd"),
										createElement(HelpTip, { text: t("cwdHelp") })),
									createElement(Input, { "aria-label": t("cwd"), value: form.cwd, onChange: set("cwd"), placeholder: "F:\\work" })),
								createElement("div", { className: "wx_field" },
									createElement("span", { className: "wx_field_label" }, t("rateLimit"),
										createElement(HelpTip, { text: t("rateLimitHelp") })),
									createElement(Input, { "aria-label": t("rateLimitUnit"), value: form.sendWechatRateLimitPerMinute, onChange: set("sendWechatRateLimitPerMinute"), placeholder: "10", inputMode: "numeric" })),
								createElement("div", { className: "wx_field" },
									createElement("span", { className: "wx_field_label" }, t("allowlist"),
										createElement(HelpTip, { text: t("allowlistHelp") })),
									createElement("textarea", { "aria-label": t("allowlist"), value: form.allowedUsers, onChange: set("allowedUsers"), placeholder: t("allowlistPlaceholder") })),
							),
						),

						createElement(Group, {
							id: "delivery",
							title: t("deliveryTitle"),
							summary: deliverySummary,
							desc: t("deliveryDescription"),
							open: isOpen("delivery"),
							onToggle: toggleGroup,
						},
							createElement("div", { className: "wx_sub" },
								createElement("div", { className: "wx_field_label" }, t("workSteps"),
									createElement(HelpTip, { text: t("workStepsHelp") })),
								createElement(SegmentedControl, {
									id: "wx_workSteps", label: t("workSteps"), value: form.workSteps,
									options: [{ value: "minimal", label: t("stepsMinimal") }, { value: "concise", label: t("stepsConcise") }, { value: "standard", label: t("stepsStandard") }],
									onChange: (value) => saveConfig({ workSteps: value }), disabled: busy !== "",
								}),
							),
							createElement("div", { className: "wx_toggles" },
								createElement("div", { className: "wx_check" },
									createElement(Switch, { label: t("crossSessionNotify"), checked: !!form?.crossSessionNotify, onChange: (value) => saveConfig({ crossSessionNotify: value }), disabled: busy !== "" }),
									createElement("span", null, t("crossSessionNotify")),
									createElement(HelpTip, { text: t("crossSessionNotifyHelp") })),
								// 「任务完成提醒」和它的子项占同一个网格格子：双列网格按
								// 行填装，子项若是网格的独立子元素（哪怕 grid-column:1/-1
								// 占满整行），也会落到下一行、视觉上跑到左列「跨会话决策
								// 推送」下面。包成一个单元格，它才真正挂在父开关正下方。
								// 关闭父项时置灰但值仍随保存提交，重新打开不会丢选择。
								createElement("div", { className: "wx_cell" },
									createElement("div", { className: "wx_check" },
										createElement(Switch, { label: t("notifyTaskEvents"), checked: !!form?.notifyTaskEvents, onChange: (value) => saveConfig({ notifyTaskEvents: value }), disabled: busy !== "" }),
										createElement("span", null, t("notifyTaskEvents")),
										createElement(HelpTip, { text: t("notifyTaskEventsHelp") })),
									createElement("div", { className: "wx_dep" },
										createElement("div", { className: "wx_check" },
											createElement(Switch, { label: t("notifyTaskFullReply"), checked: !!form?.notifyTaskFullReply, onChange: (value) => saveConfig({ notifyTaskFullReply: value }), disabled: !form?.notifyTaskEvents || busy !== "" }),
											createElement("span", null, t("notifyTaskFullReply")),
											createElement(HelpTip, { text: t("notifyTaskFullReplyHelp") })),
										createElement("div", { className: "wx_dep_hint" }, t("requiresTaskEvents")))),
							),
							// `/status` 的详细程度：只影响末尾「会话级状态」那一段，
							// 上面的工作区/会话/模型/权限等行两种模式完全一样。
							// 用单选而不是勾选，因为这是「二选一」而不是「开关」。
							createElement("div", { className: "wx_sub" },
								createElement("div", { className: "wx_field_label" }, t("statusDetail"),
									createElement(HelpTip, { text: t("statusDetailHelp") })),
								createElement(SegmentedControl, {
									id: "wx_statusMode", label: t("statusDetail"), value: form.statusMode,
									options: [{ value: "brief", label: t("brief") }, { value: "full", label: t("full") }],
									onChange: (value) => saveConfig({ statusMode: value }), disabled: busy !== "",
								}),
							),
						),

						createElement(Group, {
							id: "merge",
							title: t("mergeTitle"),
							summary: mergeSummary,
							desc: t("mergeDescription"),
							open: isOpen("merge"),
							onToggle: toggleGroup,
						},
							createElement("div", { className: "wx_check" },
								createElement(Switch, { label: t("mergeTitle"), checked: !!form?.mergeEnabled, onChange: (value) => saveConfig({ mergeEnabled: value }), disabled: busy !== "" }),
								createElement("span", null, t("mergeTitle")),
								createElement(HelpTip, { text: t("mergeHelp") })),
							createElement("div", { className: "wx_sub" },
								form.mergeEnabled
									? null
									: createElement("div", { className: "wx_sub_off" }, t("requiresMerge")),
								createElement("div", { className: "wx_form" },
									createElement("div", { className: "wx_field" },
										createElement("span", { className: "wx_field_label" }, t("mergeSilence"),
											createElement(HelpTip, { text: t("mergeSilenceHelp") })),
										createElement(Input, { "aria-label": t("mergeSilenceUnit"), value: form.mergeSilenceMs, onChange: set("mergeSilenceMs"), placeholder: "3000", inputMode: "numeric", disabled: !form?.mergeEnabled })),
									createElement("div", { className: "wx_field" },
										createElement("span", { className: "wx_field_label" }, t("mergeMax"),
											createElement(HelpTip, { text: t("mergeMaxHelp") })),
										createElement(Input, { "aria-label": t("mergeMax"), value: form.mergeMaxMsgs, onChange: set("mergeMaxMsgs"), placeholder: "10", inputMode: "numeric", disabled: !form?.mergeEnabled })),
									createElement("div", { className: "wx_field" },
										createElement("span", { className: "wx_field_label" }, t("mergeRelease"),
											createElement(HelpTip, { text: t("mergeReleaseHelp") })),
										createElement(Input, { "aria-label": t("mergeReleaseUnit"), value: form.mergeForcedReleaseMs, onChange: set("mergeForcedReleaseMs"), placeholder: "180000", inputMode: "numeric", disabled: !form?.mergeEnabled })),
								),
								createElement("div", { className: "wx_check" },
									createElement(Switch, { label: t("mergeSuffix"), checked: !!form?.mergeSuffixTokens, onChange: (value) => saveConfig({ mergeSuffixTokens: value }), disabled: !form?.mergeEnabled || busy !== "" }),
									createElement("span", null, t("mergeSuffix")),
									createElement(HelpTip, { text: t("mergeSuffixHelp") })),
							),
						),

						createElement(Group, {
							id: "media",
							title: t("mediaTitle"),
							summary: mediaSummary,
							desc: t("mediaDescription"),
							open: isOpen("media"),
							onToggle: toggleGroup,
						},
							createElement("div", { className: "wx_check" },
								createElement(Switch, { label: t("mediaMerge"), checked: !!form?.mediaMergeEnabled, onChange: (value) => saveConfig({ mediaMergeEnabled: value }), disabled: busy !== "" }),
								createElement("span", null, t("mediaMerge")),
								createElement(HelpTip, { text: t("mediaMergeHelp") })),
							createElement("div", { className: "wx_sub" },
								form.mediaMergeEnabled
									? null
									: createElement("div", { className: "wx_sub_off" }, t("requiresMedia")),
								createElement("div", { className: "wx_form" },
									createElement("div", { className: "wx_field" },
										createElement("span", { className: "wx_field_label" }, t("mediaWait"),
											createElement(HelpTip, { text: t("mediaWaitHelp") })),
										createElement(Input, { "aria-label": t("mediaWaitUnit"), value: form.mediaHoldMs, onChange: set("mediaHoldMs"), placeholder: "180000", inputMode: "numeric", disabled: !form?.mediaMergeEnabled })),
								),
								createElement("div", { className: "wx_check" },
									createElement(Switch, { label: t("mediaAtRef"), checked: !!form?.mediaAtRefEnabled, onChange: (value) => saveConfig({ mediaAtRefEnabled: value }), disabled: busy !== "" }),
									createElement("span", null, t("mediaAtRef")),
									createElement(HelpTip, { text: t("mediaAtRefHelp") })),
							),
						),

						createElement(Group, {
							id: "prompt",
							title: t("promptTitle"),
							summary: promptSummary,
							desc: t("promptDescription"),
							open: isOpen("prompt"),
							onToggle: toggleGroup,
						},
							createElement("div", { className: "wx_check" },
								createElement(Switch, { label: t("promptTitle"), checked: !!form?.surfacePromptEnabled, onChange: (value) => saveConfig({ surfacePromptEnabled: value }), disabled: busy !== "" }),
								createElement("span", null, t("promptTitle")),
								createElement(HelpTip, { text: t("promptHelp") })),
							createElement("div", { className: "wx_form" },
								createElement("div", { className: "wx_field" },
									createElement("span", { className: "wx_field_label" }, t("promptBody"),
										createElement(HelpTip, { text: t("promptBodyHelp") })),
									createElement("textarea", {
										"aria-label": t("promptBody"), value: form.surfacePrompt,
										onChange: set("surfacePrompt"),
										placeholder: t("promptPlaceholder"),
										disabled: !form?.surfacePromptEnabled,
									})),
							),
						),

						createElement(Group, {
							id: "security",
							title: t("securityTitle"),
							summary: securitySummary,
							desc: t("securityDescription"),
							open: isOpen("security"),
							onToggle: toggleGroup,
						},
							createElement("div", { className: "wx_toggles single" },
								createElement("div", { className: "wx_check" },
									createElement(Switch, { label: t("allowEscalation"), checked: !!form?.allowRemotePermissionEscalation, onChange: (value) => saveConfig({ allowRemotePermissionEscalation: value }), disabled: busy !== "" }),
									createElement("span", null, t("allowEscalation")),
									createElement(HelpTip, { text: t("allowEscalationHelp") })),
								createElement("div", { className: "wx_check" },
									createElement(Switch, { label: t("allowAnyPath"), checked: !!form?.allowAnyFilePath, onChange: (value) => saveConfig({ allowAnyFilePath: value }), disabled: busy !== "" }),
									createElement("span", null, t("allowAnyPath")),
									createElement(HelpTip, { text: t("allowAnyPathHelp") })),
							),
							createElement("div", { className: "wx_form" },
								createElement("div", { className: "wx_field" },
									createElement("span", { className: "wx_field_label" }, t("fileLimit"),
										createElement(HelpTip, { text: t("fileLimitHelp") })),
									createElement(Input, { "aria-label": t("fileLimitUnit"), value: form.maxOutgoingFileBytes, onChange: set("maxOutgoingFileBytes"), placeholder: "20971520", inputMode: "numeric" })),
							),
						),
					) : null,

					msg.kind ? createElement("div", { role: msg.kind === "err" ? "alert" : "status", className: msg.kind === "err" ? "wx_err" : "wx_ok" }, msg.key ? t(msg.key) : msg.text) : null,
					// 保存按钮靠右，说明文字在它左边，与官方设置表单一致。
					createElement("div", { className: "wx_row", style: { marginTop: "16px", justifyContent: "flex-end" } },
						dirty ? createElement("span", { className: "wx_dirty" }, t("dirty")) : null,
						(status?.users && status.users.length === 0) ? createElement("span", { className: "wx_meta" }, t("saveWithoutUser")) : null,
						createElement(Button, { className: "wx_btn", variant: "primary", onClick: () => saveConfig(), disabled: busy !== "" || !form || !dirty }, busy === "config" ? "…" : t("save")),
					),
				),

				// ── Platform limits: informational, collapsible for the same reason ──
				createElement("div", { className: "wx_limits" },
					createElement(Button, {
						type: "button",
						className: "wx_group_head", style: { height: "auto" },
						onClick: () => toggleGroup("limits"),
						"aria-expanded": isOpen("limits"),
						"aria-controls": "wx_group_limits",
					},
						createElement(IconChevronRightOutlineRegular, { size: 16, className: "wx_disclosure_chevron" + (isOpen("limits") ? " open" : "") }),
						createElement("span", { className: "wx_limits_title" },
							createElement("span", null, t("limitsTitle")),
						),
						createElement("span", { className: "wx_group_summary" }, isOpen("limits") ? "" : t("limitsSummary")),
					),
					isOpen("limits")
						? createElement("ol", { id: "wx_group_limits" },
							createElement("li", null, t("limitWindow")),
							createElement("li", null, t("limitTime")),
							createElement("li", null, t("limitAudio")),
						)
						: null,
				),
			);
		}

		function WechatCommandNotice({ node, t }) {
			const error = node.outcome?.kind === "error";
			return createElement("section", {
				role: error ? "alert" : "status",
				"data-wechat-command-notice": node.outcome?.kind || "running",
				style: { margin: "12px 0", padding: "16px 18px", borderRadius: 12,
					border: "1px solid var(--dsw-alias-border-l2)",
					borderLeft: "4px solid " + (error ? "var(--dsw-alias-state-error-primary)" : "var(--dsw-alias-state-business-primary)"),
					background: "var(--dsw-alias-bg-layer-1)", color: "var(--dsw-alias-label-primary)", fontSize: 14, lineHeight: 1.7 }
			}, createElement("strong", null, t("binding")),
				createElement("div", { style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", marginTop: 6 } }, node.outcome?.text || t("bindingRunning")));
		}
		function apply(ctx) {
			const ns = "eduwork.wechat";
			// Park every registration on the plugin's fiber: `slots.inject` returns
			// a disposer, and dropping it leaves the panel registered after unload
			// (a reload would then stack a duplicate). Kernels without ctx.effect
			// get the plain call.
			const own = (register) => {
				if (ctx.effect) ctx.effect(register);
				else register();
			};
			own(() => ctx.locale.register(ns, messages));
			const t = ctx.locale.bind(ns);
			own(() => ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section", id: "wechat", order: 40,
				label: () => t("nav"), locale: ns
			}, WechatSection)));
			own(() => ctx.slots.inject("conversation.chat.commandview", () => ctx.slots.register({
				name: "conversation.chat.commandview", key: "wechat", locale: ns
			}, WechatCommandNotice)));
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
