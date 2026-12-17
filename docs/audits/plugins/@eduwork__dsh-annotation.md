# @eduwork/dsh-annotation 0.1.0

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-annotation/`（实际随包文件，行号相对该目录）。Host 侧 `lib/index.js`（143 行，含与客户端共用的 `protocol` 实现与 `agent/pre-step` 钩子）；客户端 `lib/client.js` 是 esbuild 压缩产物（28 KB，业务代码集中在第 22 行，下文用关键字定位后给行号并摘录）；`cordis.patch.yml`、`package.json`、`README.md`。装配为 `{id: eduwork-annotation, name: '@eduwork/dsh-annotation'}`，无配置项。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:27-36`、`:121-139`；`README.md`「功能边界」 | **批注没有独立存储**：数据只以文本片段形式存在于会话消息里 (`<eduwork-annotation-ref-v1>{…}</eduwork-annotation-ref-v1>`)，发送时由 `agent/pre-step` 钩子把同一条用户消息改写成固定 prompt + `<eduwork-response-annotations>` JSON + 正文（`prepareMessage` → `envelope`），随后由官方 Agent 写入会话历史。客户端也无 `localStorage`/`sessionStorage`/`indexedDB`（全包 grep 均 0 命中）。因此不存在「第二套批注库」以及随之而来的跨会话串数据问题 | 无需修改 |
| 说明 | `lib/index.js:121-129` | 回写范围受控：只处理 `message.role === 'user' && message.source?.kind === 'user'` 且**恰好一个** text 块的消息（`if (message.role !== "user" \|\| message.source?.kind !== "user" \|\| !Array.isArray(message.content)) return message`、`if (texts.length !== 1) return message`），只改写 `fragments` 模式（已包成 envelope 的消息不再二次包装，`:126`）；附件、角色、消息 ID 都不动 | 无需修改 |
| 说明 | `lib/index.js:11`、`:64-84` | 提示注入防护：序列化时转义 XML/mention 边界字符 —— `JSON.stringify(value).replace(/[<>&@\u2028\u2029]/gu, ch => \`\\u${…}\`)`，因此选区里带 `</eduwork-response-annotations>` 也无法提前闭合；envelope 必须严格以固定前缀开始、以固定尾部结束，`tail` 只能是 `\n\n` 开头（`:78-82`）；`version === 1`、`items` 非空、每项过 `item()` 结构校验（`:75-77`） | 无需修改，这是本包的核心安全设计 |
| 说明 | `lib/index.js:37-60`、`:86-90` | 片段模式先屏蔽已有的 ref 块与代码块（fenced/行内反引号），代码示例里的标记不会被当成批注（`codeRanges` + `masked`），避免 Markdown 代码被误解析 | 无需修改 |
| 说明 | `lib/index.js:10`、`:62` | 解析总长上限：`MAX_WIRE = 1024 * 1024`，`parseAnnotations` 对超过 `MAX_WIRE * 4` 的文本直接返回 `undefined`（不解析、不改写）；`item()` 校验 `context.before/after` 各 ≤320 字符（`:19`），来源只接受 `{sessionId, messageId}` 两个字符串字段（`:17`） | 无需修改 |
| 低 | `lib/index.js:14` | **单条摘录没有长度上限**：`if (!record(value, ["text","comment","source","context"]) \|\| typeof value.text !== "string" \|\| value.text.trim() === "") return void 0`——只要求非空字符串，`text` 可接近整体 4 MB。一条批注即可把数 MB 选区写进会话库，并随之后的每一轮请求发往模型（会话历史里的正文不会被裁掉） | 给 `text` 加单条上限（建议 20 k 字符）并在客户端截断；`comment` 同样加上限（现在也没有） |
| 低 | `lib/index.js:93-107` | 插件本身无状态，天然按消息隔离；但**任何会话**里粘贴的 `<eduwork-annotation-ref-v1>…</eduwork-annotation-ref-v1>` 都会被当作批注材料包装成「Response annotations」prompt（只要该消息 `source.kind === 'user'`）。用户从别处粘贴他人文本或旧消息时，模型会把它当成「选中自先前回复的材料」 | 文档里说明这一点；或要求片段必须带 `source.messageId` 且能在当前会话里查到对应消息 |
| 说明 | 全包（`grep -E "innerHTML\|insertAdjacentHTML\|dangerouslySetInnerHTML\|outerHTML\|eval\(\|new Function\|fetch\(\|http[s]?://\|WebSocket\|child_process\|process\.env"`） | **未发现** HTML 注入面、动态代码、网络请求、子进程、环境变量或凭据读取。渲染只走 React 文本节点：`lib/client.js:22` 里摘录为 `x("div",{style:{whiteSpace:"pre-wrap",overflowWrap:"anywhere",lineHeight:1.6}},e.text)` | 无需修改 |
| 说明 | `lib/client.js:22`；`README.md`「开发」 | 依赖两个宿主适配点：① 用 `data-chat-node-key`（2 处）定位消息行身份、用 DOM `Range` 截取同一行的有限前后文；② 已发送批注的气泡装饰依赖对锁定 Runtime 的构建期补丁 `conversation.chat.user.decorate`（`scripts/patch-chat-user-content-runtime.mjs`，按包版本与文件 SHA-256 校验，文件变化即停止装配）。DSH 升级后需要复查 | 与 README 一致，保留「补丁校验失败即停止装配」的行为；升级 DSH 时把这两点列进复查清单 |

看过的文件：`lib/index.js`、`lib/client.js`（压缩产物，按 `data-eduwork-annotation-ui`、`role:"dialog"`、`whiteSpace:"pre-wrap"`、`locale.register` 等关键字定位）、`cordis.patch.yml`、`package.json`、`README.md`、`README_EN.md`。

## 界面一致性

本包没有设置页、设置行（`package.json` 只注入 `dsh-client-ui-input-trigger`/`chat`/`conversation`/`slots`/`locale`，不注册 `settings.section`）。界面产物三处：候选浮层上的「＋ 批注」按钮、批注编辑/预览浮层、原回复底部与气泡上方的编号。zh/en 双语文案齐全（`lib/client.js:22` 注册 zh/en 字典）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:22` | 浮层全自绘：`x("div",{ref:c,role:"dialog","aria-label":…,style:{position:"fixed",zIndex:1e3,…width:520,maxWidth:"calc(100vw - 24px)",…borderRadius:16,padding:"16px 20px",boxShadow:"0 5px 20px rgba(50,30,20,.10)",fontSize:14}}`；无 `aria-modal`；按钮/输入框/编号全自绘 | 用 primitives `Modal`/`Button`/`Input`/`Tooltip` | 上游包，需 fork 或构建期补丁；浮层定位与选区跟随逻辑（`useLayoutEffect` + `ResizeObserver`/`IntersectionObserver`）建议保留，只换控件 |
| `lib/client.js:22` | 两套写死兜底色：暖色系 `var(--dsw-alias-label-secondary, #8b776d)`、`var(--dsw-alias-border-l2, #e4cfc6)`、`var(--dsw-alias-label-primary, #382d28)`、`var(--dsw-alias-bg-layer-3, #fffdfb)`；中性系 `#e6e6e6`/`#191919`/`#666`/`#fff` | 只用 `--dsw-alias-*` | 统一到 DSH 别名；两套调色板在同一主题下并存会出现色差 |
| `lib/client.js:22` | 主按钮文字写死白色：`E = e => ({border:\`1px solid ${e?xe:I}\`,borderRadius:7,padding:"5px 10px",background:e?xe:"transparent",color:e?"#fff":j,…})`；阴影 `rgba(0,0,0,.12)` 也是写死 | 不写死颜色，深浅色都要成立 | 用 `--dsw-alias-label-inverse` 之类变量替换 `#fff` |
| `lib/client.js:22` | 浮层字号 14/13/12 混用，无设置行（不适用 16px 行距）；`zIndex: 1000` 固定 | 次要说明 12px/18px | 说明文字统一 12px/18px；层级跟 DSH 的 popover 层级变量对齐，避免与原生弹窗叠层冲突 |
| `lib/client.js:22` | 交互：Enter 加入输入框、Shift+Enter 换行、Esc 关闭、点浮层外关闭、`window.blur` 关闭；焦点切换不自动关闭（脚本里只对 `pointerdown`/`focusin` 关闭） | 勾选/展开不移位；保存方式符合规范 | 浮层不是设置项，无需改；只建议把主按钮文案统一成「加入输入框」这一处叫法 |

未截图（未运行应用）。

## 本校简化

- 可预填：无配置项。插件随包即用，`cordis.patch.yml` 只插入 `eduwork-annotation` 一条。
- 可从登录信息获得：无。批注不涉及身份、不读凭据、不落自有存储。
- 用户剩余步骤：无设置步骤。使用时：选中已完成回复里的文字 → 点「＋ 批注」→ 写批注（可留空）→「加入输入框」→ 与原问题一起发送；发送后气泡上方显示「批注 1、2…」。建议在使用教程里补一句「批注会作为引用材料写入会话，并随消息发往模型服务」。

## 结论

**可以内置**：无自有存储、无 HTML 注入面、无网络与凭据，提示注入边界（JSON 转义 + 严格 envelope + 代码块屏蔽 + 总量上限）处理得比多数同类插件好；剩下的是单条摘录缺长度上限（低）、粘贴即当批注的语义模糊（低），以及浮层控件与配色需要 fork 或构建期补丁。
