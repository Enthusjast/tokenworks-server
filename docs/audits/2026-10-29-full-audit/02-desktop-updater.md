# dsh-desktop 桌面外壳与更新链路正确性审计报告（02-desktop-updater）

- 审计对象：`EduWork/` 仓库（分支 `eduwork-core-027`）
- 审计 HEAD：`a773ae0a`（`git log --oneline -1` → `a773ae0a plugins: titles and descriptions for the bundled core plugins`）
- 审计方式：只读静态审计（读取 / grep / glob / `node --check` 语法检查；未改动任何文件，未执行任何 git 写操作，未联网下载依赖）。
- 范围：`dsh-desktop/`（Go 更新器 / Windows 安装注册 / 主入口）、`dsh-electron/src/`（外壳与更新流程）、`dsh-electron/scripts/`（装配脚本）、`scripts/`（产品装配与运行时补丁、增量包与更新清单生成）。

---

## 一、链路总览（审计基线）

Windows 更新链路（当前主链路）：
1. `dsh-electron/src/product.mjs` 启动时经 `softwareUpdateControl` → `startPortableUpdates`（`portable-updates.mjs`）以 `serve` 模式拉起 Go 生成的 `resources/update/EduWork-Updater.exe`（`cmd/eduwork-updater/main.go`），走 stdin/stdout 行协议通信。
2. Go 侧 `internal/updatecontrol`（Manager）负责 `check/download/schedule/install` 状态机；下载走 `internal/updater`（HTTP+Range 断点续传、SHA-256 sidecar、可选 Ed25519 清单签名、可选 delta）；安装走 `internal/updater/apply.go` 的事务化安装 + 健康握手 + 回滚。
3. 增量包由 `scripts/windows-update-delta.mjs` 生成、`scripts/github-update-manifest.mjs` 发布清单；macOS 走 Sparkle（`mac-sparkle-updates.mjs`），Linux 走 AppImageUpdate/`linux-appimage-updates.mjs`。
4. 退出/重启由 `desktop-exit.mjs` / `lifecycle.mjs` / `desktop-restart.mjs` 协调。

整体上该代码库安全意识很高：URL 白名单校验、ZIP 路径穿越防护、符号链接拒绝、安装互斥锁（installguard）、文件级 SHA-256 + 清单签名、事务 + 备份 + 回滚、健康握手（`health.ok`）、启动阶段 trace 等均存在。以下是静态审计发现的有证据问题。

---

## 二、发现列表

### [严重级：中危] Windows 增量包字段名不匹配：Go 解析 `baseVersion`，发布端写 `fromVersion`，线上 delta 实际全部失效（静默回退全量）

- 文件:行（相对 EduWork 根）
  - `dsh-desktop/internal/updater/updater.go:48-55`（`DeltaArtifact`，`BaseVersion string json:"baseVersion"`）
  - `dsh-desktop/internal/updater/delta.go:59-63`（`deltaIneligible` 用 `d.BaseVersion` 调 `parseVersion`；为空即 `invalid base version`）
  - `scripts/github-update-manifest.mjs:21-25`（发布清单时 delta 项写的是 `fromVersion`/`fromManifestSha256`，从未写 `baseVersion`）
  - 佐证：全仓库仅 `updater.go:49` 一处出现 `baseVersion`；`delta_test.go` 直接以 Go struct 构造 `DeltaArtifact`，不经过 JSON 清单，故单测无法暴露该不匹配。

- 描述与证据
  - Go 侧：
    ```go
    // updater.go
    type DeltaArtifact struct {
        BaseVersion string `json:"baseVersion"`
        ...
    // delta.go
    if _, err := parseVersion(d.BaseVersion); err != nil {
        return "invalid base version"
    ```
  - 发布侧：
    ```js
    // github-update-manifest.mjs
    return {fromVersion:delta.from,fromManifestSha256:delta.fromManifestSha256,
            fileName:delta.name,bytes:delta.bytes,sha256:delta.sha256,url:...,sha256Url:...}
    ```
  - `githubUpdateManifest` 生成的清单同时服务 GitHub 与沿用同一发射器的静态 OSS 渠道（`publish-desktop-candidate.mjs`/`publish-windows-release.mjs` 均引用它）。

- 触发条件/影响
  - 任何带 `deltas` 的 stable 推送被 `check` 拉取后，Go `deltaIneligible` 因 `BaseVersion==""` 返回 `invalid base version` → `delta-unavailable`（`delta.go:50-52`）→ 永远下载全量 ZIP。
  - 影响：增量更新功能在 Windows 端线上从未生效，浪费带宽与下载时间（全量含 4 万+ 文件）；更新方发布的 delta 资产成为死数据（也占用发布空间）。属“功能静默失效”，非安全或数据问题，故定中危（影响带宽/体验/维护成本，且 trace 仅记录 `delta-unavailable`，用户无感知）。

- 修复建议
  - 二选一，并补一条意面测试（用 `githubUpdateManifestBytes` 生成 JSON → `json.Unmarshal` 到 `Manifest` → 断言 `Artifact.Deltas[0].BaseVersion` 与 `FileName` 正确）：
    1) 将发布端字段改为 `baseVersion`（推荐，与 Go 契约一致）；
    2) 或在 Go 侧兼容读取 `fromVersion`（加 `json:",omitempty"` 别名），并校验 `fromManifestSha256` 与安装目录 `RELEASE-MANIFEST.json` 的 SHA-256 匹配（该哈希字段目前 Go 完全没有消费，也应纳入校验）。

---

### [严重级：高危] apply 事务中断后无自动恢复/回滚：可能留下损坏安装，且 `.interrupted-*` 备份永久残留并阻塞后续覆盖安装

- 文件:行（相对 EduWork 根）
  - `dsh-desktop/internal/updater/apply.go:244-261`（事务目录、backup 检测、`.interrupted-*` 改名保留）
  - `dsh-desktop/internal/updater/apply.go:315-343`（备份改名 → 安装新根的重排序窗口，非原子）
  - `dsh-desktop/internal/updater/apply.go:114-127`（`LaunchPendingHelperFor` 把 state 置为 `applying` 且 `InstallOnNextStart=false`）
  - `dsh-desktop/internal/updatecontrol/manager.go:315-347` / `cmd/eduwork-updater/main.go:188-197`（`apply-scheduled` 仅当 `InstallOnNextStart==true` 才触发）
  - `dsh-desktop/internal/installguard/guard.go:69-94`（存在未 `committed` 事务且 backup 非空 → `ErrUpdateActive` 拒绝后续安装器）

- 描述与证据
  ```go
  // apply.go（备份→安装窗口，整体非原子）
  if err := os.Rename(target, backup); err != nil { ... }   // 逐个顶层根改名
  ...
  installed = append(installed, name)
  if err := moveOrCopy(source, filepath.Join(pending.InstallDir, name)); err != nil { ... }
  ```
  以及中断重试分支：
  ```go
  retained := transactionDir + ".interrupted-" + time.Now().UTC().Format("20060102T150405Z")
  if err := os.Rename(transactionDir, retained); err != nil { ... }
  ```
  `LaunchPendingHelperFor` 将状态置 `applying` 后，若进程被强杀（断电/结束任务），`pending-update.json` 停留为 `State:"applying"`、`InstallOnNextStart:false`，下次启动 `apply-scheduled` 分支（`if manager.Status().InstallOnNextStart`）直接短路，**没有任何入口扫描 `transactions/` 并恢复备份**；Electron 侧同样不扫描（全 `dsh-electron` 无对 `transactions/backup` 的恢复/清理逻辑）。

- 触发条件/影响
  - 在“旧根改名至 backup”与“新根全部就位”之间的窗口发生崩溃 → 安装目录缺顶层根（含 `EduWork-Electron.exe`、`resources/`）→ 双击无法启动；无自动回滚。原旧版本备份虽在 `.interrupted-*` 中，但**永远不会被自动恢复**。
  - 重试同一版本时（apply.go:253-258）：旧 backup 被改名旁置，新备份会以“当前（可能为新旧混合的）树”为基准；若第二次又失败，回滚恢复到的是**混合状态而非原始版本**——注释声称 “rollback restores the current files” 属实，但该 “current” 已不是更新前的原安装。
  - `.interrupted-*` 目录不会被清理（成功更新只删当前事务目录，apply.go:386-396），磁盘随每次意外占用增加；且 `installguard.CheckUpdateIdle`（guard.go:86-94）遇到含 backup 的非 committed 事务会一律返回 `ErrUpdateActive`，**一次中断即可让后续覆盖安装（portable 更新器/安装器）持续被拒**，直到人工清理。
  - 影响：更新中断后可能不可自愈、阻塞再次安装、泄漏磁盘 —— 数据可用性风险。窗口本身较短（顶层根数 × 改名延迟），定高危。

- 修复建议
  - 增加启动期（Windows `serve` 与 Wails 启动路径、以及 Electron `apply-scheduled`/`prepare`）的“恢复扫描”：发现 `transactions/<v>/backup` 非空且无 `committed` 标记时，先按备份把安装树还原到完整一致状态，再决定重试或放弃；恢复完成后再标记 `committed` 或删除事务目录。
  - 对 `.interrupted-*` 增加保留周期后的 GC（例如超过 N 天且安装目录已有健康版本的证据后允许清理，且清理前先确认安装树不可再被该备份覆盖）。
  - 为 apply 增加“崩溃注入”测试（在备份/安装各阶段通过环境变量暂停后杀掉进程，重启验证恢复路径），弥补当前 Windows-only 且无崩溃注入的单测盲区。

---

### [严重级：中危] 更新器 `serve` 在 `quit-for-update` 后立即 `os.Exit(0)`，与同批 stdin 请求（启动期的 `apply-scheduled`→`check-updates` 连发）存在 250ms 竞态，可能导致启动失败页闪现 / 更新服务句柄泄漏

- 文件:行（相对 EduWork 根）
  - `dsh-desktop/cmd/eduwork-updater/main.go:141-145`（`RequestExit` 回调）
  - `dsh-desktop/cmd/eduwork-updater/main.go:188-197`（`apply-scheduled` → `InstallNow`）
  - `dsh-electron/src/portable-updates.mjs:97-101`（请求写入 stdin，`call('apply-scheduled')` 后紧接 `call('check-updates')`）
  - `dsh-electron/src/software-update-control.mjs:23-29,45`(启动即 `open(true)`)

- 描述与证据
  ```go
  // main.go
  RequestExit: func() {
      emit(map[string]any{"event": "quit-for-update"})
      time.Sleep(250 * time.Millisecond)
      os.Exit(0)
  }
  ```
  ```js
  // portable-updates.mjs
  if(applyScheduled)await call('apply-scheduled');await call('check-updates')
  catch(error){child.stdin.end();await done;lines.close();throw error}
  ```
  `InstallNow` 在 180ms 后触发 `RequestExit`：服务端在 430ms 内退出；而同一循环里紧接着的 `check-updates` 写入若落在服务端已退出之后，会 EPIPE/无应答 → `call` reject 或 Promise 悬挂 → `startPortableUpdates` 抛错 → `software-update-control open(true)` 抛错 → `prepareDesktop` 失败并走 `showDesktopFailure`。

- 触发条件/影响
  - 仅在“按上次计划在本次启动自动安装”场景（`InstallOnNextStart==true`）触发；窗口约几百毫秒。
  - 影响：Electron 已在 handoff 退出路上，可能短暂弹出启动失败页/日志错误；若 `check-updates` 的 promise 悬挂，`pending` Map 条目泄漏到服务进程退出为止。整体影响偏体验级，但路径脆弱，建议收紧。

- 修复建议
  - `RequestExit` 改为仅 `emit("quit-for-update")` 后交由 Electron 侧关闭 stdin（`portable-updates` 已监听 `child.stdout` 的 event 与 stdin EOF），服务端不再自行 `os.Exit(0)`；或让 `apply-scheduled` 分支在 `InstallNow` 成功后跳过本次连发的 `check-updates`。

---

### [严重级：中危] 健康握手总超时 10 分钟 / 空闲超时 5 分钟后回滚会 `taskkill /T /F` 强杀“已正常启动但尚未确认健康”的新版本进程树

- 文件:行（相对 EduWork 根）
  - `dsh-desktop/internal/updater/apply.go:375-385`（`waitForHealthWithPolicy` 10 分钟/5 分钟空闲）
  - `dsh-desktop/internal/updater/apply.go:621-665`（轮询实现，仅阶段切换被当作 progress，无定期 keepalive）
  - `dsh-desktop/internal/updater/process_windows.go:19-31`（`taskkill /PID <pid> /T /F`）
  - `dsh-desktop/internal/updater/apply.go:224-232`（回滚后重启旧版本）

- 描述与证据
  ```go
  // apply.go
  if err := waitForHealthWithPolicy(command, healthFile, 10*time.Minute, startupIdleTimeout, 200*time.Millisecond, ...); err != nil {
      ...
      if stopErr := stopUpdatedProcess(command); stopErr != nil { ... }
      return rollback(err)
  ```
  `StartupDiagnostics.enter` 只在实际阶段切换时写心跳（`startup-diagnostics.mjs:19-28`），长时间停留在同一 phase 的新版本会被判定为 idle→timeout。

- 触发条件/影响
  - 新版本启动需 >5 分钟无阶段推进（深度迁移、慢盘、杀软卡住、等待用户交互即失败页等）或总时 >10 分钟 → 更新器判定失败 → `taskkill` 强杀新版本进程树并回滚到旧版重启。
  - 影响：用户可能正对着新版本界面/失败页/导入进度，被无提示强杀并切回旧版本；对“正在迁移大数据”的场景体验与数据有影响（迁移进程被杀）。回滚逻辑本身是防御性的，问题是杀进程时机粗暴、无用户缓冲。

- 修复建议
  - 超时前先弹本地提示（“新版本启动较慢，等待/回滚？”）给用户决策；或对迁移阶段允许更长（由 `writeMigrationHealth(…,{phase:'legacy-import'})` 上报的 phase 识别）；`taskkill` 前先尝试温和关闭（发送 WM_CLOSE）再强杀。

---

### [严重级：建议] 下载部分文件的 `.part` 与失败后残留的 `downloads/<version>/` 无清理/GC，跨版本累积泄漏磁盘

- 文件:行（相对 EduWork 根）
  - `dsh-desktop/internal/updater/download.go:128-141`、`359-380`（`tempPath=final+".part"`、`resumableOffset` 保留部分文件）
  - `dsh-desktop/internal/updater/apply.go:386-389`（仅成功应用后删除该版本下载目录，且只删单个文件与其父目录）

- 描述与证据
  ```go
  // download.go
  downloadDir := filepath.Join(config.StateDir, "updates", "downloads", sanitizePathPart(config.Version))
  ...
  tempPath := finalPath + ".part"
  ```
  失败路径 `failDownload` 不清除 `.part`（有意保留用于续传），但没有 TTL/大小上限；用户长期不更新的版本残留部分文件会永久占用。

- 触发条件/影响
  - 网络反复失败、用户取消、磁盘满时，`.part` 与 `downloads/<旧版本>/` 目录不断积累；更新成功路径只清理“当前版本”。磁盘占用缓慢增长（单文件可达数 GB 的部分内容）。

- 修复建议
  - 启动 `serve` 时对 `updates/downloads/` 做 GC：保留最近 N 个版本 / 超过 M 天或大小上限的 `.part` 与空目录删除（注意保留可用于断点续传的有效 `.part` —— 通过 `resumableOffset` 校验）。

---

### [严重级：建议] `repo` 分页发现开发版：当 GitHub 恰好返回每页满 20 条且总量为 20 的倍数时无法收敛

- 文件:行（相对 EduWork 根）
  - `dsh-desktop/internal/updater/github.go:222-254`（`discoverGitHubRelease` 最多扫 10 页，`len(releases)<20` 作为终止条件）

- 描述与证据
  ```go
  for page := 1; page <= 10; page++ {
      ...
      if len(releases) < 20 { ... return best, nil }
  }
  return githubRelease{}, errors.New("GitHub 版本列表过长，请发行方归档旧开发版")
  ```
  若某页恰满 20 条且下一页为空，循环在第 11 页才会因 `len(releases)<20` 结束——但循环上限是 10 页，故 ≥10 满页或边界情况会误报“列表过长”。实际 200 个开发版tag才可达，影响极小。

- 触发条件/影响
  - 仅当仓库开发版 tag 积累到约 200 个时，开发渠道检查会持续失败；属边界健壮性问题。

- 修复建议
  - 增加“下一页为空即终止”的判断（在请求前探测或对空页提前结束），并把“超过 10 页”作为真正的错误保留。

---

### [严重级：建议] 更新/启动期间会重建“开始菜单”快捷方式，恢复用户主动删除的快捷方式（与桌面快捷方式“删了就不重建”的策略不一致）

- 文件:行（相对 EduWork 根）
  - `dsh-desktop/internal/winsetup/winsetup_windows.go:51-71`（`Register`：版本/图标变化即 `refresh`，开始菜单 .lnk 不存在也重建）
  - 对比：桌面快捷方式 `existingOnly=true`（`winsetup_windows.go:73-81`、`createShortcut` 的 `EW_EXISTING` 检查）

- 描述与证据
  ```go
  refresh = refresh || oldVersion != app.Version || oldIcon != icon
  ...
  if _, err := os.Stat(link); err == nil && !refresh { return nil }
  if err := createShortcut(link, ...); err != nil { return err }
  ```
  每次应用内更新后版本变化 → 自动重建开始菜单 .lnk；而桌面快捷方式被设计为“用户删除后不再出现”。行为不一致，且每次启动都写注册表（`registerWindowsInstallation` 由 `product.mjs:371` 每启动调用）。

- 触发条件/影响
  - 用户删除开始菜单快捷方式后，任何一次更新（或版本/图标变化）都会让快捷方式“复活”；隐私/整洁类小困扰，非安全风险。

- 修复建议
  - 对开始菜单快捷方式也采用与桌面一致的所有权判断（更新仅刷新指向本安装的已有 .lnk，不重建被删除的），或将“重建仅当首次注册/升级到新安装路径”作为显式策略。

---

### [严重级：建议] `copyFileReplace` 采用“先删目标再 rename”，替换窗口内目标缺失、非原子

- 文件:行（相对 EduWork 根）
  - `dsh-desktop/internal/updater/apply.go:784-812`

- 描述与证据
  ```go
  defer os.Remove(name)
  ...
  _ = os.Remove(target)          // 忽略移除失败
  return os.Rename(name, target)
  ```
  该方法被 `copyTree` → 回滚恢复 与 顶层根安装回退路径使用。删除与改名之间目标短暂缺失；若进程恰好在此被杀，该文件既无新内容也无备份一致性（回滚时会再次尝试但只能基于已有备份）。Windows 上对运行中/被占用文件先删会静默失败后 rename 报错，由上层回滚兜底。

- 触发条件/影响
  - 与“中断 apply 无自动恢复”叠加时放大数据不一致风险；单独看影响小（上层回滚重试 15s）。

- 修复建议
  - 优先使用带 `REPLACE_EXISTING` 的原子替换（Go `os.Rename` 在 Windows 上不可直接覆盖 → 可先改名旧文件为 `.old` 再 rename，失败时恢复）；或用 `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`。

---

## 三、已确认的关键正向控制（供回归参照，不列为缺陷）

- 下载→校验→激活是“先 hash 通过再 rename 成 final”，断点续传含 `Content-Range` 严格校验与坏前缀整文件重试（`download.go`）。
- 解压全程做路径穿越/单根目录/无符号链接/类型校验，安装前先核对外层 ZIP 与每文件 SHA-256，未声明文件拒绝（`apply.go:407-533`）。
- 安装事务使用 installguard 全局互斥（Windows CreateMutex/Unix flock），目标顶层根不做符号链接跟随（`os.Rename` 直接移走链接本身），delta 复用文件用 `EvalSymlinks`+`pathInside` 防逃逸（`delta.go:84-118`）。
- GitHub 客户端剥离 Cookie/Authorization 并对重定向主机白名单化（`github.go:85-114`）；清单签名（静态渠道 Ed25519）在 `Check` 阶段强制（`signature.go`）。
- 退出各阶段耗时记录：`desktop-exit.mjs`、`updater/update_trace.go`（`update-trace.jsonl`）、`startup-diagnostics.mjs` 均留痕。
- DMG 清理已改后台进行且带图像身份/签名校验（`installer-cleanup.mjs:106-147`），非安装路径不会误删。
- 产品装配/运行时补丁脚本（`assemble-pinned-dsh-source-product.mjs`、`prepare-pinned-dsh-product.mjs`、`native-*.mjs`）hash/断言覆盖完整，属构建期非运行时路径。

---

## 四、新增发现统计

| 严重级 | 数量 | 内容 |
|---|---|---|
| 高危 | 1 | apply 中断后无自动恢复/回滚 + `.interrupted-*` 阻塞后续安装与磁盘泄漏 |
| 中危 | 3 | delta 字段名不匹配导致线上增量失效；`serve` quit-for-update 退出竞态；健康超时强杀进程树 |
| 建议 | 4 | `.part`/下载残留无 GC；GitHub 分页边界；开始菜单快捷方式重建不一致；`copyFileReplace` 非原子替换 |

（未把“已知测试失败”（Windows-only 跳过 apply 事务测试、Mac 上失败的事务测试）重复计为新缺陷，仅在“未能静态验证清单”中列为盲区。）

---

## 五、未能静态验证清单（需真机构建/运行验证）

1. **Go 层更新事务在 Windows 真机端到端行为**：`go vet` 因离线环境缺 `golang.org/x/sys` 模块而无法运行（GOPROXY=off 下 `module lookup disabled`）；本环境只读沙箱无法写默认 go-build 缓存。请在有网络/完整模块缓存的 CI 中跑 `go vet ./dsh-desktop/...` 与 `go test ./dsh-desktop/internal/updater/...`。
2. **Windows 真机 apply 崩溃注入**：建议新增“备份/安装各阶段断电/杀进程后重启”测试，验证第二节“高危”项建议的恢复路径是否缺失（当前 `TestApplyPending*` 在非 Windows 上 skip，且无崩溃注入）。
3. **delta 字段名不匹配的线上验证**：抓取一次真实推送的 `update-windows-amd64.json`，核对 delta 项字段名；建议先按“修复建议”补单测再发版。
4. **quit-for-update 竞态的时序复现**：需在慢机器上复现“按计划安装→启动即退出”场景，观察是否有启动失败页闪现。
5. **macOS Sparkle / Linux AppImage 更新链路**：本审计为 Windows 侧重；Sparkle `sparkle.node`、AppImageUpdate 工具与 OSS 静态源（`id.ustc.edu.cn/tokenworks/updates/`）需在对应主机原生验收（`docs/MACOS_UPDATES.md` 流程）。
6. **`apply` 更新后 `registerWindowsInstallation` 与注册表/快捷方式写入在真实环境的行为**（含“用户删除开始菜单快捷方式后更新是否复活”）需真机确认。

7. **delta 字段名不匹配的适用性修正（父代理交叉验证）**：本节“二、发现”第一条中危在本仓库（EduWork）视角成立，但**只适用于公版 GitHub 发布渠道**（`scripts/github-update-manifest.mjs:23` 写 `fromVersion`）。词元工坊实际发布不走 GitHub（见 tokenworks/docs/upstream/UPSTREAM-GAPS.md:53），其 OSS 静态渠道链路 `tokenworks/tools/update-source.mjs:100` 与 `ci/build-windows-delta.ps1`/`tools/delta-metadata.mjs` 写的是 `baseVersion`，与 Go 更新器 `updater.go:49` 的 `json:"baseVersion"` **一致**；且 `tokenworks-updates` 线上 `latest-windows-amd64.json`（0.2.105）实测 delta 字段就是 `baseVersion`（5 条）。因此词元工坊的 delta 字段匹配、功能链路疑似正常（真机增量生效仍建议验证一次）。若未来复用 `github-update-manifest.mjs` 发公版 GitHub 更新，须先统一字段名或加 Go 侧兼容（详见 00-cross-verification-notes.md）。
