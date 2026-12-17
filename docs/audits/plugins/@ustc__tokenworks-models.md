# @ustc/tokenworks-models 0.0.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读对象：产品目录 `product/d/node_modules/@ustc/tokenworks-models/`（`lib/index.js`、`lib/client.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`package.json`、`locale/`）。
引用格式：客户端 `lib/client.js` 是 esbuild 压缩成 1 行的产物，行号不可用，故引用源码 `TokenWorks/edition/plugins/tokenworks-models/src/client.ts:<行>`；已在产品文件里逐段核对同一逻辑随包发布（`var(--dsw-alias-label-secondary, #888)`、`var(--dsw-alias-border-l2, #555)`、`whiteSpace:"pre-wrap"`、`setInterval(t,1e4)` 均命中）。宿主端 `lib/*.js` 未压缩，直接引用其行号。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 未发现 | lib/index.js:4-32 | 注册范围：一个 Typert 远程服务 `tokenworksModels`，暴露 `list`、`setContext`、`reportingStatus`、`setReporting` 四个方法（lib/index.js:33-36）；没有命令、工具、子代理、钩子，没有独立 HTTP 路由。 | 无。 |
| 未发现 | src/client.ts:2；lib/index.js:10-13 | 网络：客户端与宿主都没有 `fetch`/WebSocket；数据来自 `ctx.tokenworksBootstrap.snapshot()`（bootstrap 已登录令牌拉取的学校网关配置）。 | 无。 |
| 未发现 | 全部 lib/ 与 src/ | 文件系统与子进程：无 `fs`、无 `child_process`/`spawn`/`exec`；本机上下文上限的落盘在 bootstrap（`tokenworks-bootstrap/lib/model-store.js:16-23`，`mode 0o600` + `wx` + rename，外部改动会被拒绝覆盖）。 | 无。 |
| 未发现 | lib/index.js:10-13；src/client.ts:91-99 | 凭据：接口只返回模型元数据与本机值（`provider`/`ready`/`issue`/`banner`/`models`），不含网关地址、Key、登录令牌；对话框摘要素材也只取模型行（src/client.ts:96）。 | 无。 |
| 未发现 | 全部 lib/ 与 src/ | 动态代码：无 `eval`/`new Function`/远程下载/自动更新/`npm install`；`src/client.ts:2` 的 import 与 `lib/index.js:1` 的 import 都是本包静态描述符。 | 无。 |
| 说明 | lib/typert-schemas.js:4-21 | 参数校验：`setContext` 的 `modelID` 是 1–256 字符字符串、`value` 是 1024–10⁷ 的整数或 `null`（lib/typert-schemas.js:18），`setReporting` 的 `enabled` 是布尔（:20），返回结构 `.strict()`。宿主还会再校验一次范围与模型是否存在（bootstrap `lib/model-preferences.js:29-36`）。 | 无。 |
| 低 | src/client.ts:177 | `setInterval(refresh, 10_000)`：客户端每 10 秒调一次 `list()`，无退避、无失败区别；宿主 `list()` 还会顺带触发 `nudge()`（lib/index.js:11），虽然 bootstrap 把重取限制在 60 秒一次（`bootstrap/lib/refresher.js:15、74-78`），这个轮询本身仍属多余远程调用。 | 已有 `llm/adapters-updated`、`credentials/reference-updated`、`connection/reset` 三个事件驱动刷新（src/client.ts:174-176），可去掉定时器或放宽到 30–60 秒。 |
| 未发现 | src/client.ts:121-143；lib/typert-schemas.js:13 | 客户端 XSS：全部 `React.createElement`，服务端下发的 `details`/`description`/`badge` 都作为文本子节点、`whiteSpace:'pre-wrap'`（src/client.ts:125），无 `innerHTML`/`dangerouslySetInnerHTML`，无 Markdown 解析。 | 无。 |
| 未发现 | src/client.ts:151、158 | 外链（`https://llm.ustc.edu.cn/`）都带 `target="_blank" rel="noopener noreferrer"`；无浏览器存储（无 `localStorage`/`sessionStorage`/Cookie）。 | 无。 |
| 说明 | src/client.ts:66-79；lib/index.js:19-24 | 写操作：`save()` 串行化、丢弃早于本次修改的读取（generation），失败回滚快照；错误上报开关只改本机状态文件。都由用户点击触发，无自动写。 | 无。 |

看过的文件：`lib/index.js`、`lib/client.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`src/client.ts`、`package.json`、`locale/zh.json`、`locale/en.json`，以及 `edition/distribution.json` 中的 tokenworks-models 条目。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| src/client.ts:3；100、134-137、140-141、160 | 只 import `react`，自绘控件：`buttonStyle` 手写边框按钮（保存、恢复默认、重试），`<input type="number">` 自己写边框与内边距。 | 控件一律用 primitives 的 Button/Input。 | 改为 `import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'`。本插件没有 `build.mjs`，`lib/client.js` 由核心装配脚本编译（`EduWork/scripts/prepare-pinned-dsh-product.mjs:67-69`），该脚本已把此包列入 `external`，因此不会打包副本、无需另加构建配置。 |
| src/client.ts:5-6 | 颜色兜底写死：`var(--dsw-alias-label-secondary, #888)`、`var(--dsw-alias-border-l2, #555)`。 | 只用 `--dsw-alias-*`，不写死颜色。 | 去掉兜底，或换成已有的静态变量作兜底（如 `--dsw-static-neutral-bluish-600`）。 |
| src/client.ts:121-129 | 模型卡是自绘 `article`：`border: 1px solid`、`borderRadius: 12`、`padding: 12`；标题 `h4` 只给 `fontSize: 14`（无 20px 行高），数据行 13px。 | 设置行 16px 内边距、底部 `.5px solid var(--dsw-alias-border-l2)`、标题 14/20、说明 12/18。 | 与「设置 → 模型」原生行对齐：14/20、`.5px` `--dsw-alias-border-l2`、行内边距 16px；卡片可改用 primitives 的既有卡片/行组件。 |
| src/client.ts:149 | 详情区 `borderTop: 1px solid` + `marginTop:16, paddingTop:14`，插在机构卡片内。 | 与设置行间距一致；分隔线 `.5px`。 | 统一为 `.5px` + 16px，避免与相邻原生行（16px 行距）错位。 |
| src/client.ts:124 | 模型名下方直接显示 `row.id`（内部字段名，如 `deepseek-flash`）。 | 不出现内部字段名。 | 改成「模型 ID」小标签 + 等宽字体，或只在高级选项里显示。 |
| src/client.ts:132-141、160 | 输入框配「保存」+「恢复默认」两个按钮；「重试」按钮在任何状态下都显示（成功、加载中也在）。 | 输入类设置用一个主按钮「保存」；不要多余控件。 | 保留「保存」为主按钮、「恢复默认」为次级；「重试」只在 `state.error` 时渲染。 |
| src/client.ts:83-90、145-148 | 语言跟随 `<html lang>` 并监听变化，中英文案齐全（src/client.ts:8-28）；提示语用师生熟悉说法（「本机上下文上限」「跟随学校」）。 | 中英双语、跟随界面语言。 | 无。 |

界面部分未截图（未运行应用）。

## 本校简化

- 可预填：模型名、简介、详细说明、能力、推理等级、上下文上限与最大输出都可从服务端 `CLIENT_MODELS_JSON` 下发（解析见 `tokenworks-bootstrap/lib/bootstrap-config.js:59-125`），发行清单的 `modelCatalog`（`edition/distribution.json`）只补文字说明，代码里没有需要用户填的字段。本插件自身配置为空（`"config": {}`）。
- 可从登录信息获得：不需要身份字段；可用模型列表随登录状态变化（未登录或配置撤下时列表为空，错误上报开关的可用性也由宿主返回，`lib/index.js:15-24`）。
- 用户剩余步骤：没有必需步骤。只有在想省上下文时才改「本机上下文上限」，默认「跟随学校」（src/client.ts:11 的 `default: '默认：跟随学校'`，留空保存即恢复默认）。

## 结论

修改后内置：安全面未发现问题（无网络、无文件写入、无动态代码、参数有校验、文本渲染无 XSS），界面需改用 primitives 控件、去掉写死兜底色并修正设置行字号/边距，另外 10 秒轮询可以去掉。
