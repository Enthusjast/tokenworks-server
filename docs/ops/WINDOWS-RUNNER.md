# Windows Runner

Windows 构建机（签名机与开发机）的准备、更换和网络配置。2026-12-15 从 `docs/CICD.md`（旧底座的历史文档）移到这里，内容是现行做法。Mac 和 Linux 构建机见 [MAC-RUNNER.md](MAC-RUNNER.md)、[LINUX-RUNNER.md](LINUX-RUNNER.md)，签名见 [CODESIGN-RUNNER.md](CODESIGN-RUNNER.md)，流水线见 [official-desktop/CICD.md](../official-desktop/CICD.md)。

## 准备

Windows 有两台 Runner（分工见 [CI-STRATEGY.md](../official-desktop/CI-STRATEGY.md)）：

- **签名机**（办公室 Windows，2026-10-07 起替代云上 Windows 虚拟机）：正式版、nightly 和签名演练。签名私钥在常插在本机的 YubiKey 里，签名无人值守，见 [代码签名](CODESIGN-RUNNER.md)。
- **开发机**（2026-11-15 新增）：合并请求检查和未签名测试包。不放任何发布凭据，不装 rclone 远端和签名工具。

建议 Windows 11 专业版。签名机 8 核、16 GB 内存、150 GB 以上磁盘，发版期间保持开机、不休眠；开发机 8 核、32 GB 内存、200 GB 以上磁盘。

1. 在 GitLab 项目 → 设置 → CI/CD → Runners → 新建项目 Runner，记下 `glrt-` 令牌，不运行未打标签的作业。创建后编辑：
   - 签名机：标签 `windows,tokenworks,codesign`，勾选 **Protected**。
   - 开发机：标签 `windows,tokenworks,dev`，**不勾** Protected（它要跑功能分支的合并请求）。
   - 两台都勾选 **Lock to current projects**，描述写清是哪台。
2. 以将要自动登录的账户、管理员 PowerShell 运行：

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass -Force   # 只对这个窗口放开，Windows 默认禁止运行脚本
   .\ci\setup-windows-runner.ps1 -Role dev        # 签名机用 -Role codesign
   ```

   脚本开头提示粘贴 `glrt-` 令牌（输入不显示），经环境变量交给 `gitlab-runner register`，不进命令行和 PowerShell 历史。

   安装 Git、PowerShell 7、Node.js 24.24.0（与 `desktop.lock.json` 一致，`check` 作业用；打包时按 `desktop.lock.json` 自取 Node）、VS 2022 Build Tools（C++ 与可再分发运行库）、.NET 10 SDK 和 GitLab Runner；签名机另装 rclone。**.NET 10 SDK 两种机器都必须有**：官方 Windows 包用 `dotnet publish` 编电脑操作辅助程序，没有它测试包打不出来（12-15 作业 48651）；官方编译里的电脑操作动画程序（窗口边框与指针）没有它会被跳过，检查与正式版就对不上。脚本从 `aka.ms` 装该通道最新的 SDK，核对微软签名，已装同一通道时跳过。把 Git 的 `bin` 目录加进系统 PATH（`check` 的测试要调 `bash`），同时打开 Windows 与 Git 的长路径，把构建目录（有 D 盘时为 `D:\tokenworks-builds`，否则 `C:\tokenworks-builds`，`-BuildRoot` 可改）和 `C:\gitlab-runner\builds` 加进 Defender 排除，并把构建目录写进系统环境变量 `TOKENWORKS_BUILD_ROOT`。
3. 为该账户配置自动登录，关闭锁屏与睡眠。Runner 由登录时的计划任务在桌面会话中启动：构建最后一步会真实启动应用做验收，需要图形会话，不能作为 Windows 服务运行。
4. 仅签名机：rclone 已装在 `C:\tools\rclone`，用同一账户运行 `rclone config` 配置名为 `ustcpan` 的科大云盘 WebDAV 远端，用 `rclone lsd ustcpan:` 核对（注意冒号）。Runner 只继承启动时的 PATH，改了环境变量要注销重新登录。
5. 仅签名机，代码签名：安装 YubiKey Smart Card Minidriver 与 Windows SDK 的 *Signing Tools for Desktop Apps*，见 [代码签名](CODESIGN-RUNNER.md)。
6. 仅签名机，发版归档：所有脚本按 `RELEASE_ARCHIVE` 找归档根目录，未设置时为 `C:\tokenworks-releases`。签名机的归档放在 F 盘，`C:\tokenworks-releases` 是指向 `F:\tokenworks-releases` 的联接（`mklink /J`），因此不用设置该变量。换机器时把旧机器的归档整个复制过来，逐个文件核对 SHA-256。新底座（0.2.201 起）的差异更新用安装包旁的 `.blockmap`，在用户电脑上计算，不依赖这份归档；它只是正式包和演练包的本机副本（正式包在科大云盘另有一份），旧底座的 `build-windows-delta.ps1` 才把它当基线。
7. 新机器按下面「网络」一节配置代理客户端的 TUN 模式（克隆 GitHub 上的官方源码需要）。重新登录，确认 Runner 在线后：开发机提一个合并请求到 `dev`，看 `check` 是否在它上面运行；签名机在 `dev` 上跑一次签名演练（`BUILD_RELEASE_DESKTOP=1`）。

**升级 .NET SDK 时**：重跑脚本不会升级已装的同一通道；在管理员 PowerShell 里从 `https://aka.ms/dotnet/10.0/dotnet-sdk-win-x64.exe` 下载，`Get-AuthenticodeSignature` 核对为 `Valid`、签发者是 Microsoft Corporation，再用 `/install /quiet /norestart` 安装，`dotnet --version` 确认后注销重新登录（作业空闲时），让 Runner 拿到新环境。

**更换构建机时**：先在 GitLab 上暂停（Pause）旧 Runner，不要立即删除；新机器完整跑通一次签名演练（`BUILD_RELEASE_DESKTOP=1`，含上传云盘）后，再删除旧 Runner、停用旧虚拟机。

## 网络（三台构建机通用）

构建要访问 GitHub（DSH 源码）、npm、Electron 与 Python 等下载源，校园网直连常超时。2026-11-01 起三台构建机都用代理客户端的 **TUN 模式**出网，Runner 不设 `HTTP_PROXY`/`HTTPS_PROXY`，也不设 git 的 `http.proxy`；`*.ustc.edu.cn` 在代理客户端的规则里走直连（上传科大云盘需要）。构建日志开头的 `Proxy:` 一行应显示 `HTTPS_PROXY=(none)`。

- 本地代理端口（如 `127.0.0.1:10800`、`1087`）一旦残留在环境变量里，客户端切到 TUN 后端口不再监听，下载会报「积极拒绝」或 `ECONNREFUSED`。Windows 要清「系统」「用户」两层环境变量，还要看「设置 → 网络和 Internet → 代理」是否留着手动代理（PowerShell 7 的 `Invoke-WebRequest` 在没有环境变量时会读它），清完注销重新登录，Runner 才拿到新环境。
- `setup-windows-runner.ps1 -Proxy` 仍可用于没有 TUN 的新机器，它会把代理写进系统环境变量。
