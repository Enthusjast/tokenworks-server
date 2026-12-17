# @chatecnu-work/dsh-activity-insights-native 0.1.0-alpha.7

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-activity-insights-native/`（`lib/*.js` 未压缩；`src/client/index.ts` 随包发布，客户端压缩产物为 `lib/client.js`，行号优先引 `src/` 并注明产品核对）。装配位置：`composition.json:136-139`，`{"id": "eduwork-activity-insights-native", "name": "@chatecnu-work/dsh-activity-insights-native", "config": {}}`；默认配置在 `resources/desktop/eduwork.jsonc:58-69`。源码对照：`EduWork/dsh-plugins/activity-insights-native/`（客户端内容一致，产品产物多一层 `__ModuleLoader__` 包装）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:255-260` | 只注册 remote 服务 `activityInsights` 的 `snapshot`、`progress` 两个方法；不注册工具、命令、子代理或钩子，模型无法直接调用 | 无需修改 |
| 说明 | `lib/index.js:9-17`；`lib/typert-schemas.js:45-47` | 入参校验：`snapshot` 的请求是 ≤2048 字符的 JSON 字符串，`parseRequest` 解析后只接受对象，`timeZone` 经 `canonicalTimeZone` 归一化，`refresh` 只认 `true`；`progress` 无参数。返回体 schema 限定了日期数组 ≤366、各排行 ≤10、计数非负 | 无需修改 |
| 说明 | `lib/index.js:150-210` | 数据源只有官方 `sessionQuery`：`listSessions()`、`observeSession({projectionMode:'all'})`（用完立即 `Symbol.dispose`），可选 `sessionPersistence.listSnapshots()` 只取 revision；整次统计 30 秒超时、并发 1–4、单会话读取失败跳过并计数 | 无需修改 |
| 说明 | `lib/core.js:191-236`、`:243-360` | 内容边界：`projectActivitySnapshot` 只保留事件类型、时间、usage、模型名、工具名、技能名、`seedLength`；用户消息只取 `source.kind`（技能调用才取 `source.name`）；不保留正文、系统提示词、工具参数、文件路径或工作区名。`summarizeActivitySnapshot` 只累计计数/日期/名称，`aggregateActivitySummaries` 只做合并（`:355-455`） | 无需修改 |
| 说明 | `lib/summary-store.js:7,9-12,45-52,63-87` | 本地缓存写 `$DSH_HOME/derived/activity-insights/v3/<namespace>.json`，用 `writeFileAtomic` + `mode 0o600` / `dirMode 0o700`；读取前限制 64 MB、校验 `schemaVersion`、`timeZone` 与每条 `sessionId/revision/cursor/summary`；namespace 只允许 `[a-z0-9][a-z0-9._-]{0,63}`，不能拼出 `../` | 无需修改 |
| 说明 | `lib/profile.js:9-42` | 账户信息只读 OIDC/enterprise 账号的 `userName/organization/affiliation`（`other` 被过滤），用于页面头部；不读邮箱、Token 或凭据；数据只在本机渲染 | 无需修改 |
| 说明 | 全包 | 无 `fetch`/WebSocket/外网 URL，无 `child_process`、`eval`/`new Function`；不写回会话、不上传、不写日志正文（`lib/summary-store.js:56-58` 只 warn 错误） | 无需修改 |
| 说明 | `lib/index.js:212-218`；`lib/core.js:355-455` | 聚合范围：本机 `DSH_HOME` 下所有会话（含子代理与其他产品写入的会话），365 天热力图；子代理会话计入 Token/工具/技能，但不计入“总会话”（`lib/core.js:386` 区分 `subagentSessions`）；不按工作区或账号过滤 | 在页面说明统计范围；若同一 DSH_HOME 被多产品共用，考虑按产品/工作区过滤 |
| 低 | `lib/summary-store.js:9-12` | 非法 `cacheNamespace` 静默回退 `default`：两个产品都把配置写错时会共用同一个缓存文件，数据可能互相覆盖（只影响本机展示统计） | 记录一条 warn 或直接拒绝启动，别静默降级 |
| 低 | `lib/index.js:52-62`、`:152` | `within()` 用 `Promise.race` 做 profile 超时，超时后原 Promise 继续执行（读账号状态），只是结果被丢弃；无写入副作用，但可能多一次本地账户读取（**待确认** `oidcAccounts.status` 是否触网） | 用 `AbortSignal` 透传取消，或确认该调用只读本地凭据 |
| 说明 | `lib/index.js:232-250` | 同一时区的并发请求复用 `activeScan.promise`，缓存 10 秒–10 分钟可配；不同时区串行等待，不会并发写同一缓存 | 无需修改 |
| 说明 | `src/client/index.ts:271-289` | 客户端只调用上面两个 remote 方法，不直接读写文件、不发网络；locale 字典中英双语 | 无需修改 |

看过的文件：`package.json`、`README.md`、`README_EN.md`、`NOTICE`、`LICENSE`、`lib/index.js`、`lib/core.js`、`lib/profile.js`、`lib/summary-store.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`src/client/index.ts`、`src/client/remote.js`、`src/index.js`、`locale/zh.json`、`locale/en.json`；产品 `lib/client.js` 抽查核对（`settings.section`、`fontSize:18` 等字符串一致）。

## 界面一致性

页面是「设置 → 个人概览」的独立 section（`src/client/index.ts:282-287`），自绘一套仪表盘；没有输入框，只有「刷新」和热力图的「活跃度/Token」切换。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `src/client/index.ts:155-165`、`:225`、`:238-244` | 所有按钮/分段控件都是 `h('button', …)` + 内联样式（刷新按钮、错误重试、活跃度/Token 切换），没有引用 `@deepseek-ai/dsh-client-ui-primitives` | 控件一律用 primitives 的 `Button`/`SegmentedControl` | 刷新/重试用 `Button`，两档切换用 `SegmentedControl`；可保留热力图容器 |
| `src/client/index.ts:34-39` | 颜色写成 `var(--dsw-alias-*, #hex)`，回退值是暖色（`#221b18`、`#746762`、`#9a8f89`、`#e7dfda`、`#fffdfb`、`#9f2636`）；热力图用 `color-mix` 叠加 accent | 只用 `--dsw-alias-*`，深浅色都检查 | 保留 alias，去掉回退 hex（变量缺失应暴露）；accent 走 alias，不写死 `#9f2636` |
| `src/client/index.ts:238-243` | 自绘 `h2` 标题 18px/600 + 13px 说明；下方指标 18px、标签 11px、辅助 10–11px | 设置页不画大标题；标题 14px/20px、说明 12px/18px | 这是独立 section，注释称对齐 DSH 设置页 18/600（**待确认**官方 section 是否保留标题）；若合并进设置页，降到 14/20，说明统一 12/18，10px 只留非关键元数据 |
| `src/client/index.ts:120-153` | 月份标签 10px、图例 10px、指标标签 11px | 说明 12px | 关键说明（隐私、覆盖率）已是 11–13px，建议统一 12px；纯图例可保留 10px |
| `src/client/index.ts:16,30`、`:273` | locale 字典中英双语，`ctx.locale.register('settings.activityInsights', {zh,en})`，文案跟随界面语言；无外链、无 `target="_blank"` | 文案中英双语 | 未发现 |
| `src/client/index.ts:238-289` | 页面宽度 `maxWidth: 920`，独立 section；加载/错误/进度用 `role="status"`/`role="alert"` | 状态与错误 12px，`role` 正确 | 未发现；错误文字可补 12px |

未截图（未运行应用）。

## 本校简化

- 可预填：`resources/desktop/eduwork.jsonc:58-69` 已固定 `cacheMs: 60000`、`concurrency: 2`、`requestTimeoutMs: 30000`、`profileTimeoutMs: 3000`、`cacheNamespace: "default"`，用户不需要配置。建议把 `cacheNamespace` 改成 `tokenworks`：`default` 会与同机其他 DSH 产品共用缓存文件（见安全表）。
- 可从登录信息获得：页面头部的显示名、机构、身份/连接状态来自统一身份认证（`lib/profile.js:9-25` 读 `oidcAccounts`，读不到时回退 `enterpriseAccounts`），用户不需要填写姓名或机构；`other` 占位符会被隐藏。
- 用户剩余步骤：无配置。打开「个人概览」后首次会扫描本机会话并显示进度，之后有「刷新」按钮；Token 数字只统计模型服务实际返回的 usage，覆盖率不足 100% 时页面有说明。

## 结论

可以内置：只读官方会话元数据、无网络/子进程/凭据读取，缓存是本机派生文件且原子写、0600/0700，页面文案已双语；建议把 `cacheNamespace` 改为 `tokenworks`，并把自绘按钮/切换换成 primitives、去掉写死的回退色。
