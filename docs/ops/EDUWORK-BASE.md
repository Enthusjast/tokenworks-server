# 旧底座开发指引（0.2.109 及更早，EduWork 核心）

> 这是 0.2.201 换底座之前的 `AGENTS.md` 原文，只在给 0.2.109 出紧急修复时使用。当前的开发指引见仓库根目录的 [AGENTS.md](../../AGENTS.md)。文中的相对链接按原位置（仓库根目录）书写。
>
> **2026-11-22 起旧底座的构建作业与脚本已从仓库移除**（`build:windows`、`build:linux`、`build:macos-arm64`，`ci/checkout-core.ps1`、`ci/build-desktop.ps1`、`ci/build-windows-delta.ps1`、`ci/release-macos-local.sh`），`eduwork-core-027` 分支随后删除，0.2.109 的核心保留为标签 `eduwork-core-0.2.109`（`aa05070a`）。下文只作历史记录；真要给 109 出修复，从标签 `v0.2.109` 和 `eduwork-core-0.2.109` 取回这些文件。

词元工坊（USTC TokenWorks）是 [EduWork](https://github.com/ecnu/EduWork) 的机构发行版，运行时为 DeepSeek Harness（DSH）。本文件说明仓库布局、日常改动流程、发版流程和必须遵守的安全规则。用户文档见 [README.md](README.md)；待办见 [docs/BACKLOG.md](docs/BACKLOG.md)。

始终用中文与负责人沟通；文档默认中文，`README.md` 配 `README_EN.md`。

## 1. 仓库与分支

主要开发工作树放在 `~/Documents/git.ustc.edu.cn/dsh-desk/` 下（构建脚本按同级目录 `../EduWork` 查找核心）：

| 目录 | 远端 | 分支 | 内容 |
| --- | --- | --- | --- |
| `TokenWorks`（本仓） | `git.ustc.edu.cn/wangfeng/tokenworks` | `main` | 学校品牌、配置、插件、技能、CI、发布说明 |
| `EduWork` | 同上仓库的 `eduwork-core-027` 分支 | `eduwork-core-027` | EduWork 核心 + 本校补丁：桌面外壳、打包、更新器、内置插件 |
| `../ai-bootstrap` | `git.ustc.edu.cn/wangfeng/ai-bootstrap` | `main` | 服务端：登录后下发网关地址、Key、模型列表 |
| `../tokenworks-updates`（也支持 `../../tokenworks-updates` 或 `UPDATES_REPO`） | `git.ustc.edu.cn/wangfeng/tokenworks-updates` | `main` | 在线更新源（清单、appcast），服务器每分钟同步 |

表中的分支是集成与发布目标，日常直接在其上提交。目录关系与旧工作树说明见 [文档入口](docs/README.md)。`ai-bootstrap` 是服务端仓库，本机不一定有该检出。

两个仓库推送到**同一个 GitLab 项目** `wangfeng/tokenworks`（EduWork 的远端名为 `tokenworks`）。

- **日常修复与文档：直接提交到主线并推送**（发行版 `main`，核心 `eduwork-core-027`），不开分支。推送后自动运行 `check`，失败则补提交修复。两个仓库都改时先推核心，再推锁定它的发行版；`core.lock.json` 的 `commit` 必须已在远端存在。
- **只在两种情况开 MR**：外部同学贡献；需要先构建验收再决定是否合入的大改动。发行版 MR 目标为 `main`，核心 MR 目标为 `eduwork-core-027`；目标选错会出现几百个文件的无共同基线差异，只能改目标。合并时不要压缩提交，并勾选“删除源分支”。
- 发行版改动任何文件（包括文档）都要审计后再提交，否则 `check` 失败。`source-receipt.json` 自 2026-11-20 起不入库（入库时并行分支必然在它上面冲突），由流水线现场生成。

推送命令（由负责人执行）：

```bash
git -C EduWork push tokenworks eduwork-core-027
git -C TokenWorks push origin main
```

**EduWork 的 `origin` 是 GitHub 上的公版（ecnu/EduWork），永远不要推送到 origin。** 向公版提 PR 目前暂缓（原 `docs/upstream/UPSTREAM-GAPS.md` 已于 2026-12-15 删除，见 git 历史）。

## 2. 本仓布局

| 路径 | 内容 |
| --- | --- |
| `VERSION` | 当前正式版号（发版时更新） |
| `core.lock.json` | 锁定的 EduWork 提交与源码集合哈希 |
| `source-receipt.json` | 本仓全部文件的哈希回执，不入库；CI 现场生成后逐一核对 |
| `edition/distribution.json` | 发行清单：品牌、能力开关、内置技能、对上游插件的配置补丁（`patches`） |
| `edition/brand/` | 图标。由 `tools/build-app-icons.py` 生成，勿手改 PNG；`AppIcon.icon` 是 Icon Composer 文件（macOS 26 Liquid Glass），`layers/` 是它的图层源 |
| `edition/desktop/` | 随包配置、签名配置公钥、更新公钥，见其 README |
| `edition/publisher/` | 首次启动下载签名配置的引导文件 |
| `edition/plugins/tokenworks-bootstrap/` | 本校插件：取 bootstrap 配置注册模型服务、校园网状态、账户入口与登录页，见其 README |
| `edition/plugins/tokenworks-models/` | 学校模型详情、对话框摘要、本机上下文上限，见其 README |
| `edition/plugins/tokenworks-usage/` | 学校网关剩余用量与限额，在账户弹窗显示，见其 README |
| `edition/plugins/tokenworks-failure-report/` | 失败的一轮由用户确认后提交给学校排查（含会话内容，发到 ai-bootstrap /failure），见其 README |
| `edition/plugins/tokenworks-skins/` | 科大皮肤（科大蓝、眼镜湖青、樱花粉），在「设置 → 通用」选择，见其 README |
| `edition/plugins/tokenworks-guide/` | 随包使用教程，账户菜单「使用教程」在应用内打开，见其 README |
| `edition/plugins/dsh-mermaid/`、`nuozi-pet/` | 社区插件 Mermaid 渲染、糯籽桌宠插件；来源与许可见 docs/MERMAID.md、docs/NUOZI-PET.md |
| `edition/pet-skins/nuozi/` | 糯籽形象素材（**不适用 MIT**，改动须征得 @JP-Shi 同意） |
| `edition/skills/` | 内置技能（`tokenworks-help`、`grill-me`、`cad-drawings`） |
| `content/` | 签名配置的内容（学校登录参数等），由 `tools/sign-content.sh` 签名发布 |
| `ci/` | 构建、签名、公证、上传、发布脚本 |
| `tools/` | 回执刷新、图标生成、云盘直链、更新源写入 |
| `docs/` | CI/CD、服务端手册、第三方插件流程、上游差异、待办、发布说明 |

EduWork 中与本校相关、常改的位置：

| 路径 | 内容 |
| --- | --- |
| `scripts/assemble-pinned-dsh-source-product.mjs` | 产品装配：内置插件列表（bundles）、社区插件锁（`communityLocks`） |
| `scripts/prepare-pinned-dsh-product.mjs` | 应用发行清单的 `patches` 与品牌资源 |
| `third_party/dsh/candidate-v0.2.1-rc.5/` | DSH 锁定版本（0.2.108 起；0.2.104–0.2.107 用 `candidate-v0.2.1-rc.3/`，0.2.101–0.2.103 用 `candidate-v0.2.1-rc.2/`，旧目录仍在仓库中）；`source-probe/package-lock.json` 是插件依赖锁 |
| `third_party/<插件>/LOCK.json`、`NOTICE.md` | 已审核社区插件的锁与审核记录 |
| `dsh-electron/scripts/assemble-macos.ps1`、`assemble-windows.ps1` | 桌面外壳装配（图标、Info.plist、身份） |
| `dsh-desktop/internal/updater/` | Go 更新器（`update-trace.jsonl` 记录各阶段与增量包结果）；`internal/winsetup/` Windows 安装、快捷方式、卸载 |
| `dsh-electron/src/` | 桌面外壳：`product.mjs`（托盘、更新、GPU 兼容模式）、`silent-updates.mjs`（后台静默更新）、`hung-window.mjs`（页面无响应处理） |
| `packages/` | EduWork 自有插件源码（about、activity-insights、dsh-oidc 等） |

## 3. 日常改动流程

### 只改本仓

1. 先运行 `nvm use` 切到 `.nvmrc` 指定版本。用 `git status --short --branch` 与 `git worktree list` 确认工作树，检查 `VERSION` 与 `core.lock.json`；不要在旧工作树中混入新版本文档。修改；插件有测试就跑：`npm --prefix edition/plugins/tokenworks-bootstrap test`。
2. 暂存本次新增文件（回执工具拒绝未跟踪文件；已有修改要保留），刷新回执并审计：

   ```bash
   node tools/refresh-core-receipt.mjs . --edition tokenworks
   node ../EduWork/scripts/audit-eduwork-distribution.mjs --root . --edition tokenworks --verify-receipt
   ```

   审计输出 `"errors": []` 才算通过。审计按磁盘上的文件计算，Finder 产生的 `.DS_Store` 会导致「Source file set differs」，删除即可：`find . -name .DS_Store -not -path './.git/*' -delete`。
3. 提交。

### 改了 EduWork

1. 在 EduWork 修改、测试、提交（见 EduWork 的 `AGENTS.md`）。插件同时有 `src/` 和构建产物 `lib/` 时两处都要改。
2. 回到本仓更新锁：

   ```bash
   node tools/refresh-core-receipt.mjs ../EduWork --lock core.lock.json
   git -C ../EduWork add source-receipt.json
   git -C ../EduWork commit -m "source-receipt: refresh"
   ```

   该命令同时重写 EduWork 自己的 `source-receipt.json`，**必须在 EduWork 中提交**，否则打包第一步的核心审计会报「Source file set differs」。然后**手动**把 `core.lock.json` 的 `commit` 改为 EduWork 新的 HEAD（工具只更新哈希；忘改会导致 CI 检出的核心与锁不一致）。核对两边：

   ```bash
   node ../EduWork/scripts/audit-eduwork-distribution.mjs --root ../EduWork --verify-receipt
   ```
3. 按上一节刷新本仓回执、审计、提交。

### 常见改法

- **改上游插件默认配置**：在 `edition/distribution.json` 的 `patches` 加一条 `{"id": "<插件条目 id>", "config": {...}}`。注意是整条替换 `config`，要写全所有字段。例：会话标题 `session-title-llm` 把 `maxOutputTokens` 调到 2048（推理模型 64 不够）。
  - 升级 DSH 或合并上游 EduWork 时，对照新版 `dsh-base` 的 `cordis.patch.yml` 核对这些插件的默认字段：上游新增的字段会被我们整条替换冲掉，回退到插件内置默认。
  - 上游换用新的 DSH 候选目录（`third_party/dsh/candidate-v<版本>/`）时，我们在旧目录里加的依赖锁定**不会**跟过来，要手动搬到新目录并重新生成锁文件：`source-probe` 的社区插件（`@michengai/dsh-btw`、`dsh-rewind-plugin`、`@michengai/dsh-archive-manager`、`dsh-client-auto-continue`）与安全覆盖（fast-uri、zod、source-map-js）；`npm-runtime` 的 pnpm、libreoffice-kit 的 fflate 与安全覆盖（清单见 EduWork `docs/backports/DEPENDENCY-ADVISORIES.md`，逐项看上游是否已升级、能否退役）；`desktop-probe` 的 Electron。锁文件从上游原版出发用 `npm install --package-lock-only --ignore-scripts` 重新生成（`npm-runtime` 不要加 `--legacy-peer-deps`，会漏包），再更新 `LOCK.json` 里的 `packageLockSHA256`，并用 `npm ci --dry-run` 验证。我们对内核代码的界面与运行时补丁（`scripts/native-*.mjs`、`patch-*-runtime.mjs`）按代码锚点定位，内核升级后要逐个套到新运行时上检查（0.4.6 合并时模型说明与会话隔离两个补丁需要改写）。
  - 0.2.10 起核心采用上游 EduWork #115 的发行配置补丁合并（`scripts/distribution-config-patches.mjs`），修复了同一条补丁同时写 `config` 与 `disabled` 时 `disabled` 丢失的问题（上游 #91）；改补丁后仍要在产品 `composition.json` 中核对结果。
- **改模式（Agent 预设）**：`distribution.json` 的 `agentPresets` 声明词元工坊自己的模式（id 必须以 `tw-` 开头，设置页才会归进「词元工坊预设」组，卡片标签显示 USTC），每项写 `base` 指定复制哪个 DSH 内置模式，Host 启动时从锁定的 DSH 复制完整插件组合。在复制结果上还可以改（都可选）：`persona`（`prefix`/`suffix`，覆盖 base 的人设行）、`disablePlugins`（关掉 base 里的插件行 id，组内的行也可以，如 `tool-bash`、`tool-subagent`）、`plugins`（追加插件行 `{id, name, config}`，MCP 服务器就是一行 `@deepseek-ai/dsh-mcp-client`；包必须已随运行时或核心打包）、`skillDirs`（只在这个模式出现的技能目录，相对产品目录，不能含 `..`）。写错 id 或与 base 重复会让 Host 启动失败，改完先在开发包里启动一次。`agentPresetDefaults` 设新用户的默认模式和默认关闭的 DSH 模式（只能是 ptc、minimal、cordis）；数据目录里的 `.eduwork-agent-presets.json` 记下这台电脑首次运行时是否已有旧数据，有旧数据的老用户不受这两项影响。用户在设置里选的默认模式和打开的开关始终优先。模式 id 会写进会话记录，发布后不要改。
- **加技能**：`edition/skills/<名称>/SKILL.md`，并在 `distribution.json` 的 skills 中登记。
- **引入社区插件**：按 [docs/THIRD_PARTY_PLUGINS.md](docs/THIRD_PARTY_PLUGINS.md)。
- **改图标**：改 `tools/build-app-icons.py` 后运行（需 `pip install pillow numpy resvg-py`）。Liquid Glass 版在 Icon Composer 中编辑 `edition/brand/AppIcon.icon`。
- **模型列表与能力**：在服务器 ai-bootstrap 的 `CLIENT_MODELS_JSON` 中改，客户端不用发版。

### 测试

- 本仓插件：`npm --prefix edition/plugins/tokenworks-bootstrap test`。
- EduWork Go：`cd ../EduWork/dsh-desktop && go test ./...`。`TestGitHubElectronTransaction…`、`TestGoToElectron…` 在 Mac 上原本就失败，与改动无关；`*_windows_test.go` 只在 Windows CI 的 check 作业中运行，Mac 上可用 `GOOS=windows go vet ./internal/updater/` 确认能编译。
- EduWork 桌面外壳：`cd ../EduWork/dsh-electron && node --test tests/*.test.mjs`；`tests/*.electron.mjs` 用真实 Electron 运行。EduWork 根目录的 `tests/eduwork-source-reproducibility.test.mjs`、`tests/eduwork-web-launch.test.mjs` 在本机原本就有 5 项失败。
- 发布页：`node tools/check-release-docs.mjs`（check 作业第一步）。
- 界面和端到端行为（登录、对话、插件界面）必须打 dev 包在真实应用里验证，不能以单元测试或模拟结果代替。

## 4. 版本与发版

版本号：前两位跟随 DSH；第三位 = DSH 修订号 × 100 + 本校序号（DSH 0.2.0 → 0.2.1、0.2.2、0.2.3…；DSH 0.2.1 → 0.2.101 起）。内测版 `X.Y.Z-dev.<UTC 日期>.<序号>`：自 EduWork 0.4.5 起与正式版同一应用 ID 与数据目录，保留在线更新（用户可在设置中关闭）；同机安装会直接使用正式版的数据。内测包仍只在内部使用。

发版步骤（详见 [docs/CICD.md](../CICD.md)）：

1. 更新 `VERSION`，写 `docs/releases/<版本>.md`（与负责人确认内容；可提前写草稿，版本号高于 `VERSION` 时不生成到发布页），同时更新：
   - `README.md` 与 `README_EN.md`：版本徽章、下载与更新说明链接、本版新增一句、组件表与「发布基线」；
   - 发布页 `site/tokenworks/index.html`：「新版亮点」、默认版本号与更新说明链接；然后运行 `site/build.sh` 重新生成 `releases/` 与 `guide/`。

   CI 的 check 作业运行 `tools/check-release-docs.mjs` 核对以上内容与 `VERSION`（标签流水线另核对标签），不一致即失败。刷新回执、提交、推送；发布页由服务器定时从 `main` 同步（runbook §9.2）。
2. 负责人打标签并推送：`git tag v<版本> && git push origin v<版本>`。CI 构建 Windows 并上传科大云盘。
3. 负责人在自己的 Mac 上出 Mac 包，**必须带标签参数**，否则出的是内测版：

   ```bash
   nvm use                    # 读取本仓 .nvmrc；必须与核心锁定的 Node 版本一致
   ci/release-macos-local.sh arm64 v<版本>
   ```

   需要完整 Xcode（`/Applications/Xcode.app`，26 以上）编译 Liquid Glass 图标；首次使用要 `sudo /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild -license accept`。
4. `ci/release.sh <版本>`（已于 2026-12-15 删除，从标签 `v0.2.109` 取回）：生成云盘直链、创建发布页、写入更新源（Sparkle 与 Windows 清单签名用负责人钥匙串里的私钥）。
5. 签名配置（`content/`）有变化时：先提高 `content/plan.json` 的 revision，再由负责人用 `tools/sign-content.sh` 分别签开发与正式（`CONTENT_CHANNEL=stable`）两个通道，上传方式见 runbook §6。

发版前在 dev 包中验收本版改动，清单写进发布说明的草稿或 issue。

## 5. 服务端

服务器 `casuser@nginx`，服务都在 `~/nginx` 下由 docker compose 管理，详见 [docs/DEPLOY-RUNBOOK.md](docs/DEPLOY-RUNBOOK.md)：

- 只用 `docker compose up -d [--build] <服务>` 重建，**不要手写 `docker run`**；改 nginx 配置后 `docker exec nginx nginx -t && docker exec nginx nginx -s reload`。
- ai-bootstrap 必须保持 `ENVIRONMENT` 为 development（production 会拒绝固定网关 Key 模式）；调试日志默认关闭，线上不要设 `DEBUG_HTTP=true`。限流在 nginx 后面按真实客户端计数，需要 nginx 覆写 `X-Forwarded-For` 并设 `TRUST_FORWARDED_FOR=true`。
- 公告横幅（`CLIENT_BANNERS_JSON`）、按用户限流、开户统计脚本见 runbook §2.7。
- 校园网检测：`~/nginx/conf.d/tokenworks-campus.conf`（geo 地址段）与 `id.ustc.edu.cn.conf` 中的 `location = /claude/netcheck`，公开地址 `https://id.ustc.edu.cn/doc/claude/netcheck`。
- 签名配置源与更新源也由该 nginx 提供（runbook §6、§7）。

## 6. 安全规则（必须遵守）

- 不提交、不打印任何密钥或口令：Runner 令牌、OIDC client secret、API Key、网盘/WebDAV 口令、发布令牌。
- 学校真实 OIDC 客户端 ID 不进源码和安装包（审计只允许占位符），只经签名配置下发。
- 以下私钥只在负责人 Mac 的钥匙串或文件中，AI 助手不得读取、打印、移动，使用它们的命令由负责人执行：
  - 签名配置私钥（钥匙串 `tokenworks-content-signing-key`，2026-11-28 前是文件 `~/.tokenworks/content-signing.pem`）；
  - 更新签名私钥（钥匙串 `tokenworks-sparkle-key`，Mac 与 Windows 更新共用，丢失则已装客户端无法再更新）；
  - Developer ID 证书、公证配置 `tokenworks-notary`、Windows 代码签名证书口令。
- 发布令牌（钥匙串 `git.ustc.edu.cn-release`）只由负责人使用：打标签、创建/删除发布、推送。AI 助手可用只读令牌核对 CI 与发布页，不得打印令牌：

  ```bash
  security find-generic-password -a tokenworks -s git.ustc.edu.cn-ci-read -w | sed 's/^/PRIVATE-TOKEN: /' | curl --noproxy '*' -H @- https://git.ustc.edu.cn/api/v4/...
  ```

- 需要 sudo 的命令由负责人执行。
- 推送、打标签、发布、改服务器配置前先征得负责人同意；改服务器前先备份 `.env`。

## 7. 已知情况

- 当前正式版为 0.2.107（2026-11-02 发布，核心 `c314d1f`，EduWork 0.4.9，DSH 0.2.1-rc.3；登录地址 0.2.104 起已换到 `id.ustc.edu.cn/oidc`，2026-11-24 后可去掉服务端 `OIDC_ISSUER_ALIASES`）。0.2.108 合并公版 0.4.10 与 DSH 0.2.1-rc.5，之后重点对接 MCP、技能、插件和科研模式，进展见 [docs/BACKLOG.md](docs/BACKLOG.md)。完整能力清单见 [docs/FEATURES.md](docs/FEATURES.md)，未完成的真实场景复测仍以待办为准。
- 发正式更新前 tokenworks-updates 必须检出干净的 `main`；自定义构建根需同时传给 Mac 出包和 `ci/release.sh`，见 [CI/CD](../CICD.md)。

- 核心锁定 DSH 0.2.1-rc.5 候选版（0.2.108 起；0.2.104–0.2.107 为 rc.3），应用内标「公测版」。
- Windows 安装包自 0.2.8 起由中国科大代码签名；发布初期下载信誉不足，SmartScreen 与部分杀毒软件仍可能拦截（见待办）。
- Mac 只发 Apple 芯片包；Intel 包可用 x64 Node 经 Rosetta 构建，暂未发布。
- 社区插件 `/btw`（@michengai/dsh-btw）的划词提问依赖 DSH 对话区 DOM，升级 DSH 时要复查。

## 8. 命名与文案

一个产品，中文名为主，英文名只做对照。发布说明、README、网站、教程、推文和界面文字都照此写。

- **中文场景只写「词元工坊」**，不单独写 TokenWorks。设置分组、模式名、提示语同理（如「词元工坊预设」「标准模式（词元工坊）」）。
- **首次出现中英并列，中文在前**：「词元工坊（TokenWorks）」，或标识组合「词元工坊 · USTC TokenWorks」。之后只写词元工坊。
- **TokenWorks 只用于**：英文界面与英文材料；技术标识（安装包文件名、网址路径 `/tokenworks/`、仓库名、bundle id、`tw-*` 模式 id、安装目录）；与中文名并列的标识组合。引用文件名、路径时照原样写。
- **三个名字各有所指**：「词元计划」是学校对外宣传的整体品牌；「大模型公共服务平台」（网络信息中心）提供模型和额度；「词元工坊」是词元计划里的 AI 桌面应用。说模型、额度、Key 时写大模型公共服务平台，不写词元计划。需要一句话介绍时用：「词元工坊是中国科大词元计划推出的 AI 桌面应用，统一身份认证登录，使用学校大模型公共服务平台的模型和额度。」
- **USTC 只作归属标签**（卡片标签、「USTC TokenWorks」），不单独当名字用。
- 下载入口写「下载词元工坊」，不要只给 `TokenWorks-*.dmg/exe` 文件名。

## 新底座（`dev` 线）

- 正式版仍基于 EduWork 发布；`dev` 上基于 DeepSeek 官方桌面的新底座只做内部构建，未接入正式发布。两条线的文件都在本仓库，改动时先确认影响哪条线。
- 新底座的构建、待办和维护细则在 [docs/official-desktop/](docs/official-desktop/)。
- 学校代码签名证书只用于正式版本标签；内部测试包不签名、不向师生分发。`codesign:test:*` 只签不分发的小程序，用来检查签名环境。
- `edition/skills/`、使用教程和 `tokenworks-bootstrap` 随正式版打包，必须对正式版成立。新底座的差异说明放 `edition/desktop/official-skills/`；需要 react/jsdom 的测试放 `test/dom/`，只在新底座检查里运行。
- 关闭上报的清单在 `edition/desktop/distribution-policy.json`，必须覆盖 EduWork `dsh-host/distribution-policy.mjs` 的全部条目（CI 检查）。
