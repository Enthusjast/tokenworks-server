# @eduwork/dsh-mail 0.2.3

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-mail/`（实际随包文件，行号相对该目录），审读 `lib/index.js`（打包产物）、`lib/client.js`、`lib/mail-client-B2Ts6jxs.js`（约 10 万行，打包的 imapflow/nodemailer/mailparser 及插件本体）、`lib/sanitize-wTSdOMM5.js`、`lib/bundled-dependencies.json`、`package.json`、`cordis.patch.yml`。**产品包字节与本包 `lib/bundled-dependencies.json` 记录不一致，差值与装配清单的构建期补丁一致**：`lib/mail-client-B2Ts6jxs.js` 实际 `65a2a5ac…`（清单 `31614720…`）＝ `assembly.json:130-137` 的 `mail-html-strip-linear-v1.afterSHA256`；`lib/client.js` 实际 `9b1059df…`（清单 `3eae8ca0…`）＝ `assembly.json:138-145` 的 `mail-password-label-v1.afterSHA256`；`lib/index.js`、`lib/sanitize-*.js` 与清单一致。装配位置 `product/composition.json`：`{"id": "dsh-mail-assistant", "config": {"imapHost": "mail.ustc.edu.cn", "imapPort": 993, "imapTls": "implicit", "smtpHost": "mail.ustc.edu.cn", "smtpPort": 465, "smtpTls": "implicit"}}`（无 `readEnabled`/`sendEnabled`，两者取默认 `false`）。与本校其它两个相关包一起看：`@ustc/tokenworks-mail-guard`（`product/…/@ustc/tokenworks-mail-guard/lib/index.js`）、`@ustc/tokenworks-mail-defaults`（`product/…/@ustc/tokenworks-mail-defaults/`）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:7`、`:1321-1325` | 密码只作为一个凭据引用解析：`const PASSWORD_REF_NAME = "DSH_MAIL_ASSISTANT_PASSWORD"`，调用时 `await ctx.credentials.resolve(PASSWORD_REF_NAME)`，未配置时报固定文案（`:1323`）。密码不进 `settings`（`lib/index.js:924-936` 的 schema 里没有任何密码字段）、不进工具结果、不进错误（`lib/sanitize-wTSdOMM5.js:27-59` 的 `safeError` 按错误码改写成固定句子）；全包无 `console.*`/`ctx.logger`。落盘由 `@deepseek-ai/dsh-credentials-local` 负责：明文 YAML，默认 `~/.dsh/.credentials.yaml`，写入 `mode 0600`、目录 `0700`，启动时若权限宽松会拒绝并报错（`dsh-credentials-local/lib/index.js:58`、`:104`、`:564-566`） | 与「安全写入本机凭据存储」的界面文案一致；但这是**明文 YAML 而非系统钥匙串**，界面文案不宜让用户以为是 Keychain。无需改代码 |
| 说明 | `lib/index.js:986-1003` | 发信走 DSH 权限瀑布：普通权限返回 `{kind:"ask"}`，`if (ctx.permissionPresets.current(agent.session) === "danger-full-access") return next()`（`:994`）——完全访问下上游包**不弹窗**，只看 `sendEnabled` 守卫（`:1614`）。这是上游 0.2.3 的原行为，本校由 `@ustc/tokenworks-mail-guard` 覆盖（见下条与「0.2.105 复核」） | 保留上游不动（装配要求已发布插件字节不变），靠 guard 覆盖；上游修好后删 guard |
| 说明 | `@ustc/tokenworks-mail-guard/lib/index.js:44-54`、`:16-36` | 本校 guard 以 prepend 注册 `tools/pre-execute`（`:53`，cordis 布尔第三参即 `prepend`，`dsh-cordis/lib/index.js:368-372`），先 `await next()` 取邮件助手自己的判断，`deny`/`cancel` 照旧，其余一律改成 `ask`（`:46-49`），确认说明列出收件人/抄送/密送/主题/附件与正文前 2000 字（`:19-35`）。`ask` 在 DSH 里始终走 `approval.request`，与权限预设无关（`dsh-tools/lib/index.js:3321-3322`、`:3535-3585`；`dsh-user-approval/lib/index.js:128-145`、`:172-189`），UI 显示本地化的 `displayReason`（`dsh-client-ui-approval/lib/client.js` 中 `displayReason` 分支）。**结论：完全访问下的「无确认外发」已被覆盖** | 无需修改 |
| 低 | `lib/index.js:1531-1542` | 发信工具调用卡（`presentCall`）只序列化 `to/cc/bcc/subject/attachments`，**不含 `text` 正文**：`rawInput: JSON.stringify({ to: args?.to, cc: args?.cc, bcc: args?.bcc, subject: args?.subject, attachments: args?.attachments })`。`SEND_APPROVAL_REASON`（`:979`）也只提示核对这些字段。正文只在 guard 的审批说明里出现，工具卡里仍看不到 | 若上游再次发版，建议一并把正文摘要加进 `presentCall`；本校现状靠 guard 可接受 |
| 低 | `lib/index.js:1488`、`:1624`；`lib/client.js:46`、`:102` | 三处文案与本校实际行为不符：工具描述「while Full Access proceeds without a prompt」、系统提示「Full Access 不再弹窗」、设置页 `sendHint`「普通权限逐次确认，Full Access 不再弹窗」（英文 `Full Access does not prompt`）。本校装了 guard 后**任何权限模式都会弹确认**，这三句话会误导模型对用户解释行为（模型据此可能告诉用户「完全访问不会确认」） | 上游包改不了时，由 guard 插件追加一段 `systemPrompt` 更正；设置页那句只能等上游发版或加构建期补丁。需要人工定文案口径 |
| 低 | `@deepseek-ai/dsh-user-approval/lib/index.js:132-137`；`@ustc/tokenworks-mail-guard/lib/index.js:23-35` | guard 的 `reason` 是**英文**版确认说明（含正文前 2000 字），而 `approval.request` 会把 `reason` 原样写入会话日志事件 `approval/asked`。因此用户点一次发信确认，**邮件正文最多 2000 字会作为英文副本落进会话记录**（导出会话、「失败上报」随包功能都会带出），中文界面下也一样 | 这是「让用户看到正文」的必然代价，建议知悉即可；若要收敛，可让 guard 的 `reason` 只放字段摘要、正文只在 `displayReason`（不落日志）里，或用占位符替换正文 |
| 低 | `lib/sanitize-wTSdOMM5.js:70-81` | 收件人校验过宽：`validateAddress` 只查非空、长度 ≤320、无 CRLF、**包含 `@`**，不拒绝逗号、尖括号、分号：`if (text === "" \|\| text.length > 320 \|\| /[\r\n\u0000]/.test(text) \|\| !text.includes("@")) throw new Error(...)`。`to: ["a@b.example, c@d.example"]` 这类单元素数组能通过校验（`:77-79` 只去重不拆分），nodemailer 很可能把它解析成两个收件人——确认框按原始字符串显示，用户不细看会批准未知的第二个收件人。**待确认**：nodemailer 是否真的拆分（未运行验证） | 用严格地址解析（如 `addressparser` 单地址模式，或拒绝 `,;<>` 与引号）；至少在 `presentCall`/审批说明里按解析后的收件人列出 |
| 说明 | `lib/mail-client-B2Ts6jxs.js:101511-101525` | IMAP：`host: settings.imapHost.trim()`、`secure: settings.imapTls === "implicit"`、`doSTARTTLS: settings.imapTls === "starttls"`、`logger: false`、`connectionTimeout: 30000`、`greetingTimeout: 30000`、`socketTimeout: 60000`。TLS 模式只有 `implicit`/`starttls` 两种（schema `lib/index.js:930`、`:933`），无明文模式；`doSTARTTLS: true` 的语义是「不支持 STARTTLS 或升级失败就报错」（`mail-client-B2Ts6jxs.js:45815-45819`、`:46782-46790`），不存在降级 | 无需修改 |
| 说明 | `lib/mail-client-B2Ts6jxs.js:101800-101813` | SMTP：`requireTLS: settings.smtpTls === "starttls"`、`tls: { rejectUnauthorized: true }`、三个超时 30/60 s、未设 `ignoreTLS`；`nodemailer` 的证书校验默认 `rejectUnauthorized !== false`（`:96567`）。TLS 证书错误被 `safeError` 归一成固定句子（`lib/sanitize-wTSdOMM5.js:47-53`） | 无需修改 |
| 说明 | `lib/mail-client-B2Ts6jxs.js:101556` | 只读保证：`lock = await client.getMailboxLock(folder, { readOnly: true })`，全部读操作（列出目录、搜索、读信、下载附件）都经由 `withMailbox`；插件代码未调用 `STORE`/`COPY`/`EXPUNGE`/`MOVE`/`messageFlagsAdd` 等改状态方法（`grep` 为空） | 无需修改 |
| 说明 | `lib/mail-client-B2Ts6jxs.js:101446-101482` | 0.2.105 的平方级正则已在**随包文件**里换成线性实现：`stripHtmlBlocks`/`stripHtmlTags` 用 `indexOf`/`lastIndex` 游标推进，`stripHtml` 里原来的 `/<(script\|style\|head\|title)[\s\S]*?<\/\1\s*>/gi` 与 `/<[^>]+>/g` 已不存在（`grep -c` 为 0）。字节与 `assembly.json:130-137` 的记录一致 | 补丁属「已发布插件字节不变」的唯一例外，升级到新 dsh-mail 版本时要按 `EduWork/docs/backports/MAIL-HTML-LINEAR.md` 退役并重审 |
| 说明 | `lib/index.js:1079-1101` | 附件落盘路径不受模型控制：固定在会话工作区 `.dsh-mail-assistant/attachments`（`:1082`），`ctx.fs.resolve` + `ctx.fs.contains` 两次包含性检查（`:1086`、`:1089`）、`realpath` 后再查一次（`:1091-1092`），文件名 `${randomUUID()}-${sanitizeFilename(...)}`（`:1093`），`writeFile(..., { flag: "wx", mode: 0o600 })`（`:1096-1099`）。`sanitizeFilename` 去掉路径分隔符、控制字符、Windows 保留名（`lib/sanitize-wTSdOMM5.js:3-13`）。相对工作区的符号链接逃逸被 `realpath` 复查挡住 | 无需修改 |
| 说明 | `lib/index.js:1053-1077` | 发信附件只读工作区内常规文件：逐个 `ctx.fs.resolve`、`ctx.fs.contains(workspaceTarget, target)`（`:1066`）、`info.type !== "file"` 拒绝（`:1068`）、总数 ≤10 且累计大小 ≤`maxAttachmentBytes`（`:1055`、`:1069-1071`） | 无需修改 |
| 低 | `lib/index.js:1082-1099` | 附件写进 `.dsh-mail-assistant/attachments` 但**不会加入 `.gitignore`**（DSH 内未见对应该目录的忽略规则）。工作区若是 git 仓库，下载的附件会以未跟踪文件出现，容易被 `git add -A` 一起提交（合同、成绩单等） | 写附件时向工作区 `.gitignore` 追加该目录，或在工具结果/说明里提示用户 |
| 说明 | `lib/mail-client-B2Ts6jxs.js:101759-101781`、`lib/index.js:1079-1101` | 附件内容不做类型/内容过滤（收 `.exe`、`.command` 也以 0600 写出），但不执行、不自动打开；`contentType` 只透传。风险覆盖在「用户/模型主动执行」那一步 | 可接受；若要加强可拒绝可执行扩展名 |
| 说明 | `lib/index.js` 全包 | 无 `child_process`/`spawn`/`exec`、无 `eval`、无远程下载代码、无自动更新、无 `npm install`。唯一的 `new Function` 在打包进来的 `@deepseek-ai/schemastery`（`lib/index.js:327`，`schema.callback` 反序列化），本插件 schema 没有 `callback` 字段，不可达 | 无需修改 |
| 说明 | `lib/bundled-dependencies.json:196-197`、`:238-239` | 随包依赖版本：`mailparser 3.12.4`、`nodemailer 10.2.1`（另 `imapflow 1.7.6`、`html-to-text 10.0.1`、`ip-address 10.7.5`、`linkify-it 5.0.2`）。R8 记录的受影响版本是 nodemailer 9.1.1/10.0.1、mailparser 3.9.23，修复下限 nodemailer ≥10.1.4——**本版已高于下限，R8 的归因依赖不再随包**。未联网核对公告原文，最终以 GHSA 条目比对为准 | 下次审计联网复核公告覆盖范围 |
| 说明 | `lib/index.js:924-936`、`lib/client.js:176-217` | 网络目标只有设置里的 IMAP/SMTP 主机与端口，**没有白名单**：任意主机名/IP（含内网地址）都能填，`imapPort`/`smtpPort` 1–65535。但只能由用户在设置页改（本包不注册任何改设置的命令/工具），模型无法改写，所以不是「模型可触发的 SSRF」，而是用户自选服务器 | 校内可接受；若担心被诱导填内网地址，可在设置页加「非常规端口/内网地址」提示 |
| 说明 | `lib/index.js:1339`、`:1398`、`:1427`、`:1458`；`lib/sanitize-wTSdOMM5.js:60-69` | 邮件内容（正文、主题、地址、附件名、目录名）都以 `UNTRUSTED_MAIL_BEGIN/END` 包裹后送模型，且把内容里出现的结束标记替换掉（`:61`）。这个 render 结果就是模型看到的工具结果（`@deepseek-ai/dsh-agent-loop/lib/index.js:694` 取 `result.content`），所以包裹对模型生效，不只是界面显示 | 无需修改 |
| 待确认 | `@ustc/tokenworks-mail-guard`（装配为普通 edition 插件，`product/composition.json`） | guard 是否可被用户在「设置 → 插件」停用未验证；`prepare-pinned-dsh-product.mjs:64-66` 注释说明插件的 `disabled` 只是默认值、用户在插件页保存的开关会覆盖它。若用户可以停用 guard，**完全访问下会回到无确认发信**（②复活） | 在开发包里确认 guard 是否出现在可停用列表；若可停用，考虑把发信确认改成不可关的 Host 侧守卫，或在停用时给出明确警告 |
| 说明 | `lib/index.js:1358-1360`、`:1370-1393` | 工具参数校验：`folder`/`query` 长度上限（`mail-client-B2Ts6jxs.js:101622`、`:101624`）、日期格式与区间（`:101438-101445`）、`cursor` 不能与过滤器混用（`:101602-101611`）、limit 夹在 1–50（`:101601`）、handle 长度上限（`lib/index.js:1436-1439`、`:1467-1470`）、handle 内部字段长度与整数范围（`mail-client-B2Ts6jxs.js:101314-101317`、`:101326`）。句柄是 base64url JSON，模型可伪造，但只能指向同一邮箱内的目录/UID，并被 UIDVALIDITY 校验（`:101564-101566`） | 无需修改 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：注册 5 个工具 `mail_list_folders`/`mail_find`/`mail_read`/`mail_get_attachment`/`mail_send`（`lib/index.js:1333`、`:1358`、`:1418`、`:1449`、`:1486`）；一个 `tools/pre-execute` 监听（`:1599`）、一个 `ctx.tools.guard` 检查读/发开关（`:1601-1615`）、一段 `systemPrompt` 安全说明（`:1616-1627`）。没有命令、子代理、`post-execute`。
2. 网络：只有配置的 IMAP/SMTP（`lib/mail-client-B2Ts6jxs.js:101511`、`:101800`）；无 HTTP `fetch`、无 WebSocket、无 OAuth 取 token 的代码路径。超时 30/60 s，取消信号贯通（`withConnection` 里 `signal` → `client.close()`，`:101527-101550`；发信 `transporter.close()`，`:101806-101811`）。
3. 文件系统/子进程：附件写工作区固定目录并做 realpath 复查；发信附件只读工作区常规文件；无子进程。
4. 凭据：只经 `ctx.credentials`；不进日志/会话/错误。
5. 动态代码：无。
6. 客户端：无 `innerHTML`/`dangerouslySetInnerHTML`/`localStorage`/`sessionStorage`/`fetch`；密码输入 `type="password"`、`autoComplete="new-password"`、保存后清空 state、只回显「已保存」/「未填写」（`lib/client.js:233-235`、`:281-286`、`:545-553`）；本页没有外链（若按发行版接 `mailCredentialGuide`，EduWork 补丁已生成 `rel="noopener noreferrer"`，`patch-mail-password-label-runtime.mjs:52`）。
7. 数据边界：发信是唯一的对外写操作，经审批；不写回主会话；`replyTo` 只读取被引用邮件的 Message-ID 加 `In-Reply-To`/`References`（`lib/mail-client-B2Ts6jxs.js:101778-101784`）。**发信后不会向服务器 `Sent` 目录追加副本**（插件代码未调用 IMAP `APPEND`；`mail-client-B2Ts6jxs.js` 里出现的是 imapflow 库自带实现），学校侧留痕只在 SMTP 服务端。

看过的文件：`package.json`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`lib/mail-client-B2Ts6jxs.js`（插件本体段 101290-101868、协议/TLS 段 45800-45960、46550-46800、96560-96580、101180-101290）、`lib/sanitize-wTSdOMM5.js`、`lib/bundled-dependencies.json`、`README.md`、`CHANGELOG.md`、装配侧 `product/assembly.json`、`product/composition.json`、`TokenWorks/edition/distribution.json`、`EduWork/scripts/patch-mail-html-runtime.mjs`、`EduWork/scripts/patch-mail-password-label-runtime.mjs`、`EduWork/scripts/prepare-pinned-dsh-product.mjs`，以及 `@ustc/tokenworks-mail-guard`、`@ustc/tokenworks-mail-defaults` 的产品文件。本包没有源码对照（`EduWork/packages/dsh-mail` 不在本工作树；BACKLOG 记载源码与 `6a8b483` 相同，本次未复核）。

## 0.2.105 待办复核（对当前产品文件，不采信文档结论）

| 项 | 当前产品文件 | 是否已随包 |
|---|---|---|
| ① 发信确认卡不含正文 | 上游 `presentCall` 仍只有 `to/cc/bcc/subject/attachments`（`lib/index.js:1531-1542`）；本校 guard 在审批说明里补正文前 2000 字（`@ustc/tokenworks-mail-guard/lib/index.js:16-36`、`:49`） | **已随包（以 guard 形式）**；工具卡本身仍不含正文 |
| ② 完全访问下 `mail_send` 不确认 | 上游仍 `return next()`（`lib/index.js:994`）；guard 对每次发信一律 `ask`（`@ustc/tokenworks-mail-guard/lib/index.js:46-49`），`ask` 必然走 `approval.request`（`dsh-tools/lib/index.js:3321`、`dsh-user-approval/lib/index.js:128-145`、`:172-189`） | **已随包**；前提是 guard 被加载且未被用户停用（见上「待确认」） |
| ③ HTML 清洗平方级正则 | `lib/mail-client-B2Ts6jxs.js:101446-101482` 已是线性实现，实际 SHA256 `65a2a5ac…` 与 `assembly.json:130-137` 的 `afterSHA256` 相同 | **已随包** |
| ④ 发信附件路径越界 | `lib/index.js:1062-1068` 用 `ctx.fs.resolve`（真实路径）+ `contains` + 常规文件判断 | **不成立（维持）** |
| R8 依赖漏洞 | `lib/bundled-dependencies.json:196-197`、`:238-239`：mailparser 3.12.4、nodemailer 10.2.1 | **已随包**（版本高于修复下限 ≥10.1.4） |
| IMAP 只读 / TLS 校验 / 密码只进凭据存储 | `lib/mail-client-B2Ts6jxs.js:101556`、`:101515-101516`、`:101809`；`lib/index.js:7`、`:1321-1325` | **未发现回退** |

## 界面一致性

**实际渲染的是上游自带的设置页**（`lib/client.js`），不是本校重写的页：`@ustc/tokenworks-mail-defaults` 产品里那份自定义页（`product/…/@ustc/tokenworks-mail-defaults/lib/client.js:18`，`slots.register({ name: "settings.section", id: "mail-assistant", priority: 1, order: 25, … })`）与上游页同 `id`，而上游页没写 `priority`（＝0，`lib/client.js:770-777`）。`entriesOfSlot` 每个 cell 取优先级最小者（`dsh-client-ui-slots/lib/index.js:270-295`，注册时按 `priority` 升序排，`:220-221`），注释明写「lowest renders」（`:168`）；设置导航却用**原始** `ctx.slots.entries("settings.section")`（`dsh-client-ui-settings-general/lib/client.js:1185`），不做同 id 去重。故推断：**设置导航出现两个同名「邮件助手」入口，点开渲染的都是上游页**（待确认，未运行应用）。源码侧 `TokenWorks/edition/plugins/tokenworks-mail-defaults` 已删掉该页并移除 `dsh.client`（README 记录了「曾与上游页同 id，被遮蔽从未显示，还让设置导航出现两个同名入口，已删除」），但当前产品包是删除前的构建。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:399`、`:438`、`:467`、`:545`、`:753` | 全程手绘控件：`<input type="checkbox">`、`<input>`、`<select>`、`<button style={styles.button}>`；文件里没有任何 `dsh-client-ui-primitives` 引用 | 一律用 `Button`/`Input`/`Switch`/`Select` 等 primitives | 上游页改不了时用构建期补丁或由本校插件接管页面；本校正准备接管，需先修好上面同 id 遮蔽问题 |
| `lib/client.js:486-492` | 页面顶部自画 `<h2 style={{ fontSize: 21 }}>`「邮件助手」 | 设置页不再画大标题（左侧导航已有） | 删标题，只留一句 12px 说明 |
| `lib/client.js:418`、`:409`、`:538`、`:662-667` | 说明文字 11px、样式标题 13px、密码状态徽标 10px（`fontSize: 10`）、卡片标题 15px | 设置行标题 14px/20px、说明 12px/18px | 按规范改字号；徽标并进说明文字，避免额外字号 |
| `lib/client.js:427`、`:539-540`、`:561`、`:740`、`:748`、`:372` | 写死颜色：错误 `#a82332`、保存成功 `#32724e`、徽标前景/背景 `#9d2f3f`/`#eaf6ef`/`#f8e9ec`、主按钮文字 `#fff`；`:316-321` 的 `var(--dsw-alias-*, #浅色)` 兜底值都是浅色 | 只用 `--dsw-alias-*`，深浅色都要成立 | 用 `state-error-primary`/`state-success-primary` 之类的别名变量；深色主题下这些硬编码值不会跟随 |
| `lib/client.js:329-335`、`:483-484` | 卡片式布局：`borderRadius: 14`、`padding: 18`、`marginTop: 14`、页面 `padding: "10px 0 42px"`、`maxWidth: 820` | 设置行上下内边距 16px、底部 `.5px solid var(--dsw-alias-border-l2)`、最后一行不画线 | 改成分组设置行；参考标准页 `dsh-client-ui-settings-general` |
| `lib/client.js:399-403`、`:753-759` | 「允许 Agent 读信/发信」是 checkbox，改动只写进 `draft`，必须点页面最底部的「保存」才生效 | 开关切换即保存 | 改成 `Switch` + 立刻 `mutate`（本校重写页已经这么做了：`product/…/@ustc/tokenworks-mail-defaults/lib/client.js:18` 的 `Switch` + 立即 `mutate`） |
| `lib/client.js:737-752`、`:753-759` | 错误/成功提示 `<p>` 插在保存按钮**上方**，出现时会把按钮往下推；`role` 用了 `alert`/`status`（合规）但布局会跳动 | 提示出现不能让其他控件移位 | 预留提示行高度，或把提示放到按钮行右侧 |
| `lib/client.js:57`、`:62`、`:89` | 叫法不统一：字段「客户端专用密码」，按钮「清除授权码」，错误「授权码已经保存，但其他配置保存失败」。构建期 `mail-password-label-v1` 只改了 3 处（`identityHint`、`password`、`credentialPlaceholder`） | 与其它页面统一叫「客户端专用密码」 | 把「授权码」全部改掉（上游发版或再加补丁） |
| `lib/client.js:602-631` | 「邮箱服务商」下拉列出 Gmail、Outlook / Microsoft 365、QQ Mail、163 Mail、iCloud Mail，默认「手动配置」 | 本校部署应只留必要项 | 只留「手动配置」（服务器已在发行配置里写死），或干脆去掉下拉 |
| `lib/client.js:644-694` | 「高级设置」里放 `username`、`inboxFolder` 和三项安全上限（正文字符、整封字节、附件字节） | 次要设置收进可展开的「高级选项」，默认收起（已满足） | 上限三项对师生无意义，建议不显示；`username` 本校也不需要（邮箱即账号，`lib/mail-client-B2Ts6jxs.js:101517-101519` 已回退到 `email`） |
| `lib/client.js:729-736` | 只读连接时显示「当前连接为只读模式」，用 `role="status"` | 状态 12px + `label-secondary`（合规） | 未发现 |
| `product/…/@ustc/tokenworks-mail-defaults/lib/client.js:18` | 重写页本身合规（primitives 的 `Input`/`Button`/`Switch`/`Icon`、全部 `--dsw-alias-*`、`16px` 行高与 `.5px` 分隔线、12/14px 字号、外链 `rel="noopener noreferrer"`、开关即保存），但因 `priority:1` 与上游同 id 被遮蔽，**当前不显示**；同时让设置导航多出一个同名入口（待确认） | 一个设置分区只有一个入口、一个页面 | 出包前确认：① 导航只有一个「邮件助手」；② 打开的是重写页；③ 装配用 `cp` 覆盖不清目录，旧的 `lib/client.js` 会残留在产品目录（清单里没有 `dsh.client` 时不会被加载，但会随包） |
| 跨包（不在本包） | 密码的生成步骤在本产品里**看不到**：`TokenWorks/edition/distribution.json` 没有 `mailCredentialGuide`（该文件 266-276 行的 `patches` 只有 `dsh-mail-assistant` 的服务器配置），`assembly.json` 的 `runtimePatches` 里也只有 `mail-password-label-v1`，没有 `mail-credential-guide-v1`；而 `tokenworks-mail-defaults/README.md` 与 BACKLOG 都说步骤由 `mailCredentialGuide` 生成 | 本校简化要求页面附专用密码生成步骤 | 在 `distribution.json` 补 `mailCredentialGuide: { title, steps }`（EduWork 的 `patch-mail-password-label-runtime.mjs:45-56` 已实现渲染），或把步骤固定在教程里并在页面留一句指引 |

未截图（未运行应用）。

## 本校简化

- **可预填（已随包）**：服务器与端口写死在发行配置——`TokenWorks/edition/distribution.json:266-276` 把 `imapHost`/`smtpHost` 都设为 `mail.ustc.edu.cn`，IMAP 993、SMTP 465、均隐式 TLS；`product/composition.json` 里已生效。旧安装的两个 host 为空时，`@ustc/tokenworks-mail-defaults` 启动时补上（`product/…/tokenworks-mail-defaults/lib/index.js:11-14`、`:30`、`:49-50`）。新安装不需要用户填服务器。
- **可从登录信息获得（已随包）**：`fillSchoolEmail` 从 ID Token 取已验证的 `email`，只接受 `@ustc.edu.cn` 与 `@mail.ustc.edu.cn`（`lib/index.js:15`、`:17-24`），只填空值、带 `revision` 防覆盖（`:38-39`），Token 不落盘不写日志（失败只记错误码，`:46-48`）；监听 `oidc/accounts-changed` 的 `connected`（`:51-53`），profileId 默认 `ustc`，与 `composition.json` 里 `tokenworks-bootstrap.config.profileId` 一致。
- **用户剩余步骤**：粘贴 16 位客户端专用密码（写进凭据存储），再分别打开「允许 Agent 读信」「允许 Agent 发信」——两项默认关闭（`composition.json` 的 mail 行没有这两个字段，取 `DEFAULTS` 的 `false`，`lib/index.js:16-17`）。
- **仍未接通**：① 专用密码的生成步骤没有随包（见上表最后一行）；② 课本里承诺的「界面只留邮箱和密码」在当前产品里没有生效——实际显示的是上游通用页（服务器、服务商下拉、高级选项全在），因为本校重写页被同 id 遮蔽。这两项都属发行侧/本校插件侧，不需要改上游 npm 包。
- **邮件页自身还可简化**（即便用上游页）：去掉「邮箱服务商」下拉；隐藏「登录用户名」「收件箱目录」「安全上限」三项；邮箱地址已由登录信息填好后改成只读展示；把「清除授权码」改成「清除客户端专用密码」；在密码输入下方直接给生成步骤而不是折叠在「高级选项」里。

## 结论

**修改后内置**：协议层与凭据处理已经达标（IMAP 只读、TLS 严格无降级、密码只进凭据存储且不进日志/结果、附件写入有 realpath 与 `wx` 保护、平方级正则补丁与 R8 依赖升级都已随包、完全访问下的发信确认由 `tokenworks-mail-guard` 覆盖），但上线前还需要：① 修掉「Full Access 不再弹窗」这三处与本校实际行为相反的文案（模型系统提示、工具描述、设置页）；② 确认 `tokenworks-mail-guard` 不可被用户停用（否则无确认外发复活）；③ 把专用密码生成步骤真正接到界面上；④ 重新出包并肉眼确认设置里只有一个「邮件助手」入口、打开的是本校重写页。

## 2026-12-13 复查（并入 EduWork 95742c64 新邮件提醒）

- **新增后台行为**：`notifyEnabled` 和 `readEnabled` 都打开、且 `tokenworks-mail-guard` 放行时，按 `notifyIntervalSeconds`（默认 120，30–3600）定时只读检查收件箱：STATUS、只取表头、PEEK 读摘录，不写已读、不移动、不删除；回归夹具断言没有 SELECT、STORE、EXPUNGE 和非 PEEK 的 BODY[]。水位只在内存。
- **默认关闭**：`notifyEnabled` 默认 false；学校版构建去掉了 dsh-mail 自带设置页，开关由 `tokenworks-mail-defaults` 的页面提供（负责人 12-13 决定开放，读信关着时不能打开）。
- **本仓改动**：通知 scope 用服务器+用户名的 SHA-256 摘要，不把邮箱地址传到渲染端；HTML 摘录改用线性的 `strip-html.js`（上游正则遇大量未闭合 `<` 会平方耗时）；服务器传输也止于 64 KiB；每轮检查前经 `ctx.serial('dsh-mail/reminder-check')` 询问学校守卫，被拒就断开并清空水位。
- **隐私**：开启后系统通知显示主题、发件人和最多 400 字摘录。
- 测试 36 → 65 全过；`check:security` 要联网，未跑。
