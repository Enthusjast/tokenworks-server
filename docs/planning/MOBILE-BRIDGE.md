# 手机远程的桌面桥接插件（设计）

> 2026-11-27 · 设计稿。§13 的前六项负责人当天按建议定了；当天按移动仓库的审阅意见改了一轮，新增的两项（§13 第 7、8 项）负责人当天也按建议定了。§14 的实测当天做完，结论已写进正文。
> 对应 TokenWorks Mobile `docs/PRIORITIES.md`「第二优先」的最后一项。手机端的协议都在 tokenworks-mobile 仓库的 `docs/protocol/`（本机分支 `feat/ios-native`，下文简称「移动仓库」）。本文只写电脑这一端怎么实现，不改协议；需要改协议的地方单列在 §11。
> 标记沿用移动仓库的约定：【已定】负责人定过；【建议】本文的方案；【待定】需要负责人拍板或需要实测。

## 1. 结论先行

1. **新建第一方插件 `edition/plugins/tokenworks-remote`**（包名 `@ustc/tokenworks-remote`），默认不启用，机主在设置页打开「允许手机远程」后才连中继。不复用随包但已停用的 `dsh-remote-access`（负责人 11-17 已定不采用，DSH-OFFICIAL-REMOTE.md 开头）。
2. **插件是 `tools/fake-host` 的真实版**：中继连接、通道、信任、伴侣协议的外壳照搬假电脑的结构，把 `FakeDesktopModel` 换成对 DSH 的适配层（§5）。
3. **回合归电脑所有，和手机的连接完全脱钩**（硬性要求，§6）。发消息直接调 Host 内的 `ctx.sessionController.prompt()`，传一个永不中止的信号。已按锁定的 DSH 源码确认：这个调用在消息进入 Agent 收件箱时就返回，回合由 Agent 自己跑，不绑定任何连接；dsh-Go 踩的坑在 DSH 的 ACP 桥（stdio，`prompt` 挂到回合结束、连接断开就取消），我们不用它。
4. **审批和提问按 dsh-wechat 已经在用的做法接入**（§7）：在 DSH 的审批瀑布上插一个监听器。只要「允许手机远程」开着，每一项一出现就登记，桌面窗口（`next()`）和手机同时竞答，先答的生效；这时有没有手机连着都一样，被推送叫醒的手机连上来就能看到、能答。手机断开只是从竞答里退出，**绝不替手机回答 `cancelled`、`rejected` 或 `unavailable`**，审批留给桌面或下一台连上来的手机。
5. **断线续传不依赖手机连接期间的任何状态**（§6.3）：会话内容一律从 DSH 的会话日志重新读出来再翻译；插件只额外保存一份「条目编号索引」，用来让 `sinceSeq` 续传给出增量。索引丢了就退回快照，协议允许。
6. **两台手机同时审批**（§7.3）：插件自己记着每项审批是谁答的，后到的返回 `already-resolved` 并带上 `by`，`by` 按收件人改写成 `this-device` / `other-device`。假电脑在这一点上有缺陷（对所有手机都发 `this-device`），实现时以本文为准。
7. 交付时附一次「发长任务 → 手机断网 → 等任务跑完 → 重连」的验证记录（§12.3 给了步骤和记录模板）。

## 2. 依据

| 资料 | 版本 |
| --- | --- |
| 交付要求 | 移动仓库 `docs/PRIORITIES.md` 第二优先；`docs/ROADMAP.md` §4.3 |
| 协议 | `docs/protocol/companion-v1.md`（主体）、`pairing.md`、`relay.md`、`remote-trust.md`、`push.md` §7 |
| 验收 | `docs/design/acceptance.md` B 节最后一条、E 节「两台手机同时打开同一项审批」 |
| 参考实现 | `tools/fake-host/`；共享包 `packages/channel-core/`（Rust → Wasm）、`packages/companion-protocol/`（TS） |
| 移动仓库的版本 | git.ustc 上 `feat/ios-native` 的 **`e6d60a5`**。本机比它多一个提交（只改 `auth.md`），本文读到的协议、共享包和假电脑与 `e6d60a5` 相同 |
| DSH | 桌面锁定的 **`dsh-v0.2.2-rc.5`，提交 `9c2670d3`**（`desktop.lock.json`）。下文的 DSH 路径都相对官方仓库的 `packages/`，行号对应这个提交 |
| 插件先例 | 本仓 `edition/plugins/dsh-wechat`（驱动会话、竞答审批）、`dsh-oidc`（带学校令牌请求）、`tokenworks-bootstrap`、`dsh-remote-access`（设置页里的确认界面） |

## 3. DSH 接口按锁定版本的复核

移动仓库的 `DSH-INTERFACES.md` 是按 `dsh-v0.2.1-rc.2` 整理的，文件头也写了要复核。下表逐项对照 rc.5。**完成本设计后，应把这一节的结论回写进那份速查**（移动仓库的改动，另提）。

### 3.1 逐项对照

| 项 | 速查（rc.2）写的 | rc.5 实际 | 结论 | 位置 |
| --- | --- | --- | --- | --- |
| 服务名、命名空间 | `ctx.sessionController`，`session` | 相同 | 一致 | `api/session-controller/src/index.ts:74-79` |
| `session/list` | `({cursor?})` → `SessionSummary[]` | 返回 `{items}`，没有下一页游标。摘要多了 `blank`、`agentAvailable`、`formatStatus?`、`origin?` | 基本一致，速查漏字段 | `types.ts:154-167,247-254` |
| `session/search` | 最多 20 条 | `{items:[{sessionId,snippet}], hasMore}`，上限 20 | 一致 | `types.ts:169-179` |
| `session/follow` | 先快照后增量 | 多了 `activate?`（默认被动，不唤醒 Agent）。帧：`snapshot{header,cursor,records,hasMore,projections}`、`event{event:{type,seq,time,data}}`、`assistant-stream{frame}`。**仍然不能续传** | 有差异：加参数 | `types.ts:492-498,559-571`；`web/controller.ts:32-77` |
| `session/page` | `{address, throughSeq, beforeSeq?}` → `{records,hasMore}` | 标为废弃，新名 `session/events`；`throughSeq` 变可选；返回多了 `cursor` | **有差异：改名** | `types.ts:473-489,655-657` |
| `session/create` | `{workspaceId?\|cwd?, agentPreset?}` → `sessionId` | 多了 `sessionId?`（复用空白会话或指定新编号）；返回 `{sessionId, agentPreset?}` | 有差异：加字段 | `types.ts:268-285` |
| `session/prompt` | `{requestId,sessionId,mode,content}`，按 `requestId` 幂等 | 相同，另有 `clientTimeZone?`。**`content` 为空数组表示续跑一个失败后停下的会话**（只能 `queue`） | 有差异：语义扩展 | `types.ts:324-337`；`index.ts:467-492`；`commands.ts:321-413` |
| `session/selectModel` | 同 | 同，返回 `{selected}` | 一致 | `types.ts:288-295` |
| `session/cancel` | 取消当前一轮；没有按工具取消 | 同；实现是 `agent.cancel({kind:'user'},{keepInbox:true})`，排队的消息保留 | 一致 | `commands.ts:526-540` |
| 会话标题 | 投影 `title` | 同；另有 `session/rename`（rc.2 已有，速查漏了） | 一致 | `session/session-title/src/types.ts:79-88` |
| 状态 | 只有 `running`，「等待审批」要自己推 | **新增 `session/state`、`observeState`、`wait`**：`{cursor, active, running, queue, pendingInput:('approval'\|'question'\|'other')[]}` | **有差异：新增，直接可用** | `types.ts:599-649`；`state/controller.ts:164-171` |
| 续传 | 没有；重开 `follow` 再补 | 仍然没有。新增 `session/observeEvent`（只推增量，不带快照）、`observeProjections` | 有差异：多了补洞手段 | `types.ts:659-675` |
| 会话事件 | `api-session/added/removed/status/activity/error` | 相同 | 一致 | `types.ts:677-714` |
| `workspace/follow` | 首帧全量，之后增量 | 首帧 `baseline{items, archivedSessionIds, pinnedSessionIds}`，增量 `replace/upsert/remove/order/archived/pinned` | 一致（速查没写帧） | `workspace-controller/src/types.ts:153-176` |
| `WorkspaceView` | 六个字段 | 相同；两个时间是 ISO-8601 字符串 | 一致 | 同上 `:18-30` |
| 一次性工作区列表 | 找不到 | Remote 上仍没有；Host 内可用 `ctx.workspaceRegistry.list()` | 一致，Host 内有替代 | `workspace/workspace/src/index.ts:308` |
| 审批事件、请求字段 | `approval/request` 瀑布；`{agent,toolName,callId?,reason?,displayReason?}` | 相同，另有 `signal?`。**仍不带工具参数和风险等级**；这个文件 rc.2→rc.5 没改 | 一致 | `interaction/user-approval/src/types.ts:63-93` |
| 审批回答、超时 | 四种回答；没有超时 | 相同。没有应答者、应答者抛错时得 `unavailable`；`signal` 中止得 `cancelled`。审批前后各写一条日志 `approval/asked{id,toolName,callId,reason}`、`approval/decided{id,outcome}`，**日志里不记是谁答的** | 一致，补充日志事件 | `user-approval/src/index.ts:240-262,293-333` |
| 提问 | `user-questions/request`；`{questions,agent?,wait?}` | 题目多了 `header?`、`intent?`（新增 `kind:'approval'` 意图）；`wait:{callId,timed?}` | 有差异：加字段 | `user-questions/src/types.ts:24-70,146-163` |
| 提问回答、迟答 | `{answers}`；超时后 `userQuestions.answer(agent,callId,answer)` | 相同。限时提问由「认领者」暂停 Host 计时（`attachWait`），认领断开即恢复计时 | 一致，补充计时规则 | `user-questions/src/index.ts:169-274`；`timed-wait.ts:33-69` |
| 权限预设 | `catalog()`；`set(session, name)`；投影 `permissions` | 相同。`set` 的参数是 Session 对象，不是编号，且不是 Remote 方法；保留名 `auto`、`custom` | 一致 | `permission-presets/src/index.ts:176-193,291-298,398-400` |
| 多客户端 | 只有机主收到审批；先答生效；重连按原事件编号重投 | 相同；另要求 Peer 的 `interactions` 为 `answer`。被别人答掉后其他客户端只收到 `{type:'cancel'}`，**不带结果、不带是谁答的** | 一致 | `api/gateway/src/index.ts:497-516,576-589,708-762` |
| Host 内调用 | 直接调服务，或经 Gateway | 名字都相同；`createPeer` 多了 `interactions?`；`invoke` 多了 `signal?` | 一致 | `client/connection/src/rpc.ts:247`；`api/gateway/src/types.ts:11-29` |
| 直接调服务是否绕过访问控制（原未确认项） | 看起来会 | **确认会**：没有调用上下文时 `remoteAccess.allows()` 直接放行，等于机主全权限 | 已确认 | `api/remote-access/src/index.ts:235-244`；`gateway/src/index.ts:802-826` |

### 3.2 对本设计有影响的差异

- `session/page` 改名 `session/events`：插件只用新名字。
- `session/state` 的 `pendingInput` 可以直接算协议里的 `waiting`，不用再从审批事件推。但它只统计已经进入 Gateway 转发的请求，和 §7 插件自己的审批登记表会有先后差，**以插件登记表为准，`session/state` 作兜底**。实测：桌面网页界面连着时，审批等待期间 `pendingInput` 是 `["approval"]`。
- 审批的「谁答的」DSH 不记，只能由插件自己记（§7.3）。
- 直接调服务没有访问控制，所以手机能做什么**完全由插件的白名单决定**（§8）。

## 4. 放在哪里、怎么打包

### 4.1 目录 【已定，2026-11-27：零依赖】

负责人 11-27 定：插件不引入任何第三方依赖。Node 24 自带 WebSocket，ES256 用 `node:crypto` 校验（§9.1），所以没有锁文件、不进隔离构建名单，写法和 `tokenworks-models`、`tokenworks-desktop` 一样：宿主端是纯 JS，`lib/` 入库；设置页的 `src/client.js` 由 `tools/build-campus.mjs` 现有的 tsdown 步骤打包。

```text
edition/plugins/tokenworks-remote/
  package.json            # @ustc/tokenworks-remote；exports "." "./client" "./locale/*"
  README.md  README_EN.md
  locale/zh.json  locale/en.json
  cordis.patch.yml        # 插入插件，默认不开远程
  scripts/sync-vendor.mjs # 从移动仓库已推送的提交生成 vendor/（§4.3）
  vendor/
    companion-protocol/   # 编译好的 dist JS 和 fixtures/v1
    channel-core/         # 通道库的 Wasm 产物、JS 绑定和测试向量
    VENDOR.json           # 来源仓库、提交、工具链、每个文件的 sha256
  lib/                    # 宿主端，纯 JS，入库
    index.js              # 插件入口：TypertRemoteService，给设置页的方法
    relay-control.js      # 中继控制连接、数据连接（照搬 fake-host）
    secure-connection.js  # 握手、认证、enroll、分帧（照搬 fake-host）
    companion-session.js  # 伴侣协议的分发、订阅、能力协商
    store.js jwt.js issuer.js  # 密钥和设备记录、票据和凭据验证、签发方（§9）
    dsh/                  # DSH 适配层：会话、内容翻译、审批、提问、推送触发（§5–§7）
  src/client.js           # 设置页：开关、设备列表、信任确认弹窗（tsdown 打包）
  test/
```

结构参照 `tokenworks-models`（纯 JS 的 `TypertRemoteService` 加设置页）、`dsh-remote-access`（设置页里的确认界面）和 `dsh-wechat`（驱动会话、竞答审批）。插件声明：

```ts
export default class TokenworksRemote extends TypertRemoteService {
  static inject = ['sessionController', 'workspaceRegistry', 'permissionPresets',
                   'userQuestions', 'oidcAccounts', 'tokenworksBootstrap']
}
```

`notifications`（桌面宠物提供）用 `ctx.inject` 晚绑定，没有就不发桌面通知。

### 4.2 要登记的地方

| 文件 | 改什么 |
| --- | --- |
| `tools/upstream/SOURCES.json` | `firstPartyPlugins` 加 `tokenworks-remote`；vendor 的 Wasm 按第三方来源登记（MIT，来源为移动仓库） |
| `tools/build-campus.mjs` | `entries` 加一项（复制 `lib/`、`vendor/`）；tsdown 打包设置页的列表加它。插件本身随包启用，「允许手机远程」默认关 |
| `.gitlab-ci.yml`、`tools/Check-Campus.ps1` | 加插件测试 |
| `docs/releases/unreleased/` | 发布时加一条说明 |

审计脚本禁止 `file:` 依赖，所以移动仓库的两个包不能像假电脑那样用 `file:../../packages/...` 引用。

### 4.3 两个共享包怎么进本仓 【已定，2026-11-27】

| 包 | 做法 |
| --- | --- |
| `companion-protocol`（TS，MIT） | 按它自己的锁文件编译，把 `dist` 里的 `.js` 和 `fixtures/v1/` 复制到 `vendor/companion-protocol/`，`VENDOR.json` 记移动仓库的提交和每个文件的 sha256。插件直接 import 这些 JS |
| `channel-core`（Rust → Wasm，MIT） | 本仓 CI 没有 Rust。把 `wasm-bindgen --target nodejs` 的产物（`.js` 和 `_bg.wasm`）放进 `vendor/channel-core/`，`VENDOR.json` 记提交、工具链（Rust 1.88.0、wasm-bindgen 0.2.130）、构建命令和 sha256。测试里跑 `packages/channel-core/vectors/` 的全部向量，确认 vendor 的产物和源码一致 |

- 两份都由 `scripts/sync-vendor.mjs` 从移动仓库的检出生成，不手改。升级时重跑脚本、重跑向量。
- `VENDOR.json` 记的是 **git.ustc 上已经推送的提交号**（首次为 `e6d60a5` 或之后的远端提交），脚本检查这个提交在远端分支上，不接受只在本机存在的提交。
- 正式产物里不能有 `test-vectors` 特性的入口（pairing.md §8）；构建脚本检查 Wasm 的导出表里没有固定临时密钥的符号。
- 先用 vendor。以后用的人多了，再考虑发布到学校的 npm 源。
- Host 是 Node 24，直接 `WebAssembly.instantiate` 加载，和假电脑相同，不需要原生模块，不增加签名负担（pairing.md §8 的要求）。

## 5. 伴侣协议到 DSH 的翻译

整体分三层，和假电脑一样：

```text
手机 ──中继── RelayControl ── SecureConnection（每条手机连接一个）
                                     │ 伴侣协议的请求、订阅
                                     ▼
                              CompanionHost（每台电脑一个，常驻）
                                     │
                    ┌────────────────┼────────────────────┐
                 SessionHub     ApprovalBroker       PushPolicy
             （会话、内容翻译）  （审批、提问竞答）    （何时发 wake）
                    │                │
                    ▼                ▼
           ctx.sessionController   approval/request、user-questions/request 瀑布
```

**关键约束：`SecureConnection` 只拥有订阅，不拥有任何 DSH 资源。** 回合、审批、提问、条目索引都挂在常驻的 `CompanionHost` 上，生命周期是「插件启用到停用」，不是「手机连上到断开」。

### 5.1 方法对照

| 伴侣协议 | DSH（rc.5） | 说明 |
| --- | --- | --- |
| `workspaces.list` | `ctx.workspaceRegistry.list()` | `path` 只显示，家目录换成 `~` |
| `sessions.list`、`sessions.watch` | `sessionController.list()` 加 `api-session/*` 事件；标题取投影 `title`；工作区归属取 `workspace/follow` 的 `sessionIds` | 只列顶层会话（`parentSessionId` 为空）；过滤 `blank` 的空白会话。DSH 不给游标，插件按 `updatedAt` 自己分页 |
| 摘要的 `state` | `running` → `running`；插件登记表里有待处理项 → `waiting` | 见 §3.2 |
| `sessions.search` | `sessionController.search()` | 再按 id 取摘要 |
| `sessions.open`、`sessions.page` | 快照和补洞：`sessionController.events()`；实时：`sessionController.follow()` | §6.3 |
| `sessions.create` | `sessionController.create({workspaceId})`，再按需 `prompt` | 新会话设审批模式，§8 |
| `sessions.prompt` | `sessionController.prompt({requestId, sessionId, mode, content}, NEVER_ABORT)` | `interrupt` → `steer`。`requestId` 原样传给 DSH，DSH 自身幂等；插件另记 24 小时，用于 `conflict` 判断（§6.4） |
| `sessions.cancel` | `sessionController.cancel({sessionId})` | 只有这里会停回合 |
| `models.list`、`sessions.setModel` | `selectModel`；模型清单取 `tokenworksBootstrap` 下发的结果，原样显示 | 不在客户端重新映射（本仓规则） |
| `attachments.put`、`attachments.get` | 写进 DSH 的文件引用，`prompt` 的内容里引用；取图片从会话记录里取 | 上传后 1 小时没被引用就删 |
| `approvals.*`、`questions.*` | 插件自己的 `ApprovalBroker` | §7 |

### 5.2 会话内容的翻译

条目由插件从 DSH 会话日志的事件整理出来，规则写成纯函数 `translate(records) → items`，便于测试：

| DSH 事件 | 条目 |
| --- | --- |
| 用户消息 | `user-message`；`requestId` 取消息来源里的 `rpcId`。`from` 查条目编号索引里的「`requestId` → 设备」（§6.3）：查到且和收件人相同为 `this-device`，查到但不同为 `other-device`，查不到为 `desktop`。这条记录跟着会话一直保存，所以几天后再打开，手机发的消息仍然显示为手机发的 |
| 助手消息（已提交） | `assistant-message`，`streaming:false` |
| 逐字帧 `assistant-stream` | 同一条 `assistant-message` 的 `item.delta`；提交后发 `item.update` |
| 工具调用、工具结果 | 一条 `tool-call`，结果到来时 `rev` 加一；`input`、`output` 各截到 8 KiB 并标 `truncated` |
| `approval/asked`、`approval/decided` | `approval` 条目 |
| 提问的工具调用、`userQuestions` 投影 | `question` 条目，`open/late/answered/closed` |
| 出错、上下文压缩等系统事件 | `notice` |
| 其他 | `unknown`（带可选的 `label`），不能报错 |

思考过程（companion-v1 §10 第 1 条）v1 不翻译。

## 6. 硬性要求：手机断线不中止回合

### 6.1 为什么会被中止，我们为什么不会

已按 rc.5 源码查清 DSH 里哪些路径会因为连接断开而停回合：

| 路径 | 连接断开时 | 我们用不用 |
| --- | --- | --- |
| ACP 桥（`acp/acp`，stdio JSON-RPC） | `session/prompt` 挂到回合结束；请求被取消就 `agent.cancel`（`session.ts:246-249,470`）；连接关闭时关掉全部会话（`index.ts:402,426-430`）。dsh-Go 包在外面的 HTTP 层就是这样把回合绑在手机连接上的 | **不用** |
| Host 的 `/api` HTTP 一元调用 | 响应断开时中止请求信号（`client/connection/src/http-bridge.ts:44-52`），但 `session.prompt` 只在入口检查一次（`session-controller/src/index.ts:468-469`），之后入队就返回 | 不用（插件在进程内） |
| Gateway 的 WebSocket 多路复用 | 只结束流、释放 Peer，「已在运行的一元调用不会被取消」（`api/gateway/README.zh.md:47`） | 不用 |
| **插件直接调 `ctx.sessionController.prompt(req, signal)`** | 信号只在入口检查；消息进收件箱即返回；回合由 Agent 驱动，不绑定调用方 | **用这个** |

### 6.2 插件里的保证

1. **发消息只走 §6.1 最后一行**，信号用一个模块级的、永不中止的 `AbortController().signal`，**不能**用手机请求的超时信号或连接的信号。代码检查（单元测试加一条源码扫描）：插件里不出现 `agent.cancel`，`sessionController.cancel` 只出现在 `sessions.cancel` 的处理里。
2. **不挂 ACP，不开本地 HTTP 或 WebSocket 代理手机流量。**
3. **手机断开时插件做的事只有三件**：关掉这条连接的订阅（包括它打开的 `follow` 迭代器：DSH 的监听缓冲区确实没有上限，§14 第 5 项，不关会一直涨内存）；把它从审批和提问的推送对象里摘掉（§7.2，竞答本身不变）；写一条审计记录（§9.8）。v1 不认领限时提问（§7.4），所以没有要释放的。不碰会话、不回答审批、不发 `cancel`。
4. **回合的结果本来就落盘**：DSH 把每个事件写进会话日志。插件不缓存要补给手机的内容，重连时从日志重新读。
5. **插件停用、电脑关闭「允许手机远程」**：同样只断连接，不停回合。正在等的审批留在桌面上。只有电脑退出才会停回合，这和桌面自己的行为一致。
6. **手机在等审批时断开**：审批继续在桌面上等；手机重连后 `approvals.watch` 的初始列表里还有它（§7.2）。审批出现时一台手机都没连着也一样：只要远程开着就已经登记（§7.1），被推送叫醒的手机连上来就能答。

### 6.3 断线续传

协议要求（companion-v1 §5.3）：`sessions.open` 带 `sinceSeq` 时能给增量就给 `delta`，否则给 `snapshot`；`refresh` 列出的未完结条目一并给最新版本。

难点是条目的 `seq`、`id`、`rev` 必须在重连前后保持一致，而 DSH 的事件和协议的条目不是一一对应（一个工具调用对应调用和结果两个事件；逐字输出在提交前没有 DSH 编号）。

【建议】做法：

- **条目编号索引**：每个会话一份，记「DSH 事件编号 → 条目 id、条目 seq、条目 rev」。条目 seq 由插件按会话递增分配，第一次看到某个条目时分配，此后不变；每多一个属于它的 DSH 事件 `rev` 加一。
- **索引只记编号，不记内容**。内容永远从 DSH 日志读出再翻译。索引存在插件数据目录，按会话一个小文件（追加写），会话删除时一起删。
- **索引还记「`requestId` → 设备标识」**：手机发的每条消息（`sessions.prompt`、带 `parts` 的 `sessions.create`）在调用 DSH 之前写入，跟着会话一直保存，用来算 `user-message` 的 `from`（§5.2）和 `wake done` 发给谁（§10）。它和 §6.4 的 24 小时幂等记录是两回事。索引丢失时这部分也丢，手机发的旧消息会显示为 `desktop`，这是唯一的代价。
- **索引是可以丢的**：每份索引带一个起点 `baseSeq`（建立时取当前毫秒数乘 1000，低于 2^53）。手机给的 `sinceSeq` 小于 `baseSeq`，或者大于索引里最大的 seq，一律回 `snapshot`。所以索引损坏、被删、插件重装，最坏是多传一次快照，不会出错位。
- **逐字输出**：开始时就给这条助手消息分配条目 id 和 seq，记下 `attemptId`；提交帧 `end.outcome.committed.seq` 到来时，把那个 DSH 事件编号记到同一个条目上。实测（§14 第 4 项）提交帧的 `seq` 就是日志里那条 `assistant/message` 的编号；而且逐字输出期间日志里会插进别的事件（实测插进了一条 `session/title`），所以不能用「开始时的游标加一」去猜，必须等提交帧。被放弃（`abandoned`）的就发 `item.update` 把它改成一条 `notice`。所以重连后从日志算出来的还是同一个 id。
- **处理 `sinceSeq`**：用 `sessionController.events({address, throughSeq})` 从日志读出「索引里 seq 大于 `sinceSeq` 的条目」对应的事件，加上 `refresh` 里列的条目，翻译后按 seq 升序返回 `delta`；然后打开 `follow` 接实时事件。读日志和打开 `follow` 之间的空隙用 `follow` 快照的 `cursor` 对齐：快照里有、刚才没发过的事件补发 `item.add` / `item.update`，已经发过的跳过。
- **第一次打开、没有 `sinceSeq`**：最近 `limit` 条，`snapshot`。

断线期间插件不为这台手机做任何事；所以断开一小时和断开五秒，重连的成本一样。

### 6.4 请求标识的幂等

- `sessions.prompt`：DSH 本身按 `requestId` 幂等，插件不用自己防重；但「同一个 `requestId` 配不同内容」要回 `conflict`，DSH 不管这个，插件记 `requestId → 内容摘要、结果`，保留 24 小时，持久化（插件重启后手机重发也要认得）。
- `sessions.create`：DSH 的 `create` 不幂等。插件先查 `requestId` 记录，有就返回原来的 `sessionId`；没有才建，并在调用 DSH 之前先把「正在建」写盘，避免插件中途重启时重复建会话。
- `attachments.put`：同 `requestId` 返回原来的 `attachmentId`。

## 7. 审批与提问

### 7.1 怎么挂进 DSH 【建议】

DSH 给了两种办法（复核时比较过）：

| 办法 | 做法 | 取舍 |
| --- | --- | --- |
| A. 瀑布监听器（选这个） | `ctx.on('approval/request', handler, {prepend: true})`；handler 里同时调 `next()`（交给桌面窗口）和等手机的回答，先到的生效；手机先答时中止交给 `next()` 的那份信号，桌面上的卡片随之收起 | dsh-wechat 已经在线上用（`bridge.ts:3646-3757`、`index.ts:238-262`），行为验证过。插件能拿到每次回答的来源 |
| B. 当 Gateway 的事件客户端 | 用机主 Peer 打开 `$events` 流，和桌面窗口平等竞答 | 回答要经私有的 `$events/result` 入口，进程内怎么调没有先例；被别人答掉时只收到 `cancel`，拿不到结果和来源 |

选 A。要点：

- **监听器和手机连接无关**，插件启用时挂上，停用时摘下。
- **「允许手机远程」关着**：直接 `return next()`，行为和没装插件一样。
- **「允许手机远程」开着**：不管此刻有没有手机连着，每一项一出现就在登记表里建一项（分配协议的审批 id，记 `callId`、会话、工具名、详情），推给所有订阅了 `approvals.watch` 的连接，然后竞答。手机这一侧的回答是一个先挂着的等待：没有手机连着时它就一直挂着，桌面照常能答。所以 §10 的 `wake attention` 叫醒的手机连上来时，这一项已经在 `approvals.watch` 的初始列表里，手机能看到、能答。
- 竞答期间手机全断开、再连上：handler 一直等着 `next()` 和手机两边，不因连接变化结束竞答。
- 竞答进行中关掉「允许手机远程」：手机那一侧的等待撤掉，只剩 `next()`，审批留在桌面上。
- **详情**：DSH 的审批请求不带工具参数（§3.1）。实测（§14 第 7 项）确认审批出现时参数已经落盘：日志里先有 `tool/call {callId, name, arguments}`，紧接着才是 `approval/asked`。所以插件用请求里的 `callId` 找同一会话里 `type` 为 `tool/call`、`callId` 相同的事件，取 `arguments` 填 `detail`，截到 8 KiB；万一找不到就不填，手机只能拒绝（companion-v1 §4.4、验收 E 节）。`category` 按工具名映射：命令类 → `command`，写文件类 → `file-write`，联网类 → `network`，其余 `other`。映射表放在插件里，写测试。
- **桌面卡片的收起和桌面先答**：实测（§14 第 2 项）手机一方先答、中止交给 `next()` 的信号后，rc.5 网页界面上的审批卡片自己收起，回合继续；反过来在界面上点「允许一次」，`next()` 返回 `allowed-once`，插件据此记 `by` 为 `desktop`。被中止的那份 `next()` 之后会以 `unavailable` 结束，插件忽略它。
- **和 dsh-wechat 不再共存** 【已定，2026-11-27】：手机 App 和微信最多开一个（§16）。开手机 App 时 dsh-wechat 整个插件被停用，审批链上只有本插件和桌面窗口；开微信时本插件不连中继、broker 不认领审批（`enabled()` 为假，直接 `next()`）。原来设想的「微信、手机、桌面三方竞答」不会再出现。

### 7.2 登记表

`ApprovalBroker` 在内存里保存待处理和最近 10 分钟内结束的审批：

```text
{ id, sessionId, callId, toolName, category, title, detail, reason, createdAt,
  state: pending | allowed | rejected | cancelled,
  by?: { kind: 'device', deviceId } | { kind: 'desktop' } | { kind: 'system' } }
```

- 只放内存就够：审批只在一个回合内存在，插件或电脑重启时回合也没了（DSH 重启后审批的 `signal` 中止，得 `cancelled`）。
- `approvals.watch` 的初始 `items` 是当前全部 `pending` 项，所以手机任何时候重连都能看到还在等的审批。
- 竞答结束的原因映射：手机先答 → `by` 为那台设备；`next()` 先返回 → `desktop`；请求的 `signal` 中止（回合被停、Agent 退出）→ `cancelled`、`system`。

### 7.3 两台手机同时审批（验收 E 节）

时间线（手机 A、B 都连着，桌面也开着）：

```text
审批出现 → 登记表 pending → A、B、桌面都显示
A 发 approvals.answer(allow-once)
  → 登记表原子地改成 allowed、by=A（同一个事件循环里，先检查再改，没有 await）
  → 竞答结束，handler 返回 allowed-once；桌面卡片收起
  → A 收到 {outcome:'allowed'}
  → 所有连接收到 approval.resolved：发给 A 的 by='this-device'，发给 B 的 by='other-device'
B 几乎同时发 approvals.answer(reject)
  → 登记表已不是 pending → 回 already-resolved，details={outcome:'allowed', by:'other-device'}
A 没收到响应、用同样的内容重发
  → already-resolved，details.by='this-device' → 手机按成功处理（companion-v1 §5.5）
```

- **`by` 按收件人改写**：登记表里存的是设备标识，发送时和收件连接的设备标识比较。假电脑现在把 `this-device` 发给所有连接（`tools/fake-host/src/fake-model.js` 的 `#resolveApproval` 加 `#broadcast`），是缺陷，移动仓库那边应该一起修，契约用例补一条两台手机的场景（§11）。
- 判定「先到」只在插件的单线程里做，不依赖网络先后。两条手机的请求谁先被插件处理谁赢。
- 审批 id 用随机串，不用 `callId`，避免同一个 `callId` 在重试中被问两次时混淆。
- 已结束的审批保留 10 分钟，专门为了给迟到和重发的回答一个确定的 `already-resolved`；超过 10 分钟回 `not-found`。
- 同一台手机在两条连接上（旧连接还没断干净）：按设备标识算，两条都是 `this-device`。

### 7.4 提问

和审批同一套竞答，挂 `user-questions/request`。不同之处：

- **限时提问：v1 不认领。** 协议里没有「手机正在显示这个问题」的信号，插件判断不了，所以不调 `attachWait`，Host 照常计时。超时后问题变成迟答（下一条），手机仍然可以回答，回答作为一条新消息送给 agent。手机连着时，提问照常在手机上出现、可以在超时前直接作答。以后要做「手机正在看就暂停计时」，需要先在协议里加信号，到时再定。
- 超时后问题变 `late`（DSH 的 `continued`），推 `question.update`；之后的回答走 `userQuestions.answer(agent, callId, answer)`。
- 手机断开时同样不回答、不抛错（抛错会让工具调用失败）。
- `allowCustom`：DSH 的题目没有这个开关。实测（§14 第 6 项）带选项和不带选项的题目都接受 `custom`，所以一律给 `true`。
- **提问请求里没有 `callId`**（实测：不限时的提问，请求只有 `questions`、`agent`、`signal` 三个键）。插件要自己找它对应的工具调用：在同一会话的 `userQuestions` 投影里找 `state` 为 `open`、题目和请求一致的那一项，用它的 `callId`；投影还没更新时，退一步取这个会话最近一条 `name` 为 `ask_user_question`、还没有 `tool/result` 的 `tool/call`。迟答要用 `callId`（`userQuestions.answer(agent, callId, answer)`），所以这一步不能省。

## 8. 远程操作的限制（remote-trust.md §4.4）

DSH 的直接调用没有访问控制（§3.1），**插件就是唯一的闸门**。原则：协议里没有的一律不提供（companion-v1 §1 第 3 条）；协议里有的，再按下表加限制。

### 8.1 只能在电脑前做的

| 操作 | 插件的处理 |
| --- | --- |
| 开关「允许手机远程」 | 只在设置页，没有对应的协议方法 |
| 信任新手机、移除别的手机、解除「暂停接受新手机」 | 只在设置页。手机只能 `forget` 自己 |
| 改权限预设、开启跳过权限检查的模式 | 协议没有方法；插件不调 `permissionPresets.set`，除了 §8.2 的那一处 |
| 改审批策略、「始终允许」 | 协议没有 |
| 插件、技能、设置、模型配置、账号 | 协议没有 |
| 终端、文件浏览、下载 | v1 不提供（companion-v1 §7） |
| 删除、归档、分叉、改名会话；编辑排队的消息 | v1 不提供 |
| 「续跑」失败的会话（`prompt` 空内容，§3.1） | v1 不提供：手机发空的 `parts` 回 `bad-request` |

### 8.2 手机发起的任务走审批 【已定，2026-11-27】

- `sessions.create` 建出的会话，插件立即 `permissionPresets.set(session, 'workspace-write')`（审批 = ask）。
- 往**已有的**会话发消息：会话**实际生效**的审批设置不是「问」时，回 `forbidden`，手机提示「这个会话在电脑上设置了跳过审批，请在电脑上操作」。
- **按实际设置判断，不按预设名字判断。** 预设名只是一个标签：电脑上可以改预设的内容，`custom` 是由各项设置推出来的派生值（§3.1）。插件读会话实际生效的审批设置（`ask` 或 `never`），只有 `ask` 才算满足；`custom` 同样按这个实际取值判断。读法（§14 第 8 项）：`ctx.approval.overrideOf(session) ?? ctx.approval.config.policy ?? 'ask'`，和审批服务自己的私有方法 `effectivePolicy` 是同一个算式（`interaction/user-approval/src/index.ts:270-281`），两个都是公开成员；`session` 是 Session 对象。拿不到 Session 对象时（会话没有加载），读日志里最后一条 `approval/policy` 事件，新会话建出来时 seq 2 就是它。
- `auto` 用会话的 `permissions` 投影识别：`currentValue` 为 `auto`。
- **`auto` 预设** 【已定，2026-11-27】：它的审批设置写的是 `ask`，但实际上每次调用先由 AI 审查员代批，只有被审查员拒绝的才转给人（`permission-presets/src/index.ts:76-86`）。照字面看它满足「问」，实际上大部分操作不会到人。定为：手机发起的任务把 `auto` 当作不满足，回 `forbidden`（放开的工作区除外）。
- **沙箱是完全权限也算跳过审批** 【已定，2026-11-27，真机联调后】：会话实际生效的沙箱是 `danger-full-access` 时回 `forbidden`，不管预设标签和审批设置是什么。这种状态下命令不受沙箱限制，也就不会因为越出沙箱而触发审批，即使审批写着 `ask`，大部分操作也不会到人。读法和官方 permission-presets 推导预设时一样：`ctx.sandboxPolicy.overrideOf(session) ?? ctx.sandboxPolicy.defaultMode`；会话没加载时读日志里最后一条 `sandbox/mode`。**不看 `permission/preset` 事件**：官方切换访问模式失败时（会话开着持久终端，从完全权限切回去会报错）也会先写下预设标签，标签和实际沙箱对不上，界面显示 Custom（§15 第 8 项）。`auto` 预设本来就是完全权限沙箱，这一条也覆盖它。三条判断合在 `DshAdapter.skipsApprovals({ policy, preset, sandbox })` 一处。
- 电脑上可以对单个工作区放开（设置页里的工作区列表，默认都不放开）。放开的工作区不做上面这些检查。
- 不把「手机发起」写进会话（不加标题前缀、不加投影），只在设置页的设备列表里显示每台手机最近的活动。

## 9. 信任、密钥和中继连接

这一部分基本照搬假电脑，换掉假的票据来源和文件密钥库。

### 9.1 票据和电脑凭据

- 插件拿不到学校的访问令牌本身，用 `ctx.oidcAccounts.authorizedFetch('ustc', url, init)` 请求 ai-bootstrap，它自动带令牌、401 时刷新重试一次。`id.ustc.edu.cn` 已在允许的 origin 里。
- 地址：`POST <bootstrap 前缀>/relay/tickets`（`role: host`）、`POST <bootstrap 前缀>/relay/hosts`（电脑凭据）。前缀从 `tokenworks-bootstrap` 的 `bootstrapUrl` 推出，和现有的 `/report`、`/usage` 一样拼。中继基础地址和签发方地址从取配置的结果里读，不能由用户填。
- 【已定】签发接口要客户端打开 `remote_host` 开关。**开发阶段只用单独的测试客户端，不给现网的 `tokenworks` 客户端打开。** 插件在 `remote` 字段缺失时安静地显示「学校还没有开放手机远程」，不报错。

#### 9.1.1 正式上线时怎么给现网桌面开 【已定，2026-11-27】

ai-bootstrap 的 `docs/CONFIG.md` 写着「旧版桌面遇到不认识的字段会拒绝整份配置」，所以开发阶段一直不敢给 `tokenworks` 开。我核对了本仓**每一个发布标签**（`v0.1.17` 到 `v0.2.205`，共 30 个）里的 `edition/plugins/tokenworks-bootstrap/lib/bootstrap-config.js`：

- 顶层不认识的键一律只放进 `ignoredKeys`（`readBootstrapConfig()` 末尾那行 `Object.keys(document).filter(key => !supported.has(key))`），不报错；109 时代的 `refresher.js:190` 只记一条「已忽略 N 个 Claude 专属键」的日志。
- 109 和 201 以后读取配置的都只有这一个函数，EduWork 核心里没有第二个读取方。
- 会拒收的只有**已知键里面**的非法取值（例如 `inferenceModels` 里的字段类型不对），与新增的顶层 `remote` 无关。

所以从代码看，「旧版会拒收 `remote`」对所有发布过的版本都不成立。CONFIG.md 那句话很可能来自对 Claude Desktop 的担心。

定为分两步上线：

1. **先实测一次**：用测试客户端让 ai-bootstrap 下发 `remote`，分别在装着 0.2.109 和 0.2.205 的机器上登录，确认模型列表、对话都正常，日志里只有「已忽略」。半小时的事，结果写回 ai-bootstrap 的 CONFIG.md，改掉那句话。
2. **再按版本下发**：即使实测没问题，也只给装了本插件的版本下发 `remote`，旧版本的响应保持逐字节不变。ai-bootstrap 已经有按客户端、按版本区间的升级门禁（`CLIENT_UPGRADE_GATES_JSON`，`app/config.py:262-310`，版本取自请求头，`app/audit.py:99` 的 `client_version_from_ua`），给 `remote_host` 加一个同样写法的最低版本（例如 `remote_host_min_version = "0.2.2xx"`）即可，改动很小。这样上线时直接给 `tokenworks` 打开开关，不用新建客户端，也不用担心旧版本。

实测如果发现旧版确实会拒收，第 2 步就从「加保险」变成「必须」，方案不变。
- 手机的票据由插件独立验证（pairing.md §3.2 的五项），用签发方的公钥，只接受 ES256，核对 `iss`、`aud`、`exp`、`typ`。【已定，2026-11-27】JWT 用 `node:crypto` 校验，不引入第三方库，限制写死：
  - 只认 ES256：`alg` 必须是 `ES256`，`typ` 按用途写死（电脑凭据 `tw-host+jwt`）；其余一律拒绝，包括 `none` 和 HS256。
  - 签名按 `dsaEncoding: 'ieee-p1363'`（JOSE 的 `r ‖ s` 原始格式）校验，公钥只用签发方 JWKS 里的 P-256 公钥，按 `kid` 选；不接受令牌自带的公钥。
  - 签名验过之后，再核对 `iss`、`aud`、`exp`、`typ`（以及 `iat` 不在未来 60 秒以外）。
  - 反例测试至少覆盖：`alg: none`、HS256 冒充、换曲线、过期、签发方不对、签名被篡改。
- 电脑凭据：开启远程时申请，启动时和剩余不到 3 天时续期（pairing.md §2.1）。

### 9.2 电脑的两把私钥 【已定，2026-11-27：用 safeStorage，经桌面服务的 bridge】

pairing.md §2 要求放进系统凭据存储，**不能明文写盘**。现状：

- DSH 的 `ctx.credentials` 是 DSH 数据目录下 0600 的明文 YAML（`dsh-credentials-local`），dsh-oidc 和 dsh-remote-access 都存在这里，不满足要求。
- 插件跑在 Host 的 Node 进程里，拿不到 Electron 的 `safeStorage`。本仓也没有任何插件用过系统钥匙串。

三个办法：

| 办法 | 好处 | 问题 |
| --- | --- | --- |
| 1. 改桌面（经 `deepseek.patch`），把 Electron `safeStorage` 的加解密经 `desktopServices` 暴露给 Host | 三个平台一套代码；macOS 钥匙串、Windows DPAPI、Linux Secret Service 都由 Electron 处理 | 要改官方源码，升级 DSH 时多一处要挪的补丁；Linux 上没有密钥环时 Electron 会退回明文，要检测 `getSelectedStorageBackend()` 并拒绝 |
| 2. 插件调系统命令（`security`、PowerShell 的 DPAPI、`secret-tool`） | 不改官方源码 | macOS 的 `security` 写入时口令出现在命令行参数里，同用户的进程看得到；三套代码 |
| 3. 存在 `ctx.credentials` | 最省事 | 违反 pairing.md §2，需要负责人改规范 |

定为办法 1：

- 私钥用一把 32 字节的随机包装密钥加密，写进插件数据目录；包装密钥交给 `safeStorage` 加密保存。
- 系统凭据存储不可用时**不允许开启远程**，设置页说明原因。Linux 上 `getSelectedStorageBackend()` 返回 `basic_text` 也算不可用。
- **怎么交给 Host**【已定，2026-11-27】：不改 `deepseek.patch`。Host 插件用的 `desktopServices` 是本仓 dsh-desktop-pet 包里单独的一项 `eduwork-desktop-services`（`tools/build-campus.mjs` 无条件插入，和宠物本身那一项无关）。它经同一个包里在 Electron 主进程运行的 `lib/electron/bridge.mjs`（本机回环地址加令牌）调桌面原生能力，选目录、打开登录页都走这条路。在 bridge 上加 `/v1/secure-storage/status|encrypt|decrypt` 三个接口，主进程里调 `safeStorage`；`desktopServices` 加对应方法；SOURCES.json 给 dsh-desktop-pet 登记 localChange。
- **设置页区分两种情况**：`eduwork-desktop-services` 这一项被停用（插件没有提供 `desktopServices`）时，提示「需要在内置插件里启用『桌面服务』」；插件在、但本机系统凭据存储不可用时，提示「本机的系统凭据存储不可用」。关掉桌面宠物本身不影响远程。

- **身份读不出来时，插件绝不自己清空** 【已定，2026-11-27，真机联调后】：
  - 系统凭据存储此刻不可用（桌面服务比本插件晚启动）：状态「不可用」，照常退避重试，身份和已信任的手机都不动。
  - 存储在、但解不开或身份文件不对（钥匙串锁着、弹窗被拒、换了 Mac、重置过钥匙串、Safe Storage 条目被删、文件损坏）：同样不动，继续退避重试（锁着的钥匙串解锁后自动恢复），设置页显示「读不出这台电脑的远程身份（系统钥匙串不可用或已更换）」和按钮「重置远程身份」。
  - 点按钮前写清后果：已信任的手机都要重新信任，中继上的旧电脑会被移除，不能撤销。确认后才删身份、清手机列表、让中继移除旧电脑（旧身份还在时用它向中继注销自己，relay.md §4.1；做不到就只记日志，旧凭据 7 天后自然过期。2026-12-12 起中继的 `DELETE v1/hosts/{hostId}` 要求仍被信任的手机签名，电脑不再用账号票据删），再用新身份连接，审计记一条 `identity-reset`。
  - 唯一的自动重来是开发联调用的进程内临时密钥随进程过期（`identity-expired`），正式版不会用到。

### 9.3 设备记录

- 设备列表（标识、公钥、名称、平台、信任时间、最近连接）存插件数据目录，原子写（先写临时文件再改名），**移除先落盘再生效**，落盘失败就断开全部远程连接并报错（pairing.md §6）。照搬假电脑 `FakeHost#removeDevice` 和 `#failStop`。
- 连上中继时用 `registered.devices` 对账，本地多出来的视为已被紧急移除。

### 9.4 信任确认的界面

- 设置页里的「手机远程」一节：开关、设备列表（可移除）、「移除全部手机」、「有手机多次请求接入」的记录和解除按钮。参照 `dsh-remote-access/src/client/index.tsx` 的注册方式（`settings.section`）。
- 新手机请求时：有桌面宠物的通知服务就发一条需要处理的通知，点开跳到设置页；设置页里弹确认框，显示设备名、平台、接入时间和 6 位核对码（三位一组，等宽大字）。通知里**不放**「信任」按钮，只能到设置页点。
- 2 分钟超时、同时只有一个待确认、连续 3 次拒绝、超时或手机在 `enroll-pending` 之后自己断开（2026-12-12 起计入）后暂停 1 小时，都照 pairing.md §3.3 和假电脑。核对码混入电脑在 `enroll-pending` 里给的随机数（pairing.md §3.4，通道协议 /2），只接受 `channel: 2`。

### 9.5 中继连接

- 照搬假电脑 `relay-control.js`：控制连接、每 30 秒 `ping`、24 小时由中继关闭后重连、关闭码按 relay.md §10 的退避表。
- 电脑休眠唤醒后控制连接会断：按退避自动重连，不需要用户操作。
- 单条连接的上限、积压上限按 pairing.md §7。

### 9.6 电脑退出登录或换账号 【已定，2026-11-28】

中继在电脑标识**第一次登记时就把它绑到那个账号**，之后别的账号来登记同一个标识，以 4403 关闭（relay.md §4）。已信任的手机也都属于旧账号，它们的票据过不了 `sub` 核对（pairing.md §3.2 第 3 条）。所以**换账号**不能沿用任何东西；但**退出登录**不等于换账号。

负责人 2026-11-28 定（11-28 Linux 验证时发现：第一版把「启动时还没登录」也当成退出，每次重启都清掉手机、换身份、关开关）：

**退出登录、启动时还没登录、登录状态未知：只暂停。**
- 插件监听 `oidc/accounts-changed`；状态不是 `connected` 时暂停：断开中继控制连接和全部手机连接（回合不停，§6.2 第 5 条），不接受连接。设置页写「已退出学校统一身份认证，手机远程暂停。重新登录同一账号后自动恢复，已信任的手机保留。」
- 身份文件、已信任的手机、「允许手机远程」开关**都不动**。插件自己不做任何重置。
- 重新登录（`connected` 或 `tokenworks/account-switched`）后解除暂停，照常连中继；登录的是谁由下一步判断。
- 开发联调用本机开发签发方，账号固定，和桌面的学校登录无关，所以开发模式下不跟随这些信号。

**换成另一个账号：重置一次。**
- 判断只用确定的账号标识：每次申请票据时，签发方返回的 `account` 和身份文件里记的账号比较。拿不到账号（签发方报错、要求登录、返回空值）一律当作暂时不可用、退避重试，**绝不当成换账号**。
- 确定不同时按顺序做：
  1. 断开中继和全部手机连接。
  2. 请中继删除旧电脑，失败只记日志。**先注销、再删身份**（删了私钥就签不了名），并且先断开自己的控制连接（注销时中继会以 4403 关掉它，不按 §10 重连）。
     - 首选「电脑用自己的凭据注销自己」（relay.md §4.1，负责人 2026-11-28 同意由移动端加，分支 feat/relay-host-unregister）：一次性连接 `v1/host/unregister`，用旧身份的签名密钥签中继给的 nonce，带上旧的电脑凭据，不需要票据，所以换账号后也删得掉。插件把最近一份电脑凭据存在本插件的 `state.json`，重启后也能用；它单独没有用，还要私钥签名。
     - 做不到（身份读不出来、凭据过期、中继还没有这个路径）时不再有退路：2026-12-12 起中继的 `DELETE v1/hosts/<hostId>` 要求本账号一台仍被信任的手机签名（信任链评审中 6），账号票据删不掉。旧登记等凭据过期（最多 7 天）后不再列给手机。
     - 都失败时旧登记留在中继上，占一个名额，直到它的电脑凭据过期（中继只数未过期的登记）。
- **名额（负责人 2026-11-28 定）**：每个账号最多 2 台电脑，过期的登记不占名额。
  - 中继：`--max-hosts-per-account`，默认 2（移动端分支 feat/relay-host-unregister）。满了时先发 `{"t":"rejected","reason":"host-limit"}`，再以 4403 关闭 `v1/host`。
  - 签发方（ai-bootstrap）：满了时申请电脑凭据返回 409 `host_limit`。默认值在分支 feat/relay-two-hosts 改成 2 台，**待部署**；部署前线上仍是 5 台。
  - 插件遇到任何一边的名额满，都把状态记为 `host-limit`（记下是中继还是签发方）并**停下，不自动重试**（relay.md §10：4403 不重连）。随后用当前账号的票据查 `GET v1/hosts`，把凭据验证得过的其他电脑名字放进状态。
  - 设置页列出这些名字：「这个账号已经有 N 台电脑在用手机远程：A、B。请先在手机上（我的 → 我的电脑）移除一台，或在那台电脑上点「重置远程身份」，再把上面的开关关掉、重新打开。」N 是实际查到的台数，不写死上限。查不到名字时给不带名字的同一句话。关开关本身不释放名额（见上）。
  - 没有原因的 4403 同样停下，状态记为 `blocked`。
  3. 清空已信任的手机（先落盘，§9.3）、待确认的接入请求。
  4. 删掉身份，下一轮按新账号生成新身份、申请电脑凭据、登记。新的 `hostId` 和旧账号没有任何关系。
  5. 「允许手机远程」**保持原样**：开着就按新账号继续，手机要在新账号下重新信任。
  6. 审计记一行 `account-switched`（旧 `hostId`、中继是否删掉）。
- 设置页一周内显示「换了学校账号，之前信任的手机已全部移除；手机需要在新账号下重新信任这台电脑。」

同样用在「重置远程身份」（§9.2）：身份还读得出来时先注销自己，读不出来就只能用当前账号的票据删。关闭「允许手机远程」**不**注销：注销会连带删掉中继上这台电脑名下的手机登记，日常关了再开就得重新信任每台手机，代价不值得。

测试（`test/account-unit.test.mjs` 不需要中继，`test/account.test.mjs` 接真实中继和开发签发方）：重启时未登录只暂停、退出后同账号再登录不用重新信任、换账号重置一次（新中继上旧电脑被注销、旧中继上删除失败只记日志）、拿不到账号或要求登录时不重置、开发模式不跟随。pairing.md 里对应的规则由移动仓库补（§11）。

### 9.7 电脑名称

- **从哪来**：第一次开启远程时取系统的计算机名（`os.hostname()`，去掉 `.local` 这类后缀），截到 64 个码点；取不到就用「我的电脑」。名称写进电脑凭据，手机只从验证过的凭据里读（pairing.md §2.1）。
- **能不能改**：能，在设置页改。改名后插件重新申请电脑凭据、重新登记，手机下次列电脑时看到新名字。不改 `hostId`，已信任的手机不受影响。
- **同名电脑**（负责人 11-27 定，进首发；移动仓库 `screens.md` §11）：
  - 设置页显示**完整的电脑标识**（43 个字符，等宽，可复制），用来和手机上的「标识尾号」和电脑详情页核对。
  - 改名（包括第一次取默认名）时，插件用一张不带标识的 `host` 票据调中继的 `GET v1/hosts`（relay.md §8），验证每份凭据后比较名称：去掉首尾空白、不分大小写相同即算同名，提示「这个账号下已有一台叫『××』的电脑，手机上会用标识尾号区分，建议换个名字」。只提示，不阻止。
  - 列不出来（中继不在线、票据失败）时不提示，不影响改名。

### 9.8 本地审计日志

插件在自己的数据目录写一份审计日志，一行一条 JSON，只记标识和时间，**不记任何内容**：不记消息正文、工具参数、审批详情、会话标题；手机只记标识、平台和设备名。

| 事件 | 字段 |
| --- | --- |
| 远程开启、关闭 | `time`、`hostId`、`account` |
| 新手机请求接入、信任、拒绝、超时 | `time`、`deviceId`、`platform`、`name`（设备名，机主在确认框里看到的那个） |
| 手机移除（电脑上移除、手机 `forget`、紧急移除、换账号清空） | `time`、`deviceId`、`by` |
| 手机连上、断开 | `time`、`deviceId`、`code`（关闭码） |
| 从手机发任务（`sessions.create`、`sessions.prompt`）、停止（`sessions.cancel`） | `time`、`deviceId`、`sessionId`、`requestId` |
| 在手机上处理审批、回答提问 | `time`、`deviceId`、`sessionId`、`approvalId` 或 `questionId`、`toolName`、`outcome` |
| 被 §8 拒绝的请求（`forbidden`） | `time`、`deviceId`、`method`、`sessionId` |

- 文件权限 0600，按天切分，保留 180 天（和中继的审计日志一致，relay.md §12）。
- 设置页的设备列表从这份日志里取「最近活动」（§8.2 最后一条）。
- 写不进去不影响功能，在设置页显示一条警告。
- `toolName` 是工具名（例如 `shell`），不是参数，可以记。

## 10. 推送触发

按 push.md §7（【建议】），由 `PushPolicy` 决定：

| 事件 | 发 | 给谁 |
| --- | --- | --- |
| 新审批或提问，且**此刻没有任何手机连着** | `wake attention` | 全部设备（`deviceIds: []`） |
| 手机发起的那一轮结束（`api-session/status` 从运行变为不运行；出错、被停止也算） | `wake done` | 发起这一轮的设备，从索引里的「`requestId` → 设备」查（§6.3） |
| 电脑上发起的一轮结束，且这一轮跑了 2 分钟以上（负责人 2026-12-10；`DESKTOP_TURN_DONE_AFTER_MS`），当前没有手机连着 | `wake done` | 全部设备（`deviceIds` 为空）；手机关了「任务结束时提醒我」的，中继按登记的 kinds 不推 |
| 已有手机连着 | 不发 | 连着的手机实时看到 |
| 在电脑上处理掉的 | 不发 | |

- 同一项待处理只叫醒一次（按审批 id 去重）。
- 关闭「允许手机远程」时不发任何推送。
- 这正好覆盖了验收 B 节那一条：手机锁屏断开后，任务做完时收到「做完了」，点开重连、补内容。

## 11. 需要改协议或移动仓库的地方

本文不改移动仓库。下面几项由移动仓库跟进：

1. **假电脑的 `by` 缺陷**（§7.3）：移动仓库跟进。`approval.resolved` 和 `already-resolved` 的 `by` 要按收件连接改写，补一条两台手机的契约用例（A 先答，B 收到 `other-device`，B 再答得到 `already-resolved`）。
2. **companion-v1 §9 的 DSH 对应表**按 §3.1 更新（`session/events`、`session/state`）。
3. **companion-v1 §10 第 2 条**（续传值不值得做）：本文的答案是做，办法见 §6.3。
4. **DSH-INTERFACES.md** 按 §3.1 回写。
5. **契约用例补一类**：现在的用例只描述手机端的状态（`expect`）。电脑端的测试办法见 §12.1，如果大家认可，在 companion-v1 §8 加一句「电脑实现用场景脚本里的 `send` 驱动、对 `receive` 做结构比较」。
6. **pairing.md 补电脑换账号的规则**（§9.6）：移动仓库跟进。换账号时电脑换一套新身份、清空已信任的手机，手机上这台旧电脑随凭据过期消失。
7. **ai-bootstrap 的 CONFIG.md**：实测后改掉「旧版桌面会拒绝整份配置」那句，并加 `remote_host` 的最低版本（§9.1.1）。这一项属于 ai-bootstrap，由负责人这边处理。
8. **假电脑的版本提示方向反了**（实现时契约测试发现）：移动仓库跟进。`tools/fake-host/src/secure-connection.js` 里 `version-unsupported` 的 `upgrade` 写成 `highest < 1 ? 'host' : 'client'`。手机只支持更高的大版本时，应该提示升级电脑（`host`），现在正好相反。本插件已按 companion-v1 §3 写对。

## 12. 验证计划

### 12.1 自动测试（插件仓库内，每次提交跑）

| 层 | 内容 |
| --- | --- |
| 契约用例 | `fixtures/v1/` 全部 35 个：`c2h` 的 `valid` 能解码、`invalid` 被拒绝且不影响同连接的其他请求、`tolerate` 不报错；`h2c` 的帧插件自己也要产出同样合规的帧（用 companion-protocol 的校验函数检查插件的每一个输出）。`scenario` 用一个假的 DSH（见下）驱动：按 `send` 发请求，把插件的响应和 `receive` 做结构比较（忽略时间戳、订阅号这些由电脑分配的值） |
| 通道向量 | `packages/channel-core/vectors/` 全部向量，对 vendor 的 Wasm 跑一遍 |
| 翻译 | `translate()` 的表驱动测试：DSH 事件序列 → 条目；同一序列分两段喂进去，结果和一次喂完相同（续传一致性） |
| 续传 | 索引正常、索引丢失、`sinceSeq` 过大过小、`refresh` 混着已完结条目 |
| 审批竞答 | 远程开着但没有手机连着时出现、之后手机连上来答；远程关着时直接交给桌面；桌面先答、手机先答、两台手机同时答（同一事件循环内连续两次 `answer`）、手机答完重发、手机断开后桌面答、回合被停 |
| 断线不停回合（单元级） | 假 DSH 记录所有 `cancel` 调用；手机连接在回合中途断开（关闭码 1000、4410、直接丢 TCP）后，断言 `cancel` 调用次数为 0、审批没有被回答 |
| 端到端（不真跑模型） | 本地中继（移动仓库 `server/relay` 的开发模式）+ 插件 + 移动仓库测试里的设备客户端（`tools/fake-host/test/helpers/device-client.mjs`）。走一遍：请求信任 → 设置页确认 → `hello` → 列会话 → 发消息 → 断开 → 重连 `sinceSeq` |

假的 DSH：实现 `sessionController`、两条瀑布和日志读取的最小接口，事件序列从录下来的真实会话日志回放。录制脚本另写。

### 12.2 真机验证（交付前，在真实桌面应用里）

用开发身份的测试构建，开发签发方 + 本地中继（移动仓库 `tools/fake-host/README.md` 的步骤，把假电脑换成桌面）；签发方上线后再用测试客户端对真实签发方各跑一次。**不给现网的 `tokenworks` 客户端开 `remote_host`。**

| # | 场景 | 通过的标准 |
| --- | --- | --- |
| 1 | 信任流程：确认、拒绝、超时、忙、3 次后暂停、手机等待时断开 | 和 pairing.md §3.3 一致；核对码两边相同 |
| 2 | 会话列表、内容、流式、图片 | 和桌面窗口看到的一致 |
| 3 | **长任务断网**（§12.3） | 回合跑完、无「已停止」；重连补齐、不重复 |
| 4 | 长任务中手机锁屏、切后台各一次 | 同 3 |
| 5 | 审批：桌面先答 / 手机先答 | 另一边的卡片收起、显示结果 |
| 6 | **两台手机同时审批**（E 节） | 一台生效，另一台显示「已在另一台设备上处理」，桌面卡片收起 |
| 7 | 手机在等审批时断网，桌面处理，手机重连 | 手机上显示已由电脑处理 |
| 8 | ~~手机、桌面、微信三方同时在线答同一个审批~~ | **因互斥取消**（§16）。改为：打开一边时，另一边确实停掉（§16.3） |
| 9 | 手机往跳过审批的会话发消息 | `forbidden`，电脑上没有任何变化 |
| 10 | 电脑休眠再唤醒、中继重启 | 自动重连，手机能再连上 |
| 11 | 在电脑上移除手机、手机上 `forget`、紧急移除 | 立即断开，之后连不上 |
| 12 | 关闭「允许手机远程」时有回合在跑 | 回合照常跑完 |
| 13 | 没有手机连着时出现审批，推送叫醒手机，手机连上来处理 | 手机上能看到并批准，桌面卡片收起 |
| 14 | 电脑上退出登录、换另一个账号登录 | 远程关闭、设备列表清空、`hostId` 变了；新账号重新开启后能正常登记，旧手机连不上 |
| 15 | 改电脑名称为同账号下另一台电脑的名字 | 设置页提示同名；手机上两台都带标识尾号 |
| 16 | 往 `auto` 预设、`custom`（实际为 `never`）的会话发消息 | 按 §8.2 的结论处理 |
| 17 | 以上操作之后查审计日志 | 每件事都有一行，没有任何内容 |

Windows、macOS 各跑一遍；Linux 跑 1、3、6。

### 12.3 「长任务断网」验证记录（交付时必须附）

步骤：

1. 桌面开启远程，手机已信任并连上。记录桌面版本、DSH 提交、插件提交、手机平台和版本。
2. 手机上新建会话，发一个至少要跑 5 分钟、中间有多次工具调用的任务（例如「在这个仓库里跑完整测试，失败的逐个分析原因，最后写一份总结」）。工作区放开审批，免得中途停下等审批；另跑一次带审批的，见第 7 步。
3. 看到第一个工具调用开始后，手机打开飞行模式。记下时间和手机上最后一个条目的 `seq`。
4. 在桌面上看这个会话一直跑到结束。截图，记下结束时间和最后一个事件的编号。检查插件日志里没有 `cancel`。
5. 结束后再等 1 分钟，手机关飞行模式、回到 App。
6. 记录：手机发出的 `sessions.open` 带的 `sinceSeq`、返回的 `mode`、补上的条目数；对照桌面上的内容逐条核对没有缺、没有重复，最后一条是总结。
7. 重做一次，这次在断网期间让 agent 发起一个审批：在桌面上批准，确认回合继续；手机重连后这项审批显示「电脑已处理」。

记录模板：

| 项 | 值 |
| --- | --- |
| 日期、记录人 | |
| 桌面版本 / DSH 提交 / 插件提交 | |
| 手机平台 / App 版本 / 机型 | |
| 任务内容 | |
| 断网时刻、断网前最后的 `seq` | |
| 回合结束时刻、是否出现「已停止」 | |
| 插件日志里的 `cancel` 次数 | 应为 0 |
| 重连时的 `sinceSeq`、返回的 `mode`、补上的条目数 | |
| 内容核对（缺、重、顺序） | |
| 带审批的那一次 | |
| 截图 | |

## 13. 负责人的决定

2026-11-27 负责人确认：下面六项都按建议走。

| # | 事项 | 结论 |
| --- | --- | --- |
| 1 | 电脑私钥放哪（§9.2） | 改桌面暴露 `safeStorage`；不可用时不允许开启 |
| 2 | 共享包怎么进本仓（§4.3） | vendor 加同步脚本 |
| 3 | 往跳过审批的已有会话发消息（§8.2） | 拒绝，电脑上可按工作区放开 |
| 4 | 手机长时间离线时，待处理的审批是否在电脑上自动取消（companion-v1 §10 第 4 条） | 不自动取消。审批本来就在桌面上等，和没有手机时一样 |
| 5 | 手机发起的会话是否在电脑上做标记（§8.2） | 不改会话，设置页里看 |
| 6 | dsh-remote-access 怎么处理 | 继续随包停用；本插件上线后另提一个删除它的合并请求（11-29 已删） |

11-27 移动仓库审阅后新增的两项，负责人当天按建议定了：

| # | 事项 | 结论 |
| --- | --- | --- |
| 7 | 手机发起的任务遇到 `auto` 预设的会话（§8.2） | 当作不满足审批，回 `forbidden` |
| 8 | 正式上线时怎么给现网桌面开远程（§9.1.1） | 先用 109 和 205 实测一次，再在 ai-bootstrap 按客户端版本下发 `remote`，之后直接给 `tokenworks` 打开开关 |

## 14. 实现前的实测（2026-11-27 已做）

### 14.1 怎么测的

- **Host**：本机装的 0.2.205 自带的 DSH 运行时（`desktopVersion` 0.2.2-rc.5，即锁定的 `9c2670d3`），用它的 `dsh web` 无界面启动，只监听 `127.0.0.1`。`DSH_HOME` 指向一个临时目录，不碰本机任何真实的数据目录和配置；关掉了遥测（`otel`、`session-telemetry-otel`、`desktop-product-telemetry`）和 `deepseek-account`。
- **模型**：本机回环地址上一个按脚本回复的假 OpenAI 兼容服务（`llm-pi-ai` 的自定义路由），不连学校平台，也不连任何外部服务。脚本按场景给出文字、`bash` 工具调用（含申请越权、触发审批的）、`ask_user_question`。
- **插件**：一个一次性的探针插件，用 `cordis.patch.yml` 的 `insert` 装进这个临时 Host。它直接调 `ctx.sessionController`，按 §7.1 的办法挂审批和提问的瀑布监听器，把全部事件写进日志。
- 第 2 项需要桌面界面：用同一个 Host 的网页界面（就是桌面里那套界面）在应用内浏览器里打开，观察卡片、点「允许一次」。
- 探针、假模型和日志都在会话的临时目录里，没有进本仓；测完已停掉进程。没有用到任何令牌、私钥或学校登录。

### 14.2 结论

| # | 问题 | 结论 | 证据 | 对设计的影响 |
| --- | --- | --- | --- | --- |
| 1 | 直接调 `prompt` 后立即停用发消息的插件，回合是否继续 | **继续。** | 发消息的子插件在第 1 步（`sleep 3`）运行中被 `dispose()`；之后五步工具调用全部跑完，`turn/end` 的 `reason` 为 `completed`（seq 52） | §6 的保证成立，不用改 |
| 2 | 中止交给 `next()` 的信号后，桌面卡片是否收起 | **收起。** 反过来桌面先答，`next()` 返回结果 | 等待 90 秒后探针以「手机」身份答 `allowed-once` 并中止信号：网页上的「Waiting for approval」卡片消失，回合显示「Completed」。另一次在网页上点「允许一次」：探针收到 `next()` → `allowed-once`。被中止的 `next()` 之后以 `unavailable` 结束 | §7.1 补了这两点；被中止的那份结果要忽略 |
| 3 | `approval/asked`、`approval/decided` 是否出现在 `follow` 和 `events` 里 | **都出现。** | `follow` 的增量里 seq 17 `approval/asked {id, toolName, callId, reason}`、seq 18 `approval/decided {id, outcome}`；`events()` 读出的全量日志里同样有 | §5.2 的 `approval` 条目可以直接从日志翻译；重连后也能从日志恢复 |
| 4 | 逐字输出提交帧的编号是不是那条助手消息的编号 | **是。** | `end.outcome = {kind:'committed', eventType:'assistant/message', seq:15}`，日志 seq 15 正是那条 `assistant/message`。开始帧 `startedAfterSeq` 是 13，中间插进了 seq 14 `session/title` | §6.3 补一句：必须等提交帧，不能按开始时的游标推算 |
| 5 | `follow` 的监听缓冲区有没有上限 | **没有。** | `api/session-controller/src/history/listener.ts:176-300`：`ListenerBuffer` 用一个不限长的 `Deque` 存，只在信号中止或所属 Context 释放时清空 | §6.2 第 3 条维持：手机断开时必须立即中止这台手机的 `follow` |
| 6 | 提问的 `custom` 是否所有题目都接受 | **都接受。** | 一道带两个选项、一道不带选项，都回 `{selected:[], custom:"…"}`；工具结果原样带回，回合正常结束。另外发现：**提问请求里没有 `callId`**，只有 `questions`、`agent`、`signal` | §7.4 去掉【待定】；补了怎么找回 `callId` |
| 7 | 审批出现时工具参数是否已经在日志里 | **已经在。** | 收到 `approval/request` 的那一刻读日志：seq 15 `assistant/message`（含工具调用和完整参数）、seq 16 `tool/call {callId:'call_2', name:'bash', arguments:'{"command":"echo hi > …", "sandbox_permissions":"danger-full-access", …}'}` 都已落盘，`approval/asked` 是 seq 17 | §7.1 的详情做法成立，取 `tool/call` 的 `arguments`。手机审批能看到完整命令。网页界面的卡片也是这样显示命令的 |
| 8 | 读实际生效的审批设置用哪个接口 | **`ctx.approval.overrideOf(session) ?? ctx.approval.config.policy ?? 'ask'`。** | 审批服务的私有方法 `effectivePolicy` 就是这个算式（`interaction/user-approval/src/index.ts:270-281`），`overrideOf` 和 `config` 都是公开的。实测新会话读出 `override: 'ask'`、`configured: 'ask'`；日志 seq 2 是 `approval/policy {policy:'ask'}` | §8.2 写明读法；`auto` 用 `permissions` 投影的 `currentValue` 识别 |

顺带确认的：

- 桌面网页界面在审批发出之后才连上，也能收到这项审批（Gateway 的补投，即 §3.1 表里「多客户端」一行的「重连重投」）。
- 桌面界面连着时，审批等待期间 `session/state` 的 `pendingInput` 是 `["approval"]`（§3.2）。
- 新会话的前三条日志固定是 `permission/preset`、`sandbox/mode`、`approval/policy`。

### 14.3 仍然要在真实桌面里补测的

这次用的是无界面的 `dsh web`，和桌面应用是同一套 Host 和界面，但下面两项和桌面的外壳或别的插件有关，实现阶段在开发身份的桌面构建里再测：

1. ~~和 dsh-wechat 同时挂瀑布监听器时的三方竞答（§12.2 第 8 条）。~~ **因互斥取消**（§16）。
2. 桌面外壳提供 `safeStorage` 的补丁（§9.2）。2026-11-27 真机联调已通过。

## 15. 实现说明（2026-11-27，分支 `feat/tokenworks-remote`）

插件按本文实现，和设计不一样或者设计没写到的地方记在这里。

| # | 地方 | 怎么做的 | 原因 |
| --- | --- | --- | --- |
| 1 | 审批的协议 id（§7.2） | 由「会话 + 工具调用的 callId」算出来（`ap_` 加哈希），审批条目和 `approvals.watch` 里的审批各自算出同一个值 | 审批监听器拿到请求时，`approval/asked` 还读不到，没法直接用 DSH 的审批 id。原来的写法让手机答的审批在条目里显示成「电脑处理」 |
| 2 | 审批详情、提问的 callId | 不用已打开的会话视图，直接读一次日志 | 视图的实时事件可能还没处理到这次工具调用。端到端测试复现过详情为空 |
| 3 | 等确认时手机走了 | 数据连接一关就作废这次接入请求，设置页的确认框随之消失 | 原来要等 2 分钟超时 |
| 4 | `attachments.get` 的 `thumb` | 给原图，不缩放 | 零依赖，Host 里没有图片缩放；手机端本来也会按显示尺寸缩放。以后需要时改由桌面服务做 |
| 5 | 开发联调 | 配置 `development: true` 时，签发方只能是本机回环的开发签发方（tokenworks-mobile `server/relay` 的 `dev-issuer`）；系统凭据存储换成进程内的随机密钥，不落盘，Host 一重启电脑身份就作废 | 不碰学校的 ai-bootstrap 和现网客户端 |
| 6 | 设置页刷新 | 页面开着时每 2 秒取一次状态 | 新手机的请求要及时出现，倒计时要走；页面关掉就停 |
| 7 | 推送 `wake` | 按 §10 实现，端到端没有覆盖 | 中继的推送发送器还在 `feat/relay-push` 分支，没合并 |
| 8 | 跳过审批的判断（§8.2）加上沙箱 | 实际生效的沙箱是 `danger-full-access` 就回 `forbidden`；沙箱读 `sandboxPolicy.overrideOf(session) ?? defaultMode`，不看预设标签 | 2026-11-27 真机联调：会话开着终端时，从完全权限切回「工作区内修改」会被官方拒绝，但预设标签已写成 read-only，审批是 ask，沙箱仍是完全权限。原规则只看审批和预设，会放行这种会话 |
| 9 | 删掉的会话的条目编号索引 | 收到 `api-session/removed` 时删索引文件；启动时再按会话列表清一次（插件没运行时删掉的会话收不到 removed），列表读不出来就不清 | 真机联调删掉测试会话后，它的索引文件留在 `tokenworks-remote/index/` 里。误删一个索引的后果只是那个会话的手机下次拿全量快照 |
| 10 | 电脑身份解不开时 | 插件自己永远不清空：暂时不可用就退避重试；真读不出来（解不开、文件损坏）也退避重试，同时设置页给「重置远程身份」，用户确认后才删身份、清手机、让中继移除旧电脑（§9.2）。只有开发用的临时密钥过期才自动重来。开发用的退回逻辑按数据选密钥，钥匙串包的身份只交给钥匙串，桌面服务晚到就等它 | 2026-11-27 真机联调：开发包重启时桌面服务比本插件晚就绪，原来的写法锁成了临时密钥，读不出钥匙串里的身份，于是删了身份、清了手机、换了 hostId。正式版里钥匙串锁着或弹窗被拒也会走到同一条路 |
| 11 | 远程控制的设置界面 | 去掉「远程控制方式」三段选择，改成导航里挨着的两页：「远程控制」只管手机 App；「微信控制」由本插件注册、一直在，微信开着时画 dsh-wechat 自己的设置页，停着时是占位页；dsh-wechat 自己的「微信」一项隐藏（§16.5、§16.6）。不改 dsh-wechat 源码 | 2026-11-27 负责人看了第一版的切换交互，觉得三段选择奇怪；看了第二版（合成一页）后纠正为挨着放 |
| 12 | 退出登录和换账号（§9.6） | 退出、未登录、状态未知只暂停，身份和手机都保留，同一账号再登录自动恢复；确定换了账号才重置一次，中继删除旧电脑失败只记日志；开关保持原样 | 2026-11-28 Linux 验证：第一版在启动时未登录就清掉手机、换身份、关开关，旧电脑还留在中继上占名额 |

验证情况：

- 自动测试 41 项（单元 33 项，CI 里跑；端到端 8 项，要有 tokenworks-mobile 检出才跑，见插件 README）。端到端用真实的中继和开发签发方，包括「断线不停回合、重连给增量、不重复」「两台手机同时审批」「没有手机时出现的审批等手机回来」。
- 在 rc.5 的无界面 Host（本机 0.2.205 自带的运行时）里装上插件，对本地中继跑通了：接入和信任、设置页（rc.5 网页设置外壳里的「手机远程」）、发长任务后断网再重连、两台手机审批、提问、移除。
- 还没做、需要负责人或真机的，见 §12.2、§12.3 和 §14.3。

【已定，2026-11-27】学校开放之前隐藏设置页：ai-bootstrap 取配置的响应里没有 `remote`、并且远程没开着时，「设置 → 手机远程」整页不注册。宿主端 `offered()` 判断（缓存 5 分钟，没登录算没开放），设置页每 5 分钟和账号变化时重查。远程开着时一直显示，保证能关掉。

## 16. 远程控制：手机 App 和微信最多开一个 【已定，2026-11-27】

### 16.1 决定

负责人 2026-11-27 定：「USTC 手机 App」和「微信」不能同时开着远程，最多开一个，也可以都不开。

理由：dsh-wechat 由第三方维护，以后的方向我们控制不了。例如它只拦住把会话切成放开权限的预设，却不拦往已经是 `danger-full-access` 的会话发消息，和 §8.2 不一致。互斥之后，开着手机 App 的用户，安全性完全由本插件决定。重度用户、想省心的用手机 App；只想简单用助手的用微信。不改微信插件的这条规则。

同一天负责人看了第一版「远程控制方式」三段选择后改定界面（§16.5）：去掉三段选择，改成导航里紧挨着的两页，「远程控制」只管手机 App，「微信控制」就是微信自己的设置。互斥和迁移的规则不变。

### 16.2 三种状态

内部仍然记成一个值（`state.json` 的 `channel`）：

| `channel` | 设置里看到的 | 本插件（手机 App） | dsh-wechat |
| --- | --- | --- | --- |
| `app` | 「远程控制」开关打开；「微信控制」写「手机远程已开启，微信远程已停用」 | 连中继，接受信任过的手机 | 插件停用：不收不发 |
| `wechat` | 「远程控制」开关关着；「微信控制」是微信自己的设置 | 断开中继，不接受任何连接，审批不认领 | 插件启用，行为和以前一样 |
| `off` | 「远程控制」开关关着；「微信控制」写「微信远程已停用」 | 断开中继 | 插件停用 |

### 16.3 真正互斥的办法：用官方插件管理停用 dsh-wechat，不改它的源码

- 本插件注入官方的 `pluginManager` 服务（`@deepseek-ai/dsh-plugin-manager`，基础 bundle 的 `plugin-manager` 行），用 `listPlugins()` 按 `patchId === 'dsh-wechat'` 找到那一行，再调 `setPluginEnabled(entryId, enabled)`。这和侧边栏「插件」页用户手动开关插件是同一个调用。
- 停用写进用户资料的 `cordis.patch.yml`（`- id: dsh-wechat` 加 `disabled: true`，重新启用时这一行被删掉），重启后仍然有效；有 HMR 时立即生效，dsh-wechat 的整个插件被释放，微信长连接、审批监听器、设置页都随之消失。HMR 在基础 bundle 里默认启用。
- dsh-wechat 不在官方的受保护列表里（`PROTECTED_PLUGINS`），是 bundle 里的普通一行，可以被停用。
- **不改 dsh-wechat 一行源码**，SOURCES.json 不用为它加 localChange。
- 调用结果不是 `applied`（没有 HMR 时是 `restart-required`，被更高优先级的补丁覆盖时是 `overridden`，或者失败）时：
  - 切到「手机 App」：**不开中继**，设置页说明原因（需要重启词元工坊后再选一次，或插件管理不可用）。宁可都不通，也不让两个通道同时开。
  - 切到「微信」或「关闭」：本插件先断开中继（这一步总能做到），再处理微信；微信要重启后才生效时如实提示。
- 顺序：切到手机 App 时先停微信、确认停掉了再连中继；离开手机 App 时先断中继、再动微信。
- 用户在侧边栏「插件」页手动打开 dsh-wechat（本插件听 `plugin-manager/changed`）而当前不是「微信」：本插件断开中继，方式记成「关闭」，再把 dsh-wechat 停回去，设置页记一条提示；要用微信，到「微信控制」里点「启用微信远程」，经原生确认后切换。2026-12-12 起如此（审计 L-4）：此前这里直接改成「微信」，绕过了 `setChannel('wechat')` 的原生确认。停回去没有立即生效（`restart-required` 等）时记「微信没能立即停用」的提示，中继保持关闭，下次启动按「关闭」再停一次。当前是「微信」而 dsh-wechat 被手动停用：改成「关闭」。保证任何时候最多一个通道在工作。
- 启动时核对一次：当前方式要求 dsh-wechat 停用但它是启用的，就停用它（以本插件保存的方式为准）。
- 本插件在「微信」「关闭」下本来就不连中继（`RemoteService.setEnabled(false)`），中继上没有这台电脑，手机连不上；审批 broker 的 `enabled()` 为假，审批直接交给桌面。

### 16.4 老用户迁移

本插件第一次判断状态时（保存的 `state.json` 里还没有 `channel`）：

1. 之前已经打开过「允许手机远程」（`enabled: true`，只有内部测试包会有）→「手机 App」；
2. 否则，登录过微信（`DSH_HOME/wechat/auth/token.json` 存在）或者改过微信设置（`DSH_HOME/wechat/config.json` 存在）→「微信」，行为不变；
3. 否则 →「关闭」。

**学校开放手机远程之前不动微信**：`offered()` 为假（ai-bootstrap 还没下发 `remote`）且用户从没切换过时，本插件不判断状态、不碰 dsh-wechat，所有人的微信照旧。学校开放后第一次判断时才按上面三条定下来并执行。定下来之后，「远程控制」设置页一直显示（即使学校后来又暂停），保证用户随时能换回微信。

两边都关着时 dsh-wechat 被停用，它的设置（扫码登录）也载入不了；「微信控制」页写「微信远程已停用」，点「启用微信远程」后微信的设置出现在同一页，接着扫码即可（§16.5）。

### 16.5 设置页：「远程控制」和「微信控制」挨着放

负责人 2026-11-27 定（看过 #6 后纠正）：两个设置页在导航「功能」组里挨着，不合并成一页。「远程控制」在上，「微信控制」紧挨在下（原来「桌面宠物」的位置），桌面宠物等往后排。导航里不再单独出现 dsh-wechat 自己的「微信」一项。

**「远程控制」（id `tokenworks-remote`）只管 USTC 手机 App**

- 一个开关「允许 USTC 手机 App 远程控制」，下面是在线状态、信任请求、已信任的手机、电脑名称、工作区放开。
- 打开开关时，微信正开着就先出确认卡片：「打开后微信远程会停用，微信里发来的消息不再处理。」确认后才切换（`channel` → `app`）。微信没开就直接打开。
- 关掉开关只关手机远程（`channel` → `off`），不动微信（手机 App 开着时微信本来就是停的）。已信任的手机保留，再打开直接能连。

**「微信控制」（id `tokenworks-wechat`）就是微信自己的设置**

- 开头一句说明，加上「微信由第三方维护，限制没有手机 App 严，例如不会拦住往已放开权限的会话发消息。」
- 微信开着：下面就是 dsh-wechat 自己的设置页（扫码登录和各项设置，§16.6），上面一个「停用微信远程」按钮（`channel` → `off`）。
- 微信停着：这一项不从导航里消失，显示一个简单的页面。手机远程开着时写「手机远程已开启，微信远程已停用。」和按钮「切回微信」，点了先确认「启用后手机远程会关闭，手机 App 不能再连接这台电脑。已信任的手机保留，换回来后不用重新信任。」；两边都关着时写「微信远程已停用。」和按钮「启用微信远程」，不用确认（没有东西会被停掉）。
- 微信要重启才启动（插件管理返回 `restart-required`）时如实写「微信要重启词元工坊后才会启动」。

**侧边栏「插件」页手动启用微信**：按 §16.3 关掉手机远程，方式记成「关闭」并把微信停回去，两页顶部都记一条「微信在「插件」页被启用，手机远程已关闭。」；「微信控制」页显示「微信远程已停用」和「启用微信远程」按钮，点了经原生确认才切到微信（2026-12-12，审计 L-4）。

**学校没开放手机远程时**（这两页都不出现，§16.4）：微信照旧是它自己的「微信」一项，排在同一个位置，不受影响。

### 16.6 「微信控制」怎么做：不改 dsh-wechat 源码

- 微信停用后 dsh-wechat 整个插件被释放，它自己注册的设置页也跟着没了，导航里那一项必然消失。所以「微信控制」这一项由本插件注册（id `tokenworks-wechat`，名称「微信控制」），一直在；dsh-wechat 自己的「微信」一项从导航里隐藏。
- 微信开着时，「微信控制」里画的就是 dsh-wechat 自己的设置页：它在官方插槽 `settings.section` 里注册了一页（id `wechat`，组件只要一个 `t`，按它的词典命名空间 `eduwork.wechat` 绑定）。本插件用官方插槽账本 `ctx.slots.entries('settings.section')` / `ctx.slots.subscribe` 找到这一页，把它的组件原样画出来，`t` 用 `ctx.locale.bind(它的命名空间)`。设置导航本身也是读这本账，用的是同一套公开接口。不能用 `renderSlot('settings.section', { only: 'wechat' })`：子插槽归声明它的设置外壳所有，别的页调用会被拒绝（`SlotOwnershipError`）。
- 微信被启用后（热加载）它的页面注册进账本，「微信控制」里随之出现它的设置；刚启用、还没载入时写「正在载入微信的设置…」。它的组件出错只坏这一块（错误边界）。
- 隐藏 dsh-wechat 自己的一项：tokenworks-desktop 提供的 `settingsSectionOrder` 服务加了 `hide(id)`（返回取消函数，几处都取消才恢复显示）；「微信控制」注册时调 `hide('wechat')`，撤掉时自动恢复。排序表里 `tokenworks-wechat` 紧跟 `tokenworks-remote`，图标用微信的。
- 读不到插槽账本（官方改了接口）、或者没装 dsh-wechat 时，不注册「微信控制」，dsh-wechat 照旧是它自己的一项。
- 所以 **dsh-wechat 一行源码都不改**，SOURCES.json 不用为它登记 localChange。导航名称「微信控制」是本插件那一项的名字，不是改了 dsh-wechat 的词典。

### 16.7 测试

- 单元：迁移的三条默认值；三种状态下 dsh-wechat 的启用状态和中继是否连接；切换顺序（先停后开）；`setPluginEnabled` 不是 `applied` 时不开中继；插件页手动打开 dsh-wechat 时关掉手机远程、方式记成关闭并停回微信（停不掉时有提示、中继不开）；学校没开放时不碰微信；从插槽账本取微信设置页（停用时没有、启用后出现、快照稳定）；设置导航的 `hide`（计数、重复取消、通知）；排序表里「微信控制」紧跟「远程控制」。
- 端到端（真实中继）：微信开着、两边都关时手机连不上（中继上没有这台电脑），打开手机 App 开关后能连上。
- 真机：开发包里看导航两项的位置、没有单独的「微信」；两页来回切，看确认卡片的文字、微信停用时「微信控制」仍在并显示占位页、微信扫码能在「微信控制」里完成、手机能否连接；从「插件」页手动启用微信后手机远程被关掉、微信被停回去，「微信控制」页能经原生确认重新启用。

### 16.8 因此取消的

- §7.1 里和 dsh-wechat 共存、三方竞答的设计。
- §12.2 第 8 项、§14.3 第 1 项：因互斥取消。
- 第一版的「远程控制方式」三段选择，和第二版把两者合成一页的做法（负责人看过后改定为 §16.5 挨着的两页）。
- 真机联调发现的 dsh-wechat 日志措辞（手机先答时它记「answerer failed: … answered on a phone」）随之失效：两个插件不会同时挂在审批链上。

## 17. 信任链收紧：手机只能拒绝越权审批、电脑上看得见手机 【已定，负责人 2026-11-30】

依据 tokenworks-mobile 的 `docs/protocol/companion-v1.md` §4.4（`desktopOnly`）、`docs/protocol/remote-trust.md` §4.4 最后两条和 §5 第一条，对应信任链评审（tokenworks-mobile `docs/notes/2026-11-29-trust-chain-review.md`）的高 1、中 3、中 4。分支 `feat/phone-approval-limits`。

### 17.1 越出沙箱的审批手机只能拒绝（高 1）

> **2026-12-10 负责人放宽**（tokenworks-mobile companion-v1 §4.4 v1.2）：下表前两条（`sandbox_permissions`、`escalate sandbox to`）**不再算 `desktopOnly`**，改为标 `escalation: true`，手机过本机验证后可以允许，弹层里明确提示会越出沙箱。原因：几乎所有需要审批的操作都是越出沙箱的申请，全挡在手机外面，远程审批就没法用。其余三条照旧，并随审批发 `desktopOnlyReason`（`full-access`、`settings`、`hidden-characters`，按这个顺序取第一条），手机据此写明原因。代码：`desktopOnlyReason()`、`isEscalation()`。
> **接受的风险**：下面第二个要点说的「拼出来的路径」以前靠越出沙箱被挡住，现在拿到已信任手机并通过本机验证的人，可以批准一条越出沙箱、改写 DSH 数据目录的命令，等于从手机上给自己放权。负责人 12-10 知情接受。
> 一轮结束的 `wake done` 也一并改了：电脑上发起的一轮跑了 2 分钟以上，结束时叫醒全部设备（有手机连着时不发），见 §10 的表。

审批登记时算出 `desktopOnly`（`lib/dsh/approvals.js` 的 `isDesktopOnly`），随 `approvals.watch` 和 `approval.add` 发给手机。任一条成立就是 `true`：

| 条件 | 说明 |
| --- | --- |
| 工具参数带 `sandbox_permissions` | DSH 的 bash、run_code、write、edit 申请越出沙箱都用这个字段 |
| 审批理由以 `escalate sandbox to ` 开头 | DSH 沙箱升级的固定写法（`sandbox/escalation.ts`），参数取不到时靠它 |
| 会话实际生效的沙箱是 `danger-full-access`，或读不出来 | 命令本来就不受沙箱限制，批准它等于批准越出沙箱；读不出来按最严处理 |
| 插件管理（DSH 的 `plugin_manager` 工具），原因同样报 `full-access` 【负责人 2026-12-12】 | 安装、启用、停用、移除宿主插件：装上的插件在沙箱外的宿主进程里常驻、对所有会话生效，比放行一条命令重得多；手机只能拒绝 |
| 文件路径、工作目录、命令、程序或文本参数（`file_path`、`path`、`workdir`、`command`、`code`、`text`、`cmd`、`script`、`args`）里出现 DSH 数据目录 | 审批设置、权限预设、插件配置、凭据都在这里，对应「会改变审批或权限设置的操作」。比较前展开 `~`、`$HOME`、`${HOME}`、`%APPDATA%`、`%LOCALAPPDATA%`、`$env:APPDATA`、`$env:LOCALAPPDATA`、`$DSH_HOME`，去掉引号和反斜杠转义的空格，macOS 和 Windows 上不分大小写；另外按数据目录的目录名（打包版是 `tokenworks-desktop-harness`，从数据目录推出）认（审计 2026-12-12 L-3） |
| 参数里有看不见的字符：命令（`command`）和联网（`network`）类出现任何一个 Unicode 格式字符（Cf）；任何类别出现强制方向或隔离符（U+202A–202E、U+2066–2069） | 负责人 11-30 定（tokenworks-mobile `docs/notes/2026-11-30-approval-hidden-characters.md`）：这些字符能让手机上显示的命令和实际执行的不同。写文件里常见的零宽连接符（组合表情）、方向标记、软连字符只在手机上标成 ⟦U+…⟧，不拦。按解析后的字符串判断（JSON 里可能写成 `\u202e`） |

- 手机对 `desktopOnly` 的审批发 `allow-once`：回 `forbidden`，`details` 为 `{"reason":"desktop-only"}`，审批继续等电脑；拒绝照常生效。这次尝试记一条审计 `phone-approval-refused`，设置页的「最近操作」里看得到。
- 「数据目录」一条只是按文本判断：能认出直接写出的路径和上面列的常见写法，挡不住变量拼接、通配符、编码过的路径、脚本运行时算出来的路径、相对路径里不出现目录名的写法。这些在工作区沙箱里写不了数据目录、要越出沙箱；12-10 起越出沙箱的申请手机可以允许（见上面的「接受的风险」），所以这条现在只是减少误批的提示性护栏，不能当作挡住改设置的边界。完全权限的会话第三条已经挡住。
- 审批的标题（`title`）和理由（`reason`）是模型写的，发给手机前和 `detail` 一样把看不见的字符换成 ⟦U+…⟧（旧项 DR-3，审计 2026-12-12 M-2(d)）。
- 伴侣协议包（`vendor/companion-protocol`）不校验多出来的字段，没有为此重新同步；手机端更新协议包后再同步。

### 17.2 回答提问也核对审批设置（中 3）

`questions.answer` 和发消息一样先过 `#requireApproval`：提问所在的会话跳过审批（审批不是 ask、预设是 auto、沙箱是完全权限）且工作区没有放开时回 `forbidden`，提问留给电脑回答。

### 17.3 关掉远程后挂着的项不再等手机（低项）

`ApprovalBroker.detachPhones` 原来没人调用，标记也没人读。现在「允许手机远程」关掉时调用：挂着的审批和提问从 `approvals.watch`、`questions.watch` 里消失，手机再答回 `not-found`，电脑照常回答；之后新出现的照常发给手机。

### 17.4 电脑上看得见手机在操作（中 4）

| 要求 | 做法 | 状态 |
| --- | --- | --- |
| 手机连上时弹系统通知「××手机已连接」 | `lib/desktop-notices.js`，经桌宠插件的通知服务（protocol 1） | 已做 |
| 远程连着时有常驻的「远程中」标识，能看到是哪台手机 | 同一条通知设成需要处理（`requiresAction`），连着时一直留在托盘菜单和桌宠的待办里，标题「远程中：××手机 已连接」，断开时撤掉；点开到「远程控制」页。设置页顶部另有一行「远程中：××、××正在连接这台电脑」 | 已做，有局限，见下 |
| 会话里手机发的消息标明「来自 ××手机」 | 没做 | 见下 |
| 设置页能看到每台手机最近的操作记录 | 每台手机下面「最近操作」：最近 7 天、最多 10 条，连接、断开、新建会话、发消息、停止回合、处理审批（含结果）、被拒的越权批准、回答提问，带会话标题；只记标识和时间，不含消息内容 | 已做 |
| 手机批准越出沙箱的申请时电脑上看得见（审计 2026-12-12 M-2(a)） | 每批准一次弹一条系统通知「手机 ×× 批准了一条越出沙箱的操作：<工具名>」（设备名和工具名去掉控制字符、看不见的格式字符和行、段分隔符）；审计行 `phone-approval`、`phone-approval-refused` 带 `toolName`、`category`，越出沙箱的再带 `escalation: true`；「最近操作」里这类记录标「⚠ 越出沙箱」和工具名，用醒目的颜色 | 已做，真实桌面未验收 |

顺带修掉：原来「有手机请求接入」的通知登记缺 `onAction`、发布时字段名不对（`key`/`body` 应为 `id`/`preview`），登记一直失败又被 `catch` 吞掉，这条通知从来没弹出来过。现在两条通知都用桌宠插件真实的登记表测过字段。

做不到或有局限的：

- **「来自 ××手机」**：桌面的会话界面是官方的，消息里没有可以显示来源的位置。DSH 只在非 owner 调用时往消息来源里记 `principal`，界面也不显示它。可行的办法都要改别处：在官方界面打补丁按 `principal` 显示（要让插件以非 owner 身份发消息，牵涉权限判断）；或者把「来自 ××：」拼进消息正文（模型也会读到，手机上看到的自己的消息也会多出这一句，要手机端配合去掉）。都不在这次范围。**负责人 2026-11-30 定：要做时用拼进正文的办法**（插件给手机发的消息加一行固定格式的来源，手机端按格式认出来隐藏）；改官方界面的办法风险和维护成本偏高，不做。现在先不做，维持「远程中」通知和设置页的「最近操作」。
- **常驻标识靠系统通知**：用户在「设置 → 通知」里关掉「手机远程连接中」这类通知，托盘和桌宠里的标识也就没了；关掉桌面服务时同样没有。设置页的那一行不受影响。主窗口标题栏或侧栏上的常驻徽标要在官方界面加插槽，没做。

### 17.5 验收（未做）

真实桌面里：手机连上时弹通知、托盘菜单里有「远程中」项、断开后消失、点开到「远程控制」页；手机对越出沙箱的审批点「允许一次」被拒、拒绝生效；设置页的「最近操作」显示正确。接入请求的通知现在第一次真正弹出，也要看一眼。
