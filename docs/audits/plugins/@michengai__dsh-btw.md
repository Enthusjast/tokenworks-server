# @michengai/dsh-btw 1.1.1

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@michengai/dsh-btw/`（实际随包发布文件，行号相对该目录）。装配：`assembly.json` 的 `bundles` 含 `@michengai/dsh-btw`，无 config 覆盖；`cordis.patch.yml` 插入行 `michengai-btw`。`lib/client.js` 为 21,952 行打包产物（含 react-dom 18.3.1、react-markdown、lucide-react），插件自身代码约在 7,380 行之后，按关键路径用检索定位。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:662` | 只注册命令，不注册工具、子代理、钩子：`/btw`（`:663`，`recordInput: false`），内部命令 `btw-run`（`:675`）、`btw-close`（`:688`）。参数校验齐备：请求体长度上限 `(8000+8000)*6+1024` 字节（`:180`），`id` 走 `^[a-zA-Z0-9-]{8,80}$`（`:191`），问题 ≤8000（`:193`），引用 ≤8000（`:194`）；并发上限 8（`:238`）、气泡墓碑 1000 条/300 秒（`:401`） | 无需修改 |
| 中 | `lib/index.js:481` | **工具拦截是 fail-open**。`if (!label || !labels.has(label)) return void 0;`——识别不出「这是旁问子代理」就放行。1.0.6 起取消 `tools.restrict`（全文件无调用），子代理保留主会话全部工具定义与系统提示以复用缓存，`tools.guard` 是唯一闸门；判定的三条通路（`ownId`、`agent/created` 认领、`subagent/descriptor` label，`:465`/`:579`/`:494`）任一断链即可让旁问子代理执行写文件、跑命令等工具 | 上游包，需 fork 或构建期补丁：把兜底分支改为 deny（`if (!label || !labels.has(label))` 时仅在「确非子代理」才放行），并把该风险写进 NOTICE |
| 中 | `lib/index.js:412` | `send_message` 的放行条件只有 `agent_id` 严格等于 `session.header.parentSession`（`:416`），不看正文：旁问模型（上下文里含主会话全部历史与用户选中片段）可把任意文本写进主会话，`agent.replyHint`（`:82`）只是提示词约束，无用户确认。注入文本可诱导其回写 | 在客户端为「答案回传主会话」加一次确认，或在回传消息上加不可执行的来源标注；NOTICE 已记录「由提示词决定」，建议升级时复测 |
| 低 | `lib/index.js:503` | 通过在宿主 `commands` 对象上 `Object.defineProperty(commands, "list", …)` 改写来隐藏 `btw-run`/`btw-close`。属未公开接口：若 `list` 变为不可配置属性会抛错，且只影响列表展示，命令仍可被调用（作用域为调用者所在 session，`:671`） | DSH 升级时复查；改用宿主提供的隐藏命令机制（如有） |
| 低 | `lib/index.js:481` | 群组标签取 locale 的 `agent.name`（「旁问专家」/`Side Question Expert`，`:525` 收集）。用户自建同名 label 的子代理会被一律拒绝工具（误拒，不是越权） | 保持 `ownId` 为主判据、label 仅兜底；如遇误拒可改 label 为不可碰撞的随机串 |
| 说明 | `lib/index.js:599` | 旁问不穿透主会话：`startActivation({ …, delivery: "caller" })`，子代理事件不投影进主会话，气泡状态只在客户端内存（全包无浏览器存储）。`sanitizeModelAnswer`（`:216`）剥离 `<tool_call>` 只是展示层清理，不构成安全边界 | 无需修改 |
| 说明 | `lib/index.js:216` / 全文件 | 无网络、无文件系统、无子进程、无凭据：`lib/index.js` 全文无 `fetch`、`WebSocket`、`child_process`、`node:fs`、`process.env`、`eval`/`new Function`、自更新器；无运行时依赖，peer 全部由 Runtime 提供 | 无需修改 |
| 说明 | `lib/client.js:20594` | 旁问气泡的 Markdown 渲染用 `skipHtml: true` 且 `a` 显式带 `rel="noreferrer noopener"`、`target="_blank"`；`img` 被禁用（`:20596`）；`AnswerMarkdown` 先剥离图片再交给宿主渲染器（`:20609`） | 无需修改 |
| 说明 | `lib/client.js:9646` | `innerHTML` 只出现在打包依赖里：`:1137`/`:4830`（react-dom 的 SVG/script 处理）、`:9646`（react-markdown 字符引用解码器 `element2.innerHTML = characterReference2`）。插件自写代码无 `innerHTML`/`dangerouslySetInnerHTML` | 无需修改 |
| 说明 | `lib/client.js:20627` | 新增浏览器 API 仅 `navigator.clipboard.writeText(item.answer)`（复制答案），失败有提示；无 `fetch`/WebSocket/`eval`，无 `localStorage`/`sessionStorage` | 无需修改 |
| 低 | `lib/client.js:21171` | 划词取内容完全依赖 DSH 内部 DOM：`[data-conversation-scroll]`（`:21224`）、`[data-chat-flow-kind="assistant-step|assistant|user"]`（`:21170`）、`[data-turn-process-inline]`（`:21172`）、`[data-dsh-composer-input]`（`:21042`）。取的是 `selection.toString().trim()`（`:21174`），不外发；但 DSH 升级后选区菜单会静默失效 | 每次 DSH 升级复测（`TokenWorks/AGENTS.md` 已列该风险） |
| 低 | `lib/client.js:21051` | 另用中文/英文 aria-label 字面量识别「发送/排队/插话/停止」按钮（`button[aria-label*="发送"]`、`"Send"`），界面语言不是 zh/en 时引用合并逻辑不生效 | 跟踪上游；改用稳定的 `data-*` 契约 |

看过的文件：`package.json`、`cordis.patch.yml`、`locale/{zh,en}.json`、`assets/icon.svg`（纯 path + 内联渐变，无脚本/事件/`foreignObject`/外部引用）、`lib/index.js`（全读）、`lib/client.js`（718 行之后的插件代码按关键路径检索：选区、气泡、引用、命令、样式注入）。

## 界面一致性

未截图（未运行应用）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:21456` | 旁问气泡与引用 pill 是自绘按钮（`.btw-actions button`、`.btw-codex-pill`、`.btw-codex-action-btn`），气泡是 `<article>` 卡片 | 一律用 `dsh-client-ui-primitives` 的 `Button`/`Modal`/`Tooltip` | 上游包，需 fork 或构建期补丁。已合规的部分：选区弹窗用 `Modal`+`Button`（`:21378`–`:21396`）、输入框引用用 `ReferenceChip`（`:21714`） |
| `lib/client.js:21431` | 全部颜色走 `--dsw-alias-*`（`bg-layer-2`、`label-primary/secondary`、`border-l1/l2/l4`、`state-error-primary`、`markdown-code-block` 等），仅 `var()` 回退值写死：`rgba(0,0,0,0.12)`、`rgba(0,0,0,0.22)`、`rgba(59,130,246,0.2)`（`:21434`、`:21480`、`:21499`） | 只用 `--dsw-alias-*`，深浅色都要可读 | 回退色只在变量缺失时生效，可接受；蓝色强调回退与科大蓝不一致，建议 patch 掉 |
| `lib/client.js:21441` | 选区弹窗内「引用原文」标签 13px/500，气泡正文 13px/1.6，气泡问题 13px/22px | 标题 14/20、说明 12/18 | 非设置页，属聊天区浮层；13px 与 DSH 会话区正文一致，暂不强制 |
| `locale/zh.json` | 插件列表标题为 `"title": "BTW"`（en 同为 BTW），中文界面仍显示英文缩写 | 文案中英双语、用师生熟悉的说法 | 上游包，需 fork 或构建期补丁：中文名建议「旁问」（`/btw` 命令描述已是「旁问」） |
| `lib/client.js:21480` | 引用条展开用绝对定位 popover（`.btw-codex-popover{position:absolute}`），不挤压输入框 | 展开不能让其他控件移位 | 已合规 |
| `lib/client.js:21451` | 气泡 `max-height:300px`、dock `max-height:440px`，`@media(max-width:480px)` 有窄屏调整；`prefers-reduced-motion` 关动画（`:21501`） | — | 无需修改 |

## 本校简化

- 可预填：无配置项（`composition.json` 未给该行 config，全部走插件默认：并发 8、单会话气泡 20、旁问输出 32k token、超时 30 分钟）。无需预填。
- 可从登录信息获得：无可关联项（不涉及服务器、账号、模型名）。
- 用户剩余步骤：无。可选内部动作：把插件显示名改为「旁问」，并在设置页「插件来源」确认为「社区」。

## 结论

一句话：可以内置——旁问链路无网络/无文件/无凭据、不进主会话，但须在 dev 包复测「要求旁问执行命令被拒」与「旁问回传主会话」，并把 `tools.guard` 的 fail-open 与 `send_message` 无确认列为已知风险（追上游改成 fail-closed 更稳）。

## 复审补记（2026-11-20，1.3.10 → 1.4.2，DSH 0.2.2-rc.5）

上面的表格针对 1.1.1，行号已不再对应。本次对照 1.3.10 与 1.4.2 的 npm 包逐文件比对，详细记录见 `edition/plugins/dsh-btw/NOTICE.md` 同日一节。

| 等级 | 位置 | 变化 | 结论 |
|---|---|---|---|
| 说明 | `lib/index.js` `createAnswerOnlyGuard` | 未改动：除发往直接父会话的 `send_message` 外一律拒绝；`allowedTools` 设置仍在，构建期补丁 `btw-tools-locked-v1` 继续把它锁成空表 | 补丁原样适用，只更新版本与哈希 |
| 低 | `lib/index.js` `createContextInclusiveForkProvider` | 新注册全局子代理提供方 `michengai-btw-fork`，种子含进行中的轮次（官方 `buildForkSeed` 闭合，去掉 `session/end-seed` 标记）。子会话仍在启动前用 `ownId` 登记，守卫照常生效；官方 `tool-subagent` 只挂配置的提供方，模型无法选用它 | 可接受；实机确认旁问子会话不出现在子代理列表 |
| 低 | `lib/index.js` `JOB_ROUTE_PATH` | 新增 `GET /api/michengai-btw/job?session=&id=` 与隐藏命令 `btw-query`，断线后取回结果。路由不校验会话归属，但需要随机任务 id，并受宿主 `/api` 防护；结果在内存保留 5 分钟 | 可接受 |
| 说明 | `lib/client.js` `pollResult` | 新增对上述同源路由的 `fetch` 轮询，无外部 URL、浏览器存储或 `eval` | 无需修改 |

界面：无新增设置项或控件；引用预览去掉自绘图标与悬停卡，改用宿主 `QuotePreview`。本校简化：无新增配置项。

## 复审补记（2026-12-12，1.4.2 → 1.4.6，DSH 0.3.0-rc.1）

对照 1.4.2 与 1.4.6 的 npm 包逐文件比对（58 个文件中 16 个有变化，无增删），并对照官方 0.3.0-rc.1 源码核对宿主接口。详细记录见 `edition/plugins/dsh-btw/NOTICE.md` 同日一节。

| 等级 | 位置 | 变化 | 结论 |
|---|---|---|---|
| 说明 | `lib/client.js` | 与 1.4.2 逐字节相同 | 无需复查；锁工具补丁与生命周期补丁的客户端锚点不变 |
| 说明 | `package.json` | `engines.dsh` 与全部 DSH peer 放宽到 `<0.4.0-0`，`react` 放宽到 `^18.3.1 \|\| ^19.3.1`；运行时依赖仍只有 `schemastery`，无安装脚本 | 可接受 |
| 说明 | `lib/index.js` `createContextInclusiveForkProvider` | 自家提供方 `michengai-btw-fork` 增加 `continuable: true`。rc.1 删除了 `prepareContinuable`，`registerProvider` 拒绝既无 `continuable` 又无 `start` 的提供方；1.4.2 在 rc.1 上会退回官方 `fork`。`prepareContinuable` 仍保留给旧宿主，rc.1 不会调用，包内别处也不依赖它 | 可接受 |
| 低 | `lib/index.js` `buildOpenTurnDigest` | 官方 `fork` 为 continuable 时，把主会话进行中轮次（文字、工具调用名与参数、工具结果；单条 800 字符、合计 4000）以「只读参考、不要执行」双语标题附在旁问提示词后。数据取自内存中的父会话事件，与 1.4.2 种子里本就能看到的内容相同，只留在旁问子会话里；无网络、文件、子进程、环境变量、`eval` 或外部 URL | 可接受。主会话里的提示注入最多影响旁问的文字，工具锁（含 `send_message`）不受影响 |
| 低 | 宿主行为（rc.5 起未变） | 本地 continuable 子会话即使 `delivery: "caller"` 也会登记进父会话目录并持久化；旁问结束后守卫释放，主模型若事后给该子会话发消息，它以主会话的工具运行——不超过主模型自己用 `fork` 能做的 | 实机确认旁问子会话不出现在模型可见的子代理列表和侧栏 |
| 说明 | `createAnswerOnlyGuard`、`SideJobs`、隐藏命令、`/api/michengai-btw/job` | 未改动 | `btw-tools-locked-v1`、`btw-lifecycle-hygiene-v1` 锚点全部命中，只更新版本与 `lib/index.js` 输入哈希；无补丁退役 |

宿主接口：服务端用到的 `subagents.registerProvider/getProvider/startActivation/rootOf/namesOf`、`tools.guard/get`、`commands.register/list`、`session/event`、`agent/created`、`connection.fetch.register`、`snapshotEvents`、`header.parentSession`、`SessionId`、`buildForkSeed`、`interruptedTurnClosers`，客户端用到的 `commandUi`、`inputTriggers`、`uiConversation`、`configForms` 与 `Button`、`Modal`、`QuotePreview`、`MarkdownText`，在 rc.1 源码中都在。

三查：安全审计见上表；界面一致性无变化（客户端未改）；本校简化无新增配置项，设置页仍只开放提示词。

npm 来源证明：GitHub Actions `publish.yml`，`refs/tags/v1.4.6`，提交 `8e65219b`，subject sha512 与发布包一致。

两周等待：1.4.6 于 2026-12-12 发布，按规则要到 2026-12-26 才满两周。1.4.2 声明 `<0.3.0-0`，在 0.3 宿主上丢失进行中轮次的上下文，换内核需要它；是否提前采用由负责人决定。

## 复审补记（2026-12-13，1.4.6 → 1.4.7）

只改了 `package.json`（版本，以及把开发依赖的验证基线升到 DSH 0.3.0-rc.1）和两份更新日志；`lib/`、语言包和 `cordis.patch.yml` 与 1.4.6 逐字节相同。三项检查结论不变，两个补丁照旧适用。来源证明：tag `v1.4.7`，提交 `1464d5f4`，与发布包的 sha512 一致。按 2026-12-13 起的规则（上游稳定版审计通过即升）升级。
