# @eduwork/workbench-native 0.1.0-dev.20260910.1

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/workbench-native/`（行号相对该目录）。装配位置：`product/composition.json` 第 130–135 行，`{"id": "eduwork-workbench-native", "name": "@eduwork/workbench-native", "config": {}}`。

行号说明：产品 `lib/client.js` 是 tsdown 打包的压缩产物（单文件 505 KB，zod 内联，第 1–64 行），无法逐行引用，因此客户端一律引随包发布的 `src/*.ts`；已核对产品产物与源码一致——`src/notifications.ts` 的 `桌面通知`、`src/concurrency.ts` 的 `模型请求总并发`、`src/client.ts` 的 `已开启`、`PERSONAL SKILL` 等字符串均出现在 `lib/client.js` 中，且 `__EDUWORK_PINNED_DSH__` 已替换为 `Ce=!0`（nativeSettings 分支生效：使用 `configForms`、主区技能页与 `settings.general.item` 设置行）。Host 侧 `lib/*.js` 未压缩，直接引用。

与源码仓的差异：`diff -rq` 显示产品 `src/client.ts` 与源码仓相同，`src/notifications.ts` 与源码仓有一处不同（源码仓已把“保存时整组置灰”改成只锁当前项，产品包为旧构建，`lib/client.js` 随之不同）。本报告的行号与结论一律以**产品副本**为准，该差异已在下表单列，复审时以源码仓修复后的文件为准。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:41-57` | Host 只注册 Typert remote 服务 `workbench` 的 7 个方法：`catalog`、`desktop`、`notificationView`、`importData`、`inspectImport`、`cancelImport`、`importStatus`；不注册命令、工具、子代理，也不挂工具钩子。没有模型可直接调用的入口 | 无需修改 |
| 说明 | `lib/typert-schemas.js:4-19` | 全部入参有校验：`desktop` 的 `action` 用 `z.enum([...])` 固定 15 个动作（`:19`），`importData`/`inspectImport` 的路径是 `z.string().min(1)`（`:14`、`:16`），`notificationView` 用 `.strict()` 且 `visible` 最多 32 条、单字段有长度上限（`:8-13`）；返回体同样 `.strict()` | 无需修改 |
| 说明 | `lib/index.js:35` | 服务端再校验一次 `desktop` 动作白名单（与 schema 重复，属于纵深防御），不在白名单直接抛 `Unsupported desktop action`；浏览器环境返回固定说明而不是静默失败（`:38`） | 无需修改 |
| 低 | `lib/index.js:35` | 白名单里包含 `install-update`、`schedule-update`、`enable-software-updates`、`disable-software-updates`、`restart-content-update` 等特权动作，本包只做名字校验，是否二次确认、是否要求用户在场由 `desktopServices`（桌面壳）决定。任何同 Host 客户端插件都能发起这些调用（**待确认**桌面壳一侧的确认与鉴权） | 在 NOTICE/README 里写明这些动作的确认责任在桌面壳；复审 `@eduwork/desktop-services` 时一并验证 |
| 说明 | 全包 | 无网络请求：没有 `fetch`/`WebSocket`/URL 常量；更新、诊断、通知投递全部经 `desktopServices` IPC（`lib/index.js:36-38`、`:40-42`），本包不直连地址 | 无需修改 |
| 低 | `lib/data-import.js:68-85`、`lib/index.js:50-51` | 文件系统：`importData(path)`/`inspectImport(path)` 的路径来自渲染层，Host 只做形态校验（`realpath`、必须含 `data/<shell>/dsh/sessions`、不能是当前客户端自身），**不校验该路径是否真由系统目录选择框产生**。渲染层若被攻破，可读取本机任意含 `data/dsh` 目录的旧会话（仍是本地同权限数据）；导入后的写入固定在 `DSH_HOME`（`lib/index.js:45-48`） | 若威胁模型包含渲染层失陷，可让原生选择框返回一次性令牌而不是裸路径 |
| 说明 | `lib/data-import.js:20-27`、`:40-41`、`:45-57`、`:109`、`:185` | 路径与符号链接防护完整：`noLinks` 逐级检查祖先目录不是链接（`:20-27`，放行 macOS `/var`→`/private/var`、`/tmp` 系统别名），`copyTree` 拒绝符号链接源与链接目标（`:40-41`），ledger 用临时文件 + `rename` 原子写（`:28-33`），清理 staging 前比对 `dirname(staging)` 必须是 `home/imports`（`:109`），`imports` 目录本身不允许是链接（`:185`） | 无需修改 |
| 低 | `lib/import-inspection.js:44-45`、`:70`；`lib/import-zstd.js:5-29` | 读取不设上限：zstd 会话先用 `readFile(path)` 整文件读进内存（`:44`），再逐帧 `zstdDecompress`（`:45`）且**解压输出没有大小上限**；`JSON.parse(text)` 对单行长度也没有上限（`:70`）。来源目录可由他人写入（共享盘、下载的旧客户端包）时，构造的压缩帧或超长行可耗尽内存/CPU。`sessionFrames` 只做帧结构校验，不做累计大小限制 | 给压缩会话与解压输出加累计上限（例如压缩 ≤64 MiB、解压 ≤512 MiB）并对超限给出明确提示 |
| 低 | `lib/data-import.js:237`、`:42-44` | 复制目录树没有总量/文件数上限：导入时会复制来源程序目录内的工作区与附件（`:222`、`:237`），大工作区会占满磁盘且界面只显示“正在复制文件… N 个” | 复制前统计大小并给出上限/提示，或至少显示已完成字节数 |
| 说明 | `lib/index.js:25-26`、`lib/skill-readiness.js:9-20` | 凭据只问“是否已配置”，不取值：`ctx.credentials.describe(credential).configured`（`lib/index.js:25`、`skill-readiness.js:13`）、机构账号用 `accountBindingAvailable`（`:11`）。不读 ID Token、不读 Key、不打印 | 无需修改 |
| 说明 | `lib/index.js:15-22`、`:46` | 环境变量只读 `DSH_BUNDLED_SKILL_DIR`（内置技能目录）与 `DSH_HOME`（数据目录），都用作目录根，不接受 `..` 拼接（`join(root, entry.name, 'SKILL.md')`）；`catalog()` 跳过符号链接目录、跳过格式不对的 SKILL.md（`:17`、`:29`） | 无需修改 |
| 低 | `lib/index.js:20-22` | SKILL.md 的 YAML frontmatter 由 `yaml.parse` 解析，未显式设置 `maxAliasCount`/大小上限（依赖库默认值，yaml 2.x 默认 100），`data.name` 也没有长度上限（`:23`）；只影响本地技能目录里的恶意文件 | 解析前限制 frontmatter 长度，并在 schema 里给 `name` 加上限 |
| 说明 | 客户端 `lib/client.js` | 无 `innerHTML`、无 `dangerouslySetInnerHTML`、无 `localStorage`/`sessionStorage`（产品产物中这些字符串出现次数均为 0，全部界面用 `React.createElement` 构建）；诊断包下载用 `Blob` + `<a download>`，文件名先过 `/^EduWork-diagnostics-[\w-]+\.zip$/` 校验（`lib/diagnostic-download.js:2`、`:5-11`） | 无需修改 |
| 说明 | 客户端 `lib/client.js` | 唯一动态代码来自依赖内联：zod 的 JIT 编译器使用 `Function`（构造 schema 校验函数），不是插件自身代码；本包源码无 `eval`/`new Function` | 无需修改 |
| 说明 | `src/notifications.ts:19-27`、`src/client.ts:74-93` | 数据边界：开关类设置即时写官方设置并对回读值做二次确认（`src/client.ts:81-88`、`src/notifications.ts:15`、`:24`），写入失败会把错误显示出来；数据导入要求先“检查”再“确认”（`src/data-import.ts:6-7`、`lib/data-import.js:174`），不会未经确认就落盘 | 无需修改 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无；只有 Typert remote 服务方法（`lib/index.js:55-57`）。
2. 网络：无。更新检查/下载、诊断导出、通知投递都由桌面壳执行（`lib/index.js:36-38`）。
3. 文件系统/子进程：读 `DSH_BUNDLED_SKILL_DIR`、`DSH_HOME` 与用户选择的旧客户端目录；写入 `DSH_HOME`（`sessions`、`attachments/imports`、`imported-workspaces`、`imports`）。无 `child_process`。
4. 凭据：只查“是否已配置/是否已绑定”，不读取值，不写日志。
5. 动态代码：插件自身无；依赖 zod 的 JIT 例外。
6. 客户端：无 `innerHTML`/危险 HTML、无浏览器存储、无外链（因此也没有 `rel="noopener noreferrer"` 需求）。
7. 数据边界：技能开关/通知开关写官方设置；导入把旧会话并入本机数据目录（用户确认后）；通知导航只切换会话或派发插件动作（`src/notifications.ts:73-85`）。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/data-import.js`、`lib/import-inspection.js`、`lib/import-zstd.js`、`lib/import-legacy.js`、`lib/skill-readiness.js`、`lib/skill-display.js`、`lib/view-model.js`、`lib/diagnostic-download.js`、`lib/directory-picker.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`src/client.ts`、`src/notifications.ts`、`src/concurrency.ts`、`src/updates.ts`、`src/data-import.ts`、`locale/zh.json`、`locale/en.json`；产品 `lib/client.js` 抽查核对。源码位置：`EduWork/dsh-plugins/workbench-native`（`src/` 随包发布）。

## 界面一致性

本包承载 4 个「设置 → 通用」行（`src/client.ts:324`、`:331`、`:351`、`:353`）＋主区技能页（`src/client.ts:341-343`）＋侧栏技能面板（`:344-346`）＋侧栏脚更新徽标（`:323`）。**全包没有引用 `@deepseek-ai/dsh-client-ui-primitives`**（产品产物里该字符串出现 0 次，源码也没有 import），所有控件都是自绘。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `src/client.ts:151-152`、`:182-186`、`:194-198`、`:222`、`:247-248`、`:263-267`、`:292`；`src/concurrency.ts:23`；`src/updates.ts:96`；`src/data-import.ts:13-14` | 客户端源码里 16 处 `h('button', …)` 全部自带内联 `buttonStyle`/`primaryStyle`：技能页「导入 / 创建技能 / 移除 / 关闭 ×」、技能开关（`<button role="switch">` 自绘）、诊断「导出诊断」、并发「保存」、更新徽标、导入面板按钮 | 一律用 primitives 的 `Button`、`Switch` | 换成 `Button`（含 secondary/primary/danger 变体）与 `Switch`；`role="switch"` 那段改为 `Switch` 后，`aria-checked`、键盘与焦点样式由公共控件负责 |
| `src/client.ts:22-30`、`:214-215`、`:216-250`、`:252-269` | 两个弹窗自绘：`panelStyle`（`position:fixed; inset:0; zIndex:10000`、`rgba(32,24,21,.30)` 遮罩、`backdropFilter:blur(4px)`）＋`cardStyle`（`borderRadius:16`、`padding:22`、`boxShadow:0 22px 70px rgba(61,35,31,.18)`、`fontFamily:system-ui`）。无焦点陷阱、无 `Esc` 关闭、无滚动锁定 | 用 primitives 的 `Modal` | 改用 `Modal`；保留自绘会在大字号/高对比度与深色主题下与官方弹窗明显不同 |
| `src/client.ts:158-162`、`:225-243`；`src/concurrency.ts:22`；`src/notifications.ts:33`、`:41` | 输入类自绘：原生 `<input type="search">`/`<input>`/`<textarea>` 各带一套内联边框、圆角、`height:38`；通知开关用原生 `<input type="checkbox">` | 用 primitives 的 `Input`、`Textarea`、`Checkbox`/`Switch` | 全面换 `Input`/`Checkbox`；原生 checkbox 在深色主题下是系统默认色，与本应用的 `--dsw-alias-*` 不一致 |
| `src/client.ts:15-21`、`:35` | 颜色全部写成 `var(--dsw-alias-…, #hex)` 且回退值是暖色品牌色：`--dsw-alias-state-business-primary`→`#9f2636`、`--dsw-alias-border-l2`→`#e1e4eb`、`--dsw-alias-label-primary`→`#352622`、`--dsw-alias-label-secondary`→`#75635c`、`--dsw-alias-bg-layer-1`→`#fffaf7`、`--dsw-alias-bg-layer-3`→`#f2ece8`、`--dsw-alias-state-error-primary`→`#a82332`；`:35` 主按钮 `color:'white'` 写死 | 只用 `--dsw-alias-*`，深浅色都检查 | 去掉回退色（变量缺失应暴露而不是落到 EduWork 配色）；`color:'white'` 改为 `--dsw-alias-label-primary-foreground`；若必须保留回退，改用 DSH 的 `--dsw-static-*` |
| `src/updates.ts:3-6`、`:96` | 更新徽标使用 **DSH 主题里不存在的变量**：`--dsw-alias-state-warning-primary`、`--dsw-alias-state-info-primary`（全运行时只有 `--dsw-alias-state-warn-primary`，且没有 `state-info-*`；两处定义检索均为 0），因此恒落到 `#d97706`/`#4f78dd`，深色主题下仍是亮橙/亮蓝底 + `color:'white'`（`:96`）；失败态用橙、可更新态用蓝，与其它页面的 `state-warn-primary`/`brand-primary` 不一致 | 颜色只引用真实存在的 alias | 改为 `--dsw-alias-state-warn-primary` 与 `--dsw-alias-state-business-primary`（或 `--dsw-alias-brand-primary`），字色用 `--dsw-alias-label-primary-foreground` |
| `src/data-import.ts:9` | `background:'var(--dsw-alias-bg-layer-1, white)'`：回退值直接写 CSS 颜色关键字 `white` | 不写死颜色 | 与其它行统一为 `var(--dsw-alias-bg-layer-1)`，去掉 `white` |
| `src/client.ts:285`；`src/concurrency.ts:17`；`src/notifications.ts:28`；`src/data-import.ts:10` | 设置行下边线是 `1px solid`；分隔线在每一行都画，包括「通用」里的最后一行；标题 `fontSize:14` 但没有 `lineHeight:20`；说明 `fontSize:12` 但行高 1.55–1.7（18.6–20.4 px 不一） | 下边线 `.5px solid var(--dsw-alias-border-l2)`、最后一行不画线、标题 `14px/20px`、说明 `12px/18px` | 统一成 `.5px` + 末行去线；标题补 `lineHeight:'20px'`，说明统一 `lineHeight:'18px'`、颜色统一 `--dsw-alias-label-secondary`（`src/client.ts:286` 那处没有回退色、`src/data-import.ts:22` 用的是不带回退的变量，四处写法各不相同） |
| `src/client.ts:144-149`、`:157`、`:299-303` | 主区技能页有 `h1` 标题「技能」`fontSize:20/lineHeight:28`，页面再套 `maxWidth:820`（非独立页 960）；顶部内边距混用 `calc(28px + var(--dsh-frame-top-clearance, 0px))` | 设置页不画大标题；顶部可有一句 12px 说明 | 保留页名时降到 `14/20` 并与侧栏页头一致；`--dsh-frame-top-clearance` 是 DSH 内部变量，**待确认**其在锁定版本中的稳定性，建议改由 layout 提供的插槽间距承担 |
| `src/concurrency.ts:20-23` | 保存按钮文案在「保存」与「保存中…」间变化且没有固定宽度，`whiteSpace:'nowrap'`；右侧 64px 数字输入框因此左右移动（同一行右侧控件位移） | 勾选、展开、保存时其它控件不能移位 | 给按钮最小宽度（或文案固定为「保存」＋旁边状态文字），让输入框位置稳定 |
| `src/client.ts:151-152`、`:182-186` | 技能页按钮文案变化会改变宽度：「导入」→「正在导入…」、「创建技能」（不变）、开关「已开启/已关闭」与忙碌时的「…」，开关只设了 `minWidth:52`，`已关闭` 三字加内边距实测超过 52（待确认具体渲染宽度） | 同上 | 开关用 `Switch`（固定尺寸）即可消除；页头按钮给固定宽度或 `minWidth` |
| `src/client.ts:200-213` | 卡片内「已安装的自定义版本」用 `<details>` 展开，展开后把网格中后续卡片整体下推 | 展开不能让其它控件移位 | 可接受（网格流式布局的固有行为），但建议改为卡片内独立区或弹窗，避免整页跳动 |
| `src/client.ts:155-156`、`:163-166` | 加载/错误/空状态整块替换页面内容（`正在读取技能设置…` / `当前连接无法维护技能设置。` / `没有匹配的技能。`），状态消失后页面高度变化 | 预留状态区或避免整块替换 | 状态区固定最小高度；错误用 `role="alert"` + 12px（`:163` 已符合） |
| `src/notifications.ts:33`、`:41` | 保存任一通知开关时用 `disabled: Boolean(saving)` **把整组复选框一起置灰**再恢复，用户会以为所有选项都在动（源码仓 `EduWork/dsh-plugins/workbench-native/src/notifications.ts` 已改为 `saving === key` 并加了注释「整组一起置灰再恢复，看起来像所有选项都在动」，产品包尚未带该修复） | 只让正在保存的那一项进入忙碌态，其它控件不动 | 下一版随源码仓的修复一起出包；在此之前把置灰改成只锁当前项 |
| `src/notifications.ts:28-30` 与 `:36-44` | **pluginScope 表单缺标题与说明**：主开关块有标题「桌面通知」（`:29`，14px）与两段说明（`:30`、`:35`），但由 `pluginScope`（`eduwork-plugin-notifications` 命名空间，`src/client.ts:332`）渲染的插件事件块只有 `<fieldset>` + `<legend>{source.label}</legend>`，没有任何小标题与 12px 说明，legend 用浏览器默认字号/颜色；`native.sources` 为空时整块不出现（`:36`），用户完全看不到「哪些插件通知受影响」 | 每块设置要有 14/20 标题与 12/18 说明；中英双语 | 给插件事件块补一个「插件通知」小标题 + 一句 12px 说明（例如“按来源分别开关；关闭后仍可在托盘查看”），legend 显式设 `fontSize:14`、`lineHeight:'20px'`、`color:var(--dsw-alias-label-primary)` |
| `src/client.ts:316-354`（仅 `:318` 注册字典）vs `src/updates.ts:11-32` | 只有更新面板注册了 locale（`src/client.ts:318`、`UPDATES_NS='eduwork.updates'`，含 zh/en 两套）；技能页、诊断行、并发行、导入面板、通知行**全部硬编码中文**，英文界面下不会切换；`locale/zh.json`、`locale/en.json` 只有 `meta` | 文案中英双语，跟随界面语言 | 把 `SkillCenter`、`DesktopSettings`、`ConcurrencySettings`、`DataImportPanel`、`NotificationSettings` 的中文抽到字典并按 `locale` 注册 |
| `src/client.ts:218`、`:257`、`:282` | 中文界面里夹英文大写小标题 `PERSONAL SKILL`、`REMOVE PERSONAL SKILL`；诊断提示写「请同时导出该会话的 Session log」（内部术语、且中英混排） | 不出现内部字段名，说法与其它页面一致 | 改为「个人技能」「移除个人技能」；`Session log` 改为「会话日志（Session log）」或统一叫「会话记录」；`导出诊断` 与提示里的「诊断包」统一为「诊断报告」 |
| `src/client.ts:74-93`、`src/notifications.ts:34`、`:43`、`src/concurrency.ts:10-15` | 交互符合规范：技能开关、通知勾选都是**改即存**（`service.settings.set` 后回读确认，失败回滚并提示）；并发上限属输入类，用一个「保存」按钮 | 开关即存、输入类一个保存按钮 | 未发现 |
| `src/client.ts:44` | `const credentialReady = false` 是死值，`useMemo` 依赖里也带着它（`:71`）；技能是否可用改由 `row.available`/`row.requirement` 呈现 | — | 删除该死值，避免误读为“凭据从未就绪” |
| `src/client.ts:180`、`src/view-model.js:3-17`、`:34` | 技能卡片标题取 `displayName || bundledSkillCatalog 里的 label || 技能 id`。产品随包技能里 `tokenworks-help`（词元工坊使用帮助）与 `grill-me` 都没有 `metadata.eduwork.displayName`（已核对 `product/skills/*/SKILL.md`），`bundledSkillCatalog` 也没有这两条，于是卡片标题直接显示内部 id `tokenworks-help`、`grill-me`；同一张表里仍保留 EduWork 专属的 `ecnu-campus-search`「华师大校内搜索」 | 不出现内部字段名；文案符合本校语境 | 在 `bundledSkillCatalog` 补 `tokenworks-help`（“使用帮助”）与 `grill-me`（“追问需求”），移除 `ecnu-campus-search`/`ui-ux-pro-max` 等本校不随包的条目，或改成从 SKILL.md 的 displayName 取 |

未截图（未运行应用）。

## 本校简化

- 可预填：`config: {}` 已无必填项，全部默认可用。真正该预填的是界面里的技能清单与叫法——`lib/view-model.js:3-17` 的 `bundledSkillCatalog` 是 EduWork 的一组标签（含「华师大校内搜索」），词元工坊随包的 `tokenworks-help`、`grill-me`、`cad-drawings` 中只有 `cad-drawings` 自带 `displayName`；建议把这张表换成词元工坊实际随包的技能集，学生打开技能页就不用看内部 id。
- 可从登录信息获得：无。本包读取的是本机技能目录、本机数据目录与桌面壳状态；通知来源的名称由桌面壳给出。技能行的「需要配置相应服务」提示依赖 `credentials.describe` / `oidcAccounts` 的登录态（`lib/skill-readiness.js:9-20`），这部分已经跟随统一身份认证，不需要用户另行填写。
- 用户剩余步骤：技能开关（改即存）、导入旧客户端数据（选一个包含 `data` 的旧程序目录，先检查再确认）、导出诊断、选择更新渠道。通知设置只在桌面端出现（`src/notifications.ts:10` 非桌面直接返回 null）。

## 结论

修改后内置：安全面基本干净（无网络、无凭据读取、参数与动作双重白名单、导入有符号链接与原子写防护、客户端无危险 HTML 与浏览器存储），但界面一致性离规范还很远——整包没用 primitives、自绘按钮/开关/弹窗/输入、写死回退色与 `white`、更新徽标引用了主题里不存在的两个变量、pluginScope 事件块缺标题与说明、除更新面板外全中文硬编码，技能页还会把 `tokenworks-help` 这类内部 id 当标题显示；建议按上表逐项改为 primitives + 真实 alias + locale 字典后再内置，并补压缩会话解压上限。
