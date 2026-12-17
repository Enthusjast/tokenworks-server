# @eduwork/dsh-knowledge-studio 0.6.2

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-knowledge-studio/`（实际随包文件，行号相对该目录），审读 `lib/` 中全部插件自身模块（`index.js`、`tools.js`、`manager.js`、`indexer.js`、`store.js`、`parser.js`、`basic-evidence.js`、`generation.js`、`generation-policy.js`、`artifacts.js`、`artifact-lifecycle.js`、`studio-content.js`、`studio-export.js`、`studio-instructions.js`、`studio-slides.js`、`studio-media.js`、`office-spec.js`、`office-tools.js`、`mindmap.js`、`notifications.js`、`settings.js`、`capabilities.js`、`skills.js`、`skill.js`、`ui-preferences.js`、`atomic-json.js`、`task-journal.js`、`ladybug.js`、`pdf.js`、`pdf-runtime.js`、`tokenizer.js`、`evidence-labels.js`、`export-recovery.js`、`video-poster.js`、`typert.host.js`）、`lib/client.js`（30161 行，构建产物，按关键字定位）、`package.json`、`cordis.patch.yml`、`docs/ARCHITECTURE.md`。`lib/pdfjs.js`（2.0 MB）是打包的 pdf.js，未逐行审读；`node_modules/` 里只有 `playwright-core`。

装配事实：`product/composition.json` 里是 `{"id": "eduwork-knowledge-studio", "name": "@eduwork/dsh-knowledge-studio", "config": {"skills": false}}` —— **没有开 `indexedRetrievalTools`**（`lib/index.js:32` 默认 `false`），所以 4 个本地索引工具（`lib/tools.js:73-149` 的 `knowledge_studio_status`/`search`/`read`/`neighbors`）在本产品不注册；`KnowledgeIndexManager.startIndex` 在本包里**没有调用方**（`grep startIndex lib/*.js` 只命中 `client.js` 里无关的变量名），即 `index.lbug` 在本产品不会被建立。能力清单（`lib/capabilities.js:42-50`）：报告、思维导图、测验、闪卡、数据表、演示文稿、音频、视频；加一个会话工具 `knowledge_studio_create_artifact`（`lib/tools.js:24-71`）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/indexer.js:5-18`、`:56-67`、`:83-91` | 读工作区只经 DSH 的 `ctx.fs`：根目录 `await fileSystem.resolve(workspace.path)` 并确认是目录；每个 entry 先 `if (!fileSystem.contains(rootTarget, entry.target)) { skipped.outside += 1; continue }`；`pathInfo?.type === 'symlink'` 直接跳过（不跟随）；默认忽略 `.git`/`.hg`/`.svn`/`.dsh`/`.studio`/`.artifacts`/`.ecnu-agent`/`node_modules`/`venv`/`dist` 等，并额外检测 Python 运行时（`pyvenv.cfg`、`python.exe`）。上限：`maxFiles = 20_000`、文本 1 MiB、PDF 64 MiB（`:27-29`），超限抛错或计入 `skipped.tooLarge` | 无需修改 |
| 说明 | `lib/manager.js:25-31` | 索引落在 DSH 主目录而不是工作区：`this.#root = dataRoot ?? dshHomePath('plugins','dsh-knowledge-studio','workspaces')`，`databasePath` 为 `join(root, safeWorkspaceId(id), 'index.lbug')`；`safeWorkspaceId` 把非 `[a-zA-Z0-9_-]` 换成 `_`（`:9-13`），`clear()` 删除前 `relative` 校验不越出根（`:224-228`）。本产品索引不启用（见上），此路径实际为空 | 无需修改 |
| 说明 | `lib/store.js:60-70` | Cypher 全部参数化：`prepare(statement)` + `execute(prepared, params)`，查询词只作为 `$term`（`:447`）、`$chunkId`（`:496`）、`$fileId` 等参数传入，**没有字符串拼接**，无注入面 | 无需修改 |
| 说明 | `lib/basic-evidence.js:10-12` | 不建索引时的按需读取同样有界：`scanWorkspace(fs, workspace, {signal, maxReadDocuments: 48, pathPrefix, maxFiles: 2000, maxTextFileBytes: 256*1024, maxPdfFileBytes: 8*1024*1024})`，只读不写、不发模型请求；引证复核 `verifyBasicCitation` 再 `fs.resolve` + `fs.contains` 一次（`:31-42`） | 无需修改 |
| 说明 | `lib/artifacts.js:237-241` | 资料范围只接受工作区相对路径：先去掉 `\`、`./`、结尾 `/`，再 `if (pathPrefix.startsWith('/') \|\| /^[A-Za-z]:/.test(pathPrefix) \|\| pathPrefix.split('/').includes('..')) throw new Error('资料范围必须是工作区内的相对路径')`。空范围时按文件扫描（≤48 个），有索引时才走检索 | 无需修改 |
| 说明 | `lib/generation.js:17-19`、`:40-44` | 生成只经 `ctx.llm.stream`：模型/提供方取自当前会话的 `requestHeader().config`，回退 `agentDefaultModel.currentSelection()`（`:8-15`），即本校的学校网关；**没有直连第三方 URL 的代码**（全 host 侧 `grep fetch\|https?://` 只命中 pdfjs 与 markdown 链接解析）。错误脱敏：`String(error?.message ?? error).replace(/Bearer\s+\S+/gi,'Bearer [redacted]').replace(/https?:\/\/\S+/g,'[endpoint]')`（`:5`） | 无需修改；提示用户：资料片段会随提示词发给当前模型（本校即校内网关） |
| 说明 | `lib/studio-export.js:12`、`:66-67` | 导出的 HTML 全部转义：`escapeHTML` 覆盖 `& < > " '`，报告正文按结构化块渲染（`:15-30`），并且文件自带 CSP：`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`；正文来自模型，但只经过 `officeSpec`（结构化），不解释原始 HTML（注释 `:13-14`「without interpreting raw HTML or loading remote document resources」） | 无需修改 |
| 说明 | `lib/studio-export.js:48`、`:87-90` | PDF/PNG 导出用随包 Chromium 且**断网**：`await page.route('**/*',route=>route.abort())` 后再 `setContent(html)` / `page.pdf(...)`；PNG 走 `data:image/svg+xml;base64` 注入，不加载外部资源 | 无需修改 |
| 说明 | `lib/mindmap.js:3`、`:84-86` | SVG 文本逐处转义：`escapeXML` 处理 `& < > " '`，节点 label/id、标题、边 id 都过；导出的 SVG 不含脚本与外部引用 | 无需修改 |
| 说明 | `lib/office-tools.js:8-34` | Office 导出不自己起 Python，而是复用受管工具：`ctx.tools.execute({…name, arguments})`（`:14`），被拒就抛「未获批准」；生成后用 `ctx.fs.resolve` + `realpath` + `relative` 再校验输出仍在工作区（`:27-30`），才拷进 Studio 导出目录 | 无需修改 |
| 说明 | `lib/index.js:137-149`；`lib/typert.host.js:13-27` | 暴露给 renderer 的只有 13 个方法（`readUIPreferences`/`setUIOpenPreference`/`workspaceForPath`/`workspaceStatus`/`listCapabilities`/`readEvidence`/`invokeStudio`/`listArtifacts`/`readArtifact`/`updateArtifactInteraction`/`artifactAskPrompt`/`manageArtifact`/`exportArtifact`）。`workspaceId` 必须存在于 `workspaceRegistry`（`lib/index.js:48-52`），`artifactId` 只能命中已有成果；`manageArtifact` 的 `action` 只认 `cancel`/`rename`/`delete`/`retry`/`retry-export`（`lib/artifacts.js:340-359`）。**注意：参数 schema 只有 `z.string()`/`z.unknown()`，没有长度上限**（`lib/typert.host.js:14-27`），结果也是 `z.unknown()` | 补长度上限（如 `artifactId` ≤128、`focus` ≤500、`path` ≤4096），结果至少 `z.object()`；成本很低 |
| 说明 | `lib/artifacts.js:348-352`；`lib/client.js:27936-27951` | 删除是软删除（`{deletedAt:now()}`），不删磁盘文件；界面是两步确认：「从成果列表移除？」+「移除 / 保留」。模型侧没有删除工具 | 无需修改 |
| 说明 | `lib/client.js:21957-21960` | 唯一渲染模型文本的地方是 Markdown：`remarkPlugins: [remarkGfm], skipHtml: true, urlTransform: defaultUrlTransform` —— 跳过内联 HTML、并用默认 urlTransform 去掉 `javascript:` 等危险协议；全文件无 `dangerouslySetInnerHTML`（`innerHTML` 命中两处都在打包的 HTML 解析器内部，`client.js:3324`，不接收成果内容）。Office 预览复用 `@eduwork/dsh-artifact-services` 的空 sandbox iframe（`lib/client.js:27055`、`:27057`） | 无需修改 |
| 说明 | `lib/artifacts.js:71`、`:307`、`:308`；`lib/atomic-json.js:12` | 成果记录落在 `dshHomePath('plugins','dsh-knowledge-studio','artifacts.json')`，原子写且 `mode:0o600`（`{encoding:'utf8',mode:0o600,flag:'wx'}`），含正文与来源摘录（500 字/条）——属本机明文但仅本人可读；导出目录在同级 `exports/<artifactId>/…`（`lib/artifacts.js:308`） | 无需修改；如强调「不留明文摘录」需另做加密，非本期 |
| 说明 | `lib/ui-preferences.js:10`、`:26` | 唯一的状态文件写入是界面偏好：`dshHomePath('plugins','dsh-knowledge-studio','ui-preferences.json')`，`writeFile(temporary,…,{mode:0o600})` 后 `rename`；只接受 boolean（`:22`） | 无需修改 |
| 说明 | `lib/client.js:27903-27908`、`:27371`、`:27686` | 下载不是文件路径直出：`URL.createObjectURL(blob)` + `<a download>`，`file://` 路径不进入 DOM | 无需修改 |
| 低 | `lib/office-tools.js:20` | 生成 Office 文件时在工作区写中间件：`const output=\`.studio/office/${artifact.id}-${randomUUID().slice(0,8)}.${format}\``，**生成后不清理**。`.studio` 会被索引器忽略，但没有加入 `.gitignore`；工作区若是 git 仓库，用户 `git add -A` 会把 Studio 中间产物一起提交 | 用后删除，或在 Studio 首次写入时把 `.studio/` 追加进工作区 `.gitignore` |
| 低 | `lib/notifications.js:56-63` | 通知观察器每 3 s 轮询**所有**工作区的成果列表：`timer = setTimeout(poll, 3000)` → `for (const workspace of this.service.ctx.workspaceRegistry.list())` 逐个 `listArtifacts`。工作区多时是持续 IO；`handle.activity(running.slice(0, 200))` 只是截断显示 | 改成事件驱动（成果状态变化时 publish），或按当前会话所在工作区轮询 |
| 低 | `lib/export-recovery.js` / `lib/artifacts.js:404-405` | 「重试导出」被设计成不重新调用模型、也不绕开受管 Office 工具（`if(artifact.exportState?.provider==='office-tools')throw new Error('此导出使用受管 Office 工具…')`），逻辑正确；但它会用保存的正文直接起 LibreOffice 转换，**这条路径没有再次走工具审批**（只校验正文 hash 未变，`lib/artifacts.js:31-39`、`:402-407`） | 可接受（只写本机导出目录、不改工作区）；建议在文档里写明这条路径不受权限预设约束 |
| 待确认 | `lib/index.js:32`；装配 `{"skills": false}` | 本产品未启用本地检索工具、`startIndex` 无调用方，因此 `lib/ladybug.js:24-33` 的原生库在本包里**只为静态 import 而加载**（`store.js:4` 顶层 `import {Database,Connection} from './ladybug.js'`）。如果出包漏掉 `@ladybugdb/core-*`，整个插件会在 import 阶段抛错而不是索引不可用。本产品 `node_modules/@ladybugdb/core-darwin-arm64` 存在（含 `lbugjs.node`） | 出包后在开发包确认 Studio 面板能打开；若长期不用索引，考虑让 store 懒加载原生库 |

看过的文件：`lib/index.js`、`lib/tools.js`、`lib/manager.js`、`lib/indexer.js`、`lib/store.js`、`lib/ladybug.js`、`lib/parser.js`、`lib/basic-evidence.js`、`lib/generation.js`、`lib/generation-policy.js`、`lib/artifacts.js`、`lib/artifact-lifecycle.js`、`lib/studio-content.js`、`lib/studio-export.js`、`lib/studio-instructions.js`、`lib/studio-slides.js`、`lib/studio-media.js`、`lib/office-spec.js`、`lib/office-tools.js`、`lib/mindmap.js`、`lib/notifications.js`、`lib/settings.js`、`lib/capabilities.js`、`lib/skills.js`、`lib/skill.js`、`lib/ui-preferences.js`、`lib/atomic-json.js`、`lib/task-journal.js`、`lib/pdf.js`、`lib/pdf-runtime.js`、`lib/tokenizer.js`、`lib/evidence-labels.js`、`lib/export-recovery.js`、`lib/video-poster.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`lib/media-providers.js`、`lib/media-timeline.js`、`lib/shared-services.js`、`lib/client.js`（关键区间：`21939-22000`、`27239-27260`、`27860-27970`、`30030-30110`）、`package.json`、`cordis.patch.yml`、`docs/ARCHITECTURE.md`，以及装配侧 `product/composition.json`、`product/assembly.json`、`@eduwork/dsh-artifact-services/lib/*`（被本包直接 import 的 office/preview/runtime/creation-guidance）。

## 界面一致性

Studio 是右侧栏的一整块自定义面板（`lib/client.js:30066-30088` 注册 `sidebar.right.pane.tab`，无官方侧栏时退化到 `details`/`shell.overlay`），**没有任何 `dsh-client-ui-primitives`**（`grep -c "dsh-client-ui-primitives" lib/client.js` 为 0），控件全是自绘 `button`/`select`/`input` + 内联样式与自写 CSS 块。它不是设置页，设置页规范不完全适用，但控件与字号/颜色的要求相同。**上游包，需 fork 或构建期补丁**（30 万行级打包产物，补丁只能做锚点替换）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:27239-27248` | 成果操作按钮 `btn = {border:"1px solid var(--dsw-alias-border-l2, #ddd7d0)", borderRadius:7, padding:"6px 9px", fontSize:12}`，自绘 | 用 `Button`；设置/面板内次要按钮用 `Button variant="secondary"` | 上游包，需 fork 或构建期补丁；至少统一到同一套按钮尺寸 |
| `lib/client.js:450-452` | 入口按钮自写 CSS `.ks-studio-entry{height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l3,#ded7cf);border-radius:8px;font-size:12px}` | 用 primitives 的 `Button`/`Icon` | 同上 |
| `lib/client.js:21945-21956` | 阅读层自写整套 Markdown CSS（h1 23px、h2 18px、h3 15px、正文行高 1.75、table 13px） | 字号/间距跟随 DSH 正文排版 | 与对话区正文对比一次，统一 h1/h2 与 12/13px 说明 |
| `lib/client.js:25988-25995` | 思维导图配色写死六色调色板 `#447d89`/`#70619b`/`#a36b38`/`#4b8061`/`#a25c78`/`#5272a0`，节点底色 `#ffffff`/`#f9fafb`（`lib/mindmap.js:85`） | 界面配色只用 `--dsw-alias-*` | 这是导出产物的配色（SVG/PNG），可不跟随主题；但面板内预览也应保持一致，深色下需实测 |
| `lib/client.js:27870`、`:27901`、`:27904`、`:27956` | 颜色基本已用 `--dsw-alias-*`，但兜底值为浅色（`#f7f3ed`、`#80766b`、`#a02932`） | 深色下兜底值也要成立 | 深色主题实测一次（当前无深色截图） |
| `lib/client.js:27910-27935`、`:27936-27951` | 重命名/移除确认是内联表单与内联确认条，出现时把下方内容顶下去 | 交互不应让其他控件移位 | 预留固定高度或改为 `Modal` |
| `lib/client.js:27939-27949` | 文案「从成果列表移除？」「移除 / 保留」——措辞清楚，说明这是软删除；但外面按钮叫「移除」，`manage("delete")` 语义是删除，两处叫法不同 | 与其它页面统一叫法 | 统一为「从列表移除（不删除文件）」 |
| `lib/client.js:30066-30088` | 有官方侧栏时才注册 `sidebar.right.pane.tab`，否则退回 `details`/`shell.overlay` 两套入口 | 同一功能只应有一个入口 | 出包后确认本校 DSH 版本走的是哪条分支、是否出现重复入口（待确认，未运行） |

未截图（未运行应用）。

## 本校简化

- 可预填（已随包，用户无需配置）：本插件没有用户可填配置——`skills: false` 关掉了随包技能，`indexedRetrievalTools` 未开，设置命名空间只有 `maxTextFileBytes`/`maxPdfFileBytes`/`maxFiles` 三个内部限额（`lib/settings.js:5-15`），没有设置页；Office/语音/视频/转写能力全部来自 `@eduwork/dsh-artifact-services` 的本校固定运行时（见其报告）。
- 可从登录信息获得：没有直接映射。生成所用模型跟随当前会话（本校为学校网关与默认模型，`lib/generation.js:8-15`），不涉及姓名/学工号；若以后要在导出文件页脚写「某某人生成」，可用 ID Token 的 `name`（需另做）。
- 用户剩余步骤：无配置。用户只会看到：右栏 Studio → 选能力 → 填主题/范围 → 生成；以及生成期间的权限确认（Office 写文件在工作区写模式下直通，执行代码/越权时弹确认）。
- 建议随包调整（不需改上游逻辑）：① 明确 `.studio/office/` 中间件的去向（清理或加忽略）；② 若本校不需要「本地知识索引」，可考虑让 `store` 懒加载原生库，减少出包对 `@ladybugdb/core-*` 的硬依赖。

## 结论

**修改后内置**：安全面干净（只经 `ctx.fs` 读工作区且跳过符号链接、索引与成果记录都写在 DSH 主目录并 0600、Cypher 全参数化、资料只发给当前会话模型、HTML/SVG 全转义 + 自带 CSP、PDF/PNG 用断网 Chromium、Office 导出复用受管工具、删除为软删除且有确认），未发现高/中风险；上线前要处理的是低项与界面：`.studio/office` 残留不清理、RPC 参数缺长度上限、通知 3 s 轮询全工作区、右侧栏单一入口确认，以及整套自绘控件/字号需上游 fork 或构建期补丁。
