# @chatecnu-work/dsh-client-ui-skill-live 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-client-ui-skill-live/` 下的 `package.json`、`lib/index.js`、`lib/client.js`、`locale/zh.json`、`locale/en.json`、`NOTICE`、`UPSTREAM.md`、`README.md`。产品 `lib/client.js` 是 500 行的可读 bundle（不是单行压缩），与官方 `@deepseek-ai/dsh-client-ui-skill/lib/client.js` 的差异只有 4 行新增（`diff -u` 核对）：模块 id、CSS `tagId`、`tag.dataset.plugin` 三处归属改名，以及在 `connection/reset` 之后**加了一行** `ctx.remote.$on("settings/document-updated", clearAll);`（`lib/client.js:485`）。仓库 `EduWork/dsh-plugins/client-ui-skill-live/lib/client.js` 是 332 行的旧基线，其同名逻辑带命名空间过滤（仓库 `lib/client.js:315-317`），与产品产物不同，行号不可互换，故本文引用产品产物行号。

**装配现状**：`composition.json` 第 0 组（数组下标，下同）以 `eduwork-ui-skills` 挂载本包，官方 `ui-skill` 在第 5 组 `"disabled": true`。整包替换官方 Skill UI（`chatecnuWork.replaces`），提供 `/` 技能菜单、技能引用 chip、`skill` 工具调用行（`tool.call.toolview` key `skill`）。技能**启停写操作不在本包**：写 `chatecnu-skills` 设置的是 `@eduwork/workbench-native` 的技能面板（见 `EduWork/dsh-plugins/workbench-native/src/client.ts:74-90`），本包只读并在设置变化时清缓存。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:8-9` | Host 侧 `function apply() {}` 是空实现（只为让插件出现在 Host 组合里），不注册工具、命令、子代理、钩子；没有网络、文件系统、子进程、凭据访问 | 无需修改 |
| 说明 | `lib/client.js:389`、`455` | 唯一的读操作是 `skills.list({ sessionId }, signal)`（Host RPC），以及 `ctx.sidebarRight.openResource(fileAddressFor(...))` 在右侧栏打开技能文件；两者都只读，路径来自 Host 返回的技能清单（`catalog.find(skill => "/" + skill.name === ref)?.path`），不是用户或模型输入 | 无需修改 |
| 说明 | `lib/client.js:254-257` | 技能说明用 `<pre className=… >{model.output}</pre>` 渲染纯文本，React 文本节点自动转义；全文件无 `dangerouslySetInnerHTML`、无 Markdown→HTML 渲染、无 `innerHTML` | 无需修改 |
| 说明 | `lib/client.js` 全文 | 无 `fetch`/`WebSocket`/`EventSource`/`eval`/`new Function`；浏览器存储未使用；不读环境变量或凭据 | 无需修改 |
| 低 | `lib/client.js:485` | 新增的失效监听**没有按命名空间过滤**：`ctx.remote.$on("settings/document-updated", clearAll)`。该事件由 `@deepseek-ai/dsh-settings/lib/index.js:435,461` 以 `(ns, revision)` 参数发出，因此保存任何设置（换模型、改外观、改邮件…）都会丢弃**所有会话**的技能目录缓存；之后打开 `/` 菜单或重新扫描引用时会各自重新发 `skills.list` RPC，已展开的候选会闪一下。`UPSTREAM.md` 写的是“only when the changed namespace is `chatecnu-skills`”，产品产物与此不符；仓库源码版本其实实现了过滤（仓库 `lib/client.js:315-317`），是产品构建补丁简化掉了参数 | 改成 `(namespace) => { if (namespace === "chatecnu-skills") clearAll(); }`，与仓库源码和 UPSTREAM 对齐；或补齐文档承认无过滤 |
| 低 | `lib/client.js:105-113` | 工具行标题在 `argsRaw` 不是合法 JSON 时直接把原始参数首行当标题：`return argsRaw === "" ? callId : firstLine(argsRaw);`。内容来自模型工具参数，React 已转义，但无长度上限（只有 CSS `text-overflow: ellipsis` 兜底） | 按显示宽度截断（如 120 字符），与上游 `firstLine` 的其它调用点保持一致 |
| 待确认 | `lib/client.js:59-64` | `fileAddressFor()` 对“工作区外的绝对路径”保留绝对路径并拼进 `dsh-resource://file/session/<sessionId>/<绝对路径>`。本插件只传技能清单里的 `skill.path`（Host 提供，可信），因此当前无越权读取；但该地址最终由 Host 资源服务解析，Host 端是否把读取限制在工作区内未在本包验证 | 确认 Host 的 `dsh-resource://file/` 读取端有工作区/技能目录白名单；若有，本条降为“说明” |
| 说明 | `package.json:15-24`、`UPSTREAM.md` | 依赖 `window.__ModuleLoader__` 这个私有全局、`dsh.client.inject` 列出的 7 个 `@deepseek-ai/dsh-client-ui-*` 内部包；整包替换官方 `@deepseek-ai/dsh-client-ui-skill`。DSH 升级后需重跑构建补丁（`EduWork/scripts/build-pinned-dsh-plugin-clients.mjs:158-160`，锚点唯一性有门禁，锚点变了构建会失败） | 维持构建门禁；每次升级 DSH 后人工核对 `/` 菜单与技能行渲染 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无。客户端注册的是 locale 字典、`conversation.user.text` 规则、`tool.call.toolview` 行、`conversation.user.text.node` 引用 chip 与 `inputTriggers` 的 `/` 源。
2. 网络：无直接网络访问，只有 Host RPC（`skills.list`）与侧栏资源打开。
3. 文件系统/子进程：无 `fs`、无 `child_process`；不写文件。
4. 凭据：不读环境变量、凭据存储、ID Token。
5. 动态代码：无 `eval`/`new Function`/远程下载/自动更新/npm 安装。
6. 客户端：无 `innerHTML`、无 `dangerouslySetInnerHTML`、无浏览器存储、无外部 URL；技能说明是纯文本 `<pre>`。
7. 数据边界：不写回主会话、不发第三方；“技能启用/停用”的写入由 workbench 技能面板负责（跨包），本包只清缓存并重新拉清单。

看过的文件：`package.json`、`lib/index.js`、`lib/client.js`（全文）、`locale/zh.json`、`locale/en.json`、`NOTICE`、`UPSTREAM.md`、`README.md`；对照官方 `@deepseek-ai/dsh-client-ui-skill/lib/client.js`、`@deepseek-ai/dsh-settings/lib/index.js:425-465`、`product/composition.json`、`EduWork/config/distributions/generic.json:68-73,244-246`、`EduWork/scripts/build-pinned-dsh-plugin-clients.mjs`、`EduWork/dsh-plugins/workbench-native/src/client.ts`。

## 界面一致性

本包没有独立设置页；用户可见的是 `/` 技能菜单、编辑器里的技能 chip、以及会话里 `skill` 工具调用行。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `locale/zh.json` 的 `meta.title`「技能中心」 | 插件列表/关于页叫「技能中心」，而 workbench 侧栏标签是「技能」、设置页标题也是「技能」（`workbench-native/src/client.ts:345`、`348`） | 和其他页面叫法一致 | 统一为「技能」或统一为「技能中心」，二选一并同步两个包 |
| `lib/client.js:69` 的 CSS（`SkillRow.module.css`，上游原样） | 颜色全部走 `--dsw-alias-*`（`label-tertiary`、`state-error-primary`、`markdown-code-block` 等），只有 `#0000` 透明色 | 只用 `--dsw-alias-*`，不写死颜色 | 未发现需修改处（`#0000` 为透明等价写法，可接受） |
| `lib/client.js:69`（同一行 CSS） | 行文字 `var(--dsh-content-font-size-secondary,13px)`、说明卡 11px/16px，跟随内容字号缩放 | 与 DSH 工具区一致、跟随字号设置 | 未发现需修改处 |
| `lib/client.js:69`（`.iWrAna_inspectButton`） | 展开后的「查看」按钮默认 `opacity: 0`，只在悬停或 `:focus-visible` 时显示 | 交互控件应可发现；不能只靠悬停 | 触屏/键盘用户不易发现该入口，建议常显或改成行尾小按钮（低） |
| `lib/client.js:197-210` | 行可展开时用 `role="button" tabIndex=0` + `aria-expanded`，Enter/空格可切换；图标用 primitives 的 `IconSkillOutlineRegular`/`IconChevronDownOutlineRegular`，加载态用 `TextShimmer` | 用 primitives 控件与图标；键盘可达 | 未发现需修改处 |
| `lib/client.js:316-338` | `zh`/`en` 字典齐全（`row.*`、`menu.userOnly`），随界面语言切换 | 中英双语 | 未发现需修改处；`menu.userOnly` 中文“仅用户”、英文“user-only”语调不一致，可改为“仅本人可用 / user-only” |

未截图（未运行应用）。

## 本校简化

- 可预填：没有需要用户填的配置。技能清单来自产品 `skills/` 目录与 `chatecnu-skills` 设置项，随包固定。
- 可从登录信息获得：无（技能可见性与统一身份无关；机构技能的能力门禁在 `@chatecnu-work/dsh-skill-control-native` / workbench 侧，另有报告）。
- 用户剩余步骤：无。用户只会看到 `/` 菜单里产品已内置的技能；启停入口在 workbench 的技能面板。

## 结论

可以内置；建议补一行命名空间过滤（`settings/document-updated` 只在 `chatecnu-skills` 变化时清缓存），并在两个包里统一「技能」的叫法。
