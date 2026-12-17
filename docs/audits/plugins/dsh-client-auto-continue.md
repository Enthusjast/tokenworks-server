# dsh-client-auto-continue 0.17.0

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/dsh-client-auto-continue/`（行号相对该目录）。装配：`assembly.json` 的 `bundles` 含 `dsh-client-auto-continue`；config 由分发预置 `{"paused": true, "showComposerToggle": false, "scanOnBoot": false, "loopGuard": false, "maxConsecutive": 2, "cooldownMs": 60000}`（`EduWork/config/distributions/generic.json` patches 与产品 `composition.json` 同值）。`lib/index.js` 9,490 行、`lib/client.js` 1,815 行均为可读源码。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 中 | `lib/index.js:9420` | **`/api/auto-continue-action` 没有同源/CSRF 校验**。`webServer.register({kind:"exact", path:"/api/auto-continue-action", handler:(req,res)=>{…}})`，处理函数只累加 body（≤4096）后 `JSON.parse`，按 `action` 直接 `runner.handleNoticeAction(parsed.sessionId ?? undefined, parsed.action)`（`:9450`）；`set-session-mode` 分支还会 `settings.mutate(...)`（`:9443`）。宿主 `@deepseek-ai/dsh-host-webserver` 的 `register()` 只登记路由、不做来源校验（该包 `lib/index.js:326`–`:334`）。因此外部网页可用 `text/plain` 的简单请求跨源 POST 触发「立即续跑（resume）」「解除暂停（unpause）」「把某会话设为 loop 自主模式」，让该会话再跑一轮。Chrome 的 Private Network Access 会拦一部分「公网页 → 本机地址」的请求（待确认当前 Electron/Chromium 版本是否仍拦截），同机与内网来源不受限，故仍按「中」处理并建议加校验 | 上游包，需 fork 或构建期补丁：加与 `@michengai/dsh-archive-manager` 同款的校验（`x-…` 自定义头 + 回环地址 + `sec-fetch-site: same-origin` + `Origin` 与 `Host` 同源，见 `dsh-archive-manager/lib/plugin-updater.js:20`–`:41`）；自定义头本身即可强制预检 |
| 低 | `lib/index.js:9396` | `/api/auto-continue-bridge`（SSE，GET）无鉴权地推送 `statePayload`：今日统计、会话级暂停列表、最近 20 次恢复尝试、`sessionModes` 与 `paused`（`:9364` 起）。跨源**读取**会被浏览器 CORS 挡住，但同机其它本地进程可直接 GET | 与上一条一起加来源校验；至少不要推送会话标题以外的统计细项 |
| 说明 | `lib/index.js:1230` | 触发条件与上限：仅在「非人为结束」时续跑——`isNonHumanReason` = `error` / `interrupted` / `max-tokens`（`:1230`），另有空回合 `turn/end:*:silent`（`:2177`，`resumeSilentTurns` 默认 true）与自主循环 `loop`。计数 `state.consecutive` 在发送后 +1（`:2507`），在可见成功回合（`:2184`）、用户手动发消息（`:2252`）、非循环中断（`:2224`）、非循环 aborted（`:2224`）清零；达到 `maxConsecutive` 即停（`:2529`）。本分发 `maxConsecutive: 2`、冷却 60 秒且带退避（`cooldownFor` + `backoffFactor` 2、上限 `backoffMaxMs` 300000）→ **断网只会自动续两次**再停。计数只在内存，宿主重启归零，而分发 `scanOnBoot:false` 使重启后不会自动续跑 | 无需修改；验收时按「断网 → 一次『继续』→ 再断 → 第二次后停止」复测 |
| 说明 | `lib/index.js:1233` | 鉴权类错误不重试：`isTransientFailure` 对 `status === 401/403` 直接返回 `false`（`:1238`），并把命中 `auth|unauthor|forbidden|credential|api[_-]?key|permission`、余额/计费/配额、未知模型、上下文超限、`invalid_request` 的消息判为永久失败（`:1239`）；`onTurnFailure` 对永久失败只记日志（`:2267`）并按需通知，不发送「继续」（`:2261`–`:2279`） | 无需修改 |
| 低 | `lib/index.js:1239` | 永久失败正则里的 `quota.*exceeded.*(?!retry)` 否定前瞻恒为真（位于 `.*` 之后），像 "quota exceeded, retry later" 这种可重试提示也会被判永久失败而放弃续跑。方向偏保守（不会空转），但与注释语义不符 | 上游包，可提 PR；产品层无需处理 |
| 低 | `lib/index.js:1161` | `verbose` 默认 true 且分发未覆盖，`log()` 走 `console.info("[auto-continue] …")`（`:1783`）进 host 日志；日志内容是会话 ID、原因、配置里的 `continueText`、上游错误原文（`:2267` `failure.message`、`:2543` 发送异常）。不含用户正文或凭据，但个别网关错误消息会回显请求片段（待确认） | 分发 config 加 `verbose: false`；或确认 host 日志文件仅本机可读 |
| 说明 | `lib/index.js:2493` | 数据边界：续跑消息用 `createUserMessage({content:[{type:"text",text}], source:{kind:"user"}})` 经 `agent.followup(message)`（`:2492`、`:2499`）入队，与「发送」按钮同一条队列，工具与审批策略沿用该会话；但消息来源标成 `user`，会话记录里与用户手打无法区分（只有内存里的 echo 集合知道） | 建议上游支持标注来源（如 `source.kind:"auto-continue"`），界面显示为系统续跑；至少在校验清单里写明「历史里可能出现非用户输入的『继续』」 |
| 低 | `lib/index.js:1637` | 自发送消息的「回声」识别靠 `pendingEchoMessageIds`（10 分钟窗口 `:1608`、上限 64 条 `:1610`）。识别失败时该消息会被当成「用户手动发送」而把 `consecutive` 清零（`:2252`）→ 连续上限可能被自己发的消息反复重置，实际次数超过 `maxConsecutive`（触发概率待确认，需长时断网 + 高频事件） | 上游包；可用 `source.kind` 或消息元数据替代 id 集合，根除这类误判 |
| 说明 | `lib/index.js:1861` | 定时器生命周期清楚：`dispose()` 清 `bootScanTimer` 与每个会话的 `pendingTimer`/`loopRetryTimer`/`cooldownRetryTimer`（`:1861`–`:1872`），`stopStoredSweep.abort()`，SSE 客户端在插件 dispose 时统一 `res.end()`（`:9472` 起）；`fire` 的 grace 定时器校验 `state.pendingTimer !== timer` 后自杀（`:2393`–`:2397`）。未发现定时器泄漏 | 无需修改 |
| 说明 | 全文件 | 无子进程、无 eval、无第三方地址：服务端只有宿主的 `/api/auto-continue-*` 两条路由（客户端 `lib/client.js:470`、`:494`、`:562` 同址）；无运行时依赖，peer 由 Runtime 提供；包内 `scripts/` 只是作者构建脚本，DSH 不加载 | 无需修改 |

看过的文件：`package.json`、`cordis.patch.yml`、`locale/{zh,en}.json`、`lib/index.js`（配置与默认值、失败分类、回合状态机、调度与上限、回声、清理、路由与插件装配）、`lib/client.js`（桥接、通知、设置页、样式）、`docs/`（仅目录名）、`scripts/`（仅确认非运行时入口）。

## 界面一致性

未截图（未运行应用）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:1033` | 设置页自建表单：左侧 164px 分区导航（`.dshAcLayout{grid-template-columns:164px minmax(0,1fr);min-height:462px}`，`:884`）+ 右侧字段列表；未用 `SettingsFormModel`/`SettingsForm` | 设置页跟宿主形态一致，控件用 primitives | 上游包，需 fork 或构建期补丁 |
| `lib/client.js:837` | 开关是自绘的：`.dshAcSwitch{position:relative;width:36px;height:20px;border-radius:999px}` + 手写 `aria-checked`、`[aria-checked='true']>span{transform:translateX(16px)}` | 一律用 primitives 的 `Switch` | 同上；替换成 `@deepseek-ai/dsh-client-ui-primitives` 的 `Switch` |
| `lib/client.js:894` | `.dshAcField{…padding:18px 0;border-bottom:1px solid var(--dsh-ac-line)}`，标签 14px/19.5px，说明 12px/18px | 上下内边距 16px、底边 `.5px`、标题 14px/20px、说明 12px/18px | 18 → 16px，`1px` → `.5px`；标题行高 19.5 → 20 |
| `lib/client.js:864` | 写死颜色：`.dshAcInviteStar{color:#e9be6d}`（顶部「给个 Star」星标）；`:880` textarea 回退 `var(--dsw-alias-bg-layer-2, #353638)` | 只用 `--dsw-alias-*`，深浅色都要可读 | 星标改用 `--dsw-alias-brand-primary` 或直接删掉该行 |
| `lib/client.js:1189` | 设置页顶部有「★ 给个 Star」+ GitHub 仓库外链推广行（`rel="noopener noreferrer"`，合规），另在 `repair`/分类里有作者仓库信息 | 校内页不出现上游社区入口 | 上游包，需 fork 或构建期补丁隐藏该行 |
| `lib/client.js:1236` | 「全局启用自动继续」开关是 `paused` 字段的反向呈现（`checked: name === "paused" ? !value : Boolean(value)`，`:1236`、`:1278`），保存后生效；分发把 `showComposerToggle` 设为 false，输入框旁的快捷开关不显示 | 开关切换即保存 | 该页用统一「保存」提交，属输入类语义，可接受；建议把「最多 2 次 / 间隔 60 秒」写进说明，避免师生以为会一直重试 |
| `lib/client.js:1033` | 分类名与字段说明已中英双语（`field.paused`「全局启用自动继续」等），locale meta 标题为「自动继续」 | 文案中英双语、不出现内部字段名 | 已合规 |

## 本校简化

- 可预填：已预填 `paused: true`（默认不自动续跑）、`showComposerToggle: false`、`scanOnBoot: false`、`loopGuard: false`、`maxConsecutive: 2`、`cooldownMs: 60000`。建议再补 `verbose: false`（见安全表「低」）。
- 可从登录信息获得：无。插件只用本机会话与模型错误码，不涉服务器地址、账号或令牌。
- 用户剩余步骤：需要该功能时手动到「设置 → 插件 → 自动继续」打开总开关（默认关）；无需填任何地址或密钥。建议在设置页说明默认策略（最多连续 2 次、间隔 60 秒、鉴权/余额类错误不重试）。

## 结论

一句话：修改后内置——默认暂停、上限两次、鉴权错误不重试都符合本校期望，但必须先给 `/api/auto-continue-action`（以及 bridge）加同源校验、关掉 `verbose`，并隐藏设置页的 GitHub 推广行与写死配色。
