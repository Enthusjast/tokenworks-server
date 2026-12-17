# @ustc/tokenworks-usage 0.0.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读对象：产品目录 `product/d/node_modules/@ustc/tokenworks-usage/`（`lib/index.js`、`lib/client.js`、`lib/usage-service.js`、`lib/quota-reset-service.js`、`lib/upstream.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`package.json`、`locale/`、`build.mjs`）。
引用格式：客户端 `lib/client.js` 是 esbuild 压缩成 1 行的产物，行号不可用，故引用源码 `TokenWorks/edition/plugins/tokenworks-usage/src/client.ts:<行>`；已在产品文件里核对同一逻辑随包发布（`state-warn-label, #b8860b`、`dsw-alias-brand-primary, #4d6bfe`、`accountMenuEntries.register` 均命中）。宿主端 `lib/*.js` 未压缩，直接引用其行号。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 未发现 | lib/index.js:29-37；src/client.ts:427-450 | 注册范围：Typert 远程服务 `tokenworksUsage`（`snapshot`、`resetStatus`、`resetQuota`），客户端注册一个账户菜单条目（src/client.ts:441-444）；没有命令、工具、子代理、钩子、独立 HTTP 路由。 | 无。 |
| 说明 | src/client.ts:247-264、374-389；lib/quota-reset-service.js:140-176 | 「重置今日额度」是消耗性写操作：需要展开 → 点「重置今日额度」→ 二次确认才发出（src/client.ts:250-261），宿主同时只发一个请求、重复点击拿到同一结果（lib/quota-reset-service.js:170-176），并带 `idempotency-key`（:148），资格与次数全由服务端按登录身份判定（:1-3）。 | 维持现有确认流程，不要再加「一键重置」入口。 |
| 未发现 | lib/usage-service.js:96-106；lib/quota-reset-service.js:123-131 | 网络地址：本插件不直接 `fetch`，用量与重置都经 bootstrap 的 `authorizedFetch`（`tokenworks-bootstrap/lib/index.js:233-243`，固定校内 https 地址 + 登录令牌）；客户端不拼任何 URL。 | 无。 |
| 说明 | lib/usage-service.js:8-12、97-100；lib/quota-reset-service.js:8-13、148 | 超时与上限：用量 15 秒超时、正文上限 256 KB、成功缓存 30 秒、失败退避 5 秒；重置 30 秒超时、正文上限 64 KB。 | 无。 |
| 说明 | lib/usage-service.js:85-94、130-138 | 凭据：为判断「登录配置是否更换」，把网关 `baseURL` 与 Key 读进内存（`identity`/`inflight` 保留 Key 字符串）；日志用 `detail.replaceAll(key, '[redacted]')` 脱敏，不落盘、不外发。 | 建议只保存 `sha256(key)` 或该 Key 的引用标识，避免内存里长期持有明文 Key。 |
| 未发现 | 全部 lib/ 与 src/ | 文件系统、子进程、动态代码：无 `fs`、无 `child_process`/`spawn`/`exec`、无 `eval`/`new Function`/远程下载/自动更新。 | 无。 |
| 说明 | lib/typert-schemas.js:29-32、13-18 | 参数校验：三个方法都只收 `request` 字符串（≤2048，内部 JSON 只取 `language`），返回结构 `.strict()`，预算窗口数上限 64（`lib/upstream.js:4`），金额与时间都做类型归一（`lib/upstream.js:12-70`）。 | 无。 |
| 未发现 | src/client.ts:174-229、300-305 | 客户端 XSS：全部 `React.createElement`；服务端返回的 `error`/`notice`/`alias` 作为文本节点（src/client.ts:286-302），无 `innerHTML`；无浏览器存储；无外链 `<a>`。 | 无。 |
| 说明 | lib/usage-service.js:123-128 | 上游口径异常（同档 Key/账户上限不一致等）写本地日志，内容只有档位与金额，不含身份信息。 | 无。 |

看过的文件：`lib/index.js`、`lib/client.js`、`lib/usage-service.js`、`lib/quota-reset-service.js`、`lib/upstream.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`src/client.ts`、`build.mjs`、`package.json`、`locale/zh.json`、`locale/en.json`，以及 `edition/distribution.json` 中的 tokenworks-usage 条目。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| src/client.ts:3；236-241、259-264、400-412 | 只 import `react`：`smallButton()` 手写小按钮、展开行是自绘 `<button>` 带 `svg` 图标、确认/取消按钮同 `smallButton`；进度条是手写两层 `div`（196-211）。 | 控件一律用 primitives 的 Button 等，不自己画按钮。 | 按钮改用 `Button`（`size="sm"`）；展开行可用 `Menu`/`DisclosureRow`；进度条没有现成组件，可保留但颜色全部走变量。同时把 `@deepseek-ai/dsh-client-ui-primitives` 加进 `build.mjs:20` 的 `external`（核心 `EduWork/scripts/prepare-pinned-dsh-product.mjs:68` 已含该包）。 |
| src/client.ts:104-110、184、239-240 | 颜色兜底写死 `#4d6bfe`、`#d9534f`、`#d98a00`、`#fff`（`var(--dsw-alias-*, #hex)` 形式）。 | 只用 `--dsw-alias-*`，不写死颜色。 | 去掉兜底；`#fff`（:240 主按钮文字）改 `--dsw-alias-label-primary-foreground`。 |
| src/client.ts:105 | `var(--dsw-alias-state-warning-primary, #d98a00)`：DSH 主题里**没有**这个变量（实际是 `--dsw-alias-state-warn-primary`，见 `@deepseek-ai/dsh-client-ui-theme/lib/client.js` 的 alias 段），所以 75–90% 用量的提醒色永远取兜底的 `#d98a00`，深浅色都一样。 | 只用存在的 alias 变量，深浅色都要检查。 | 改为 `var(--dsw-alias-state-warn-primary)`。 |
| src/client.ts:197 | `background: 'var(--dsw-alias-fill-l2, rgba(127,127,127,0.22))'`：主题里没有任何 `--dsw-alias-fill-*` 变量，进度条轨道始终用兜底半透明灰。 | 只用存在的 alias 变量。 | 换成现有变量，如 `--dsw-alias-interactive-bg-hover` 或 `--dsw-alias-bg-skeleton`。 |
| src/client.ts:247-249 | 重置结果消息（`ui.message`）以新行插在按钮上方，出现/消失时按钮位置跳动，浮层高度也变。 | 状态文字要预留位置，不能让其它控件移位。 | 给消息行固定高度（如 `minHeight:16px`）或移到按钮下方并固定容器高度。 |
| src/client.ts:179、220、248、255、286 | 行内文字 12px、行高 16px；未提供金额时小字 11px。 | 说明 12px/18px。 | 统一到 12/18（11px 的可保留为辅助信息，但行高对齐 18px）。 |
| src/client.ts:21-45 | 中英双语齐全，摘要、档位、重置流程、错误分支都有两套；术语「剩余用量」「重置今日额度」「本周还剩 N 次」与平台说法一致。 | 中英双语、叫法一致。 | 一处不一致：这里用「Key」（src/client.ts:21、27、302），bootstrap 的错误文案用「API Key」（`tokenworks-bootstrap/lib/client.js:39`）。建议统一写「API Key」。 |
| src/client.ts:309-311、396-421 | 入口在账户菜单内（折叠条目 + 展开详情），不占设置页；收起时右侧显示约束档剩余金额。 | — | 说明项：该入口不在「设置」里，规范未约束，保持现有版式即可。 |

界面部分未截图（未运行应用）。

## 本校简化

- 可预填：本插件自身没有任何用户可填配置（`edition/distribution.json` 中 `"config": {}`）。它依赖的地址由 bootstrap 提供——`usageUrl` / `quotaResetUrl` 默认是 `https://id.ustc.edu.cn/ai/api/v1/usage`、`/quota-reset`（`tokenworks-bootstrap/lib/index.js:200-203`），建议把这两个地址也显式写进发行清单的 bootstrap `config`，与 `bootstrapUrl` 并列，便于核对。
- 可从登录信息获得：学工号——服务端从登录令牌取（`lib/quota-reset-service.js:1-3`），请求不带正文；Key 归属账户由服务端代查（`lib/usage-service.js:1-3`）。客户端只上传界面语言（`{"language":"zh|en"}`，src/client.ts:328、379），不传身份信息。
- 用户剩余步骤：没有必需步骤，打开账户菜单就能看用量。想提前恢复额度时才点「重置今日额度」并在浮层里二次确认（src/client.ts:250-265）；服务端未部署重置端点时按钮不显示（`lib/quota-reset-service.js:125-129`）。

## 结论

修改后内置：安全面未发现高危（无直接网络调用、写操作有二次确认与幂等键、凭据不外发），界面需改用 primitives 控件、修正两个失效的颜色变量与状态行移位，内存中的明文 Key 建议改为摘要比较。
