# @ustc/tokenworks-mail-guard 0.0.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读对象：产品目录 `product/d/node_modules/@ustc/tokenworks-mail-guard/`（`lib/index.js`、`package.json`、`locale/`、`README.md`、`test/`），并与 `TokenWorks/edition/plugins/tokenworks-mail-guard/` 逐字节比对（`diff` 相同）。
引用格式：本包 `lib/index.js` 未压缩（56 行），直接引用产品文件真实行号。为判断钩子语义，另外读了宿主侧 `@deepseek-ai/dsh-tools`、`@deepseek-ai/cordis`、`@deepseek-ai/dsh-user-approval`、`@deepseek-ai/dsh-client-ui-approval`，以及被守护的 `@eduwork/dsh-mail` 0.2.3——这些是判断结论的依据，行号一并列出。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 中 | lib/index.js:11、45 | 发信工具是硬编码名字：`const SEND_TOOL = 'mail_send'`，`if (exec.name !== SEND_TOOL) return next()`。当前与上游一致（`@eduwork/dsh-mail/lib/index.js:13` `send: "mail_send"`，`:1487` 注册 `TOOL_NAMES.send`），但插件不做任何存在性校验，也不随上游版本变化告警。上游一旦改名（或新增第二个发信工具），本插件会安静地退回「不确认」，且没有任何日志或测试能发现——**这是唯一可能变成「误放行」的路径**。 | 在 `apply` 里对宿主做一次校验：`mail_send` 未注册时 `ctx.logger.warn`（或无该工具时拒绝加载），并对 `mail_*` 命名做白名单核对；升级 `@eduwork/dsh-mail` 时把这条列入复查清单。 |
| 说明 | lib/index.js:52-53 | 顺序语义正确：`ctx.on('tools/pre-execute', decideSend, true)` 的第三参是 prepend（`@deepseek-ai/cordis/lib/index.js:336` `options.prepend ? "unshift" : "push"`、`:372-378` 布尔即 prepend），所以本监听器排在邮件助手自己的 `ctx.on("tools/pre-execute", …)`（`@eduwork/dsh-mail/lib/index.js:1599`）之前；`decideSend` 先 `await next()` 取上游判断（lib/index.js:46），只把「非 deny/cancel」改成 `ask`（:47-49）。宿主侧 waterfall 的 `next` 缺省结果是 `{kind:'allow'}`（`@deepseek-ai/dsh-tools/lib/index.js:3321`），与本插件注释所述一致。 | 无。 |
| 说明 | lib/index.js:49 | 「完全访问」下仍然确认成立：`decideSend` 完全不读权限预设，只要 `next()` 最终给 allow（Full Access 时上游 `decideMailPermission` 正是 `return next()`，`@eduwork/dsh-mail/lib/index.js:994`），就替换成 `ask`。`ask` 随后走 `serviceAsk`（`@deepseek-ai/dsh-tools/lib/index.js:3322`、`:3535-3558`）。 | 无。 |
| 说明 | lib/index.js:44-50 | 失败方向是 fail-closed，不是 fail-open：①无审批服务或无 agent 时 `serviceAsk` 直接 deny（`@deepseek-ai/dsh-tools/lib/index.js:3535-3552`）；②会话审批策略为 `never` 时 `decide` 直接 `rejected`（`@deepseek-ai/dsh-user-approval/lib/index.js:175`），`rejected` 变为 deny（dsh-tools:3563-3568）；③监听器自己抛错会被 `prepareExecution` 兜成工具错误结果、正文不派发（`@deepseek-ai/dsh-tools/lib/index.js:3310-3369`，catch 在 `:3363-3368` `toolErrorResult(error)`）。本插件另加 `exec.agent === undefined → deny`（lib/index.js:48）。 | 无。 |
| 说明 | lib/index.js:38-42、49 | 参数读取容错正确：`exec.arguments` 在 pre-execute 阶段已是解析并冻结的对象（`@deepseek-ai/dsh-tools/lib/index.js:3268-3276` `snapshotJsonValue` + `deepFreeze`），这里对字符串形态也做了 `JSON.parse`，解析失败回落 `{}`；字段名与上游一致（`to`/`cc`/`bcc`/`subject`/`text`/`attachments`，`@eduwork/dsh-mail/lib/index.js:1487-1526`）。字段缺失时仍然 `ask`（不是放行），只是预览为空。 | 无。注意：预览为空时用户仍可能点「允许」，可考虑 `text` 为空时在文案里显式写「正文为空」。 |
| 低 | lib/index.js:12、18、26 | 只显示正文前 2000 字：`body.length > chars ? body.slice(0, chars) : body`。上游正文上限 1,000,000 字（`@eduwork/dsh-mail/lib/index.js:1511` 参数说明），而审批面板正文区是 `max-height` 滚动区、且**回车即批准**（`@deepseek-ai/dsh-client-ui-approval/lib/client.js:79` `answer(event.key === "Enter" ? "allowed-once" : "rejected")`）。第 2000 字之后的夹带内容可以完全不进人眼。 | 阈值处已提示「共 N 字…前 2000 字」，建议再进一步：超出 `PREVIEW_CHARS` 时要求用户先展开/滚动到底才允许确认，或把收件人域名白名单（校内域）单独高亮，减少「一眼扫过就回车」。 |
| 低 | lib/index.js:49（配合 `@deepseek-ai/dsh-tools/lib/index.js:3321、3337`、`@eduwork/dsh-mail/lib/index.js:1614`） | 邮件的 `sendEnabled` 守卫是**单调 guard**，在 `ask` 之后才求值（dsh-tools:3337 `decision.kind === 'allow' ? this.guardReason(exec)`）。因此「完全访问 + 未开启『允许发信』」时，用户会先看到带正文的确认框，确认后才被「Mail sending is disabled」拒绝。上游在 Full Access 下本就是无确认直接拒（`@eduwork/dsh-mail/lib/index.js:994`），本插件把这一情形变成了「先问再拒」。不构成安全风险，但会误导用户以为发信可用。 | 若可读上游设置，先在 `ask` 前判 `sendEnabled`（读不到时保持现状）；或在确认文案末尾固定加一句「需先在『设置 → 邮件助手』打开『允许 Agent 发送邮件』」。 |
| 说明 | lib/index.js:19-35；`@deepseek-ai/dsh-user-approval/lib/index.js:132-137` | 确认文案会写入会话审计：`approval/asked` 事件带 `reason`（英文版，含收件人与正文片段），落进会话日志。收件人和正文同时也在 `mail_send` 的工具调用参数里（同样的会话日志），所以**没有扩大暴露面**，但要知道导出/分享会话文件会带出这 2000 字。 | 无（如需最小化，可只把收件人+主题+正文长度写进 `reason`，正文放 `displayReason`；但 `displayReason` 同样会被远程面板读取，收益有限）。 |
| 说明 | lib/index.js:19-35；`@deepseek-ai/dsh-client-ui-approval/lib/client.js:111` | 确认文案用 React 文本节点渲染在 `headline`（`children: reason ?? …`），HTML 会被转义，邮件正文里的 `<img onerror=…>` 不会执行。中文文案走 `displayReason.zh`，英文走 `reason`（lib/index.js:35）。 | 无。 |
| 未发现 | lib/index.js 全文 | 网络、文件系统、子进程、凭据、动态代码：无 `fetch`/`http`/WebSocket、无 `fs`、无 `child_process`/`spawn`/`exec`、无 `process.env`、无 ID Token 读取、无 `eval`/`new Function`、无自动更新或 `dsh plugin add`；`inject = []`（:9），只注册一个钩子。 | 无。 |

看过的文件：产品 `lib/index.js`、`package.json`、`locale/zh.json`、`locale/en.json`、`README.md`、`README_EN.md`、`test/mail-guard.test.mjs`；源码目录同名文件（`diff` 与产品一致）；对照 `@eduwork/dsh-mail` 0.2.3 的 `lib/index.js`、`@deepseek-ai/dsh-tools/lib/index.js`、`@deepseek-ai/cordis/lib/index.js`、`@deepseek-ai/dsh-user-approval/lib/index.js`、`@deepseek-ai/dsh-client-ui-approval/lib/client.js`。

## 界面一致性

本插件没有界面：不注册 `settings.section`、不注册任何槽位，也不 import primitives；`locale/*.json` 只有插件清单用的 `meta.title` / `meta.description`（「发信确认」）。文案本身中英双语齐备（lib/index.js:23-34，同一套字段中文/英文各一份）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| 无（无界面） | 未截图（未运行应用） | — | 无。确认文案的版式由 DSH 审批面板决定（`@deepseek-ai/dsh-client-ui-approval`），本插件只提供文本。 |

## 本校简化

- 可预填：无配置项（`package.json` 无 config，`inject = []`），发行清单里也是空 config（`TokenWorks/edition/distribution.json` 的 tokenworks-mail-guard 条目；产品 `composition.json:311-314` 同）。确认阈值 2000 字是常量（lib/index.js:12），不开放给用户。
- 可从登录信息获得：无——确认文案只需要工具参数里的收件人与正文，与统一身份认证无关。
- 用户剩余步骤：没有配置步骤。每次发信都会弹一次确认（这是设计目的）；要真正做到「发得出去」，仍需用户在「设置 → 邮件助手」打开「允许 Agent 发送邮件」（默认关闭，`@eduwork/dsh-mail/lib/index.js:17`、`:1614`），这个开关在「设置 → 邮件助手」页上（`dsh-mail` 自带页与本校替换页都有，见 `tokenworks-mail-defaults` 的报告）。

## 结论

可以内置：当前实现对 `mail_send` 的拦截、顺序、文案内容与失败方向都正确，未发现网络/文件/凭据/注入面；唯一实质风险是「按名字硬编码」在上游改名后会静默失效，建议补一条工具存在性校验（或版本断言）再随 0.2.105 发布。

## 2026-12-13 补充（配合邮件助手的新邮件提醒）

学校邮箱、必须登录学校账号这两条（审计 L-16）原来只挂在 `tools/pre-execute` 上，新邮件提醒是定时检查、不走工具，拦不到。现在把判断抽成 `schoolMailBlocked()`，同时监听 `dsh-mail/reminder-check`，判断与工具完全相同；否则 A 退出登录后、B 用「使用个人模型」时，可能弹出 A 的邮件摘录。守卫插件没加载时提醒同样不受拦，与工具守卫一样依赖插件存在。测试 14 → 15。
