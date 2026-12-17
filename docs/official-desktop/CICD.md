# 新底座构建与交付

本文描述基于 DeepSeek 官方桌面的构建、签名和发布，0.2.201 起的正式版走这套流程。0.2.109 及更早版本的旧流程见 [docs/CICD.md](../CICD.md)。

Runner 分工、合并请求规则和 nightly／正式版两个通道的整体方案见 [CI-STRATEGY.md](CI-STRATEGY.md)。

当前基于学校源码 `0c46a16b` 和 DeepSeek Harness 0.2.2-rc.5（`9c2670d3bc`），版本由 `desktop.lock.json` 锁定。校园插件在本仓构建，安装后直接学校登录。学校协议不变，网关 Key 仅在内存中使用。

## Windows

需要 `desktop.lock.json` 里锁定的 Node 和 pnpm（`node`、`pnpm` 两项；`tools/Build-Desktop.sh` 会严格核对）、Git 和 C++ Build Tools。在发行仓库运行：

```powershell
.\tools\Build-Desktop.ps1 -BuildVersion 0.2.108-test.20261105.459.31382
```

脚本检出锁定源码、应用 `edition/desktop/deepseek.patch`、生成校园包并打包。已有官方检出可通过 `-UpstreamRoot` 指定。输出位于所选官方检出的 `apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts/`。

开发窗口：

```powershell
.\tools\Build-Desktop.ps1 -DevelopmentOnly
.\tools\Check-Campus.ps1
.\tools\Start-Desktop.ps1 -HomeDirectory .local\dev-home -ElectronDataDirectory .local\dev-electron
```

构建目录及源码快照记录在 `.local/desktop-build.json`。

## Linux

在 Linux x64 主机准备同版本 Node、pnpm、Git、CMake、C++ 工具链和 Python：

```bash
bash tools/Build-Desktop.sh /path/to/deepseek-harness 0.2.108-test.20261106.9
```

AppImage 输出位于官方检出的 `apps/desktop/.desktop-build/targets/linux-x64/unsigned-artifacts/`。

Linux 打包会核对 libvips 与 sharp 的私有 GLib 符号，避免与 Electron 加载的系统 GLib 冲突。0.2.2 及更早的底座用拆分的 `@img` 包，脚本用锁定的 LIEF 0.17.1 把这些符号改成 `tokenworks_vips_` 前缀；0.3.0-rc.1 起底座换用 `@janhapke/sharp-electron`，其中的 libvips 已用私有 GLib 构建、不导出 `g_`/`glib_`/`gobject_` 符号，脚本只做核对、不改文件。处理在运行时清单生成前完成，随后执行原有图像、终端及宿主启动检查。构建工具只装入临时目录，不随应用分发；脚本与下载哈希见 `tools/build/patch-linux-sharp.py`、`tools/build/linux-elf-requirements.txt`。sharp 和 libvips 的原许可随包保留。

Linux Runner 无法解析 Hugging Face，CI 显式设置 `TOKENWORKS_HF_ENDPOINT=https://hf-mirror.com` 下载已锁定的 Whisper 模型，仍校验原 SHA256。下载与媒体编译缓存保存在 `~/tokenworks-build-cache/`，Linux 构建与诊断作业串行使用缓存。本地构建默认使用原下载地址。

AppImage 和 7zip 打包工具通过 `ELECTRON_BUILDER_BINARIES_MIRROR` 从 npmmirror 下载，保留 electron-builder 源码内锁定的 SHA256 校验。校园 Linux 构建显式使用 `toolsets.appimage=1.0.3` 的静态运行时，去掉对系统 `libfuse.so.2` 的依赖。CI 在 Xvfb 下直接运行最终 AppImage，使用隔离数据目录等待真实学校登录页，并保存截图；解包目录的运行检查继续保留。

## 来源与交付

源码导出自动生成 `source-receipt.json`，审计通过后构建。它核对快照一致性，不代表独立来源审核；机制变更另开 MR。来源登记另由 `node tools/upstream/check-sources.mjs <源码目录>` 检查修改声明和遗漏文件。回执随该次构建保存，不进入 Git。维护命令见 [AGENTS.md](MAINTAINING.md)。

开发安装包使用独立应用身份和数据目录，不写正式更新源。

## CI

内部未签名测试包跑在两台不受保护的开发 Runner（`#122` Windows、`#123` Linux）上，Developer 及以上成员有两种触发方式：

1. **合并请求或分支流水线手动点按钮（零变量）**：提向非默认分支（如 `dev`）的合并请求流水线，以及在任意本项目分支上不带特殊变量网页「运行流水线」时，都会附上可选手动作业 `build:official:windows` 和 `build:official:linux`（`allow_failure: true`，不点不阻塞检查）。点开始后直接构建并上传到项目包仓库。
2. **网页「运行流水线」带变量自动跑**：选择本项目任意分支（或受保护的 `dev`），设置 `BUILD_OFFICIAL_DESKTOP=1`。Windows 默认构建未签名包；`BUILD_LINUX_DEV=1` 增加 Linux AppImage，单独构建 Linux 再设 `BUILD_WINDOWS_DEV=0`。

版本均为 `<productVersion>-test.<UTC日期>.<流水线编号>.<作业编号>`，`productVersion` 写在 `desktop.lock.json`。仓库根目录的 `VERSION` 属于发布文档核对，测试包版本号不读它。

默认是开发身份（`cn.edu.ustc.tokenworks.dev`，「词元工坊（开发）」，数据在 `tokenworks-desktop-dev`），和正式版互不影响。加 `TOKENWORKS_IDENTITY=release` 打正式身份：应用 ID `cn.edu.ustc.tokenworks`、产品名「词元工坊」，数据在新目录 `tokenworks-desktop`，不碰旧版的 `tokenworks-electron`。正式身份的包仍不签名，只用于在可重装的机器上验收覆盖安装（见 [MIGRATION-201.md](../ops/MIGRATION-201.md)）。

学校证书只用于生产版本。测试构建入口拒绝 `CODESIGN=1`、旧签名构建记录和云盘测试上传；新底座测试包的签名作业已停用；`codesign:test:*` 只用于检查正式签名环境，只签不分发的小程序。测试包仅供项目成员内部开发验证，不向师生或群聊分发。历史签名测试包保留，待负责人决定处置。

构建作业先将安装包归档到 Runner 的 `tokenworks-releases/<版本>/`（根目录可用 `RELEASE_ARCHIVE` 改；签名机上 `C:\tokenworks-releases` 是指向 F 盘的联接），GitLab 保存版本、校验值和来源证据。普通 dev 推送不构建；本流程不创建发布页、标签或更新源。

内部下载使用项目的 [Package Registry](https://git.ustc.edu.cn/wangfeng/tokenworks/-/packages)（包名 `tokenworks-dev`），访问范围为仅项目成员。`build:official:windows` 和 `build:official:linux` 完成后自动核对归档校验值与未签名状态，通过 `CI_JOB_TOKEN` 直连上传安装包与 `.sha256`，在作业日志末尾和制品 `.local/internal-package-link.md` 输出包页面链接；非受保护 `dev` 分支构建上传后自动删除 Runner 本机的临时归档及工作目录安装包，避免占满磁盘。若受保护 `dev` 上历史留存归档需要单独补传，可在受保护 `dev` 流水线设置 `BUILD_OFFICIAL_DESKTOP=1` 并将 `UPLOAD_INTERNAL_WINDOWS_VERSION` 或 `UPLOAD_INTERNAL_LINUX_VERSION` 设为完整测试版本，不重新构建，也不创建正式 Release。

Windows CI 在 `D:/tokenworks-builds/<作业号>/dsh` 构建；复制安装包和来源证据后用 `ci/remove-build-tree.ps1` 删除该作业的临时检出（`rd /s /q`，比 `Remove-Item` 快约 2 分钟），失败目录留作排错。签名机要把 `D:\tokenworks-builds` 加进 Defender 排除：11-14 加上之后签名构建从 52 分钟降到 28 分钟。脚本可通过 `-BuildRoot` 指定构建盘。可用 `OFFICIAL_SOURCE_CHECKOUT` 指定已有源码与下载缓存，新作业仍检出锁定提交并应用当前补丁。Node Windows/Linux 下载哈希均固定在 `desktop.lock.json`。

Windows Runner 下载 GitHub 的 Electron 资源曾返回 504，现用 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`；保留下载器校验。

**官方源码走本机镜像（2026-12-12 起；Linux/macOS 同步启用）**：签名机夜里直接从 GitHub 克隆官方源码屡次被重置（nightly 作业 47331、47472、47800），Windows 构建（`tools/Build-Desktop.ps1`）、Linux 测试与检查（`ci/build-official-test.sh`）以及 Linux/macOS 正式构建（`ci/build-desktop-release.sh`）统一改为从本机裸镜像克隆锁定提交：Windows 在构建盘 `.cache/upstream/deepseek-harness.git`，Linux 测试与检查在 `$HOME/tokenworks-build-cache/upstream/deepseek-harness.git`（`gitlab-runner` 与 `tw-protected` 主目录隔离），Linux/macOS 正式构建在 `$HOME/tokenworks-release-cache/upstream/deepseek-harness.git`。镜像里没有这个提交时才去 GitHub 取，走 HTTP/1.1、最多试 4 次。克隆后照旧核对提交号，镜像改不了源码。`TOKENWORKS_UPSTREAM_MIRROR` 可改镜像位置；Windows 没有构建盘环境变量时退回直接克隆。

**开发 Runner 的磁盘（2026-12-12 起）**：Windows 测试包（`ci/build-official-test.ps1`）开头先跑 `ci/prune-runner-disk.ps1`：删掉失败作业留下、超过一天且没在用的构建目录，`.cache/runtime`、`.cache/npm` 里 30 天没写过的文件，测试包归档只留最新 5 个（正式版归档和源码镜像不动），检出里 14 天前的 `.local/ci-*`；剩余空间不到 25 GB 就在开头报错并列出占用。签名机的正式构建不跑这一步。

盘点 Windows 旧构建目录：同一入口加 `INSPECT_WINDOWS_BUILDS=1`、`BUILD_WINDOWS_DEV=0`，不启用 Linux。此作业只列目录、活动进程和归档产物。

11 月 8 日已盘点系统盘的四个旧作业目录（31365、31379、31380、31382）及历史签名包。按负责人决定保留，暂不运行清理作业。历史包仍在 `tokenworks-releases/`。

## Runner 分工与缓存（2026-11-15 安全审查）

- 合并请求和未受保护分支上的 `check`、`check:campus` 只跑在 Windows 开发机（标签 `dev`，不受保护）上：另一台机器，没有签名钥匙和云盘凭据，签名机只跑受保护分支和标签上的作业。分工见 [CI-STRATEGY.md](CI-STRATEGY.md)。
- 旧底座 `build:*` 的标签、网页运行和默认分支规则都要求 `$CI_COMMIT_REF_PROTECTED == "true"`，不只靠 Runner 的 Protected 设置。
- 正式版不信任检出目录 `.local/` 里的共用缓存：Windows 的 Node、pnpm 装在本作业目录（`D:/tokenworks-builds/<作业号>/toolchain`），`node.exe` 每次都与按 `desktop.lock.json` 核对过的压缩包里的同名文件比对；运行时与媒体缓存在 `D:/tokenworks-builds/release-cache/`。macOS/Linux 的 pnpm 每次装在本作业的临时目录（2026-12-15 前在 `.local/release-tools`），Node 压缩包每次按 `desktop.lock.json`（`nodeLinuxSHA256`、`nodeMacArm64SHA256`）核对后解压到本作业的临时目录，macOS 再核对解压出的 `node` 可执行文件，缓存改在只给正式版用的 `~/tokenworks-release-cache/{runtime,media,upstream}`（首次发版需要重新下载，或从 `~/tokenworks-build-cache/` 核对后复制）。上游源码树打补丁前先 `git reset --hard <锁定提交>` 和 `git clean -ffdx`。

## 每夜构建版

每夜构建版使用 `cn.edu.ustc.tokenworks.nightly`、独立安装位置和 `tokenworks-desktop-nightly` 数据目录，可与正式版并装。首次启动单独登录。软件更新只读 `/tokenworks/desktop/nightly/`，签名登录配置沿用同一套学校服务。

本机验证安装身份时，设置 `TOKENWORKS_IDENTITY=nightly`，用 `tools/Build-Desktop.ps1` 或 `tools/Build-Desktop.sh` 构建 `0.2.204-nightly.20261119.1` 形式的未签名包。验收时并装两版，分别启动和登录，验证会话及设置隔离，再卸载每夜构建版并检查正式版。软件在线更新需要两次签名构建和试用更新源。

在受保护的 `dev` 上创建 GitLab 定时流水线，设 `BUILD_NIGHTLY_DESKTOP=1`。配置独立 Ed25519 公钥 `TOKENWORKS_NIGHTLY_PUBLIC_KEY`，格式为 32 字节原始公钥的 Base64。三个平台使用流水线创建时的 UTC 日期和流水线编号生成同一版本。构建、签名与校验复用正式版 Runner，云盘产物放在 `TokenWorks-nightly/<版本>/`，各作业的 `.local/release-output` 制品保留版本和校验值。

**没有改动就不构建（2026-12-02 起；12-12 改为各发布机自己判断）**：三个 `release:desktop:*` 作业开头各自运行 `ci/nightly-skip.ps1 -Check`，把 dev 当前提交和本平台上一次成功的 nightly 比较。没有新提交，或新提交只改了 `docs/`、`site/` 和根目录的 `*.md`，就直接成功结束，不构建、不上传，也不产生新版本号；其余任何改动（插件、补丁、锁文件、CI 脚本等）都照常构建。上一次的提交由同一作业在上传成功后用 `-Mark` 写在本机 `tokenworks-releases/nightly-last-built-<平台>`（Windows 为 `C:\tokenworks-releases\`，Mac、Linux 为 `~/tokenworks-releases/`）。各平台分开记：某个平台失败，只有它下一次重建，其余平台照常比较。记录丢失、无效或提交不在历史里时照常构建。需要强制构建时，在定时流水线的变量里加 `NIGHTLY_FORCE=1` 再运行。

以前由 Linux 开发机上的 `check:nightly` 判断，再用 dotenv 把 `NIGHTLY_SKIP` 交给三个 release 作业，记录放在那台机器的 GitLab 缓存里。那台机器也跑未审的合并请求代码，能在机器上留下东西的人就能往 dotenv 里塞任意变量（如 `NODE_OPTIONS`），带进签名机和 mini（审计 H-1，12-12）。现在 `check:nightly` 改在受保护的 Linux 发布机上跑（与 `release:desktop:linux` 共用资源组），只做检查、不产出任何 artifact，合并请求的代码也就没法让它失败、拖住当晚的 nightly；release 作业依赖 `check` 和 `check:nightly` 时都设 `artifacts: false`，只等它们通过。`tools/test/nightly-skip.test.mjs` 检查 CI 里不再出现 dotenv 产物。

负责人为通过验收的平台取得云盘直链：与正式版一样用 `tools/release/pan-link.mjs`，只是指向 nightly 资料库 `TokenWorks-nightly`（ID `1d7acd81-8fac-42ba-bc9b-ec037c8d8435`；网盘授权范围只有 `file.share`，列不出资料库，ID 从网页请求的 `repo_id` 取得）：`PAN_REPO_ID=1d7acd81-8fac-42ba-bc9b-ec037c8d8435 node tools/release/pan-link.mjs link <版本> <exe> <dmg> <zip> <AppImage>`，每行输出「文件名=直链」。然后下载同一次流水线各平台的制品，填写发布描述文件。`evidence` 指向解压后的 `.local/release-output`，其中包含 `version.txt` 和 `publish/`。以下示例只发布 Windows，可用同样的结构添加 `macos`、`linux`，macOS 的 `links` 同时列出 DMG 和 ZIP。

```json
{
  "version": "0.2.204-nightly.20261119.319",
  "platforms": {
    "windows": {
      "evidence": "./windows/.local/release-output",
      "links": {
        "TokenWorks-Nightly-0.2.204-nightly.20261119.319-win-x64.exe": "https://pan.ustc.edu.cn/seafile/seafhttp/f/<分享 ID>/"
      }
    }
  }
}
```

负责人以标准输入传入 nightly 更新私钥（钥匙串 `tokenworks-nightly-update-key`），并设 `TOKENWORKS_NIGHTLY_PUBLIC_KEY`（与 CI 变量相同，当前为 `Y9Rje9KJVIMbAo07JmpK/lxt/HYvIdXNchGkCSKytAQ=`，即 0.2.206 nightly 包里 `software-update-source.json` 的 publicKey），运行 `node ci/stage-nightly-update.mjs <更新源检出目录> <发布描述.json>`。脚本回读云盘，核对构建时的校验值，再写本地 `static/desktop/nightly/` 和专属下载跳转。同时把主页下载区的三个固定入口 `https://tokenworks.ustc.edu.cn/desktop/nightly/download/TokenWorks-Nightly-{win-x64.exe,mac-arm64.dmg,linux-x86_64.AppImage}`（跳转表 `nightlyDownloadRoutes`）改指到本次的安装包，本次没有的平台保持上一版。主页读 `/desktop/nightly/latest-windows-amd64.json` 显示版本号，读不到时整块隐藏。首次上线前须按部署手册安装新版同步脚本和跳转表校验器。审核本地差异后，由负责人提交并推送更新源。已发布文件保持原地址，撤回时恢复上一份最新清单及签名或 macOS yml，已升级的客户端用更高版本号的修复包恢复。 [部署与同步](../ops/UPDATES-SERVER.md)

## 正式版（0.2.201 起）

受保护的 `v0.2.2xx` 标签触发三个作业，标签须等于 `desktop.lock.json` 的 `productVersion`（`check` 作业核对）。旧底座的 `build:*` 作业不跑这类标签。三个作业把签名包归档到各自 Runner 的 `tokenworks-releases/<版本>/`，标签流水线再用 `ci/upload-release.ps1` 传到云盘 `TokenWorks/<版本>/` 并读回核对；GitLab 只留版本、校验值、更新元数据和来源证据。之后由负责人在自己的 Mac 上运行 `ci/release-desktop.sh <版本>`（见下文「发布」）。

| 作业 | Runner | 产物 |
| --- | --- | --- |
| `release:desktop:windows` | 办公室签名机（`windows,tokenworks,codesign`） | `TokenWorks-<版本>-win-x64.exe` 与 `.blockmap` |
| `release:desktop:macos-arm64` | mini（`macos,tokenworks`） | `TokenWorks-<版本>-mac-arm64.dmg`、`.zip`、`.zip.blockmap`、`stable-mac.yml` |
| `release:desktop:linux` | Linux（`linux,tokenworks`） | `TokenWorks-<版本>-linux-x86_64.AppImage`、`stable-linux.yml` |

构建走官方 `package-target.ts` 的签名路径，由 `TOKENWORKS_RELEASE=1` 加 `TOKENWORKS_IDENTITY=release` 选出学校模式（`deepseek.patch` 里的 `scripts/tokenworks-release.mjs`）。与 DeepSeek 正式版的区别：

- 不读 DeepSeek 的发布预设和上传设置，不写它的发布记录，不开官方品牌（前端仍用 `local` 档，与测试包相同），本地打包工作区而不是 npm 发布集。
- Windows 签名：官方流程逐个文件调用 `ci/codesign.ps1 -Path <文件> -Force -NoTimestamp`（YubiKey 83 槽，见 [CODESIGN-RUNNER.md](../ops/CODESIGN-RUNNER.md)），时间戳、签名缓存和逐文件校验仍由官方流程做：主签名后由 `windows-sign.mjs` 的 `completeWindowsSignature` 用 `signtool timestamp /tr http://timestamp.digicert.com /td sha256` 加 RFC 3161 时间戳，最多试三次，校验带时间戳后才替换文件，失败则整个打包失败；`ci/build-desktop-release.ps1` 最后再核对安装包带时间戳。证书由 `codesign.ps1 -ExportCertificate` 从槽里导出。整个构建跑在签名机的会话里，所以作业只认受保护标签。
- macOS 签名与公证用官方流程，但和旧流程一样直接用 Runner 钥匙串里的 Developer ID 证书，不导出 .p12（官方流程原本要 .p12 导入临时钥匙串）。`ci/build-desktop-release.sh` 自动取钥匙串里第一个 Developer ID Application 和它的团队号，公证用 `tokenworks-notary` 配置；`SIGN_IDENTITY`、`NOTARY_PROFILE` 可覆盖。
- Linux 的 AppImage 没有代码签名。
- macOS 只把 DMG 交给苹果公证，再用公证给 DMG 里 App 发的票据给 ZIP 用的 App 盖章（`package-macos.ts` 的 `notarizeOnce`）。官方流程把 DMG 和 ZIP 各上传一次，11-14 作业里两份共约 1.25 GB，公证占了 24 分钟打包中的 18 分钟。App 票据取不到时自动退回单独公证 App。

**构建耗时**（2026-11-14 标签流水线）：Windows 28 分钟，macOS 14–25 分钟（随 mini 到苹果的网速变化），Linux 13 分钟。为缩短这几项：

- 打包只跑官方 `build --scope artifacts`；测试和脚本的类型检查 `build:check` 在打包后与学校检查同时运行，失败照样中止构建。
- 门禁并发三个平台都是 2（Windows 原为 1）。
- `tools/build/build-campus.mjs` 把自带锁文件的五个包（知识工作室、邮件、文献、批注、微信；远程访问插件 11-29 已删）的 `npm ci` 与 `npm run check` 并行跑，默认同时 3 个（`TOKENWORKS_CAMPUS_BUILD_CONCURRENCY` 可改；Windows 开发机上的作业设为 1，同时跑会让文献插件的测试超时），每个包的输出跑完后整段打印。

**应用内更新**。地址统一在 `edition/publisher/desktop-updates.json`（0.2.206 起是 `https://tokenworks.ustc.edu.cn/desktop`；0.2.201–0.2.205 打包的是 `https://id.ustc.edu.cn/tokenworks/desktop`，所以发版时两边都写，见 [UPDATES-SERVER.md](../ops/UPDATES-SERVER.md)），与旧版的 `/tokenworks/updates/` 分开，109 及更早版本的旧更新器读不到 201；从 109 升 201 仍走迁移清单。

- Windows：沿用学校的 Ed25519 签名清单（`software-update-feed.mjs`，密钥与旧更新源相同，`distribution` 为 `tokenworks-desktop`）。清单在 `<地址>/stable/latest-windows-amd64.json`（另有 `.sig`），安装包须放在 `<地址>/stable/` 下。
- macOS：0.2.206 起与 Windows、Linux 同一条签名清单路径（2026-11-24 安全审计 U1）。客户端读 `<地址>/stable/latest-darwin-arm64.json` 及 `.sig`，核对签名、有效期和版本下限后，用清单里的 SHA-512 让 electron-updater 下载 `<地址>/stable/mac-arm64/` 下的 zip，下载后和交给 Squirrel.Mac 之前各按清单的 SHA-256 与字节数再核对一次；Squirrel.Mac 另外要求新包是同一 Developer ID 签名并公证的。`stable-mac.yml` 继续原样发布，只给 0.2.205 及更早的 macOS 客户端（它们仍可被降级，升到 206 后才受保护）。
- Linux：与 Windows 同一条签名清单路径（2026-11-15 安全审计 #4 起）。客户端读 `<地址>/stable/latest-linux-x64.json` 及 `.sig`，用安装包里的 Ed25519 公钥验签、要求清单带未过期的 `expiresAt`，下载完整 AppImage 后核对清单里的字节数与 SHA-256，`quitAndInstall` 前再核对一次；不再读 yml，也不做 AppImage 差异下载。清单由 `tools/release/desktop-update-source.mjs linux` 生成。过渡期：此前的 Linux 客户端仍读 `<地址>/stable/linux-x64/stable-linux.yml`（无签名，只靠 HTTPS 和 SHA-512），所以构建仍产出它、发布仍写它，等 Linux 用户都升到带此改动的版本后再停。
- 所有签名清单（Windows、Linux）都必须带 `expiresAt`，缺失按 `invalid-expiry` 拒绝；发布脚本写 90 天（0.2.206 起；此前是 365 天），三个月内没有新版本时须重新发布当前版本续期，否则 Windows 和 Linux 客户端会提示清单已过期、收不到更新。
- 测试包没有这些配置，菜单里不显示「检查更新」。三个平台都还不支持强制更新。

**发布**：`ci/release-desktop.sh <版本>` 先逐个平台把云盘上的文件整个读一遍重算 SHA-256，必须与该标签 CI 作业留下的一致（只读令牌取回；11-25 起：以前只比云盘上的 `.sha256`，换掉安装包而不动 `.sha256` 也能通过，每个文件多花一两分钟；构建记录改从「该标签、该提交」的流水线按作业编号取，不再按标签名取，新取法出问题时可临时加 `CI_RECORD_BY_REF=1` 改回），核对不了的平台整个跳过，校验值不符则中止；然后确认后建发布页（安装包与 `.sha256`），写 tokenworks-updates 的 `static/desktop/stable/`：Windows 与 Linux 的签名清单（`latest-windows-amd64.json`、`latest-linux-x64.json`）与安装包的 `.sha256`、`mac-arm64/stable-mac.yml`、过渡期的 `linux-x64/stable-linux.yml`，安装包、zip 与 blockmap 照旧经跳转表 302 到云盘（路径前缀 `/claude/tokenworks-updates/desktop/`，nginx 配置见部署手册 §7.6）。最后在 `~/tokenworks-releases/migration-<版本>.json` 生成迁移清单草稿，提交更新源并询问是否推送。

- Mac 包在本机出时：`bash ci/build-desktop-release.sh <输出目录>`，`pwsh ci/upload-release.ps1 -Output <输出目录>` 传云盘，发布时设 `MAC_LOCAL_DIR=<输出目录>/publish`，改为与本机文件核对。
- `SWITCH_DOWNLOADS=1` 同时把三个固定下载入口切到本版（迁移第 7 步）；`UPDATES_ONLY=1` 跳过建发布页。
- 同步脚本与校验器以本仓库 `deploy/` 为准：有变化时随本次提交带进更新源，脚本会提示，推送后按 [UPDATES-SERVER.md](../ops/UPDATES-SERVER.md) 在服务器上重装。同步脚本只运行装在服务器 `~/nginx/bin/` 的校验器，不用仓库里的那份。
- 写更新源、迁移清单和固定下载入口时，校验值一律用核对阶段确认过的那份（不再从云盘重读 `.sha256`）。迁移清单里 Mac、Linux 的 `link` 条目也带 `sha256`（64 位小写十六进制）和 `bytes`（正整数），与 Windows 的 `installer` 条目同名；`SWITCH_DOWNLOADS=1` 时同时写 `static/desktop/stable/<版本>/<安装包>.sha256`。
- 更新源和迁移清单用同一把私钥（钥匙串 `tokenworks-sparkle-key`）。迁移清单不自动发布，何时签成 `remind`、`required` 见 [MIGRATION-201.md](../ops/MIGRATION-201.md)。
- 备用更新公钥（0.2.206 起）：`edition/publisher/desktop-updates.json` 的 `backupPublicKey`，正式版的 Windows、Linux 客户端对签名清单两把公钥都认；nightly 不带。对应的私钥由负责人离线保存，平时不用，只在主私钥丢失或泄露时拿来签一次更新，把用户带到换了新主公钥的版本。0.2.205 及更早的客户端不认备用密钥；macOS 更新不走签名清单，迁移清单也只认主公钥，都不受它保护。
- Windows 发布者校验（0.2.206 起）：`desktop-updates.json` 的 `windowsPublisher` 写着单位名称、统一社会信用代码（证书主体的 serialNumber）和受信公钥（DigiCert Trusted Root G4）。Windows 客户端下载完更新包、核对过清单里的 SHA-256 之后，还要求安装包带着这个发布者的 Authenticode 签名，证书链要在安装包自带的证书里验到受信公钥，否则报 `untrusted-publisher`、不安装。校验是纯 JS（`edition/shared/authenticode.mjs`），不调用 PowerShell；不查证书有效期和吊销。正式构建签完名后用 `tools/release/check-installer-publisher.mjs` 跑同一段代码，通不过就中止。**换证书时注意**：新证书的单位名称、信用代码不变且仍由 DigiCert Trusted Root G4 签发时不用改；换了签发机构，要先发一个把新根公钥加进 `trustedKeys` 的版本，等用户升上来再用新证书签名，`trustedKeys` 只增不减。

**云盘上已发布的文件**（2026-11-28 审计 N2）：`TokenWorks/<版本>/` 下的文件一经上传就不再替换。分享直链按路径指向文件，路径下的文件一换，跳转表、三个固定下载入口和发布页发出去的就跟着换了，链接本身不变；Linux AppImage 没有代码签名，首次安装的用户察觉不到。

- `ci/upload-release.ps1` 先列出云盘目录：已有同名文件时整个读回算 SHA-256，内容相同就跳过（标签作业重跑、Mac 包先从本机传过都没问题），内容不同就报 `already published … CI never replaces a published file` 并让作业失败；新文件用 `rclone copy --immutable` 上传，`.sha256` 也一样，不再用 `--ignore-times` 强制覆盖；上传后每个文件都读回核对。
- 作业报这个错时不要删云盘文件再重跑。负责人先比对：云盘上的文件与该标签作业留下的 `.sha256` 一致，说明这次是不可复现的重新构建，保留云盘上的，新构建丢掉即可；对不上，说明云盘被改过，按事故处理（下线固定入口、查 Runner 和网盘的操作记录），确认原因后在网盘网页上手工处理。构建出了不同的字节而又需要发布时，改版本号重新发版，不复用已发布的路径。
- Runner 的 rclone 凭据对 `TokenWorks/` 仍有写权限（nightly 每天在这些机器上跑 dev 的代码），`--immutable` 只管住本仓库的脚本，管不住拿着同一凭据的别的程序。权限分开之前，靠 `tools/release/verify-published-downloads.mjs` 定期核对公开下载地址发出去的文件，用法见 [UPDATES-SERVER.md](../ops/UPDATES-SERVER.md#定期核对已发布的下载与清单有效期)。

**演练**：在 GitLab「运行流水线」选受保护的 `dev`，设 `BUILD_RELEASE_DESKTOP=1`，三个作业用正式身份和正式签名出 `<productVersion>-test.<日期>.<流水线>.<作业>` 的包，只归档到 Runner、不上传不发布。`RELEASE_PLATFORMS` 可只选部分平台（如 `macos`）。本机演练 macOS：`bash ci/build-desktop-release.sh <输出目录>`。演练包和测试包一样只给项目成员验收。

**首次运行前要在 Runner 上准备**：签名机装好新底座的构建环境（与 `build:official:windows` 相同，`D:` 盘可用）；mini 放好新底座 Node 的压缩包（`~/tokenworks-toolchain/node-v<版本>-darwin-arm64`，2026-11-13 已有 24.22.1 和 24.22.3，后者是 0.2.2-rc.2 底座所需），钥匙串里已有的 Developer ID 与 `tokenworks-notary` 沿用，构建缓存 `~/tokenworks-build-cache/{runtime,media}` 从负责人 Mac 复制（直接下载曾因 ECONNRESET 失败；底座或随包组件升级后要重新复制，缓存按 sha256 命名，旧文件不会被复用）；Linux Runner 同 `build:official:linux`。

## 11 月 12 日：0.2.201 演练记录

演练和测试构建中实际遇到的问题，下次发版前对照检查。

- **流水线要手动发起。** 合并请求自动触发的流水线只有 `check` 和改到代码时的 `check:campus`（在开发机上构建官方源码与校园插件并跑 `Check-Campus.ps1`，不打安装包；`-DevelopmentOnly` 与打包构建一致遵守 `DSH_GATE_CONCURRENCY=2`）。原来跳过探针的手动作业 `check:campus:fast` 已于 2026-12-15 删除：它的范围完全落在 `check:campus` 内；只跑测试的校园检查改用 `node tools/checks.mjs run campus --fast`。开发机上的作业把 Python 运行时等下载按校验值缓存在构建盘的 `.cache/runtime`，第一次之后不再联网下载。npm 缓存也放在构建盘的 `.cache/npm`（默认的用户目录不在 Defender 排除范围内，邮件、知识工作室的 `npm ci` 因此要 3 到 5 分钟）。`check:campus` 和 `check:campus:linux` 还会复用内容没变的校园插件包：暂存后的包内容、Node 版本、平台和 `desktop.lock.json` 都相同、并且这台机器上已经通过过，就直接用本机 `campus-builds` 缓存里那份构建，跳过 `npm ci` 和 `npm run check`（`TOKENWORKS_CAMPUS_BUILD_CACHE`，每个包留最近 2 份）。只有检查用它，出包的作业始终全新构建，因为合并请求里未审查的代码也在这台机器上跑。同一合并请求再推送时，旧流水线里还没跑完的 `check`、`check:campus`、`check:campus:linux` 会被自动取消（作业标了 `interruptible`，项目设置里的「自动取消冗余流水线」需保持打开）；dev、标签和网页运行的流水线不受影响。测试构建和演练都要在「运行流水线」里选 `dev` 并带变量（`BUILD_OFFICIAL_DESKTOP=1` 或 `BUILD_RELEASE_DESKTOP=1`）。（旧底座的手动作业 `build:windows`、`build:linux`、`build:macos-arm64` 已于 2026-11-22 删除。）
- **`check` 由 Windows 开发机和 Linux 检查机分担**（标签 `tokenworks,dev`，见 [CI-STRATEGY.md](CI-STRATEGY.md)）。新增只带这两个标签的作业，必须在两种系统上都能跑。
- **改到 Linux 打包、更新或官方补丁的合并请求，另跑 `check:campus:linux`**（Linux 开发机，约 35 分钟）。12-16 起它跑完整的校园组（含运行时探针，与 Windows 的 `check:campus` 同一份清单）。触发路径列在 `.gitlab-ci.yml` 该作业的 `changes` 里；新增 Linux 专属脚本时记得加进去。
- **签名期间不要远程桌面连接签名机。** RDP 会话里 YubiKey 对签名进程不可见（`Unsupported Connection type`），签名失败。先断开，再用 `CODESIGN_TEST=1`、`CODESIGN_CHECK_ONLY=1` 的流水线确认证书可见。
- **mini 要保持桌面登录。** Runner 是登录会话里的 `sh.brew.gitlab-runner`，登录钥匙串随桌面登录解锁；重启后不登录桌面，签名和公证会因钥匙串锁定失败。SSH 里检查 `xcrun notarytool history --keychain-profile tokenworks-notary` 之前要先 `security unlock-keychain`。
- **mini 的 electron-builder 工具缓存。** DMG 作业要 `~/Library/Caches/electron-builder` 里的 `dmg-builder`、`7zip`、`icons`；mini 直接下载曾被对端中断，留下不完整的目录。从负责人 Mac 用 rsync 复制同一目录即可，electron-builder 升级后要重新复制。
- **Runner 外网下载失败先重试。** Windows 的「准备运行时」出现过一次 `fetch failed`，重试即通过。连续失败再查 Runner 的代理。
- **macOS「The timestamp service is not available.」**：苹果时间戳服务偶尔不响应（11-30 两次 nightly 的 Mac 作业都因此失败）。`ci/build-desktop-release.sh` 在 PATH 前放了一个 `codesign` 包装，官方打包签名时遇到这条报错最多重试 4 次（间隔 10–40 秒），其他报错原样失败。连续重试仍失败，先在 mini 上 `curl -I http://timestamp.apple.com/ts01` 看能否连通。
- **上传失败时重试只补上传。** 标签和 nightly 的版本号在重试时不变：已签名归档到 Runner 的 `tokenworks-releases/<版本>/` 后，重试不重新构建，按 `.sha256` 核对归档后恢复 `publish/`、`evidence/` 与 `version.txt`，再由 `ci/upload-release.ps1` 补传（11-30 首个 nightly 因云盘未建 `TokenWorks-nightly` 资料库 403）。要真的重建，先删掉该版本的归档，且只能在上传前；云盘上已有的文件不会被替换。演练包的版本号带作业编号，不受影响。三个平台的归档判断、恢复、写入都在 `tools/build/release-archive.mjs`（R6 第 ③ 步起）：写归档的最后一步才写 `<平台>.done`（`win-x64.done`、`mac-arm64.done`、`linux-x64.done`），有它才算已归档；恢复时每个安装包都要有 `.sha256`（Windows 另要 `.sha512`）并核对通过，缺了也不上传；只恢复属于本次构建的文件。归档目录里有本次构建的文件却没有 `.done`（上次写到一半被杀，或切换前的旧 Windows 归档）时作业直接失败，不重建也不上传，由负责人核对文件后补上 `.done`，或删掉该版本的归档重建。
- **检查链只在 Windows 上完整运行。** `tools/Check-Campus.ps1` 约 58 项（2026-12-15 起清单在 `tools/checks.mjs` 的 campus 组），改动界面组件或插件注册位置后，对应的替身测试容易过时（这次是 `shell.overlay` 上多了一个页面、「关于」页用了新的基础组件）。底座或设置页改动后尽早在 `dev` 上跑一次 Windows 测试构建，不要留到发版当天。
- **`dev` 的推送与合并限 Maintainer。** `dev` 上的演练会用学校证书签名，所以它和 `main` 一样只允许 Maintainer 推送和合并；其他成员提合并请求到 `dev`。

## 当前范围

桌面通用行为跟随官方底座，校园功能沿用现有插件。构建和运行不依赖 EduWork 检出或发布包。旧底座的后台自动下载安装、差异包调度、跳过版本、GPU 自动切换和崩溃自动上报不再迁入。

学校签名配置正常下载和更新。开发包没有正式软件更新配置或强制更新策略；软件更新流程只在隔离测试源验收。

## 11 月 7 日审阅修订

`AGENTS.md` 保留精简版。待办恢复到 `docs/planning/BACKLOG.md`；Mermaid 和糯籽来源恢复到 `docs/upstream/plugins/`；会话恢复说明迁到 `docs/ops/SESSION-RECOVERY.md`；上游差异恢复到 `docs/upstream/UPSTREAM-GAPS.md`。MR 描述沿用此路径映射。

补全官方上报、账号和搜索关闭策略，在用户偏好之后生效。宿主设置 `DSH_TELEMETRY_DISABLED=1`，桌宠通道凭据改由继承管道传入。手机端收回新增的定时任务操作；语音不再传执行策略参数；登录浏览器打不开时可在原生窗口复制链接；交付文件恢复 64 条上限。归档仍只连带删除子 agent 会话，保留普通分叉。

启动验收发现官方账号关闭后仍被欢迎页读取，已改为校园版只读取语言并进入工作区。启动回归、官方构建、类型检查及 35 个校园包构建通过。真实开发窗口显示学校登录页；主动模拟浏览器打开失败后显示原生“复制登录链接”。桌宠管道、64 条上限、归档删除和最终配置禁用策略通过真实宿主测试；91 处许可文件随包保留。负责人通过复制链接完成真实学校认证；开发窗口自动加载 DeepSeek Flash (V4.1)，测试消息正常返回并完成。回执机制留待单独 MR，不把生成后自校验视为独立审计。

11 月 8 日，受保护 dev 的 [Windows 作业 31742](https://git.ustc.edu.cn/wangfeng/tokenworks/-/jobs/31742) 通过完整构建、校园回归和安装包运行检查；本地视频、语音合成和 Whisper 转写实测通过。版本 `0.2.108-test.20261108.469.31742`（提交 `d14d4f3a`）已归档到 `C:/tokenworks-releases/`，安装包签名状态为 `NotSigned`。

[Linux 作业 31754](https://git.ustc.edu.cn/wangfeng/tokenworks/-/jobs/31754) 通过完整构建、类型检查、校园插件回归及最终包运行检查。版本 `0.2.108-test.20261108.479.31754`（提交 `37146736`）已归档到 Runner 的 `~/tokenworks-releases/`。本轮修复了 Electron 与 libvips 的 GLib 冲突，以及 Whisper 模型和 AppImage 工具下载失败。图像、终端、文档转 PDF、最终禁用策略及校园配置启动通过实测。两端安装包均未签名，正式更新源未变。随后按负责人授权补传到仅项目成员可访问的包仓库：[Windows 下载](https://git.ustc.edu.cn/wangfeng/tokenworks/-/packages/1387)、[Linux 下载](https://git.ustc.edu.cn/wangfeng/tokenworks/-/packages/1386)。上传作业 31822、31823 通过；服务端文件哈希与构建记录一致，成员认证下载返回 206，未登录下载返回 401。未创建正式发布。

随后收到 Ubuntu 26.04 的 `libfuse.so.2` 启动报错：31754 的运行检查使用解包目录，未覆盖 AppImage 启动器。已改用静态 AppImage 运行时；新 Linux 包 `0.2.108-test.20261108.481.31835` 通过构建和回归，作业 31839 直接运行归档 AppImage，确认学校登录按钮可操作并核对截图。[新 Linux 下载](https://git.ustc.edu.cn/wangfeng/tokenworks/-/packages/1388)替代 1386。

设置导航补回旧版图标，真实 Windows 开发窗口已确认各项图标、单个归档图标以及桌宠和归档页面正常。Windows 作业 31837 通过完整构建、校园回归和包内运行检查；[新 Windows 下载](https://git.ustc.edu.cn/wangfeng/tokenworks/-/packages/1389)，版本 `0.2.108-test.20261108.483.31837`，替代 1387。两个新包均未签名，上传文件哈希与构建一致，成员下载返回 206，匿名下载返回 401。正式更新源未变。

Linux 真实学校登录与对话、macOS 构建与实机验收尚未完成。来源回执机制仍待单独讨论；四个旧 Windows Runner 目录按负责人决定保留。

## 11 月 10 日：启动闪屏与 Linux 托盘

#39 跟进。启动进度页结束后，学校登录层要等配置和账号状态返回才出现，中间会露出未登录的首页和官方品牌。dsh-oidc 改为在进度页之后先放一层同色遮盖，知道已登录或登录框出现后撤掉，最长 15 秒；登录框不出现的情况（首页不是空白对话）3 秒后也撤掉。

Linux 学校版补回托盘图标（用应用 PNG），关闭窗口隐藏到托盘并首次提示；托盘建不起来时改为最小化，不再隐藏到找不回的状态。官方版 Linux 行为不变。旧版清理脚本的 PowerShell 不再带 `-ExecutionPolicy Bypass`。启动测试新增 3 个 Linux 托盘用例；整份启动测试的失败项与修改前一致（构建目录环境下原有 34 项），类型检查通过。待 Ubuntu 实机确认托盘和任务栏图标。

## 11 月 10 日：启动闪页、设置菜单与默认配色

用调试端口逐帧录制 0.2.201-test.0.8 的 Mac 启动过程，进度页和工作区之间闪过的是校园配置闸门“正在准备学校登录”，约 0.1 秒：闸门在配置状态读回前就画出完整面板。现在状态未读回或学校服务启动中只显示与进度页同色的空白，需要用户处理或 1.5 秒后仍未就绪才显示面板。

设置菜单原先按各插件自报的 order 排列，15 项中功能、维护和数据混在一起。官方设置导航增加 `settingsSectionOrder` 服务，tokenworks-desktop 提供四组顺序：常用（通用设置、模型、Agent 预设）、功能（技能、内置插件、邮件助手、微信、自动继续、桌面宠物）、数据（个人概览、归档会话、导入旧会话）、维护（校园配置、故障诊断、关于）；跨组处画分隔线，未列出的项排在功能组末尾，各插件不改自己的 order。官方版没有提供该服务时行为不变。配色默认改为科大蓝，「DSH 原版」仍可选择，卸载配色插件时恢复 DSH 原版。

各设置页共用一个滚动区，切换页面时沿用上一页的滚动位置。现在切换到另一页时回到顶部，重复点当前页不动。

设置菜单去掉「校园配置」和「导入旧会话」：配置缺失或出错时由启动闸门显示同一面板，旧会话在首次启动时自动导入。数据组只剩个人概览和归档会话，维护组只剩故障诊断和关于。

Agent 预设页恢复 0.2.104 起的分组：「词元工坊预设」排在内置和自定义之前，卡片标签显示 USTC。官方预设页增加可选的 `agentPresetDistribution` 服务，由 tokenworks-desktop 提供；官方版没有该服务时不变。四个预设 id 由 `tw-` 改为 `ustc-`（`ustc-standard`、`ustc-research`、`ustc-teach`、`ustc-study`），新安装默认 `ustc-standard`。官方预设注册表增加 `aliases` 配置，`edition/distribution.json` 的 `agentPresetAliases` 把旧 id 映射到新 id：从 0.2.109 导入、记录着 `tw-*` 的会话和已保存的默认预设仍能打开，列表只显示新的四个。预设行还可写 `persona`（`prefix`/`suffix`）：构建时合并进从官方模式复制来的 `persona` 行，`suffix` 落在系统提示词末尾且只在该模式的会话里生效；四个模式都用它追加公式书写规范（`$$` 闭合符单独成行）。

设置页按 [设置页 UI/UX 规范](SETTINGS-UI.md) 做第一批小改动（评估见 [2026-11-10 的记录](../audits/SETTINGS-UI-AUDIT-2026-11-10.md)）：

- 通用设置的「模型请求总并发」去掉保存按钮，离开输入框或按回车即保存，与同页其他行一致。
- 「故障诊断」不再单独占一个设置页，成为「关于」页「维护」分组里的一行；「关于」页新增 `settings.about.maintenance` 列表槽位，别的插件可以往里挂维护操作。设置菜单的维护组只剩「关于」。
- 「关于」页的组件状态和插件标签改用官方 `Tag`，底座链接改用链接色；插件来源里有名称的插件不再并排显示包名，包名留在悬停提示里。
- 「邮件助手」分成「账号」和「Agent 权限」两组；「技能」的分组小标题改成官方通用设置的写法。
- 「自动继续」设置页去掉上游仓库的求 Star 链接（第三批起整页换成我们自己的页面，这条补丁已随之删除）。

这一批没有做的：通用设置底部的「当前版本」仍显示官方底座版本（取自构建变量 `DSH_CLIENT_VERSION`，同一变量还用于别处，要改官方补丁）；模型页「已连接」标签随第二批重排一起改；预设名里的「（词元工坊）」未动，去掉后模式菜单里会和官方的「标准模式」重名，需要先定。

设置页第二批（我们自己的页面重排）：

- 模型页的学校模型改成卡片：平时只有名称、一句说明和能力，「详情」里才有模型 ID、上限和本机上下文上限；各模型的输入先暂存，整组共用底部一个保存按钮，有改动才出现。学校 / 企业服务卡片改用官方卡片、`Tag` 和小号按钮。`tokenworks-models` 与正式版共用，`lib/client.js` 已按 EduWork 产品构建的同一组 esbuild 选项重新生成；旧底座的基础组件没有 `Tag` 时退回普通标签。
- 桌面宠物：选中的形象加「使用中」标签，描边用内阴影加粗而不改卡片大小；作者名最多两行；大小由浏览器滑块改成加减按钮，每次 10%。
- 关于：分组标题收成一级小标题，组件和插件来源卡片改用官方卡片的描边、圆角和内边距。
- 个人概览：字号收到 12、13、14 和大数字的 20，字重只用 400、500；统计卡片改用官方卡片。

这一批在本地预览页里看过浅色效果（官方基础组件源码加应用里导出的变量），没有在真实应用和深色模式下验收。评估里「微信、桌面宠物内容区比别的页面宽 5px」不是问题：那是页面不够长、没有滚动条时的宽度。

设置页第三批（引入的插件）：

- 自动继续：设置页改由 tokenworks-desktop 提供（`src/auto-continue-settings.js`），用官方的设置行、`SettingsForm` 和字段组件，读写同一个配置命名空间 `auto-continue`，今日统计和已暂停会话走插件原有的两个接口。常用的开关改了就生效；次数、间隔、循环判定和发送的文本收在「高级设置」里，点保存才写入，时间按秒显示。上游的设置卡片挂在官方桌面没有的位置，不再显示。`tools/patch-auto-continue-official-runtime.mjs` 不再改上游的客户端产物，只保留两处接口鉴权；`test/auto-continue-fields.test.mjs` 对照上游源码检查字段名和开关默认值，升级上游后字段变了会报错。上游新增的设置项不会自动出现在页面上。
- 归档会话：只改页首。大标题对读屏软件保留、界面上不显示，说明文字改成 13px 次要色（`tools/patch-archive-official-runtime.mjs` 多两个样式锚点；1.4.1 起多三个，另去掉页首卡片外框）。页内标签页对应不同的列表，保留。
- 微信：折叠行摘要只写目录是否已设置，不显示本机路径；保存按钮移到右侧；「已知限制」去掉表情符号。

关于页的插件来源不再显示包名：宿主在插件没有自带名称时把包名当名称返回，现在这种情况改用 `BUNDLED_TITLES` 里登记的显示名称；测试会在新增随包插件既没有自带名称也没有登记时报错。

预设名和版本号（0.12 验收后）：

- Agent 预设页里，词元工坊预设的卡片标题不再带「（词元工坊）」，分组标题已经说明来源，原先标题被截断成「标准模式（词…」；悬停仍显示全名。对话框的模式菜单没有分组，继续显示「标准模式（词元工坊）」，与官方的「标准模式」区分。做法同 0.2.104。官方预设页的 `agentPresetDistribution` 服务增加可选的 `cardName`。
- 通用设置底部的「当前版本」不再显示。那里是官方底座的版本（构建变量 `DSH_CLIENT_VERSION`，账号接口也用它，不能改值），和「关于」页的产品版本不一致。官方通用设置增加可选的 `settingsVersionRow` 服务，tokenworks-desktop 提供 `{hidden:true}`；官方版没有该服务时照常显示。

0.13 验收后的三处修正：

- 设置面板的内容区固定留出滚动条的位置（`scrollbar-gutter: stable`）。原先短页面没有滚动条、长页面有，切换页面时内容宽度差 5px，看起来跳一下。
- 关于页的「办公文档环境」在 Mac 和 Linux 上一直显示缺失：检查六个 Python 文档库时只按 Windows 的目录找（`python.exe` 旁的 `Lib/site-packages`），而 Mac、Linux 的库在 `../lib/python3.x/site-packages`。库本身随包都在，只是检查写错了；现在按平台找（`dsh-component-inventory/lib/office-site-packages.js`）。
- 词元工坊预设的卡片补上「模式说明」和「如何使用」。四个预设目前都从官方标准模式复制，沿用标准模式的说明，弹窗标题显示预设自己的名字。官方预设页的 `agentPresetDistribution` 服务增加可选的 `guideOf`；预设不再复制标准模式时测试会提示要写单独的说明。

扩展入口（技能、插件）的整理。原则是一个词只对应一个入口，侧栏保持官方的平铺面板：

- 技能只在侧栏有入口，设置里不再重复放一页。
- 设置里的「内置插件」是两百多项底层清单，面向开发者，只在打开「开发者工具」后出现在导航里；普通用户看「关于 → 插件来源」。官方设置导航的 `settingsSectionOrder` 服务增加可选的 `hidden`、`version`、`subscribe`。
- 侧栏「更多」原先保留（取消固定的入口的去处）。0.2.204 起去掉（负责人 11-17 决定）：它的「浏览更多插件」「创建你的插件」和「插件」页重复，插件只保留一处入口。官方 `ui-sidebar` 增加可选的 `sidebarMoreMenuPolicy` 服务，`hidden()` 为真时不显示侧栏「更多」，也不再能取消固定，所有入口常驻；由 tokenworks-desktop 提供。会话页签和右侧栏的「更多」不变。
- 侧栏顺序（0.2.204）：插件（官方 0）、技能（3，dsh-skill-manager）、MCP（6，tokenworks-desktop 的占位页，即将推出）、自动化任务（官方 10）。前三个决定智能体会做什么，最后一个决定什么时候做。
- 技能页改为卡片排列；官方底座的底层技能（`office`、`office-docx`、`office-pptx`、`office-xlsx`、`dsh-doc`、`diagnose-windows-sandbox-acl`）不在技能页列出，启用状态不变（`dsh-skill-manager/lib/view-model.js` 的 `hiddenBuiltinSkills`）。Word、Excel、PPT 由 Studio 的三项技能使用官方 Office 流程。0.2.205 起 `distribution-policy.json` 关掉官方的 `skill-office` 条目：Studio 已把官方 Office 流程并进 `artifact-documents`、`artifact-spreadsheets`、`artifact-presentations`（连同 `office`、`office-render` 等辅助技能），模型原来会同时看到 `office-docx` 和 `artifact-documents` 两份。
- 通用设置增加「允许安装和创建插件」，存在 tokenworks-desktop 的配置里（`allowPluginAuthoring`）。原先默认关闭，0.2.201 发版前负责人决定默认打开（2026-11-13），用户可关闭；同时新建的配置默认启用官方的「自动授权审查」（`project-manager.ts` 的 `NEW_PROFILE_BUNDLES`），它只是在权限菜单里提供「自动审查」，可在「插件」页关掉。关闭时「插件」页没有「添加插件」，各处「更多」菜单没有「创建你的插件」；「浏览更多插件」只是打开插件页，保留。官方插件页和「更多」菜单读取可选的 `pluginAuthoringPolicy` 服务，官方版没有该服务时照常显示。「创造模式」预设跟随同一个开关：关闭时不出现在对话框的模式菜单和 Agent 预设页，预设页里「用创造模式创建预设」的按钮也不显示；已经在用创造模式的会话不受影响。宿主侧同样生效（2026-11-15 安全审计 #17）：tokenworks-desktop 的宿主部分提供 `pluginAuthoringPolicy` 服务，官方插件管理的 `installBundle`（插件页、Agent 的 plugin 工具、创造模式装插件都走它）在开关关闭时直接拒绝，不运行 pnpm；已装插件的更新不受影响。
- 邮件助手、微信、自动继续、桌面宠物的配置继续放在设置里。官方的设计是插件配置放在「插件」页，这里是有意不跟：师生认的是功能名。

2026-11-12 去掉与官方重复的「批注」入口：

- 回复里选中文字后原来有两个做同一件事的按钮：官方的「引用文本」和 `@eduwork/dsh-annotation` 的「批注」。保留官方的，去掉批注的选区按钮、批注编辑框、输入框旁的汇总和回复底部的编号。「旁问」不受影响。
- 插件没有整个删除。已发送的批注以结构化前缀写在用户消息里，去掉插件后旧会话会直接显示协议文本，所以保留显示部分（`src/client/sent.js`）和宿主侧整理，客户端产物从 27 KB 降到 8 KB。关于页里它的名称改为「历史批注显示」。
- 升级前留在输入框草稿里、还没发送的批注不再有专门的显示和编辑界面。

2026-11-12 新底座不再内置「自动继续」：

- 官方的 `llm-retry` 在我们的组合里是启用的：限流、服务端错误、超时、传输错误和空响应在同一轮里最多重试 5 次，间隔 0.5 到 10 秒；`repeat-tool-reminder` 在模型重复调用同一工具时提醒。
- `dsh-client-auto-continue` 在我们的包里一直默认暂停，默认状态下不起作用。去掉后默认用户的行为不变；手动打开过它的人失去两项：应用重启后恢复被打断的会话、继续前检查上一步工具是否已执行。
- 一并删除：`edition/plugins/dsh-auto-continue`、两处宿主鉴权补丁和它们的测试与探针、tokenworks-desktop 里我们自己写的设置页和字段表、设置导航里的「自动继续」一项。配置里遗留的 `auto-continue` 命名空间不再有人读。
- 没有实测的一点：官方重试依赖模型服务把失败归类成限流、超时等类型，学校网关返回的错误是否都被正确归类，只读过代码，没有断网试过。测出不生效时应修归类，不恢复这个插件。

2026-12-16 供应链检查后补底座自带依赖的安全修复（负责人 12-16「全都修复」）：

- 扫已安装的每夜构建版 `app.asar` 发现：主进程（`dsh-api-gateway`）带 ws 8.21.3，运行时带 tar 7.5.24（`dsh-upstream-skills`）和 `@modelcontextprotocol/server` 2.2.0（`dsh-cua-mcp`）。根锁文件看不出这些，判断包里带什么要扫包。
- `pnpm-workspace.yaml` 和 `project-manager.ts` 的 `TOKENWORKS_RUNTIME_SECURITY_OVERRIDES` 两处同时加：`ws@>=8.0.0 <8.23.2 → 8.23.2`（GHSA-37g9、GHSA-rx28、GHSA-w7p6，高危）、`@modelcontextprotocol/server` 与 `@modelcontextprotocol/core` `>=2.0.0 <2.3.1 → 2.3.1`（GHSA-46jr、GHSA-jm63 高危，GHSA-rvq5 中危；与已有的 client 覆盖同版本）。
- tar 没有用全局覆盖：官方构建脚本和钉钉连接器也用 tar 7，tar 8 的接口不兼容。只把 `dsh-upstream-skills` 的依赖改成 `^8.1.7`（锁里解析到 8.1.8，8.1.9 未过 pnpm 的发布时长门槛），`src/archive.ts` 从 tar 7 的流式 `t()` 改为 tar 8 的 `entries()` 逐条读取，路径、顶层目录、文件类型、重复、大小上限的检查和报错文字不变；测试夹具里 `Header.block` 在 tar 8 是 `Uint8Array`，类型跟着改。
- 验证：官方检出（181d6850 + 补丁）`pnpm install --frozen-lockfile` 通过；upstream-skills 42 项、cua-mcp / mcp-client / api-gateway / 桌面共 41 个文件 854 项通过；全仓 typecheck 5 项门禁通过。
- 没做：CUA Windows 辅助程序的 System.Text.Json 11.0.0（GHSA-jhxf、GHSA-mr7c）。11.0.1 只在 .NET Framework 版本里把程序集版本升到 11.0.0.1，net10 版本仍是 11.0.0.0，官方 net10 测试工程引用 net48 协议库时编译报 CS1705；交付的辅助程序本身能编过。CUA 学校默认关、输入来自本机，等官方处理。

2026-12-16 供应链检查后换自带浏览器（上游稳定版审计通过即升）：

- Chrome for Testing 159.0.8154.59 → 159.0.8154.107（12-15 桌面稳定通道安全更新；二手报道称修了 236 个问题，22 个严重级，以 Google 发布说明为准）。三个平台的 zip 从 `storage.googleapis.com/chrome-for-testing-public` 下载后算 SHA-256；各自的 MD5 与服务器返回的 `x-goog-hash` 一致，`unzip -t` 通过，锁文件里的可执行文件路径都在包里，Mac 包 `Info.plist` 版本号为 159.0.8154.107。`prepareMediaBrowser` 留给流水线。

2026-12-16 供应链检查后换随包 Python 的 pypdf（上游稳定版审计通过即升）：

- pypdf 7.3.1 → 7.4.0（12-14）：修 GHSA-rvrg-hgq3-7xhv、GHSA-897p-rv66-3vvf（中危，构造的 PDF 让解码后的流或文章串占用大量内存）。另有懒加载图片和几处解码修复；运行依赖不变（3.12 上无依赖）。wheel 的地址和 SHA-256 取自 PyPI JSON 接口。
- 改法同上：补丁应用到锁定提交，只替换 `scripts/primary-runtime/lock.json` 里 pypdf 的 wheel 和版本，`canonicalPatch` 重新生成，`verify` 通过。

2026-12-14 供应链复查后换随包 Python（负责人决定上游稳定版审计通过即升）：

- python-build-standalone `20261124` → `20261201`（仍是 CPython 3.12.16）：OpenSSL 3.5.9 → 3.5.10（11 个 CVE，最高低危），libffi 3.8.1 → 3.8.2，pkgconf 3.0.11。五个平台 `install_only_stripped` 包的哈希取自该版 `SHA256SUMS`，与 GitHub 资源的 digest 逐一核对一致。mac-arm64 包下载解开后运行：3.12.16、OpenSSL 3.5.10、expat 2.11.0，`lib/` 目录结构与上一版相同。
- 没取更新的 `20261208` 及以后：Linux、macOS 的标准库扩展改成 `lib-dylib` 下的共享库，Mac 包要多签名、公证一批动态库，需要专门在打包机上测；`20261210` 只升了 pip，`20261211` 还没有发布说明。
- 改法同 11-29：把补丁应用到锁定提交，只替换 `scripts/primary-runtime/lock.json`，用 `canonicalPatch` 重新生成，`verify` 通过。

2026-11-29 供应链复查后，负责人决定三项安全修复不等两周，现在就换（复查报告在 `dsh-desk/SUPPLY-CHAIN-CHECK-2026-11-29.md`，不入库）：

- 自带浏览器 Chrome for Testing 158.0.8127.36 → 158.0.8127.88（11-23 稳定通道，修了一个严重级问题：Variations 输入校验不当，构造的网页可能在沙箱外执行代码）。三个平台的 zip 从 `storage.googleapis.com/chrome-for-testing-public` 下载后算了 SHA-256，`unzip -t` 通过，锁文件里的可执行文件路径都在包里；Mac 包解开后版本号是 158.0.8127.88，和旧版一样只有临时签名。`prepareMediaBrowser` 本机缺 `extract-zip` 没跑，留给流水线。
- 随包 Python 换 python-build-standalone `20261124`（仍是 CPython 3.12.16）：expat 升到 2.11.0，修了 3 个漏洞；同版 zstd 1.6.0。五个平台的哈希取自该版的 `SHA256SUMS`，与 GitHub 资源的 digest 一致。
- pypdf 7.0.1 → 7.2.0（11-26）：修了 5 条打开构造 PDF 时内存耗尽的公告（GHSA-5chg、GHSA-7f8r、GHSA-cqpq 由 7.1.1 修，GHSA-q8xc、GHSA-8228 由 7.2.0 修）。依赖声明和 7.0.1 相同。wheel 地址和哈希取自 PyPI。
- 后两项改在补丁里的 `scripts/primary-runtime/lock.json`。做法：临时索引上把现有补丁应用到锁定提交，替换这一个文件，用 `tools/build/desktop-patch.mjs` 的 `canonicalPatch` 重新生成，`verify` 通过。运行时缓存按 `pythonRelease` 区分，构建时会重新下载 Python。
- 没换的：Pillow 13.0.0、ReportLab 5.1.0（5.1.2 没有安全修复）。

2026-11-20 按负责人决定提前换 Electron 和自带浏览器（都不满两周的发布时间约定）：

- Electron 44.7.0 → 44.11.5（内置 Node 24.22.3），`node-addon-require-builtin` 0.1.9 → 0.1.10（11-19 发布，二进制里的指纹新增 44.11.5，仍认 44.7.0）。补丁里改了 `apps/desktop` 的 Electron 版本、`apps/cli`、`app-boot`、`hmr`、`vendor/loader` 对扩展的依赖、`pnpm-workspace.yaml` 的发布时间豁免和注释、更新器测试里的已验证版本表。本机装上真实的 Electron 44.11.5，以 Node 模式加载 0.1.10 并取到内部模块，通过；启动加载和更新相关的官方测试 5911 项通过。知识工坊锁文件里的 0.1.9 只是构建时的开发依赖，`copyStudioDependencies` 不复制 `@deepseek-ai/*` 及其依赖，不进包。
- 自带浏览器 Chrome for Testing 157.0.8103.78 → 158.0.8127.36（当前稳定通道，11-12 发布，带安全修复），三个平台的包下载后计算了 SHA-256。
- 微信插件合并上游 dsh-wechat 0.16.3（11-20 发布，也不满两周，负责人决定随 205 合入）：绑定的会话在桌面端被归档后，DSH 0.2.2 每一轮都会拦下它，微信消息没有任何回复；现在换新会话并说明原因，工作目录不符时同样处理，回合被拦下时回一条提示，`/new` 等同 `/s new`。上游的发版工作流和对应测试不收录；新增测试里的令牌账号改为发消息的人。插件测试 1286 项通过。
- 同日复查上游：DSH 没有 rc.5 之后的新发布；Node、Electron、Chrome for Testing 均为最新。下面四项都不满两周，负责人决定一并提前升：
- pnpm 11.28.11 → 11.28.13（11-13、11-17 两版都含安全修复：registry 地址里的 `${VAR}` 占位符改为报错，不再悄悄换源；换 registry 后重新校验锁文件，不再跳过发布时间和信任策略检查）。改了 `desktop.lock.json` 的版本和 `pnpmIntegrity`，以及补丁里的 `packageManager`、根和 `apps/desktop` 的 pnpm 依赖、`native/system`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` 的发布时间豁免。
- 旁问 1.3.10 → 1.4.2：断线不再取消旁问，结果在内存里留 5 分钟，可经新增的同源路由 `GET /api/michengai-btw/job` 取回（要知道随机任务 id，且在宿主 `/api` 防护之后）；1.4.2 注册子代理提供方 `michengai-btw-fork`，旁问能看到主会话进行中的轮次，模型选不到这个提供方。只读守卫没改。工具锁补丁照旧，只换版本和哈希；探针新增三项断言，在临时安装的官方 rc.5 包上通过。
- 归档 1.3.3 → 1.4.1：上游不再就地拆除活会话，宿主仍持有时拒绝跨目录移动；移动失败时会话目录、标记和工作区关联整体回退。生命周期补丁改为 `archive-official-lifecycle-v2`，在上游的检查之前用我们的 `agentLoop.disposeAgent` 拆除空闲会话，否则桌面版会对每个打开过的会话提示「请先关闭该会话」，而桌面版没有关闭会话的入口；页首样式补丁 v2 另去掉 1.3.5 起多出的卡片外框；链接隐藏补丁只换哈希。整链补丁测试通过，归档探针本机没跑。
- 回退 0.22.1 → 0.23.0：回退改走 `POST /api/dsh-rewind/v1/commit`（宿主校验 Host 和 Origin，`headSeq` 不符返回 409 且不做任何改动）。上游的 `RewindEngine.commit` 先写对话标记再还原文件，文件还原失败时对话已经回退、无法重试；`rewind-official-runtime-v3` 改回先还原、有失败不写标记（把顺序改回上游写法，探针即失败）。清理开关补丁只换哈希。快照格式仍为 3，0.22.1 的快照能直接预览和还原。输入框里的 `/rewind`、`/undo` 现在只回退对话。宿主探针在临时安装的官方 rc.5 包上通过。

2026-11-19 底座升到 0.2.2-rc.5（`9c2670d3bc`），供应链一并更新：

- 补丁在 rc.5 上直接打上，没有冲突，`deepseek.patch` 按 rc.5 重新生成。rc.4 改进了模型返回异常消息时的处理、修了桌面端 LiveShare 建不了分享；rc.5 改了联网搜索的默认提供方（DeepSeek 模型走 DeepSeek 服务端搜索，其他模型走 DeepSeek Search API）。这条默认只在没有指定提供方时生效，我们的组合固定为浏览器搜索（`tools/build/build-campus.mjs` 里 `web.searchProvider: 'eduwork-search'`），不受影响。
- pnpm 11.28.9 → 11.28.11（11-05 发布）：`desktop.lock.json`，以及补丁里官方源码的 `packageManager`、根和 `apps/desktop` 的 `pnpm` 依赖（后者随应用发布，插件安装用它）、`native/system` 的 `packageManager`、`pnpm-workspace.yaml` 的发布时间豁免。
- 校园插件写死的 `0.2.2-rc.3`（`peerDependencies`、`engines.dsh`，以及 dsh-annotation、dsh-remote-access 锁文件根条目）改为 rc.5，做法同 rc.3 那次；社区插件的开发依赖不改。OIDC 的 60 个 `@deepseek-ai/*` 开发依赖当时漏改，11-20 补改为 rc.5：Windows 检查链里它的 `check:lock` 要求这些版本与实际安装的官方包、`desktop.lock.json` 的版本都一致，每次升底座都要一起改。
- 本地记忆 `@eduwork/dsh-memory` 0.2.1 → 0.2.2：只放宽了 peer 范围，客户端因 zod 升级重新打包，复查见该插件 `NOTICE.md`。0.2.1 的范围在官方的兼容检查下（含预发布版本比较）其实也包含 rc.5，这次是随底座对齐。
- Electron 没升：`node-addon-require-builtin` 0.1.9 只认 44.7.0 等几个版本的指纹，能认 44.11.5 的 0.1.10 当天才发布，按两周规则 12-03 后再升，见 `docs/BACKLOG.md`「供应链」。

2026-11-14 底座升到 0.2.2-rc.3（`38a6a5c965`）：官方修复了与我们相同的「正在安装更新」提示窗占用安装目录问题，补丁里我们那份修复和两个测试文件改用官方版本，只保留提示窗标题；其余是官方新增的实验性「导入 DeepSeek 官网对话」（默认不启用）和 CI 改动。校园插件写死 `0.2.2-rc.2` 的 `peerDependencies`、`engines.dsh`（16 个插件 69 处）和 `dsh-annotation`、`dsh-remote-access` 锁文件根条目同步改为 rc.3。

2026-11-12 供应链更新（底座升到 0.2.2-rc.2，随包组件升到已修复安全公告的版本）：

- 底座从 `0.2.2-rc.1` 升到 `0.2.2-rc.2`（`ddac96760b`），`deepseek.patch` 重做。官方把 `libreoffice-kit` 升到 0.2.3，我们的运行时补丁改到 0.2.3 并覆盖 `cli.js`、`index.js`、`editor.js` 三处。
- 官方打包时为应用运行时另建项目并重新解析依赖，不用仓库根的 `pnpm-lock.yaml`。所以安全覆盖写了两处：根 `pnpm-workspace.yaml` 的 `overrides`，和 `apps/desktop/src/project-manager.ts` 里的 `TOKENWORKS_RUNTIME_SECURITY_OVERRIDES`，两处要保持一致。当前覆盖：undici 8.12.4（另有 7.30.2、6.29.1）、MCP 客户端 2.3.1、fflate 0.8.3、fast-uri 3.1.9。
- 运行时的间接依赖因此取决于构建当天 npm 上的版本（例如 zod 会解析到比根锁文件更新的补丁版本）。每次出包后用包内扫描核对，不要只看根锁文件。
- Electron 留在 44.7.0。`node-addon-require-builtin` 0.1.9 只认 43.0.0、44.0.0、44.7.0、45.0.0-alpha.6 的指纹，换成 44.10.2 时打包直接失败；44.9.1 起才有的证书撤销修复（GHSA-jr5w-w6x2-84p9）要等官方更新这个原生模块。
- 随包运行时：Node 24.22.3、Python 3.12.16（`20261110`）、Pillow 13.0.0、pypdf 7.0.1、ReportLab 5.1.0，哈希分别取自 nodejs.org、python-build-standalone 的 `SHA256SUMS` 和 PyPI。
- 自带浏览器换成 Chrome for Testing 157.0.8103.78（稳定通道），三个平台的包都下载后计算了 SHA-256。
- whisper.cpp 升到 1.9.5。上游的 `v1.9.5` 发布页不带二进制，Windows 包取自构建标签 `b5454`，它和 `v1.9.5` 指向同一提交。
- 构建工具链：Node 24.22.3、pnpm 11.28.9。`desktop.lock.json` 新增 `pnpmIntegrity`（Linux 和 Windows 安装 pnpm 后核对）和 `nodeMacArm64BinarySHA256`（Mac 用版本管理器装的 Node，核对可执行文件本身）。
- 插件锁文件：桌宠、远程访问、文献、微信、创作及其 Remotion 模板里的 zod、fast-uri、fast-xml-parser 升到修复版。Remotion 留在 4.0.520（渲染器补丁按版本锁定），它带入的 zod 用 `overrides` 统一。
- 社区插件：旁问 1.3.10、归档管理 1.3.3，复审记录在各自的 `NOTICE.md`。旁问的激活适配和归档的菜单、图标适配由上游自己实现，对应补丁退役。回退插件升到 0.22.1：快照改为每条用户消息一个检查点，0.19.1 写下的旧快照不再读取（升级前的改动无法通过回退还原）；上游去掉了救援副本和恢复日志，`tools/patch-rewind-official-runtime.mjs` 重写为两项适配：还原前把当前文件复制到会话快照目录的 `pre-restore/`（复制失败就不动该文件，保留最近 10 次），以及文件全部还原后才写入对话回退标记。图片回填、路径分隔符、RPC 注册三项旧适配因上游已改而退役。0.22.1 发布于 11-12 当天，未满两周等待期。
- 没有改的：Windows Runner 装机脚本里无哈希的下载；创作和邮件插件构建时用的旧版官方类型包（不进包）。
- 包内核对的办法：读 `app.asar` 头部，列出各 `node_modules/*/package.json` 的版本。0.2.201-test.20261112.0.18（Mac）里 undici 8.12.4、MCP 客户端 2.3.1、zod 4.6.6 和 4.6.7、fast-uri 3.1.9、fast-xml-parser 5.12.0。Windows 和 Linux 的包还没有核对。
- 0.2.201-test.20261112.0.19（Mac）应用内验收：登录和对话、网页搜索（自带 Chrome 157）、旁问命令和划词菜单、回退（预览、还原、删除、输入框回填、深浅色弹窗）、归档设置页。随包 Python 直接运行了 PDF 生成、检查、抽页、合并和图片缩放脚本。回退只跟踪 `write`、`edit` 工具的改动；极简模式下模型用命令行改文件，回退不会还原这些文件。
- 验收中发现的旧问题（0.15 同样存在）：关于页「办公文档环境」在 Mac 上显示缺失。原因是 `official-office.js` 返回的 LibreOffice Kit 入口指向 `app.asar` 内，Kit 要启动自己的原生程序，在归档里不可执行。入口改为指向 `app.asar.unpacked`，用应用自带运行环境加载修改后的文件验证通过；关于页的显示等下一个包确认。

2026-11-16 Mac 上恢复 CAD 图纸技能（`cad-drawings`）：

- 技能本身、技能中心「辅助工具」里的「CAD 图纸」开关和默认关闭都已随 0.2.201 带到新底座，CI 的 `probe-skill-policy-runtime.mjs` 也在验证。在 Mac 上用不了的原因在签名：技能用随包 Python 建虚拟环境，再从学校 PyPI 镜像装 `ezdxf`、`matplotlib`。0.2.109 用 `ci/sign-macos.sh` 给包内所有 Mach-O 加 `ci/macos-entitlements.plist`，里面有 `disable-library-validation`；新底座由官方 `macos-runtime.ts` 给运行时签名，Python 开了 Hardened Runtime，没有任何 entitlement，于是加载 pip 装的 numpy 时报「different Team IDs」，`ezdxf` 导入失败。Windows、Linux 没有这层检查，不受影响。
- 补丁里给随包 Python 解释器（只匹配 `dependencies/python/bin/python3.<小版本>`）单独签 `python-entitlements.plist`，只含 `disable-library-validation`，不给 JIT、可写可执行内存或 `DYLD_*` 环境变量。其他运行时文件仍不带 entitlement，已在官方测试 `macos-runtime.spec.ts` 里覆盖。
- 安全上的取舍：库校验挡的是向进程注入别家签名的动态库。Python 本来就会执行 `site-packages`、`PYTHONPATH` 里的任意代码，这项校验对它几乎没有额外保护，0.2.109 及以前也是这样签的。主程序和其余运行时不变。
- 验证：从 0.2.203 包里复制 Python，按同样的 Hardened Runtime 重签。不带 entitlement 时虚拟环境里 `import numpy` 失败，带上后 numpy 2.5.5、ezdxf 1.4.5 正常导入，`dxf_tool.py` 的 `info`、`texts` 和用 matplotlib 出 PNG 的 `render` 都跑通。正式签名包要等 Mac Runner 出包后，在应用里启用 CAD 图纸再确认一次。
