# 引入第三方 DSH 插件

随包插件分四类维护：整包跟上游、从 EduWork 挑着搬、本仓分叉、本校自研。每个插件属于哪一类、上游在哪，见 [upstream/PLUGIN-UPSTREAMS.md](upstream/PLUGIN-UPSTREAMS.md)。本文讲第一类（npm 原包锁定）的引入和升级流程，以及所有插件都要过的三项检查。

词元工坊只内置经过审核、锁定版本的社区插件。用户自己用 `dsh plugin add` 安装的插件不受本流程约束，「关于 → 插件来源」中归为「用户安装」。

首个按本流程引入的插件：`@michengai/dsh-btw` 0.1.15（EduWork `650cc81`）。0.2.106 起另有 `dsh-rewind-plugin`、`@michengai/dsh-archive-manager`、`dsh-client-auto-continue`（核心 `7ecffc14`；同批锁定的 `dsh-context` 在 dev 包试用后移除）。archive-manager 自带 npm 自动更新器，本应按第 1 步 fork；它有官方开关 `updater: false`，核实该开关同时挡住检查与安装后原样内置，开关写在核心 `config/distributions/generic.json`。

0.2.203 起另内置 ECNU EduWork 的本地记忆插件 `@eduwork/dsh-memory`（0.2.205 起为 0.2.2；npm 原样，带来源证明），审核与在官方桌面上的组合见 [edition/plugins/dsh-memory/NOTICE.md](../edition/plugins/dsh-memory/NOTICE.md)。

0.2.5 另内置基于 `pan17/dsh-wechat` 维护的修改版（0.2.12 起同步至上游 0.11.0，提交 `2185375`；0.2.103 起同步至 0.13.3，提交 `c522b36`；0.2.105 起同步至 0.14.0，提交 `312e983`），源码及许可记录位于核心 `packages/dsh-wechat`，用户操作见 [微信说明](WECHAT.md)。它作为随核心装配的源码插件维护，不走下文 npm 原包锁定路径；升级仍需审核、锁定核心并复测。

桌面宠物糯籽已按作者在上游 LICENSE 中给词元工坊的特别许可内置（经作者同意删除了报错反应与空闲彩蛋，其余原样），默认隐藏、在「设置 → 宠物」开启，见 [NUOZI-PET.md](NUOZI-PET.md)。该许可只授予词元工坊，不能概括为公开许可证已变更，也不适用于公版 EduWork。

## 1. 先判断要不要引入

- 功能是否已由 DSH 或 EduWork 内置；能用技能（`edition/skills/`）实现的，优先写技能（例：`/grill-me`）。
- 许可证必须允许再分发（Apache-2.0、MIT、BSD 等），并核对素材、图标、名称是否另有限制（例：dsh-codex-pet 的精灵图是 OpenAI 作品、名称含 Codex 商标，不能原样内置）。
- 有公开源码仓库和对应 tag；npm 包最好带 provenance。
- 以下任一情况不原样内置，改为 fork 到 EduWork `packages/` 后修改：
  - 自带更新器或会执行 `dsh plugin add`、`npm install` 等（绕过锁定）；
  - 下载远程代码、`eval`、访问与功能无关的网络地址；
  - 读取凭据、环境变量或与功能无关的文件。

## 2. 审核

在 DSH 当前基线版本（现为 0.2.1-rc.3）上审读 npm 包里实际发布的文件，而不是只看仓库：

- 运行时依赖：越少越好；peer 依赖必须由 DSH Runtime 提供，且版本范围兼容。
- 服务端：注册了哪些命令、工具、子代理、钩子；是否有网络、文件系统、子进程、环境变量访问；超时与取消。
- 客户端：`fetch`/WebSocket、`eval`/`Function`、`innerHTML`、浏览器存储、外部 URL。
- 是否依赖 DSH 内部 DOM 结构或未公开接口（DSH 升级时要复查）。
- 数据边界：是否会把内容写回主会话、发送到第三方。

审核结论写进 `edition/plugins/<插件>/NOTICE.md`（见第 3 步）。

### 2.1 每个插件都要过的三项检查

内置的每个插件都要过下面三项，包括第三方插件、EduWork 自研插件、本仓库 `edition/plugins/` 里的插件，以及已经内置的旧插件。引入或升级时做，结论写进 NOTICE.md 或插件 README：

1. **代码安全审计**：按上面第 2 节审读实际发布的文件。
2. **UI/UX 一致性**：对照下面的「界面规范」检查字体、字号、控件、颜色和交互。不一致的，能改的改；改不了的（上游 npm 包），用核心构建期补丁或本仓库插件替换页面，并记录原因。
3. **为本校部署做简化**：引入的插件大多是通用助手，词元工坊是校内私有部署，能写死的配置都替用户写好，只留师生必须自己填的东西。例：邮件助手预填 `mail.ustc.edu.cn` 的服务器和端口，邮箱取自统一身份认证，页面只让用户粘贴客户端专用密码，并附生成步骤（`tokenworks-mail-guard`）。

检查由其他模型按 [audits/PLUGIN-REVIEW-BRIEF.md](audits/PLUGIN-REVIEW-BRIEF.md) 执行，报告放在 `docs/audits/plugins/`；人工复核报告后再决定是否修改。

### 2.2 界面规范（2026-10-28 整理，以 DSH 自带设置页为准）

- **控件**：一律用 `@deepseek-ai/dsh-client-ui-primitives` 的 `Button`、`Input`、`Switch`、`Checkbox`、`SegmentedControl`、`Modal`、`Tooltip` 和图标，不自己画按钮、开关、输入框。edition 插件把它当外部模块引用（`import … from '@deepseek-ai/dsh-client-ui-primitives'`），不打包副本。
- **颜色**：只用 `--dsw-alias-*` 变量，例如 `label-primary`、`label-secondary`、`label-tertiary`、`border-l2`、`bg-layer-1`、`bg-layer-2`、`link`、`state-error-primary`、`brand-primary`。不写死颜色，深浅色都要检查。
- **设置行**：上下内边距 `16px`，底部 `.5px solid var(--dsw-alias-border-l2)`，最后一行不画线；标题 `14px/20px`，说明 `12px/18px` 用 `label-secondary`，控件靠右；需要整行输入的，控件放在说明下方。
- **页面**：设置页不再画大标题（左侧导航已有）；顶部可有一句 `12px` 说明。次要设置收进可展开的「高级选项」，默认收起。
- **状态与错误**：`12px`，状态用 `label-secondary` 加 `role="status"`，错误用 `state-error-primary` 加 `role="alert"`。
- **交互**：开关切换即保存；输入类设置用一个主按钮「保存」。勾选、展开不能让其他控件移位（预留状态文字的位置，或者不显示）。外链 `target="_blank" rel="noopener noreferrer"`。
- **文案**：中英双语，跟随界面语言；用师生熟悉的说法（如「客户端专用密码」），不出现内部字段名。

## 3. 锁定（本仓库）

0.2.201 起没有 EduWork 核心，社区插件直接放在本仓 `edition/plugins/<插件>/`（原来在核心的 `third_party/` 和 `scripts/assemble-pinned-dsh-source-product.mjs` 里，已不再使用）。

1. 把 npm 发布包的文件原样放进 `edition/plugins/<插件>/`，不改字节（`.gitattributes` 对这些目录关掉了空白检查）。学校的改动不改这些文件，放到构建期补丁里（见第 4 步）。
2. 新建 `LOCK.json`：`name`、`version`、`repository`、`commit`（对应 tag 的提交）、`license`、`tarballSHA256`、`npm.{tarball,integrity,shasum,provenance}`、`publicationStatus`、`baseline.{dshVersion,commit}`。
3. 新建 `NOTICE.md`：许可证、源码与锁定 tag、版权方、功能说明、审核记录（日期、DSH 版本、结论、升级时需复查的点）。
4. 在 `tools/upstream/SOURCES.json` 的 `communityPackages` 登记包名、版本、tarball、integrity 和每个文件的校验值；`node tools/upstream/check-sources.mjs .` 核对目录里的文件与登记一致。

## 4. 接入词元工坊（本仓库）

1. 在 `edition/distribution.json` 的 `plugins`（随包插件清单）里加一行：包名、源目录、需要时的 `config`，以及 `tests.group` 和 `upstream: "npm"`（见 [AGENTS.md](../AGENTS.md)「新增随包插件」）。默认配置也可以用同一文件的 `patches`（注意整条替换 `config`）。
2. 学校的改动写成构建期补丁，放在 `edition/plugins/<插件>/patches/`（见下面「构建期补丁」），在 `tools/build/vendored-patches.mjs` 的 `PATCH_SETS` 登记，打包脚本（`tools/build/build-campus.mjs`）照已有插件的写法调用。
3. 插件自带的测试按清单行的 `tests.group` 进检查；为它另写的测试（`tools/test/`、探针）登记到 `tools/checks.mjs`，否则流水线不会跑。
4. 提交前运行 `node tools/checks.mjs run repo`（含来源审计）。
5. 在发布说明中写明新增插件及其来源。

### 构建期补丁

入库的第三方发行文件一字不改；学校的改动写成补丁文件，打包时由 `tools/build/vendored-patches.mjs` 应用到复制出来的 `node_modules` 上，改了什么记进包里的 `runtime-patches.json`。

- 位置和顺序：`edition/plugins/<插件>/patches/NN-<补丁 id>.patch`，按文件名顺序应用。补丁打在插件安装的依赖上时（如 `@remotion/renderer`），放在装它的那个包的 `patches/` 里。
- 写法：标准 unified diff（`git diff` 的写法，`git apply` 能直接用），前面几行头：`Patch-Id`、`Package`、`Version`，以及每个文件的 `File`、`Before-SHA256`、`After-SHA256`；头后空一行写为什么改、什么时候可以退役。
- 压缩成一长行的包（diff 要带上整行，没法评审，如归档管理的 `lib/client.js`）改用 `NN-<id>.replace.json`：按顺序做字面替换，每个查找串当时必须恰好出现一次。
- 应用时包名和版本、每个文件改前改后的 SHA-256 都必须与补丁头一致，diff 的行号和上下文必须原样对上（不模糊匹配、不找偏移），任何一处对不上构建就失败，报出补丁和文件。
- 不改文件的检查（如回退插件的清理守卫 `tools/upstream/patch-rewind-cleanup-runtime.mjs`）留成 JS，在 `PATCH_SETS` 的 `check` 里挂上，应用前运行；JS 里不写哈希钉。
- 本地核对：`node tools/build/check-runtime-patch-inputs.mjs`（哈希与入库文件一致、补丁在临时副本上能干净应用）；`tools/test/vendored-patches.test.mjs` 还核对 `git apply` 与脚本的结果逐字节一致。补丁文件也要在 `tools/upstream/SOURCES.json` 的 `addedFiles` 登记。

上游升级后重做补丁（要用 git，只在开发机上做）：

1. 把新版本的发行文件放进插件目录，更新 LOCK.json 等登记（第 3 步）。
2. `node tools/build/vendored-patches.mjs workdir edition/plugins/<插件>/patches edition/plugins/<插件> <临时目录>`：把新版本复制进一个临时 git 仓库，提交一次原样文件，再逐个补丁 `git apply --3way` 并各提交一次（提交说明是补丁文件名）。补丁打在安装的依赖上时，第二个参数给依赖所在目录。
3. 某个补丁对不上时命令停下：在临时目录里解决冲突（替换清单要手改 `find`/`with`），`git add -A && git commit -m <补丁文件名>`，再用 `--from <下一个补丁文件名>` 接着跑。上游已经修好的改动，整个补丁删掉，提交里也不留。
4. `node tools/build/vendored-patches.mjs export <临时目录> edition/plugins/<插件>/patches`：按提交重新写出 diff、`Version` 和全部哈希，`Patch-Id` 和说明保留原文；说明里的版本和复查结论要自己改。
5. 看一遍补丁的 diff，跑 `node tools/build/check-runtime-patch-inputs.mjs` 和插件的测试。

新写一个补丁：先在 `patches/` 放一个只有 `Patch-Id: <id>` 和说明的文件，在 workdir 里做出改动并以它的文件名提交，再 export。

## 5. 测试

打 dev 包，在真实应用里验证：

- 功能正常，取消、超时、出错时有合理提示；
- 不泄露数据（例：`/btw` 的问答不进入主会话上下文）；
- 「关于 → 插件来源」中显示为「社区」；
- 老用户升级后插件自动出现（profile bundles 是产品与已保存配置的并集）。

## 6. 升级与移除

- 升级版本：重新审核差异（`npm diff --diff=<包>@旧 --diff=<包>@新`），替换插件目录里的文件，更新 LOCK.json、NOTICE.md 和 `SOURCES.json` 的登记，按下面「构建期补丁」重做补丁，重复第 4–5 步。
- 上游发布的稳定版不用等满两周（2026-12-13 起）：供应链检查时审读差异，安全审计和三项检查都没问题就升级。NOTICE.md 里写明发布日期和审计结论。预发布版（rc、alpha、beta）仍由负责人决定。
- DSH 基线升级：复查 NOTICE.md 中列出的复查点和 peer 兼容性。
- 发现问题需下线：从 `edition/distribution.json` 的 `plugins` 和 `SOURCES.json` 的 `communityPackages` 移除，删掉插件目录，从 [PLUGIN-UPSTREAMS.md](upstream/PLUGIN-UPSTREAMS.md) 的表格里去掉，发布新版本。

## 7. 用户自己安装的插件（0.2.204 起）

用户在插件页、命令行或让模型安装插件时，插件管理器（官方树 `packages/boot/plugin-manager/src/tokenworks-guard.ts`）会撤销两类安装：

- 产品已带的包：校园内置包（`@ustc/tokenworks-desktop` 的依赖）任何版本都不装；安装包自带的官方包，只有比自带版本新才装。npm 上几个实验插件的 `latest` 标签还指着 0.2.1-alpha，按名字装会拿到旧版，所以要拦。
- 补丁里按 id 改核心存储条目的：`storage`、`storage-json`、`storage-domain`、`session-persistence-jsonl`、`credentials`。`@eduwork/dsh-memory` 0.2.2 改了 `storage-domain`，侧栏因此变空。

已经装进去的同类包由桌面后台在启动时停用（`apps/desktop-host/src/shadowed-packages.ts`）。引入内置插件时，如果它的补丁确实要改这些条目，只能随产品内置（第 4 节），不能让用户自装。
