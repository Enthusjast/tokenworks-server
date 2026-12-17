# @ustc/tokenworks-mail-defaults 0.0.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读对象：产品目录 `product/d/node_modules/@ustc/tokenworks-mail-defaults/`（`lib/index.js`、`lib/client.js`、`src/client.ts`、`package.json`、`locale/`、`README.md`、`test/`），与源码目录 `TokenWorks/edition/plugins/tokenworks-mail-defaults/` 比对（`lib/index.js`、`src/client.ts` 与产品相同）。产品同时随包 `src/client.ts`，故客户端行号直接引用它；`lib/client.js` 是 esbuild 单行产物，只在核对时使用。
另外读了判断「替换设置页是否生效」所必需的宿主侧文件：`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-renderer`、`@deepseek-ai/dsh-client-ui-settings-general`、`@deepseek-ai/dsh-settings`，以及被预填的 `@eduwork/dsh-mail` 0.2.3、提供 ID Token 的 `@eduwork/dsh-oidc` 0.3.2。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | lib/index.js:17-24 | `schoolEmail` 直接解 ID Token 的 payload（`String(token).split('.')[1]` + `Buffer.from(..., 'base64url')`），**不验签**。这是可接受的：token 由本机 `oidcAccounts.identityToken()` 提供（`@eduwork/dsh-oidc/lib/index.js:121-123` → `lib/gateway-backend.js:283-296`，返回 `{token, expiresAt}`，仅在网关登录且 ID Token 未过期时给出）；解出的 `email` 还要过域名正则（`/^[a-z0-9._%+-]{1,64}@(?:mail\.)?ustc\.edu\.cn$/`，:15）并且 `email_verified !== false`（:20），测试里也覆盖了 `x@evilustc.edu.cn`、`x@gmail.com`、`email_verified:false`、坏 token（`test/mail-defaults.test.mjs:7-16`）。 | 无（现状风险可接受）。若要更严，可用 `jose`/`jwtVerify` 做本地验签，但当前没有可用的 JWKS 缓存，收益低于复杂度。 |
| 说明 | lib/index.js:26-42、44-53 | 启动时**静默**写另一个插件的命名空间：`settings.update('dsh-mail-assistant', patch, form.revision)`（:39），写入 `email` 与（仅当两个 host 都空时）服务器端口。命名空间 id 与产品装配一致（`composition.json:366` 条目 `dsh-mail-assistant`），`describe()` 按 entry id 返回、`dsh-mail` 的字段是 volatile（`@eduwork/dsh-mail/lib/index.js:921-938`），所以能写成功。只填空值（:30、:32），带 revision 防并发覆盖（`@deepseek-ai/dsh-settings/lib/index.js:511` 冲突抛 `SettingsConflictError`）。用户看不到这次写入，邮箱（PII）会落进本机 `eduwork.jsonc`。 | 首次写入后给一次性提示（例如状态栏/toast「已按统一身份认证填入学校邮箱」），或至少 `ctx.logger.info` 记一条；文档里写清「首次启动会写入本机配置文件」。 |
| 说明 | lib/index.js:7-8、46-48 | 依赖面：`inject = ['settings', 'oidcAccounts']` 是**强依赖**。缺少 `oidcAccounts`（例如未来做内网/离线发行、或 `@eduwork/dsh-oidc` 被停用）时本插件不会被激活，预填与页面都不出现——邮件功能本身不受影响（发信确认在 mail-guard 里，已核查过它是独立插件）。启动时若未登录，`identityToken` 抛 `oidc_login_required`，只记一条 warn（:46-48，只记 `error.code`/`error.name`，**不记 token**）。 | 改成软依赖（`ctx.inject(['settings'], …)` 后再 `ctx.inject(['oidcAccounts'], …)`，拿不到就只补服务器、不补邮箱），让「非 OIDC 部署」也能预填服务器。 |
| 说明 | lib/index.js:32-37、40 | 错误处理只把异常码写日志，不写 token 或 URL；`failure` 延后到服务器补写之后再抛（:40），避免「取邮箱失败」连带影响服务器预填。测试断言了日志里只有 `oidc_reauth_required`（`test/mail-defaults.test.mjs:43-57`）。 | 无。 |
| 说明 | lib/index.js:30 | 服务器只在 `!value.imapHost && !value.smtpHost` 时整体补（:30）。若旧配置里只有一个 host 为空（例如用户手工填过 IMAP），两个都不补，而页面上又不展示服务器字段（见界面表）——用户没有 UI 途径修正，只能改配置文件。 | 逐字段补空值，或在页面上留一个「高级 → 服务器」只读展示 + 恢复默认按钮。 |
| 未发现 | lib/index.js 全文 | 无网络请求（`identityToken` 的网关调用属上游服务，本插件不直接发请求）、无 `fs`、无 `child_process`/`spawn`/`exec`、无 `eval`/`new Function`、无 `process.env`、无自动更新、不读其他命名空间的配置、不 patch 上游文件。 | 无。 |
| 未发现 | src/client.ts 全文（对照 lib/client.js） | 客户端只做三件事：`credentials.describe/set/unset`（仅 `DSH_MAIL_ASSISTANT_PASSWORD` 一个 ref，:12、114、135、140）、`form.mutate`（:130、142）、外链打开（:160 `rel="noopener noreferrer"`）。无 `innerHTML`/`dangerouslySetInnerHTML`、无 `fetch`、无 `eval`、无 `localStorage`/`sessionStorage`。密码只经 `remote.credentials` 写本机凭据存储，不写设置、不进日志。 | 无。 |
| 低 | src/client.ts:126 | 失败文案把底层错误直接拼出来：`setError(\`${text.failed}：${cause?.message ?? cause}\`)`。`unwrap` 取的是 `result.error.message`（:83-87），可能带内部字段名或远端错误串。 | 只显示「保存失败，请重试」，细节写 `console.debug`。 |
| 说明 | src/client.ts:133-136 | 粘贴的密码先 `replace(/\s+/g, '')` 去空白（说明里正确解释了「显示时每 4 位一组」），空串不写入（`:133` 的 `if (password.trim())`），符合上游「留空保存不改动」的语义。 | 无。 |

看过的文件：产品 `lib/index.js`、`lib/client.js`、`src/client.ts`、`package.json`、`locale/zh.json`、`locale/en.json`、`README.md`、`README_EN.md`、`test/mail-defaults.test.mjs`；源码目录同名文件；对照 `@eduwork/dsh-mail`（`lib/index.js`、`lib/client.js`、`lib/mail-client-B2Ts6jxs.js` 的 `auth.user` 兜底）、`@eduwork/dsh-oidc`（`lib/index.js`、`lib/gateway-backend.js`、`lib/oidc.js`）、`@deepseek-ai/dsh-settings/lib/index.js`、`@deepseek-ai/dsh-client-ui-slots/lib/index.js`、`@deepseek-ai/dsh-client-ui-renderer/lib/client.js`、`@deepseek-ai/dsh-client-ui-settings-general/lib/client.js`，以及 `TokenWorks/edition/distribution.json`、产品 `composition.json`。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| src/client.ts:174-182（`priority: 1` 在 :178） | **替换设置页没有生效**。本页与 `dsh-mail` 的页同 `id: 'mail-assistant'`（`@eduwork/dsh-mail/lib/client.js:770-777`，未写 priority 即 0）。DSH 的槽位规则是「priority 升序、最低者生效」：`@deepseek-ai/dsh-client-ui-slots/lib/index.js:167-168`（`priority = options.priority ?? 0`，提示语 `lowest renders`）、`:221`（entries 按 priority 升序排序）、`:270-286`（`entriesOfSlot` 取每个 cell 的**第一个**存活条目；类型定义 `@deepseek-ai/dsh-client-ui-slots/lib/types/index.d.ts:566、572` 写明「Cell shadowing rank (ascending, default 0, **lowest renders**; same id + same priority throws)」）；`settings.section` 是 list 槽（`@deepseek-ai/dsh-client-ui-settings-general/lib/client.js:1298-1300`），渲染时用 `entriesOfSlot` + `only` 过滤（`@deepseek-ai/dsh-client-ui-renderer/lib/client.js:1204-1219`）。因此 priority 0 的 `dsh-mail` 页胜出，本插件 priority 1 的页被遮蔽。旁证：`@chatecnu-work/dsh-client-ui-branding/lib/client.js` 用 `priority: -100` 去遮蔽默认的 `settings.trigger`（0）（单行压缩产物，第 2 行）。 | 「换成本校页面」这个目标本身合理（同 id + 更低 priority）。 | 把 `priority: 1` 改成 `priority: -1`（负数才遮蔽 0），并保留 `order: 25`。 |
| @deepseek-ai/dsh-client-ui-settings-general/lib/client.js:1185-1191 | 设置左栏的行用**原始** `ctx.slots.entries("settings.section")` 生成（不是 `entriesOfSlot`），所以同一个 `id: 'mail-assistant'` 的两条注册都会进导航：会出现两个同名「邮件助手」入口（两处 `label` 都是「邮件助手」：`src/client.ts:180`、`@eduwork/dsh-mail/lib/client.js` 的 `nav`），且 React key 重复。两条都会打开同一个（上游）页面。 | 一个设置分区只应有一个入口。 | 改 priority 后仍会重复（遮蔽只影响内容，不影响导航），所以**替换页面的做法与导航不符**：要么继续用自己的 id（如 `mail-assistant-ustc`）自定义导航名，要么先给 DSH 提「导航应走 `entriesOfSlot`」。**待确认**：未运行应用，实际渲染请人工看一眼「设置 → 邮件助手」是否有两个入口。 |
| src/client.ts:166；:58-74 | `className: 'tw-mail-last'` 被传给了最后一行，但 CSS 里**没有** `.tw-mail-last` 规则（`:58-74` 的样式串里只有 `.tw-mail`、`-intro`、`-row`、`-stack`、`-title`、`-desc`、`-value`、`-field`、`-toggle`、`-steps`、`-status`、`-error`、`-sub`；产品 `lib/client.js` 里 `grep -c "tw-mail-last{"` 为 0）。`.tw-mail-row` 恒有 `border-bottom`（:61），所以最后一行仍画线，而且「高级选项」外框那一行与内部两行叠加出现双线。 | 设置行上下 `16px`、`.5px solid var(--dsw-alias-border-l2)`、**最后一行不画线**。 | 补 `.tw-mail-last{border-bottom:none}`，或改用 primitives 的 `DisclosureRow`（见下一行）由组件处理分隔线。 |
| src/client.ts:95-98（`Disclosure`）、:68（`.tw-mail-toggle`） | 展开/收起是自绘 `<button>`（`border:none;background:none`）+ 自拼 chevron，没有 hover/focus 态。primitives 已导出 `DisclosureRow`（`@deepseek-ai/dsh-client-ui-primitives/lib/index.js:3213-3220`，参数 `icon/title/open/expandable/onToggle`）。 | 控件一律用 primitives。 | 用 `DisclosureRow` 替换 `Disclosure` + 外层 `.tw-mail-row`。 |
| src/client.ts:151-155 | 密码行是 `Input(type="password")` + `Button` 自拼，状态文字挂在 `desc` 上（「已保存在本机凭据存储…」/「尚未设置。」）。primitives 有专门的写-only 凭据控件 `SettingsSecretField`（`@deepseek-ai/dsh-client-ui-primitives/lib/index.js:7326` 起；写-only，只报 `configured`，值不回传，不让浏览器自动填充）。 | 控件一律用 primitives。 | 换成 `SettingsSecretField`（`configured` 来自 `credentials.describe`，已有现成状态变量 `configured`，:105、114-115）。 |
| src/client.ts:147-150 | 邮箱一旦有值就只读展示（`h('div', {className:'tw-mail-value'}, value.email)`），没有编辑入口；只有空值时才给输入框。用户填错、或 ID Token 的 `email` 与实际邮箱不一致时，界面无法修正。 | 设置项应可改。 | 给已填值加「修改」按钮切回输入态（`form.mutate` 已支持，:130）。 |
| src/client.ts:13、160；:58-74 | 颜色全部走 alias：`label-primary/secondary`、`border-l2`、`state-error-primary`、`link`（`--dsw-alias-link` 在 `@deepseek-ai/dsh-client-ui-theme/lib/client.js` 有定义，深/浅各一）。行距 `16px 0`、标题 `14/20`、说明 `12/18`、分隔线 `.5px` 均符合；开头只有一句 12px 说明，没有大标题。 | 只用 `--dsw-alias-*`；行样式同上。 | 无。唯一小差异：`.tw-mail-steps` 用 `line-height:20px`（:69），说明文字规范是 12/18。 |
| src/client.ts:16-56 | 文案中英双语、跟随 `<html lang>`（:15）；叫法用「客户端专用密码」「统一身份认证」，没有内部字段名；页面上不展示服务器地址（符合本校简化意图）。 | 中英双语、跟随界面语言、用师生熟悉的说法。 | 无。英文 `steps` 里出现 `"TokenWorks"`（:48），中文对应「词元工坊」（:28）——按命名规范英文界面可保留 TokenWorks，保持一致即可。 |

界面部分未截图（未运行应用）。

## 本校简化

- 可预填：`mail.ustc.edu.cn` + IMAP 993（隐式 TLS）+ SMTP 465（隐式 TLS）。新装由发行清单写死（`TokenWorks/edition/distribution.json` 的 `patches`；产品 `composition.json:366-375` 的 `dsh-mail-assistant.config` 里是这 6 个字段），旧安装（两 host 都空）由 `lib/index.js:30、50` 在启动时补。服务器在界面上不展示。
- 可从登录信息获得：学校邮箱。取 `oidcAccounts.identityToken(profileId)` 的 ID Token `email` claim（网关登录、未过期时由 `@eduwork/dsh-oidc/lib/gateway-backend.js:283-296` 返回），要求 `email_verified !== false`、小写化、且限定 `@ustc.edu.cn` / `@mail.ustc.edu.cn`（`lib/index.js:15、20-22`），只在「邮箱为空」时写入（:32），不覆盖用户手填值（测试 `test/mail-defaults.test.mjs:36-41`）。`username` 不用填：上游发信/收信用 `(settings.username || settings.email)` 兜底（`@eduwork/dsh-mail/lib/mail-client-B2Ts6jxs.js:101517`、`:101805`）。
- 用户剩余步骤：①用浏览器打开 `mail.ustc.edu.cn`，在「设置 → 安全设置 → 客户端专用密码」生成 16 位专用密码（页面内 5 步说明，`src/client.ts:25-31`，外链已带 `rel`）；②把专用密码粘贴到「客户端专用密码」并点「保存」（:151-155）；③在「高级选项」里打开「允许 Agent 读取邮件」「允许 Agent 发送邮件」（默认都关，`@eduwork/dsh-mail/lib/index.js:17` 一带的 `DEFAULTS`）。发信时每次仍会弹确认（由 `tokenworks-mail-guard` 负责）。
  - 注意：当前**这套简化页面并不会显示**（见界面表第一条），用户实际看到的是 `dsh-mail` 自带页（已被核心构建期补丁 `mail-password-label-v1` 改过密码文案，`EduWork/scripts/patch-mail-password-label-runtime.mjs:15-20`）。预填逻辑（本插件 Host 半部）照常生效，所以邮箱与服务器仍会自动填好。

## 结论

修改后内置：Host 半部的预填（服务器 + 学校邮箱，只填空值、带 revision、失败只记码）没有安全问题，可照常发布；但客户端把 `priority` 写反了（应为负数），自定义设置页被上游页遮蔽，且同一 id 还会在设置导航里产生重复入口——这三处要先改（`priority: -1`、`.tw-mail-last` 补规则或改用 `DisclosureRow`、密码行换 `SettingsSecretField`），并在真实应用里确认设置页只剩一个「邮件助手」入口。

## 2026-12-13 补充（新邮件提醒开关）

设置页加「新邮件提醒」开关，写 dsh-mail 的 `notifyEnabled`（默认关闭）。读信关着且提醒也关着时开关不可用；提醒已开、读信后来关掉时仍可关掉。定时检查只读，受 `tokenworks-mail-guard` 的学校邮箱和学校账号判断约束（见该插件的 12-13 补充）。页面不开放检查间隔和摘录长度，取 dsh-mail 默认的 120 秒、160 字。测试 `tools/test/mail-defaults-settings.test.mjs`。
