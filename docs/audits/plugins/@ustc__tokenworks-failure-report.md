# @ustc/tokenworks-failure-report 0.0.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

> 未进入当前产品构建，按源码审读。`~/tokenworks-build/macos-arm64/product/d/node_modules/@ustc/` 下只有 bootstrap、guide、mail-defaults、mail-guard、models、skins、usage、dsh-mermaid 8 个包，没有本插件（该包登记在 `TokenWorks/edition/distribution.json:84-90`，标注 0.2.106 新增）。审读对象是工作树 `TokenWorks/edition/plugins/tokenworks-failure-report/`：`lib/*.js` 共 331 行（index 25、failure-service 115、turn-record 99、typert-schemas 21、typert.host 4、typert.remote-client 3）与 `src/client.ts` 116 行；`lib/client.js` 为 esbuild 产物，与 `src/client.ts` 逻辑一致。未运行应用，界面判断均来自代码。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 中 | `lib/turn-record.js:25-30` + `:43-52` | 取 `turn/start` 到 `turn/end` 的**全部**事件，其中包含 `system/message`（系统提示词）和 `developer/message`（注入的上下文），两者都按 2KB 截断后原样上报。`return events.slice(start, end < 0 ? events.length : end + 1)`；`const limit = type === 'tool/result' ? Math.min(TOOL_LIMIT, textLimit) : TEXT_TYPES.has(type) ? textLimit : Math.min(TOOL_LIMIT, textLimit)`。系统提示词里可能含 AGENTS.md、记忆、技能文本、工作目录，而确认弹窗（`src/client.ts:18-22`）只列了「你发的消息和模型回复 / 工具调用 / 错误信息、模型名、请求编号、版本、时间」，未提这两类。测试 `test/failure.test.mjs:15` 也把 `system/message` 放在这一轮内，`eventCount === 8` 印证包含它。 | 二选一：在弹窗和 README 里补一行「系统提示词与注入的上下文（截断后）」；或在 `project()` 中丢弃 `system/message`、`developer/message` 的正文，只留类型、长度。同一轮里 `user/message` 也可能是 `agent.inject()` 注入的（文件变更提示、技能内容），「你在这一轮发的消息」这句不准确。 |
| 中 | `lib/turn-record.js:13` + `:90-92` | `TEXT_TYPES` 含 `assistant/attempt`，事件 `data.stream` 是 `AssistantStreamRecord[]`，类型里有 `reasoning-chunks`（模型的思考过程）与逐块时间戳（`@deepseek-ai/dsh-llm/lib/types/assistant-stream.d.ts:16-40`），这些随 `body.events` 一起上报。界面只说「模型的回复」。 | 弹窗补「模型的思考过程（截断后）」，或在 `project()` 里把 `stream` 的 `reasoning-chunks` 剔除、只留 `text-chunks`。注意 `stream` 与 `message` 重复携带同一段回复，体积也翻倍。 |
| 低 | `lib/turn-record.js:9-10` + `:32-41`，文案 `src/client.ts:19-20`、`:33-34` | 截断按**字符**：`TEXT_LIMITS = [8192, 2048, 512, 128]`、`TOOL_LIMIT = 2048`，`clip()` 用 `value.length`；界面和 README 写「长文本截到 8KB」「前 2KB」。中文 8192 字符约 24KB，用户对体积的预期偏低。整轮 256KB 上限是按 UTF-8 字节算的（`lib/turn-record.js:67-68`、`:92`），总量仍受控。 | 文案改为「约 8000 字」/「约 2000 字」，或把 `clip()` 改成按字节截断。 |
| 低 | `src/client.ts:59` + `lib/failure-service.js:64`、`:70` | 前端只在 `failure === null \|\| … \|\| props?.failure?.current == null` 时隐藏。bootstrap 的 `failureUrl` 为空时不下发 `submitFailure`（`tokenworks-bootstrap/lib/index.js:251-254`），但远程服务仍在、按钮仍显示，点开后才提示「学校暂未开放失败排查」——与 bootstrap README「空字符串时不显示提交按钮」不符。宿主已实现 `available()`（`lib/failure-service.js:64`），前端没有用它。 | 把 `available()` 作为远程方法暴露，或在 `preview` 前先调用它决定是否渲染按钮。 |
| 低 | `lib/failure-service.js:90-94` | 未登录时 `authorizedFetch` 直接抛 `oidc_login_required`（产品内 `@eduwork/dsh-oidc/lib/oidc.js:551`），被 `catch` 兜成 `text.failed`「提交失败，请稍后重试」；`signedOut`「登录已失效，请重新登录」只在「有会话但服务端回 401」时出现，基本走不到。用户看到的是模糊的失败提示。 | `catch` 里按 `error.code`/`error.name` 识别登录类错误，回 `signedOut`，并在弹窗里给「重新登录」按钮。 |
| 低 | `lib/failure-service.js:50`、`:82-83`、`:100-101` | 去重只在进程内存 Map，重启应用后同一轮会重新显示按钮、可再次提交；`submit()` 先查 Map 再发送，没有幂等键，双击或超时重试可能让服务端收到两份（服务端每人每天 20 次按次计）。 | 带 `Idempotency-Key`（`tokenworks-bootstrap` 的 `requestQuotaReset` 已有先例，`lib/index.js:246-247`），或服务端按 (sub_hash, sessionId, turn) 去重。 |
| 低 | `lib/failure-service.js:7`、`:90` | 30s 超时后客户端放弃，但请求可能已被服务端接收；提示仍是「提交失败，请稍后重试」，用户重试会重复提交。 | 超时单独给一句「可能已提交，请稍后联系运维核对」，或查询已提交编号。 |
| 低 | `lib/turn-record.js:92`、`:95-98` + `lib/failure-service.js:75-76` | 预览里的 `eventCount` 取截断前的 `slice.length`，而 `body.events` 在超限时会被 `splice(1, 1)` 删掉中间事件，实际发送条数可能更少；`bytes` 在预览与提交时各算一次，两次不是同一快照（失败轮已结束，实际差异风险低）。 | 预览返回实际 `body.events.length`，并在提交时复用同一份 `built`，避免「看到的」与「发出的」不一致。 |
| 低 | `lib/failure-service.js:53-61` | `sessionId` 由客户端传入，`getSession()` 可读本机任意已加载会话的任意失败轮，远程方法没有额外归属校验。风险限于同一用户的本地会话，但与「只提交这一轮」的说法相比缺少约束。 | 由宿主从当前 UI 注入会话 ID，或在文档里写明这是已知设计。 |
| 说明 | `lib/turn-record.js:47-49` | 请求头只把工具定义换成名字：`tools: data.header.tools.map(tool => tool?.name ?? '?')`；`header.config` 仍保留 `provider`、`model`、`reasoningEffort` 与采样参数（`@deepseek-ai/dsh-session/lib/types/types.d.ts:218-229`），界面只写「模型名称」。provider 路由名（如 `ustc-llm`）属内部标识，泄露价值低。 | 可接受；如要更严，只留 `config.model`。 |
| 说明 | `lib/turn-record.js:82-86` | 信封字段：`schemaVersion/version/os/arch/sessionId/turn/failure/model/responseIds/time/truncated`。未发现学工号、IP、其他轮次内容；README 的「不包含学工号、IP、其他轮次」与代码相符。`sessionId` 能把同一会话的多次提交串起来，但服务端另有令牌换出的 `sub_hash`，不新增身份信息。`failure.message` 原样截到 4000 字，若适配器把请求地址/参数拼进错误信息会一并带出（未见实例，待确认）。 | 可接受；如担心 `failure.message` 夹带参数，可在上报前过滤 `Bearer`/`key=`/`?` 之后的部分。 |
| 说明 | `lib/failure-service.js:93`、`:104` | 日志只写 `error?.name` 与 `HTTP ${response.status}`，明确不记正文；服务端拒绝时只做 `error === 'daily_limit'` 等值比较，从不回显服务端原文（`:105-112`）。 | 符合要求，无需改动。 |
| 说明 | `src/client.ts:66`、`:75`、`lib/client.js` | 客户端用 React `createElement` 渲染，没有 `innerHTML`/`dangerouslySetInnerHTML`/浏览器存储/外链；`lib/client.js` 打包了 zod 4（约 461KB 中的绝大部分），bundle 内的 `Function` 构造器来自 zod 的 schema JIT，只编译 schema 生成的代码，非用户或远程输入。`tokenworks-usage` 同样打包 zod，属同批插件的一致做法。 | 无新增风险；如在意包体可把 `zod` 加进 `build.mjs` 的 `external`（需确认运行时提供）。 |

其余三类检查（未发现问题，均已核对）：

- **注册面**：只注册 Typert 远程服务 `tokenworksFailure` 的 `preview`、`submit` 两个方法（`lib/index.js:22-25`），没有命令、工具、子代理、钩子；参数在 schema 层限长 `z.string().max(1024)`（`lib/typert-schemas.js:13-16`），`parseRequest` 再校验 `language`/`sessionId`/`turn`（`lib/failure-service.js:31-38`）。模型无法触发提交，只能用户点按钮。
- **网络**：只有一次 POST，经 `tokenworks-bootstrap` 的 `submitFailure()`（`lib/index.js:251-254`）；地址取插件配置 `failureUrl`，默认 `https://id.ustc.edu.cn/ai/api/v1/failure`（`tokenworks-bootstrap/lib/index.js:208`），非用户/模型输入；`validate()` 强制 HTTPS（`tokenworks-bootstrap/lib/index.js:56-58`，仅 `allowInsecureDevelopment` 放行 http）；30s 超时；`authorizedFetch` 限制到已配置的机构 origin；登录失效不匿名回退。
- **凭据**：插件不接触 Token/Key/ID Token，令牌由 `dsh-oidc` 在请求时注入（`tokenworks-bootstrap/lib/index.js:252-253`）；不读环境变量（仅 `EDUWORK_USER_AGENT_PRODUCT` 取版本号，`lib/failure-service.js:41-44`）；错误与日志不含令牌。
- **文件/子进程/动态代码**：`lib/` 无 `fs`、`child_process`、`spawn/exec`、`eval`、远程下载、自动更新、运行时安装；不落盘（唯一状态是内存 Map），不写回会话或设置；提交只影响被选中的那一轮。

看过的文件：`lib/index.js`、`lib/failure-service.js`、`lib/turn-record.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`lib/client.js`、`src/client.ts`、`package.json`、`build.mjs`、`locale/zh.json`、`locale/en.json`、`test/failure.test.mjs`；交叉核对 `tokenworks-bootstrap/lib/index.js`（208、251-254、56-58）、`@eduwork/dsh-oidc/lib/oidc.js`（540-551）、`dsh-session` 的 `RequestHeaderReason`/`EpochHeader`/`SessionEventMap`、`dsh-llm` 的 `AssistantStreamRecord`、`@deepseek-ai/dsh-client-ui-primitives` 的 `Button.d.ts`/`Modal.d.ts`。

## 界面一致性

本插件没有设置页（`edition/distribution.json:84-90` 的 `config` 为空，代码里也不用 `ctx.settings`），界面只有失败轮末尾的一个按钮和一个 Modal，2.2 的「设置行 / 页面大标题」规则不适用。控件与颜色本身合规：`Button`、`Modal` 都来自 `@deepseek-ai/dsh-client-ui-primitives`（`src/client.ts:6`），`variant: 'ghost' \| 'outline' \| 'primary'`、`size: 'sm'` 与 `Modal` 的 `open/title/closeLabel/onClose/footer` 与类型定义一致；颜色只有 `--dsw-alias-label-secondary`、`label-tertiary`、`state-error-primary`，没有写死颜色；说明文字 `12px/18px`（`src/client.ts:50`）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `src/client.ts:99` | 确认按钮文案只有「提交」/「Send」 | 交互与文案要让师生看懂点下去会发生什么；本任务的检查点要求确认动作明确「含会话内容」 | 改为「提交这一轮内容」/「Send this turn」；取消按钮已明确（`:98`）。 |
| `src/client.ts:18-22`、`:33-36` | 弹窗列举的项缺系统提示词、模型思考过程、注入的上下文；「你在这一轮发的消息」把注入内容也算进去了 | 文案与实际行为一致；不出现内部字段名 | 与「安全」第 1、2 条一并补齐；或收窄采集后保持文案不变。 |
| `src/client.ts:19-20`、`:33-34` | 「长文本截到 8KB」「工具输出只保留前 2KB」 | 描述与实际一致 | 按实际实现改成「约 8000 字」/「约 2000 字」（见安全第 3 条）。 |
| `src/client.ts:81-89`、`:24` | 弹窗只有说明 + `本次约 X KB，共 N 条记录`，没有「将发送的内容」预览 | 任务说明要求预览展示将发送内容/大小；大小 ✓、内容 ✗ | 加一个默认收起的「查看内容」区（或至少按事件类型列出条数与字节），让用户能自己核对再提交；只给体积等于要用户凭说明信任。 |
| `src/client.ts:93` | 已提交状态用 `--dsw-alias-label-tertiary`，且没有 `role` | 状态用 `label-secondary`、`12px`，并带 `role="status"` | 改 `label-secondary` + `role="status"`；`label-tertiary` 留给更弱的提示。 |
| `src/client.ts:87` | 大小/条数（本次提交的关键信息）用 `label-tertiary` | 说明类文字用 `label-secondary` | 改 `label-secondary`；截断提示可保留 tertiary。 |
| `src/client.ts:17`、`:23` | 正文写「模型服务由学校运维」「提交给学校排查」 | 仓库命名规则：说模型、额度时写「大模型公共服务平台」；「学校」口径太泛 | 正文改为「模型服务由大模型公共服务平台（网络信息中心）运维」，按钮「提交给学校排查」可保留（面向师生更直白），但同一页别混用两种说法。 |
| `src/client.ts:91` | 外层 `padding: '2px 0 2px 18px'` 写死 18px 左内边距 | 与对话区既有对齐一致、深浅色都正常 | 未截图（未运行应用），18px 是否与消息正文对齐需人工在浅色/深色下各看一次。 |
| `src/client.ts:13` | 语言判断用 `document.documentElement.lang \|\| navigator.language` | 跟随界面语言 | 与 `tokenworks-usage`/`guide`/`skins` 写法一致，无需改；`locale/zh.json`、`en.json` 只有插件列表用的 `meta`，界面文案内联在 `client.ts`，也与同批插件一致。 |

未截图（未运行应用）。

## 本校简化

- **可预填（已写好，用户零配置）**：服务端地址已固定为 `https://id.ustc.edu.cn/ai/api/v1/failure`（`tokenworks-bootstrap/lib/index.js:208`），本插件 `config` 为空（`edition/distribution.json:84-90`），没有需要用户填的输入框、开关或端口；截断阈值、256KB 上限、超时、语言都内置。
- **可从登录信息获得**：提交所需的身份完全由统一身份认证的登录令牌提供——`authorizedFetch` 自动附带令牌，服务端只换成 `sub_hash`，插件既拿不到令牌也拿不到学工号/姓名/邮箱，用户不需要填任何身份字段。
- **用户剩余步骤**：① 失败的一轮末尾点「提交给学校排查」；② 读弹窗说明、点「提交」；③ 记下返回的编号，向运维反馈。第 ③ 步目前要手抄编号。
- **可再简化的地方**：编号自动复制到剪贴板并在「账户菜单」留一个反馈入口；登录失效时直接给「重新登录」按钮而不是通用失败文案；服务端未启用 `/failure` 时隐藏按钮（见安全第 4 条与接口可用性）。
- **依赖**：服务端 ai-bootstrap 的 `POST /ai/api/v1/failure` 必须已上线（本仓看不到服务端实现，待确认线上是否已开放），否则按钮会出现但点了只提示「学校暂未开放失败排查」。

## 结论

修改后内置：确认流程、发送通道、日志与数据边界都合格（失败轮才显示、预查看大小且不发送、只走 HTTPS + 登录令牌、不回显服务端原文、不落盘不写回），但确认弹窗漏报系统提示词与模型思考过程且「8KB」与按字符截断的实现不一致，用户「知情同意」的前提不成立，需先补齐文案或收窄采集范围再内置。
