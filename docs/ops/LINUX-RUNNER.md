# Linux x64 Runner 与首包验收

> 2026-11-16 起有两台 Linux Runner：本文的受保护发布机（`linux,tokenworks`，有云盘凭据，只跑正式版与签名演练），和不受保护的 Linux 开发机 token-dev（`tokenworks,dev,linux-dev`，无发布凭据，分担 `check` 并打合并请求和未受保护分支的未签名测试包，用 `ci/setup-linux-check-runner.sh` 准备）。12-12 起 token-dev 上另有一个受保护 Runner（`tokenworks,linux-dev-protected`，用户 `tw-protected`），专打受保护 `dev` 上的 Linux 测试包。分工见 [CI-STRATEGY.md](../official-desktop/CI-STRATEGY.md)。

Linux x64 自 0.2.6 起随正式版发布，0.2.8 起改为单文件 AppImage，由标签流水线的 `build:linux` 构建。正式版嵌入 AppImageUpdate 的 zsync 地址；内测版不嵌入。Runner 为 Ubuntu 26.04 amd64，标签 `linux,tokenworks`，shell executor 使用 Bash，任务以 `gitlab-runner` 账户执行。构建会按核心仓库的 `config/appimage-tools.lock.json` 下载并校验 appimagetool、type2 runtime 和 appimageupdatetool，zsync 由 appimagetool 自带的 zsyncmake 生成。

## 环境

Node（版本同 `desktop.lock.json` 的 `node`，当前 24.24.0）、PowerShell 7，以及 CMake（12-15 起不再需要 Go：`check` 从 11-22 起不跑旧底座的 Go 测试，官方源码也没有 Go 代码；机器上已装的可以留着或删掉）。工具必须对 Runner 账户可见，不能仅安装到 root 的用户目录。基础依赖：

```bash
sudo apt update
sudo apt install -y build-essential cmake pkg-config rsync zip unzip xauth xvfb dbus gnome-keyring rclone
sudo -u gitlab-runner -H bash -lc 'set -e; node --version; pwsh --version; cmake --version; rsync --version'
```

Electron 和随包 Chromium 还依赖系统图形库；首次原生构建根据实际缺库诊断补齐。Xvfb 仅用于合成启动验收，不证明真实桌面集成已可用。Ubuntu 26.04 编译的原生库不保证兼容 22.04／24.04，需另行验证。

Ubuntu 26.04 的 `/tmp` 默认是内存盘（token-dev 上 7.6G）。合并请求的 `check:campus:linux` 因此把 `TMPDIR` 设到 `~/tokenworks-build-cache/tmp/<并发槽>/`：作业开头清空，结束或取消时由 after_script 删掉，开头还会删掉 `/tmp` 里本用户 6 小时没动过的 `dsh-*` 旧目录。12-15 被强杀的作业留下的 `/tmp/dsh-*` 积满内存盘后，pnpm 拷文件和写文件都报 `Unknown system error -22`；再遇到这种报错，先看 `df -h /tmp`。

合并请求的 `check:campus:linux` 还复用两样本机上一次通过的结果（出包的作业都不复用）：官方源码树固定放在 `~/tokenworks-build-cache/official-tree/dsh`，键（`desktop.lock.json`、学校补丁、`ci/build-official-test.sh` 里的 `official_build_cache_version`、Node 与 pnpm 版本）没变就不重新克隆，官方编译只做增量；`whisper-cli` 按源码、编译参数和编译器版本存在 `~/tokenworks-build-cache/campus-builds/whisper/`。日志里分别是 `Official build unchanged … reusing` 和 `whisper-cli unchanged … reusing`；不复用时写明原因。怀疑缓存坏了，删掉这两个目录即可，下一次作业从头来。

12-16 起 `check:campus:linux` 跑完整的校园组（`tools/checks.mjs` 的 campus 组，含运行时探针），不再只跑 `--fast`。显示由 `ci/build-official-test.sh` 外层的 `xvfb-run -a` 提供（`xvfb`、`xauth` 已在上面的软件包里，不需要另装）；两个更新器演练用打包出的 Electron 启动，同样只是合成验收，在 Linux 上显式传 `--no-sandbox`。慢的两个探针（知识工作室、随包媒体渲染）的通过记录放在 `~/tokenworks-build-cache/official-tree/probes/`，键没变就跳过，日志里是「本机先前已通过」；怀疑记录有问题，删掉这个目录即可。探针报缺系统库（`error while loading shared libraries`）时按库名补装，并写回本节和 `ci/setup-linux-check-runner.sh`。

构建使用专门的临时 D-Bus 与 GNOME keyring，不使用用户登录密钥环。安装包启动器保留 Electron 沙箱；只有隔离的合成验收进程显式传入 `--no-sandbox`。真实桌面需要可用的沙箱和已解锁密钥环。

## 网络与上传

Runner 账户须能访问 git.ustc.edu.cn、GitHub、npm、Node/Python、Chromium 与 Hugging Face 下载源。2026-11 起这台机器用代理客户端（sfm）的 TUN 模式出网，Runner 服务环境不设代理变量，`*.ustc.edu.cn` 走直连。改回本地 HTTP 代理时，通过 Runner 服务环境配置并重启；NO_PROXY 包含 localhost、127.0.0.1 和学校域名。不要使用只在 root 交互终端设置的代理，也不要打印带密码的代理地址。

锁定的 DSH 上游提交使用 HTTP/1.1 拉取，失败最多尝试 4 次；成功后保存在 Runner 的 `~/.cache/eduwork-download-cache/upstream/`，后续构建从缓存复制并核对完整提交号。下载资源也按 SHA-256 保存在同一缓存根，命中时重新校验。`EDUWORK_DOWNLOAD_CACHE` 可覆盖根目录。清理 `out/` 不会清除此缓存；缓存和重试只能缓解间歇故障，首次获取仍需网络连通。

若 Hugging Face 无法访问，可从已验证的本机构建复制同一模型到服务器，校验其哈希，再由操作者放入 Runner 缓存（以哈希命名、归 `gitlab-runner` 所有）。禁止关闭 TLS 或哈希校验。修改核心锁后必须从发行分支新建流水线；旧作业的 Retry 仍执行旧提交。

云盘上传需要由操作者为 Runner 账户配置 `ustcpan`，不在仓库或 CI 明文保存密码：

```bash
sudo -u gitlab-runner -H rclone config
sudo -u gitlab-runner -H rclone lsd ustcpan:
```

上传脚本缺少 rclone 远端时会警告并保留本机构建结果；不能把作业成功当作上传成功。构建目录较大，需预留空间；`RELEASE_ARCHIVE` 可指定 Runner 账户可写的归档目录。

## 首次构建

1. 将已审核的核心提交推送到私有核心分支，发行分支锁定该提交并通过两边来源审计。
2. 受保护 Runner 只领取受保护引用的任务；在 GitLab 为审核后的开发分支配置适当的保护，限制可推送人员。不在有云盘凭据的 Runner 上执行不可信 fork 代码。
3. 在 CI/CD → Pipelines 手动运行该开发分支，等待 `check` 成功，再点击 `build:linux`。Linux 作业不随正式标签自动发布，首次使用开发版号和独立数据目录。
4. 查看原生运行时、GUI 启动与退出、发布回执及实际上传日志。安装包为 `TokenWorks-<版本>-x86_64.AppImage`，正式版另有同名 `.zsync`；小型证据保留在 GitLab artifacts，大包上传到云盘。
5. 在 Ubuntu 桌面赋予执行权限后运行 AppImage，复核签名配置下载、登录、会话、微信、Office、媒体和密钥环；记录失败项后再决定正式支持范围。数据在 `~/.local/share/tokenworks-electron`。若桌面入口仍指向旧的解压目录，或 AppImage 放在那个目录里，首次启动会把 `data/tokenworks-electron`、`config` 和 `content-updates` 迁过去。

0.2.109 及更早的正式版更新源由 `ci/release.sh` 写入（该脚本已于 2026-12-15 删除；新底座由 `ci/release-desktop.sh` 写 `/tokenworks/desktop/`，见 [official-desktop/CICD.md](../official-desktop/CICD.md)）：版本化 AppImage 走云盘跳转，`.zsync` 放在更新源仓库的 `static/stable/TokenWorks-x86_64.AppImage.zsync`（每次发版替换这一份），清单 `latest-linux-x64.json` 用与 Windows 相同的 Ed25519 私钥签名。清单按前缀写两份：0.2.13 起安装包内置新前缀的 zsync 地址，客户端要求清单的 `zsyncUrl` 与之逐字相同，新地址的清单由 nginx `location =` 指向 `static/stable/tokenworks/`（部署手册 §7.5；2026-10-26 补上，已在 Ubuntu 上验证 0.2.104 在线更新）。未完成验收时不要给已发布标签追加未经验证的 Linux 包。
