# CI 策略：Runner、合并请求、nightly 与正式版

Runner 分工自 2026-11-15 起陆续实施。现有作业与命令的说明在 [CICD.md](CICD.md)。

## 原则

- 发给用户的包（正式版、nightly）只在受保护的 Runner 上构建、签名和发布。
- 验证类作业（合并请求检查、未签名测试包）只在专门的开发 Runner 上运行。开发 Runner 不保存任何发布凭据，因为它运行项目成员分支上的代码。
- 正式版和 nightly 更新源由负责人发布，分别使用各自的更新签名密钥。

## 现状与问题（2026-11-04 至 11-15 的作业记录）

| Runner | 编号 | 标签 | 受保护 | 12 天作业时长 | 单日最多 |
|---|---|---|---|---|---|
| 办公室 Windows（签名机，Win11_309，插 YubiKey） | 91 | `windows,tokenworks,codesign` | 是 | 约 16 小时 | 4.5 小时（11-14 发版日） |
| Mac mini（tw-mac-ci） | 98 | `macos,tokenworks` | 是 | 约 7.7 小时 | 2 小时 |
| Linux 虚拟机（Ubuntu 26.04） | 89 | `linux,tokenworks` | 是 | 约 5.4 小时 | 1.3 小时 |

- **合并请求的检查基本没跑。** 12 天里合并请求流水线的 28 个作业，21 个取消、5 个成功、2 个失败。唯一的 Windows Runner 是受保护的签名机，不接功能分支的合并请求，作业一直排队，直到合并时被取消。!42、!43 就是这样没经检查合入的。
- **验证和发版挤在签名机上。** `check`、dev 测试包、签名演练、正式版都跑在 91 上。签名机的 YubiKey 83 槽签名不要 PIN、不要触碰，本不该运行未审代码（[CODESIGN-RUNNER.md](../ops/CODESIGN-RUNNER.md)）。
- **检查链只在打包时跑。** `tools/Check-Campus.ps1` 只在 Windows 打包末尾执行，改一处测试要等 20 分钟以上的完整打包。

各平台打包耗时与提速见 [CICD.md](CICD.md)「构建耗时」：Windows 28 分钟（提速后预计约 20 分钟），macOS 14–25 分钟，Linux 13 分钟。

## 五个 Runner 的分工

11-15 新增 Windows 开发机，11-16 新增 Linux 开发机（token-dev），共五个 Runner：

| Runner | 标签 | 受保护 | 并发 | 负责 | 凭据 |
|---|---|---|---|---|---|
| 签名机 | `windows,tokenworks,codesign` | 是 | 1 | Windows 正式版、Windows nightly、签名演练 | YubiKey、云盘 rclone |
| 开发机（新） | `windows,tokenworks,dev` | 否 | 1（内存 ≥ 32 GB 可设 2） | 合并请求的快速检查和校园检查、dev 未签名测试包、旧构建盘点与清理 | 无 |
| mini | `macos,tokenworks` | 是 | 1 | macOS 正式版与 nightly（签名、公证） | Developer ID、公证配置、云盘 rclone |
| Linux | `linux,tokenworks` | 是 | 1 | Linux 正式版、签名演练与 nightly | 云盘 rclone |
| Linux 开发机（token-dev，11-16 新增） | `tokenworks,dev,linux-dev` | 否 | 1 | 和 Windows 开发机分担 `check`；合并请求的 `check:campus:linux`；合并请求和未受保护分支上的 Linux 未签名测试包；同一台 Ubuntu 桌面用来人工验收 Linux 版 | 无 |
| Linux 开发机的受保护 Runner（同一台 token-dev，12-12 新增） | `tokenworks,linux-dev-protected` | 是 | 1 | 受保护 `dev` 上的 Linux 未签名测试包、补传与盘点 | 无 |
| 受保护的 Windows 开发机（另一台机器，12-12 新增） | `windows,tokenworks,dev-protected` | 是 | 1 | 受保护 `dev` 上的 Windows 未签名测试包与补传 | 无 |

**token-dev 上的两个 Runner（12-12 起，审计 M4）**：合并请求的代码在 token-dev 上以 `gitlab-runner` 用户运行，能在这个用户的主目录里留下东西（登录脚本、`~/tokenworks-build-cache`、`~/tokenworks-releases`），之后同一用户打的包都可能被篡改。所以受保护 `dev` 上的 Linux 测试包改由同一台机器上的第二个 Runner 打：它是 Protected，只接受保护分支上的作业，以另一个普通用户 `tw-protected` 运行（服务 `gitlab-runner-protected`，配置 `/etc/gitlab-runner/protected.toml`，0600），两个主目录都是 700，工具链 `/opt/tokenworks-toolchain` 归 root、对两个用户只读。受保护 `dev` 上的 Linux 测试包由单独的作业 `build:official:linux:protected`（`extends` 原作业，标签写死 `linux-dev-protected`）打，原作业 `build:official:linux` 在受保护 `dev` 上不出现；不用标签变量，因为 GitLab 19.6 选 Runner 时不认 `rules:variables` 设的标签变量（12-13 作业 47808 落到了不受保护的开发机）；`upload:internal:linux`、`inspect:official:linux` 只在受保护 `dev` 上跑，固定用 `linux-dev-protected`。受保护 `dev` 的测试包归档在 `tw-protected` 用户的 `~/tokenworks-releases`，验收从项目包仓库下载。12-12 之前在 `gitlab-runner` 用户下归档的旧包不再能补传。Windows 开发机的 Runner 要在登录用户的桌面会话里跑（打包最后要启动应用），同机分不出第二个用户，所以另加一台受保护的 Windows 开发机（12-12，标签 `windows,tokenworks,dev-protected`，同样用 `ci/setup-windows-runner.ps1 -Role dev` 准备，在 GitLab 上勾 Protected）。Windows 同样拆成 `build:official:windows`（标签 `dev`）和 `build:official:windows:protected`（标签 `dev-protected`，只在受保护 `dev` 上）；`upload:internal:windows` 只在受保护 `dev` 上跑，固定用 `dev-protected`。旧开发机上 12-12 之前归档的受保护 dev 包不再能补传。

`check` 只要求 `tokenworks,dev`，两台不受保护的机器谁空闲谁跑。Linux 开发机用 `sudo bash ci/setup-linux-check-runner.sh` 准备：作业以无 sudo 的 `gitlab-runner` 用户运行，工具链固定版本并校验哈希。它没有 `linux` 和 `windows` 标签，接不到正式版、签名演练和 Windows 作业；Linux 测试包用专门的 `linux-dev` 标签，只归档在本机 `~/tokenworks-releases`，不上云盘，所以不需要 rclone。这样 Linux 发布机和 Windows 一样只剩受保护的发版作业。

### 五个是否够用

够用，按现在的工作量还有余量：

- **两台开发机分担验证。** 合并请求平均每天 2–3 个：
  - 快速 `check` 约 0.5 分钟，两台谁空闲谁跑（Linux 上 25 秒左右）。
  - Windows 校园检查 12–15 分钟和 dev 测试包约 25 分钟，只在 Windows 开发机。它们占着机器时，别的合并请求的快速 `check` 由 Linux 开发机接走，不再排队。
  - 改到 Linux 打包、更新或官方补丁的合并请求，在 Linux 开发机加跑 `check:campus:linux`，冷缓存约 35 分钟，复用本机官方源码树和插件构建时约 10 分钟；Linux 测试包同样在这台。12-16 起 `check:campus:linux` 不再进资源组，两个检查可以同时跑（这台机器并发 2）。
- **签名机：** 不再跑 `check` 和测试包之后，白天只剩签名演练和正式版。nightly 安排在夜里，每晚约 20–28 分钟。发版日的 4.5 小时里大半是反复重试，跟机器数量无关。
- **mini、Linux 发布机：** 只多出每晚一次 nightly（mini 15–25 分钟，Linux 13 分钟）。夜间 mini 到苹果服务器的上传速度约 5.6 MB/s，比白天快得多。Linux 发布机不再打 dev 测试包，只跑正式版、签名演练和 nightly。

够用的前提和边界：

- **每个平台只有一台发布机：** 任何一台宕机，该平台的正式版和 nightly 都停。nightly 允许单个平台失败（当晚不发该平台），正式版要等机器恢复。签名机和 mini 分别持有 YubiKey 和 Developer ID，换不了别的机器，这一点加机器也解决不了。
- **Linux 发布机、Windows 开发机和 Linux 开发机在同一个云平台上**（GitLab 显示同一个出口地址）。这个平台故障时三台一起停：合并请求只能等，Linux 正式版也要等。签名机和 mini 不受影响。目前不处理。
- **合并请求在 Windows 上全面验证，Linux 上按需验证，macOS 不验证。** mini 和 Linux 发布机有发布凭据，必须受保护，不能运行功能分支的代码。macOS 上的问题仍要到当晚 nightly 才暴露；macOS 特有的改动很少，可以接受。
- **Linux 开发机兼做人工验收。** 它是 Ubuntu 桌面，作业以无 sudo 的 `gitlab-runner` 用户运行，读不到验收账号的主目录和代理配置。本地提权漏洞能让未审代码影响验收环境；需要更强隔离时，验收换独立账号或独立虚拟机。
- **以下情况需要再加 Runner：**
  - Windows 开发机上校园检查或测试包排队经常超过 30 分钟：再加一台 Windows 开发机，或给开发机加内存后把并发设为 2。
  - 需要在合并请求阶段就验证 macOS：要一台不受保护、没有 Developer ID 的 Mac，现在不需要。

开发机至少 8 核、32 GB 内存、200 GB 可用磁盘，构建盘加进 Defender 排除。所有 Runner 都锁定到本项目（Lock to current projects），不跑无标签作业。签名机加了排除之后，打包从 52 分钟降到 28 分钟。

## 流水线类型

| 触发 | 分支 | 作业 | Runner | 产物 |
|---|---|---|---|---|
| 合并请求（本项目分支） | 功能分支 → `dev` | 快速 `check`；改到代码时再跑校园检查（官方产物 + 校园插件 + `Check-Campus.ps1`，不打安装包）；另附可选手动打包 `build:official:windows` / `build:official:linux` | 开发机 / Linux 开发机 | 手动点击时产出仅项目成员可下载的测试包 |
| 合并请求（本项目分支），改到 Linux 打包／更新／官方补丁 | 功能分支 → `dev` | 另加 `check:campus:linux`（打 AppImage 并直接启动，不归档） | Linux 开发机 | 无 |
| 合并请求 | `dev` → `main` | 快速 `check` | 开发机 | 无 |
| 定时（每晚） | `dev` | nightly：三平台签名构建并上传云盘 | 签名机、mini、Linux | 云盘上的签名包，等负责人发布 |
| 网页运行（`BUILD_OFFICIAL_DESKTOP=1`，或无特殊变量点手动按钮） | 本项目任意分支（含 `dev`） | 未签名测试包（自动上传 Package Registry；非受保护 `dev` 上传后清理本机临时归档） | Windows 开发机；Linux 包在 Linux 开发机 | 仅项目成员可下载的测试包 |
| 网页运行，`BUILD_RELEASE_DESKTOP=1` | `dev` | 签名演练 | 签名机、mini、Linux | 只归档，不发布 |
| 标签 `v0.2.2xx` | `main` | 正式版签名构建、上传云盘 | 签名机、mini、Linux | 云盘上的签名包，等负责人发布 |

“改到代码”指改动涉及 `edition/**`、`tools/**`、`ci/**`、`edition/desktop/deepseek.patch`、`desktop.lock.json`、`.gitlab-ci.yml`；只改 `docs/**`、`site/**` 的合并请求只跑快速检查。

## 合并规则

- 功能分支合入 `dev` 要走合并请求，项目设置打开“流水线必须成功”（Settings → Merge requests → Pipelines must succeed）。这样合并时不会再取消正在跑的检查。
- `dev` 合入 `main` 时，要求 `dev` 的这个提交已有一次成功的 nightly 或签名演练。流水线不检查这一条，由负责人合并前确认。
- `dev`、`main` 和 `v*` 标签仍只限 Maintainer 推送和合并。
- 外部 fork 的合并请求不运行流水线（`workflow` 规则只接受本项目分支）。

## nightly 与正式版

正式版沿现有标签流程发布。nightly 从受保护的 `dev` 定时构建，版本号为 `<productVersion>-nightly.<UTC 日期>.<流水线编号>`，独立应用身份、安装目录、数据目录和软件更新源，允许同机并装。

三平台签名构建上传至 `TokenWorks-nightly/<版本>/`。Windows 与 Linux 使用独立 Ed25519 公钥验签，macOS 读取独立 electron-updater 元数据并由平台检查应用签名。负责人通过构建证据核对产物后发布通过验收的平台。使用方式见 [每夜构建版](CICD.md#每夜构建版)。

## 凭据放在哪里

| 凭据 | 位置 | 谁能用 |
|---|---|---|
| 学校代码签名证书 | 签名机 YubiKey 83 槽 | 签名机上的受保护作业 |
| Developer ID、公证配置 | mini 钥匙串 | mini 上的受保护作业 |
| 云盘 rclone | 签名机、mini、Linux | 受保护作业 |
| stable 更新源私钥、云盘分享授权、tokenworks-updates 推送权限 | 负责人 Mac 钥匙串 | 只有负责人 |
| nightly 更新源私钥 | 负责人保管，经标准输入传入发布脚本 | 只有负责人 |
| 开发机 | 不放任何发布凭据 | — |

## 与清理旧底座的关系

已完成（2026-11-22，`aa3b7de4`）：`check` 不再检出 `../EduWork`、不再跑旧底座的 Go 测试，三个旧手动作业已删除。2026-12-15 又删除了只服务旧底座的发布脚本，见 [docs/CICD.md](../CICD.md) 开头。

## 落地顺序

| 步骤 | 内容 | 谁来做 | 状态 |
|---|---|---|---|
| 1 | 打包提速五项（`perf/ci-speed`），签名演练核对耗时 | Claude 改、负责人运行演练 | 已提交，待演练 |
| 2 | `ci/setup-windows-runner.ps1` 按新底座更新：`-Role dev/codesign`、长路径、Defender 排除、构建盘可选（`TOKENWORKS_BUILD_ROOT`） | Claude | 11-15 已改 |
| 3 | 开发机注册 Runner（标签 `windows,tokenworks,dev`，不勾 Protected，不跑无标签作业） | 负责人 | 11-16 已上线（Runner 122） |
| 4 | `check`、dev 测试包与补传改到 `dev` 标签，盘点与清理固定在签名机；新增 `check:campus`；打开“流水线必须成功” | Claude 改 CI，负责人改项目设置 | CI 11-16 已合入 `dev`（`perf/ci-speed`）；“流水线必须成功”待负责人确认 |
| 4a | Linux 开发机 token-dev 注册 Runner 123（标签 `tokenworks,dev,linux-dev`，不勾 Protected）；`check` 两台开发机分担；Linux 测试包、补传、盘点移到 `linux-dev`；新增 `check:campus:linux`（!48） | 负责人注册，Claude 改 CI | 11-16 Runner 上线，`check` 已在 123 上通过；!48 待合入 |
| 5 | 现有三个 Runner 核对：都受保护、标签正确、不跑无标签作业；签名机补描述，三个都锁定到本项目 | 负责人 | 11-16 完成 |
| 6 | nightly 独立应用身份与更新源 | 开发分支 | 本地实现，待实机验证 |
| 7 | 受保护 dev 定时构建、云盘归档和本地更新源生成 | 开发分支 | 本地实现，待 CI 验证 |
| 8 | 生成 nightly 密钥对、配置公钥和定时计划、部署同步脚本 | 负责人 | 待上线 |

### 待验证

- 开发机的配置（核数、内存、磁盘），决定并发是 1 还是 2。
