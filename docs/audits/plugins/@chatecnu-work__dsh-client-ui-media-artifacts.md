# @chatecnu-work/dsh-client-ui-media-artifacts 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-client-ui-media-artifacts/`。装配位置：`composition.json:100-104`，`{"id": "eduwork-media-ui", "name": "@chatecnu-work/dsh-client-ui-media-artifacts", "config": {}}`；Host 侧 `lib/index.js` 只有空 `apply`。

行号说明与**重要差异**：产品客户端 `lib/client.js`（465 KB，压缩为 1 行）无法逐行引用；包内同时随发了未压缩的 `src/client/*.js`，本报告优先引 `src/`。核对发现：**产品 `lib/client.js` 的行为等价于当前 `src/client/native.js`**（尾部只有 `installDocumentPreviewLayout`、侧栏音视频 `ArtifactTab`；产物中 `sandbox`、`MediaArtifactCard`、`生成的文件` 出现 0 次），而随包 `src/client/index.js` 与源码仓 `EduWork/dsh-plugins/client-ui-media-artifacts/lib/client.js`（226 KB）是新版，含媒体卡片、会话内 HTML/Office 预览与工作区文件导入。**产品实际运行的是旧版**；新版代码已随包但未进入客户端产物（**待确认**装配所用核心提交，构建目录与当前源码仓不是同一版本）。下文安全表区分「产品实际」与「随包源码（下一版）」；新版问题不应算到当前用户头上，但发版前必须修。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:1-5`；产品 `lib/client.js:1` | Host 侧不注册服务，产品旧版只挂 `sidebar.right.pane.tab`，新版才挂 `conversation.input.add`，不注册模型工具、命令、子代理，无网络请求、无 `fetch`、无浏览器存储（产品产物检索 `localStorage`/`sessionStorage` 均为 0） | 无需修改 |
| 说明 | 产品 `src/client/native.js:12-22`（产品 bundle 的 `apply` 即此逻辑） | 产品实际只做两件事：注入文档预览的 `scrollbar-gutter` 样式，以及为官方文档预览不支持的音视频注册侧栏标签；预览数据只经 `remote.artifactPreview.read/reveal` | 无需修改 |
| 说明 | 产品 `src/client/sidebar-preview.js:40-81` | 只有 `preview.encoding === 'url'` 且 MIME 是 `audio/`/`video/` 才播放，其它一律提示；URL 是 Host 签发的同源一次性 ticket（`artifact-preview-native/lib/index.js:46-57`），不是任意远程地址；下载链接为同源 `downloadUrl`，无 `target="_blank"` 因而无需 `rel` | 无需修改 |
| 说明 | 产品 `lib/client.js:1`（无对应源码行） | 无 `innerHTML`、无 `dangerouslySetInnerHTML`；所有节点用 `React.createElement` 构建；`title`/路径按文本渲染，不会被当 HTML | 无需修改 |
| 中（发布完整性，待确认） | 产品 `lib/client.js:1` vs `src/client/index.js:1-147`、`src/client/deliverables.js:1-372` | **产品产物与随包源码/README 不一致**：产品里没有媒体卡片（`MediaArtifactCard`）、会话内 HTML/Office 预览、`conversation.input.add` 文件导入；`package.json` 的 `diffScope`（会话内媒体卡片、工作区文件导入、sandbox HTML/PDF/Office 渲染）在当前用户可见界面里不生效。审计、发布说明与“替换 `dsh-client-ui-deliverables`”的声明都建立在旧产物上 | 发版前重建客户端产物（`node build-client.mjs`）并在真实应用复测；确认装配使用的核心提交，把 `lib/client.js` 纳入产物校验（与源码仓构建比对哈希） |
| 说明 | `src/client/deliverables.js:100-104`、`:143` | 新版 HTML 预览：`iframe srcDoc` + `sandbox=""`（禁脚本、表单、同源）+ 注入 `default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:` + `referrerPolicy="no-referrer"`。脚本被 sandbox 与 CSP 双重阻断 | 无需修改 |
| 说明 | `src/client/deliverables.js:133-144` | 新版图片只用 `data:<服务端白名单 MIME>;base64,<data>`；音频/视频/PDF 用 Host ticket URL；卡片路径来自工具结果 `meta.relativePath`（`src/client/index.js:33-40`），只用于展示和发起预览，服务端会按会话工作区再校验，越界只报错不读取 | 无需修改 |
| 说明 | 跨包 `@eduwork/dsh-artifact-services/lib/office-preview-client.js:70-76,120-140` | 新版 Office 预览在 Shadow DOM 内解析 HTML，先删除 `script/iframe/object/embed/link/base/meta refresh`，再注入 `default-src 'none'; script-src 'none'; img-src data:; …; frame-src 'none'; base-uri 'none'`，最后放进 `sandbox=""` 的 iframe | 升级共享服务时复核这段清理逻辑 |
| 低 | `src/client/deliverables.js:102` | CSP 用字符串替换第一个 `<head>` 注入：若 `<head>` 先出现在 HTML 注释或脚本文本里，`<meta>` 会被插进注释而不生效。`sandbox=""` 仍是主防线，但纵深防御丢失 | 像 Office 客户端那样用 `DOMParser` 解析后 `head.prepend(policy)`，再序列化进 `srcdoc` |
| 低 | `src/client/deliverables.js:141` | Markdown 预览直接交给 `MarkdownText`。该控件允许绝对 `http(s)` 图片直出（`@deepseek-ai/dsh-client-ui-primitives/lib/index.js:12140-12142` 的文档说明），模型生成的本地 `.md` 里的远程图片会在打开预览时自动请求，泄露 IP、可被用作追踪 | 预览态禁用远程图片（`img-src` 白名单/传 `pathImages` 解析器），或在说明里提示 |
| 低 | `src/client/input-files.js:13`、`:168-180` | 桌面落盘授权通过全局 `window.__chatecnuNativeFileGrant` 回调接收；同页任何脚本都可覆盖/读取它，渲染层 XSS 可劫持用户刚选文件的一次 grant。grant 目录由桌面壳生成、服务端校验 32 位 hex 且一次性删除（`artifact-preview-native/lib/workspace-import.js:122-167`），影响面有限 | 改为一事一回调、不可枚举属性，或让原生桥用 `postMessage` 的 `event.source` 校验来源 |
| 说明 | `src/client/input-files.js:9-12,56-64`；`artifact-preview-native/lib/workspace-import.js:14-34,112-114` | 新版导入：客户端 20 个/单文件 64 MiB/合计 128 MiB，浏览器回退 4 MiB；服务端清洗文件名、`flag:'wx'` 不覆盖、`0600`、只写 `.chatecnu/attachments/`；二进制不写会话历史/模型消息（README） | 无需修改 |
| 说明 | `src/index.js:1-2`；`lib/index.js:1-5` | 无子进程、无动态代码、无凭据/环境变量访问；不写回主会话、不上传第三方 | 无需修改 |

看过的文件：`package.json`、`README.md`、`README_EN.md`、`NOTICE`、`UPSTREAM.md`、`lib/index.js`、`lib/client.js`（抽查关键字符串并解转义核对）、`src/index.js`、`src/client/index.js`、`src/client/deliverables.js`、`src/client/deliverable-utils.js`、`src/client/sidebar-preview.js`、`src/client/document-preview-layout.js`、`src/client/native.js`、`src/client/input-files.js`、`src/client/produced-file-tracker.js`、`src/client/paste-target.js`、`locale/zh.json`、`locale/en.json`；跨包核对 `@deepseek-ai/dsh-client-ui-primitives/lib/index.js`、`@eduwork/dsh-artifact-services/lib/office-preview-client.js`、`@chatecnu-work/dsh-artifact-preview-native/lib/index.js`。

## 界面一致性

产品实际只渲染侧栏音视频页：`定位 / 下载 / 刷新` 三个自绘按钮 + 播放器（`src/client/sidebar-preview.js:10,72-79`）。新版 `src/` 还含会话内媒体卡片、产物预览抽屉与右键菜单的代码（抽屉只在没有官方右侧栏时挂载，见 `src/client/deliverables.js:355-365`）。产品旧版与新版的界面问题如下：

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `src/client/sidebar-preview.js:10,72-79`；`src/client/deliverables.js:81-83,247-286`；`src/client/index.js:80-105` | 所有按钮都是 `h('button', …)` + 内联样式（`smallButton`、`closeButton`、`menuButton`、卡片按钮），没有用 primitives 的 `Button`；图标用了 primitives 的 `IconPlusOutline16`/`IconPaperclipOutline16`（`input-files.js:4-5`）但不含按钮 | 一律用 `@deepseek-ai/dsh-client-ui-primitives` 的 `Button`/`SegmentedControl`/`Modal` | 换成 primitives；预览抽屉用 `Modal`/官方 details 插槽承载焦点陷阱 |
| `src/client/deliverable-utils.js:15-37,120-126`；`src/client/deliverables.js:88,139-143,303`；`src/client/input-files.js:82,88-89,128` | 写死颜色：12 种文件类型 tone（`#3569b8`、`#287a4b`、`#7a58aa`…）、`#111` 视频底、`#fff` PDF/HTML 底、`rgba(0,0,0,.2)` 阴影、`#5963c7` 焦点回退 | 只用 `--dsw-alias-*`，深浅色都检查 | tone 改为 alias 或 `--dsw-static-*`；`#111`/`#fff` 改 `--dsw-alias-bg-*`；阴影与焦点用 alias |
| `src/client/index.js:1-147`（整份客户端） | **没有 `ctx.locale.register`**，所有文案（“生成的文件”“预览/打开/定位/下载”“松开即可添加到对话”等）都是中文硬编码；`locale/zh.json`、`locale/en.json` 只有插件清单的 `meta` | 文案中英双语，跟随界面语言 | 把可见文案抽成 zh/en 字典并注册；至少覆盖预览抽屉、卡片、文件导入 |
| `src/client/deliverables.js:263-270` | 预览抽屉的面包屑 12px、模式说明 10px；卡片文件名 12px、副标题 10px | 说明 12px/18px；设置行标题 14px/20px（本处是卡片/抽屉，不是设置行） | 关键说明统一到 12px；10px 只用于非关键元数据并确认可读性 |
| `src/client/deliverables.js:228-286` | 抽屉 `role="dialog" aria-label="预览 …"`，有 `Esc` 关闭，但没有焦点陷阱、打开时不聚焦 | 弹窗用 primitives `Modal`（焦点陷阱/Esc/滚动锁） | 换 `Modal` 或补焦点管理 |
| `src/client/deliverables.js:290-310` | 右键菜单 `role="menu"`，点击外部/Esc 关闭；鼠标事件而非键盘可达（行本身是按钮可 Enter 预览） | 键盘可达、菜单用 primitives | 补 `ArrowUp/Down` 与 `Enter` 激活，或换官方上下文菜单控件 |
| `src/client/input-files.js:85-129` | 文件拖放遮罩与“添加”菜单自绘，`+` 按钮 28×28，`role="status"` 提示中文 | 用 primitives 的菜单/按钮 | 替换为 primitives，保留拖放逻辑 |

未截图（未运行应用）。

## 本校简化

- 可预填：没有用户配置项。真正需要预填的是“随包给中文文案”这件事——当前整份客户端硬编码中文，等于把中文当默认；若后续要双语，必须补 locale。产品旧版只显示音视频预览，不需要配置。
- 可从登录信息获得：无。文件范围由当前会话工作区决定，不需要账号、服务器或密钥。
- 用户剩余步骤：产品当前只有“在侧栏预览音视频、定位、下载”可用；新版（重建后才生效）才有拖入/粘贴/选择文件到 `.chatecnu/attachments/`、会话内媒体卡片与 HTML/Office 预览。若确认要发新版，先完成上表的构建、primitives、颜色、locale 修复并复测。

## 结论

修改后内置：产品当前实际运行的旧版客户端安全面干净（无网络、无危险 HTML、无第三方 URL、下载走同源 ticket）；但产品客户端产物与随包源码/README 明显不一致，新版功能未生效，且新版存在自绘控件、写死颜色、中文硬编码、CSP 注入点与 Markdown 远程图片加载等需修项——必须先重建客户端产物并完成这些修改，再按产品实际产物复测。
