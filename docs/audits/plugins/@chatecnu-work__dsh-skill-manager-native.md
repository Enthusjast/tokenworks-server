# @chatecnu-work/dsh-skill-manager-native 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-skill-manager-native/` 下的 `package.json`、`lib/index.js`、`lib/core.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`locale/zh.json`、`locale/en.json`。产品文件与仓库 `EduWork/dsh-plugins/skill-manager-native/lib/` 逐字节一致（5 个 `lib/*.js` 全部 `diff -q` 相同），行号可直接对照两组目录。本包**没有自定义界面**：技能面板、创建弹窗、删除确认都渲染在 `@eduwork/workbench-native` 里（该包另有报告），本文界面一节只记录与技能管理直接相关的跨包事实，跨包坐标用 workbench 源码 `EduWork/dsh-plugins/workbench-native/src/client.ts`。

**装配现状**：`composition.json` 第 0 组（数组下标，下同）以 `eduwork-skill-manager-native` 挂载本包；它只注册一个 Typert 远程服务 `skillManager`，通过 `ctx.remote.$mount` 供客户端调用（`workbench-native/src/client.ts:317`）。个人技能根目录是 `$DSH_HOME/skills`，与 DSH 官方 `@deepseek-ai/dsh-skill-filesystem` 的用户技能根目录一致（该包 `lib/index.js:171` 的 `join(this.dshHome, "skills")`），因此新建/导入的技能会进入 Agent 的技能清单。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:7-36` | 只暴露 4 个方法：`list`、`create`、`importDirectory`、`trashPersonalSkill`，用 `Remote(method)` 标记为可远程调用（`lib/index.js:31-36`）；不注册工具、命令、子代理、钩子，模型无法直接调用。参数同时受 Typert 严格 codec（`lib/typert-schemas.js:28-35` 的 zod schema）和 `core.js` 自身校验约束 | 无需修改 |
| 说明 | `lib/core.js:11`、`177` | 无网络、无 `child_process`、无 `eval`/`new Function`/远程代码/自动更新/`npm install`。YAML 用 `yaml@2.9.0` 解析，限 `maxAliasCount: 20`，输入 `SKILL.md` 上限 256 KiB（`lib/core.js:16`） | 无需修改 |
| 说明 | `lib/core.js:30-38`、`230-237` | 所有写入限于 `$DSH_HOME/skills`、`$DSH_HOME/.skill-staging`、`$DSH_HOME/.skill-trash`；`containedPath()` 用 `resolve`+`relative` 拒绝 `..`、绝对路径与空前缀。`DSH_HOME` 未设置时构造函数直接抛错（`lib/core.js:31-33`），不会静默落到 `process.cwd()` | 无需修改 |
| 说明 | `lib/core.js:13-14`、`202-208` | 技能名限制 `^[a-z0-9]+(?:-[a-z0-9]+)*$`、≤64；名称同时是目录名，正则堵死了路径穿越与 `.system`（正则不允许前导点）。创建/导入都先写 staging、再 `rename` 到目标，目标已存在时报 `skill_exists` 而不覆盖（`lib/core.js:136-163`） | 无需修改 |
| 说明 | `lib/core.js:72-87`、`239-266` | 导入：`sourcePath` 必须是绝对路径的普通目录，拒绝符号链接与非普通文件，深度 ≤12、文件 ≤256、总字节 ≤32 MiB；目标侧用 `COPYFILE_EXCL` 防止覆盖 | 无需修改 |
| 说明 | `lib/core.js:89-111` | 删除用 `rename` 移到 `.skill-trash/<name>-<ts>-<uuid>`，是**可恢复**的移入回收区，没有永久删除接口；同名多定义时拒绝删除（`skill_ambiguous`） | 无需修改；界面需说明“如何恢复”（见界面一节） |
| 低 | `lib/core.js:72-86`、`239-266` | `importDirectory` 的路径完全来自客户端 RPC，Host 无法确认它是用户在系统目录选择器里选的（`workbench-native/src/client.ts:101-106` 只是调用方约定）。任何已连接的客户端都能传任意绝对目录，只要该目录里有一个 frontmatter 合法的 `SKILL.md`，该目录下**所有普通文件**都会被复制进个人技能目录 | 在 Host 侧加来源凭证（一次性 token）或限制在用户主目录/工作区内；至少把“复制整个目录”的提示写进界面（“会复制该文件夹内全部文件”） |
| 低 | `lib/core.js:247-264` | `lstat` 判为普通文件后直接 `copyFile`（跟随符号链接），两步之间没有任何再校验，存在 TOCTOU：本机同用户进程可在这段时间把文件换成指向别处的链接，使导入把外部文件读进技能目录 | 用 `O_NOFOLLOW` 打开后复制，或复制完成后再对目标做一次 `lstat` 校验；单机个人使用风险低，若将来支持多人/共享目录需先修 |
| 低 | `lib/core.js:186-193` | `parseSkillMarkdown` 只拦旧字段 `modelInvocable`/`userInvocable` 与两个布尔字段，frontmatter 的其它键原样接受；`description` 会进入模型可见的技能清单。也就是说“导入第三方技能 = 把对方的说明与指令文本注入提示词”，这是功能本身，但界面没有提示 | 导入/创建弹窗加一句“技能说明与指令会提供给智能体”；批量导入场景再考虑来源提示 |
| 说明 | `lib/core.js:30`、`41`、`68`、`100` | 目录 `0o700`、文件 `0o600`；`list()` 跳过 `.system`，解析失败的 `SKILL.md` 静默忽略，与 Agent 侧有效目录保持一致 | 无需修改 |
| 待确认 | `lib/index.js:14-28` | 4 个方法没有额外的用户/会话归属校验，谁能调用由 DSH 远程层决定。个人技能目录是**本机用户级**（不是按学工号隔离），多人共用同一 macOS 账户时彼此可见 | 确认校内“一人一机一账户”的假设；若存在共用账户场景，需按用户隔离目录（见“本校简化”） |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：均无；只注册 `skillManager` 远程服务与 4 个 `Remote` 方法。
2. 网络：无。
3. 文件系统/子进程：读写 `$DSH_HOME/{skills,.skill-staging,.skill-trash}`；路径不能由模型控制，只能由客户端 RPC 传入（见上表“低”）；无子进程。
4. 凭据：不读环境变量（除 `DSH_HOME`）、凭据存储、ID Token；错误信息里只出现技能名和目录语义，不含路径以外的敏感值。
5. 动态代码：无。
6. 客户端：本包无客户端 JS。技能 `description`、名称由 workbench 以 React 文本渲染（`workbench-native/src/client.ts:181-190`），未见 `innerHTML`。
7. 数据边界：不写回会话、不发第三方；写入仅限个人技能目录，删除可恢复。

看过的文件：`package.json`、`lib/index.js`、`lib/core.js`（全文）、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`locale/zh.json`、`locale/en.json`；对照 `product/composition.json` 第 0 组、`@deepseek-ai/dsh-skill-filesystem/lib/index.js:83,154-176`、`@deepseek-ai/dsh-typert-protocol/lib/index.js:326-400`、`EduWork/dsh-plugins/workbench-native/src/client.ts`。

## 界面一致性

本包无自有界面（无设置页、无弹窗、无 `client.js`），`locale/*.json` 只有 `meta.title`/`meta.description`。技能管理界面全部由 `@eduwork/workbench-native` 渲染；下列问题记在跨包坐标上，供该包报告合并，不重复计分。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `workbench-native/src/client.ts:21-38` | 按钮、输入框、开关、弹窗全部自绘：`buttonStyle`/`primaryStyle` 是内联样式对象，`panelStyle` 是手写的固定定位遮罩 | 用 `@deepseek-ai/dsh-client-ui-primitives` 的 Button/Input/Switch/Modal | 迁移到 primitives；workbench 已有该依赖 |
| `workbench-native/src/client.ts:24`、`29`、`33` | 硬编码颜色：遮罩 `rgba(32, 24, 21, 0.30)`、阴影 `rgba(61, 35, 31, .18)`、`color: 'white'`，颜色常量还带 `#9f2636`/`#fffaf7` 等 fallback | 只用 `--dsw-alias-*`，深浅色都要可用 | 去掉具体色值 fallback，遮罩/阴影用 elevation/overlay token；当前深色主题下遮罩与阴影偏暖色 |
| `workbench-native/src/client.ts:183-186` | 技能开关是 `<button role="switch">` + `aria-checked`，文案直接写「已开启/已关闭」 | 用 primitives `Switch`；开关切换即保存 | 换 `Switch`；现在是自绘按钮，焦点环、按下态与 DSH 其它页面不一致 |
| `workbench-native/src/client.ts:146-147` | 页面标题 `20px/28px`（standalone 时是 `h1`，设置页内是 `h3`），说明 `13px/1.6` | 设置页不画大标题；说明 `12px/18px`、`label-secondary` | 设置页内的分支去掉大标题，只留一句 12px 说明 |
| `workbench-native/src/client.ts:188` | 技能说明 `minHeight: 38`、`fontSize: 12`、`lineHeight: 1.55` | 说明 12px/18px | 行高改 18px；`minHeight` 预留高度避免开关时移位，这一点做得对 |
| `workbench-native/src/client.ts:218`、`257` | 弹窗里有英文小标题「PERSONAL SKILL」「REMOVE PERSONAL SKILL」，其余全中文 | 文案中英跟随界面语言，不混排 | 改成中文字样或按语言切换 |
| `workbench-native/src/client.ts:181` | 每张卡片显示 `code` 形式的技能标识 `meeting-helper` | 避免内部字段名 | 标识可保留作副标题，但要配中文名（现在 `strong` 已显示中文名，可接受，标为提示） |
| `workbench-native/src/client.ts:257-262` | 删除确认文案写「保留在本地回收区」，但全应用没有打开回收区/恢复的入口 | 破坏性操作要能兑现承诺 | 补「打开回收文件夹」或改为「可从 <路径> 手动恢复」，路径用界面文案而非内部变量 |
| `locale/zh.json` | `meta.title`「个人技能管理」 | 与面板「技能」叫法一致 | 统一为「技能」或在面板里用「个人技能管理」 |

未截图（未运行应用）。

## 本校简化

- 可预填：技能根目录固定为 `$DSH_HOME/skills`，用户不需要知道也不需要选择；`DSH_HOME` 由桌面启动器给出。安装包不应暴露该路径（当前界面没有暴露）。
- 可从登录信息获得：无。个人技能是本机用户级数据，不与统一身份绑定。
- 用户剩余步骤：创建时填「技能标识 / 用途说明 / 工作指令」（标识是给模型看的短名，可考虑用中文标题自动生成）；导入时选择一个含 `SKILL.md` 的文件夹。
- 可选的本校化（待确认）：若将来要按学工号隔离，不能简单改成 `$DSH_HOME/skills/<学工号>/`——`@deepseek-ai/dsh-skill-filesystem` 会把 `skills/` 下每个子目录当作一个技能目录来找 `SKILL.md`。需要同时把技能 Provider 的根目录改成 `$DSH_HOME/users/<学工号>/skills` 这类位置，并评估与 `tokenworks` 内置技能目录的关系。

## 结论

可以内置：Host 侧代码干净（无网络、无子进程、无动态代码，路径受限、删除可恢复、参数双端校验）；建议收敛导入路径来源与 TOCTOU，并把技能面板的控件/配色按界面规范迁移（在 workbench 侧完成）。
