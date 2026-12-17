# @eduwork/notifications 0.1.0-dev.1

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/notifications/`（实际随包发布文件，行号相对该目录）。装配位置：`composition.json` 第 30–34 行，`{"id": "eduwork-plugin-notifications", "name": "@eduwork/notifications", "config": {}}`。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:23` | 只注册 Host 侧服务与设置命名空间，不注册命令、工具、子代理；挂接的是 `loader/volatile-update` 与 settings watch，不是工具钩子 | 无需修改 |
| 说明 | `lib/registry.js:7` | 全部入参有校验：`id` 走 `/^[a-z0-9][a-z0-9._-]{0,95}$/`，`text()` 限制长度并拒绝控制字符（`:8`），`target` 序列化后上限 4096 字节（`:12`） | 无需修改 |
| 说明 | `lib/registry.js:73` | 容量有界：来源上限 16（`SOURCE_LIMIT`）、单来源队列 200（`SOURCE_QUEUE_LIMIT:5`）、历史 1000（`:6`），溢出只丢展示记录，不改业务数据 | 无需修改 |
| 低 | `lib/index.js:16` | 回退分支 `config.events.get()` 对普通对象调用 `.get()`：当 `ctx.settings.register` 不存在（`scope` 为 null）时会抛 `TypeError: config.events.get is not a function`，插件构造失败。当前基线有 `settings.register`，此分支为死代码但仍是隐患 | 改为 `config.events ?? {}`，或显式 `Array.isArray(...)` 判断 |
| 低 | `lib/index.js:15` | `ctx.settings.configure({ auto: false })` 在没有 `settings.register` 的旧运行时上被无条件调用，作用域是否为整服务未在代码中体现（待确认） | 加注释说明影响范围，或改为只关闭本命名空间 |
| 低 | `lib/registry.js:68` | `scope`（≤256 字符）由调用方传入且不做内容校验，本包不阻止业务插件把邮箱/令牌塞进 scope；协议文档 `docs/PLUGIN_NOTIFICATIONS.md:47` 只写了「不放 token、邮箱或密码」，代码层无强制 | 在 `register()` 拒绝含 `@`、`:` 等明显标识符形态的 scope，或保留文档约束并在协议文档标注为调用方责任 |
| 说明 | `lib/registry.js:114` | `transport.ready()` / `flush()`（`:126`、`:137`）没有超时，桌面桥无响应时 `publish` 会一直挂起；取消依赖 `pending`/`signal` 判定，不会写坏记录，但调用方会拿到永不结算的 Promise（待确认桌面桥是否自带超时） | 给 transport 调用加超时并返回 `delivery: 'none'` |
| 说明 | `lib/registry.js:89` | 通知键用 `sha256(source, scope, generation, id)` 截断生成，不含明文 id，避免把业务标识暴露给渲染层 | 无需修改 |
| 说明 | 跨包（不在本次范围） | **本包没有本地 HTTP 端口、没有监听、没有令牌**。桌面投递的本地 HTTP 桥与 `Bearer` 令牌在 `@eduwork/desktop-services`（`lib/index.js:74` 起逐条 `authorization: 'Bearer ' + nativeBridge.token`），本包只通过 `registry.transport` 被动接收 | 复审时把 `@eduwork/desktop-services` 的端口/令牌单独作为对象审读 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无。仅 Cordis 服务 `notifications`（`lib/index.js:10`）与客户端服务 `notificationActions`（`src/client.ts:3`）。
2. 网络：无 `fetch`/`http`/WebSocket/DNS，包内不存在任何 URL 或端口常量（全包检索 `http|port|token|listen|WebSocket` 命中项均为注释与标识符）。
3. 文件系统/子进程：无 `fs`、无 `child_process`；只用 `node:crypto` 的 `createHash`/`randomUUID`（`lib/registry.js:1`）。
4. 凭据：不读环境变量、不读凭据存储、不接触 ID Token。日志只记 `error.message`（`lib/index.js:17`），不记通知正文。
5. 动态代码：无 `eval`/`new Function`/远程代码/更新器。
6. 客户端：`lib/client.js` 为 3 行压缩产物（含 `window.__ModuleLoader__` 引导），无 `innerHTML`、无浏览器存储、无外链；源码 `src/client.ts` 与 `lib/client-actions.js` 同样只有服务注册与 `AbortController` 生命周期。
7. 数据边界：通知记录只存在内存 registry 与 transport，不写回主会话、不落盘、不发往第三方；`activate()` 把点击结果交给来源插件自己的 `onAction`（`lib/registry.js:194`），目标对象仍经 4096 字节上限裁剪。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/registry.js`、`lib/client-actions.js`、`lib/client.js`、`src/client.ts`。

## 界面一致性

无独立界面：本包不渲染任何设置页、弹窗、侧栏或卡片，`lib/client.js` 只注册 `notificationActions` 服务，无 JSX、无 CSS、无颜色、无字号、无文案。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/index.js:13` | 注册设置命名空间 `eduwork-plugin-notifications`（事件开关字典），自身不渲染；该表单由 `@eduwork/workbench-native` 的「通知」设置行以 `pluginScope` 形式渲染（待确认渲染形态） | 设置行 16px 内边距、标题 14/20、说明 12/18、控件用 primitives | 本包无需改；若该命名空间在设置页呈现为裸表单，需在 workbench-native 侧补标题与说明 |
| 全包 | 无硬编码颜色/字号/外链 | 只用 `--dsw-alias-*`；外链 `rel="noopener noreferrer"` | 未发现 |
| `lib/registry.js:67` | 抛给业务插件的错误信息为英文（`Unsupported notification protocol` 等）。这些不是终端用户文案，属开发者诊断信息 | 文案中英双语（用户可见处） | 未发现需修改处；如将来直接展示给用户需本地化 |

未截图（未运行应用）。

## 本校简化

- 可预填：已预填——`composition.json` 用 `config: {}`，来源与事件开关默认全开，容量/上限由代码常量固定（16/200/1000/4096）。
- 可从登录信息获得：本包不直接读 OIDC；通知的账号隔离由业务插件把会话内的账号标识作为 `scope` 传入（协议要求该值不含账号名、邮箱、令牌）。词元工坊的账号标识来自 `@eduwork/dsh-oidc` 登录态，无需用户填写。
- 用户剩余步骤：无。唯一与用户相关的动作是操作系统层面的通知授权（macOS 首次弹窗、Windows 通知权限），不属于本插件配置。

## 结论

可以内置：无网络、无端口、无令牌、无凭据访问，参数校验与容量上限齐备；仅需修掉 `lib/index.js:16` 的回退分支并在协议文档中重申 `scope` 不得含敏感标识。
