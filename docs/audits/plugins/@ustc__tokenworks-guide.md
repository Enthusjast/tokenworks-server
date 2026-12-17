# @ustc/tokenworks-guide 0.0.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读对象：产品目录 `product/d/node_modules/@ustc/tokenworks-guide/`（`lib/index.js`、`lib/serve.js`、`lib/client.js`、`src/client.ts`、`src/tour.ts`、`guide/index.html`、`guide/images/`、`locale/`、`test/`、`package.json`、`build.mjs`），与源码目录 `TokenWorks/edition/plugins/tokenworks-guide/` 比对。
引用格式：`lib/index.js`、`lib/serve.js` 未压缩（17、64 行），直接引用产品行号；客户端 `lib/client.js` 是单行产物，引用随包源码 `src/client.ts`、`src/tour.ts`（与源码目录逐一 `diff` 相同，已在产品 `lib/client.js` 里核对同一逻辑：`allow-popups-to-escape-sandbox`、`eduwork-user-guide`、`dangerouslySetInnerHTML`/`__html` 各命中一次）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 未发现 | lib/serve.js:8；guide/index.html 全文 | 教程内容来自随包资源，不从网络取：`GUIDE_ROOT = fileURLToPath(new URL('../guide/', import.meta.url))`（:8），正文是 `guide/index.html`；页面里没有 `<script>`、`<link>`、`@import`、`<iframe>`、`<base>`、`javascript:`，只有两张本地图 `images/home-*.webp`（:223-224）。`test/serve.test.mjs:37-42` 断言了「不加载网络资源、外链一律 `target="_blank"`、`src` 只允许 `images/`」。 | 无。 |
| 说明 | lib/serve.js:19-30 | 路径解析是白名单式：`decodeURIComponent` 包了 `try/catch`（:22）；拒绝空、`\0`、反斜杠、不以 `/` 开头（:24）；`normalize` 后逐段拒绝 `..` 与点开头（:26）；扩展名只放行 `.html/.css/.webp/.png/.svg`（:27、:10-16）；`join` 后再校验 `startsWith(root + sep)`（:28-29）。**不看符号链接**：`readFile` 会跟随 `guide/` 内的软链，`startsWith` 判断不覆盖这种情况。当前随包 `guide/` 只有 `index.html` 与两张 webp，无软链。 | 若以后往 `guide/` 加文件（尤其由脚本生成），加一次 `fs.realpath` 再比根目录；否则现状可接受。 |
| 说明 | lib/serve.js:55-61 | 响应头有 `X-Content-Type-Options: nosniff` 与 CSP `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'`。`script-src` 未列出 → 被 `default-src 'none'` 挡死，页面本来也没有脚本；`style-src 'unsafe-inline'` 是必要的（样式内联在 `<head>`）。CSP 里没有 `base-uri` 与 `form-action`（`object-src` 已由 `default-src` 覆盖）。 | 补 `base-uri 'none'; form-action 'none'`——顺手一行，防止将来有人往正文里加 `<base>` 或表单。 |
| 说明 | lib/serve.js:33-36 | `withTheme` 用 `String(body).replace(/<html\b/i, ...)` 把主题写进 `<html data-theme>`，值只接受 `light`/`dark`（:34 `if (theme !== 'light' && theme !== 'dark') return body`），`test/serve.test.mjs:44-50` 还断言了 `'"><script>'` 这种注入串被原样返回。 | 无。 |
| 说明 | src/client.ts:19、48、56、106 | 客户端有三处 `innerHTML` / `dangerouslySetInnerHTML`：`bar.innerHTML = SVG(BOOK)`（:48）、`close.innerHTML = SVG('M6 6l12 12M18 6L6 18')`（:56）、账户菜单条目的 `dangerouslySetInnerHTML: { __html: SVG(BOOK) }`（:106）。三者喂的都是本文件里的常量路径（:18-19），**不含任何用户/模型输入**，没有注入面；`innerHTML` 在这里只是为了省掉 `createElementNS`。 | 无安全问题。primitives 没有合适的「书」图标，可复用 `IconDeliverDocRegular`，或把这段 SVG 抽成一个常量组件（现状也可接受）。 |
| 说明 | src/client.ts:63-67 | 教程用 `<iframe>` 承载：`sandbox="allow-popups allow-popups-to-escape-sandbox"`，**没有** `allow-scripts`、`allow-same-origin`。教程页无脚本，`allow-popups-to-escape-sandbox` 是为了让外链（git.ustc.edu.cn、mail.ustc.edu.cn、下载地址）在系统浏览器/新窗口里正常打开；这些外链在 `guide/index.html:169、178-180、183、214、400、472` 全部带 `target="_blank" rel="noopener noreferrer"`。 | 无。 |
| 说明 | src/client.ts:34-86 | 面板是手写 DOM 挂在 `document.body` 上（账户菜单收起会卸载条目，所以不能挂在 React 树里，:2 注释）。`aria-modal="true"`（:37）但没有焦点陷阱：只做了 `close.focus()`（:86）与 `previous?.focus?.()` 还原（:72、:79），Tab 仍能走到面板外。Esc 在捕获阶段拦下（:74）且只在面板打开时监听。 | 用 primitives `Modal`（自带焦点圈定与 Esc 处理），或至少加一圈 `keydown` 循环焦点 + 背景 `inert`。 |
| 说明 | src/tour.ts:21-28、40-44、56-106 | 引导定位靠 DSH 的 DOM：`findByText` 按文本精确匹配（`['新会话','New Session']` 等）、`composerInput` 取最宽的 textarea/contenteditable、`[aria-label="打开右侧边栏"]`、`[data-tokenworks-account]`（:100、:106）。这些不是公开接口，DSH 升级会失效——失效时卡片居中、不挖亮（:194-205），不会指错位置。README 已把「升级后走一遍引导」写成复查项。 | 无（已记录）。可以把引导步骤的 selector 集中成一张表并加一个开发期的自检脚本。 |
| 说明 | src/client.ts:101 | 打开教程前用 `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))` 收起账户菜单——依赖 DSH 菜单「Esc 收起」的内部行为。 | 优选公开的收起 API；拿不到就保留并在 DSH 升级时复查。 |
| 未发现 | lib/index.js 全文（17 行） | 宿主端只做两件事：隐藏本插件的配置表单（`settings.configure({ auto: false })`，:15）与注册只读路由（`ctx.webServer.register({ kind:'prefix', path: ROUTE, handler })`，:16）。无命令、无工具、无子代理、无网络出口、无 `fs` 写、无 `child_process`、无凭据、无 `eval`、无自动更新。`Config` 只有一个 `tourSeen`（volatile，:9-11）。 | 无。 |
| 说明 | src/tour.ts 全文；src/client.ts:148-154 | 引导只往设置里写一个布尔：`form.set('tourSeen', true)`（`client.ts:151`），失败吞掉（`.catch(() => {})`）。无浏览器存储、无 `innerHTML`（卡片文字全走 `textContent`，`tour.ts:214-215`）、无网络。 | 无。 |

看过的文件：产品 `lib/index.js`、`lib/serve.js`、`lib/client.js`、`src/client.ts`、`src/tour.ts`、`guide/index.html`、`guide/images/home-light.webp`、`guide/images/home-dark.webp`、`locale/zh.json`、`locale/en.json`、`package.json`、`build.mjs`、`test/serve.test.mjs`、`test/client.test.mjs`、`test/tour.test.mjs`；源码目录同名文件。
截图核对：两张教程截图里的账户名都已打码（左下角是模糊块），没有出现邮箱、学号或 Token；`home-dark.webp` 里可见「校园网」绿点与「公测版」标签，均属正常界面元素。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| src/client.ts:34-45、52-60 | 教程面板自绘：遮罩 `div` + 面板 `div` + 自写「关闭」按钮（32×32，`border:none;background:transparent`，无 hover 态）+「重新播放引导」按钮（拼 `border:.5px solid var(--dsw-alias-border-l4)`）。 | 弹窗用 primitives 的 `Modal`，按钮用 `Button`。 | 换 `Modal` + `Button`；如果 `Modal` 的尺寸/圆角不合适，至少把两个按钮换成 `Button`（`variant="outline"`）。 |
| src/client.ts:41、45、60、68 | 硬编码色/尺寸：遮罩 `rgba(0,0,0,.42)`（:41）、面板 `background:var(--dsw-alias-bg-base,#fff)` 带 `#fff` 回退（:45）、关闭按钮 `transparent`、`iframe` 底色 `dark ? '#12161d' : '#fff'`（:68）、`box-shadow:0 18px 60px rgba(0,0,0,.28)`（:45）。 | 只用 `--dsw-alias-*`，深浅色都要检查。 | 遮罩与阴影保留（属弹窗本体），把 `#fff`/`#12161d` 回退换成 `var(--dsw-alias-bg-base)` / `var(--dsw-alias-bg-layer-1)`；`iframe` 的深色底应改成面板同色变量，避免切主题时出现白闪。 |
| src/client.ts:90-106 | 账户菜单条目自拼样式（`item` 对象 + `onMouseEnter`/`onMouseLeave` 手改 `background`，:104-105），与 `tokenworks-bootstrap` 的 `menuItem` 对齐（:89 注释）。 | 控件用 primitives；primitives 有 `MenuItemButton`。 | 用 `MenuItemButton`，省掉手写 hover。若担心和 bootstrap 菜单的间距不一致，先把两处都换成 primitives。 |
| src/tour.ts:157-186、221-223 | 引导卡片与按钮也是手写 DOM：遮罩 `rgba(8,12,20,.58)`（:157）、卡片 `rgba(0,0,0,.28)` 阴影（:164）、主按钮用 `--dsw-alias-state-business-primary` 填充（:178）、按钮 `padding:5px 12px`、`font-size:13px`。 | 控件用 primitives；按钮字号/高度与设置页一致。 | 引导是一次性遮罩层，手写 DOM 可接受（要绝对定位与挖亮），但按钮尺寸建议对齐 `Button` 的 `size="sm"`，并把 `rgba` 遮罩改为 `--dsw-alias-bg-overlay` 一类的半透明别名。 |
| guide/index.html:11-36 | 教程页有自己的调色板（`--ink/--paper/--blue/warn` 等写死十六进制，:11-25；深色在 :27-36 与 `[data-theme="dark"]` 各一套），字体用系统 Noto/PingFang 栈（:22-24），不跟 `--dsw-alias-*`。深浅色由服务端写入的 `data-theme` 与 `prefers-color-scheme` 共同决定，逻辑正确（`:root:not([data-theme="light"])` 保证应用浅色时不被系统深色覆盖）。 | 颜色只用 `--dsw-alias-*`。 | 这是一份独立的离线文档页，自带调色板有其合理性，不强求接 alias；但至少要保证深色下的正文对比度与「公测版」提示条观感——**待确认**（未运行应用，建议在浅/深两色下各看一次）。若要与应用统一，可把 `--blue` 映射到 `--dsw-alias-brand-primary`。 |
| src/client.ts:16-56；src/tour.ts:46-108 | 文案中英双语，跟随 `<html lang>`（`uiZh`，:16）；引导 9 步每步都有中英两版；按钮「跳过/上一步/下一步/完成」随语言切换（`tour.ts:182-185`）。 | 中英双语、跟随界面语言。 | 无。 |
| src/client.ts:74、81-82 | 交互：Esc 关闭、点面板外关闭、关闭后焦点还原；引导里 ←/→ 切换、Esc 跳过（`tour.ts:244-248`）。 | 交互不悬空、键盘可用。 | 无。唯一缺口是焦点陷阱（已在安全表记录）。 |

界面部分未截图（未运行应用）。

## 本校简化

- 可预填：几乎不需要配置——教程正文与截图都在包里（`guide/`），引导状态只有 `tourSeen` 一个 volatile 布尔（`lib/index.js:9-11`），首次登录后自动播放一次、看完或跳过即写入（`src/client.ts:122-146`、`src/tour.ts:229-236`），之后不再自动出现；「重新播放引导」在面板右上角（`src/client.ts:57-61`）。发行清单里 config 为空（产品 `composition.json:306-310`）。
- 可从登录信息获得：无——教程与引导都与账号无关。可选做法：`watchFirstRun` 已经用 `[data-tokenworks-account="signed-in"]` 判登录（`src/client.ts:116、131`），说明「已登录」这一状态可得；但不必按身份区分内容。
- 用户剩余步骤：没有必需步骤。想重看教程：账户菜单「使用教程」或窗口「应用」菜单（macOS 为应用菜单）→「使用教程」；想重看引导：教程面板右上角「重新播放引导」。
- 内容维护（非用户步骤）：教程正文直接改 `guide/index.html`，截图放 `guide/images/` 并以相对路径引用；新增截图要先遮挡姓名、学号等个人信息（这次抽查的两张已打码）。

## 结论

可以内置：宿主路由是只读白名单式静态文件服务（带 nosniff 与 `default-src 'none'` CSP），正文全部来自随包资源、无远程加载、无脚本，外链都带 `rel="noopener noreferrer"`，客户端三处 `innerHTML` 只喂常量 SVG，未发现安全面问题；界面建议把教程面板换成 primitives 的 `Modal`/`Button` 并补焦点陷阱、把 `#fff`/`#12161d` 回退换成 alias。
