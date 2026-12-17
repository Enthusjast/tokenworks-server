# 词元工坊 Runtime（无头）

用户态、无显示器的词元工坊：同一个 DSH 提交、同一批校园插件、同一份签名配置与模型下发，用浏览器访问。设计见 `docs/planning/TOKENWORKS-RUNTIME.md`。

## 安装

一键安装（Linux x64，装最新正式版）：

```sh
curl -fsSL https://raw.githubusercontent.com/Enthusjast/tokenworks-server/main/install.sh | bash
```

管道里带不了参数，用环境变量改行为：`TOKENWORKS_VERSION=0.3.3`、`TOKENWORKS_CHANNEL=development`（测试包）、`TOKENWORKS_PREFIX=/opt/tokenworks`。脚本挑版本、下载包与 `.sha256`、核对后调用包里的安装脚本；需要普通用户、Linux x86_64、`tar --zstd` 与 `zstd`、约 2.6 GB 磁盘。

已经下载好包的话手动安装：

```sh
sh install.sh tokenworks-runtime-<版本>-linux-x64.tar.zst          # 默认前缀 ~/.local/tokenworks
TOKENWORKS_PREFIX=/opt/tokenworks sh install.sh <包>                # 自定义前缀
```

安装脚本把包解到 `<前缀>/versions/<版本>/`、把 `current` 符号链接指过去，并在 `~/.local/bin/tokenworks` 建一个启动器。升级与回退由 `tokenworks update` 负责，数据目录不动。

## 日常

| 命令 | 作用 |
| --- | --- |
| `tokenworks start [--foreground] [--safe] [--port N] [--host IP]` | 启动；已运行则拒绝（退出码 3）；就绪后打印带 token 的地址 |
| `tokenworks stop [--timeout 30]` / `restart` | 停止 / 重启 |
| `tokenworks status [--json]` | 运行状态、PID、版本、地址、账号（不输出 token） |
| `tokenworks url` | 打印带启动 token 的地址 |
| `tokenworks logs [-f] [-n N]` | 状态目录的 `runtime.log`（token 已涂成星号） |
| `tokenworks login [--profile ID]` / `logout` / `whoami` | 学校统一身份认证（粘贴回调） |
| `tokenworks doctor [--verify]` | 环境自检；`--verify` 全量核对安装清单 |
| `tokenworks version` | Runtime、DSH、Node 版本 |
| `tokenworks update [--check] [--yes]` | 签名更新；健康检查失败自动切回上一版 |
| `tokenworks plugin <参数>` | 转发 `dsh plugin --profile tokenworks` |
| `tokenworks service install\|uninstall\|status` | systemd user 单元 |
| `tokenworks config import <文件>` | 离线导入签名配置 |
| `tokenworks remote …` | 手机远程：私钥包装口令、owner 口令确认 |

退出码：0 成功；1 失败；2 未运行（`status`、`url`、`logs`、`whoami` 未登录）；3 已运行（`start`）。

## 访问

- 本机：`tokenworks url` 打开浏览器。
- 远程：`ssh -L 3080:127.0.0.1:3080 user@server`，再在本机打开 `http://127.0.0.1:3080/?token=…`。
- 自备反向代理：按上游 `docs/user/guide/public-deployments.md` 配置前缀剥离、`Host` 透传、WebSocket 升级与 cookie 路径改写，并在 `~/.config/tokenworks/runtime.json` 里写 `publicUrl` 与 `trustedHosts`。

Runtime 只监听 `127.0.0.1`，不替用户配代理，也不开非 loopback 端口。

## 学校登录

```sh
tokenworks login
# 1. 终端打印授权链接；在任意设备上打开并完成认证
# 2. 浏览器会跳到一个打不开的 127.0.0.1 地址；把地址栏里的完整地址粘回终端
```

本机浏览器直接用 WebUI 时走原有的 web 回调路由，不需要粘贴；两条路径共用同一份按 state 存的 PKCE，谁先到谁消费。

## 手机远程

- 私钥包装：`tokenworks remote init` 写一个 0600 的口令文件，`start --remote-passphrase-file <路径>`（或在配置里写 `remotePassphraseFile`）交给 Host。这等于把密钥交给同一系统用户的进程。
- 扩大权限的 5 个动作（切换通道、信任设备、重置身份、解除注册限制、放开工作区）没有原生对话框，改用 owner 口令：`tokenworks remote pending` 列出待确认的动作，`tokenworks remote confirm <编号>` 带口令确认；口令用 `tokenworks remote passphrase set|rotate` 设置。

## 目录

```text
<前缀>/current/                     # 符号链接，升级时原子切换
  bin/tokenworks                    # sh 启动器，定位自带 Node
  bin/tokenworks.mjs, supervisor.mjs
  lib/tokenworks/                   # 命令的模块
  runtime/dsh/                      # dsh、web-app、browser-use、web-frontend、校园插件
  runtime/primary-runtime/          # 工作区依赖、Office
  runtime/node/bin/node
  media-browser/chrome-linux64/chrome
  share/{manifest.json,build.json,runtime.patch.yml,runtime-updates.json}

${XDG_DATA_HOME:-~/.local/share}/tokenworks-runtime/   # DSH_HOME：profile、凭据、会话、记忆
${XDG_STATE_HOME:-~/.local/state}/tokenworks-runtime/  # runtime.json（0600）、runtime.log、update.json
${XDG_CONFIG_HOME:-~/.config}/tokenworks/runtime.json  # 用户配置
```

数据目录与桌面端分开：同一台机器上两者互不干扰，代价是会话、记忆和手机远程身份各有一份。

## 已知边界

- 一个 Runtime 属于一个系统用户；没有多用户、多租户。
- 微信、CUA 自动电脑操作、桌宠、系统原生对话框与托盘不可用。
- 能读状态文件（0600）的同一用户进程等同于持有启动 token；owner 口令挡住的是「只有网关凭据、没有口令」的人。
- 无浏览器时，校园配置的确认由监督进程按健康检查完成（配置里 `confirmConfiguration: false` 可关掉，回到「只有渲染器确认才提交」）。

## 更新源与发行

发行走 GitHub Releases（`.github/workflows/release.yml`，标签 `v<版本>` 或手动触发）：构建安装包 → 发布到 `v<版本>` Release → 有签名密钥时更新渠道指针。

- 渠道是 tag 与渠道同名的 Release（`stable`、`development`）：`latest-runtime-linux-x64.json`、`.sig`、当前版本的包与 `.sha256` 都是它的附件；渠道 Release 只留当前与上一版安装包，历史版本在各自的 `v<版本>` Release 里。
- 清单里的下载地址是 `https://github.com/<仓库>/releases/download/<渠道>/<包名>`，对应 `edition/publisher/runtime-updates.json` 的 `baseURL`。`tools/release/runtime-update-manifest.mjs` 生成清单与签名，写之前用客户端自己的校验（`verifiedSoftwareRelease`）核对一遍；`tools/test/runtime-update.test.mjs` 覆盖这条线。
- 密钥：Runtime 单独一对 Ed25519，与桌面更新源分开。私钥作为仓库密钥 `RUNTIME_UPDATE_PRIVATE_KEY`（PKCS#8 PEM）放在 runner 上，公钥填进 `edition/publisher/runtime-updates.json` 的 `publicKey`（备用密钥填 `backupPublicKey`）。缺一个时发布照常出安装包，只是不更新渠道指针，`tokenworks update` 会提示更新源没有公钥。
- 学校更新源那条线（`tools/release/runtime-update-source.mjs` 写 tokenworks-updates 仓库 + 云盘跳转表，`tools/release/verify-published-downloads.mjs` 核对）仍然保留，需要时可用；它不参与 GitHub Releases 的发布。

## 待办

- 更新密钥：生成一对 Ed25519，公钥填进 `edition/publisher/runtime-updates.json`，私钥存成仓库密钥 `RUNTIME_UPDATE_PRIVATE_KEY`（见上一节）。
- 首个发行：打标签 `v<productVersion>`。
- 实施计划第 17 节的取法按推荐值实现：Runtime 单独一对更新密钥；owner 确认用口令；无浏览器时由监督进程按健康检查确认校园配置；`ui-sidebar-browser` 与桌面端一致启用；没有做 `tokenworks run` 一次性任务。
