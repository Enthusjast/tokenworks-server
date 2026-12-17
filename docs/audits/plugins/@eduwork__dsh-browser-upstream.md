# @eduwork/dsh-browser-upstream 0.1.0

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-browser-upstream/`（行号相对该目录）。装配位置：`composition.json` 第 105–109 行，`{"id": "eduwork-browser", "name": "@eduwork/dsh-browser-upstream", "config": {}}`。该包没有 `dsh.client`、没有 `./client` 导出，纯 Host 侧插件。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:11` | 只注册一个终点守卫与两个钩子：`ctx.tools.guard(...)`、`tools/pre-execute`、`tools/post-execute`；不新增工具。工具集全部来自上游 `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`（`lib/index.js:14`） | 无需修改 |
| 说明 | `lib/permission.js:24` | 最危险的工具被单独拦住：`browser_run_code_unsafe` 在非 `danger-full-access` 下一律 deny（文案 `:25`）。这是唯一能执行任意宿主代码的浏览器工具 | 无需修改 |
| 说明 | `lib/permission.js:29` | 所有带 URL 的调用先过 `normalizeURL`：只允许 http(s)、拒绝内嵌账号密码（实现见 `@chatecnu-work/dsh-tool-browser/lib/core.js:94-95`），失败即 deny | 无需修改 |
| 说明 | `lib/permission.js:44` | 私网判定基于**解析后的地址**而非主机名文本：`resolvesToPrivateTarget` 会做 DNS 查询，解析失败/超时（3s）按私网处理（`core.js:115-132`），并覆盖 IPv4 特殊段与 IPv6 非 `2000::/3`（`core.js:13-20`、`:62-71`）；单标签主机名、`*.lan`/`*.local` 等直接算私网（`core.js:103-108`） | 无需修改 |
| 说明 | `lib/permission.js:89` | 私网页面漏出的二次防线：响应里报告的任何私网页面若未被本会话批准，结果被 `kind: 'block'` 扣留，并把 `unapprovedPage` 记下来让后续只读工具重新询问（`:93-95`、`:52`）。代码注释与单测（`test/permission.test.mjs:48-60`）都覆盖了重定向/重新解析/点击落入三类场景 | 无需修改 |
| 中 | `lib/permission.js:67` | 结果扣留完全依赖上游 MCP 的文本格式：用正则匹配 `- Page URL: <url>` 与 `- <i>: [title](<url>)`。上游一旦改文案，`reportedPages` 返回空数组，`:97` 直接 `next()` 放行，安全控制在无任何报错的情况下失效。现有单测用的是手写样例（`test/permission.test.mjs:14`、`:55`），同样的格式改动不会让测试失败 | 改为消费 MCP 的结构化字段（如有），或在装配时对真实 MCP 输出做一次契约断言；至少在打开页面后校验「本次响应确实报告了 URL」，否则按「未知页面」询问 |
| 低 | `lib/permission.js:51` | 只读工具（snapshot/console/network_requests/wait_for）在「已知当前页不是未批准私网页」时静默放行。`unapprovedPage` 由页面 URL 文本推断，页面内容里伪造一行 `- Page URL: https://public/ (current)` 也可能把它清空（待确认，未实测） | 让只读工具在 `unapprovedPage` 处于「未知」状态时也询问一次，而非仅在确认公开时放行 |
| 低 | `lib/permission.js:5` | `fullAccess` 为真时三处控制同时失效：不询问私网导航（`:40`）、不扣留私网结果（`:84`）、允许 `browser_run_code_unsafe`（`:24`）。这是「完全访问」的既定语义，但意味着该模式下浏览器可自由读写本机/内网页面 | 在权限预设的说明里明确「完全访问 = 浏览器可访问本机与内网」，无需改代码 |
| 低 | `lib/permission.js:23` | 拒绝原因只有英文（`:23` `'Browser requires an Agent-backed session'`、`:25`、`:29` `'Browser navigation requires an HTTP(S) URL without embedded credentials'`），配置错误同样只有英文（`lib/config.js:9`、`:12`）。这些会出现在工具结果/错误气泡里 | 与 `:46`、`:54-57` 的确认文案一致，补 `displayReason.zh` 或本地化错误文案 |
| 说明 | `lib/config.js:7` | Chromium 路径只来自配置或环境变量 `DSH_MEDIA_BROWSER`，不接受模型输入，且必须是存在文件（`:8`）；`mode: 'launch'` 写死（`:13`），不会连到外部 CDP 端点 | 无需修改 |
| 说明 | `lib/config.js:11` | 工具超时默认 120s，硬性限制在 1s–300s（`:12`） | 无需修改 |
| 说明 | `lib/permission.js:44` | 私网批准以 origin 为粒度、按 Session 记忆（`:17`、`:89`）。同一 origin 的其它路径不再询问，属可接受的行为，需知悉 | 无需修改 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：不新增工具、命令、子代理；只用 guard + 两个钩子包装上游浏览器工具，参数校验由上游工具与 `normalizeURL` 承担。
2. 网络：本包自身不发请求；实际网络行为是 Chromium 打开的页面。地址来自模型/用户输入，因此设了协议白名单、凭据拒绝、私网询问与结果扣留。
3. 文件系统/子进程：只 `statSync` 检查浏览器可执行文件是否存在（`lib/config.js:1`、`:8`）；无 `child_process`（启动浏览器由上游包完成）。
4. 凭据：不读凭据存储、不碰 ID Token、不写日志；`normalizeURL` 明确拒绝 `user:pass@` 形式。
5. 动态代码：本包无 `eval`/`new Function`；`browser_run_code_unsafe` 是上游工具，已被门禁限制到 `danger-full-access`。
6. 客户端：无客户端代码（无 `dsh.client`、无 `./client` 导出）。
7. 数据边界：不写主会话；只对工具**结果**做扣留。扣留反馈文案固定，不回传被扣留的页面内容。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/permission.js`、`lib/config.js`；对照实现 `@chatecnu-work/dsh-tool-browser/lib/core.js`（`normalizeURL`、`isPrivateTarget`、`resolvesToPrivateTarget`）；单测 `EduWork/dsh-plugins/browser-upstream/test/permission.test.mjs`。

## 界面一致性

无独立界面：本包没有客户端半，不渲染设置页/弹窗/卡片，因此没有控件、颜色、字号、间距可查。用户可见文案只有权限确认理由与拒绝原因：

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/permission.js:46` | 私网导航确认理由中英双语：`zh: '允许智能体打开本机或内网中的网页'` | 文案中英双语、跟随界面语言 | 符合 |
| `lib/permission.js:54` | 交互确认理由中英双语：`zh: '允许智能体操作网页，或访问内网、本机等非公开浏览器地址'` | 同上 | 符合 |
| `lib/permission.js:23`、`:25`、`:29` | 拒绝原因、守卫原因只有英文，无 `displayReason` | 用户可见文案应双语 | 补中文；或统一走 `displayReason` 结构 |
| `lib/config.js:9`、`:12` | 启动期配置错误只有英文（`The configured Chromium is missing; restore the complete EduWork package`） | 同上 | 补中文或改为错误码 + 本地化映射 |
| 全包 | 无硬编码颜色、字号、外链 | 只用 `--dsw-alias-*`；外链 `rel="noopener noreferrer"` | 未发现 |

未截图（未运行应用）。

## 本校简化

- 可预填：已由装配固定——`config: {}` 使 `headless: true`、`mode: 'launch'`、超时 120s；Chromium 不装在用户目录，由产品包的 `desktop-resources.json` 经 `DSH_MEDIA_BROWSER` 指向随包浏览器（`lib/config.js:7`）。词元工坊发布清单无 `headless`/`executablePath` 覆盖，无需暴露给用户。
- 可从登录信息获得：与 OIDC 无关，浏览器不需要账号。
- 用户剩余步骤：无配置步骤。运行期只有安全确认：首次访问本机/内网地址时点一次「允许」，本会话内同一 origin 不再询问。这是有意保留的交互，不建议为省一步而写死放行。

## 结论

可以内置：私网判定与导航授权这套防线（解析后地址 + 结果扣留 + 全访问外的代码执行禁令）设计正确、有单测覆盖；建议随后修掉对上游 MCP 文本格式的强依赖（`lib/permission.js:67`）并把英文拒绝文案改成双语。
