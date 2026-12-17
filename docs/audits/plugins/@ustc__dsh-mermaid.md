# @ustc/dsh-mermaid 0.5.0

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读对象：产品目录 `product/d/node_modules/@ustc/dsh-mermaid/`（`lib/index.js`、`lib/client.js`、`lib/types/client/dom.js`、`lib/types/client/styles.js`、`lib/types/protocol.js`、`lib/invariant.js`、`cordis.patch.yml`、`locale/`、`package.json`、`node_modules/mermaid/`）。
引用格式：`lib/index.js`（141 行）与 `lib/client.js`（1028 行）都未压缩，直接引用产品行号；`lib/types/client/*.js` 是随包的未打包源码，可读性更好，涉及处一并给出。注意 `lib/types/client/dom.js` 与运行时产物 `lib/client.js` **不完全同源**（`dom.js:59-73` 的 `applyTheme` 少了 `client.js:107` 的 `layout: "dagre"`），审计以 `lib/client.js` 为准。
配置取自发行清单：`TokenWorks/edition/distribution.json:113-131`（同时也是产品 `composition.json:321-329`）——`theme: auto`、`maxTextSize: 50000`、`maxEdges: 2000`、`securityLevel: strict`。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | lib/client.js:287-291（同 `lib/types/client/dom.js:274-276`） | 渲染完把 SVG 直接塞进 DOM：`const { svg } = await withTimeout(mermaid.render(...))` → `host.innerHTML = svg`。**输入是模型输出的 mermaid 代码围栏**，所以这条 `innerHTML` 的消毒责任全在 mermaid 一侧。已核实三层防护：①`securityLevel` 由本插件在每次渲染前写死 `strict`（`lib/client.js:99-108`，`lib/types/client/dom.js:59-73`）；②宿主端配置校验**只接受 strict**，其他值直接抛错拒绝加载（`lib/index.js:48`）；③mermaid 的 `secure` 列表含 `secure/securityLevel/startOnLoad/maxTextSize/suppressErrorRendering/maxEdges`（随包 `node_modules/mermaid/dist/mermaid.min.js` 中 `secure:["secure","securityLevel","startOnLoad","maxTextSize","suppressErrorRendering","maxEdges"]`），所以图里的 `%%{init: {"securityLevel":"loose"}}%%` 或 frontmatter 改不了安全等级；包里也确实带了 `DOMPurify.sanitize`。结论：**当前没有可利用的注入链**，但这是「单点依赖上游消毒」的写法。 | 加一层纵深防御：`host.innerHTML` 之前用 DOMPurify 再 sanitize 一次（配置 `USE_PROFILES.svg`、禁用 `<a>`/`on*`），或改成 `DOMParser.parseFromString(svg,'image/svg+xml')` 后只导入 `svg` 根节点的白名单子树。另外建议实机试一个带 `click A "https://…"` 的图，确认 strict 下链接不可点（**待确认**，未运行应用）。 |
| 未发现 | lib/client.js:956-975、:981-985 | 网络出口只有两个同源地址，都是常量：`fetch(CONFIG_ROUTE, { cache:'no-store' })`（`/mermaid-dist/config.json`，:983）与 `<script src="/mermaid-dist/mermaid.min.js">`（:963-964）。没有 CDN、没有第三方域名、没有 WebSocket，加载失败回落默认配置（:983 的 `.catch(() => DEFAULT_CONFIG)`）。 | 无。 |
| 低 | lib/index.js:123 | 宿主路由对 `req.url` 直接 `decodeURIComponent(new URL(...).pathname)`，**没有 try/catch**：请求 `/%E0%A4%A` 这类畸形百分号编码会抛 `URIError`（同步抛在 handler 里，交给 webServer 处理，行为取决于宿主，可能 500 或未处理拒绝）。对照同仓 `tokenworks-guide/lib/serve.js:22` 就包了 `try { … } catch { return null }`。路径穿越本身已挡住：`resolve(normalize(join(distRoot, pathname)))` 必须落在 `distRoot` 下（:89-94），且文件名白名单只放行 `/mermaid.min.js` 与 `/mermaid.min.js.map`（:95-99）。 | 包一层 `try/catch` 返回 400；白名单可以再收紧为「只允许这两个精确路径」。 |
| 说明 | lib/client.js:956-961 | `loadMermaid` 先看全局：`const existing = window.mermaid; if (existing !== void 0) { resolveLoad(existing); return }`。页面里若有别的脚本（含浏览器扩展注入）先定义了 `window.mermaid`，本插件会直接用它渲染，等于信任了一个非本插件提供的渲染器。 | 记录自己加载的引用（例如只在 `script.onload` 后使用），或校验 `window.mermaid` 的版本/来源标记后再用。 |
| 说明 | lib/index.js:17-22、44-54；distribution.json:113-121 | 限额确实生效：`maxTextSize`/`maxEdges` 在宿主端校验为正数（:44-47，非法直接抛错），在客户端每次 `initialize` 时下发（`lib/client.js:104-105`），并且是 mermaid 的 `secure` 键、图内 directive 改不了；单次渲染另有 15 秒上限（`lib/client.js:127`、`:287` `withTimeout(..., RENDER_TIMEOUT_MS)`）。但**数值是放宽的**：`maxEdges: 2000` 相对 mermaid 默认的 500 抬高 4 倍（`cordis.patch.yml:9-10` 注释也写明「raised from the stock 500 for real graphs」），大图在弱机上会长时间占用主线程（渲染本身是同步 CPU 工作，只是被切成一次一个）。 | 保留 2000 可以，但建议在弱机（校内老笔记本）上压一个接近上限的图确认不卡死（**待确认**）；或把 `maxEdges` 降到 1000 并允许用户自己在 `cordis.patch.yml` 抬高。 |
| 说明 | lib/client.js:398-419 | 「发送给 AI 修复」不是只填输入框：它通过 `textarea[data-phase]` 找到对话输入框，用 React 原生 setter 写入报告，再**合成一个 Enter 键事件直接发送**（:406-415）。报告内容 = 错误信息 + 完整图表源码（:350-363）。图表源码本来就在会话里，**没有扩大数据边界**；但这一步没有「先看一眼再发」的机会，且依赖 DSH 输入框的内部选择器与「Enter 即发送」行为。 | 改成只把报告写进输入框、由用户按发送；同时把 `textarea[data-phase]` 这种内部选择器集中成一处并加注释（DSH 升级时必查）。 |
| 未发现 | lib/index.js:88-111、113-115 | 宿主端唯一的文件读取是 `readFile(target)`，`target` 限定在 `require.resolve('mermaid/dist/mermaid.min.js')` 的目录内且文件名白名单；无 `fs` 写、无 `child_process`、无 `process.env`、无凭据、无 `eval`/`new Function`、无自动更新。 | 无。 |
| 未发现 | lib/client.js 全文 | 无 `localStorage`/`sessionStorage`/`indexedDB`、无 `document.cookie`；除写 SVG 的那一处 `innerHTML` 外，其余 DOM 文本全部走 `textContent`（如错误摘要 `lib/client.js:438`、`lib/types/client/dom.js:441`）；错误详情的完整文本放在 `title` 属性（`lib/client.js:437`）。`window.mermaid` 是本插件唯一写入的全局。 | 无。 |
| 说明 | lib/client.js:990-1026 | 生命周期有个小竞态：`apply` 里 `loadConfig().then(...)` 才创建两个 `MutationObserver`，而清理只包在 `ctx.effect(() => () => { observer.disconnect(); … })` 里面（:1020-1024）。若插件在 config 请求返回前被卸载，`.then` 仍会执行并在 `document.body` 上挂 observer，且永不清理。 | 在 `.then` 开头判一次是否已卸载（或把整个挂载放进 `ctx.effect`，让 disposer 覆盖异步阶段）。 |
| 说明 | package.json:54；distribution.json:123-131；`node_modules/mermaid/package.json` | 随包的 mermaid 是 **12.2.0**（发行清单 `vendorPackages` 里锁了 integrity 与文件白名单 `package.json`/`LICENSE`/`dist/mermaid.min.js`，属有意 vendor），但插件 `package.json` 仍声明 `"mermaid": "^11.16.0"`——声明与随包跨了一个大版本。若哪天有人在本仓 `npm install` 再打包，会装到 11.x，与现在随包的 12.x 行为不同（API/消毒实现都可能变）。 | 把依赖声明改为 `^12.2.0`（或直接写「vendored，见 distribution.json」并从 dependencies 移除），并在 README/NOTICE 记录 vendor 版本与升级复查点。 |

看过的文件：产品 `lib/index.js`、`lib/client.js`、`lib/types/client/dom.js`、`lib/types/client/styles.js`、`lib/types/client/index.js`、`lib/types/protocol.js`、`lib/types/invariant.js`、`lib/invariant.js`、`cordis.patch.yml`、`locale/zh.json`、`locale/en.json`、`package.json`、`README.md`、`node_modules/mermaid/package.json`、`node_modules/mermaid/dist/mermaid.min.js`（仅查 `secure` 列表与 DOMPurify 存在性）；源码目录 `TokenWorks/edition/plugins/dsh-mermaid/`（`lib/` 与产品一致，无 `src/`）；`TokenWorks/edition/distribution.json:113-131`。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| lib/client.js:240、244、438、443、449、451、488-489 | 界面文案**全部写死中文**，没有接 `ctx.locale`：`"mermaid 渲染中"`、`"渲染中…"`、`` `渲染失败：${summary}` ``、`"复制报错"`、`"发送给 AI 修复"`、`"已发送"/"已复制"`、`"放大"`、`"放大 mermaid 图"`。包里的 `locale/zh.json`、`locale/en.json` 只有插件清单用的 `meta`（不在客户端读取）。英文界面下这些按钮仍是中文。 | 中英双语、跟随界面语言。 | 把可见文案收进 `locale/` 并 `ctx.locale.bind(...)`（上游 README 是双语维护的，包内已有 en.json 可扩）。 |
| locale/zh.json:3（英文 `locale/en.json:3` 同样） | 描述写「可放大查看和**导出**」，实现只有放大浮层（`openOverlay`，`lib/client.js:531-` 起），全文件没有下载/导出/转图片的代码（全文件搜 下载 / 导出 / download / toBlob / toDataURL，均无命中）。 | 文案与功能一致，不夸大。 | 删掉「和导出」，或真的补一个「下载 SVG/PNG」。 |
| lib/client.js:490 | 放大按钮用字符 `"⛶"` 当图标（`button.textContent = "⛶"`），现行字体下可能显示成豆腐块或大小不一。 | 图标用 primitives 的 `Icon*`。 | 换 `IconFullscreenOutlineRegular`（primitives 已导出）或 `IconBrowseOutlineRegular`。 |
| lib/types/client/styles.js:94、116、190-191 | 容器样式大多走 alias（`--dsw-alias-label-primary/secondary`、`-interactive-bg-hover`、`-bg-layer-1`、`-markdown-code-block`、`-state-error-primary`，带 rgba 回退），但遮罩 `rgba(0,0,0,.6)`（:94）、浮层阴影 `rgba(0,0,0,.45)`（:116）、错误条底色 `rgba(236,19,19,.06)`（:190）是写死的。 | 只用 `--dsw-alias-*`。 | 遮罩/阴影可保留；错误条底色改成 `--dsw-alias-state-error-tertiary` 一类的别名。 |
| lib/client.js:99-108（`applyTheme`） | 图表本身用 mermaid 内置主题：`auto` → `dark`/`default`（:92-97），不跟词元工坊的 `--dsw-alias-*`，也不跟皮肤（科大蓝/眼镜湖青/樱花粉）。容器是 alias 色，图内容是 mermaid 自己的调色板，深浅切换跟得上（`data-ds-dark-theme` 变化会重渲染视口内的图，:1006-1016），但**与皮肤强调色不协调**。 | 只有 `--dsw-alias-*`；深浅都要看。 | 用 `themeVariables` 把 `primaryColor/primaryTextColor/lineColor/background` 映射到 `getComputedStyle(document.body).getPropertyValue('--dsw-alias-…')`，或至少在 README 说明「图表配色固定跟随亮/暗，不跟皮肤」。 |
| 无（无设置页） | 本插件不注册任何设置分区/槽位，配置只来自 `cordis.patch.yml` + 发行清单；`locale` 的 `meta` 用于插件清单展示。未截图（未运行应用）。 | — | 无。 |

## 本校简化

- 可预填：全部配置项已写死，用户无需也不应该配置——`theme: auto`、`maxTextSize: 50000`、`maxEdges: 2000`、`securityLevel: strict`（`edition/distribution.json:117-122`、产品 `composition.json:321-329`）；`securityLevel` 即使被改成别的值也会在加载时抛错（`lib/index.js:48`），等于强制项。mermaid 本体随包 vendor（12.2.0，带 integrity），离线可用。
- 可从登录信息获得：无——图表渲染与账号无关。
- 用户剩余步骤：没有。在消息里写一个 `mermaid` 代码围栏即可自动渲染，进入视口才渲染，放大按钮打开全屏浮层（滚轮缩放、拖动平移、Esc 关闭）。
- 可选的本校化改进：图表配色映射到皮肤强调色（见界面表最后一条）；如果觉得 2000 边太多，可在 `distribution.json` 里下调（改一处即全量生效）。

## 结论

修改后内置：安全面未发现可利用问题（`securityLevel` 强制 strict 且 `secure` 键挡住 directive，SVG 消毒交给 mermaid 内置 DOMPurify，渲染有 15s 超时与文本/边数限额，无外部网络、无凭据、无文件写入）；要改的是三处——宿主路由 `decodeURIComponent` 补 try/catch、`package.json` 的 mermaid 版本声明与随包 12.2.0 对齐、界面文案接 locale 并把「导出」从描述里去掉（外加 `host.innerHTML` 前加一层 DOMPurify 作为纵深防御）。
