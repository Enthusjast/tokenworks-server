# 插件审计汇总（2026-10-28）

依据 [PLUGIN-REVIEW-BRIEF.md](../PLUGIN-REVIEW-BRIEF.md) 与 [_SCOPE.md](_SCOPE.md)，共 **44** 份报告。执行方式：多个子代理只读代码、只写报告，未改代码、未联网、未运行应用；「文件:行」以源码或产品实际文件为准，无法确认处标「待确认」。

> 2026-11-29：`@eduwork/dsh-remote-access` 已从仓库和安装包删除，下面它的条目只作历史记录。

## 结论分布

| 结论 | 数量 |
|---|---|
| 不建议内置 | 1 |
| 修改后内置 | 22 |
| 可以内置 | 21 |
| 合计 | 44 |

安全项合计：高 **0**、中 **19**、低 **120**。

## 报告一览

| 插件 | 版本 | 结论 | 高 | 中 | 低 | 界面条目 | 报告 |
|---|---|---|---|---|---|---|---|
| `@eduwork/dsh-remote-access` | 0.1.1（默认停用） | 不建议内置 | 0 | 2 | 2 | 7 | [@eduwork__dsh-remote-access](@eduwork__dsh-remote-access.md) |
| `@chatecnu-work/dsh-client-ui-branding` | 0.1.0-dev | 修改后内置 | 0 | 0 | 3 | 8 | [@chatecnu-work__dsh-client-ui-branding](@chatecnu-work__dsh-client-ui-branding.md) |
| `@chatecnu-work/dsh-client-ui-component-inventory` | 0.1.0-dev | 修改后内置 | 0 | 0 | 1 | 20 | [@chatecnu-work__dsh-client-ui-component-inventory](@chatecnu-work__dsh-client-ui-component-inventory.md) |
| `@chatecnu-work/dsh-client-ui-media-artifacts` | 0.1.0-dev | 修改后内置 | 0 | 0 | 3 | 7 | [@chatecnu-work__dsh-client-ui-media-artifacts](@chatecnu-work__dsh-client-ui-media-artifacts.md) |
| `@chatecnu-work/dsh-skill-control-native` | 0.1.0-dev | 修改后内置 | 0 | 1 | 2 | 3 | [@chatecnu-work__dsh-skill-control-native](@chatecnu-work__dsh-skill-control-native.md) |
| `@chatecnu-work/dsh-tool-browser` | 0.1.0-dev | 修改后内置 | 0 | 2 | 6 | 4 | [@chatecnu-work__dsh-tool-browser](@chatecnu-work__dsh-tool-browser.md) |
| `@eduwork/dsh-knowledge-studio` | 0.6.2 | 修改后内置 | 0 | 0 | 3 | 8 | [@eduwork__dsh-knowledge-studio](@eduwork__dsh-knowledge-studio.md) |
| `@eduwork/dsh-literature` | 0.1.4 | 修改后内置 | 0 | 2 | 3 | 2 | [@eduwork__dsh-literature](@eduwork__dsh-literature.md) |
| `@eduwork/dsh-mail` | 0.2.3 | 修改后内置 | 0 | 0 | 5 | 13 | [@eduwork__dsh-mail](@eduwork__dsh-mail.md) |
| `@eduwork/dsh-memory` | 0.2.0 | 修改后内置 | 0 | 0 | 3 | 7 | [@eduwork__dsh-memory](@eduwork__dsh-memory.md) |
| `@eduwork/dsh-oidc` | 0.3.2 | 修改后内置 | 0 | 0 | 4 | 11 | [@eduwork__dsh-oidc](@eduwork__dsh-oidc.md) |
| `@eduwork/dsh-wechat` | 0.14.0-dev.20261026.2 | 修改后内置 | 0 | 3 | 6 | 14 | [@eduwork__dsh-wechat](@eduwork__dsh-wechat.md) |
| `@eduwork/workbench-native` | 0.1.0-dev.20260910.1 | 修改后内置 | 0 | 0 | 5 | 19 | [@eduwork__workbench-native](@eduwork__workbench-native.md) |
| `@michengai/dsh-archive-manager` | 1.1.18 | 修改后内置 | 0 | 0 | 4 | 7 | [@michengai__dsh-archive-manager](@michengai__dsh-archive-manager.md) |
| `@ustc/dsh-mermaid` | 0.5.0 | 修改后内置 | 0 | 0 | 1 | 6 | [@ustc__dsh-mermaid](@ustc__dsh-mermaid.md) |
| `@ustc/tokenworks-bootstrap` | 0.0.0-dev | 修改后内置 | 0 | 0 | 3 | 10 | [@ustc__tokenworks-bootstrap](@ustc__tokenworks-bootstrap.md) |
| `@ustc/tokenworks-failure-report` | 0.0.0-dev | 修改后内置 | 0 | 2 | 7 | 9 | [@ustc__tokenworks-failure-report](@ustc__tokenworks-failure-report.md) |
| `@ustc/tokenworks-mail-defaults` | 0.0.0-dev | 修改后内置 | 0 | 0 | 1 | 8 | [@ustc__tokenworks-mail-defaults](@ustc__tokenworks-mail-defaults.md) |
| `@ustc/tokenworks-models` | 0.0.0-dev | 修改后内置 | 0 | 0 | 1 | 7 | [@ustc__tokenworks-models](@ustc__tokenworks-models.md) |
| `@ustc/tokenworks-skins` | 0.0.0-dev | 修改后内置 | 0 | 0 | 0 | 8 | [@ustc__tokenworks-skins](@ustc__tokenworks-skins.md) |
| `@ustc/tokenworks-usage` | 0.0.0-dev | 修改后内置 | 0 | 0 | 0 | 8 | [@ustc__tokenworks-usage](@ustc__tokenworks-usage.md) |
| `dsh-client-auto-continue` | 0.17.0 | 修改后内置 | 0 | 1 | 4 | 7 | [dsh-client-auto-continue](dsh-client-auto-continue.md) |
| `dsh-rewind-plugin` | 0.19.1 | 修改后内置 | 0 | 1 | 1 | 5 | [dsh-rewind-plugin](dsh-rewind-plugin.md) |
| `@chatecnu-work/dsh-activity-insights-native` | 0.1.0-alpha.7 | 可以内置 | 0 | 0 | 2 | 6 | [@chatecnu-work__dsh-activity-insights-native](@chatecnu-work__dsh-activity-insights-native.md) |
| `@chatecnu-work/dsh-artifact-preview-native` | 0.1.0-dev | 可以内置 | 0 | 0 | 3 | 2 | [@chatecnu-work__dsh-artifact-preview-native](@chatecnu-work__dsh-artifact-preview-native.md) |
| `@chatecnu-work/dsh-brand-settings-native` | 0.1.0-dev | 可以内置 | 0 | 0 | 3 | 5 | [@chatecnu-work__dsh-brand-settings-native](@chatecnu-work__dsh-brand-settings-native.md) |
| `@chatecnu-work/dsh-client-ui-agent-preset-product` | 0.1.0-dev | 可以内置 | 0 | 0 | 2 | 7 | [@chatecnu-work__dsh-client-ui-agent-preset-product](@chatecnu-work__dsh-client-ui-agent-preset-product.md) |
| `@chatecnu-work/dsh-client-ui-conversation-brand` | 0.1.0-dev | 可以内置 | 0 | 0 | 4 | 6 | [@chatecnu-work__dsh-client-ui-conversation-brand](@chatecnu-work__dsh-client-ui-conversation-brand.md) |
| `@chatecnu-work/dsh-client-ui-skill-live` | 0.1.0-dev | 可以内置 | 0 | 0 | 2 | 6 | [@chatecnu-work__dsh-client-ui-skill-live](@chatecnu-work__dsh-client-ui-skill-live.md) |
| `@chatecnu-work/dsh-component-inventory-native` | 0.1.0-dev | 可以内置 | 0 | 0 | 1 | 3 | [@chatecnu-work__dsh-component-inventory-native](@chatecnu-work__dsh-component-inventory-native.md) |
| `@chatecnu-work/dsh-skill-manager-native` | 0.1.0-dev | 可以内置 | 0 | 0 | 3 | 9 | [@chatecnu-work__dsh-skill-manager-native](@chatecnu-work__dsh-skill-manager-native.md) |
| `@chatecnu-work/dsh-skill-settings-native` | 0.1.0-dev | 可以内置 | 0 | 0 | 2 | 2 | [@chatecnu-work__dsh-skill-settings-native](@chatecnu-work__dsh-skill-settings-native.md) |
| `@chatecnu-work/dsh-tool-artifact-publish` | 0.1.0-dev | 可以内置 | 0 | 0 | 2 | 3 | [@chatecnu-work__dsh-tool-artifact-publish](@chatecnu-work__dsh-tool-artifact-publish.md) |
| `@eduwork/dsh-annotation` | 0.1.0 | 可以内置 | 0 | 0 | 2 | 5 | [@eduwork__dsh-annotation](@eduwork__dsh-annotation.md) |
| `@eduwork/dsh-artifact-services` | 0.3.1 | 可以内置 | 0 | 0 | 5 | 5 | [@eduwork__dsh-artifact-services](@eduwork__dsh-artifact-services.md) |
| `@eduwork/dsh-browser-upstream` | 0.1.0 | 可以内置 | 0 | 1 | 3 | 5 | [@eduwork__dsh-browser-upstream](@eduwork__dsh-browser-upstream.md) |
| `@eduwork/dsh-client-ui-web-search-product` | 0.1.0-dev | 可以内置 | 0 | 0 | 1 | 8 | [@eduwork__dsh-client-ui-web-search-product](@eduwork__dsh-client-ui-web-search-product.md) |
| `@eduwork/dsh-desktop-pet` | 0.1.1 | 可以内置 | 0 | 0 | 2 | 8 | [@eduwork__dsh-desktop-pet](@eduwork__dsh-desktop-pet.md) |
| `@eduwork/dsh-media-openai` | 0.1.0-dev | 可以内置 | 0 | 0 | 3 | 4 | [@eduwork__dsh-media-openai](@eduwork__dsh-media-openai.md) |
| `@eduwork/dsh-request-concurrency` | 0.1.0-dev | 可以内置 | 0 | 1 | 3 | 2 | [@eduwork__dsh-request-concurrency](@eduwork__dsh-request-concurrency.md) |
| `@eduwork/notifications` | 0.1.0-dev.1 | 可以内置 | 0 | 0 | 3 | 3 | [@eduwork__notifications](@eduwork__notifications.md) |
| `@michengai/dsh-btw` | 1.1.1 | 可以内置 | 0 | 2 | 4 | 6 | [@michengai__dsh-btw](@michengai__dsh-btw.md) |
| `@ustc/tokenworks-guide` | 0.0.0-dev | 可以内置 | 0 | 0 | 0 | 7 | [@ustc__tokenworks-guide](@ustc__tokenworks-guide.md) |
| `@ustc/tokenworks-mail-guard` | 0.0.0-dev | 可以内置 | 0 | 1 | 2 | 1 | [@ustc__tokenworks-mail-guard](@ustc__tokenworks-mail-guard.md) |

## 高/中风险清单

- **中** `@chatecnu-work__dsh-skill-control-native`：`composition.json`（无挂载行） —— 门禁 Provider 未挂载，`effectiveDisabled`/凭据/能力三类过滤只作用于 workbench 的技能面板文案，不作用于 Agent 侧技能清单。具体后果：随包技能 `skills/artifact-images/SKILL.md` 声明 `metadata.artifact.capabilit
- **中** `@chatecnu-work__dsh-tool-browser`：`lib/index.js:148`（对照 `lib/index.js:7`、`lib/permission.js:3`） —— `presentCall` 用了当前作用域里不存在的变量：`kind: sensitiveActions.has(args.action) ? 'execute' : 'read'`。`index.js:7` 只导入了 `decideBrowserPermission`，`permission.js:3` 的 `con
- **中** `@chatecnu-work__dsh-tool-browser`：`lib/permission.js:10`、`lib/core.js:103-108` —— 私网判定只做字面量/后缀判断，不做 DNS 解析：`isPrivateTarget(args.url)` 里 `isIPLiteral`/单标签/`localhost` 等后缀检查都无法识别“公网域名解析到内网”。本文件导出的 `resolvesToPrivateTarget()`（`lib/core.js:115-1
- **中** `@eduwork__dsh-browser-upstream`：`lib/permission.js:67` —— 结果扣留完全依赖上游 MCP 的文本格式：用正则匹配 `- Page URL: <url>` 与 `- <i>: [title](<url>)`。上游一旦改文案，`reportedPages` 返回空数组，`:97` 直接 `next()` 放行，安全控制在无任何报错的情况下失效。现有单测用的是手写样例（`test/p
- **中** `@eduwork__dsh-literature`：`lib/core/http.js:62-80`；`lib/core/index.js:393-396`、`:450-451`、`:481-495`；`lib/tool/index.js:348-356` —— 模型可让宿主请求任意 http(s) URL，且不拦内网/回环。 `validateUrl` 只校验长度、scheme 与 userinfo：`if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new LiteratureError('un
- **中** `@eduwork__dsh-literature`：`lib/tool/index.js:249-265` —— 落地页内容决定下一个被请求的 URL。 arXiv 直连失败后 `resolvePublisherPdfUrl` 抓落地页，把整页 HTML 交给同模型的一次只读抽取（`:224-226`、`lib/tool/pdf-link.js:8-49`），拿回 `pdfUrl` 后 `result = await ctx.li
- **中** `@eduwork__dsh-remote-access`：`lib/index.js:6295-6303`、`:7466-7470`、`:7377-7382`；`lib/client.js:104` —— 中继允许 `http://`，随之把凭据用明文 `ws://` 发出去。 `relayBase` 只排除 `userinfo/query/hash`：`if (url2.protocol !== "https:" && url2.protocol !== "http:" \
- **中** `@eduwork__dsh-remote-access`：`lib/index.js:6952-7094`、`:7095-7103`、`:7104-7124` —— 远程白名单较宽，需逐项确认与 README 承诺一致。 允许的端点（`ALLOWED_ENDPOINTS`，`:6952-7094`）除了会话/任务/审批，还包含 `workspaceFiles/read`、`workspaceFiles/readAll`、`workspaceFiles/readBytes`、`fil
- **中** `@eduwork__dsh-request-concurrency`：`lib/index.js:26-40`、`:41` —— 排队没有上限也没有等待超时：`waiters` 是普通数组，`acquire()` 只接受可选的 `signal`；`drain()` 在 `active >= limit` 时什么都不做。`GenerateOptions.signal` 在 `@deepseek-ai/dsh-llm` 里是可选字段（`node_mo
- **中** `@eduwork__dsh-wechat`：`lib/bridge/bridge.js:687-747`（`tryNativeCommand`） —— 微信里一条消息即可执行宿主注册的任意原生命令：`parseCommandName` 通过后 `this.commandsCtx.find(agent, name)` → `execute(agent, text, [], abort.signal)`，只排除 `/rq`、`/rp`（`:693`）与本桥自有白名单（`:
- **中** `@eduwork__dsh-wechat`：`lib/bridge/bridge.js:5931-5953` —— `/perm switch <名称>` 在会话级把权限切到任意预设，包括 `danger-full-access`，仅回一句「⚠️ 完整访问权限：不再有审批提示」（`:5949-5951`）。全局默认的那道闸门只保护 `/perm default`：`if (!this.config.allowRemotePermis
- **中** `@eduwork__dsh-wechat`：`lib/bridge/bridge.js:2961-3030`、`:3036-3080` —— 审批卡与提问卡可由微信作答并赢下与 GUI 的竞速：`Promise.race([gui, wechatWrapped])`（`:3014`），微信侧回复「1（允许一次）/ 2（拒绝）」即落地（`:1566-1572`）。设计上这是「远程确认」，但确认链路随手机走：手机/微信被别人拿到即可在本机执行工具；`allowR
- **中** `@michengai__dsh-btw`：`lib/index.js:481` —— 工具拦截是 fail-open。`if (!label
- **中** `@michengai__dsh-btw`：`lib/index.js:412` —— `send_message` 的放行条件只有 `agent_id` 严格等于 `session.header.parentSession`（`:416`），不看正文：旁问模型（上下文里含主会话全部历史与用户选中片段）可把任意文本写进主会话，`agent.replyHint`（`:82`）只是提示词约束，无用户确认。注入
- **中** `@ustc__tokenworks-failure-report`：`lib/turn-record.js:25-30` + `:43-52` —— 取 `turn/start` 到 `turn/end` 的全部事件，其中包含 `system/message`（系统提示词）和 `developer/message`（注入的上下文），两者都按 2KB 截断后原样上报。`return events.slice(start, end < 0 ? events.length
- **中** `@ustc__tokenworks-failure-report`：`lib/turn-record.js:13` + `:90-92` —— `TEXT_TYPES` 含 `assistant/attempt`，事件 `data.stream` 是 `AssistantStreamRecord[]`，类型里有 `reasoning-chunks`（模型的思考过程）与逐块时间戳（`@deepseek-ai/dsh-llm/lib/types/assistant
- **中** `@ustc__tokenworks-mail-guard`：lib/index.js:11、45 —— 发信工具是硬编码名字：`const SEND_TOOL = 'mail_send'`，`if (exec.name !== SEND_TOOL) return next()`。当前与上游一致（`@eduwork/dsh-mail/lib/index.js:13` `send: "mail_send"`，`:1487` 
- **中** `dsh-client-auto-continue`：`lib/index.js:9420` —— `/api/auto-continue-action` 没有同源/CSRF 校验。`webServer.register({kind:"exact", path:"/api/auto-continue-action", handler:(req,res)=>{…}})`，处理函数只累加 body（≤4096）后 `JS
- **中** `dsh-rewind-plugin`：`lib/index.js:2239` —— 「关闭自动清理」会被分发默认值顶回去。保存时若值等于插件默认（`DEFAULT_CLEANUP_CONFIG.enabled = false`，`:2227`）就 `clear.push("autoCleanupEnabled")`（`:2239`）即删掉用户覆盖项，回落到分发配置的 `autoCleanupEnabl

> 报告是静态审计结论；界面现象、装配是否生效、以及标「待确认」的条目需在 dev 包中复核。
