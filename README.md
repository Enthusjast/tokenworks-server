# tokenworks-server

词元工坊的无头 Runtime：用户态、无显示器的词元工坊，用浏览器访问。源码来自 MIT 协议的 tokenworks 仓库（`main`），这里只保留构建与运行 Runtime 需要的部分。

## 安装

```sh
curl -fsSL https://raw.githubusercontent.com/Enthusjast/tokenworks-server/main/install.sh | bash
```

Linux x64，装最新正式版；`TOKENWORKS_VERSION` / `TOKENWORKS_CHANNEL` / `TOKENWORKS_PREFIX` 可以改版本、渠道与前缀。装完 `tokenworks doctor && tokenworks start && tokenworks login`，更多说明见 `edition/runtime/README.md`。

## 目录

| 目录 | 内容 |
| --- | --- |
| `edition/runtime/` | `tokenworks` 命令、监督进程、覆盖层与安装脚本；使用与发行说明见 `edition/runtime/README.md` |
| `edition/plugins/` | 随包插件（粘贴登录、口令密钥盒与 owner 口令确认、离线导入签名配置） |
| `edition/desktop/` | 上游补丁 `deepseek.patch`、补丁清单与媒体浏览器锁文件 |
| `edition/shared/` | 插件共用的文件 |
| `edition/publisher/` | 发行方配置（更新源地址与公钥） |
| `tools/` | 构建（`Build-Runtime.sh`、`build/`）、探针（`probes/`）、更新源（`release/`）、来源审计（`upstream/`）与单测（`test/`） |
| `.github/workflows/`、`.github/actions/` | CI、构建与发布流水线，以及两边共用的构建动作 |

## 本地

```sh
# 单测（不需要构建）
node --test tools/test/runtime-cli.test.mjs tools/test/runtime-update.test.mjs tools/test/runtime-gating.test.mjs tools/test/source-receipt.test.mjs

# 完整构建：组装、探针、单测、打包
bash tools/Build-Runtime.sh <锁定的官方检出> <版本>
```

`Build-Runtime.sh` 要求宿主是 Linux x64；Node 与 pnpm 的版本钉在 `desktop.lock.json`，官方检出必须停在锁文件里的提交。安装与日常使用见 `edition/runtime/README.md`。

## CI 与发布

| 工作流 | 触发 | 做什么 |
| --- | --- | --- |
| `ci.yml` | 推送 `main`、合并请求、手动 | 四个单测文件、来源回执与审计、脚本语法；不构建，几分钟 |
| `build.yml` | 推送 `main`、合并请求、手动 | 完整构建一次安装包（构建、两条探针、单测、打包）；默认只上传校验与证据 |
| `release.yml` | 标签 `v<版本>`、手动 | 同一个作业里构建并发布到 GitHub Releases（安装包、`.sha256`、证据）；有签名密钥时更新 `tokenworks update` 的渠道指针 |

- 版本：标签是 `v<productVersion>`（正式版）或 `v<productVersion>-test.<日期>.<序号>`（测试包，走 `development` 渠道）。`tools/release/release-version.mjs` 在构建前核对它与 `desktop.lock.json` 一致。
- 密钥：仓库密钥 `RUNTIME_UPDATE_PRIVATE_KEY`（Ed25519 的 PKCS#8 PEM）与 `edition/publisher/runtime-updates.json` 的 `publicKey` 成对；缺一个时照常发布安装包，只是不更新渠道指针，`tokenworks update` 会提示更新源没有公钥。
- 仓库变量 `TOKENWORKS_HF_ENDPOINT` 可选：模型下载要走镜像时设它。
- 附件：安装包约 0.9 GB，超过 GitHub Actions 附件的免费额度（500 MB），所以发布不经过工作流附件。`build.yml` 默认只传校验与证据，要完整包就把仓库变量 `UPLOAD_PACKAGE_ARTIFACT` 设成 `true`；附件上传失败不算构建失败。

## 与上游的差别

- 只服务桌面端与站点的内容已移除：站点（`site/`）、文档（`docs/`）、桌面端构建与检查脚本、桌面端发布脚本、`.gitlab-ci.yml`、内容签名输入（`content/`）与更新源同步脚本（`deploy/`）。
- `AGENTS.md` 与 `CONTRIBUTING.md` 仍是上游的仓库约定，其中提到的 `docs/`、`ci/`、`tools/Check-Campus.ps1` 等路径已不存在。
- 实施计划 `plan.md` 只在本地，不入库。
