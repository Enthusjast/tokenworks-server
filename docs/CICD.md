# 词元工坊 CI/CD

> **本文描述 0.2.109 及更早版本（EduWork 底座）的构建与发布流程**，只在给 109 出紧急修复时使用。0.2.201 起的流程见 [official-desktop/CICD.md](official-desktop/CICD.md)，迁移见 [ops/MIGRATION-201.md](ops/MIGRATION-201.md)。
>
> **2026-11-22 起旧底座的构建作业与脚本已从仓库移除**（`build:windows`、`build:linux`、`build:macos-arm64`，`ci/checkout-core.ps1`、`ci/build-desktop.ps1`、`ci/build-windows-delta.ps1`、`ci/release-macos-local.sh`），`eduwork-core-027` 分支随后删除，0.2.109 的核心保留为标签 `eduwork-core-0.2.109`（`aa05070a`）。下文只作历史记录；真要给 109 出修复，从标签 `v0.2.109` 和 `eduwork-core-0.2.109` 取回这些文件。
>
> **2026-12-15 又删除了只服务旧底座、已无调用方的脚本**：`ci/release.sh`、`ci/publish-release.sh`、`ci/package-dmg.sh`、`ci/prepare-archived-test.ps1`、`tools/update-source.mjs`、`tools/delta-metadata.mjs`、`tools/build-macos-delta.mjs`、`tools/check-migration-takeover.mjs`，以及 EduWork 回调用的 `edition/desktop-build.json` 和 `ci/validate-publisher-product.ps1`。同样从标签 `v0.2.109` 取回。

代码托管在 git.ustc.edu.cn，流水线见仓库根目录 `.gitlab-ci.yml`。Windows 版由自建 Runner 构建；Mac 版需要负责人钥匙串里的签名证书与公证配置，在负责人的 Mac 上本机出包。当前流程使用 GitLab CI/CD 与 GitLab Runner，不需要 Jenkins。

Linux x64 AppImage：`build:linux` 自 0.2.6 起随版本标签自动构建并上传（0.2.8 起为单文件 AppImage，允许失败，不阻塞 Windows 与 Mac），网页流水线中仍可手动运行，Runner 标签为 `linux,tokenworks`。正式版在线更新走 AppImageUpdate。Runner 环境、网络、密钥环与首包验收步骤见 [LINUX-RUNNER.md](ops/LINUX-RUNNER.md)。Mac 包由 Mac mini 上的 `build:macos-arm64` 构建，构建机依赖、代理与公证凭据见 [MAC-RUNNER.md](ops/MAC-RUNNER.md)。公开支持平台为 Windows、Apple 芯片 macOS 与 Linux x64（预览）。

## 版本号

两类版本，前两位跟随 DSH 大版本（仓库根目录 `VERSION`、`core.lock.json`）：

| 类型 | 形式 | 在线更新 | 用途 |
| --- | --- | --- | --- |
| 正式版 | `0.2.1`、`0.2.2`…（第三位 = DSH 修订号 × 100 + 发布序号；DSH 0.2.1 起为 0.2.101…） | Windows 与 Mac 都开 | 面向用户 |
| 内测版 | `0.2.0-dev.<UTC 日期>.<序号>` | 开（自 EduWork 0.4.5 起，用户可关闭；Linux 内测版不开） | 内测，手动安装 |

- 发布时打标签 `v<版本号>`，构建脚本从标签取版本号；不打标签的构建按当天日期与流水线序号生成内测版号。
- 自 EduWork 0.4.5（词元工坊 0.2.101）起，内测版与正式版共用应用 ID 与数据目录，可在线升级到后续正式版；同机测试内测版会直接改动正式版的数据。0.2.13 及更早的内测版仍是独立的 Alpha。

## 流水线

| 阶段 | 作业 | Runner 标签 | 触发 |
| --- | --- | --- | --- |
| check | bootstrap 与 usage 插件测试、Go 更新器／更新控制／安装与快捷方式测试、核心与机构来源审计 | `windows`, `tokenworks` | 合并请求、main、标签、网页运行 |
| build | `build:windows` Windows 版 | `windows`, `tokenworks` | 标签自动；网页运行与 main 上为手动 |

构建走 EduWork 的 DSH 0.2.0 线：`ci/checkout-core.ps1` 按 `core.lock.json` 的锁定提交检出核心（当前集成分支为 `eduwork-core-027`）到同级 `EduWork` 目录，`ci/build-desktop.ps1` 调用核心的 `build-desktop-candidate.ps1`。`build:windows` 依赖 `check` 成功后运行。构建最后会真实启动应用；原生启动检查与显式开启的 publisher 首启检查是不同范围，以验收回执为准，不用启动成功代替实际登录、模型调用与全部功能验收。

安装包超过 git.ustc.edu.cn 的制品上限：`ci/upload-release.ps1` 用 rclone 上传到科大云盘 `TokenWorks/<版本>/`，并在 Runner 的发版归档（`RELEASE_ARCHIVE`，默认 `C:\tokenworks-releases`）`<版本>` 目录留一份。作业制品只保留校验值、回执与验收证据（14 天）。

Windows 发布页只放安装程序与其 `.sha256`：0.2.8 起文件名带版本号，为 `TokenWorks-<版本>-windows-x64-setup.exe`（0.2.7 及以前为 `TokenWorks-Setup.exe`），与 DMG、Linux 包命名一致。`*-windows-x64-electron.zip` 是在线更新包，也传到云盘，但只由更新源引用。Linux 发布页放 `TokenWorks-<版本>-x86_64.AppImage` 及其 `.sha256`；`.zsync` 上传到云盘供发版脚本写入更新源，不作为发布页附件。

## 在线更新

正式版读 stable 渠道；开发版（版本号带 `-dev.`）自 EduWork 0.4.5 起与正式版同一应用身份，默认读 development 渠道（核心 `dsh-electron/src/product.mjs`），可在设置中关闭软件在线更新。正式版发布时同时写入 stable 与 development，内测版一般不写入更新源，所以开发版平时只会收到正式版。0.2.102 起更新改为后台静默：Windows 下载后下次启动安装，Mac 由 Sparkle 自动下载、退出时安装，见 [0.2.102 草稿](releases/0.2.102.md)。Windows 客户端按引导文件 `edition/publisher/publisher-bootstrap.json` 的 `manifestURL` 检查 `https://id.ustc.edu.cn/tokenworks/updates/stable/latest-windows-amd64.json`（0.2.12 及更早为 `/doc/claude/tokenworks-updates/` 下的同一文件，见部署手册 §7.5）。更新源在 tokenworks-updates 仓库：nginx 主机每分钟同步（`deploy/sync-updates.sh`），清单与 `.sha256` 由 nginx 提供，安装包 302 跳转到云盘分享下载地址。清单带 Ed25519 签名 `latest-windows-amd64.json.sig`：0.2.2 起安装包内置公钥（`edition/desktop/windows-updates.json`，与 Mac 同一把），更新器验签不通过即拒绝；签名由 `ci/release.sh` 用同一把钥匙串私钥生成。撤回版本：用 `git revert` 把 `latest-windows-amd64.json` 与 `.sig` 一起改回上一版并推送（两者必须配对，不能只改清单）。Mac 用 Sparkle：安装包内置 `edition/desktop/mac-updates.json`（appcast 地址与 Ed25519 公钥），`ci/release.sh` 用负责人钥匙串里的私钥（`tokenworks-sparkle-key`，经管道传给签名工具，不落盘）签名更新 ZIP 并生成 `stable/appcast.xml`（arm64 条目在前、带 `hardwareRequirements arm64`，Intel 取 x64 条目）。私钥丢失则已安装的 Mac 与 Windows（0.2.2 起）客户端都无法再更新，须另行备份。Linux 正式版同样用这把私钥签 `latest-linux-x64.json`。客户端核对签名和版本后调用包内的 AppImageUpdate，按 zsync 增量下载并替换 AppImage，再核对文件 SHA-256；不一致则从 `.zs-old` 恢复。zsync 文件本身放在更新源的 `static/stable/TokenWorks-x86_64.AppImage.zsync`（每次发版替换），AppImage 本体仍按版本路径 302 到云盘。内测版本身不写入更新源（见上）。

## Mac 本机出包

在负责人的 Apple 芯片 Mac 上，`../EduWork` 停在 `core.lock.json` 锁定的提交：

```bash
nvm use
ci/release-macos-local.sh arm64 v0.2.12
# 仅在计划发布 Intel 包并完成验收时：
# PATH=/opt/node-x64/bin:$PATH ci/release-macos-local.sh x64 v0.2.12
```

公证常因网络超时失败（提示「公证提交失败」）。此时不必重新构建：`SKIP_BUILD=1 ci/release-macos-local.sh arm64 v<版本>` 沿用已构建的 app，从签名、公证继续；已钉入票据的 app 会跳过重签。`SKIP_BUILD=1` 只跳过编译，仍会检查／执行签名、公证、重打 DMG、生成更新 ZIP 和上传，并非直接上传；未钉票据的 app 会重新签名。Mac 更新包不能用 `ditto --sequesterRsrc` 打包（会多出空的 `__MACOSX/<App>.app`，Sparkle 误认它为新版本而报「improperly signed」）。发布页已建好、只需重写更新源时用 `UPDATES_ONLY=1 ci/release.sh <版本>`。上传阶段超时（`abortedUpload`、`deadlineExceeded`）时再加 `NOTARY_S3_ACCELERATION=0`，不走 S3 传输加速节点。

上传已完成、等待结果时超时（`The request timed out`，地址为 `…/notary/v2/submissions/<id>`）时，提交多半仍在审核：`xcrun notarytool info <id> --keychain-profile tokenworks-notary` 查状态，`Accepted` 后对 app 执行 `xcrun stapler staple ~/tokenworks-build/macos-arm64/unpacked/TokenWorks.app`，再 `SKIP_BUILD=1` 续跑，脚本会跳过 app 签名与公证（0.2.101 即如此）。DMG 遇到同样情况时，`Accepted` 后钉 DMG，再按下文手动补后续步骤。`publish/` 中带 `-electron` 后缀的 Mac 文件是旧命名的残留，不上传。

DMG 公证上传反复报 `abortedUpload … deadlineExceeded` 时，多半是本机上行带宽太低（0.2.12 时实测仅 40–140 KB/s，一个 5 MB 分片就会超时），换节点或关代理无济于事，应换网络后再交。失败的提交在 `notarytool history` 中会一直显示 In Progress，无法取消，忽略即可。此时不要再用 `SKIP_BUILD=1`（它会删掉并重打 DMG），只重交 DMG：

```bash
xcrun notarytool submit ~/tokenworks-build/macos-arm64/publish/TokenWorks-<版本>-macos-arm64.dmg \
  --keychain-profile tokenworks-notary --wait --verbose
```

通过后手动 `xcrun stapler staple` 该 DMG，再按 `ci/release-macos-local.sh` 末尾的步骤生成 `.sha256`、更新 ZIP 与差异包，最后运行 `ci/upload-release.ps1`。DMG 钉入票据前不要上传：2026-11-28 起 `ci/upload-release.ps1` 不再覆盖云盘上已有的文件（内容不同就报错停下），未公证的包传上去就换不掉了，只能出新版本。

**第二个参数（标签）不能省略**：不给标签时出的是内测版 `<VERSION>-dev.<日期>.1`。Node 必须与核心锁定的运行时版本一致（当前 24.22.1），脚本会先检查。需要完整 Xcode（`/Applications/Xcode.app`，26 以上）：EduWork 装配时用 actool 把 `edition/brand/AppIcon.icon` 编译成 Liquid Glass 图标；首次使用前由负责人运行 `sudo /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild -license accept`。

依次构建、签名（Developer ID）、公证 app、打 DMG、公证 DMG、生成 `.sha256`，最后用 rclone 传到科大云盘 `TokenWorks/<版本>/`（本机需已配置 `ustcpan` 远端）。x64（Intel）包用 x64 的 Node 经 Rosetta 构建。公证用钥匙串中的 `tokenworks-notary` 配置。

### 续跑与构建验收边界

续跑必须使用原 `BUILD_ROOT`，且构建已完成、目录内有正确 `version.txt`；不能用 `SKIP_BUILD=1` 掩盖失败的验收。0.2.5 曾因退出检查只等 10 秒、实际约 10.2 秒退出而报错，临时改为 30 秒复测后完成后续检查。仓库内的永久期限修正仍待办；类似错误先核对进程退出及日志，不直接把回执改为成功。

公证上传超时的续跑示例（由负责人执行）：

```bash
SKIP_BUILD=1 NOTARY_S3_ACCELERATION=0 \
  BUILD_ROOT=/private/tmp/tokenworks-028-release \
  ci/release-macos-local.sh arm64 v0.2.12
```

正式上传与最终发布必须使用相同构建根。只有云盘上传失败且签名、公证、更新 ZIP 与差异验证都已完成时，才单独执行 `pwsh -NoProfile -File ci/upload-release.ps1 -Output /private/tmp/tokenworks-025-release/macos-arm64`。

## 发布

1. 更新 `VERSION`，用 `node tools/release-notes.mjs build --version <版本号>` 把 `docs/releases/unreleased/` 下的片段汇总成发布说明 `docs/releases/<版本号>.md` 并补上概述，运行 `site/build.sh` 生成发布页的更新说明，并改发布页首页的「新版亮点」，刷新回执后提交并推送。发版完成后按部署手册 §9.2 在服务器上更新发布页。
2. 打标签并推送：`git tag -a v<版本号> -m "词元工坊 <版本号>" && git push origin v<版本号>`。CI 构建 Windows 版并传到云盘 `TokenWorks/<版本号>/`。
3. 本机出 Mac arm64 包，脚本自动传到同一目录。当前正式版仅发布 Apple 芯片包；只有明确计划发布 Intel 版本时才另出 x64 包，并完成对应验收。
4. 先确认 tokenworks-updates 工作树检出 `main`、无未提交改动，必要时把维护分支快进／合入本地 main。脚本会在创建发布页或使用签名凭据前检查分支和工作树，再 `pull --ff-only`，不会自动切换或丢弃改动。
5. `ci/release.sh <版本号>`：列出云盘上的安装包，确认后为每个文件建公开分享链接、取下载直链（`tools/pan-link.mjs`），创建发布页；再把 Windows 清单与签名、Mac Sparkle appcast 写入 tokenworks-updates（`tools/update-source.mjs`），单独确认后推送，1 分钟内生效。

标签、发布页用负责人的发布令牌；取直链用网盘 OAuth 授权（首次运行 `node tools/pan-link.mjs login`），凭据都在钥匙串。云盘上已发布的版本目录不要删除或覆盖：直链按路径指向文件。

## 从开发分支构建 Windows 内测包

提交并更新 `core.lock.json` 后，推送到私有仓库由维护者保护的开发分支，并显式带上构建选项（Windows Runner 只接受受保护引用）：

```sh
git push -o ci.variable="BUILD_WINDOWS_DEV=1" origin HEAD:<开发分支>
```

流水线先检查源码与更新器，再自动执行 `build:windows`。不创建版本标签；版本为 `<VERSION>-dev.<UTC 日期>.<流水线序号>`，默认读 development 渠道，不出差异包。安装包沿用现有流程上传到科大云盘对应 dev 版本目录，不生成发布页或修改正式更新源。不带该选项的普通分支推送保持原行为。

再加 `-o ci.variable="BUILD_LINUX_DEV=1"` 会在同一条流水线里自动执行 `build:linux`（仍允许失败，不影响 Windows 结果）；只带 Linux 选项则只构建 Linux。`-o ci.variable="BUILD_MACOS_DEV=1"` 同理自动执行 `build:macos-arm64`（Mac mini 上签名、公证，允许失败）；不带时 Mac 作业在 `main` 上只能手动启动，因为每次都要走 Apple 公证。`main` 本身是受保护分支，也可直接：

```sh
git push -o ci.variable="BUILD_WINDOWS_DEV=1" -o ci.variable="BUILD_LINUX_DEV=1" -o ci.variable="BUILD_MACOS_DEV=1" origin main
```

## Windows Runner 准备与网络

已移到 [ops/WINDOWS-RUNNER.md](ops/WINDOWS-RUNNER.md)（2026-12-15），那里是现行做法。

## 凭据

- Runner 令牌只在注册时使用，不提交到仓库。
- Mac 签名证书与公证凭据只在负责人 Mac 的钥匙串里。Windows 代码签名私钥在 YubiKey 中，导不出来；签名不需要 PIN，所以办公机本身要按签名机保护，见 [代码签名](ops/CODESIGN-RUNNER.md)。
- 学校的 OIDC 客户端 ID 不进源码与安装包（审计只允许占位符），由首次启动下载的签名配置下发，见 [edition/desktop/README.md](../edition/desktop/README.md)。配置签名私钥只在负责人 Mac 上。

## 修改本仓库后

`source-receipt.json` 不入库：检查阶段和打包脚本按检出的文件现场生成，再由审计核对。本地跑审计前先 `git add` 新文件，再生成一份：

```bash
node tools/refresh-core-receipt.mjs . --edition tokenworks
```

本地审计按磁盘文件计算，Finder 生成的 `.DS_Store` 会导致回执不一致，删除即可。改了 EduWork 时的锁更新步骤见 [AGENTS.md](../AGENTS.md)。

## 增量更新（0.2.4 起，待客户端端到端验收）

完整更新包始终保留。Windows 新更新器在签名清单提供匹配当前版本的 `deltas` 时，下载变化文件、校验本机未变化文件并重建完整 ZIP，再复用既有事务安装与回滚；差异下载、校验或重建失败自动转完整包。0.2.3 及更早 Windows 客户端不识别此字段，仍完整下载；先安装含新更新器的 0.2.4，之后更新才可受益。首次安装始终使用完整安装程序。

Windows Runner 的 `ci/build-windows-delta.ps1` 从 `RELEASE_ARCHIVE`（默认 `C:\tokenworks-releases`）选取最近 5 个较低正式版本的完整 ZIP，为每个版本各生成一个差异包（`DELTA_COUNT` 可调，1–20）；可用 `DELTA_BASE_ZIP` 只指定一个基线。Mac 的 `tools/build-macos-delta.mjs` 同样从 `~/tokenworks-releases` 取最近 5 个版本。归档里缺少的版本不出差异包，这些用户下载完整包。任一基线生成失败则整体失败，不留下部分差异包。没有基线时只出完整包；差异包必须至少节省 20% 才上传。CI 保留 `deltas-windows.json`，发版时核对标签 CI 记录、云盘校验值，并将差异身份一起写入原有 Ed25519 签名清单。这一节是旧底座（0.2.1xx）的做法；新底座见上文第 6 步。更换 Runner 时需保留正式完整包归档。

Mac 使用锁定 Sparkle 2.10 的 BinaryDelta 格式 4。`ci/release-macos-local.sh` 在签名、公证后生成差异包，自动从 `RELEASE_ARCHIVE`（默认 `~/tokenworks-releases`）选择同架构最近的旧正式 ZIP，也支持 `DELTA_BASE_ZIP`。旧、新 ZIP 都须有匹配校验文件和 Developer ID 签名；差异必须能应用并通过新应用的代码签名验证。发版脚本签名差异文件，在 appcast 的 `sparkle:deltas` 中指定基线版本；Sparkle 不适用或应用失败时自动转完整包。详见 [Sparkle 差异更新](https://sparkle-project.org/documentation/delta-updates/)。

自动生成仅覆盖最近一个有基线的正式版本；跨更多版本仍走完整包。Electron、Node 或其他大文件升级会减弱节省效果，不承诺固定下载量。Windows 重建需要额外磁盘空间和压缩时间，下载变小不代表安装时间同比缩短。缺少基线不会阻止完整发版；选中的基线损坏或验证失败会停止流程，须明确修复基线或移出候选后再重试。

内测包不写入正式更新源。差异更新需在隔离测试更新源中验收：正常增量、基线缺失／改动、差异损坏、断网重试、跨版本完整更新、安装失败回滚及数据保留；正式密钥签名、正式源写入仍由负责人执行。0.2.4 已正式签名、上传并发布更新清单。Mac 0.2.3 → 0.2.4 实际差异应用与还原签名验证通过，Windows 原生 CI 与差异生成通过；这些结果不代替真实客户端更新验收。

2026-10-04 已发布 0.2.5，公开 Windows 清单与 Mac appcast 均为 0.2.5，并包含 0.2.4 基线差异包。Mac 差异包 1,532,314 字节，回放验证通过；Windows 差异包 8,896,721 字节，原生 CI 成功。真实客户端升级和回退仍以待办的验收记录为准。


### 差异包失败后的恢复

0.2.3 旧 Mac ZIP 带 `__MACOSX` 元数据目录，差异工具只忽略这一约定目录，仍要求恰好一个实际 `.app`，并核对基线校验值、版本和 Developer ID 签名；不要修改已发布的基线 ZIP。

如果 DMG 已公证而流程在差异生成阶段失败，修复后可单独生成差异并上传，无需重跑签名／公证。下面以 0.2.4 与自定义构建根为例；同名差异文件已存在时工具拒绝覆盖，已验证成功则跳过第一条命令，只上传。

```bash
out=/private/tmp/tokenworks-024-release/macos-arm64
node tools/build-macos-delta.mjs auto "$out/publish/TokenWorks-0.2.4-macos-arm64.zip" "$out/sparkle/bin/BinaryDelta" "$out/publish"
pwsh -NoProfile -File ci/upload-release.ps1 -Output "$out"
```

自定义 `BUILD_ROOT` 必须在签名上传与最后发布时一致，否则发布脚本会找不到本机 Mac ZIP／差异验证记录。最终发布由负责人执行：`BUILD_ROOT=/private/tmp/tokenworks-024-release ci/release.sh 0.2.4`。若发布页已创建而更新源未完成，使用同一根目录并加 `UPDATES_ONLY=1`。不要重复上传、覆盖已发布版本的不同字节；新内容用新版本发布。

## 对外固定安装包下载

三个长期入口位于更新站点 `stable/download/`，详见 [部署手册 §7.4](DEPLOY-RUNBOOK.md#74-固定安装包下载入口)。首次指向现有 0.2.9，无需发新版。正式 `ci/release.sh` 在提交更新源前调用 `tools/update-downloads.mjs`，把本次已有的 Mac arm64 DMG、Windows x64 setup.exe 和 Linux x64 AppImage 写入跳转表；缺包的平台保留上次入口，内测版不改入口。三平台可能暂时对应不同版本，因此以实际文件名为准。此工具不签名、不推送，也不改在线更新清单。

上线前必须先将新的 `deploy/validate-update-map.py` 同步到更新源仓库；旧校验器禁止入口改指向，会拒绝后续发版。旧版本下载路径始终只增不改；回滚固定入口时仅改三条别名，在线更新回滚仍须配对修改清单与签名。
