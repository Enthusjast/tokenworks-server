# 项目文档入口

[English](README_EN.md)

核对日期：2026-12-16。当前正式版为 0.3.3，基于 DeepSeek 官方桌面：版本以 `../desktop.lock.json` 的 `productVersion` 和 `../VERSION` 为准，官方提交与本校补丁以 `../desktop.lock.json`、`../edition/desktop/deepseek.patch` 为准。0.2.109 及更早版本基于 EduWork 核心（`../core.lock.json`、标签 `eduwork-core-0.2.109`），只在需要给 109 出紧急修复时使用。发布说明记录各版声明的交付内容，实际应用中的已反馈问题和未验收行为保留在待办中。

0.3.3 于 2026-12-16 发布。开发状态与新反馈见 [BACKLOG](BACKLOG.md)；三平台固定安装包链接始终指向最新正式版，见 [部署手册 §7.4](DEPLOY-RUNBOOK.md#74-固定安装包下载入口)。

## 按用途查找

| 用途 | 文档 |
| --- | --- |
| 安装、功能与上游版本 | [中文 README](../README.md)、[English README](../README_EN.md) |
| 包内功能、技能与使用条件 | [FEATURES.md](FEATURES.md) |
| 当前问题、功能计划与待验收事项 | [BACKLOG.md](BACKLOG.md) |
| 开发目录、分支、来源回执与安全规则 | [AGENTS.md](../AGENTS.md) |
| 构建、签名、公证、发布及在线更新（0.2.201 起） | [official-desktop/CICD.md](official-desktop/CICD.md)、[维护细则](official-desktop/MAINTAINING.md)、[设置页规范](official-desktop/SETTINGS-UI.md) |
| 旧底座（0.2.109 及更早）的构建与发布 | [CICD.md](CICD.md) |
| 服务端部署、签名配置源及更新源 | [DEPLOY-RUNBOOK.md](DEPLOY-RUNBOOK.md) |
| 随包配置与首次启动配置 | [桌面配置](../edition/desktop/README.md) |
| 登录后取模型配置、校园网状态 | [bootstrap 插件](../edition/plugins/tokenworks-bootstrap/README.md) |
| 学校模型详情与本机上下文上限 | [模型插件](../edition/plugins/tokenworks-models/README.md) |
| 账户弹窗剩余用量 | [用量插件](../edition/plugins/tokenworks-usage/README.md) |
| 失败的一轮提交给学校排查 | [失败排查插件](../edition/plugins/tokenworks-failure-report/README.md) |
| 配色切换 | [配色插件](../edition/plugins/tokenworks-skins/README.md) |
| 工作台背景动画（科大场景） | [工作台场景插件](../edition/plugins/tokenworks-hero-scenes/README.md) |
| 离线使用教程与新手引导 | [教程插件](../edition/plugins/tokenworks-guide/README.md) |
| 微信连接、绑定与常用命令 | [WECHAT.md](WECHAT.md) |
| 社区插件审核、锁定与升级 | [THIRD_PARTY_PLUGINS.md](THIRD_PARTY_PLUGINS.md) |
| 随包插件的上游与维护方式 | [PLUGIN-UPSTREAMS.md](upstream/PLUGIN-UPSTREAMS.md) |
| 版本交付记录 | [发布说明目录](releases/)、[0.3.3](releases/0.3.3.md)、[0.3.2](releases/0.3.2.md)、[0.3.1](releases/0.3.1.md)、[0.2.207](releases/0.2.207.md) |
| 签名、Mac 与 Linux Runner | [WINDOWS-RUNNER.md](ops/WINDOWS-RUNNER.md)、[CODESIGN-RUNNER.md](ops/CODESIGN-RUNNER.md)、[MAC-RUNNER.md](ops/MAC-RUNNER.md)、[LINUX-RUNNER.md](ops/LINUX-RUNNER.md) |
| 迁移到新底座（0.2.109 → 0.2.201） | [MIGRATION-201.md](ops/MIGRATION-201.md) |
| 长期规划与讨论稿 | [ROADMAP.md](planning/ROADMAP.md)、[MCP 讨论](planning/MCP-DISCUSSION.md)、[令牌绑定](planning/TOKEN-BINDING.md) |
| 安全审计记录 | [2026-10-05](audits/SECURITY-AUDIT-2026-10-05.md)、[2026-10-17](audits/SECURITY-AUDIT-2026-10-17.md)、[2026-10-21](audits/SECURITY-AUDIT-2026-10-21.md)、[2026-10-24](audits/SECURITY-AUDIT-2026-10-24.md) |
| 会话数据异常时的恢复 | [SESSION-RECOVERY.md](SESSION-RECOVERY.md) |
| 糯籽桌宠、Mermaid 的来源与许可 | [NUOZI-PET.md](NUOZI-PET.md)、[MERMAID.md](MERMAID.md) |

## 工作树与目录

日常开发使用稳定目录，不再用运行时版本号命名本机工作目录：

```text
dsh-desk/
├── TokenWorks/                 # 当前产品开发工作树
├── tokenworks-updates/         # 更新源
├── dsh-wechat/                 # 微信插件源码
├── deepseek-harness/           # DSH 上游源码，只读参考
├── notes/                      # 仓库外内部资料：设计、讨论、评估、PR 草稿
└── worktrees/                  # 功能分支、审计等临时工作树
```

本机已不再保留 EduWork 检出：0.2.109 的核心在本仓库的标签 `eduwork-core-0.2.109` 里，需要时从标签取。

开始修改前运行 `git worktree list`、`git status --short --branch` 并核对 `VERSION`、`desktop.lock.json`；日常开发工作树可以检出修复分支，不等于 Git 的 main 分支。版本由标签和锁文件管理。

旧底座（0.2.109 及更早）的构建脚本要求核心在所用工作树的同级 `../EduWork`；0.2.201 起的新底座和签名配置脚本都不需要它。更新源可放在 `../tokenworks-updates` 或 `../../tokenworks-updates`，也可用 `UPDATES_REPO` 指定；当前本机位于前者。以后再迁移时，两棵构建工作树成对移动，用 Git 工作树命令维护关联；同步检查外部任务的绝对路径引用。

## 文档维护规则

- 目录分层：用户可见的功能文档（WECHAT、MERMAID、NUOZI-PET、FEATURES、THIRD_PARTY_PLUGINS）、BACKLOG、CICD、DEPLOY-RUNBOOK 和 `releases/` 留在 `docs/` 顶层，因为产品内技能、发布页和外部链接引用这些路径；Runner 和签名机放 `ops/`，安全审计放 `audits/`，上游差距与同步放 `upstream/`，路线图和讨论稿放 `planning/`。按日期命名的记录放入对应子目录。

- 新问题和未验收行为在 BACKLOG 中维护；验收完成后移入对应版本发布说明，记录验证平台和结果。
- 下一版的发布说明可提前写成 `releases/<版本>.md` 草稿：版本号高于 `../VERSION` 时不会生成到发布页（`tools/site/build-site-releases.mjs`），发版更新 `VERSION` 后才上线。
- 已发布说明保留历史语境。发现与实际交付不一致时先在 BACKLOG 记录，按负责人确认结果更正，不能仅凭源码或单元测试宣称交付完成。
- 更改运行时、配置或发布流程时，同步更新中英文 README 和对应操作手册，并核对脚本、锁定文件与相对路径。
- 文档变更也属于来源回执文件集，完成后运行来源审计（回执 `source-receipt.json` 不入库，审计前本地生成）。
