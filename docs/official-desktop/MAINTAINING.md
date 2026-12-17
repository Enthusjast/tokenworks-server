# 开发指引

词元工坊基于 DeepSeek Harness 官方桌面，校园功能随安装包内置。用中文沟通。以源码、锁文件和实测结果为准。

## 工作方式

- 开发目标为学校 GitLab 的 `dev` 分支；大改动先在独立分支构建验收。当前改动先供负责人审阅，收到确认后再提交、推送。
- 保留已有改动。使用隔离数据目录，不操作旧工作区、正式安装和正式更新源。
- 功能放在现有插件中。先跑通完整链路，不新建通用框架、多宿主适配层或插件平台。
- 禁止无依据的防御性编程。不为确定的内部类型和调用关系重复校验，不加猜测性的兼容、重试、兜底或吞错。保留外部输入、凭据、签名配置、持久化和更新安装所需的校验。
- 文档短句直说，写当前行为、运行命令、实测结果和剩余事项。少写防御性措辞，不堆清单和架构说明。
- 测试真实行为和关键风险。通过且未受影响的检查不重复跑；界面、登录和对话在真实开发应用里验证。

## 目录

| 路径 | 用途 |
| --- | --- |
| `desktop.lock.json` | 官方源码与工具链版本 |
| `edition/desktop/deepseek.patch` | 对锁定官方源码的补丁 |
| `edition/plugins/` | 校园插件与迁入后维护的源码、测试、许可 |
| `edition/distribution.json` | 产品配置、模式、技能和形象 |
| `edition/pet-skins/` | 糯籽、小妮可原始素材 |
| `tools/Build-Desktop.ps1`、`tools/Build-Desktop.sh` | Windows、Linux 构建入口 |
| `tools/upstream/` | 来源记录与审计工具 |
| `source-reviews.json` | 少量人工审核例外 |
| `docs/official-desktop/CICD.md` | 构建、交付与验收 |

## 构建与检查

在发行仓库运行：

```powershell
.\tools\Build-Desktop.ps1 -BuildVersion 0.2.108-test.20261105.6
.\tools\Build-Desktop.ps1 -DevelopmentOnly
.\tools\Check-Campus.ps1
.\tools\Start-Desktop.ps1 -HomeDirectory .local\dev-home -ElectronDataDirectory .local\dev-electron
```

Linux 入口见 [CICD.md](CICD.md)。当前构建不依赖 EduWork 检出或发布包。

修改官方底座时，更新 `deepseek.patch` 并核对它能应用于锁定提交。迁入插件的 `lib/` 中有维护源码，不按目录名批量删除；构建产物由各自脚本生成。

提交前审核新增文件，导出并审计源码：

```powershell
$snapshot = node tools/build/export-desktop-source.mjs .
node tools/upstream/audit-eduwork-distribution.mjs --root $snapshot --edition tokenworks --verify-receipt
```

`source-receipt.json` 不入库：检查作业按检出的文件生成后审计，新底座构建在导出的快照里重新生成，随该次构建留档。来源与许可证随保留的代码维护；删除文件时移除对应来源条目，不删除审计检查。

## 凭据与发布

- 学校 OIDC Client ID 由签名配置下发；不写入源码、安装包、界面接口和日志。
- 网关 Key 沿用内存生命周期。凭据不进对话或提交。
- 签名私钥由负责人保管和操作，不读取。
- 推送、打标签、发布和修改服务器按负责人当前授权执行。开发包使用独立身份和数据目录。
- 糯籽素材遵守作者许可，修改须取得作者同意；本轮保留原素材。
- 学校代码签名证书只用于生产版本；内部测试包不签名、不向师生分发。
- 引入或升级第三方插件先核对权限、来源许可、界面一致性和学校预配置，按 [插件维护说明](../../docs/THIRD_PARTY_PLUGINS.md)执行。
- 模式 ID、包名和已发布的会话标识会进入持久化数据，不为改名重写；迁移使用隔离副本验收。
- 服务端协议与部署由负责人授权后处理，修改配置前备份；当前任务不操作服务器。

中文产品名用“词元工坊”；TokenWorks 用于英文材料和技术标识。

待办见 [BACKLOG.md](../BACKLOG.md)，第三方来源见 [Mermaid](../MERMAID.md)和[糯籽授权](../NUOZI-PET.md)。正式发版前同步 VERSION、发布说明、README 和发布页，运行 `node tools/release/check-release-docs.mjs`；开发分支修复不触发发布。
