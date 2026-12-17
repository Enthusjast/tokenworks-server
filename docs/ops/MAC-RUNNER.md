# macOS Runner

Mac 安装包由 Mac mini `tw-mac-ci`（Apple 芯片）上的 GitLab Runner 构建：`release:desktop:macos-arm64`（标签、nightly 和签名演练）运行 `ci/build-desktop-release.sh`，依次构建、签名（Developer ID）、公证、打 DMG、生成 `.sha256`，标签和 nightly 再用 rclone 传到科大云盘。只出 arm64，Intel 包不发布。Runner 不可用时，可在负责人 Mac 上本机运行 `bash ci/build-desktop-release.sh <输出目录>`，发布时给 `ci/release-desktop.sh` 设 `MAC_LOCAL_DIR`，见 [official-desktop/CICD.md](../official-desktop/CICD.md)。（旧底座的作业 `build:macos-arm64` 和 `ci/release-macos-local.sh` 已于 2026-11-22 删除。）

Runner 标签 `macos,tokenworks`，shell executor，由 Homebrew 的 LaunchAgent（`brew services`，`~/Library/LaunchAgents/sh.brew.gitlab-runner.plist`）以登录用户 `wangfeng` 运行，`concurrent = 1`。0.2.103 起第一次由 mini 跑通全流程（2026-10-23）。

## 环境

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| Xcode | 完整 Xcode，`xcode-select -p` 指向 `/Applications/Xcode.app` | `codesign`、`notarytool`、`stapler`、`hdiutil`、`cc` |
| Node | `~/tokenworks-toolchain/node-v<版本>-darwin-arm64/` | 版本取 `desktop.lock.json` 的 `node`（当前 24.24.0）。CI 只认这个目录，不用 PATH 上的 Node |
| PowerShell 7 | `brew install powershell` | 构建脚本 |
| CMake | `brew install cmake` | 0.4.7 起从源码编译语音转写组件 whisper |
| Python ≥ 3.10 | `brew install python@3.13`，并 `ln -sf /opt/homebrew/opt/python@3.13/libexec/bin/python3 /opt/homebrew/bin/python3` | DMG 打包依赖 ds-store 1.3.3（要求 3.10+）。系统自带的 `/usr/bin/python3` 是 3.9，不能用 |
| git、xz、rclone | Homebrew | 拉核心、解包、上传云盘 |

Node 按 `desktop.lock.json` 锁定的版本下载，用锁文件里的 `nodeMacArm64SHA256` 核对（在发行仓库检出里运行；保留 `.tar.xz`，正式版作业也会用它）：

```bash
v=$(node -p "require('./desktop.lock.json').node"); sum=$(node -p "require('./desktop.lock.json').nodeMacArm64SHA256")
f=node-v$v-darwin-arm64.tar.xz
mkdir -p ~/tokenworks-toolchain && curl -fL "https://nodejs.org/dist/v$v/$f" -o ~/tokenworks-toolchain/$f
(cd ~/tokenworks-toolchain && echo "$sum  $f" | shasum -a 256 -c && tar xJf $f)
```

正式版作业（`ci/build-desktop-release.sh`）不用这个目录里解压好的 Node：每次按 `desktop.lock.json` 的 `nodeMacArm64SHA256` 核对 `~/tokenworks-release-cache/node-v<版本>-darwin-arm64.tar.xz`，再解压到本作业的临时目录。缓存里没有时先找 `~/tokenworks-toolchain/` 下同名的 `.tar.xz`，再从 nodejs.org 下载；mini 下载不稳时，把核对过的 `.tar.xz` 放进 `~/tokenworks-toolchain/` 即可（不用解压）。

CI 以登录 shell 运行脚本，macOS 的 `path_helper` 会把 `/usr/bin` 排到 Homebrew 前面，所以 `.gitlab-ci.yml` 在 Mac 作业里显式把 `/opt/homebrew/bin` 放回系统路径之前，并在开头检查 `python3` 是否 ≥ 3.10。macOS 自带 bash 3.2：脚本里在 `set -u` 下展开可能为空的数组要写成 `${a[@]+"${a[@]}"}`。

核对（以 Runner 用户执行）：

```bash
PATH=/opt/homebrew/bin:/opt/homebrew/sbin:/usr/bin:/bin:/usr/sbin:/sbin
~/tokenworks-toolchain/node-v24.24.0-darwin-arm64/bin/node -v
for t in pwsh git cmake python3 rclone; do command -v $t; done; python3 --version
xcrun --find notarytool
```

## 网络

构建要访问 GitHub（锁定的 DSH 上游提交）、npm、Node、Python、Chromium 与 Hugging Face。2026-11-01 起 mini 用代理客户端的 **TUN 模式**出网，`~/.gitlab-runner/config.toml` 里不再写代理变量（`environment` 一行已删除），构建日志的 `Proxy:` 一行应为 `HTTPS_PROXY=(none)`。核对：`ssh mini 'grep -n "^ *environment" ~/.gitlab-runner/config.toml'` 无输出，`ssh mini 'curl -sI https://github.com | head -1'` 返回 200。若 TUN 规则没有让 `*.ustc.edu.cn` 直连，上传云盘会失败，在客户端里补一条直连规则。

以下是此前用 ShadowsocksX-NG 本地 HTTP 代理（`127.0.0.1:1087`，SOCKS5 为 1086）时的记录，换回这种方式时参考：

- `v2ray-plugin` 带隔离标记时 macOS 不让它运行，代理进程起不来：`sudo xattr -d com.apple.quarantine /Applications/ShadowsocksX-NG.app/Contents/Resources/v2ray-plugin`。
- ShadowsocksX-NG 须加入「系统设置 → 通用 → 登录项」，否则 mini 重启后代理不在，构建卡在拉 GitHub。
- Runner 不继承终端里的代理变量，代理写在 `~/.gitlab-runner/config.toml` 对应 `[[runners]]` 段（该文件含 Runner 令牌，编辑时不要贴出内容），Runner 自动重读，不必重启：

```toml
environment = ["HTTPS_PROXY=http://127.0.0.1:1087", "HTTP_PROXY=http://127.0.0.1:1087", "NO_PROXY=localhost,127.0.0.1,.ustc.edu.cn,.npmmirror.com"]
```

核对：`curl -sI -x http://127.0.0.1:1087 https://github.com | head -1` 应返回 200。

ShadowsocksX-NG 开机时若网络未就绪，`ss-local` 会因解析不了服务器域名退出，代理返回 `500 Internal Privoxy Error`；用 `launchctl kickstart -k gui/$(id -u)/com.qiuyuzhou.shadowsocksX-NG.local` 重启，或把服务器地址改为 IP。

## 远程访问与加固

mini 有公网地址，对外只开 22：

- SSH 只认密钥：`/etc/ssh/sshd_config.d/100-key-only.conf` 写 `PasswordAuthentication no` 与 `KbdInteractiveAuthentication no`。核对：`ssh -o PubkeyAuthentication=no mini true` 应报 `Permission denied (publickey)`。
- pf 拦截外部入站的 88（本地 Kerberos）、5000/7000（隔空播放接收器）、5900（屏幕共享）、49152（接力），回环不拦。规则在 anchor 文件 `/etc/pf.anchors/tokenworks-vnc`，由 LaunchDaemon `cn.edu.ustc.tokenworks.pf` 开机启用；改规则后 `sudo pfctl -a tokenworks-vnc -f /etc/pf.anchors/tokenworks-vnc`。
- 屏幕共享走 ssh 隧道，本机用 5901（连 `localhost:5900` 会被当成连自己）：`ssh -f -N -L 5901:localhost:5900 mini && open vnc://localhost:5901`。
- 自动登录用户 `wangfeng`，Runner 与代理随登录启动；mini 放在有人值守的办公室。
- 能推代码或触发流水线的人可在 mini 上执行命令并使用签名证书：Runner 只供本项目使用，保护 `main` 与 `v*` 标签，不在此 Runner 上跑外部 fork 的 MR。

从外网核对，只有 22 应开放（`MINI_ADDR` 是 mini 的公网地址，不写进仓库，见负责人的 ssh 配置）：

```bash
for p in 22 88 5000 5900 7000 49152; do nc -z -G 3 "$MINI_ADDR" $p >/dev/null 2>&1 && echo "$p 开放" || echo "$p 不通"; done
```

上游提交拉取成功后缓存在 `~/Library/Caches/eduwork-download-cache/upstream/`。网络不通时可以从已构建过的 Mac 用 rsync 复制同名目录过来，构建会核对完整提交号。

## 签名与公证

- 签名证书 `Developer ID Application: University of Science and Technology of China (U3B3SL8D37)` 在 mini 的登录钥匙串里。
- 公证凭据存为 notarytool 配置 `tokenworks-notary`。须在 mini 上先解锁登录钥匙串再存；ssh 会话里钥匙串默认锁定，直接存会报 `keychainLocked`：

```bash
ssh -t mini 'security unlock-keychain ~/Library/Keychains/login.keychain-db && xcrun notarytool store-credentials tokenworks-notary --apple-id <Apple ID> --team-id U3B3SL8D37'
```

  App 专用密码在 appleid.apple.com 生成，只由负责人输入。核对：`xcrun notarytool history --keychain-profile tokenworks-notary | head -3`。
- **公证凭据丢了**（2026-11-01 遇到过：钥匙串 `no-timeout`、已解锁，Runner 会话里仍报 `No Keychain password item found for profile`）：
  1. 确认钥匙串里没有这一项（只列名称，不打印密码）：`ssh -t mini 'security dump-keychain ~/Library/Keychains/login.keychain-db 2>/dev/null | grep -i notary | sort -u'`，无输出即已丢失。
  2. 负责人重新保存，不在命令里写 Apple ID，由 notarytool 逐项询问；App 专用密码在 appleid.apple.com 新生成：`ssh -t mini 'security unlock-keychain ~/Library/Keychains/login.keychain-db && xcrun notarytool store-credentials tokenworks-notary --team-id U3B3SL8D37'`。命令里不要留 `<Apple ID>` 这类尖括号占位符，zsh 会把 `<` 当成输入重定向。
  3. 在 Runner 会话里核对，能列出历史即可重试作业：`ssh -t mini 'sudo launchctl asuser $(id -u) sudo -u wangfeng xcrun notarytool history --keychain-profile tokenworks-notary 2>&1 | head -3'`。
- ssh 里执行要 sudo 的命令必须带 `-t`，否则报 `a terminal is required to read the password`。
- Runner 在桌面会话里读钥匙串：mini 须保持用户登录，登录钥匙串关闭「闲置后锁定」与「睡眠时锁定」，否则公证报 `keychainLocked` 或找不到凭据（`No Keychain password item found for profile`）。2026-10-24 起的设置：
  - 自动登录 `wangfeng`（FileVault 关闭；核对 `sudo defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser`），重启后桌面会话自动解锁登录钥匙串。
  - 登录钥匙串 `no-timeout`（`security set-keychain-settings ~/Library/Keychains/login.keychain-db`）；不睡眠（`sudo pmset -a sleep 0 disksleep 0`）。
  - 钥匙串解锁按会话区分：ssh 里显示锁定（`User interaction is not allowed`）不代表 Runner 读不到。核对 Runner 所在会话：`sudo launchctl asuser $(id -u) sudo -u wangfeng security show-keychain-info ~/Library/Keychains/login.keychain-db`，输出 `no-timeout` 即可。若这里也锁定，在 mini 桌面登录一次，或 ssh 执行 `security unlock-keychain` 后重跑作业。
- 公证上传约 650 MB；上传阶段超时（`abortedUpload`、`deadlineExceeded`）时从网页运行流水线并设变量 `NOTARY_S3_ACCELERATION=0`。

## 上传

`ustcpan` rclone 远端由负责人在 mini 上配置（`rclone config`），不在仓库或 CI 中保存密码。产物在 `~/tokenworks-build/macos-arm64/publish/`，另留一份在 `~/tokenworks-releases/<版本>/`；作业只把 `version.txt` 与 `.sha256` 作为制品。（旧底座）`ci/release.sh` 签 Sparkle 更新源需要 ZIP 与差异包全文；该脚本已于 2026-12-15 删除，本机 `${BUILD_ROOT:-~/tokenworks-build}/macos-arm64/publish/` 没有时会先用 rsync 从 ssh 主机 `mini` 复制（`MAC_BUILD_HOST` 可改主机，设为空则不取），再核对与云盘上的校验值一致。
