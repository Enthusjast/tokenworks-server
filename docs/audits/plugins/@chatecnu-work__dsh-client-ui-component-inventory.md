# @chatecnu-work/dsh-client-ui-component-inventory 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-client-ui-component-inventory/`。随包的 `lib/client.js` 是 68 行的构建产物（由 `tsdown.config.ts` + `build-client.mjs` 从 `src/` 打成单行 bundle），**行号一律引用 `EduWork/dsh-plugins/client-ui-component-inventory/` 下的源码**：`src/client/index.ts`、`src/client/about.js`、`src/client/about.module.css`。产品 bundle 中已确认含 `关于`（`Components & versions`）、`origin-community`、`settings.about.brand`、`eduwork:open-updates` 等标识，与源码一致。

装配位置：`composition.json` 第 120–124 行（`eduwork-client-ui-component-inventory`）。界面：`settings.section` 里 id 为 `about`、order 100 的独立「关于」页（`src/client/index.ts:268-272`）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `src/client/index.ts:268` | 只注册一个设置分区与一个 `settings.about.brand` 子插槽，不注册工具、命令、钩子；数据全部来自两个只读 Remote（`:258`、`:263`） | 无需修改 |
| 说明 | `src/client/about.js:3` | 反馈链接只预填「产品名 + 版本 + 平台 + DSH Core 版本」（`:6-10`），注释明确不把路径、配置、凭据、日志放进 URL；`release.feedbackUrl` 必须 `https://` 才采用（`:13`） | 无需修改 |
| 说明 | `src/client/index.ts:244` | 外链全部 `target="_blank" rel="noopener noreferrer"`：GitHub（`:244`）、反馈（`:245`）、上游项目（`:241`）、社区插件源码（`:219`） | 无需修改 |
| 说明 | `src/client/index.ts:89` | Remote 响应先解包再判错（`unwrap`），失败走 `role="alert"` 分支重试，不做 `innerHTML` 注入；渲染全程 `React.createElement`，无 `dangerouslySetInnerHTML` | 无需修改 |
| 说明 | `src/client/about.js:41` | 插件来源分组只读 Loader 清单：包名由 `moduleName` 推断（`:36-39`），仓库地址取自发行清单的 `plugins.community[].repository`；不含安装路径、账号或凭据 | 无需修改 |
| 低 | `src/client/index.ts:246` | 「检查更新」按钮不调用接口，而是 `window.dispatchEvent(new Event('eduwork:open-updates'))`，由另一个插件 `@eduwork/workbench-native`（其 `lib/client.js` 内 `addEventListener("eduwork:open-updates")`）接住。这是跨插件、未写进任何公开接口的 DOM 事件耦合：workbench 被停用或改名后按钮静默无反应，也没有失败提示 | 改为走 `remote.workbench.desktop('check-updates')` 之类已声明的调用，或在工作台缺席时不渲染该按钮 |
| 说明 | `src/client/index.ts:253` | `remote.$mount(componentInventoryRemote)` 挂载只读清单服务，卸载时释放（`:254`） | 无需修改 |
| 说明 | 全包 | 无 `fetch`/WebSocket/浏览器存储；无 `eval`；不写主会话 | 无需修改 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无；只有客户端插槽注册。
2. 网络：不发请求；只打开用户点击的外链（GitHub / USTC GitLab issue 表单 / 社区插件仓库）。
3. 文件系统/子进程：无（数据来自 Host 侧 `@chatecnu-work/dsh-component-inventory-native`）。
4. 凭据：不读、不显示、不写。
5. 动态代码：无。
6. 客户端：`createElement` 渲染、无 `innerHTML`、无本地存储；外链 `rel` 齐备（见上）。
7. 数据边界：只读展示；唯一交互后果是打开外部页面（用户点击后才发生）。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`tsdown.config.ts`、`build-client.mjs`、`lib/index.js`、`lib/client.js`（bundle 抽查标识）、`src/index.js`、`src/client/index.ts`、`src/client/about.js`、`src/client/about.module.css`、`locale/zh.json`、`locale/en.json`；对照 `@deepseek-ai/dsh-client-ui-theme/lib/client.js` 的 token 定义与 `composition.json`、`assembly.json` 的 `brand.product.feedbackUrl`。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `src/client/index.ts:160`、`:197`、`:246` | 三个自绘按钮：「重试」（`actionButton()` 拼 `border`/`background`/`fontSize: 12`，`:94-96`）、插件来源区「重试」（`:197`，无任何样式）、「检查更新」（复用 `.link` 的按钮外观，`:246` 内联 `fontFamily`/`cursor`）。`package.json` 的 `dsh.client.inject` 与 peerDependencies 里**没有** `@deepseek-ai/dsh-client-ui-primitives`，整页未使用任何 primitives 组件 | 控件一律用 primitives 的 `Button`/`Input`/`Switch`/`Modal` 等，不自己画 | 引入 primitives，改用 `Button`；这一条也是本包与其它设置页观感不一致的根因 |
| `src/client/index.ts:130`、`:203` | 组件卡与插件分组都是自绘的 `<details>/<summary>`（10px 圆角、自定边框与内边距），不是 DSH 的设置卡片/可展开「高级选项」 | 次要设置收进可展开区域；控件与卡片用共享样式 | 低：可用 primitives 的卡片/折叠；至少对齐 `--dsw-alias-settings-card-fill/stroke` |
| `src/client/index.ts:100` | `available: 'var(--dsw-alias-state-info-primary, #3778c2)'`：**主题没有 `--dsw-alias-state-info-primary` 这个变量**（`@deepseek-ai/dsh-client-ui-theme/lib/client.js` 只定义 `state-warn-*`、`state-error-*`、`state-success-*`、`state-business-*`、`state-idle-primary`），因此「已随包提供」状态在浅色/深色下都固定显示 `#3778c2` | 只用真实存在的 `--dsw-alias-*`，深浅色都要检查 | 改用 `--dsw-alias-state-warn-primary` 或 `label-secondary`，并删掉 fallback |
| `src/client/index.ts:174` | `dsh: 'var(--dsw-alias-state-info-primary, #3778c2)'`（同上，恒为写死蓝） | 同上 | 同上 |
| `src/client/index.ts:176` | `community: 'var(--dsw-alias-state-warning-primary, #b7791f)'`：变量名也不存在（正名 `state-warn-primary`），「内置 · 社区」标签点恒为写死 `#b7791f` | 同上 | 改为 `--dsw-alias-state-warn-primary` |
| `src/client/index.ts:81-87`、`:95` | 其余颜色写成 `var(--dsw-alias-…, #hex)` 形式并带写死回退（`#e6e6e6`、`#fff`、`#191919`、`#666`、`#888`、`#9f2636`、`#3f9b62`），填充按钮文字写死 `#fff`（`:95`）。token 存在时回退不生效，但形式上仍是写死颜色 | 不写死颜色 | 去掉回退值（`var(--dsw-alias-…)` 单独使用），按钮文字改 `label-primary-inverted` 或 primitives 默认 |
| `src/client/about.module.css:4`、`:10`、`:21-27` | 同样带写死回退（`#191919`、`#e6e6e6`、`#fff`、`#f6f6f6`、`#666`、`#9f2636`） | 同上 | 同上 |
| `src/client/about.module.css:6` | `.heading`：`font-size: 18px`，配合 `index.ts:229` 的 `h('h3', t('title'))` 画出「关于」大标题 | 设置页不再画大标题（左侧导航已有）；标题 14px/20px | 删掉这行标题，把产品名+版本作为页面首块 |
| `src/client/about.module.css:14` | 产品名 `font-size: 21px`，字号大于页面标题（18px），层级倒置 | 标题 14px/20px，说明 12px/18px | 产品名降到 14–16px，与「组件与版本」小标题对齐 |
| `src/client/index.ts:117` | 分组小标题 `h4` 用 `fontSize: 15` | 标题 14px/20px | 改 14px |
| `src/client/index.ts:118` | 分组说明 `fontSize: 11` | 说明 12px/18px | 改 12px/18px |
| `src/client/index.ts:137`、`:140` | 卡片底部版本行与展开后的元数据表都是 `fontSize: 10` | 说明/状态 12px | 10px 在 2 倍屏上过小，改 12px |
| `src/client/index.ts:134`、`:181` | 状态标签与来源标签自绘 chip（`color-mix` 背景 + 圆点），字号 11 | 控件用 primitives；状态 12px | 用 primitives 的标签/徽标组件，或至少统一到 12px |
| `src/client/index.ts:159`、`:197` | 错误态 `role="alert"`、加载态 `role="status"`（`:158`），颜色用 `--dsw-alias-state-error-primary` | 状态 `role="status"` + `label-secondary`，错误 `role="alert"` + `state-error-primary` | 符合；仅按钮需换成 primitives |
| `src/client/index.ts:126` | 依赖/使用方列表用 `join('、')` 硬拼中文顿号，英文界面也显示「、」 | 文案跟随界面语言 | 用 `Intl.ListFormat` 或按语言给分隔符 |
| `src/client/index.ts:128` | 展开详情里直接渲染 `item.metadata` 的原始键名：`chromiumRevision`、`environmentLockSHA256`、`runtimeId`、`commit` 等会原样出现在中文界面 | 不出现内部字段名；用师生熟悉的说法 | 给常用键加字典（如「Chromium 版本」「环境锁哈希」），未知键再回退原键名 |
| `src/client/index.ts:33-43`、`:67-77` | 中英字典里有整段「社区插件」管理文案（`managerTitle`、`installRegistry`、`importDirectory`、`trust`、`removeConfirm`、`operationDone`…），但组件从未引用（`apply()` 末尾注释说明安装/启停归官方插件页），属死文案 | 文案与实际界面一致 | 删除这些键，避免以后误以为存在该界面（也减少翻译维护面） |
| `src/client/index.ts:229`、`:236` | 中英双语文案齐备；`basedOn` 仅在产品名非 EduWork 时显示，词元工坊下会渲染「基于 {dsh} 和 {eduwork} 开源项目」并链到 GitHub 的 ECNU/EduWork | 文案中英双语 | 符合；但需确认校内是否愿意把「GitHub」按钮（`about.js:1` → `https://github.com/ECNU/EduWork`）留在词元工坊「关于」页，还是改指校内项目页 |
| `src/client/about.js:13` | 反馈入口在发行版里已指向 `https://git.ustc.edu.cn/wangfeng/tokenworks/-/issues/new`（`assembly.json` 的 `brand.product.feedbackUrl`），并按 GitLab 新 issue 表单预填 `issue[description]` | 外链 `rel`、可配置 | 符合；默认回退的 GitHub 模板仅在未配置 feedbackUrl 时使用 |
| `src/client/index.ts:6` | `inject` 只列 `slots`/`locale`/`remote`，未声明 primitives 依赖（与第一条同源问题） | — | 改控件时一并加依赖 |

未截图（未运行应用）：深色模式下的两处写死状态色是静态推断（token 在 `@deepseek-ai/dsh-client-ui-theme` 中不存在），建议在浅色/深色各截一张「关于」页确认。

## 本校简化

- 可预填：全部无需用户配置——产品名「词元工坊」、版本、平台、DSH 版本、组件状态来自随包清单；反馈入口已由发行版预填为校内 GitLab 新 issue 表单（`assembly.json` `brand.product.feedbackUrl`），并只带产品名、版本、平台、DSH 版本四项；插件来源分组按 `assembly.json` 的 `sourcePackages`/`externalPackages` 自动分类。
- 可从登录信息获得：本页不展示账号信息，也没有用到 OIDC。若希望「关于」页显示当前登录用户/学工号，需另外接 `@eduwork/dsh-oidc`，当前未实现（不建议为此加信息）。
- 用户剩余步骤：无。「检查更新」按钮依赖 `@eduwork/workbench-native` 在场；「GitHub」按钮的去向（校内项目页 or 公版仓库）需要产品侧拍板，这不算用户步骤。

## 结论

修改后内置：功能与安全没问题（只读、外链 rel 齐备、反馈链接只带版本信息），但界面明显偏离 2.2——整页未用 primitives、自绘三个按钮、页面上有 18px 大标题、10–11px 正文，且「已随包提供」和「内置 · 社区」两个状态用了主题里不存在的 `--dsw-alias-state-info-primary`/`-warning-primary`，深色下恒为写死颜色。
