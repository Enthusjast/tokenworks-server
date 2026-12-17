# @ustc/tokenworks-skins 0.0.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读对象：产品目录 `product/d/node_modules/@ustc/tokenworks-skins/`（`lib/index.js`、`lib/skins.js`、`lib/client.js`、`package.json`、`locale/`、`build.mjs`）。
引用格式：客户端 `lib/client.js` 是 esbuild 压缩成 1 行的产物，行号不可用，故引用源码 `TokenWorks/edition/plugins/tokenworks-skins/src/client.ts:<行>`；已在产品文件里核对同一逻辑随包发布（`linear-gradient(135deg, …)`、`padding:"16px 0"`、`lineHeight:"22px"`、`0.5px solid var(--dsw-alias-border-l2)`、`order:10.5` 均命中）。宿主端 `lib/*.js` 未压缩，直接引用其行号。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 未发现 | lib/index.js:13-22 | 注册范围：只关掉本插件的配置表单（`settings.configure({ auto: false })`）并监听 `webserver/index-inject`；没有命令、工具、子代理、钩子、HTTP 路由、网络请求。 | 无。 |
| 说明 | lib/index.js:16-21；lib/skins.js:98-100 | 每次返回页面时向内联注入一段 `<style>`（`skinStylesheet()`）和一行 `<script>`（`skinBootScript(...)`）。脚本内容是 `document.documentElement.setAttribute(<常量>, <JSON.stringify(normalizeSkin(id))>)`，`normalizeSkin` 只放行四个白名单 id（lib/skins.js:75-77），保存值无法注入成脚本或选择器。 | 无。若将来页面启用严格 CSP，无 nonce 的内联脚本会被拦，届时改为外部脚本或由渲染层直接设属性（**待确认**当前页面是否有 CSP）。 |
| 未发现 | 全部 lib/ 与 src/ | 文件系统、子进程、凭据、动态代码：无 `fs`、无 `child_process`/`spawn`/`exec`、无 `eval`/`new Function`、无 `process.env`、无自动更新；`skin` 的落盘由核心设置服务完成（`cordis.patch.yml`，见 lib/index.js:2 注释）。 | 无。 |
| 未发现 | src/client.ts:24-30、67-74 | 客户端：只 `document.documentElement.setAttribute` 与 `document.body.style.setProperty('--tw-skin', …)`，无 `innerHTML`、无浏览器存储、无外链、无网络请求。 | 无。 |
| 说明 | lib/skins.js:9-71、83-95 | 皮肤色板是写死的十六进制（浅色/深色各一套），这是功能本体；只对 4 个白名单皮肤生效，选择器限定在 `html[data-tw-skin="…"] body`，不影响默认皮肤。`skinStylesheet()` 输出到 `<style>` 文本，值来自本文件常量而非用户输入，无注入面。 | 无（属功能设计）。 |
| 说明 | src/client.ts:27-30 | 为让 Windows 标题栏按钮跟着换色，在 `<body>` 上写 `--tw-skin`，依赖 DSH 预加载脚本「监听 body 的 style」这一约定（注释所述）。 | 该约定属 DSH 内部行为，DSH 升级时复查；若预加载脚本改了监听方式，标题栏会滞后到下一次变化。 |

看过的文件：`lib/index.js`、`lib/skins.js`、`lib/client.js`、`src/client.ts`、`build.mjs`、`package.json`、`locale/zh.json`、`locale/en.json`，以及 `edition/distribution.json` 中的 tokenworks-skins 条目。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| src/client.ts:3；36-48、60-64 | 只 import `react`：四个配色选项是自绘 `<button>`（`cube` 样式 + `Swatch` 渐变圆点），选中态自己拼 `selected` 样式。 | 控件一律用 primitives 的 SegmentedControl/Button。 | 改用 `SegmentedControl` 或 `Button`（`variant="outline"`），色块保留为图标；同时把 `@deepseek-ai/dsh-client-ui-primitives` 加进 `build.mjs:20` 的 `external`（核心 `EduWork/scripts/prepare-pinned-dsh-product.mjs:68` 已含该包，不会打包副本）。 |
| src/client.ts:41 | 选中态用 `--dsw-alias-bg-module-platform` + `--dsw-static-neutral-bluish-400`（static 变量，不随强调色与皮肤变化，四套皮肤下选中框都是同一种灰）。 | 只用 `--dsw-alias-*` 变量。 | 选中边框改用 `--dsw-alias-brand-primary-new-colorprimary-new-color`（皮肤已覆盖该变量，lib/skins.js:16/36/56）或现有 alias。 |
| src/client.ts:33 | 标题 `fontSize: 14, lineHeight: '22px'`。 | 标题 14px/20px。 | 改为 20px。 |
| src/client.ts:32 | 设置行 `padding: '16px 0'`、`borderBottom: '0.5px solid var(--dsw-alias-border-l2)'`。 | 16px 上下内边距、`.5px solid var(--dsw-alias-border-l2)`、最后一行不画线。 | 内边距与分隔线符合；该行是独立条目（`order: 10.5`，src/client.ts:75-80），若排在「通用」末尾需去掉下边线（**待确认**实际顺序）。 |
| src/client.ts:36-40 | 选项卡片 `flex: 1 1 140px`、`padding: '9px 12px'`、字号 14/22，四张一行。 | 与原生设置行样式一致。 | 与同页「外观」卡片（README 称两者同样式）核对高度、圆角与内边距，避免两行并排时高度不齐（**待确认**原生外观卡片尺寸）。 |
| src/client.ts:6、57-64 | 结构上注册为独立的 `settings.general.item`（id `tokenworks-skin`），不是「外观」行内部的一块；README 写的是「在「外观」下的「配色」行」。 | 位置与说明一致。 | 核对实际渲染位置：若显示为「外观」之外的一行，改 README 说法或改为外观行的子项。 |
| src/client.ts:52-56 | 点选即切换并保存（`applySkin` 先改属性再 `form.set`，失败回滚到已保存值）。 | 开关/选择类即改即存。 | 符合，无需改。 |
| src/client.ts:18、52、58-64；lib/skins.js:10-52 | 中英双语（`配色 / Color scheme`、`DSH 原版 / DSH Original`、`科大蓝 / USTC Blue`、`眼镜湖青 / Lake Teal`、`樱花粉 / Sakura`），跟随 `<html lang>`。 | 中英双语、跟随界面语言、叫法一致。 | 无。 |

界面部分未截图（未运行应用）。

## 本校简化

- 可预填：默认皮肤。现状 `DEFAULT_SKIN = 'default'`（lib/skins.js:5），发行清单 `config` 为空（`edition/distribution.json` 的 tokenworks-skins 条目），新装用户看到的是「DSH 原版」。建议把发行清单 `config` 写成 `{ "skin": "ustc-blue" }`（`skin` 是 volatile 字段，lib/index.js:9-11），首次启动就是科大蓝，仍可在设置里改。
- 可从登录信息获得：无——皮肤与本机绑定（保存于本机 `cordis.patch.yml`），与账号无关，不需要也不应该按身份区分。
- 用户剩余步骤：没有必需步骤（默认配色可直接用）。想换配色时：设置 → 通用 → 配色，点一次即保存生效（src/client.ts:53-56），无需重启。

## 结论

修改后内置：安全面未发现任何问题（无网络、无文件写入、无动态代码，注入的样式与脚本都受白名单约束），界面需改用 primitives 控件、修正选中态变量与标题行高，并建议把默认皮肤预置为科大蓝。
