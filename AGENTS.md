# 开发指引（给接手的开发者与 AI 助手）

词元工坊（USTC TokenWorks）直接基于 DeepSeek Harness（DSH）官方桌面构建：锁定一个官方提交，加上本校补丁和本仓库里的校园插件。0.2.201 起是这条线；0.2.109 及更早版本基于 EduWork 核心，构建作业和脚本已移除，核心保留为标签 `eduwork-core-0.2.109`，历史流程见 [docs/ops/EDUWORK-BASE.md](docs/ops/EDUWORK-BASE.md)。

本文件说明仓库布局、日常改动流程、发版流程和必须遵守的安全规则。用户文档见 [README.md](README.md)；待办见 [docs/BACKLOG.md](docs/BACKLOG.md)；构建与发布细节见 [docs/official-desktop/CICD.md](docs/official-desktop/CICD.md)，工作方式见 [docs/official-desktop/MAINTAINING.md](docs/official-desktop/MAINTAINING.md)。

始终用中文与负责人沟通；文档默认中文，`README.md` 配 `README_EN.md`。

## 1. 仓库与分支

| 仓库 | 远端 | 分支 | 内容 |
| --- | --- | --- | --- |
| 本仓 | `git.ustc.edu.cn/wangfeng/tokenworks` | `dev` → `main` | 官方底座的锁与补丁、校园插件、品牌、CI、发布说明、下载站 |
| `ai-bootstrap` | `git.ustc.edu.cn/wangfeng/ai-bootstrap` | `main` | 服务端：登录后下发网关地址、Key、模型列表和默认模型 |
| `tokenworks-updates` | `git.ustc.edu.cn/wangfeng/tokenworks-updates` | `main` | 更新源与迁移清单，服务器每分钟同步 |

- **`dev` 是集成分支，`main` 是发版分支。** 改动开功能分支，提合并请求到 `dev`；验收后 `dev` 合并到 `main`，发版标签打在 `main` 上。
- `dev` 和 `main` 都只允许 Maintainer 推送和合并：`dev` 上的签名演练会用学校证书。`v*` 标签只有 Maintainer 能建。
- 合并请求自动触发的流水线默认只跑检查，不自动出包；需要安装包验证时，Developer 可直接在合并请求或自己分支的流水线里手动点 `build:official:windows` / `build:official:linux`（或在「运行流水线」里设 `BUILD_OFFICIAL_DESKTOP=1`），在非受保护开发 Runner 上打出未签名包并自动上传到项目包仓库，见 [CICD.md](docs/official-desktop/CICD.md)。
- 用户能感受到的改动要写发布说明：在 `docs/releases/unreleased/` **新增**一个 `<名字>.<类型>.md` 片段（一条说明一个文件，写法见该目录的 README），不要去改 `docs/releases/<版本>.md`。各合并请求各加各的文件，互不冲突；发版时由 `tools/release/release-notes.mjs build` 汇总。
- `source-receipt.json`（全仓库文件哈希的回执）不入库，流水线和打包脚本现场生成；本地跑审计前先生成一份，它被 `.gitignore` 忽略，不会进提交。
- 0.2.109 的 EduWork 核心保留为标签 `eduwork-core-0.2.109`（原 `eduwork-core-027` 分支，2026-11-22 起清理）。`tools/release/sign-content.sh` 仍借用其中的 `dsh-host/user-config.mjs` 校验机构配置，签名时从本仓库按 `core.lock.json` 的提交临时取出，不需要本机 `../EduWork` 检出（2026-11-28 起）。

## 2. 本仓布局

| 路径 | 内容 |
| --- | --- |
| `desktop.lock.json` | 锁定的官方提交、产品版本（`productVersion`）、Node 与 pnpm 版本及完整性 |
| `edition/desktop/deepseek.patch` | 对锁定官方源码的补丁。**不要当文本编辑**：在官方源码树上应用它、改源码、再重新生成 |
| `edition/desktop/` | 随包配置：关闭上报的清单（`distribution-policy.json`）、新底座的技能差异（`official-skills/`）、浏览器与媒体锁 |
| `edition/distribution.json` | 产品配置：模式、技能、形象；`plugins` 是随包插件清单（打包顺序、包名、源目录、配置、测试组、上游类别） |
| `edition/plugins/` | 校园插件，以及迁入后在本仓维护的插件（来源登记在 `tools/upstream/SOURCES.json`） |
| `edition/shared/` | tools、签名端和插件共用的代码：软件更新与签名配置的协议（`*-update-protocol.mjs`、`authenticode.mjs`），以及插件共用的工具（原子写等）。插件 `lib/` 里的同名文件只转一手，打包时由 `tools/build/shared-files.mjs` 换成这里的文件，规则见该目录的 README |
| `edition/plugins/tokenworks-guide/guide/` | 使用教程，应用内和下载站共用一份 |
| `edition/skills/`、`edition/pet-skins/` | 内置技能；糯籽形象素材（**不适用 MIT**，改动须征得 @JP-Shi 同意） |
| `edition/publisher/` | 应用内更新地址等发布配置 |
| `content/` | 签名配置的内容（学校登录参数等），由负责人签名发布 |
| `ci/` | 流水线脚本：测试构建、正式构建、签名、公证、上传、发布 |
| `tools/` | 根目录只放入口：构建（`Build-Desktop.ps1`、`Build-Desktop.sh`）、检查和测试清单（`checks.mjs`、`docs-only-change.mjs`）、检查链（`Check-Campus.ps1`）、本机开发（`Start-Desktop.ps1`、`Import-LegacyData.ps1`），以及两个旧路径转发脚本 |
| `tools/build/` | 构建与打包：校园包（`build-campus.mjs`）、随包插件清单（`plugin-registry.mjs`）、界面产物（`build-client-bundles.mjs`、`client-bundles/`）、官方补丁（`desktop-patch.mjs`）、构建期补丁（`vendored-patches.mjs`）、源码快照、身份、CUA 改名与 Mac 签名辅助等 |
| `tools/probes/` | 运行时探针（`probe-*`）与安装包冒烟（`smoke-*`、`check-cua-helpers.mjs`），由 `checks.mjs` 的 campus 组和打包脚本调用 |
| `tools/release/` | 发版：签名配置（`sign-content.*`）、更新源与固定入口（`desktop-update-source.mjs`、`update-map.mjs`、`update-downloads.mjs`）、下载核对、云盘直链、发布说明与发版文档核对、安装包发布者核对 |
| `tools/migration/` | 0.2.109 迁移：迁移清单的规则与签发、旧版数据导入；109 用户迁完后可整组移除 |
| `tools/site/` | 下载站生成：教程页、发布说明页、分享图（`make-og.py`），由 `site/build.sh` 调用 |
| `tools/upstream/`、`tools/test/` | 来源登记、审计与回执（`refresh-core-receipt.mjs`）；tools 的测试集中放在 `tools/test/` |
| `tools/upstream/SOURCES.json` | 每个维护中的包的来源、许可和本仓改动登记 |
| `site/tokenworks/` | 下载站。`site/build.sh` 从教程和发布说明生成 `guide/`、`releases/` |
| `docs/` | 发布说明、部署手册、官方底座构建说明、迁移手册、待办 |
| `VERSION`、`core.lock.json` | `VERSION` 与发布文档核对用；`core.lock.json` 只属于旧底座 |

## 3. 日常改动流程

1. `nvm use` 切到 `.nvmrc` 的版本。`git status --short --branch` 和 `git worktree list` 确认所在工作树，不动别人的工作树。
2. 修改。插件有测试就跑（`npm --prefix edition/plugins/<插件> test`）；需要官方运行时的测试和探针由检查链统一运行。
3. 新增文件要在 `tools/upstream/SOURCES.json` 登记（`addedFiles`，按 `path` 排序，新条目插到对应位置，不要追加在末尾），改了有上游来源的文件要写 `localChange`。
4. 提交前依次运行，全部通过才提交：

   ```bash
   git add -A
   node tools/checks.mjs run repo   # 与流水线的 check 作业同一份清单：回执与来源审计、发版文档、发布说明片段、tools 测试、自研插件单测
   git diff --cached --check
   ```

   清单只在 `tools/checks.mjs` 里维护（`node tools/checks.mjs list` 查看），新增测试时改那里，不要在 `.gitlab-ci.yml`、`Check-Campus.ps1` 或文档里另列。插件自己的单测由随包插件清单生成，见下文「新增随包插件」。审计按磁盘上的文件计算，Finder 产生的 `.DS_Store` 会让它失败，删掉即可。
5. 推送功能分支、合并到 `dev` 由负责人执行。

### 常见改法

- **改官方底座**：在官方检出里切到锁定提交，`git apply` 现有补丁，改源码，`git add -A && git diff --cached --abbrev=10 <锁定提交>` 重新生成补丁，覆盖 `edition/desktop/deepseek.patch`。`node tools/build/desktop-patch.mjs verify --upstream <官方检出>` 核对它能应用且是这个写法。合并 `dev` 时补丁报冲突，不要在 diff 文本上手工解：运行 `node tools/build/desktop-patch.mjs merge --upstream <官方检出>`，它在官方源码上做三方合并再重新生成补丁；只有两边改到源码同一处时才需要人来定。官方的类型检查会检查补丁里的测试文件。新增或改动补丁时，同步更新 [edition/desktop/PATCH-INVENTORY.md](edition/desktop/PATCH-INVENTORY.md)（归组、类别、去向、行数）。
- **升级官方底座**：改 `desktop.lock.json` 的提交和版本，把补丁挪到新提交上（`tools/build/desktop-patch.mjs`），逐项看补丁里的改动官方是否已经做了，做了的从补丁里删掉；构建期改第三方插件的补丁（`edition/plugins/<插件>/patches/`，按 [docs/THIRD_PARTY_PLUGINS.md](docs/THIRD_PARTY_PLUGINS.md)「构建期补丁」重做）按插件版本核对哈希，`node tools/build/check-runtime-patch-inputs.mjs` 本地核对。EduWork 的回补总表只属于 0.2.109 旧底座（标签 `eduwork-core-0.2.109`），新底座不再对照；随包插件的上游按 [docs/upstream/PLUGIN-UPSTREAMS.md](docs/upstream/PLUGIN-UPSTREAMS.md) 的分类查：整包跟上游的看有没有适配新底座的版本，挑着搬的看上游新提交，本仓分叉的只看安全修复。
- **新增随包插件**：只在 `edition/distribution.json` 的 `plugins` 里按打包顺序加一行，字段说明见 `tools/build/plugin-registry.mjs` 开头：
  - `id`、`name`（与插件 `package.json` 一致）、`source`、`config`。要从别处算出的配置写 `derivedConfig`，算法加在 `tools/build/plugin-registry.mjs` 的 `DERIVED_CONFIG`；
  - `tests.group`：`repo`、`campus` 自动进 `tools/checks.mjs` 的检查；`campus-step` 要在 `checks.mjs` 的 campus 组写一项；`package-build` 同时写 `isolatedBuild: true`；没有单测写 `none`；
  - `upstream`：`npm`、`cherry-pick`、`fork`、`first-party`，对应 [PLUGIN-UPSTREAMS.md](docs/upstream/PLUGIN-UPSTREAMS.md) 的四类。

  打包（`tools/build/build-campus.mjs`）、开发用配置（`tools/build/configure-desktop-dev.mjs`）和检查清单都从这一行读，不用另改。来源仍按第 3 步在 `SOURCES.json` 登记（自研的列进 `firstPartyPlugins`），并写进 PLUGIN-UPSTREAMS.md 对应分类。`tools/test/plugin-registry.test.mjs` 核对这些与清单一致，漏一处 `node tools/checks.mjs run repo` 就失败。
- **关掉官方的某个插件**：加进 `edition/desktop/distribution-policy.json`，并同步 `tools/test/distribution-policy.test.mjs`。官方新增的插件如果依赖已关掉的插件，会在「内置插件」页报“waiting for activation”，也要加进去。
- **改模式**：`edition/distribution.json` 的 `agentPresets`。模式 id 会写进会话记录，发布后不要改。
- **引入或升级社区插件**：按 [docs/THIRD_PARTY_PLUGINS.md](docs/THIRD_PARTY_PLUGINS.md)，先做安全审计、界面一致性和学校预配置三项检查。每个随包插件跟不跟上游、怎么跟，见 [docs/upstream/PLUGIN-UPSTREAMS.md](docs/upstream/PLUGIN-UPSTREAMS.md)。
- **上游新版本（供应链检查）**：DSH、Electron、Node、pnpm、随包插件和 npm 依赖的上游出了**稳定版**，不再等发布满两周（2026-12-13 负责人决定）。供应链检查时直接审读新旧版本的差异：
  - 插件按 [docs/THIRD_PARTY_PLUGINS.md](docs/THIRD_PARTY_PLUGINS.md) 做安全审计和三项检查，其他组件看更新说明、安全公告和实际改动；
  - 审计没问题就升级、合并，结论写进插件的 `NOTICE.md`、`docs/audits/plugins/` 或 [CICD.md](docs/official-desktop/CICD.md) 当天记录；
  - 预发布版（rc、alpha、beta、nightly）仍由负责人逐次决定；
  - 官方 pnpm 自带的 `minimumReleaseAge` 门槛照旧，需要提前用的包加进补丁里的 `minimumReleaseAgeExclude`，并写明原因。
- **模型列表、能力、默认模型**：在服务器 ai-bootstrap 的配置里改，客户端不用发版，也不要在客户端里改写服务端下发的内容。
- **改使用教程**：编辑 `edition/plugins/tokenworks-guide/guide/index.html`，再运行 `site/build.sh` 同步下载站。

### 构建与测试

- 本机构建（macOS arm64、Linux x64）：`bash tools/Build-Desktop.sh <官方检出目录> <版本>-test.<日期>.<序号>`；Windows：`tools/Build-Desktop.ps1`。不带 `TOKENWORKS_IDENTITY` 出的是开发身份，数据目录独立；`TOKENWORKS_IDENTITY=release` 出正式身份的未签名包，**不要在装着正式版的机器上直接运行它**，它会用真实的数据目录。
- 检查链 `tools/Check-Campus.ps1` 运行 `tools/checks.mjs` 的 campus 组（58 项，其中 21 个探针）。完整运行（含探针）在 Windows 测试构建、`check:campus` 和 Linux 的 `check:campus:linux` 上（12-16 起，在 xvfb 下）。Mac 上用 `tools/Build-Desktop.sh` 构建后，直接 `node tools/checks.mjs run campus` 即可（目录取自 `.local/desktop-build.json`，交给构建用的源码快照里的那份清单；改了代码要重新构建）。改了界面组件或插件注册位置后，尽早在 `dev` 上跑一次 Windows 测试构建。
- 界面和端到端行为（登录、对话、插件界面）必须在真实应用里验证，不能以单元测试或模拟结果代替。
- 内部测试包只给项目成员，不向师生分发。

## 4. 版本与发版

版本号：前两位跟随 DSH；第三位 = DSH 修订号 × 100 + 本校序号（DSH 0.2.2 → 0.2.201 起）。测试包和演练包是 `<版本>-test.<日期>.<流水线>.<作业>`。`VERSION` 是最近一个正式版，`desktop.lock.json` 的 `productVersion` 平时领先一版，给 `dev` 上的测试包用；打标签时两者都改成这个版本，`tools/release/check-release-docs.mjs` 在标签流水线上核对标签、`VERSION`、`productVersion` 三者一致。

1. 在 `dev` 上完成：
   - Windows 和 Linux 的测试构建（`BUILD_OFFICIAL_DESKTOP=1`；Mac 没有未签名测试包作业）、三个平台的签名演练（`BUILD_RELEASE_DESKTOP=1`，Mac 包由此出）、真机验收；
   - **插件上游检查**：按 [docs/upstream/PLUGIN-UPSTREAMS.md](docs/upstream/PLUGIN-UPSTREAMS.md)「发版前检查」逐类过一遍：整包跟的看有没有新稳定版，挑着搬的列出值得 cherry-pick 的提交，分叉的只看安全修复。
   - 要搬的交负责人决定，结果记在 [BACKLOG.md](docs/BACKLOG.md)「供应链」：这一版搬了什么、留到下一版的是什么。
2. 运行 `node tools/release/release-notes.mjs build --version <版本>`，把 `docs/releases/unreleased/` 下的片段汇总成 `docs/releases/<版本>.md`（片段随之删除），补上开头的概述和「升级方式」、调整条目顺序；更新 `VERSION` 和 `desktop.lock.json` 的 `productVersion`，同步 `README.md`、`README_EN.md`（徽章、链接、组件表）和 `site/tokenworks/index.html`，运行 `site/build.sh`。`tools/release/check-release-docs.mjs` 核对这些内容。
3. `dev` 合并到 `main`。负责人在 `main` 的最新提交上打标签并推送：`git tag v<版本> <提交> && git push origin v<版本>`。标签流水线在三个平台上做正式签名构建并上传云盘。
4. 负责人在自己的 Mac 上运行 `ci/release-desktop.sh <版本>`：核对云盘文件、建发布页、写应用内更新源（id.ustc.edu.cn 与 tokenworks.ustc.edu.cn 两份清单同时写，见 [UPDATES-SERVER.md](docs/ops/UPDATES-SERVER.md)「2026-11-30」）。固定下载入口用 `SWITCH_DOWNLOADS=1` 切换。
5. 换底座这类需要用户完整安装的版本，另按 [docs/ops/MIGRATION-201.md](docs/ops/MIGRATION-201.md) 签发迁移清单。

构建期间的注意事项（签名机不能连远程桌面、mini 要保持桌面登录等）见 [CICD.md 的演练记录](docs/official-desktop/CICD.md)。

## 5. 服务端

服务器 `casuser@nginx`，服务都在 `~/nginx` 下由 docker compose 管理，详见 [docs/DEPLOY-RUNBOOK.md](docs/DEPLOY-RUNBOOK.md)：

- 只用 `docker compose up -d [--build] <服务>` 重建，**不要手写 `docker run`**；改 nginx 配置后 `docker exec nginx nginx -t && docker exec nginx nginx -s reload`。
- ai-bootstrap 自 2026-11-29 起以 `ENVIRONMENT=production` 运行：`config/config.toml` 的 `ALLOW_FIXED_GATEWAY_KEY = false`，`.env` 不设 `GATEWAY_API_KEY`，词元工坊等 `LLM_KEY_CLIENTS` 里的客户端拿个人 Key。生产模式会在启动时拒绝固定 Key 和不合格的审计盐，不要为了绕过检查改回 development；调试日志默认关闭，线上不要设 `DEBUG_HTTP=true`。限流在 nginx 后面按真实客户端计数，需要 nginx 覆写 `X-Forwarded-For` 并设 `TRUST_FORWARDED_FOR=true`。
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

- 当前正式版为 0.3.3（2026-12-16 发布，DSH 官方桌面 0.3.0-rc.3，Electron 44.11.5）。运行时仍是候选版。
- 从 0.2.109 升级需要完整安装一次：旧会话自动导入，账号登录、邮箱专用密码和微信绑定不迁移。回退方式是重装 109，所以旧数据目录始终原样保留。
- Windows 安装包和程序文件由中国科大代码签名（YubiKey）；macOS 用 Developer ID 签名并公证，只发 Apple 芯片包；Linux 的 AppImage 没有代码签名。
- macOS 安装包里的应用文件名是 `USTC TokenWorks.app`（与旧版相同，拖入即替换），应用内显示「词元工坊」。
- Electron 受官方原生模块限制留在 44 系列：0.2.205 在补丁里升到 44.11.5，跨大版本要等官方。升级 Electron 时同时改 `desktop.lock.json` 的 `electron` 和 `electronSHA256`（三个平台的值取自 GitHub 发布页的 `SHASUMS256.txt`，不要取自镜像站）；没有对应版本的校验值时，官方的运行时准备步骤会直接报错，不下载。
- 包里仍有 `@eduwork/*` 名字的组件，源码已在本仓维护，不依赖 EduWork 检出；名字牵涉用户已保存的配置，暂不改。
- 流水线比旧底座慢（Windows 签名构建约 45 分钟），提速和清理旧底座的事项见 [docs/BACKLOG.md](docs/BACKLOG.md)。

## 8. 命名与文案

一个产品，中文名为主，英文名只做对照。发布说明、README、网站、教程、推文和界面文字都照此写。

- **中文场景只写「词元工坊」**，不单独写 TokenWorks。设置分组、模式名、提示语同理（如「词元工坊预设」「标准模式（词元工坊）」）。
- **首次出现中英并列，中文在前**：「词元工坊（TokenWorks）」，或标识组合「词元工坊 · USTC TokenWorks」。之后只写词元工坊。
- **TokenWorks 只用于**：英文界面与英文材料；技术标识（安装包文件名、网址路径 `/tokenworks/`、仓库名、bundle id、`tw-*` 模式 id、安装目录）；与中文名并列的标识组合。引用文件名、路径时照原样写。
- **三个名字各有所指**：「词元计划」是学校对外宣传的整体品牌；「大模型公共服务平台」（网络信息中心）提供模型和额度；「词元工坊」是词元计划里的 AI 桌面应用。说模型、额度、Key 时写大模型公共服务平台，不写词元计划。需要一句话介绍时用：「词元工坊是中国科大词元计划推出的 AI 桌面应用，统一身份认证登录，使用学校大模型公共服务平台的模型和额度。」
- **USTC 只作归属标签**（卡片标签、「USTC TokenWorks」），不单独当名字用。
- 下载入口写「下载词元工坊」，不要只给 `TokenWorks-*.dmg/exe` 文件名。
