# TokenWorks Antigravity CLI 插件（`edition/plugins/tokenworks-antigravity`）

> **状态：已纳入随包清单（插件页可见，自选同意后开启）。**
> 包含「设置 → 插件 → Antigravity」双语设置页（检测 CLI、同意与登录、额度展示、模型列表开关）以及 `LlmAdapter` 模型列表接入与 `ask_antigravity` 旁问工具；按实测报告 `reports/ANTIGRAVITY-ACP-PROBE.md` 诚实声明 `isolation: 'degraded'`（旁问路径不提供任何工具；模型列表路径挂载本机 `127.0.0.1` MCP 工具桥并下发宿主工具，调用仍由词元工坊确认并执行；两条路径都不传入工作区）。

本插件用于以 **ACP（stdio JSON-RPC）** 方式接入用户自行安装的官方 **Antigravity CLI（`agy`）**。

## 已知限制与待办

- **P0-1（降级原因）**：`agy 1.6.5` 下内置 `search_web` 与 `invoke_subagent` 仍可无审批逃逸，所以只能声明 `isolation: 'degraded'`，不得声明 `enforced`，也不传工作区。新版 CLI 能可靠禁用这两项、且实测无逃逸后才重新评估。
- **P2-1**：`lib/quota.js` 的 `agy usage --json`（0 model turn）未采用独立配置目录，也未纳入统一 `turnOff()` 生命周期中止。
- **P2-2**：传输层是自研 Web Streams NDJSON，尚未迁移到官方 `@agentclientprotocol/sdk`。
- 已修复项（P1-4 未启用模型时不再回落 CLI 默认模型、P1-6 拒绝子代理与缺失 `agent.session` 的调用）见[插件审计](../../../docs/audits/plugins/@ustc__tokenworks-antigravity.md)。

## 合规与安全边界

- **适用范围**：仅面向账号归属地在 Antigravity 支持地区、年满 18 岁、使用个人额度的师生自选开启；默认全部关闭，首次使用前须明确同意数据流向 Google（消费者服务条款）。
- **CLI 形态**：仅驱动用户自行安装的未修改官方 `agy` CLI，强制设置 `AGY_CLI_DISABLE_AUTO_UPDATE=true`；**不执行**远程安装脚本（`curl | sh` / `irm | iex`），**不修改**用户 `PATH`，**不走 npm**。
- **凭据红线**：不读取、不复制、不导出任何 OS 钥匙串凭据、浏览器状态或 OAuth token；不做代理或额度池化；登录完全交由官方 `agy login`（默认后台拉起浏览器，仅放行 `accounts.google.com`，保留终端命令兜底）或复用本地已登录态完成。
- **能力声明与降级**：根据真机探针报告（`reports/ANTIGRAVITY-ACP-PROBE.md`，`agy 1.6.5`），`search_web` 与 `invoke_subagent` 在 `mode=default` + 6 类 `deny` 规则下仍会无审批逃逸，因此本插件诚实声明 **`isolation: 'degraded'`**（空临时 `cwd`、不传工作区、`mode=default` 读回校验、运行期探针 fail-closed）。两条路径的工具面不同：
  - **`ask_antigravity` 一次性旁问**：`mcpServers: []`、不下发任何工具、权限请求一律拒绝，每次外发都由用户确认。
  - **模型列表（`LlmAdapter`）**：挂载本机 `127.0.0.1` HTTP MCP 工具桥（每会话随机 Bearer 密钥），下发 `isOffered` 过滤后的宿主工具（排除 `mail_*`、`memory_*`、`send_wechat`、`ask_qoder`、`ask_antigravity`、`ask_codex`，规则与 Qoder、Codex 共用）；工具调用由词元工坊确认并执行。探针只放行本次会话下发的桥工具，内置联网、子代理、其它 MCP 服务器与未下发工具一律 fail-closed 终止。
  - **2026-12-30 定案**：保留模型列表路径的工具桥，并据此改写本 README、设置页告知与探针报告结论（报告 §7）；复核后 `degraded` 仍成立，因为降级原因来自内置联网与子代理的逃逸，与是否挂桥无关。

## 真机验收清单

| # | 验收项 | 通过条件 |
| --- | --- | --- |
| 1 | 同意门禁 | 未同意前 `ask_antigravity` 直接拒绝；文案明确提示数据流向 Google（消费者服务条款）、支持地区与年满 18 岁要求 |
| 2 | 握手与能力门控 | `initialize` 读取 `protocolVersion=1`、`agentInfo`、`agentCapabilities`；`sessionCapabilities.delete` 缺失时不发 `session/delete` |
| 3 | 配置隔离与鉴权 | `--gemini-dir <abs-temp> --app-data-dir tw-session --include-default-customizations=false --disable-telemetry` 下钥匙串登录态正常，真实 `~/.gemini/config/` 与 `~/.gemini/antigravity-cli/` 无改动 |
| 4 | 模式锁定 | `session/set_config_option(mode=default)` 读回为 `default`；读回不符立即 fail-closed |
| 5 | 运行期隔离探针 | 旁问路径：收到任何 `tool_call` / `tool_call_update` 或非当前 `sessionId` 事件即终止会话并返回 `not_isolated`，权限请求一律拒绝。模型列表路径：只放行「`call_mcp_tool` + 本会话桥服务器 + 本次下发清单内的工具名」，其余工具活动与非当前 `sessionId` 同样终止并返回 `not_isolated` |
| 6 | 额度查询 | `agy usage --json` 0 turn 返回分组桶；失败/超时时返回 `unavailable`（显示「暂时读不到」），不回显旧值 |
| 7 | 取消与清理 | `session/cancel` 返回 `cancelled` 且同会话可续发 `session/prompt`；正常/取消/异常退出后进程树无残留、临时目录已彻底删除 |
| 8 | 原始帧 tap 安全 | 默认关闭；开启时仅输出白名单元数据（`dir`/`id`/`method`/`errorCode`/`sessionUpdate`/`toolCallId`/`status`/`kind`/`stopReason`/`keys`/`bytes`），无任何正文、参数或 base64 |

## 上下文预算

插件按模型读取可用的 `contextWindow`，当前会话的 ACP `usage_update.size` 优先。缺少数据时，圆环和自动整理暂用 200,000 token 的本地预算。此数值不代表服务商承诺的窗口大小。

插件在发送完整历史或新增提示词前，按 UTF-8 字节数除以 3 向上取整估算大小。估算可能偏高或偏低，不包含 CLI 内部开销。超过预算时请求底座整理历史，若摘要请求本身也过大，请新开对话并说明当前目标及已经完成的操作。

另外，插件对每条发往 Antigravity 的 `session/prompt` 文本设置 180,000 个 UTF-8 字节的保护上限，包含说明、系统提示和封装。此策略基于 agy 1.6.5 的 Neon High 合成测试，适用于本插件所有模型。它独立于会话窗口，不限制已成功续接的历史总量。工具定义通过本机 MCP 桥提供。MCP 工具结果不经过这条文本检查。进程回收后，若整段历史及整理请求均过长，需新开对话。

回合用量优先取响应的 `usage`，缺少时取同一回合通知中的 `turnUsage`，仅计一次。用量可能只反映服务实际接收的部分，不能证明输入完整。

主会话正常完成一轮后，空闲超时或进程池回收会关闭旧进程和工具桥。在同一插件实例中，最多保留 8 个隔离临时目录，每个保留 30 分钟，其中可能含 CLI 保存的对话。下次请求的模型、推理强度、系统提示、工具清单和历史匹配时，插件用新桥和新凭据调用 `session/resume`，核对会话 ID 后只发送新增消息。子代理和未完成的工具调用不走此路径。关闭会话、关闭模型、重新登录或卸载插件时清理对应缓存。异常退出可能留下临时文件，重启后不会从磁盘查找旧会话。
