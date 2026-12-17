# @michengai/dsh-archive-manager 1.1.18

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@michengai/dsh-archive-manager/`（行号相对该目录）。装配：`assembly.json` 的 `bundles` 含该包；config 由分发预置 `{"id": "ui-workspace-archive-manager", "config": {"updater": false}}`（`EduWork/config/distributions/generic.json` patches 与产品 `composition.json` 同值）。`lib/*.js`（除 `lib/client.js`）为可读源码；`lib/client.js` 是 32 行压缩产物（275 KB，主要代码挤在第 21、23 行），客户端结论按行号 + 片段定位。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:147` | **`updater: false` 确实同时挡住检查与安装**。`const hostUpdateDisabled = config?.updater === false \|\| config?.onlineUpdate === false;`，随后 `registerPluginUpdater({ …, isEnabled: async () => !hostUpdateDisabled && await getOnlineUpdate() })`（`:150`–`:158`）；路由处理函数第一件事就是 `const allowed = await options.isEnabled(); if (!allowed) { 403 }`（`lib/plugin-updater.js:370`），GET 与 POST 都在此之前被拒，`status()`/`install()` 完全不可达。设置页取状态时返回 `{enabled:false, locked:true}`（`lib/index.js:73`、`:82` 对 POST 再拦一次） | 无需修改。验收方法：设置页应显示「在线更新（已被宿主锁定）」且无更新按钮 |
| 低 | `lib/plugin-updater.js:209` | 自更新器代码整份仍在包内：`fetch("https://registry.npmjs.org/…")`（`:209`）、`spawn(process.execPath, [entry,"plugin","--profile",…,"add","--config.minimumReleaseAge=0",…])`（`:241`）、`spawn(manager.command, […])`（`:273`）、`desktopPnpm.runPlugin(["add","--config.minimumReleaseAge=0",…])`（`:311`）。安全性完全依赖配置开关；若 profile 配置被用户改写、或将来补丁/配置丢字段，在线更新会立刻恢复并绕过两周期等待 | 装配后加断言：产品 `composition.json` 该行 config 必须是 `updater:false`（可写进 `assemble-*.mjs` 校验）；长期方案是 fork 掉 `plugin-updater.js` |
| 说明 | `lib/plugin-updater.js:20` | 本地 HTTP 路由有同源校验：要求请求头 `x-michengai-plugin-update: 1`、`socket.remoteAddress` 为回环（`:16`–`:18`）、`sec-fetch-site` 为空或 `same-origin`、`Origin` 与 `Host` 同源（`:35`–`:37`）。`open-in-explorer` 额外要求路径是**已注册工作区**（`lib/index.js:114`–`:118`，`authorizeExplorerPath` 做归一化后精确比对，`lib/explorer-path-policy.js:14`–`:26`） | 无需修改 |
| 说明 | `lib/native-explorer.js:17` | 子进程无 shell：`spawn(file, args, { detached: true, stdio: "ignore" })`，`file` 只取固定值 `explorer.exe` / `open` / `xdg-open`（`:21`–`:27`），参数是上面授权过的绝对路径；优先走宿主 `@deepseek-ai/dsh-native-command` 的 `revealNativePath`（`:6`–`:8`）。`process.env.DSH_ARCHIVE_MANAGER_MOCK_EXPLORER`（`:13`）只是测试桩 | 无需修改 |
| 说明 | `lib/workspace.js:869` | 永久删除的路径校验：目标必须由 `sessionPersistence.locate()` 解析（`:871`–`:883`），目标与父目录若为符号链接一律拒绝（`:896` `refusing to delete through symbolic link`），删后还用 `persistence.stat` 复核仍在就报错（`:903`）；批量删除 `deleteArchivedSessions`（`:714`）逐条收集失败并保留账本以便重试。递归删的只有「本会话自己的存储目录」 | 无需修改 |
| 说明 | `lib/session-move.js:85` | 跨工作区移动会话：目标工作区必须在注册表里（`:85`），运行中的会话拒绝移动（`:92`–`:94`），子代理会话拒绝（`:149`–`:151`），目标位置已有同名文件则拒绝覆盖（`:217`–`:219`）；改写 zstd 第一帧的 `cwd` 后有回读校验（`:228`–`:233`），任一步失败整体回滚（`:293`–`:330`，回滚失败时 AggregateError 里报出备份目录）。所有路径来自 `persistence.locate()`，不接受用户给路径 | 无需修改 |
| 低 | `lib/session-move.js:98` | 移动前对活会话 `agent.cancel({kind:"disposed"})`、`agent.scope.dispose()`、`ctx.agents.store.delete(id)`（`:98`–`:113`），直接操作宿主未公开的 agent/session 内部对象。`isExecuting` 检查（`:92`）与真正 cancel 之间有竞态，极端情况下会打断刚开始的回合 | 确认弹窗里写明「会中断该会话」；上游包，需 fork 或构建期补丁 |
| 低 | `lib/workspace.js:1150` | 覆盖宿主服务：`installArchiveWorkspace` 把自家 `ArchiveWorkspaceRegistry.prototype` 上的**全部**方法逐个写到宿主 `workspaceRegistry` 实例（含 `deleteSession`、`deleteArchivedSessions`），并 `Reflect.set(raw, "typertRemote", …)`（`:1143`–`:1147`）；`lib/plugin-updater.js:347`–`:359` 还直接 `Reflect.get(raw, "exact"/"prefixes")` 删宿主 webServer 内的路由表条目 | 纯未公开接口依赖，`AGENTS.md` 已要求每次 DSH 升级复查；建议升级时把「侧栏工作区槽位 + 路由表字段」列为必测项 |
| 低 | `lib/plugin-settings.js:6` | 自己解析数据目录（`process.env.DSH_HOME` → `~/.dsh`，`:6`–`:12`），未用 `@deepseek-ai/dsh-home-paths`。桌面外壳设了 `DSH_HOME`（`EduWork/dsh-electron/src/product.mjs:216`），所以实际落在 `<数据目录>/archive-manager/settings.json`；但在 `dsh web` 或未注入时设置文件会漂到 `~/.dsh` | 上游包，需 fork 才能换；产品侧只需保证外壳始终注入 `DSH_HOME`（现状满足） |
| 说明 | `lib/client.js:21` | 客户端只调宿主自身路由；全包唯一外链是 `window.open("https://github.com/MichengAI/dsh-archive-manager", "_blank", "noreferrer")` 与 `/issues`（两个设置页按钮），无 `eval`、无浏览器存储、无第三方域名 | 与下一条的补丁状态一起核对 |
| 待确认 | `lib/client.js:21` | **构建期补丁在当前产品目录里看不到证据**：`lib/client.js` 的 SHA-256 仍是 `7cdabc8f…3e05`，正好等于 `EduWork/scripts/patch-archive-links-runtime.mjs` 的 `beforeSHA256`；产品 `assembly.json` 的 `runtimePatches` 里也没有 `archive-settings-links-hidden-v1`。目录时间戳（node_modules 14:20，NOTICE 14:27 提到该补丁）说明这份产品是在补丁加入前装配的 | 下一版装配后复核：`archive-settings-links-hidden-v1` 出现在 `runtimePatches`，且设置页不再出现「查看项目」「问题反馈」 |

看过的文件：`package.json`、`cordis.patch.yml`、`locale/{zh,en,ru}.json`、`lib/index.js`、`lib/plugin-updater.js`、`lib/release-age.js`（仅签名）、`lib/host-install.js`、`lib/plugin-settings.js`、`lib/native-explorer.js`、`lib/explorer-path-policy.js`、`lib/session-move.js`、`lib/workspace.js`、`lib/sidebar-entry.js`、`lib/archive-discovery.js`（仅入参 schema）、`lib/client.js`（压缩产物，按关键字定位）。

## 界面一致性

未截图（未运行应用）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:23` | 插件设置页画 24px 大标题：`.dsham_settings h2{margin:0;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-.4px}`，另有 14px/22px 的 `.dsham_settingsIntro` | 设置页不再画大标题；顶部最多一句 12px 说明 | 上游包，需 fork 或构建期补丁：去掉 `h2`，说明降到 12px |
| `lib/client.js:23` | 设置行 `.dsham_settingsRow{display:grid;grid-template-columns:16px minmax(0,1fr) auto;min-height:40px;padding:4px 10px;border-bottom:1px solid var(--dsw-alias-border-l2)}`；标题 13px/16px，说明 11px/13px（`.dsham_settingsTitle`、`.dsham_settingsMeta`） | 上下内边距 16px、底边 `.5px`、标题 14px/20px、说明 12px/18px | 同上：4/10 → 16px，`1px` → `.5px`，13/16 → 14/20，11/13 → 12/18 |
| `lib/client.js:23` | 设置项按 `.dsham_settingsGroup{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}` 分组成卡片 | 用整页统一的行分隔线，不另加卡片容器 | 上游包，需 fork 或构建期补丁 |
| `lib/client.js:23` | 收藏星标写死金色 `button.dsham_favoriteOn{color:#e8b931}`（与上面几处同在 `lib/client.js:23` 这一行内）；`lib/client.js:10` 今日格 `background:#fff`；`lib/client.js:12`/`:14` 更新状态写死 `#e8b15a`；`lib/client.js:23` 浮层写死 `background:"#7f1d1d"`/`"#14532d"` + `#fff` | 只用 `--dsw-alias-*`，深浅色都要可读 | 优先修浮层（深绿/深红 + 白字在浅色主题下突兀）；其余列入补丁 |
| `lib/client.js:21` | 设置页顶部两个外链按钮「查看项目」「问题反馈」（GitHub），已由构建期补丁 `archive-settings-links-hidden-v1` 隐藏（补丁把锚点前加 `false&&`） | 校内页不出现上游社区入口 | 保留补丁；注意上表「待确认」里补丁未落到当前产品目录的问题 |
| `lib/sidebar-entry.js:2`、`:13` | 侧栏入口行用 primitives 的 `Switch` 与 `IconArchiveOutlineMedium`，行样式 `.dsham_bundle_row{padding:12px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}`、说明 12px/18px | 16px 上下内边距、`.5px` 分隔、说明 12/18 | 控件与分隔线合规，仅上内边距 12px 略紧，可并入补丁 |
| `lib/client.js:23` | 设置页左侧分区导航 + 列表形态自绘（`dsham_` 前缀类名，`Button` 取自 primitives） | 控件用 primitives；页面形态跟宿主设置页 | 控件合规；整体布局属上游设计，需 fork 才能完全对齐 |

## 本校简化

- 可预填：`updater:false`（已预填并生效）。侧栏入口开关默认关（`lib/plugin-settings.js:62` 无配置文件时 `sidebarEntry:false`）——本校若希望「归档」默认出现在侧栏，需要在分发里预置该设置（当前无接口，需首启写一次 `settings.json` 或补丁改默认）。
- 可从登录信息获得：无。归档、恢复、删除均在本机数据目录内，不涉服务器或账号。
- 用户剩余步骤：无必填。可选：在插件设置里打开「侧栏入口」。

## 结论

一句话：修改后内置——`updater:false` 已确认同时挡住检查与安装、删除/移动路径校验严密，但设置页的大标题、行距与写死色值需构建期补丁修正，且交付前要核实外链补丁已落在新装配的包里。

## 复查：1.4.1（2026-11-20，DSH 0.2.2-rc.5）

审读范围：npm 原包 1.3.3 与 1.4.1 逐文件比对（行号相对 1.4.1 包目录）。上面 1.1.18 的结论里，自更新器一项已在 1.3.3 随上游删除，本版没有回来；`lib/client.js` 只做了字符串与关键字比对。

| 等级 | 位置（文件:行） | 问题 | 处理 |
|---|---|---|---|
| 说明 | `lib/session-move.js:228`、`:265` | 1.4.1 去掉了移动前就地拆除活会话的代码（上表 `:98` 那条低风险项随之消失），改为宿主仍持有会话时拒绝跨目录移动；文件改动前、重命名前各查一次 | 构建期补丁 `archive-official-lifecycle-v2` 在第一次检查前用宿主自有的 `agentLoop.disposeAgent` 拆除空闲会话，上游检查保留为后置条件；运行中的会话仍拒绝 |
| 说明 | `lib/session-move.js:274`–`:364` | 失败回滚改为先挂目标、后摘源；回滚恢复会话目录、路径与失效标记、源工作区关联，目标原本没有该会话才摘除；多个恢复失败一并报出 | 无需修改 |
| 低 | `lib/session-move.js:324` | 回滚时 `rm(targetSessionDir,{recursive:true})` 不区分失败发生在哪一步；目标目录只按日志文件判断是否占用。`locate()` 在 rc.5 是单会话目录，影响限于该会话自己的目标目录（与 1.3.3 相同） | 记录，无需补丁 |
| 低 | `lib/session-move.js:331` | 备份恢复失败时的报错不再带备份目录路径（1.3.3 会写「备份暂存于 …」）；备份仍留在 `dsham-move-backup` 下 | 记录；出现时按会话 ID 在该目录下找 |
| 说明 | `lib/workspace.js:653`–`:760` | 缓存重建遇到日志已删的会话时跳过并在内存里记住，用 `sessionPersistence.findLog`（只读，未公开接口）确认；失败带阶段 | 无需修改；DSH 升级时复查 `findLog` |
| 说明 | `lib/client.js` | 新增「复制失败详情」走 `navigator.clipboard.writeText`；`fetch`、`innerHTML`、外链数量不变；`localStorage` 只存「仅看收藏」开关（1.3.3 已有） | 无需修改 |

界面：1.3.5 起设置页页首包了一层卡片（`bg-layer-2`、`border-l1`、16px 圆角）。标题与外链已由补丁隐藏，卡片里只剩一句说明；`archive-settings-header-v2` 去掉卡片外框和内边距。未截图。

本校简化：无新增配置项。

结论：可以内置。补丁三项均已按 1.4.1 重新锁定；真实宿主探针（`tools/probe-archive-runtime.mjs`）需在校园构建上跑。

## 复查：1.8.0（2026-12-12，DSH 0.3.0-rc.1）

审读范围：npm 原包 1.4.1 与 1.8.0 逐文件比对（等同 `npm diff`，跨 1.4.2、1.5.0–1.5.4、1.6.0、1.7.0、1.8.0 九个版本；行号相对 1.8.0 包目录），并对照 rc.1（`bb6cdc38`）与 rc.5 源码核对用到的宿主接口。`lib/client.js` 只做了字符串与关键字比对。

| 等级 | 位置（文件:行） | 问题 | 处理 |
|---|---|---|---|
| 说明 | 全包 | 没有更新器：不访问 npm 源、不起 pnpm、不跑 `plugin add`。`tools/build-campus.mjs` 里的 `updater:false` 仍被接受、已无可关的东西，保留作防回归 | 无需修改 |
| 说明 | `package.json` | engines 与 16 个 peer 放宽到 `>=0.2.2-rc.1 <0.4.0-0`，peer 名单未变（含 `dsh-host-webserver`、`dsh-spill-local`、`dsh-storage-domain`，均由运行时提供）；无运行时依赖、无安装脚本 | 无需修改 |
| 说明 | `lib/index.js`、`cordis.patch.yml` | 逐字节未变：HTTP 路由、配置补丁不变；仍不改第 7 节列出的核心存储条目，收藏仍在自有存储域 `archive_manager_favorites` | 无需修改 |
| 中 | `lib/session-lifecycle.js:57`、`:49`；`lib/host-install.js:12` | 新增：插件改写核心 `ctx.agents.create/resume` 和每个 Agent 的 `send/followup/runMaintenance/steer/inject`，移动期间拒绝恢复或写入；跨目录移动前释放它见到的 Agent 句柄，移动后 `sessionController.resolveAgent`（`:128`）在目标重开并 `workingDirectory.set`（`:139`）。进程内改写核心服务，卸载时还原 | 记录为每次 DSH 升级的复查点；行为与我们的生命周期补丁并存（见下） |
| 说明 | `lib/workspace.js:1239`、`:1263`、`:1368` | 1.7.0 新增「未关联目录的残留会话」诊断与清理：typert 方法，鉴权同 `deleteSession`；只删 DSH 数据目录里的会话（经 `deleteSessionCore`），不碰项目目录；不传路径时只清原目录已不存在的；有活动会话整组拒绝；界面有确认弹窗；空的 `--…--` 桶目录用 `rmdir` 删（`:1358`，非空即失败） | 无需修改 |
| 说明 | `lib/workspace.js:672`、`:802`；`lib/cache-rebuild.js:85`；`lib/session-move.js:34` | 1.8.0 适配 0.3 缓存：0.3 走 `getProjectionsFromCache`、只读 `sessionData.open`（句柄立即关闭）+ `cache.write`，0.2 回退 `cachedSnapshot`/`coldSnapshot`。已对照 rc.1 源码：`write()` 只用 `readonlyView().getStates()`、`id`、`header`、`inheritedEventCount`；`requireTable()`（`:879`、`:951`）在 rc.1 仍在（TS 私有） | 无需修改 |
| 低 | `lib/workspace.js:978` | `publishColdSessionRemoval` 调 `persistence.prepare` 并期望 `{session}`：rc.5 无此方法（空操作）；rc.1 的 `prepare()` 是旧格式历史接口、返回 `{commit}`，会整份解码日志后在 `sessions.enter(undefined)` 抛错，被捕获成告警 | 生命周期补丁替换该段，不再调用；删除后的真正通知是 `api-session/removed` |
| 低 | `lib/session-move.js:117` | zstd 首帧改写仍丢弃首帧里头部之后的内容（上游未修） | 补丁保留首帧其余内容（沿用） |
| 低 | `lib/session-move.js:262`–`:368` | 物理移动仍无根目录约束、符号链接检查、EXDEV 处理 | 补丁沿用我们的安全移动实现，缓存刷新改调上游 `refreshMovedSessionCache` |
| 说明 | `lib/client.js` | `fetch` 目标、`innerHTML`（5 处静态 SVG）、`localStorage`（只存「只看收藏」）、外链（两个项目按钮）数量与 1.4.1 相同 | 无需修改 |

界面：新增卡片（未关联目录残留、rewind 会话进入缓存列表）沿用 `dsham_` 样式与 primitives。页首卡片与大标题仍由 `archive-settings-header-v2` 压平（锚点未变）；外链补丁锚点因压缩变量名改为 `s` 重新绑定。未截图。

本校简化：无新增配置项。

补丁：`archive-settings-links-hidden-v1` 换哈希与锚点；`archive-settings-header-v2` 不变；`archive-local-security-v1` 输入未变（上游未修回环前缀与请求体问题）；生命周期补丁升为 `archive-official-lifecycle-v3`——移动时在上游 `withReleasedSession` 回调内重新读取宿主持有的 Agent，上游没跟踪到的用我们的 `agentLoop.disposeAgent` 释放；删除继续用 `disposeAgent` 拆除（上游仍只 flush+detach，会留下运行中的 Agent），不再调用 `publishColdSessionRemoval`；级联删除保持失败即中止并返回已删子会话 ID（1.7.0 起调用方要用）。依赖 0.3 底座补丁保留 `AgentLoop.disposeAgent`（DSH-0.3.1-PREP 已列）；缺了会让删除或移动带活 Agent 的会话失败（失败即中止，不丢数据）。

发布时间：1.8.0 于 2026-12-12 发布，审读时不足一天，在两周等待期内（最早 2026-12-26），是否提前采用由负责人决定。

结论：可以内置（待负责人对等待期拍板）。真实宿主探针 `tools/probe-archive-runtime.mjs` 已同步锚点，需在 rc.5 与 rc.1 两个校园构建上各跑一次。

## 复审补记（2026-12-13，1.8.0 → 1.8.1）

只改了 `package.json`（版本和开发依赖基线）、更新日志和各语言 README；`lib/`、语言包和 `cordis.patch.yml` 与 1.8.0 逐字节相同。三项检查结论不变，四个构建期补丁照旧适用。来源证明：tag `v1.8.1`，提交 `30834ac5`，与发布包的 sha512 一致。按 2026-12-13 起的规则升级。

## 复审补记（2026-12-14，1.8.1 → 1.8.2）

只改了 `lib/workspace.js`、两份更新日志和 `package.json` 的版本号，`lib/client.js` 等其余文件与 1.8.1 逐字节相同。上游删掉了 0.3 上会报 `TypeError` 的冷会话伪生命周期（本仓补丁自 1.8.0 起就跳过了这条路），并把批量删除的归档集合和工作区记账改成整批写一次、最后统一发移除通知。

安全：没有新的网络、子进程、环境变量、凭据或文件访问，新增的写入只是原有工作区状态写入的合并。界面：无变化。本校简化：无新配置。

补丁：外链、页首补丁输入不变；生命周期补丁换 `lib/workspace.js` 的输入哈希，级联删除的替换体改为接收并下传 `deferred`，子会话也并入同一批记账。来源证明：tag `v1.8.2`，提交 `73862c7a`，与发布包 sha512 一致。按 2026-12-13 起的规则升级（负责人 12-14 同意）。
