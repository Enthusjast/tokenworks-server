# @eduwork/dsh-memory 0.2.0

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-memory/`（实际随包文件，行号相对该目录）。Host 侧 `lib/index.js`（466 行）、`lib/core.js`（687 行）、`lib/spec.js`、`lib/session-context.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`lib/typert-schemas.js`；客户端 `lib/client.js` 是 esbuild 压缩产物（352 KB，业务代码集中在第 66 行，下文用关键字定位后给行号并摘录）；配置 `cordis.patch.yml`；文档 `SECURITY.md`、`README.md`、`package.json`。装配为 `{id: memories, name: '@eduwork/dsh-memory', config: {enabled: true, search_prior_chats: true}}`。

存储路径说明（本包只声明路径，落盘由 `@deepseek-ai/dsh-storage-sqlite` / `session-query-sqlite` 完成）：`cordis.patch.yml:6` `path: !!js dshHomePath('session-query-memory.sqlite3')`、`cordis.patch.yml:17` `path: !!js dshHomePath('memory.sqlite3')`。`DSH_HOME` 由桌面壳注入为 `<用户数据目录>/dsh`（`EduWork/dsh-electron/src/product.mjs:216` `process.env.DSH_HOME = paths.home`、`desktop-paths.mjs:40` `home: join(dataRoot, 'dsh')`），macOS 上即 `~/Library/Application Support/<发行版>-electron/dsh/`；未注入时为 `~/.dsh/`（`@deepseek-ai/dsh-home-paths/lib/index.js:102-106`）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/spec.js:57-66`；`lib/index.js:320-326` | 记忆存在 DSH 存储域的 `local_memory` 域（`backend: json`，路由 `local_memory: sqlite`），三张表 `records` / `session_policies` / `tombstones`，随包配置把域路由到独立的 `memory.sqlite3`：`this.domain = ctx.storageDomain.open(memoryDomain)`。记录含 `content`、`tags`、`scope`、`project`（工作区 cwd）、`importance`、`sources`（`sessionId`/`messageId`/`eventSeq`/`toolName`/`uri`）。属本地文件，单机单用户 | 无需修改；落盘由 storage-sqlite 建库，模式为 0600/目录 0700（`@deepseek-ai/dsh-storage-sqlite/lib/index.js` 的 `open(path, "wx", 384)`、`mkdir(dirname(actual), { recursive: true, mode: 448 })`）；WAL/`-wal` 附属文件的模式**待确认** |
| 说明 | `cordis.patch.yml:4-7`；`lib/index.js:220-228` | 过往对话检索另建一份全文索引：本包把 `session-query-sqlite` 指向 `session-query-memory.sqlite3`，该库用 FTS5 把每个会话事件的正文逐条入库（`@deepseek-ai/dsh-session-query-sqlite/lib/index.js:106-115` `CREATE VIRTUAL TABLE IF NOT EXISTS persisted_docs USING fts5(text, session_id UNINDEXED, seq UNINDEXED, …)`）。即：**会话原文会在磁盘上留第二份可检索副本**，且未加密 | 在设置页说明「会建立本机会话检索索引」；若某轮不检索，可用 `/memories off` 关掉 |
| 说明 | `lib/core.js:7-22`、`:626-639`；`lib/index.js:202-217` | 读取范围默认最大：`search_prior_chats: true`，`memory_search_threads` 的 `scope` 语义是 `'all'`（不限项目），`sessionFilters` 只在 `scope === 'current-project'` 时下推 cwd 过滤。跨项目、跨会话都能检索，模型按系统提示自行决定 | 可接受（功能即如此）；建议发行版把默认值改为 `current-project` 或首次使用时在页面提示 |
| 说明 | `lib/index.js:112-123`、`:252`、`:285-292` | 取出的片段与片段标签都过 `redactSensitive`（私钥块、Bearer、`api_key/token/password/secret=`、`sk-/rk-/pk-`），单次窗口上限 16,000 字符，`memory_open_thread` 只取命中点前后 4/6 条事件且只收 `user/message`（`source.kind === 'user'`）与 `assistant/message` | 无需修改 |
| 说明 | `lib/index.js:273-282` | `memory_open_thread` 接受任意 `session_id`，只拒绝「当前会话」；不校验目标会话是否同项目、是否属于当前用户 | 风险低（单机会话都属本机用户）；若要更严，可要求 `sameProject` 或只允许 `memory_search_threads` 返回过的 id |
| 说明 | 全包（`grep -E "fetch\(\|http[s]?://\|child_process\|spawn\|exec\(\|process\.env\|eval\(\|new Function"`） | **未发现**网络访问、子进程、环境变量读取、动态代码、运行时下载或自动更新。唯一外发路径是把召回内容写进当前会话消息（`lib/index.js:359-366` 以 `createUserMessage` + `form: 'notice'` 注入），由 DSH 按所选模型服务发送 | 无需修改；上报口径（`SECURITY.md`）已写明「不加密、不上传同步服务」 |
| 说明 | `lib/core.js:59-69`、`:292-309` | 写入前做脱敏与策略校验：内容为空或只剩 `[REDACTED]` 直接拒（`EMPTY_AFTER_REDACTION`）；`disable_on_external_context` 默认 `true`，本轮若用过 `web/file/email/tool` 类来源则**拒绝自动生成**（`EXTERNAL_CONTEXT_DISABLED`），只有用户明确要求 `intent=explicit-user-request` 才能保存 | 无需修改，这是本包最关键的默认值 |
| 说明 | `lib/core.js:486-513`；`lib/index.js:448-452`；`lib/index.js:51`、`:426-445` | 删除/遗忘路径完整：`forget` 先写 tombstone（token 哈希 + 指纹）再删记录，失败回滚；`deleteAll` 必须传精确串 `delete-local-memories`；删除后可 30 秒内撤销；`importance=3` 需 `confirm_protected=true` | 无需修改 |
| 说明 | `lib/core.js:321-323`、`:553-593`；`SECURITY.md:9` | **导入会复活已遗忘的条目**：`importData` 以 `intent: 'explicit-user-request'` 逐条 `remember`，而显式请求分支会删掉匹配的 tombstone（`:321-323`）。上游 `SECURITY.md` 已声明该行为 | 导入前在界面明确提示「导入会覆盖遗忘标记」；或让导入不发放 explicit 权限 |
| 低 | `lib/index.js:53-67`、`:210`；`lib/core.js:24-26`、`:240-243` | 参数校验完备（`content` ≤2000、`tags` ≤16、`sources` ≤12、`limit` 1-20、thread limit ≤10、`sources_json` ≤8192 字节），但 `memory_search_threads` 的 `query` 先 `slice(0, 2000)` 再进检索，模型仍可反复调用做全文探测 | 风险有限（本机自己的会话）；如需收紧，可对同一会话的检索次数限流 |
| 低 | `lib/client.js:66` `r.deleteAll("delete-local-memories")` | 清空确认串写死在前端，前端只是「再点一次」二次确认（`deleteAgain`）。任何能调用 `remote.localMemories` 的本地页面都能清空记忆（仍需用户点击） | 风险低；建议改用原生 Modal 二次确认，并考虑服务端要求一次性随机令牌 |
| 低 | `lib/core.js:641-665` | 自动清理与容量淘汰只删行：`max_unused_days` 默认 30 天、`max_records` 默认 400，删记录后未做 `VACUUM`/`secure_delete`（**待确认** sqlite 层是否开启），旧内容可能留在数据库页中 | 与 storage-sqlite 确认 PRAGMA；或在设置页「删除全部」时提示「已删除，磁盘上可能残留」 |

看过的文件：`lib/index.js`、`lib/core.js`、`lib/spec.js`、`lib/session-context.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`lib/typert-schemas.js`、`lib/client.js`（压缩产物，按 `role:"switch"`、`h2`、`padding:"18px 0"`、`deleteAll(` 等关键字定位）、`cordis.patch.yml`、`package.json`、`README.md`、`SECURITY.md`、`docs/development.md`；旁证 `@deepseek-ai/dsh-session-query-sqlite/lib/index.js`、`@deepseek-ai/dsh-home-paths/lib/index.js`、`EduWork/dsh-electron/src/product.mjs`、`desktop-paths.mjs`。

## 界面一致性

设置页注册在 `slots.register({name: 'settings.section', id: 'personalization', …})`，导航名「个性化」，页内标题「记忆」（`lib/client.js:66`）。开关即保存、状态 `role="status"`、错误 `role="alert"` 都符合规范；zh/en 双语文案齐全。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:66` | 开关全自绘：`y("button",{type:"button",role:"switch","aria-checked":t,…width:38,height:22,…background:t?is:"var(--dsw-alias-border-l3, #c9cdd5)"…}`，滑块 `boxShadow:"0 1px 3px rgba(0,0,0,.25)"` | 用 `dsh-client-ui-primitives` 的 `Switch` | 上游包，需 fork 或构建期补丁 |
| `lib/client.js:66` | 设置行 `padding:"18px 0"`、`borderBottom:(n?"none":\`1px solid ${fe}\`)` | 上下 16px、底部 `.5px solid var(--dsw-alias-border-l2)` | 改为 16px / 0.5px |
| `lib/client.js:66` | 页内自绘大标题：`y("h2",{style:{margin:"0 0 6px",fontSize:21,lineHeight:1.3}},t("title"))`，下面紧跟 13px 介绍 | 设置页不再画大标题，顶部可有一句 12px 说明 | 去掉 `h2`，说明改 12px/18px |
| `lib/client.js:66` | 配色 `var(--dsw-alias-state-business-primary, #4d6bfe)`、`var(--dsw-alias-bg-module-platform, #f7f8fa)`、`var(--dsw-alias-border-l3, #c9cdd5)`、`var(--dsw-alias-state-success-primary, #2b8057)`；全部带浅色兜底 hex | 只用 `--dsw-alias-*` 既有别名，深浅色都成立 | `state-business-primary`、`bg-module-platform`、`border-l3`、`state-success-primary` 不在规范列举的别名里，**待确认** 主题中是否存在；兜底值需在深色下实测 |
| `lib/client.js:66` | 「管理记忆」弹窗全自绘：`role:"dialog","aria-modal":!0`，遮罩 `background:"rgba(18, 20, 24, .46)"`，面板 `boxShadow:"0 24px 70px rgba(0, 0, 0, .24)"`、`h3 fontSize:17`、`width:"min(920px, calc(100vw - 32px))"` | 用 primitives `Modal` | 上游包，需 fork 或构建期补丁；`aria-modal` 与 `role=dialog` 已具备，属可接受的临时态 |
| `lib/client.js:66` | 按钮全自绘：`{minHeight:34,border:\`1px solid …\`,borderRadius:8,padding:"6px 12px",…fontSize:12}`；删除确认用「再点一次」`deleteAgain` | 用 primitives `Button`；破坏性操作用原生确认 | 换成 `Button` + 原生 Modal 确认 |
| `lib/client.js:66` | 12 个设置字段中只有 3 个出现在页面上（`enabled`、`search_prior_chats`、`disable_on_external_context`），`max_records`、`max_unused_days` 等只在 `SettingsSchema` 里，无界面 | 次要设置收进「高级选项」，默认收起 | 若要暴露，按规范收进可展开的「高级选项」；不建议现在展开 |

未截图（未运行应用）。

## 本校简化

- 可预填：`enabled: true` 与 `search_prior_chats: true` 已由 `cordis.patch.yml:20-22` 预置；`disable_on_external_context` 默认 `true`（`lib/core.js:14`）；存储路径固定为 `$DSH_HOME/memory.sqlite3` 与 `$DSH_HOME/session-query-memory.sqlite3`。其余数值默认（`max_records: 400`、`max_unused_days: 30`）适合校内单人使用，若要改，走 `edition/distribution.json` 的 `patches`，注意是整条替换 `config`。
- 可从登录信息获得：无。记忆按本机 OS 用户区分，不按统一身份认证的 `sub` 分库；若将来出现一台机器多人共用，需要另行按身份隔离。
- 用户剩余步骤：无必填项。用户侧只有「设置 → 个性化 → 记忆」的三个开关，以及「管理 / 导出 / 导入 / 删除全部」四个按钮；建议在使用教程里加一句「记忆只存在这台电脑上、不加密，别让它记密码」。

## 结论

**修改后内置**：存储、删除、脱敏与「有外部来源不自动记忆」的默认值都可接受，未发现外发通道；需要在界面侧把自绘开关/弹窗/大标题改成 primitives 与规范尺寸（上游包，需 fork 或构建期补丁），并确认数据库文件权限与 sqlite 删除后是否残留。

## 复审补记（2026-12-13，0.2.2 → 0.2.3）

- 安全：服务端文件不变；`lib/client.js` 改用官方基础组件（EduWork `5f6760cd`），没有新增网络、存储、`eval`、`innerHTML`、外部链接，新增的外部模块只有 `@deepseek-ai/dsh-client-ui-primitives`。来源证明：EduWork `main`，提交 `55753fc2`。
- 界面一致性：记忆管理弹窗和控件由自绘改为官方组件，与本校界面规范更接近，待真机确认深浅色和间距。
- 本校简化：没有新的配置项。
- 结论：可以升级。按 2026-12-13 起的规则（上游稳定版审计通过即升）升级。
