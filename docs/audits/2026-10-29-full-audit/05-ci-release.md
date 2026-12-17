# CI / 构建 / 发布流水线审计（05-ci-release）

- 审计对象：`tokenworks`（main，HEAD `e76d85ba`）与 `EduWork`（eduwork-core-027，HEAD `a2cb9909`）
- 审计方式：只读静态审阅（父代主动接管）。已通读 `.gitlab-ci.yml` 全文、`ci/release.sh`、`ci/codesign.ps1`、`ci/upload-release.ps1`、`ci/checkout-core.ps1`、`ci/build-windows-delta.ps1`、`tools/check-release-docs.mjs`、`tools/update-source.mjs`、`tools/delta-metadata.mjs`、`deploy/validate-update-map.py`；并引用 01-security（凭据）、03-dependencies（锁）、04-update-feed（更新源）专项的已核实结论。未运行/触发任何 CI 作业，未修改任何仓库文件。

## 结论摘要

流水线整体设计**审慎且安全**：密钥不落盘、云盘可被 Runner 凭据改写时已用「只读令牌取回 CI 构建记录比对」做防篡改交叉校验、签名作业有人工触摸 YubiKey/弹窗门控、发布有 tag 门控与人工确认。check 作业能拦住回执/版本文档不一致。**新增发现：高危 0，中危 1，建议 3。**

---

## 一、已核对的强正向控制（不列为缺陷）

### 1.1 check 作业（`.gitlab-ci.yml:34-51`）
- 串联：核心按 `core.lock.json` 检出（`checkout-core.ps1`）→ `node tools/check-release-docs.mjs`（发版文档一致性）→ 6 个插件测试 → `../EduWork/tests/pinned-upstream.test.mjs` → Go 单测（`internal/updater/updatecontrol/portable/winsetup`）→ **双份源码回执审计**（`audit-eduwork-distribution.mjs --verify-receipt`，EduWork 与 tokenworks）。
- 能拦住：回执不一致、版本文档与 VERSION 不一致、核心锁与档案不一致、单测回归。实证：`node tools/check-release-docs.mjs` 在本机运行通过（0.2.105）。

### 1.2 凭据处理（与 01-security B6 一致，我方复核）
- **签名凭据不落盘**：`release.sh:113,138,175` 用 `security find-generic-password -w` 经管道 stdin 传入 `update-source.mjs`（签名私钥）；`codesign.ps1` 用证书指纹选择证书、PIN 由 YubiKey 驱动在本机会话输入不经 CI（`codesign.ps1:3,15-17,29`）；Windows 代码签名口令不进 CI 变量。
- **Job 令牌清理**：`checkout-core.ps1:56-61` 在 `finally` 清除远程 URL 中的 job 令牌（同级 EduWork 检出不会被 `GIT_CLEAN_FLAGS` 清掉的令牌污染）。
- 三仓库工作树 + 新提交范围高熵凭据扫描零命中（01 报告）。CI 无硬编码密钥、无 `set -x`。
- `upload-release.ps1` 明确“runner 远端由其 operator 预先配置，脚本从不处理口令”（`upload-release.ps1:9-10,49-51`）。

### 1.3 发布防篡改（`release.sh`）
- **云盘校验值≠构建记录即拒绝**：`release.sh:90-95`（Windows zip）、`:159-165`（Linux）、`:124-125`（Mac zip）、`:133-134`（Mac delta）——云盘上的 `.sha256` 必须与「用只读令牌从 GitLab 取回的该 tag CI 构建制品」一致，否则不写更新源。这抵消了“云盘凭据可被 Runner 改写”的风险。
- 发布前强制：更新源仓库在 `main` 且工作树干净、拉平（`release.sh:36-39`），避免在功能分支上误推旧 main。
- 更新源推送前人工确认（`release.sh:197-202`）；发布页创建前人工 y/N（`:53`）。

### 1.4 签名链路测试（`.gitlab-ci.yml:175-233`）
- 三作业串：prepare（校验未签名）→ sign（手动启动，YubiKey 触摸；先核对上一步哈希防交叉篡改 `:206-208`；RFC 3161 时间戳强制 `:225`）→ verify（`/pa` 校验 + 时间戳 + 前后哈希变化）。手动 `CODESIGN_TEST=1` 触发，不进入发版流程。
- `codesign.ps1`：只签 exe、跳过快照已 Valid 的第三方 exe、签名后 `signtool verify /pa` 自校验、批处理 50/批、弹窗等人到场（30 分钟超时）、证书过期拒签（`:38`）。

### 1.5 发布一致性
- `check-release-docs.mjs`（已实证通过）：UI 徽章/下载链接/发布基线 = VERSION；发布页派生内容（releases/guide）必须在临时目录重新生成后与仓库逐字节一致，否则列出未更新文件。
- Windows 增量包数据流（`build-windows-delta.ps1` → `release.sh` `delta-metadata.mjs` 校验 → `update-source.mjs` 写 `baseVersion`）字段一致（见 00-cross-verification-notes.md）。

---

## 二、发现

### [中危 P1] 发布页附件与更新源依赖「云盘内容」，若 `rclone lsf` 被外部改写但 CI 比对步骤被跳过/时序竞争，存在陈旧或错包发布窗口
- 路径：`tokenworks/ci/release.sh:42-49,85-95`、`ci/upload-release.ps1:56-75`
- 描述与证据：
  - 发布页附件列表 = `rclone lsf` 云盘目录实时结果（`:42-48`），随后 `pan-link.mjs` 为这些附件生成下载链接并创建 Release（`:57-62`）。创建 Release 时**没有**像更新源那样与 CI 构建记录比对哈希（更新源路径才做 `ci_sha` 交叉验证，`:90-95`）。也就是说：发布页上的 zip/exe/dmg 链接指向的云端对象，其哈希是否等于该 tag 的 CI 产物，发布页环节不校验。
  - 若云盘在发版前被 Runner/人为改动（重传旧包、改名），`release.sh` 用**当前** `rclone lsf` 结果建页，可能发布的是与 tag 不符的文件；下游更新源环节会因比对失败而拒绝（保护了更新通道），但**发布页/href 通道**在创建时无此校验。`upload-release.ps1` 上传后会对 `.sha256` 回读校验（`:69-73`），但 `.exe/.dmg/.AppImage` 本体不回读哈希（只 `rclone ls`）。
- 触发条件/影响：需要“云盘被外力改写 + 负责人未人工核对发布页附件”两条件；负责人通常人工核对，故影响中等。一旦发生，用户从发布页下载到非预期构建（含共享链路的完整包）。
- 修复建议：发布页附件创建前，也对 tag 对应的 CI 构建产物 `.sha256` 做同样的只读比对（对 `zip` 已做，扩展到 `setup.exe/.dmg/.AppImage`）；或在 `create-release.sh` 前对每个待建链附件输出哈希供人工确认。

### [建议 P2] `upload-release.ps1` 只对 `.sha256` 回读校验，上传本体（zip/exe/dmg/AppImage）无「上传后回读哈希」验证
- 路径：`tokenworks/ci/upload-release.ps1:64-75`
- 描述与证据：`foreach` 中仅当 `$file.Extension -eq '.sha256'` 时 `rclone cat` 回读比对；安装包本体 `--ignore-times` 覆盖后不校验。rclone copy 的 `-v` 只给 stats。若上传中途截断/损坏，`release.sh` 的 Windows zip 比对（CI 记录）能抓住；exe/dmg/AppImage 若损坏但 `.sha256` 是另一对象则发布页会挂到坏文件。
- 影响：上传损坏包未被 CI 当前步骤捕获的可能性；依靠 release.sh 的 CI 比对部分覆盖。
- 修复建议：对完整包也做「上传后 `rclone cat` 哈希回读一致性」校验（与 `.sha256` 分支相同），失败即 throw。

### [建议 P3] Mac 包出包与签名高度依赖负责人本机/Mini 状态，文档级运行态风险（非代码缺陷）
- 路径：`tokenworks/ci/release-macos-local.sh`、`tokenworks/.gitlab-ci.yml:130-171`、`docs/ops/MAC-RUNNER.md`
- 描述与证据：Mac 包可由 `build:macos-arm64` 作业（macos runner，钥匙串有 Developer ID 与公证配置）或本机 `ci/release-macos-local.sh` 出；`release.sh` 从 `MAC_BUILD_HOST`（默认 mini）同步 Mac ZIP 与 delta（`:71-83`），并用本机文件签名 Sparkle（`:117-139`）。公证受网络影响允许失败、Windows 发版不受阻塞（`build-macos` `allow_failure: true`）。若 Mac 作业失败被忽略，负责人可能在本机补包，流程分支多。
- 影响：Mac 更新源容易“win 先发、mac 滞后”；`allow_failure` 下 CI 绿但 mac 未发布。属流程一致性关注，非安全。
- 修复建议：发版说明/RUNBOOK 明确「Mac 若由作业失败走本机补包，须在发布说明记录实际出包时间与 hash」；或在 check 作业对 VERSION 存在性加“三平台更新源是否都已写入”的提示性检查。

### [建议 P4] `build:linux` 与 `build:macos` 在 tag 流水线 `allow_failure: true`，release.sh 若未检测到会静默跳过但整体“发布仍完成”
- 路径：`tokenworks/.gitlab-ci.yml:96-108,137-145`
- 描述与证据：tag 构建时 Linux/Mac 允许失败（Windows 是发版硬门槛）。`release.sh` 对缺失的 Linux zsync 只给 `linux_error` 提示（`:180-182`）继续 Windows/Mac；Mac 缺失则跳过 `$macs` 分支。结果：发布页可能只含 Windows，而 README/发布说明声称三平台。
- 影响：渠道覆盖不完整但流水线“成功”，需负责人人工发现。与 P3 同类，放一起即可。
- 修复建议：release.sh 完成为版本一致性断言（非硬阻塞）——若 `docs/releases/<v>.md` 声明了三平台而某平台更新源未写入，打印醒目提醒。

---

## 三、新增发现统计

| 严重级 | 数量 |
|---|---|
| 高危 | 0 |
| 中危 | 1（P1） |
| 建议 | 3（P2–P4） |

## 四、未能静态验证清单

1. 真实 Mac 出包/公证/Sparkle 签名（需 macOS 主机 + 钥匙串 + Apple 开发者证书）。
2. Windows 签名作业在真实 YubiKey/办公室 Runner 上的触摸与时间戳行为（CI 未实际触发）。
3. `create-release.sh` 使用发布令牌创建 GitLab Release 的实际行为（需令牌，由负责人执行）。
4. GitLab 侧 Runner 配置（`tags: [windows, tokenworks, codesign]` 的实际 runner 注册、受保护变量在 runner 上的注入方式）——只能静态看到 CI 引用 `CODESIGN_CERT_SHA1`/`CODESIGN_TIMESTAMP_URL` 等变量，不能确认其在 GitLab 侧是否为受保护/掩码变量。
5. `rclone up`/云盘 WebDAV 的实际可用性与断点续传行为。

## 五、审计方式声明

- 只读静态审阅：`read`/`grep`/`git log`；未触发任何 CI、未推送、未修改仓库文件；审计报告与交叉验证笔记、子代理报告共同存放于 `audit-reports/`。
