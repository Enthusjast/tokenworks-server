# dsh-rewind-plugin 0.19.1

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/dsh-rewind-plugin/`（行号相对该目录）。装配：`assembly.json` 的 `bundles` 含 `dsh-rewind-plugin`；config 由分发预置 `{"autoCleanupEnabled": true, "autoCleanupMaxAgeDays": 30}`（`EduWork/config/distributions/generic.json` patches、产品 `composition.json` 同值）。`lib/index.js` 3,077 行、`lib/client.js` 2,046 行为可读源码（非压缩）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:737` | 快照目录正确落在数据目录：`this.root = root ?? join(resolveDshHome(opts?.dshHome), SNAPSHOT_DIR_NAME)`，`SNAPSHOT_DIR_NAME = "rewind-snapshots"`（`:267`），路径解析来自 `@deepseek-ai/dsh-home-paths`（`:266`）；桌面外壳把 `DSH_HOME` 设为数据目录（`EduWork/dsh-electron/src/product.mjs:216`、`desktop-paths.mjs:40` 的 `join(dataRoot,'dsh')`），分发未覆盖 `snapshotDir` | 无需修改 |
| 说明 | `lib/index.js:376` | 会话目录名净化：`safeSessionId` 把非 `[a-zA-Z0-9._-]` 换成 `_`，`..`/`.` 变成 `session`；备份/链接引用另有白名单正则（`isSafeBackupRef` `:641`，拒绝绝对路径、`\`、`..`；`isSafeLinkRef` `:637`） | 无需修改 |
| 说明 | `lib/index.js:1400` | 还原路径不来自模型或用户输入：`planRestore`（`:1085`）只对「本会话 `write`/`edit` 记录过的路径」（`TRACKED_TOOLS` `:2369`，仅这两个工具；shell 改动不跟踪）做差异比对，`applyActionToDisk` 只写这些路径；符号链接/硬链接一律跳过（`:1099`），父目录被替换则跳过（`parentStillMatches` `:618`、`:1401`）；写回是原地写（保留 inode），失败有日志与磁盘对账 | 无需修改 |
| 低 | `lib/index.js:1412` | 恢复会 `mkdir(dirname(path), {recursive:true})` 再写回原路径（`:1412`–`:1422`）。插件自身不做「工作区内」收敛：记录路径的范围取决于当时 `write`/`edit` 工具的沙箱边界。若用户切到危险全权访问、模型写过工作区外，回退也会写工作区外 | 保持默认沙箱策略；如要更保守，可在产品层配 `fileCheckpointingEnabled` 之外再加工作区根校验（需 fork） |
| 中 | `lib/index.js:2239` | **「关闭自动清理」会被分发默认值顶回去**。保存时若值等于插件默认（`DEFAULT_CLEANUP_CONFIG.enabled = false`，`:2227`）就 `clear.push("autoCleanupEnabled")`（`:2239`）即删掉用户覆盖项，回落到分发配置的 `autoCleanupEnabled: true`——用户关不掉 30 天自动清理，设置页看起来也仍是开着 | 修法二选一：① 分发不预置 `autoCleanupEnabled`，改由产品说明告知（默认为关）；② 加构建期补丁，让保存 `false` 时写 `false` 而不是删覆盖项 |
| 说明 | `lib/index.js:1901` | 清理范围受限：`pruneStale` 只在快照根下按目录 mtime 删除、跳过当前会话（`:1933`）、支持 `dryRun`；`clearSession`（`:2060`）需显式 `--current --apply`；单个会话最多保留 100 组锚点（`MAX_ANCHOR_GROUPS` `:277`，`:1785` 删整组目录）。删除的都是快照，不动用户文件 | 无需修改 |
| 说明 | `lib/index.js:2958` | `/snapshot-auto-cleanup` 的 `run` 默认 dry-run（`:2822`，需 `--apply` 才删）；`on/off/max-age` 走设置写入；自动清理由 `maybeRunAutoCleanup`（`:2745`）在 `user/message` 与 `tools/post-execute` 触发，`autoSweepChecked` 只跑一次、间隔 24 小时（`AUTO_SWEEP_INTERVAL_MS` `:2248`），状态存 `<DSH_HOME>/snapshot-cleanup-last-sweep.json`（`:2250`）。**自动清理无二次确认**，会静默让旧会话失去文件回退能力 | 产品层已选择开启，建议在设置页说明「30 天未活动的备份会被自动删除」 |
| 说明 | `lib/index.js:2640` | 回退不是静默写盘：`executeRewind` 先 `agent.cancel` 让会话空闲并丢弃 steering（`:2649`、`:2655`），再以 `session.append("user/message", marker, {surfaceOp:{op:"replace"}, sourceEventSeqs})`（`:2668`）追加「隐藏并替换」标记，会话日志从不重写；`mode === "both"` 才还原文件（`:2679`） | 无需修改 |
| 说明 | `lib/index.js:2549` | 客户端 RPC 通道 `/dsh-rewind` 只有 `preview`、`candidates` 两个只读端点，且要求 `agents.get(sessionId)` 命中已挂载会话；回退本身必须经 `/rewind` 命令由用户发起（`:2930`），RPC 不能触发写操作 | 无需修改 |
| 说明 | 全文件 | 无网络、无子进程、无凭据：`lib/index.js`/`lib/client.js` 无 `fetch`、WebSocket、`child_process`、`process.env`、`eval`/`new Function`、自更新器；无运行时依赖。客户端唯一浏览器存储是调试开关 `localStorage` 键 `dsh-rewind.debug`（`lib/client.js:785`），只存日志过滤表达式 | 无需修改 |

看过的文件：`package.json`、`cordis.patch.yml`、`SECURITY.md`、`lib/index.js`（快照存储、路径策略、还原、清理、命令与钩子全路径）、`lib/client.js`（设置页、回退弹窗、日志、样式表）。

## 界面一致性

未截图（未运行应用）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:1744` | 设置页用 primitives：`SettingsFormModel` + `SettingsForm` + `Switch`（`:1782`、`:1799`）+ `SettingsValueField`（`:1808`） | 一律用 primitives 的控件 | 已合规 |
| `lib/client.js:1767` | 开关改动后用底部「保存」按钮统一提交（`SettingsForm` 的 `onSave`/`onDiscard`） | 开关切换即保存；输入类用一个保存按钮 | 开关改成即时写入；或把开关与数字字段拆成两种保存方式（后端 `settings.mutate` 已支持单字段） |
| `lib/client.js:1809` | `cleanupEnabled ? SettingsValueField(…) : null`——打开「自动清理」时新增一行「最大保留天数」，下方内容向下移位 | 勾选、展开不能让其他控件移位 | 该行常驻并置灰（`disabled`），或收进「高级选项」 |
| `lib/client.js:191` | 弹窗/按钮为 `document.createElement` 自绘（`:519`–`:560`、`:662`–`:675`），但样式全部取 `--dsw-alias-*` 与 `--dsw-specific-menu`、`--dsw-elevation-prominent`、`--dsw-radius-*`；无硬编码色值（全文件仅 27 处 `--dsw-alias`、零 `#hex`/`rgb()`） | 一律用 primitives；颜色只用 alias 变量且深浅色可读 | 颜色与排版已合规；控件如需统一，上游包，需 fork 或构建期补丁 |
| `lib/client.js:525` | 回退前先请求 `preview` 展示影响（`:544`–`:555`），再用「确认回退」按钮（`popover.confirm`，`:525`）提交，文案含路径与条数 | 写操作要有确认 | 已合规 |

## 本校简化

- 可预填：已预填 `autoCleanupEnabled: true`、`autoCleanupMaxAgeDays: 30`（分发 patches）。其余（`maxFileBytes` 8 MiB、`maxAnchorGroups` 100、`autoSweepIntervalMs` 24h、`fileCheckpointingEnabled` 开）走插件默认，无需用户填。
- 可从登录信息获得：无。快照与还原都在本机，不涉账号、服务器或令牌。
- 用户剩余步骤：无必填。可选：在「设置 → 插件 → Rewind」关掉文件备份或调自动清理天数（后者当前有上文缺陷，修好前关不掉）。

## 结论

一句话：修改后内置——快照落数据目录、还原路径封闭、回退有确认且清理默认 dry-run，但必须先修掉「关闭自动清理回落到开启」这处配置语义，否则设置页的开关对师生是假的。

## 2026-11-12 复审（0.22.1，DSH 0.2.2-rc.2）

上文针对 0.19.1，行号和「RPC 通道」「锚点」等描述已不适用。0.22.1 的变化、保留和新增的适配、已做和未做的检查记在 `edition/plugins/dsh-rewind/NOTICE.md` 的「Re-review (2026-11-12, DSH 0.2.2-rc.2)」。要点：

- 快照改为每条用户消息一个检查点，旧快照不再读取。
- 上游去掉救援副本和恢复日志；本仓补丁在还原前保留当前文件的副本，并在文件还原失败时不改动对话。
- 预览和候选列表改走官方的 HTTP 路由注册，只读、需要登录态。
- 「关闭自动清理被顶回」的缺陷仍在，补丁继续适用。
- 界面一致性（设置页保存方式、展开移位）没有重新评估，等测试包。

## 2026-11-20 复审（0.23.0，DSH 0.2.2-rc.5）

审读 npm 发布的 0.23.0（provenance 指向 tag `v0.23.0`、commit `ea222dc4`），对照已内置的 0.22.1；0.22.2 只修了 Firefox 下面板位置。详细记录见 `edition/plugins/dsh-rewind/NOTICE.md` 的「Re-review (2026-11-20, DSH 0.2.2-rc.5)」。要点：

| 等级 | 位置 | 问题 | 处理 |
|---|---|---|---|
| 中 | `lib/index.js` `RewindEngine.commit` | 上游先写对话标记再还原文件，文件还原失败时对话已回退、所选消息不能重试 | `rewind-official-runtime-v3` 改为先还原文件，有失败就不写标记、返回错误；已还原的文件照常刷新观测。宿主探针覆盖 |
| 说明 | `POST /api/dsh-rewind/v1/commit` | 回退执行从隐藏命令 `/rewind-plugin` 改为 HTTP 写路由 | 走官方 `connection.fetch.register`；探针确认未登录 401、跨站来源被拒、过期 `headSeq` 返回 409 且不改动 |
| 低 | `lib/client.js` `runRewindAndFill` | 失败提示只显示「回退未能完成」，不列出失败的文件；提交请求 8 秒超时，慢的还原可能已完成却提示失败 | 记入待验；失败文件写入宿主日志，当前文件副本在 `pre-restore/` |
| 说明 | 快照存储 | 格式仍为 3，0.22.1 写的检查点和 `pre-restore/` 可直接使用 | 已用 0.22.1 写入、适配后的 0.23.0 还原验证 |
| 说明 | `uiOwner`、`data-dsh-rewind-claim` | 页面声明接管时隐藏插件按钮；官方 0.2.2-rc.5 和本仓都不设置 | 无需修改 |

- 无新增网络、子进程、环境变量、`eval`、运行时依赖或安装脚本；peer 与 `engines.dsh` 不变。
- 「关闭自动清理被顶回」的缺陷仍在，`rewind-cleanup-switch-v1` 继续适用，只更新输入哈希。
- 界面：新增的只是错误提示文案（8 种语言），沿用原有弹窗和提示样式；设置页未变，原有的保存方式、展开移位问题仍未重新评估。
- 本校简化：无新增需要预填的配置；`uiOwner` 保持默认。
- 待测试包确认：回退按钮与弹窗、图片回填、错误提示、超过 8 秒的还原。

## 2026-12-12 复审（0.28.0，DSH 0.3.0-rc.1）

审读 npm 发布的 0.28.0（provenance 指向 tag `v0.28.0`、commit `1d6a9cad`），用 `npm diff` 对照已内置的 0.23.0（跨 0.24.0–0.28.0），并对照官方 rc.1 源码（`bb6cdc38`）核对宿主接口。0.28.0 只支持 `>=0.3.0-rc.1 <0.4.0-0`，是换内核的前提。详细记录见 `edition/plugins/dsh-rewind/NOTICE.md` 的「Re-review (2026-12-12, DSH 0.3.0-rc.1)」。

### 一、安全审计

| 等级 | 位置 | 问题 | 处理 |
|---|---|---|---|
| 中 | `lib/index.js:1194` `RewindEngine.commit` | 上游仍先写对话标记再还原文件 | `rewind-official-runtime-v4` 按新代码（`readLog`/`messageId`）重做，先还原、有失败不写标记；单元测试覆盖顺序 |
| 低 | `lib/index.js:1327` `applyPatchPaths` | 新增跟踪 `apply_patch`，路径取自补丁头（含 `Move to`），范围比以前大 | 与 `write`/`edit` 同样经 `fs.resolve` 和 `processPathFromHostPath` 过滤；远程执行主机（`exec.host`）的调用不跟踪（`:1364`）；还原代码与 0.23.0 逐字相同，父目录、链接、8 MiB 检查及本仓 11-26 加固都还在 |
| 说明 | `lib/index.js:1470` | 预览/提交可用 `messageId` 代替 `seq`，两者只能给一个 | 只在已挂载会话内查找；路由仍由 `connection.fetch.register` 注册，rc.1 中仅已登录的本机用户可达，其余 403 |
| 说明 | `lib/client.js:2808`、`:2854` | `/rewind`、`/undo` 改为客户端命令（先选消息，再选模式，可连文件一起还原）；新增页面服务 `dshRewind`，别的页面插件可借它打开回退弹窗 | 打开弹窗仍需用户确认才提交；只读调用 `remote.commands.list` 避开重名命令 |
| 说明 | `lib/index.js` | 宿主不再注册 `/snapshot-auto-cleanup`，也去掉了会把「关闭自动清理」删成默认值的写入器 | `rewind-cleanup-switch-v1` 退役，改为构建期守卫：上游若恢复该写入器则构建失败 |
| 说明 | 快照 | 存储格式仍为 3，DSH 会话格式在 0.2.2-rc.5 与 0.3.0-rc.1 都是 4 | 0.23.0 写的检查点应可读；本次未用真实旧快照验证（不在本机执行下载的旧包），待测试包确认 |

- 无新增网络、子进程、环境变量、`eval`/`Function`、`innerHTML`、运行时依赖或安装脚本；浏览器存储仍只有调试开关。
- 自动清理不再按 24 小时间隔记状态文件，改为每次插件启用后跑一次（开启时）。
- 0.28.0 于 2026-12-12 当天发布，在「两周等待」内；等待期外最新的 0.26.0 只支持 DSH 0.2.x，没有可替代的版本。**是否现在取用交负责人决定。**

### 二、界面一致性

未截图（rc.1 应用未运行）。

- 消息上的回退按钮改挂官方 `conversation.chat.user-actions` 列表槽，与复制等按钮同排，不再替换官方用户行；rc.1 给每个列表项包一层 `[data-slot-item]`，按钮的对齐与间距要在测试包里看。
- 插话中消息的回退按钮仍靠 DOM 定位（`[data-pending-steering]` 行内最后一组按钮），rc.1 中该属性存在；位置要实看。
- 弹窗定位从 CSS anchor 改为脚本计算，颜色仍只用 `--dsw-alias-*`；不依赖 CSS Modules 类名，rc.1 的类名格式变化不影响。
- `/rewind` 菜单行有本地化标题、说明和图标（8 种语言）。设置页未变，原有的保存方式、展开移位问题仍未处理。

### 三、本校简化

- 分发预置不变：`autoCleanupEnabled: true`、`autoCleanupMaxAgeDays: 30`；`autoSweepIntervalMs` 已被上游删除，本仓本来就没设。
- 现在设置页关掉自动清理会被如实保存（上游已修），不再需要补丁。
- 无新增需要用户填写的配置；`uiOwner` 保持默认。

### 待测试包确认

回退按钮位置、`/rewind` 选择器与带文件的回退、插话消息回退、图片回填、设置页、0.23.0 快照升级后还原、宿主探针（`tools/probe-rewind-runtime.mjs`，需 rc.1 运行时）。
