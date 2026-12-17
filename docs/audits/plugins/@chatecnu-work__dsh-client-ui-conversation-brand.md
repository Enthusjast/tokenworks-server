# @chatecnu-work/dsh-client-ui-conversation-brand 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-client-ui-conversation-brand/` 下的 `package.json`、`lib/index.js`、`lib/client.js`、`locale/zh.json`、`locale/en.json`、`NOTICE`、`UPSTREAM.md`、`README.md`。产品 `lib/client.js` 是 20,324 行的可读 bundle（不是单行压缩），下文行号即产品产物行号；仓库 `EduWork/dsh-plugins/client-ui-conversation-brand/lib/client.js` 是 16,309 行的旧基线（`UPSTREAM.md` 自述“checked-in legacy artifact”），行号不能互换，故一律引用产品产物。差异用 `diff -u` 对官方 `@deepseek-ai/dsh-client-ui-conversation/lib/client.js` 逐行核对（100 增 / 37 删），并对照生成脚本 `EduWork/scripts/build-pinned-dsh-plugin-clients.mjs:146-157`。

**装配现状**：`composition.json` 第 0 组（数组下标，下同）以 `eduwork-ui-conversation` 挂载本包，官方 `ui-conversation` 在第 3 组 `"disabled": true`。本包是**整包替换**官方 Conversation 客户端（`package.json` 的 `chatecnuWork.replaces`），不是叠加式品牌插件；品牌位通过官方 slot `conversation.hero.brand.mark`（`lib/client.js:17838`）留给 `@chatecnu-work/dsh-client-ui-branding` 渲染，没有查询或改挂 DSH 的 DOM。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:5`、`lib/index.js:22-26` | Host 侧只做一件事：`ctx.inject(["settings"], …)` 里 `child.settings.configure({ auto: false }, ctx.fiber)` 注册设置表单。不注册工具、命令、子代理、钩子，无网络、无文件系统、无 `child_process` | 无需修改 |
| 说明 | `lib/client.js` 全文 | 客户端没有 `fetch`/`WebSocket`/`EventSource`；仅有的 `https://` 是 Lexical 的报错文档链接（`lib/client.js:5292`、`5298`、`12450`、`12869`、`13282`、`13872` 的 `new URL("https://lexical.dev/docs/error")`），只用于错误消息，不发起请求 | 无需修改 |
| 说明 | `lib/client.js:13188` | `On()` 里的 `.innerHTML` 是 Lexical 的 **HTML 导出读取端**：`Dn(Zl().createElement("div"), e, t).innerHTML` 从临时 DOM 里取序列化结果，不是把不可信 HTML 赋给页面。全 bundle 未出现 `dangerouslySetInnerHTML`，未出现把 `innerHTML` 当赋值目标 | 无需修改，但 DSH 升级后需复查该行是否仍为读取端 |
| 说明 | `lib/client.js:4426`、`4471`、`4488`、`17493`、`17503`、`17639` | 浏览器存储只有两项：会话草稿/视图偏好 `dsh.conversation.<sessionId>`（键含 `sessionId`，读写都走 `readConversationDraft(sessionId)` / `readConversationViewPreference(sessionId)`），以及拖拽宽度偏好 `dsh.conversation.contentWidth`（全局）。会话隔离保持：不同 session 读写不同键，不读别人的键 | 无需修改。注意草稿正文以明文存在 localStorage（上游行为，本 fork 未改变），共用同一浏览器配置的多个账户可见，建议在隐私说明里告知 |
| 说明 | `lib/client.js:17838` | 品牌元素走公开 slot：`renderSlot("conversation.hero.brand.mark", { size: 34, className: … })`，该 slot 在官方产物里也存在（官方 `lib/client.js:17780`），不是本 fork 新增的私有挂载点；`hero.preview` 徽标文案来自构建期 `productRelease.badge`（`EduWork/scripts/build-pinned-dsh-plugin-clients.mjs:148-152`），用户不可改 | 无需修改 |
| 低 | `lib/client.js:13641-13644` | 文件引用卡片注入样式时**不查重、不卸载**：`const tag = document.createElement('style'); tag.dataset.eduworkFileCards = ''; … document.head.append(tag)`，而官方其它 CSS 块都会先 `document.querySelector("style[data-plugin-css=…]")` 去重（如 `lib/client.js:4166-4171`）。`fileCardRuntime()` 在模块作用域只调一次（`lib/client.js:13666`），但 HMR/重复加载或将来再调用会叠加多份 `<style>` | 按官方模式加 `data-plugin-css` 去重键，并在 `ctx.effect` 里移除 |
| 低 | `lib/client.js:16045`、`EduWork/scripts/build-pinned-dsh-plugin-clients.mjs:153-156` | 客户端把设置命名空间从 `"ui-conversation"` 改成 `"eduwork-ui-conversation"`（与插件条目 id 一致，否则`busyEnter` 存不住），而产品 `lib/index.js:5` 的 `CONVERSATION_SETTINGS_NAMESPACE` 仍是 `"ui-conversation"`。0.2.1 版 `lib/index.js` 里该常量只被导出、不再参与注册，所以当前不冲突；但两处字面量不一致，敏感点在“改一处漏一处” | 在 `lib/index.js` 同步常量或改为引用同一来源；在 README/UPSTREAM 记下这是构建补丁 |
| 低 | `lib/client.js:18804`、`18892`、`18902` | 上下文分项说明用“比较中文译文”来选语言：`t("context.used") === "上下文已用" ? "本机估算分项 · 合计" : "Local estimates · total"`。中文文案一改，中文界面会显示英文说明 | 改用 `ctx.locale` 当前语言（或 `t("lang")`）判断，文案入字典 |
| 低 | `package.json:43-48`（`chatecnuWork.diffScope`）、`UPSTREAM.md` | 文档只列了 4 处差异（identity、hero copy、release badge、add-control slot），实际产品产物还有：文件引用卡片（`13629-13668`）、上下文分项说明（`18804-18902`）、微信命令相位（`17439-17440`）、设置命名空间改名（`16045`）。审计追溯时容易漏项 | 把 diffScope 补齐到实际差异；或改为“由构建脚本锚点清单生成”，避免手写滞后 |
| 待确认 | `lib/client.js:332` | `if (typeof schema.callback === "string") … new Function("return " + schema.callback)()` 是上游 schemastery 的反序列化遗留，本次差异未触碰它；`schema` 来自 Host 下发的设置表单 schema。若将来 schema 可被插件/远端影响，这里就是代码执行点 | 维持“只信 Host 内置表单”的现状；若要接受外部 schema，先移除 `new Function` 分支 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无；Host 只有设置表单注册（`lib/index.js:22-26`），客户端注册 slot、user-text 规则等 UI 扩展。
2. 网络：无 `fetch`/WebSocket；`web_search`/`browser` 等联网能力不来自本包。
3. 文件系统/子进程：无；客户端只用 `File` 对象读 `file.size`（`lib/client.js:20231` 的 `fileBytes: directory ? void 0 : file.size`），不经 Host 读盘。
4. 凭据：不读环境变量、凭据存储、ID Token。
5. 动态代码：`new Function` 仅 1 处（上游 schemastery，见上表“待确认”），无远程下载代码、无自动更新器、无 `npm install`/`dsh plugin add`。
6. 客户端：无 `dangerouslySetInnerHTML`；`innerHTML` 仅 Lexical 导出读取；localStorage 只存草稿/视图/宽度；无外链，因此不存在缺 `rel="noopener noreferrer"` 的问题。
7. 数据边界：不写回主会话、不发第三方；草稿写入浏览器 localStorage（按会话隔离）；文件卡片“移除”只改编辑器节点（`lib/client.js:13837` 的 `remove()` 走 `editor.update`），不删磁盘文件。

看过的文件：`package.json`、`lib/index.js`、`lib/client.js`（全文 grep + 与官方 diff）、`locale/zh.json`、`locale/en.json`、`NOTICE`、`UPSTREAM.md`、`README.md`；对照 `@deepseek-ai/dsh-client-ui-conversation/lib/client.js`、`product/composition.json`、`EduWork/config/distributions/generic.json:56-61,237-240`、`EduWork/scripts/build-pinned-dsh-plugin-clients.mjs`、`EduWork/scripts/native-file-reference-ui.mjs`、`native-context-meter.mjs`、`native-wechat-conversation.mjs`。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:13653-13665`（文件引用卡片） | 自绘容器 `span.eduwork-input-file` + 自绘移除按钮 `button.eduwork-input-file__remove`（只借用了 primitives 的 `FileTypeIcon`/`IconCloseFillRegular`） | 控件一律用 `@deepseek-ai/dsh-client-ui-primitives` 的 Button/IconButton，不自己画按钮 | 换成 primitives 的卡片式容器与 `IconButton`；若必须自绘，至少复用 primitives 的 focus-ring/尺寸 token |
| `lib/client.js:13630-13640`（同上 CSS） | 硬编码 `width:270px`、`border-radius:12px`、`padding:9px 8px 9px 11px`、`font-size:13px`/`12px`、`border-radius:6px`；类名是手写的 `.eduwork-input-file*`，不是 module CSS 哈希 | 只用 `--dsw-alias-*` 颜色与 `--dsw-radius-*`/`--dsh-content-font-size*` 尺寸；样式随插件命名空间走 | 改成 `.module.css` 由构建注入（构建已有 `native-module-css` 插件），尺寸用 token；13px 与规范 14px/12px 不一致 |
| `lib/client.js:18892`、`18902`（上下文分项说明） | 内联 `style: { margin: "10px 0 4px", fontSize: 11, opacity: .75 }`，文字颜色靠 `opacity` 压暗 | 说明文字 `12px/18px`、颜色用 `--dsw-alias-label-secondary` | 改成 class，字号 12px、颜色 `label-secondary`；`opacity` 在深色主题下会把文字压得过淡 |
| `lib/client.js:16199-16200`、`16577-16578`（空对话 hero） | 中文“今天想一起完成什么？”+ 徽标“开发版”；英文“What shall we accomplish today?”+“DEV” | 中英双语、跟随界面语言 | 中英都有，符合；但徽标是写死渠道文案（“开发版/DEV”），与官方“预览版/Preview”叫法不同，需和发布渠道策略核对（待确认是否所有渠道都叫“开发版”） |
| `lib/client.js:17345`（CSS）、`17377-17420`（Enter 行为设置行，沿用上游） | `padding:16px 0`、底部 `.5px solid var(--dsw-alias-border-l2)`、标题 `14px/22px`、说明 `12px/18px`、控件靠右 | 与规范一致 | 未发现需修改处 |
| `locale/zh.json`、`locale/en.json` | `meta.title`「对话界面文案」/「Conversation copy」，`meta.description` 中英齐全 | 文案中英双语、不出现内部字段名 | 未发现需修改处 |

未截图（未运行应用）。补充：本包没有新增设置页；用户可见的改动只有 hero 文案、徽标、文件引用卡片、上下文分项说明四处。

## 本校简化

- 可预填：hero 标题与渠道徽标本来就在构建期写入（`productRelease.badge`），师生无需配置；Enter 行为默认“排队发送”（`lib/client.js:16051` 的 `DEFAULT_BUSY_ENTER_BEHAVIOR`），沿用官方默认即可。
- 可从登录信息获得：无。本包不涉及身份信息。
- 用户剩余步骤：无配置步骤。唯一的用户设置是“运行中按 Enter 的行为（排队/插话）”，来自官方设置行，保持默认即可。

## 结论

可以内置（建议顺手修 2 处界面问题：文件引用卡片改用 primitives 与半径/字号 token、上下文分项说明改 12px + `label-secondary`），并把 `diffScope` 补到实际差异，方便下次 DSH 升级复查。
