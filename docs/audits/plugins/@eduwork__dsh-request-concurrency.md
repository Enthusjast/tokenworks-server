# @eduwork/dsh-request-concurrency 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-request-concurrency/`（实际随包发布文件，行号相对该目录；本包没有 `src/`，`lib/` 即未压缩源码）。装配位置：`product/composition.json` 第 40–46 行，`{"id": "eduwork-request-concurrency", "name": "@eduwork/dsh-request-concurrency", "config": {"maxConcurrentRequests": 3}}`。发行默认值来源：`product/resources/desktop/eduwork.jsonc:19`（`"maxConcurrentRequests": 3`）、`TokenWorks/edition/desktop/eduwork.jsonc:39`、`EduWork/config/distributions/generic.json:32`。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:1-2` | 不注册命令、工具、子代理；只 `inject: ['llm','settings']`，通过官方 `llm/stream` 拦截点排队（`:52`）并注册设置命名空间 `eduwork-concurrency`（`:62`）。无文件系统、无子进程、无 `eval`/`new Function` | 无需修改 |
| 中 | `lib/index.js:26-40`、`:41` | **排队没有上限也没有等待超时**：`waiters` 是普通数组，`acquire()` 只接受可选的 `signal`；`drain()` 在 `active >= limit` 时什么都不做。`GenerateOptions.signal` 在 `@deepseek-ai/dsh-llm` 里是可选字段（`node_modules/@deepseek-ai/dsh-llm/lib/types/types.d.ts:536`），调用方不传 `signal` 时该排队项**无法取消**，只能等名额释放；若多个流的编写方一直占着名额（例如上游永不结束的流），后续请求会无限排队且不报错 | 给等待队列加长度上限与等待超时（如 `AbortSignal.timeout`），超时后 reject 并给出明确错误；`installConcurrency`（`:53`）在 `options.signal` 缺失时补一个默认超时信号 |
| 说明 | `lib/index.js:30-34`、`:36`、`:54` | 取消与异常路径**未发现槽位泄漏**：排队中被 abort 会先 `splice` 出队再 reject（`:36`），授予名额时移除 abort 监听并 `active++`（`:31-32`），`release()` 有 `released` 幂等标记（`:34`）；`installConcurrency` 的 `try { … } finally { release() }` 覆盖正常结束、抛错与提前 `return`（`:54`）。`close()` 只拒绝等待者、不改 `active`（`:43`） | 无需修改；`EDUWORK_TEST_RUNTIME` 下的宿主测试已覆盖取消、关闭、提前结束三种路径（源码仓 `test/concurrency.test.mjs`） |
| 低 | `lib/index.js:12-17`、`:61` | 环境变量优先于配置：`EDUWORK_MAX_CONCURRENT_REQUESTS` / `EDUWORK_MAX_PARALLEL_SUBAGENTS` 由 `Number()` 转换后直接 `validateLimit`，值非法（如 `abc`、`0`、`65`，或空串被 `Number('')` 转成 `0`）时 `apply()` 抛错，插件整体加载失败而不是回落到默认 3。普通用户不会设置该变量，但企业环境预置错值会让并发控制整块消失 | 捕获校验错误、记录一次告警后回落 `DEFAULT_REQUEST_LIMIT` |
| 低 | `lib/index.js:66-73` | 启动时自动把旧偏好 `maxParallelSubagents` 迁移成 `maxConcurrentRequests` 并写官方设置（未征询用户，属 schema 迁移）。`ctx.settings.mutate(...)` 使用 `previous.revision` 乐观并发，失败会抛出并中断 `apply()`；迁移失败时插件不加载（待确认 DSH 是否把该拒绝包装成可恢复错误） | 把迁移放进 `try/catch`，失败只记录日志并继续用 `base` 默认值 |
| 说明 | `lib/index.js:62-65` | 设置 schema 已做双重校验：`z.number().step(1).min(1).max(MAX_REQUEST_LIMIT=64)`（schemastery 的 `step` 参与校验，`node_modules/@deepseek-ai/schemastery/src/index.ts:699-704`），运行期另有 `validateLimit`（`:7-10`）；`maxParallelSubagents` 标记 `.hidden()`，不会出现在界面 | 无需修改 |
| 说明 | `lib/index.js:52-55` | 队列只调度 `llm/stream`，不改写 options、不读会话内容、不落盘、不发往第三方；名额在流结束时经 `finally` 归还（`:54`），工具执行与等待子代理期间不持有名额 | 无需修改 |
| 说明 | `lib/native.js:1-13` | 另有一个 volatile 配置入口（`config.maxConcurrentRequests.get()` + `loader/volatile-update`），与 `lib/index.js` 是两套加载路径。产品 `composition.json` 走 `lib/index.js`，`native.js` 当前不参与装配 | 保留即可；升级 DSH 时确认 `loader/volatile-update` 语义未变 |
| 低 | `lib/index.js:36` | 取消时 `reject(signal.reason)`；若调用方 `controller.abort()` 未带 reason 且运行时不填默认 reason，reject 值为 `undefined`，调用方会拿到“抛 undefined”这类难读的错误（Node 20+ 默认填 AbortError，**待确认**锁定 Runtime 的版本行为） | 改为 `reject(signal.reason ?? new Error('模型请求已取消'))` |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无命令、无工具、无子代理；钩子是 `llm/stream` 拦截与 settings watch（`lib/index.js:52`、`:75`）。
2. 网络：无 `fetch`/`http`/WebSocket；全包检索只有 `process.env` 一处（`:12`）。
3. 文件系统/子进程：无 `node:fs`、无 `child_process`。
4. 凭据：不读凭据库、不读 ID Token；只读两个整型环境变量（`:12-14`），不进入日志。
5. 动态代码：无 `eval`、无 `new Function`、无远程代码或更新器。
6. 客户端：本包没有客户端入口（`package.json` 无 `dsh.client`、无 `lib/client.js`）。
7. 数据边界：只做名额调度；唯一的写操作是启动时对自身命名空间的偏好迁移（`:72`）。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/native.js`、`locale/zh.json`、`locale/en.json`；源码对照 `EduWork/dsh-plugins/request-concurrency/`（`lib/` 与产品一致，另有 `test/concurrency.test.mjs`）。

## 界面一致性

本包不渲染任何界面（无客户端入口），并发设置行由 `@eduwork/workbench-native` 注册（`settings.general.item`，id `eduwork-concurrency`，order 18，见 `@eduwork/workbench-native/src/client.ts:352-353`）。因此本包只说数据侧：设置命名空间名 `eduwork-concurrency`、字段 `maxConcurrentRequests`，界面文案由 workbench-native 提供，规范问题记在该包报告中。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| 全包 | 无 JSX、无 CSS、无颜色、无字号、无文案 | 控件用 primitives、颜色用 `--dsw-alias-*` | 未发现 |
| `locale/zh.json:2-5`、`locale/en.json:2-5` | 只有 `meta.title`（“请求并发控制”/“Request concurrency”）与 `meta.description`，中英齐备 | 文案中英双语 | 未发现 |

未截图（未运行应用）。

## 本校简化

- 可预填：已预填。发行配置 `features.maxConcurrentRequests: 3`（`TokenWorks/edition/desktop/eduwork.jsonc:39`）随包写入插件配置，用户不用填；上限 1–64 由代码常量固定（`lib/index.js:5`），界面里也改不出界。
- 可从登录信息获得：无。并发上限是客户端本地策略，与统一身份认证无关。
- 用户剩余步骤：无。要调只在「设置 → 通用」把数字改大/改小；改后立即生效、无需重启。

## 结论

可以内置：只读两个整型环境变量，无网络、无文件、无子进程、无凭据，取消/异常/关闭路径未发现槽位泄漏；建议下一版补「等待队列上限 + 等待超时」并对环境变量非法值回落默认，避免上游不传 `signal` 时无限排队。
