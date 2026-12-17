# dsh-desktop 工作区全面代码审计报告

- 审计时间：2026-10-29
- 审计对象：`F:\git.ustc.edu.cn\dsh-desktop` 三个工作副本
  - `EduWork` @ `eduwork-core-027`（HEAD `a2cb9909`，0.4.9，与 tokenworks/core.lock.json 锁定一致）
  - `tokenworks` @ `main`（HEAD `e76d85ba`，VERSION 0.2.105）
  - `tokenworks-updates` @ `main`（HEAD `e4f773a`，0.2.105）
- 审计方式：代码更新后对最新 HEAD 做只读静态审计 + 实测验签/哈希交叉验证 + 派发 5 个专项子代理并行深挖；未修改任何仓库文件。
- 结论分级：高危（需尽快处理 / 潜在数据损坏或安全）、中危（功能失效 / 明显缺陷）、建议（加固 / 治理）。

## 总体结论

当前代码**总体质量高**：更新/签名信任链经实测验签完好（Windows/Linux 清单、内容配置 feed 全部通过），凭据扫描零命中，CI 无硬编码密钥，依赖锁与安全公告覆盖在位且与锁文件哈希一致，版本文档一致性检查实证通过。**未发现凭据泄漏或可被利用的安全漏洞**。

风险集中在**桌面更新链路的健壮性**上：1 个高危（更新事务中断后无自动恢复）、2 个中危（更新器退出竞态、健康超时强杀进程树）。另有依赖治理、更新源维护、CI 等若干中危/建议项。

| 严重级 | 数量 | 主要方向 |
|---|---|---|
| 高危 | 1 | 桌面更新：apply 事务中断后无自动恢复/回滚 |
| 中危 | 4（其中 1 条经交叉验证修正为仅公版 GitHub 渠道风险，词元工坊有效 3） | 桌面更新：退出竞态、健康超时强杀；CI 发布页附件不比对构建记录 |
| 建议 | 20 | 更新源 CRLF、邮件攻击面、错误上报服务端同步、依赖治理、CI 等 |

> 注：各专项报告在 `audit-reports/` 下（01-security、02-desktop-updater、03-dependencies、04-update-feed、05-ci-release）。

## 已完成的交叉验证（我方复核，独立于子代理）

| 验证项 | 结果 |
|---|---|
| 02 高危行号在最新 HEAD 复核 | `apply.go:253-261`、`main.go:142-145` 逐字一致，结论成立 |
| installguard 机制复核 | `guard.go:79-93` 对非 committed 且有 backup 的事务返回 `ErrUpdateActive`，支撑 02 高危 |
| taskkill 复核 | `process_windows.go:19-31` 仅在健康握手超时后的回滚路径触发，有 15s 上下文超时，02 中危成立 |
| 02「delta 字段不匹配」适用性修正 | 仅公版 GitHub 渠道（`github-update-manifest.mjs` 写 `fromVersion`）；词元工坊实际链路 `update-source.mjs:100` 写 `baseVersion`，与 Go `updater.go:49` 一致；线上清单实测为 `baseVersion`。词元工坊 delta 字段匹配（见 00-cross-verification-notes.md） |
| 新增三个运行时补丁（a2cb9909）| patch-oidc-panel / patch-mail-password-label / patch-archive-links 均带 `beforeSHA256` 锚点 + 版本断言 + 唯一锚点检查 + 单测，安全良好 |
| dsh-mail 0.2.3 内部依赖 | 实证 `nodemailer 10.2.1`、`mailparser 3.12.4`，高于 R8 要求，10-24 旧审计闭环 |
| 更新源 CRLF 隐患 | 实证工作树 CRLF（0D 计数 61）vs blob LF，`.gitattributes` 缺失，T1 成立 |
| 更新源 sidecar 一致性 | stable 0.2.105 完整包 + 5 条 delta 的 `.sha256` 全部存在且与清单哈希匹配 |
| `check-release-docs.mjs` 实证 | 运行 `node tools/check-release-docs.mjs` 通过（0.2.105 文档一致），佐证 03/05 |
| CI check 作业 | `.gitlab-ci.yml:41,50-51` 串联版本文档检查 + 双份回执审计，能拦回执/文档不一致 |
| appcast.xml | 0.2.105 mac 完整包 + 4 条 delta 均带 `sparkle:edSignature`，URL 与 .sha256 对应 |

## 各专项摘要

### 安全与凭据（01）— 高危 0 / 中危 0 / 建议 5
- 信任链实测验签全部通过：随包公钥验签 0.2.105 全部 6 份 Windows/Linux 清单 `.sig`、内容公钥验签 v1/v2 全部 4 份内容 feed。
- 三仓库凭据扫描零命中；CI 无硬编码密钥；随包仅有更新公钥。
- 建议：T1 tokenworks-updates 缺 `.gitattributes`（Windows 检出 CRLF 有验签断链隐患）；T2 真实 OIDC public clientId 明文在更新源仓库内容包（合规，需保持仓库私有）；T3 邮件助手随 0.2.105 默认启用（有完备补偿，依赖已修复）；T4 错误上报新 reason 形态需服务端同步；T5 Linux 双前缀语义记录。

### 桌面外壳与更新链路（02）— 高危 1 / 中危 3 / 建议 4
- 【高危】apply 事务中断后无自动恢复/回滚，`.interrupted-*` 永久残留并阻塞后续覆盖安装（`internal/updater/apply.go`）。
- 【中危】更新器 `serve` quit-for-update 后立即 os.Exit 与连发的 check-updates 存在竞态（`cmd/eduwork-updater/main.go:141-145`）。
- 【中危】健康握手 10min/5min 超时后 `taskkill /T /F` 强杀启动慢的新版本进程树（`apply.go:621-665`）。
- 【中危】（**本报告修正，见下**）delta 字段名不匹配仅影响 EduWork 公版 GitHub 渠道；词元工坊实际链路字段一致。
- 建议：`.part`/下载残留无 GC、GitHub 分页边界、开始菜单快捷方式重建不一致、copyFileReplace 非原子。

### 依赖与锁治理（03）— 高危 0 / 中危 0 / 建议 4
- LOCK.json 声明的锁文件 SHA256 与 npm-runtime 实际一致；8 项安全公告覆盖在锁中全部解析到修复版（zod 4.6.6、undici 8.12.2、fast-uri 3.1.9、source-map-js 1.2.2、http-cache-semantics 4.3.0、vite 8.3.3 等）；Electron 锁定 44.5.1；社区插件锁齐备。
- core.lock.json commit 与 EduWork HEAD 对齐（a2cb9909 = 0.4.9），VERSION/README/发布说明一致，`check-release-docs.mjs` 实证通过。
- 建议：D1 LOCK.json 中 `pnpmLockSHA256` 指向不存在的 pnpm-lock.yaml；D2 上游合并后安全覆盖靠人工核对、无 CI 断言；D3 邮件插件内部打包依赖版本需持续跟踪上游；D4 dsh-literature 锁缺 license/baseline 字段。

（04 更新源一致性、05 CI 发布流水线见子报告，待并入。）

### 更新源与签名一致性（04）— 高危 0 / 中危 0 / 建议 4
- 全部离线验签通过：6 份 Windows/Linux 清单 `.sig`（stable/development × 双前缀）用随包公钥验签通过；4 份内容配置 latest.json（v1/v2 × stable/development）payload 用内容公钥验签通过，channel/revision/issuer 与 plan.json 一致（v2 rev4 /oidc，v1 rev3 /doc/oidc）。
- 254 个发布 artifact 与 `.sha256` sidecar 双向 0 缺失，nginx 跳转表 254 条路由一一对应；zsync 离线哈希与清单一致；appcast.xml 结构完整（6 个 enclosure 均带 edSignature + sidecar）。
- 渠道隔离无违规：dev 内容未混入 stable；development 完全镜像 stable 属 update-source.mjs 既定设计。
- 建议：U1 development 渠道镜像 stable 缺说明；U2 仓库无 `.gitattributes`（CRLF 隐患，与安全 T1 同源）；U3 内容旧源 v1 留档 rev3 需注明；U4 0.2.13 无 Linux 包属该版发布范围，非缺陷。

### CI / 构建 / 发布流水线（05）— 高危 0 / 中危 1 / 建议 3
- 凭据处理强：签名私钥经管道 stdin 不落盘、Job 令牌 finally 清理、CI 无硬编码密钥、签名作业 YubiKey 触摸 + 弹窗门控、keychain 令牌由负责人使用。
- 发布防篡改强：云盘校验值必须与「只读令牌取回 CI 构建记录」一致（防 Runner 凭据改写），更新源推送前人工确认，发布前强制更新源仓库在 main 且干净。
- check 作业串联版本文档检查 + 双份源码回执 + 插件测试 + Go 单测，实证通过。
- 中危 P1：发布页附件（exe/dmg/AppImage）创建时不与 CI 构建记录比对哈希（仅更新源 zip 路径比对），云盘被改写时发布页可能挂到非预期文件；建议扩展只读比对。
- 建议：P2 upload-release 只对 .sha256 回读校验、完整包不校验；P3/P4 Mac 与 Linux 在 tag 流水线 allow_failure、release.sh 静默跳过导致渠道覆盖不全。

## 最终统计汇总（合并五个专项 + 父代交叉验证）

| 来源 | 高危 | 中危 | 建议 |
|---|---|---|---|
| 01 安全与凭据 | 0 | 0 | 5 |
| 02 桌面外壳与更新器 | 1 | 3（其中 1 条经交叉验证修正适用性后为公版渠道风险） | 4 |
| 03 依赖与锁治理 | 0 | 0 | 4 |
| 04 更新源与签名 | 0 | 0 | 4 |
| 05 CI 与发布 | 0 | 1 | 3 |
| **合计** | **1** | **4（有效 3）** | **20** |

注：02 的「delta 字段名不匹配」中危经我方交叉验证，词元工坊实际 OSS 发布链路字段一致（`baseVersion`），该项仅剩余公版 GitHub 渠道风险，故有效中危按 3 计（详情见 00-cross-verification-notes.md 与 02 报告附注）。
