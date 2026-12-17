# Windows 代码签名（办公室 Windows + YubiKey）

代码签名证书（DigiCert EV）的私钥在 YubiKey 里，不能导出。Windows 构建与签名在同一台**办公室 Windows** 上进行：它既是 Windows 构建机（Runner 标签 `windows`），也是签名机（标签 `codesign`），签名前后的文件不必在机器之间传输。

Runner 主动连 GitLab 拉取作业，办公机不需要开放入站端口，也不需要固定 IP。

**无人值守签名**（2026-11-03 起）：签名用的私钥在 YubiKey 的 83 槽（PIV 的“退役密钥”槽之一），PIN 与触摸策略都是 NEVER，钥匙常插在办公机上。同一把钥匙的 9C 槽里还有一张 11-01 签发的证书，策略是 PIN、触摸都为 ALWAYS，不能用于批量签名。`CODESIGN_CERT_SHA1` 必须填 83 槽证书的指纹（`4211CA3B…`，密钥在钥匙内生成，有效期至 2027-05-07）；签名前脚本会核对槽里证书的指纹，不一致就停下。PUK 已锁，PIN 连错 3 次钥匙就永久锁死，不要在弹出的 PIN 窗口里试 PIN。打版本标签后 `build:windows` 自动构建并签名，不需要有人在场，也不再响铃弹窗。

**为什么不让 signtool 直接签**：signtool 经 Windows 智能卡驱动使用私钥，即使槽的策略是 NEVER，每次调用仍弹一次 PIN 窗口（11-03 两次测试，流水线 8633、8634）。所以 `ci/codesign.ps1` 分三步：`signtool sign /dg` 只算摘要；`ci/yubikey-sign.py` 用 Yubico 的 Python 库直接让 83 槽签摘要，不经过 Windows 智能卡驱动，签完先用证书公钥验一遍；`signtool sign /di` 把签名装回，再 `signtool timestamp` 加时间戳，最后 `signtool verify /pa` 校验。2026-11-03 流水线 8639 验证：无人操作，单个文件签名、时间戳与校验共 2.5 秒。

**代价：办公机本身就是签名机。** 这台机器自动登录，登录会话里运行的任何程序都能用学校证书静默签名，包括构建时安装的 npm 依赖、验收时启动的应用、远控软件，以及能接触到这台机器的人。因此：

- Runner 必须保持 **Protected**，只运行受保护分支和标签上的作业；不要给它加运行合并请求或 fork 代码的作业，也不要再注册不受保护的 Runner。
- 受保护分支与标签的推送权限只给负责人。
- 办公机只做构建，不作日常使用，不装无关软件；远控软件只在需要时开。
- 怀疑办公机被入侵时，立即拔下 YubiKey，并联系 DigiCert 吊销证书。

**签什么**：只签 exe，包括安装程序和应用目录中的可执行文件。它们决定“发布者”显示、SmartScreen 与 Defender 信誉。dll 只在开启智能应用控制或企业应用白名单的电脑上才需要签名，暂不签，以控制签名次数。

**正式发版已接入签名**（2026-10-09 流水线 #7264 验证：程序 exe 36 个 47 秒、Setup.exe 8 秒，整次构建约 8.5 分钟）：`build:windows` 只在办公室 Windows（标签 `codesign`）上运行。只有正式版本标签使用学校证书；开发包和测试包不签名（`codesign:test:*` 除外，它只签不分发的小程序，用来检查签名环境）。签名分两次：核心在打包前先签程序目录里的 exe，生成 Setup.exe 后再签它。已有有效签名的第三方 exe（如 `node.exe`）保留原签名。哈希、安装程序收据、差异包都在签名之后生成。

Setup.exe 的安装包附加在 exe 末尾，签名会把证书表接在它后面。打包时把安装包对齐到 8 字节，解压程序读取 PE 安全目录，从证书表之前查找安装包（`dsh-desktop/internal/portable`）。

`codesign:test:*` 仍可用于单独检查签名环境。

## 办公室 Windows 准备（负责人操作）

先按 [Windows Runner → 准备](WINDOWS-RUNNER.md#准备) 把它配置成 Windows 构建机（`ci/setup-windows-runner.ps1`，Runner 标签 `windows,tokenworks,codesign`，勾选 Protected），再补充签名所需的两项：

1. **YubiKey Manager 命令行（ykman）**（Yubico 官网下载），用来查看槽位和导出证书指纹，不需要 PIN：

   ```powershell
   ykman piv keys info 83
   ykman piv certificates export 83 --format DER "$env:TEMP\slot83.cer"
   Get-PfxCertificate "$env:TEMP\slot83.cer" | Format-List Subject, Thumbprint, NotAfter
   ```

   第一条应显示 `Origin: GENERATED`、PIN 与触摸都为 `NEVER`；第三条的 Thumbprint 填进 `CODESIGN_CERT_SHA1`。
2. **签名用的 Python 环境**：从 python.org 安装 Python 3，再建一个只给签名用的虚拟环境，装固定版本的 yubikey-manager：

   ```powershell
   py -3 -m venv C:\tools\yubikey-sign
   C:\tools\yubikey-sign\Scripts\python.exe -m pip install yubikey-manager==5.9.2
   ```

   `ci/codesign.ps1` 默认用 `C:\tools\yubikey-sign\Scripts\python.exe`，可用环境变量 `CODESIGN_PYTHON` 改；签名槽默认 83，可用 `CODESIGN_PIV_SLOT` 改。这个环境能直接调用签名私钥，不要往里装别的包，升级 yubikey-manager 时先在测试流水线上试。
3. **Windows SDK**，只勾选 *Windows SDK Signing Tools for Desktop Apps*。`ci/codesign.ps1` 会自动查找 `signtool.exe`，也可通过环境变量 `SIGNTOOL` 指定。

Runner 必须在登录用户的会话中运行（登录时的计划任务，`setup-windows-runner.ps1` 已配置），不能注册为 Windows 服务，否则看不到 YubiKey 里的证书。构建验收同样需要桌面会话，因此本机需启用自动登录；它不作日常使用，物理上放在办公室内。

## 项目 CI/CD 变量（负责人在 GitLab 设置）

| 变量 | 内容 | 设置 |
|---|---|---|
| `CODESIGN_CERT_SHA1` | 证书指纹（40 位十六进制，公开信息） | Protected |
| `CODESIGN_TIMESTAMP_URL` | DigiCert 时间戳地址 `http://timestamp.digicert.com` | Protected |

换 YubiKey 或证书后，指纹会变，要同步更新 `CODESIGN_CERT_SHA1`，再跑一次下面的链路测试。

## 运行链路测试

在 GitLab *Build → Pipelines → Run pipeline* 中选择 `main`，添加变量：

- `CODESIGN_TEST` = `1`
- 证书续期前再加 `CODESIGN_CHECK_ONLY` = `1`：只检查办公机的 signtool 与证书是否就绪，不签名。

两个作业：

1. `codesign:test:sign`（签名机，自动）：在签名机上现做一个未签名的小程序，记录 SHA-256，签名，再用 `signtool verify` 校验。全程不需要碰办公机；出现 PIN 窗口说明签名又走了 Windows 智能卡驱动，取消窗口并检查脚本。
2. `codesign:test:verify`（Windows 构建机，自动）：确认签名有效、带时间戳、哈希已改变，并运行该程序。

## 安全约束

- 签名 Runner 只接受受保护分支／标签上的作业；合并请求和未受保护分支的推送不会在办公机上运行。
- 签名机不签 dev 构建机交来的文件：dev 机跑合并请求的代码，交来的文件连同它自带的哈希都不可信。测试用的 exe 在签名机上现做；正式包由受保护的构建作业产出。
- 证书过期或 YubiKey 未插入时，签名作业直接失败，不会跳过签名。
- 代码签名会改变文件内容：正式接入后，`.sha256`、安装程序收据、在线更新包与差异包都必须在签名之后生成。
