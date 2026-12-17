# @ustc/tokenworks-bootstrap 0.0.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读对象：产品目录 `product/d/node_modules/@ustc/tokenworks-bootstrap/lib/` 全部 10 个文件（`index.js`、`client.js`、`refresher.js`、`bootstrap-config.js`、`provider-config.js`、`gateway-route.js`、`campus-network.js`、`error-report.js`、`model-preferences.js`、`model-store.js`）与 `package.json`、`locale/`。
引用格式：本插件没有 `src/`，`lib/` 就是手写源码（`lib/client.js:6` 注释「手写成 DSH 客户端模块格式（window.__ModuleLoader__），无需构建步骤」），源码目录与产品目录 `lib/` 已 `diff -rq` 核对为逐字节相同，故 `lib/<文件>:<行>` 在产品文件中可直接核对。行号均指 `TokenWorks/edition/plugins/tokenworks-bootstrap/lib/<文件>`。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | lib/index.js:181-203、lib/client.js:22-25 | 网络地址全部是写死的校内地址：bootstrap/usage/quotaReset/report 走 `id.ustc.edu.cn`（schema 默认值），校园网检测 `https://id.ustc.edu.cn/doc/claude/netcheck`（client.js:24 与 index.js:196 两处各写一份），平台入口 `https://llm.ustc.edu.cn`（client.js:22）。地址不来自模型或用户输入；`apply()` 对 bootstrapUrl/usageUrl/quotaResetUrl/reportUrl 逐个校验 HTTPS（index.js:41-55）。 | 无。建议把 client.js:24 与 index.js:196 的重复常量收敛到一处，避免改地址时漏改。 |
| 说明 | lib/index.js:196-203 与 `edition/distribution.json` 的 bootstrap 条目 | 四个校内服务地址只写在代码默认值里，发行清单 `config` 未列出（只有 `bootstrapUrl`、`bootstrapOidc.issuer`）。改这些地址要在代码里改并发版，且与 `bootstrapUrl` 分散在两处。 | 把 `campusCheckUrl`/`reportUrl`/`usageUrl`/`quotaResetUrl` 显式写进发行清单 `config`，与 `bootstrapUrl` 并列，便于核对。 |
| 说明 | lib/index.js:265-273 | 错误上报在带令牌请求失败时回退为匿名 POST：`catch { return await fetch(options.reportUrl, { ...request(), body }) }`。同一批事件若服务端已收到但客户端判定失败，会被匿名再发一次（重复计数）；未登录状态也照样上报。 | 已知接受项（见 `docs/audits/SECURITY-AUDIT-2026-10-21.md` L2）。若要收敛，只在 `error?.code === 'oidc_login_required'` 时才匿名发送，其它失败按「留到下次」处理。 |
| 低 | lib/error-report.js:216、245；lib/index.js:198 | 错误上报默认开启（`fresh({ installId: randomUUID(), enabled: true })`），首次开启回补 7 天内的崩溃与更新记录（error-report.js:23）；上报正文只有事件类型、原因码、次数、时间、版本、系统/架构与随机 `installId`（error-report.js:325），不含对话、路径、用户名。 | 保持「设置 → 通用 → 错误上报」可关闭；安装后首次启动可加一句告知。 |
| 低 | lib/index.js:163-173 | `defaultModelStore.save()` 直接 `writeFileSync(file, …)`，未给 `mode`（同样写本机文件的 `lib/model-store.js:19` 与 `lib/error-report.js:230` 都用 `mode: 0o600` + `wx` + rename）。内容只有上一次下发的默认模型名，不敏感。 | 统一为 `mode: 0o600` + 临时文件 rename，与该插件其它本机状态文件一致。 |
| 说明 | lib/index.js:261-267；lib/error-report.js:256-275 | 只读本机已有记录：`DSH_HOME` 旁的 `logs/` 里 `desktop-host.log`（从末尾增量读，单次上限 1 MB）、崩溃报告文件名（只读前 2 KB 取退出说明）、`state/updates` 下的 `update-trace.jsonl`。路径由环境变量与数据目录推导，不接受模型或用户输入；无 `../` 拼接用户值。 | 无。提醒：`DSH_DESKTOP_DIAGNOSTIC_FILE` 被改写只影响本地读取位置。 |
| 未发现 | — | 凭据：网关 Key 只在内存（index.js:103、116），不进入 provider 配置（provider-config.js:2、54 的 `apiKeyEnv` 是占位引用）、不进入界面快照（index.js:89-90 只含 provider/ready/issue/banner/models），日志只记状态、HTTP 状态码与错误码（refresher.js:9、189-190、201）；OIDC 令牌由 dsh-oidc 持有，本插件只调 `authorizedFetch`（index.js:226、234-242），拿不到令牌。`bootstrap-config.js` 的报错只含键名不含取值（bootstrap-config.js:2）。 | 无。 |
| 未发现 | lib/gateway-route.js:38-42 | 动态代码：运行时 `import()` 只有 3 个写死的包名；无 `eval`/`new Function`/远程下载/自动更新/`npm install`；`isolatedPiAiAuth()`（gateway-route.js:11-30）把 pi-ai 凭据存储换成内存 Map、`env()`/`fileExists()` 恒空/假，避免读外部凭据文件。 | 无。 |
| 低 | lib/client.js:504 | 注入全局 CSS（`style.textContent = UI_CSS`），用 DSH 内部 DOM 与类名选择器隐藏元素：`[class*="_footerActions"]`、`[data-slot="sidebar.footer.action"]`、`div:has(> section[role="dialog"][aria-modal="true"])[style*="blur"]`、`a[href^="https://github.com/ECNU/EduWork"]`。DSH 升级后可能误隐藏或失效，属依赖未公开 DOM。 | 按 THIRD_PARTY_PLUGINS.md 第 2 节要求登记「依赖 DSH 内部 DOM」，每次升级 DSH 复查这 5 条选择器。 |
| 说明 | lib/client.js:508-555 | 右侧文件栏右键「复制路径」：只读上游行上的 `data-files-path`（绝对路径）写入剪贴板，用 `createElement` + `textContent`（client.js:519-533），不拼 HTML。 | 无。 |
| 说明 | lib/client.js:444-449 | 浏览器存储只有 `localStorage['tokenworks.orgBanner.dismissed']`（公告文字+链接构成的指纹），无凭据、无会话内容。 | 无。 |
| 未发现 | lib/client.js:201、399、417、423、461 | 外链全部 `target="_blank" rel="noopener noreferrer"`；无 `innerHTML`/`dangerouslySetInnerHTML`；公告与提示文字都按文本节点渲染（client.js:462）。 | 无。 |
| 说明 | lib/gateway-route.js:60-62、83-96；lib/bootstrap-config.js:168 | 数据边界：模型请求只发往 bootstrap 下发的学校网关（HTTPS 强校验，bootstrap-config.js:37-44）；`organizationInstructions` 读取但当前未注入提示词；本插件的写操作只有用户点开关触发的本机文件写入（错误上报开关、本机上下文上限），无发信/删除/发布。 | 若将来把 `organizationInstructions` 注入系统提示词，需重新审计。 |
| 未发现 | lib/index.js:245-255 | 注册范围：只 `ctx.provide('tokenworksBootstrap')`、监听 `oidc/accounts-changed`、注册两个 effect；没有命令、工具、子代理、钩子，没有 `child_process`/`spawn`/`exec`；界面侧只注册 `shell.overlay`、`settings.launcher`、`shell.bottom`、`settings.general.item` 与若干 brand 槽位（client.js:566-598）。 | 无。 |

看过的文件：`lib/index.js`、`lib/client.js`、`lib/refresher.js`、`lib/bootstrap-config.js`、`lib/provider-config.js`、`lib/gateway-route.js`、`lib/campus-network.js`、`lib/error-report.js`、`lib/model-preferences.js`、`lib/model-store.js`、`package.json`、`locale/zh.json`、`locale/en.json`、`edition/distribution.json`（bootstrap 条目）。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| lib/client.js:7-16、190-197、380-401、467-471、497-498 | 客户端模块手写、只 `require('react')`，没有引用 `@deepseek-ai/dsh-client-ui-primitives`：登录按钮、账户菜单项、公告关闭按钮（`'×'`）全部自绘；错误上报开关是原生 `<input type="checkbox" role="switch">`（497-498）。 | 控件一律用 primitives 的 Button/Switch/Menu/Tooltip，不自己画按钮、开关。 | 该模块 factory 里有 `require`（client.js:9），可直接 `require('@deepseek-ai/dsh-client-ui-primitives')`；是否被 loader 解析**待确认**（`tokenworks-mail-defaults` 已用同一包名，可作先例）。若不可行，改为 `src/client.ts` + esbuild，核心 `EduWork/scripts/prepare-pinned-dsh-product.mjs:68` 已把该包列入 `external`。 |
| lib/client.js:26、195、453 | 写死颜色：`const BLUE = '#034ea1'`（登录按钮底色 195、开关 `accentColor` 498）、提示横条 `color: '#fff'`（195、453）。皮肤换到「眼镜湖青/樱花粉」后登录按钮仍是科大蓝，因为签名配置的品牌段没有 `primaryColor`（`content/configuration.json:7-15`），实际总落到 `BLUE`。 | 只用 `--dsw-alias-*`（如 `brand-primary`、`label-primary-foreground`）。 | 按钮底色改成皮肤已覆盖的变量 `--dsw-alias-brand-primary-new-colorprimary-new-color`（`lib/skins.js:16`）；`#fff` 改 `--dsw-alias-label-primary-foreground`。 |
| lib/client.js:310、453 | `var(--dsw-alias-state-warning-primary, #d98a00)` 与 `var(--dsw-alias-state-warning-primary, #b45309)`：DSH 主题里**没有**这个变量（实际定义是 `--dsw-alias-state-warn-primary`，见 `@deepseek-ai/dsh-client-ui-theme/lib/client.js` 的 alias 段），因此两个主题下始终显示兜底的琥珀色，不随深浅色调整。 | 只用存在的 `--dsw-alias-*` 变量，深浅色都要检查。 | 改为 `var(--dsw-alias-state-warn-primary)`；提示横条底色用 `state-warn-tertiary`、文字用 `state-warn-label`。 |
| lib/client.js:393、524 | `boxShadow: '0 12px 32px rgba(0, 0, 0, .14)'`、`'0 6px 24px rgba(0,0,0,.16)'`：深色外观下阴影过重。 | 颜色只用变量。 | 用 DSH 菜单浮层的现成样式（MenuSurface）或主题里的阴影变量。 |
| lib/client.js:491-498 | 「设置 → 通用」错误上报行符合规范：`padding:'16px 0'`、`borderBottom:'.5px solid var(--dsw-alias-border-l2)'`、标题 `14px/20px`、说明 `12px/18px` 用 `label-secondary`；开关即存、失败回滚（486-490）。 | 设置行 16px、标题 14/20、说明 12/18；开关切换即保存。 | 无需改样式；仅把开关换成 primitives 的 `Switch`。 |
| lib/client.js:491、496 | 保存失败时在说明下方新增一行错误文字（`role="alert"`），整行随之变高；行是 `alignItems:'center'`，右侧开关会垂直移位。 | 状态文字要预留位置，勾选/展开不能让其它的控件移位。 | 错误行固定占位（例如容器 `minHeight` 或错误放右侧固定高度区）。 |
| lib/client.js:492 | 该行始终画底部 `.5px` 线，未判断是否为最后一行。 | 最后一行不画线。 | 按实际顺序判断：若「错误上报」排在「通用」末尾（当前 `order: 90`，client.js:567），去掉下边线。**待确认**「通用」页其它行的顺序。 |
| lib/client.js:29-70、206 | 文案中英双语内联（`TEXT.zh/en`），跟随 `<html lang>`（client.js:28、73-80），登录页、账户菜单、公告、错误上报、issue 提示都有两套；未发现只有英文的地方，也没用内部字段名。 | 中英双语、跟随界面语言、用师生熟悉的说法。 | 无。 |
| lib/client.js:165-202 | 登录页是整页自绘版式（`h1` 30px、卡片 24px 圆角、整页固定遮罩），规范只覆盖设置页。 | — | 说明项：登录页版式建议单独约定，不与设置页规范混用；不必按 14/20 设置行规范改。 |
| `edition/distribution.json`（bootstrap 条目 `displayName`）经 lib/provider-config.js:52-53 用作机构路由显示名 | 显示为「中国科大 · 词元计划」。按 `TokenWorks/AGENTS.md` §8，说模型/额度时叫「大模型公共服务平台」，「词元计划」是整体品牌名。 | 叫法一致，不出现品牌混用。 | 改为「中国科大 · 大模型公共服务平台」（或「大模型公共服务平台」），并同步 README/发布说明。 |

界面部分未截图（未运行应用）。

## 本校简化

- 可预填：`bootstrapUrl`、`bootstrapOidc.issuer`、`profileId=ustc`、`routeId=ustc-llm`、`displayName`、6 个模型的说明文字（`modelCatalog`）已写进 `edition/distribution.json`；`campusCheckUrl`、`reportUrl`、`usageUrl`、`quotaResetUrl` 由代码默认值兜底（lib/index.js:196-203）。`OIDC clientId` 属部署数据，经签名配置下发（`content/configuration.json:18` 为占位符），不进发行清单——这与 `lib/index.js:44-45` 的注释一致。用户不需要填任何服务器地址或 Key。
- 可从登录信息获得：姓名（`accounts.status().userName`，client.js:362 → 账户入口第一行与 `data-tokenworks-account`，client.js:388-409）；机构名与品牌（签名配置 `organizations[].brand`，client.js:133、200）；邮箱/学工号本插件不读，学工号由服务端从登录令牌取（`tokenworks-usage/lib/quota-reset-service.js:1-3`）。
- 用户剩余步骤：① 点「登录中国科大统一身份认证」，在系统浏览器完成校内登录（client.js:134-160）；② 首次登录等平台自动开通，通栏提示「正在开通…」，超过 30 分钟升级为「开通超时」（client.js:43、256-259）；③ 若提示 API Key 停用或未注册，到 `llm.ustc.edu.cn` 用同一账号登录一次（client.js:43-44、242）。不需要配置任何参数。

## 结论

修改后内置：安全面未发现高危项（Key 只在内存、地址写死且强校验 HTTPS、无子进程/动态代码、外链 rel 齐全），但界面控件应改用 primitives，`#034ea1`/`#fff` 与失效的 `--dsw-alias-state-warning-primary` 需换成真实变量。
