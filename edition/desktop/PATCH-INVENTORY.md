# 官方底座补丁清单

`edition/desktop/deepseek.patch` 是词元工坊对锁定的 DeepSeek Harness 官方源码打的补丁。这份清单把补丁按功能分组，记下每组改了什么、何时为什么放进补丁、属于哪一类、以后的去向和规模，作为「补丁瘦身和上游化」的第一步。

- **统计时点**：`dev` 的 fa664a21 加上 #65 修复（2026-12-16），锁定官方提交 3c8592f5（0.3.0-rc.2）。2026-12-16 分支 `chore/dsh-0.3.0-rc3`（!317）把补丁搬到 181d6850（0.3.0-rc.3）：内容逐行不变，只有区块行号变化；配置档写坏时的安全模式启动（!322）和供应链检查（!323，P25 加 ws、MCP server/core 的安全覆盖和 upstream-skills 换 tar 8）随后并入。2026-12-17 分支 `fix/cua-permission-name` 把电脑操作助手的名称改为 TokenWorks Computer Use / 词元工坊电脑操作、应用包文件名为 `TokenWorks Computer Use.app`，并让 macOS 权限请求自动注册。2026-12-18 分支 `chore/bundle-visibility-1218` 加 P28（插件页隐藏集与连接器目录裁剪，负责人逐项决定）。2026-12-19 增加 P29（历史搜索后台索引）。2026-12-20 分支 `codex/fix-ungrouped-draft` 补齐 P20 未分组草稿的查看和丢弃操作。2026-12-21 分支 `fix/workspace-recovery` 更新 P18，保留原工作区并恢复旧版自动回退的会话。2026-12-27 分支 `fix/audit-recovery-boundaries` 更新 P08 的安全模式、受保护副本挪移失败与 `insert` 准入。补丁 20,078 行，改 341 个文件，其中新增 52 个。下表各组、合计与占比已按当前分支的补丁更新。rc.3 没有改到任何一组涉及的官方源码，没有可以删的项。2026-12-23 分支 `chore/dsh-0.3.0-rc4` 把补丁搬到 22a53e17f6（0.3.0-rc.4）：在官方源码上三方合并没有冲突，重新生成的补丁与原来逐字节只差 8 个 `index` 行（8 个 `package.json` 的 blob 哈希），行数、文件数和各组内容都不变；rc.4 相对 rc.3 同样没有可以删的项。2026-12-26 分支 `release/0.3.4-notes` 把补丁搬到 42235f1263（0.3.0-rc.5）：直接应用没有冲突，重新生成后同样只差 8 个 `index` 行；当时的补丁为 19,939 行、341 个文件，各组内容不变。2026-12-23 同一分支做供应链 A 级四项：随包 Python 的 pypdf 7.4.0 → 7.4.2（wheel 地址与 sha256 换新，取自 PyPI 公布值并已下载核对），`THIRD_PARTY_NOTICES.md` 的 pypdf 行同步；两份 model-visible 快照的 `pythonDistributions` 与 lock.json 的 `pythonPackages` 完整对齐（Pillow 12.3.0 → 13.0.0、pypdf 6.21.4 → 7.4.2，并补上 reportlab 5.1.0 与 charset-normalizer 3.5.2）。2026-12-27 分支 `feat/qoder-page` 增加 P30（模型选择器的提供方分组副标题与链接，供 Qoder 插件在模型列表里显示额度明细和「领取更多额度」链接）。
- **行数口径**：`git apply --numstat edition/desktop/deepseek.patch` 的新增行（`+`）。路径含 `/tests/`、`.spec.` 或冒烟脚本的算测试行；`README*`、`*.i18n.yaml` 等说明文档单列；其余算非测试行。改动一行在 numstat 里记一增一删，所以「新增」已含改动行，删除行另列。
- **服务器版**：以词元工坊 `v0.3.5`（`af7dfb74`）为基线，DSH `42235f1263`（0.3.0-rc.5）。上游 P31 用于启动页，原服务器门控移至 P32。合并后补丁共 21,484 行，涉及 349 个文件。
- **合计**（按文件路径统计，`tests/`、`test/` 和 `.spec.*` 归测试，`.md` 归文档）：非测试 +6,701 / −999 行，测试 +4,740 行，文档 +195 行。
- **核对官方**：2026-12-26 核对 42235f1263（0.3.0-rc.5）：相对 rc.4 有 7 个提交，除 450 个 `package.json` 的版本号外，只改了 `packages/shell/tool-pwsh`、`packages/client/ui-tool` 的终端卡片、它们的测试与说明，以及两处演示和快照数据。与补丁只在 8 个 `package.json` 上重叠，官方改 `version` 行，补丁没有可以删的项。以下是上一次的记录。各组的初判已在锁定提交上核对，最近一次是 2026-12-23 在 22a53e17f6（0.3.0-rc.4）上重新核对。rc.4 相对 rc.3 只有 4 个提交：版本号同步（`release(dsh): 0.3.0-rc.4`，460 个 `package.json` 的 `version` 行）、bash 工具的可选描述回移（`packages/shell/tool-bash` 的源码、README、测试）、`packages/client/ui-tool` 的终端卡片与测试，以及 `snapshots/session/bash-tool-turn/session.v4.jsonl`。这些改动与补丁涉及的 341 个文件只在 8 个 `package.json` 上重叠，官方改的是 `version` 行，补丁改的是 pnpm 版本钉、依赖和 `files` 字段，两边没有改到同一处，所以官方还没有自己修掉其中任何一项，这一版没有从补丁里删掉任何内容。官方 `master`（9e7a0955，2026-12-23 取回）相对 rc.4 已改动 2,691 个文件，其中 87 个是补丁涉及的文件；这一版没有逐项核对官方是否已经实现其中任何一项，下次换底座时要重新核对。
- **引入提交**：在补丁的提交历史里查每个文件第一次出现的提交（`git log --follow -- edition/desktop/deepseek.patch`，逐个提交看补丁里的文件列表）。507ba334（11-05）是从 EduWork 整体搬到官方桌面的那一次，当时带进来的改动在旧底座上就已存在。5b4f88c0（12-12，换 rc.1）和 7e63d393（12-14，换 rc.2）是换底座时的搬迁，官方改了路径的文件会显示成这两次引入，原始提交在表里另注。

上游模型选择器 P30 增加 541 行非测试代码和 108 行测试，计入「缺少扩展点」。下表为上游此前的分类基线，不含服务器 P32。

## 类别

| 类别 | 含义 | 非测试行 | 占比 | 测试行 |
| --- | --- | ---: | ---: | ---: |
| 通用缺陷修复 | 官方用户也会遇到的问题，修法不依赖学校环境 | 2,826 | 47.6% | 2,442 |
| 通用功能改进 | 不依赖学校环境的新功能（目前只有 P20 草稿保留） | 289 | 4.9% | 172 |
| 品牌与打包身份 | 应用 id、名称、协议、数据目录、签名、安装器、启动器 | 776 | 13.1% | 421 |
| 本校策略 | 只对词元工坊成立的规则：自装插件加载保护、校园错误上报、随包 Python 关库校验、电脑操作助手命名与权限注册、插件页隐藏集与连接器目录裁剪 | 913 | 15.4% | 860 |
| 缺少扩展点 | 本可做成插件或配置，但官方没有给插件的接口，只好改官方源码开口子 | 697 | 11.7% | 543 |
| 学校更新源 | 应用内更新改读学校签名的更新清单 | 179 | 3.0% | 112 |
| 依赖与锁文件 | 安全覆盖、pnpm 版本、随包 Python 锁、upstream-skills 换 tar 8 | 249 | 4.2% | 1 |

`main.ts`（P00）的 295 行已逐行分到各组，计入上表（见 P00）；P03 按行拆成 P03a、P03b；P02 里随包 Python 授权的 8 行计入本校策略。「通用」一半略多，但其中不少带中文提示或「词元工坊」文件夹名，上游化前要改成官方的多语言写法；各组的「去向」一栏写明。

## 分组

去向：**上游**＝整理后提给官方；**迁出**＝官方给出所写扩展点后改成插件或配置，补丁里只删不加；**留补丁**＝只对词元工坊成立，留在补丁里。行数为「非测试 +/−，测试 +，文档 +」。

| 组 | 内容 | 主要文件 | 引入 | 类别 | 去向 | 行数 |
| --- | --- | --- | --- | --- | --- | --- |
| P00 | 主进程接线 | `apps/desktop/src/main.ts` | 507ba334 起各次 | 按行分到各组 | 随各组拆分 | 295/41, 0, 0 |
| P01 | 品牌身份与打包脚本 | `src/edition.ts`、`scripts/tokenworks-identity.mjs`、`desktop-build-version.mjs`、`electron-builder-config.mjs`、`package-target.ts`、`desktop-package-environment.mjs`、`prepare-runtime.ts`、`prepare-dsh.ts`、`prepare-package-set.ts`、`tokenworks-runtime.ts`、`smoke-packaged-runtime.ts` | 507ba334、20eaeeb2（11-09）、957a7baf、6e1d282d（12-15） | 品牌 | 留补丁；长期可迁出 | 415/52, 183, 18 |
| P02 | 发布签名与公证 | `scripts/tokenworks-release.mjs`、`package-macos.ts`、`windows-sign.mjs`、`windows-signing-preflight.ts`、`sign-primary-runtime.ts`、`verify-macos-signature.mjs`、`verify-macos-signature.d.mts`、`macos-runtime.ts`、`python-entitlements.plist` | bfc44fdb、9a3ca70d、dc35a9ce（11-12）、009a3c47（11-15）、21b98773（11-16）、0.3.5 重试与逐文件错误日志 | 品牌（Python 授权 8 行为本校） | 留补丁；只公证一次与签名重试可上游 | 228/24, 213, 0 |
| P03a | Windows 安装器：身份与标题 | `installer/pages.nsh`、`installer/restart-*.h`、`scripts/restart-banner.nsh`（产品名一段） | 507ba334、b4b2c14e（11-14） | 品牌 | 留补丁 | 43/18, 0, 0 |
| P03b | Windows 安装器：通用修复 | `scripts/installer.nsh`、`installer-directories.nsh`、`scripts/restart-banner.nsh`（关状态窗一段）、`installer/locales/*.json` | a5906d5e（11-13）、eebceea5（11-14）、dc1c4bab（11-17） | 通用 | 上游 | 68/1, 12, 0 |
| P04 | 命令行启动器与 Linux 菜单项 | `cli/dsh-linux`、`cli/dsh-tokenworks.cmd`、`scripts/prepare-cli.ts`、`src/linux-desktop-entry.ts` | 507ba334、518fef93（11-09）、779db7bc（11-21） | 品牌 | 留补丁 | 80/3, 82, 0 |
| P05 | 新会话标语改为校训 | `ui-conversation/src/client/locales.ts` | 3184fcdf（11-15） | 品牌 | 迁出（文案覆盖） | 2/1, 3, 0 |
| P06 | 学校更新源 | `src/update-coordinator.ts`、`updates/electron-updater/http-executor.ts`、`scripts/macos-app-update-config.mjs` | 507ba334、7810ba72（11-15）、b1cda02e（11-26） | 更新源 | 迁出（更新源配置） | 147/5, 112, 0 |
| P07 | 更新流程修复 | `updates/electron-updater/stage-mac.ts`、`desktop-host/src/update-tasks.ts`、`src/update-journal.ts`、`DesktopUpdateIndicator.*` | 13308677、1620b177（11-14）、5575fcec（11-15）、f56c1fac（11-22）、3d601d4b（12-05）、7b1d7cf9（12-15） | 通用 | 上游 | 146/9, 165, 0 |
| P08 | 自装插件加载保护 | `plugin-manager/src/tokenworks-guard.ts`、`plugin-manager/src/index.ts`、`desktop-host/src/shadowed-packages.ts`、`paused-plugins.ts`、`desktop-host/src/index.ts`、`app-boot/src/profile.ts`、`profile-context.ts`（安全模式）、`src/locale.ts` | 2886c3b5（11-08）、0d0cb786、4b78f6c1、72c56c6e（11-15）、bc4be155（11-20）、e8e736ea（12-12）、519e8445、15177fb4（12-14）、#65、fix/profile-patch-recovery（12-16）、fix/audit-recovery-boundaries（12-27） | 本校 | 留补丁；部分可迁出 | 686/17, 655, 0 |
| P09 | cordis 监听器隔离 | `vendor/cordis/src/events.ts`、`vendor/README.md` | 097051a8、3926e42a（11-20） | 扩展点 | 上游（作为通用机制） | 137/0, 220, 1 |
| P10 | 插件故障的报错可读性 | `core/system-prompt/src/index.ts`、`src/startup-error.ts`、`src/fatal-recovery.ts` | bc4be155（11-20）、c80eb2e0（12-13）、fix/profile-patch-recovery（12-16） | 通用 | 上游 | 150/13, 305, 0 |
| P11 | 插件安装地址规范化 | `plugin-manager/src/install-spec.ts` | 8c75b09c（11-19）、210fa983 | 通用 | 上游 | 41/0, 30, 0 |
| P12 | 桌面外壳的校园入口 | `src/campus-companion.ts`、`src/ipc.ts`、`src/preload-app.ts`、`src/tray.ts`、`src/project-manager.ts` | 507ba334 | 扩展点 | 迁出 | 123/8, 63, 0 |
| P13 | 校园错误上报记录 | `src/campus-diagnostics.ts` | 7c43075f（11-12）、2886c3b5 | 本校 | 留补丁；可迁出 | 76/0, 166, 0 |
| P14 | Host 日志与服务健康诊断 | `src/host-log.ts`、`desktop-host/src/service-health.ts`、`src/campus-session-end.ts`、`src/host-process.ts`、`ui-workspace` 的创建失败提示和列表重试 | 507ba334、b7979f8f、06fb8f19（11-12）、0d37dad9、1f74f3bd（11-15）、25aa8153（11-20）、530cd221（12-14） | 通用 | 上游 | 546/27, 426, 0 |
| P15 | 平台兼容 | `src/campus-gpu.ts`、`src/campus-linux-theme.ts`、`src/node-environment.ts`、`src/campus-credentials.ts` | 6a578db8（11-12）、b78c143c（11-16）、0bab5914（11-26）、a21fbb7f（12-10）、caba4329（12-14） | 通用 | 上游 | 365/1, 284, 0 |
| P16 | ASAR 与会话存储健壮性 | `office-kit/src/locate.ts`、`patches/@deepseek-ai__libreoffice-kit@0.2.5.patch`、`scripts/runtime-patch-policy.ts`、`client/modules/src/index.ts`、`session-persistence-jsonl/src/index.ts` | 4206546c（11-12）、abfe4d0f、3712b418（11-20）、1d008fd7（11-29） | 通用 | 上游 | 92/15, 37, 0 |
| P17 | Windows 沙箱受保护文件夹 | `sandbox-windows-acl/src/known-folders.ts`、`sandbox-local/src/index.ts`、`sandbox/src/index.ts`、`src/campus-workspace-folder.ts`、`src/directory-picker.ts` | f754f995（12-11）、e8e736ea、caba4329 | 通用 | 上游 | 394/7, 283, 0 |
| P18 | 保留原工作区并识别旧版回退 | `session/working-directory`、`context/working-directory-context/tests/loader-composition.spec.ts` | 497f7ec9、210fa983、cb37b9c6，12-21 改为恢复历史会话 | 通用 | 上游提示，保留本校历史兼容 | 54/14, 104, 4 |
| P19 | 权限切换与终端围栏 | `interaction/permission-presets/src/*`、`terminal/terminal/src/*`、`shell/tool-{bash,pwsh}-persistent`、`ui-permission-presets`、`docs/subsystems/{terminal,permission-presets}*`、`scripts/gen-cordis-catalog.ts` | 197139a0、2be38a91（11-27）、f75f8452（11-28） | 通用 | 上游（安全） | 407/45, 580, 122 |
| P20 | 会话列表：子代理会话与草稿 | `workspace/workspace/src/index.ts`、`ui-workspace` 的 `tree.ts`/`Rows.*`/`index.ts`、`ui-conversation` 的草稿存储与输入、`ui-workspace` 的 `navigation.ts` | 51b149f0、2269e475（12-04）、`codex/fix-ungrouped-draft`（12-20） | 通用（289 行为功能改进） | 功能建议；子代理过滤上游 | 290/49, 172, 0 |
| P21 | 发行版界面服务 | `ui-settings-general`、`ui-agent-preset`、`agent-preset-registry`、`ui-entry-customization`、`ui-plugin-manager`、`ui-sidebar`、`ui-primitives` | 507ba334、6a918189、da1762cf（11-10）、684c1a84、6dd84dab、70fa65e6、e912ba7a（11-11）、840a8880（11-17） | 扩展点 | 上游（扩展点）后迁出 | 215/57, 199, 10 |
| P22 | 网关会话密钥只放内存 | `host/authentication-token/src/*` | a6fffac1（11-29，原在 `client/connection/src/browser-auth.ts`，12-12 随 rc.1 搬到现路径） | 通用 | 上游（安全） | 37/3, 54, 4 |
| P23 | 给随包插件的 API | `core/agent-loop/src/index.ts`、`docs/subsystems/core*`、`docs/architecture*`、`cordis-host-runner/src/api-catalog.ts` | 507ba334 | 扩展点 | 上游 | 48/6, 42, 36 |
| P24 | 技能变更事件开放给客户端 | `api/remotes/src/remote-events.ts`、`ui-skill/src/client/index.ts` 及两包的依赖、tsconfig | 507ba334 | 扩展点 | 上游 | 29/9, 19, 12 |
| P25 | 依赖与锁文件 | `pnpm-lock.yaml`、`pnpm-workspace.yaml`、`package.json`、`native/system/package.json`、`apps/desktop/package.json`、`scripts/primary-runtime/lock.json`、`THIRD_PARTY_NOTICES.md`、`scripts/snapshots/python-sdk-single-exe/*`、`connector/upstream-skills/src/archive.ts` | 507ba334、ee9d8814（11-12）、816bee2f（12-11）、f8be1749（12-14）、!323（12-16） | 依赖 | 留补丁；随官方升级删 | 249/207, 1, 2 |
| P26 | 异常中断后保留未完成的任务清单 | `packages/todo/tool-todo/src/index.ts`、`tests/projection.spec.ts`、`README*`；包名同时登记在 `tokenworks-guard.ts` 和 `desktop-host/src/shadowed-packages.ts` 两份名单（后者 12-16 补上） | #65（12-16） | 通用 | 上游 | 19/16, 58, 12 |
| P27 | 电脑操作（CUA）助手的名称与权限注册 | `computer-use/cua-macos`（Permissions.swift、build_app.py、native-build.ts、permission-guide.ts、SharedHelperRuntime.swift）、`computer-use/app-cast`（Protocol.swift、locales.ts）、`scripts/cua-helper/payload.ts` 及相关测试 | fix/cua-permission-name（12-17） | 本校 | 留补丁；权限注册可上游 | 52/22, 39, 0 |
| P28 | 插件页可见性：隐藏集加 10 个功能包；连接器目录裁为腾讯会议/Notion/腾讯文档；会话搜索卡片改为默认列出 | `util/official-bundles/src/plugin-manager.ts`（HIDDEN_BUNDLES）、`bundles.ts`（CONNECTOR_BUNDLES）、`catalog.generated.ts`（同步裁 4 条；生成器读 CONNECTOR_BUNDLES，手工裁与生成输出等价，未跑生成器因需全量安装）、`experimental/client-ui-connectors/src/client/connectors.ts`（CONNECTORS 硬编码名单同步裁为 3 个——连接器标签读这份名单而非 CONNECTOR_BUNDLES，12-18 真机验收发现只裁 official-bundles 时标签仍显 7 个）、`experimental/session-search/package.json`（listedByDefault false→true，按负责人「保留卡片」决定默认列出，默认关可自开）、`boot/plugin-manager/src/tokenworks-guard.ts` 与 `apps/desktop-host/src/shadowed-packages.ts`（PATCHED_OFFICIAL_PACKAGES/NAMES 同步登记上述两包） | chore/bundle-visibility-1218（12-18）；fix/visibility-exechost-1218（12-18 补裁连接器名单与会话搜索列出） | 本校 | 留补丁；隐藏集长期可迁出为学校配置 | 21/41, 0, 0 |
| P29 | 历史搜索的 SQLite 后台工作线程、可取消分批写入与坏记录隔离 | `session-query/session-query-sqlite`、`scripts/check-workspace-constraints.ts` 和两处已打补丁官方包名单 | feat/desktop-workflow（12-19） | 通用 | 上游 | 438/162, 104, 0 |
| P30 | 模型选择器的提供方分组副标题、胶囊筛选、折叠头与常用置顶 | `packages/llm/llm/src/types.ts`、`index.ts`、`packages/api/settings-controller/src/types.ts`、`models.ts`、`packages/client/ui-primitives/src/client/MenuGroup.tsx`、`packages/client/ui-model-selection/src/client/ModelSelect.tsx`、`ModelSelect.module.css`、`locales.ts`、`tests/model-select.client.spec.tsx`、`packages/boot/plugin-manager/src/tokenworks-guard.ts`、`apps/desktop-host/src/shadowed-packages.ts` | feat/qoder-page（12-27）；feat/model-picker-ui（12-30 增强交互） | 缺少扩展点 | 留补丁；官方给出模型选择器扩展点后可删 | 629/57, 108, 0 |
| P31 | 应用启动过渡页替换为词元工坊五块 T 形 Logo 动效与「Token is on the way」文案 | `packages/client/web/src/boot-page.ts`、`boot-page.module.css`、`tests/boot-page.client.spec.ts`、`packages/boot/plugin-manager/src/tokenworks-guard.ts`、`apps/desktop-host/src/shadowed-packages.ts` | feat/tokenworks-boot-splash（12-30） | 本校 | 留补丁；官方给出启动页品牌扩展点后可删 | 146/37, 9, 0 |
| P32 | 无头 Runtime 的 profile 名门控 | `packages/bundle/web-app/cordis.patch.yml`、`packages/boot/plugin-manager/src/tokenworks-guard.ts`、`apps/desktop-host/src/shadowed-packages.ts` | 服务器版（12-18） | 本校 | 官方支持配置 profile 名单后迁出 | 7/4, 0, 0 |

## 各组说明

### P00 主进程接线

`main.ts` 一个文件 +295/−41，是补丁里最大的单个官方文件，几乎每组都在这里接线，且都用 `desktopEdition.schoolLogin` 判断，官方构建不受影响。新增的 295 行已逐行归组（import 行归到它引入的模块所在的组，空行和注释归到所在的代码块）：

| 组 | 行数 | 内容 |
| --- | ---: | --- |
| P12 | 57 | 桌宠加载与关闭、`eduwork-pet` 协议、Linux 托盘、页面请求重启、Windows 对话存 PDF |
| P13 | 53 | 校园诊断记录：启动各阶段、GPU 进程退出、页面无响应、内存采样、更新阶段日志 |
| P01 | 49 | `app.setName`、数据目录与 `DSH_HOME`、协议名、窗口标题、关于框、跳过官方欢迎页、语言 |
| P15 | 36 | 无 GPU 主机关硬件加速、Linux 深色主题、断电后的凭据文件 |
| P06 | 32 | 读学校签名更新清单、频道锁定为打包身份、隐藏官方频道选择和「检查更新」 |
| P08 | 26 | 安全模式开关和菜单、启动失败对话框的安全模式入口、发行版策略文件路径 |
| P14 | 20 | Host 输出写日志、Windows 关机时的 Host 退出不报崩溃 |
| P17 | 10 | Windows 选工作区时避开受保护文件夹 |
| P04 | 9 | AppImage 菜单项 |
| P07 | 3 | macOS 停 Host 前先让 Squirrel 准备更新 |

上面的类别合计已按这张表把 `main.ts` 的行分进各类。

去向：各组上游化或迁出后，这里相应的几行随之删掉。官方若给桌面主进程开「发行版钩子」（见 P12），剩下的品牌接线可以收进一个文件。

### P01–P05 品牌与打包身份

- **P01** 打包时按 `TOKENWORKS_DESKTOP=1` 换应用 id、名称、协议（`tokenworks://`）、数据目录、产品版本号（0.3.x 而不是 DSH 版本）、Windows 版本信息；构建时调用本仓 `tools/build/build-campus.mjs` 把校园包装进运行时；Electron 下载按 `desktop.lock.json` 校验 SHA-256；Linux 打包放行（官方 Linux 只给未签名开发包）；Mac 包装入「自动电脑操作」辅助应用并签名（6e1d282d）。迁出条件：官方打包脚本接受一份「发行版身份」配置（名称、id、协议、数据目录、额外运行时包、版本号来源）。
- **P02** 学校的签名与公证流程：发布环境白名单、Windows 用 YubiKey 签名脚本、macOS 用钥匙串身份签名且只公证一次再装订、随包 Python 的 `disable-library-validation` 授权（让 pip 装的轮子在 macOS 上能加载），以及运行库 `codesign` 有限次数退避重试（默认 5 次、3s 线性退避，对齐 `sign-campus-macos.mjs`）与 `AggregateError` 抛出前逐文件报错日志。其中「只公证一次」（009a3c47）和运行库签名重试/错误日志对官方 macOS 包同样适用。Python 授权（`python-entitlements.plist` 3 行和 `macos-runtime.ts` 里 5 行）已核对：官方运行时签名器给随包 Python 加 Hardened Runtime 而不给授权，任何人从随包 Python 建 venv 再 pip 装原生轮子都会因「different Team IDs」加载失败；但关掉库校验是安全上的取舍，触发它的是本校的 cad-drawings 技能，所以这几行算本校策略，留补丁，不建议上游。
- **P03a** 安装器的身份部分：静默更新后带着 `DSH_HOME` 和用户数据目录重新启动、状态窗口标题用产品名。b4b2c14e 原本还让状态窗口不再占住安装目录，官方锁定提交的 `restart-status.h` 已经改为从系统目录启动（`GetSystemDirectoryW`），所以那部分已不在补丁里，只剩标题。
- **P03b** 安装器的通用修复，已在锁定提交上核对，官方仍是原来的行为：
  - 官方静默更新失败时 `SetErrorLevel 2` 后直接退出，用户只看到应用关了、旧版本还在；补丁在更新失败时先关状态窗，再说明原因（eebceea5，八种语言各一行文案）；
  - 官方改名重试 10 次约 11 秒，安全软件扫描新文件时不够；补丁改为约 70 秒，并可用 `DSH_DIRECTORY_ATTEMPTS` 调（a5906d5e）；
  - 按用户安装的程序目录在部分机器上（干净的 Windows 11 25H2）没有继承 AppContainer 的读取权限，GPU 进程起不来，每次启动都崩；补丁安装时补授读取和执行（dc1c4bab）。官方 `installer.nsh` 里没有这一项。
  这三项没有用官方包实际复现，但官方源码里对应的位置与补丁前相同，判断为官方同样会遇到。
- **P04** 自带的 `dsh` 命令指向学校应用（官方的启动器写死 `DeepSeek Harness` 可执行文件名）；AppImage 每次启动写 `~/.local/share/applications` 菜单项。迁出条件同 P01：启动器的可执行文件名从身份配置读取。
- **P05** 新会话标语「探索未至之境」改为校训。官方若允许插件覆盖 `ui-conversation` 的文案键，就可以迁到 `tokenworks-desktop` 插件。

### P06 学校更新源

应用内更新三个平台都改读学校 Ed25519 签名的更新清单（`@ustc/tokenworks-desktop` 里的 `software-update-source.json`），下载限定在清单声明的源。生产元数据允许最多 5 次不携带凭据的 HTTPS 重定向；qualification feed 禁止跨源重定向。没有学校更新源的开发包不显示「检查更新」。原因是 electron-updater 的 yml 没有签名，Squirrel.Mac 只验代码签名，旧的已公证包也能被标成新版本（b1cda02e 的审计结论）。迁出条件：官方更新协调器接受一个「更新源提供者」（清单地址、验签公钥、下载前后校验钩子），频道选择可由发行版锁定。

### P07 更新流程修复（通用）

- macOS：确认安装后先让 Squirrel.Mac 准备新版本，再停 Host（13308677）。否则大应用的窗口要在没有 Host 的状态下等几分钟。
- 更新前等待已接入请求最多 8 秒，超时后列出还开着的请求再继续（f56c1fac、3d601d4b）。原来插件的事件订阅这类长连接会让每次更新都报「task inspection timed out」。
- 更新失败原因按固定代码记录（错误名、HTTP 状态、流程失败类型），不记原文（1620b177、7b1d7cf9）。其中 `SCHOOL_*` 一类只对 P06 有意义，上游时去掉。
- 侧栏更新按钮在窄侧栏里缩短而不是溢出（5575fcec）。

### P08 自装插件加载保护（本校策略）

0.2.201–0.2.203 的现场故障促成：用户自装的旧实验包、随包插件的副本、改写核心存储的补丁（`@eduwork/dsh-memory` 0.2.2）让会话列表变空或新建会话失败。补丁做了五件事：

1. 安装前拒绝随包已有的包、打了补丁的官方包，以及覆盖或通过 `insert` 插入核心存储条目的补丁（`tokenworks-guard.ts`）；
2. Host 启动时把 profile 里顶替随包版本的副本移出依赖和 bundles（`shadowed-packages.ts`）；受保护官方包在 `mkdir` 或 `rename` 阶段挪移失败会阻止正常 Host 启动，非关键旧副本的失败策略不变；
3. DSH 换版本线后，暂停没声明 DSH 版本要求的自装插件（`paused-plugins.ts`）；
4. 安全模式：只加载安装目录能解析到的 bundle，不读取也不应用 profile 与数据目录根下的用户 `cordis.patch.yml`，无论它语法是否有效，文件都不改；发行版 bundle 和命令行 overlay 仍应用。菜单和启动失败对话框（默认按钮）都有「安全模式重启」，配置档解析失败时对话框写明文件和行号（`app-boot/src/profile.ts`、`profile-context.ts`、`src/fatal-recovery.ts`、`locale.ts`）；
5. 发行版可以关掉「添加插件」（`pluginAuthoringPolicy` 服务的 Host 端，与 P21 配套）。

其中 2、3 在 Host 加载 profile 之前运行，插件做不到。

哪些是通用问题，已在锁定提交上核对：

- **兼容检查放过没声明要求的插件**：官方 `app-boot/src/plugin-compatibility.ts` 在既没有 `engines.dsh` 也没有 `peerDependencies` 时直接判为兼容，所以旧版本线写的插件在新底座上照样加载。这是官方的缺口，3 针对的就是它；
- **profile 里的旧副本顶替安装目录自带的新版本**：官方按 profile 的 `node_modules` 优先解析，自带包的旧副本（例如 npm `latest` 仍指向 0.2.1-alpha 的实验包）会顶替新版本。这也是官方的问题，2 中「比自带版本旧就移出」的部分针对它；
- **安全模式**（4）是通用功能，官方用户同样需要；
- **只对词元工坊成立的**：随包的 `@ustc/*`、`@eduwork/*` 名单，「打了补丁的官方包任何版本都不许顶替」，核心存储条目不可覆盖的名单，以及 5。

去向：通用的三项可以作为问题和功能建议提给官方；其余留补丁。另外，官方 `desktop-host/src/index.ts` 已经有一个空的 `patchFiles: []`，补丁只是让它读 `TOKENWORKS_DISTRIBUTION_POLICY`；官方若开放这个入口（例如读一个环境变量），这一处就能迁出。

### P09 cordis 监听器隔离（缺少扩展点）

在 vendored cordis 的事件总线上加 `ListenerContainment`：自装插件的监听器抛错或超时（30 秒）不再让与它无关的操作失败，由 `workbench-native` 插件安装具体规则（停用并提示）。起因是旧插件在 `agent/created` 里调用已删掉的方法，让新建会话失败（097051a8、3926e42a、a3a12c2c）。机制是通用的，规则留在插件里；可以作为 cordis 的扩展点提给官方，官方接受后补丁只剩 0 行。官方自己在 vendored cordis 上已维护 18 项补丁（`vendor/README.md` 的 P1–P18，含 `cordis/src/fiber.ts` 的生命周期加固），本补丁按同样格式记为 P19，所以「在 vendor 层改 cordis」符合官方的做法，不必等 cordis 上游。

### P10 插件故障的报错可读性（通用）

- 提示词段组装结果先检查，坏段报出是哪一段，而不是只报「carries non-JSON-serializable data」（c80eb2e0）；
- 启动失败对话框保留错误的前两行，并先列出因不兼容被停用的插件（bc4be155）。

### P11 插件安装地址（通用）

GitLab 等非 GitHub 代码托管站的仓库页面地址（含 `/-/tree/<分支>`）转成 `git+https://…git#分支`。原来 pnpm 会把它当成压缩包下载，解压 HTML 失败。规范化结果总是 https（210fa983 的审计修正）。

### P12 桌面外壳的校园入口（缺少扩展点）

桌宠（`@eduwork/dsh-desktop-pet`）在 Electron 主进程里加载，通过一个只给它的回环连接和 Host 通信；托盘菜单加桌宠项、通知气泡事件；预加载脚本向页面开放桌宠动作、Windows 存对话 PDF、页面请求重启三个 IPC；新 profile 默认启用 `@ustc/tokenworks-desktop` 和自动审查插件（`project-manager.ts`），打包运行时的安全覆盖也写在这里（约 10 行，属于 P25）。官方桌面主进程没有插件入口，所以只能改源码。迁出条件：官方给桌面主进程开发行版钩子（托盘菜单项、预加载桥、新 profile 默认 bundles），桌宠和这几个 IPC 就可以搬进插件包。

### P13 校园错误上报记录（本校策略）

主进程写固定字段的健康记录（启动各阶段耗时、GPU 进程退出、页面无响应、内存档位、服务不可用、凭据重置），校园错误上报插件只读这些字段。迁出条件同 P12：主进程事件钩子。

### P14 Host 日志与服务健康诊断（通用）

- 打包后的 Host 输出原来无处可去，现在写入 `<logs>/tokenworks-host.log`，限 2 MB、保留两份（0d37dad9、530cd221）；
- 新建会话报「服务不可用」时，Host 说出缺哪个服务、哪个插件入口没启动起来，界面提示可重启（0d37dad9、25aa8153）；
- 会话列表加载失败时侧栏说明并给出重试（1f74f3bd）；
- Windows 关机或注销时 Host 以 0x40010004 退出，不再当崩溃上报（06fb8f19）；
- Host 运行时路径先取真实路径，避免 Windows 启动路径大小写不同导致模块身份不一致（b7979f8f）；
- 后台进程设 `NODE_USE_SYSTEM_CA=1`，认系统根证书（18a27216）。

其中日志文件名、`campusBridge` 字段（属于 P12）和上报接线要在上游化时去掉。

已在锁定提交上核对：官方 `host-process.ts` 把 Host 的 stdout 转给桌面进程的 stdout（打包后无处可去），stderr 只在内存里留末尾一段，用于启动失败的提示；它的注释说明 stderr 不进界面，是因为「插件的 stderr 可能含凭据」。所以「打包后 Host 输出丢失」是官方的通用问题，但写本地文件这种修法和官方的隐私顾虑相冲突，提给官方时宜只报问题，由官方定做法（例如只在用户导出诊断时写入，或先脱敏）。`NODE_USE_SYSTEM_CA=1` 官方没有设置。18a27216 的起因是：开了 HTTPS 扫描的杀毒软件或单位代理下，登录窗口（Chromium，认系统证书）能登录，Host（Node，只认自带证书）却调不了模型。这与学校环境无关，官方用户同样会遇到，算通用；用户显式设的值仍优先。

### P15 平台兼容（通用）

- Linux 虚拟机、WSL、容器没有可用 GPU 时关掉硬件加速，`TOKENWORKS_GPU=1` 可保留（6a578db8）；
- Linux「跟随系统」主题在 GTK 主题是浅色时不再被 Chromium 改回浅色（b78c143c）；
- 去掉 Electron 不接受的 `NODE_OPTIONS` 参数（`--openssl-legacy-provider` 等），否则 shell 配置里有这一行时 Host 一启动就退出（a21fbb7f、caba4329）；
- 断电后 `.credentials.yaml` 全是零字节时另存并提示重新登录（0bab5914）。根因在原子写入：已在锁定提交上核对，`credentials-local` 用 `dsh-atomic-write` 的 `writeFileAtomic` 写凭据，后者是 `writeFile` 临时文件再 `rename`，中间没有 fsync。NTFS 记了改名的元数据、数据还没落盘时断电，就会留下长度对、内容全零的文件。上游时应该修 `dsh-atomic-write`（rename 前 fsync 文件，之后 fsync 目录），这里的处理作为兜底。没有在机器上做断电复现。

### P16 ASAR 与会话存储健壮性（通用）

- app.asar 里 `lstatSync(…, { throwIfNoEntry: false })` 对不存在的路径返回 `null` 而不是 `undefined`，office-kit 因此在 Linux 上报安装不完整，不走 wasm 引擎。修法是把 `!== undefined` 改成 `!= null`，官方源码和 npm 上的 `@deepseek-ai/libreoffice-kit` 0.2.5 各改一处（4206546c；后者是运行时补丁，登记在 `runtime-patch-policy.ts`）；
- 插件资源文件在 ASAR 里打不开时返回 404，并监听流错误。原来未监听的 `error` 事件会让 Host 退出（1d008fd7）；
- 会话列表遇到存放位置与文件头不符的日志、或同一 id 出现在多个项目目录时，跳过并记警告。原来整个列表失败，Workspace 注册起不来，所有会话都打不开（abfe4d0f、3712b418）。

### P17 Windows 沙箱受保护文件夹（通用）

工作区写权限会给根目录加一个可继承的常驻低完整性标签。根目录是桌面时，所有快捷方式图标变白，从桌面启动的程序以低权限运行；是文档、下载或用户目录时，这些数据对所有低完整性进程开放。沙箱现在拒绝把这类文件夹（按 `SHGetKnownFolderPath` 取，含 OneDrive 重定向和 UNC 根）当工作区根，报 `SANDBOX_PROTECTED_WORKSPACE`；Windows 上选文件夹时先提示改用子文件夹（f754f995、e8e736ea、caba4329）。官方 Windows 用户同样会遇到。上游时报错要改成官方的多语言文案，「词元工坊」子文件夹名改为可配置。

### P18 保留原工作区并识别旧版回退（通用）

原项目缺失时，旧版会回退到配置的默认目录或用户主目录，并写入会话。外接磁盘重连后，回退目录依然可用，工具就会继续在错误的目录执行。现在保留原项目路径，校验失败时返回 `WORKING_DIRECTORY_UNAVAILABLE` 并提示检查磁盘或移动会话。重新挂载后重试即可。临时工作树消失时，仍按官方逻辑回到可用的原项目。没有原项目记录的会话丢失已选目录时，只允许回到显式配置的默认目录，避免把宿主启动目录当作恢复目标。

`workingDirectory` 投影缓存升到第 4 版。重放时，仅在从原项目切换到其他本地目录的 `workspace-root/change` 后紧接着有宿主 `working-directory` 自动恢复通知且目标一致时，采用会话头记录的项目目录。这样也能兼容移动到其他工作区后更新的会话头。后续主动切换照常生效。缺少通知时保留已记录的选择，避免猜测用户意图。客户端字段和会话文件格式不变。通用提示可向上游提出，本校历史兼容在旧记录仍受支持期间保留。

### P19 权限切换与终端围栏（通用，安全）

持久终端按启动时的沙箱运行，切到更严格的权限预设后，已打开的终端仍按旧的宽松沙箱运行。补丁让预设切换和沙箱变更在一个批次里提交，有终端开着时整体拒绝，并加 `/permission <预设> --close-terminals` 先关终端再收紧；界面上被拒时给出「关闭终端后切换」。附带：终端注册表在模式隔离里也能被全局事件找到，持久 shell 被关后自动换新的（197139a0、2be38a91、f75f8452）。这是本补丁测试最多的一组（580 行）。这个问题还没有报给官方，报不报、走什么渠道由负责人决定。

### P20 会话列表：子代理会话与草稿（通用）

- 子代理会话混入工作区列表、被当作空白会话复用，这一缺陷官方也有（51b149f0）。本组里只有 `workspace/workspace` 的 1 行，其余几行在 `ui-workspace/src/client/navigation.ts`，按文件计在 P14；
- 有未发送草稿的空白会话在切换工作区后保留，并在侧栏标出「[草稿]」（2269e475）。这是功能改进，不是缺陷，289 行单列为「通用功能改进」。它改的是官方会话列表和输入框的内部状态，没法做成插件；提给官方时作为功能建议，官方不收就一直留在补丁里。
- 工作区移除后，未分组空白会话仍可能有草稿。此时保留只读编辑器，允许复制全文，用户确认后清除该草稿和附件引用，再取消选中已清空的会话。工作区切换完成前不允许在原会话发送。此项归入 P20 的通用功能改进，随草稿保留一并向上游建议。

### P21 发行版界面服务（缺少扩展点）

官方界面包在这些位置读一个可选服务，`tokenworks-desktop` 插件提供具体值；没有插件提供时行为与官方相同：

| 服务 | 作用 | 读取它的官方包 |
| --- | --- | --- |
| `settingsSectionOrder` | 设置菜单分四组排序，可隐藏分区 | `ui-settings-general` |
| `settingsVersionRow` | 隐藏官方版本号行（产品版本在学校页面上显示） | `ui-settings-general` |
| `agentPresetDistribution` | 学校模式在模式列表里单独成组 | `ui-agent-preset` |
| `pluginAuthoringPolicy` | 关掉「添加插件」和创作者模式 | `ui-agent-preset`、`ui-entry-customization`、`ui-plugin-manager`、`plugin-manager`（P08） |
| `sidebarMoreMenuPolicy` | 去掉侧栏「更多」入口 | `ui-sidebar` |

另有两处给插件开口：`agent-preset-registry` 的 `aliases`（模式 id 改名后旧会话仍能解析，学校模式改为 `ustc-*` 时加），`ui-primitives` 导出 `ConfigField`（`dsh-skill-manager` 用）和代码块在流式输出结束后带 `data-lang`（`dsh-mermaid` 用）。这一组是最好的「扩展点」提案材料：官方接受这些服务名或等价接口后，补丁这一组可以整组删掉。

写法已在锁定提交上核对：官方客户端自己就用「按名字取一个可选服务，取不到就照常」的写法，例如 `ctx.get('productAnalytics')?.track(…)`、`ctx.get('deviceHub')?.…`、`ctx.get('sidebarRightTabs')?.…`，本组的服务沿用同一写法，接口形状与官方一致。服务名是本仓自定的，官方可能改名或合并（比如把几个开关并成一个「发行版策略」服务）；迁出时 `tokenworks-desktop` 插件跟着改名即可。P23、P24 同理：`disposeAgent` 是给已有 loop 工厂加一个方法，`skills/change` 是官方已有的事件，只是加进客户端可订阅的列表。

### P22 网关会话密钥只放内存（通用，安全）

Token 插件签浏览器会话 Cookie 的密钥原来存在凭据文件里，而本地凭据文件是明文，沙箱里的命令也能读，于是 agent 可以伪造所有者 Cookie（设计见 [docs/planning/GATEWAY-SESSION-SECRET.md](../../docs/planning/GATEWAY-SESSION-SECRET.md)）。补丁新增 `persistentSecret` 选项，默认 false：密钥只在 Host 进程里，并删除旧记录。桌面每次启动 Host 都会重新认证，所以不受影响。官方桌面同样受影响，提交应走官方的安全渠道。

### P23–P24 给随包插件的接口（缺少扩展点）

- `agentLoop.disposeAgent(agent)`：让会话存储管理插件（`dsh-archive-manager`）在移动或删除会话前，先按官方的完整流程退掉对应 Agent；
- `skills/change` 加进客户端可订阅的远程事件，`ui-skill` 收到后清空技能候选缓存。`dsh-skill-control`、`dsh-skill-manager` 改了技能开关后，斜杠菜单因此不再显示旧候选；
- `api-catalog.ts` 是生成的接口目录，跟着 P19、P21、P23 的接口一起变，不单独上游。

### P25 依赖与锁文件

pnpm 11.28.5 → 11.29.1；`@modelcontextprotocol/client`、`@modelcontextprotocol/server`、`@modelcontextprotocol/core`、`ws`、`fflate`、`fast-uri`、`undici` 的安全覆盖（`pnpm-workspace.yaml` 和打包运行时 `project-manager.ts` 两处要一致）；`dsh-upstream-skills` 的 tar 从 7.x 换到 8.x（7.x 有 22 条公告只在 8.0 修），`src/archive.ts` 改用 tar 8 的 `entries()` 读取，路径与大小检查不变（不用全局覆盖，免得把 tar 8 强加给官方的构建脚本和钉钉连接器）；随包 Python 锁（python-build-standalone 20261201、lxml 6.2.1、pypdf 7.4.2 等）和对应的第三方声明、快照。官方升级到同样或更高的版本后，对应行可以直接删掉，每次换底座都要检查一遍。

### P26 异常中断后保留未完成的任务清单（通用）

官方的 `todos` 投影在每次 `turn/start` 时都会清空。若上一轮因报错、崩溃或输出达到上限而中断，且清单仍有未完成项，下一轮保留整张清单及已有进度。每轮结束时重新判断，正常结束和手动停止仍沿用官方行为。投影缓存版本升到 3，客户端接收的数据结构和模型上下文不变。官方支持相同行为后可移除本组。
### P27 电脑操作（CUA）助手的名称与权限注册（本校）

把 macOS / Windows 原生助手和 app-cast 里写死的 `DSH Computer Use` 名字改为学校名称：英文 `TokenWorks Computer Use`、简体中文 `词元工坊电脑操作`；`.app` 文件名改为 `TokenWorks Computer Use.app`（开发变体 `TokenWorks Computer Use Dev.app`）。macOS 的权限请求先调用 `AXIsProcessTrustedWithOptions` / `CGRequestScreenCaptureAccess` 触发系统注册，再打开对应系统设置页，引导文案从「拖动应用」改为「打开开关」。`Info.plist` 的英文名、`en.lproj` / `zh-Hans.lproj` 的 `InfoPlist.strings` 和 Windows 版本信息仍由 `edition/desktop/cua-rebrand.json` 在构建前写入；权限请求和文件名的改动在补丁里。包名 `@deepseek-ai/dsh-cua-macos` 和 `@deepseek-ai/dsh-app-cast` 已同步登记进两份已打补丁官方包名单（P08 计入这 4 行）。官方以后支持本地化名称或自动注册后可删。

### P29 历史搜索后台索引（通用）

首次检索成功后，调用方可在空闲时用 `warmIndex({ signal })` 更新增量索引，新的前台检索会抢占空闲任务，`onIndexProgress` 仅返回已检查的持久会话数与总数。查询和索引由同一个 Worker 独占 SQLite 连接，复用已有数据库、临时表和游标代次。主机读取增量会话时定期让出事件循环，按文档数量和文本大小分批发送，取消时回滚整次修改。跳过无法解码或迁移的会话，清理失效的旧索引，仅记录跳过数量，后续搜索会重试。仓库依赖清单和桌面端都需要包含 `lib/worker.cjs`。官方实现异步索引后，对照首搜、取消、坏记录、活动会话覆盖与重启复用的测试，确认行为一致即可移除。

### P30 模型选择器的提供方分组副标题、胶囊筛选、折叠头与常用置顶（缺少扩展点）

`LlmProviderInfo` 增加可选的 `note`（若干行文字和一个 https 链接），注册时校验行数、长度和链接协议；宿主目录把它带到客户端，Qoder、Codex 与 Antigravity 插件用它显示额度明细和链接。2026-12-30（`feat/model-picker-ui`）在 `ModelSelect` 进一步增加：多提供方顶部胶囊筛选与满额提示点、固定尺寸的模型列表（小窗口自适应）、可折叠分组头、默认换行显示完整介绍、额度明细与链接、星标置顶「常用」分组（`localStorage` 持久化）以及跨提供方搜索；并补充对应多语言文案与单测。补丁碰到的三个官方包（`packages/llm/llm`、`packages/api/settings-controller`、`packages/client/ui-model-selection`）均已登记进插件加载保护和桌面后台的两份「已打补丁的官方包」名单。

### P31 应用启动过渡页词元工坊 Logo 动效（本校）

将 `packages/client/web` 启动加载页（`BootPage`）中的默认 `HARNESS` 字标与圆环转圈动画替换为词元工坊五块 T 形品牌标志的波浪脉冲动效、细进度条及「Token is on the way」文案，同时适配浅色/深色主题与 `prefers-reduced-motion: reduce`。新增触及的官方包 `packages/client/web`（`@deepseek-ai/dsh-client-web`）同步登记进 `tokenworks-guard.ts` 和 `shadowed-packages.ts`。

### P32 无头 Runtime 的 profile 名门控（本校）

`tokenworks` 与 `desktop` 共用侧栏浏览器。提供 `DSH_PRIMARY_RUNTIME` 时，两个 profile 都启用工作区依赖和 Office 随包 Python。两份包加载保护名单都登记 `@deepseek-ai/dsh-web-app`，避免自装插件遮蔽补丁。

## 建议先向官方提交的短名单

**负责人 2026-12-15 决定：这五项不提给官方。** 下面保留当时的挑选理由，供以后重新考虑时参考；各组「去向」一栏的「上游」只表示可以上游，不表示要提。挑选标准：官方用户同样会遇到、改动小、已在现场复现、不带学校文案。

1. **office-kit 在 ASAR 里判断包存在**（P16，官方源码 1 行，另有 npm 包运行时补丁 36 行）。现象：Linux 打包版报 office 安装不完整，不走 wasm 引擎。修好后可以同时删掉 `patches/@deepseek-ai__libreoffice-kit@0.2.5.patch` 和 `runtime-patch-policy.ts` 里的一行。
2. **过滤 Electron 不接受的 `NODE_OPTIONS`**（P15，`node-environment.ts` +87）。现象：开发者 shell 配置里有 `--openssl-legacy-provider` 时，Host 一启动就以退出码 9 结束。
3. **会话列表遇到错放或重复的会话日志时跳过**（P16，`session-persistence-jsonl` +27）。现象：别的程序复制或移动过一个会话文件，所有会话都列不出来，也不能新建会话。
4. **插件资源读取失败返回 404 而不是让 Host 退出**（P16，`client/modules` +25）。现象：Electron 从 ASAR 复制临时文件失败时，未监听的流错误结束 Host（「not found in app.asar」）。
5. **更新前等待请求设上限**（P07，`update-tasks.ts` +35）。现象：有插件的事件订阅开着时，每次应用内更新都报「task inspection timed out」。

价值更高、但宜由负责人另定渠道的（负责人 12-15 同意这样分开处理）：P19 终端围栏、P22 网关会话密钥（安全问题，走官方安全渠道）、P17 Windows 受保护文件夹（改动大，要先改成多语言文案）、P21 发行版界面服务和 P09 监听器隔离（扩展点提案，需要先和官方讨论接口形状）。

## 初稿里拿不准的组：逐项核对结论（2026-12-15）

初稿列了十项拿不准的结论，已逐项在锁定提交 3c8592f5 的官方源码和本仓提交说明上核对，结果写进上面各组的说明：

| 组 | 原来的疑问 | 结论 | 仍未做的 |
| --- | --- | --- | --- |
| P00 | `main.ts` 的归属是估的 | 已逐行归组（见 P00 表），类别合计据此重算 | — |
| P03 | 两项安装器修复官方是否也会遇到 | 状态窗口占目录官方已修（只剩标题，归 P03a）；改名重试、静默更新失败不提示、AppContainer 授权在官方源码里仍是原样，归 P03b 通用 | 没有用官方包实际复现 |
| P02 | Python 授权官方是否也要 | 官方同样会遇到 pip 原生轮子加载失败，但关库校验是安全取舍、由本校技能触发，定为本校策略，留补丁 | — |
| P09 | 官方是否接受在 vendor 层改 cordis | 官方已在 vendor 里维护 P1–P18 共 18 项补丁，同样做法可行 | 接口形状要和官方商量 |
| P14 | Host 日志和系统根证书 | 输出丢失是通用问题，但写文件的做法与官方「stderr 可能含凭据」的顾虑冲突，只报问题；系统根证书起因是杀毒软件和代理，与学校无关，定为通用 | — |
| P15 | 凭据全零的根因 | 已确认 `writeFileAtomic` 先写临时文件再改名，中间没有 fsync | 没有做断电复现 |
| P18 | 原项目暂时不可用 | 沿用官方错误码并提示恢复路径，重放时识别旧版自动回退 | 旧版兼容由本校维护 |
| P20 | 草稿是功能不是缺陷 | 289 行单列为「通用功能改进」 | — |
| P21、P23、P24 | 服务名是自定的 | 写法与官方 `ctx.get('…')?.` 一致；名字可能要按官方改，插件侧跟着改 | 接口形状要和官方商量 |
| P08 | 哪些算通用 | 兼容检查放过没声明要求的插件、旧副本顶替自带新版本、安全模式是通用；受保护包名单等是本校规则 | — |

还要实际复现才能定的只有两处：P03b 的三项安装器问题在官方包上是否出现，P15 的断电全零。两者都不影响分类，只影响向官方报告时能不能附复现步骤。

## 维护

- 新增或改动补丁时，同步改这份清单：归到已有的组或新开一组，填引入提交、类别、去向，更新行数和上面的类别合计。
- 审计报告建议给补丁的非测试行设软上限。基线就是本表的 **非测试 +5,839 行（2026-12-23，`chore/dsh-0.3.0-rc4`）**；上游化或迁出一组后，从表里删掉该组并记下官方合入的版本。
- 重算行数：

  按文件的分组用下面的命令算；`main.ts` 和 P03a/P03b 是按行分的，要照各自的说明手工调整。

  ```bash
  git apply --numstat edition/desktop/deepseek.patch | awk '{ if ($3 ~ /\/tests\/|\.spec\.|smoke\.(ps1|nsi)$/) t += $1; else if ($3 ~ /README|\.md$|\.i18n\.yaml$/) d += $1; else s += $1 } END { print "非测试", s, "测试", t, "文档", d }'
  ```
