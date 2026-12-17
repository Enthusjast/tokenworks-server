# @chatecnu-work/dsh-skill-control-native 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-skill-control-native/`（行号相对该目录；该包没有 `src/`，`lib/` 即作者源码）。纯 Host 侧插件：无 `dsh.client`、无 `./client` 导出、无 `locale/`。

**装配现状（影响结论）**：该包在 `assembly.json:196` 的 `sourcePackages` 与 `d/package.json` 的依赖里，但 `composition.json` 的三个 `insert` 组（第 0、12、18 组）**都没有它的挂载行**；全产品里只有 `@eduwork/workbench-native` 引用它——且只引用 `./core` 的纯函数（`@eduwork/workbench-native/lib/index.js:8`、`lib/skill-readiness.js:1`），没有加载它的 `apply()`。也就是说本包 `lib/index.js` 提供的「带门禁的技能 Provider」在本发行版未生效（待确认是否有运行时另路装配）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 中 | `composition.json`（无挂载行） | 门禁 Provider 未挂载，`effectiveDisabled`/凭据/能力三类过滤只作用于 workbench 的技能面板文案，不作用于 Agent 侧技能清单。具体后果：随包技能 `skills/artifact-images/SKILL.md` 声明 `metadata.artifact.capability: image-generation`，而 `composition.json:48-52` 的 `eduwork-media-openai` 是 `"providers": []`，按 `lib/core.js:41` 本应隐藏，实际会照常出现在技能列表里，用户点开才在工具层失败 | 在 `composition.json` 恢复 `{"id": "eduwork-skill-control-native", "name": "@chatecnu-work/dsh-skill-control-native", "config": {"skillDir": ...}}` 的挂载并验收；或确认由哪个 provider 承担同等过滤，再把该包从装配移除 |
| 说明 | `lib/index.js:33` | 不注册工具、命令、子代理、钩子（除只读的 `fs/observed` 观察）；只在官方 `FileSystemSkillProvider` 外层包过滤（`:35-40`），官方解析器、目录优先级、文件监视原样保留 | 无需修改 |
| 说明 | `lib/index.js:11` | 技能根目录来自插件配置或环境变量 `DSH_BUNDLED_SKILL_DIR`，不接受模型/工具输入；为空时直接抛错（`:12-14`），不会静默退化成空目录 | 无需修改 |
| 低 | `lib/index.js:18` | `customSkillDirs` 原样透传给官方 provider，本包不做 `..`/绝对路径校验（校验是否存在取决于上游 `@deepseek-ai/dsh-skill-filesystem`）。该值只来自发行版配置，不由用户或模型提供（待确认上游是否自行规范化） | 若将来允许用户目录进入配置，先在此处 `resolve` + 前缀校验 |
| 说明 | `lib/core.js:2` | 凭据引用必须是 `/^[A-Za-z_][A-Za-z0-9_]*$/`（`:10`），避免技能元数据里的任意字符串变成凭据查询目标 | 无需修改 |
| 说明 | `lib/index.js:49` | 凭据状态查询失败按「未配置」处理（`:52-54` 的 catch 注释 `fail closed`），技能被隐藏而不是被放行 | 无需修改 |
| 说明 | `lib/index.js:70` | 机构技能还要匹配 OIDC 档案：`ctx.get?.('oidcAccounts')` + `accountBindingAvailable`（`lib/core.js:29-34`），只有共享 Key 不足以启用 | 无需修改 |
| 低 | `lib/core.js:43` | 最终判定 `Boolean(binding) || ref === undefined || configuredRefs.has(ref)`：声明了 `oidcProfileId` + `runtimeBaseURL` 的技能走 `modelAuthorization()` 分支（`:30-31`）即视为可用，不再校验 `credentialRef` 是否真的配好；而 binding key（`:24`）里明明带了 credentialRef 却不参与校验 | 在 `runtimeBaseURL` 分支同时校验凭据，或把 credentialRef 从 key 里删掉，避免「看起来校验了」 |
| 说明 | `lib/index.js:113` | `fs/observed` 只在 `write`/`edit` 时调 `observeHostMutation` 刷新监视，不写文件、不删文件 | 无需修改 |
| 说明 | `lib/index.js:107` | 只监听 `settings/updated`、`settings/document-updated`、`credentials/*`、`oidc/accounts-changed` 做缓存失效；**本包不写设置**，技能启停的写入不在本包 | 无需修改 |
| 说明 | `lib/index.js:87` | 可选依赖 `artifactServices` 通过 `ctx.inject` 晚绑定；服务被移除/替换时用 `source !== imageSource` 丢弃迟到结果（`:93-98`、`:63`） | 无需修改 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无工具与命令；注册的是 skill provider（`lib/index.js:33`）与若干失效监听。
2. 网络：无 `fetch`/`http`/WebSocket；只通过服务接口问凭据与图像提供方状态。
3. 文件系统/子进程：不直接读写文件、无 `child_process`；目录交给官方 provider。文件系统相关只有 `observeHostMutation`。
4. 凭据：只调 `ctx.credentials.describe(credentialRef(ref))`（`lib/index.js:51`）取 `configured` 布尔，不取值、不记录、不外发。
5. 动态代码：无 `eval`/`new Function`/远程代码。
6. 客户端：无客户端代码。
7. 数据边界：不写主会话、不写设置；「技能启用/停用」这类写操作由 `@chatecnu-work/dsh-skill-settings-native` 的命名空间与 `@eduwork/workbench-native` 的技能面板执行，本包只读该状态。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/core.js`；对照 `composition.json`、`assembly.json:196`、`@eduwork/workbench-native/lib/index.js`、`lib/skill-readiness.js`、`product/skills/artifact-images/SKILL.md`。

## 界面一致性

无独立界面：本包不渲染任何设置页、设置行、弹窗或卡片，也没有 `locale/` 与 `meta`。用户能看到的只有它造成的**间接效果**：技能在列表里出现与否。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| 无 `locale/*.json` | 没有 `meta.title`/`meta.description`，DSH 的插件列表与「关于 → 插件来源」只能显示包名 `@chatecnu-work/dsh-skill-control-native` | 文案中英双语、不出现内部字段名 | 低：补 `locale/zh.json`、`locale/en.json` 的 `meta.title`（如「技能可用性控制」） |
| 全包 | 无硬编码颜色、字号、外链；错误信息为英文且只用于诊断（如 `lib/index.js:13` `'skill-control-native requires skillDir or DSH_BUNDLED_SKILL_DIR'`） | 同上（仅用户可见处需要） | 未发现需修改处 |
| `lib/index.js:76` | 本包决定技能是否出现在列表，但不提供「为什么不可用」的说明文案；workbench 面板用自己字典里固定的 `需要配置相应服务` 兜底（跨包） | 状态/错误说明应明确 | 待确认：多类门禁（凭据/能力/账号）在界面上无法区分，建议由 workbench 面板按原因给不同说明 |

未截图（未运行应用）。

## 本校简化

- 可预填：`skillDir` 应由发行版固定为产品的 `skills/` 目录（等价于环境变量 `DSH_BUNDLED_SKILL_DIR`，`:11`），用户不可见；`providerName` 默认 `filesystem`（`:17`）无需暴露。
- 可从登录信息获得：机构技能的可见性绑定统一身份：`metadata.eduwork.oidcProfileId`（`:72`）与运行时地址 `metadata.eduwork.runtimeBaseURL`（`:21`），由 `@eduwork/dsh-oidc` 的 `oidcAccounts` 状态判定，用户不需要填写任何东西。
- 用户剩余步骤：无配置步骤。技能的开关由用户在「技能」面板自己决定（默认值来自 `dsh-skill-settings-native` 的 `defaultDisabled`），与登录信息无关。

## 结论

修改后内置：代码本身干净（无网络/无写操作、凭据只取布尔、缺状态时 fail-closed），但它在当前装配里没有被挂载，`metadata` 声明的能力门禁对 Agent 不生效，需先恢复挂载或确认替代者，再定稿。
