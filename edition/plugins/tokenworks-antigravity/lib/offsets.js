// Antigravity CLI (agy acp) 能力声明与 ACP v1 偏移账本。
// 所有事实均来自 reports/ANTIGRAVITY-ACP-PROBE.md（agy 1.6.5，2026-12-29 实测）。

/** ACP v1 稳定面方法集合（与 @agentclientprotocol/sdk v1 stable 对齐）。 */
export const AGENT_METHODS = Object.freeze(new Set([
  'initialize',
  'authenticate',
  'session/new',
  'session/load',
  'session/set_mode',
  'session/set_config_option',
  'session/prompt',
  'session/cancel',
  'session/list',
  'session/delete',
  'session/options',
  'session/set_title',
  'session/resume',
  'session/close',
  'logout',
  'auth/status',
]))

export const CLIENT_METHODS = Object.freeze(new Set([
  'session/request_permission',
  'session/update',
  'fs/read_text_file',
  'fs/write_text_file',
  'terminal/create',
  'terminal/output',
  'terminal/release',
  'terminal/wait_for_exit',
  'terminal/kill',
  'elicitation/create',
  'elicitation/complete',
  'auth/status_update',
]))

export const PROTOCOL_METHODS = Object.freeze(new Set([
  '$/cancel_request',
]))

/**
 * 第一层：可验证的独立能力事实（对齐 0.3.5 基线 §7.2）。
 * 第二层：由事实推导的接入形态 —— 因 search_web 与 invoke_subagent 在 deny 规则下逃逸，
 * 必须诚实声明 isolation: 'degraded'，不传工作区。旁问路径无工具；模型列表路径挂载本机 MCP 工具桥，
 * 探针只放行本次会话下发的桥工具（2026-12-30 定案，见 reports/ANTIGRAVITY-ACP-PROBE.md §7）。
 */
export const CAPABILITIES = Object.freeze({
  isolation: 'degraded',
  allowedMode: 'model-with-local-tool-bridge',
  mcpToolBridge: true,
  workspaceAccess: false,
  facts: Object.freeze({
    builtinToolsDisabled: 'no',       // search_web 与 invoke_subagent 无审批逃逸
    userConfigIsolated: 'partial',    // --gemini-dir + 相对 --app-data-dir 可隔离用户配置，但内置 slash commands 仍加载
    filesystemScoped: 'partial',      // 空 cwd + deny read_file/write_file 生效，但子代理路径未封闭
    approvalExternalized: 'partial',  // mcp(*) 走 request_permission，但 search_web/invoke_subagent 不走审批
    workspaceIsolated: 'yes',         // 空临时 cwd
    runtimeAnomalyDetection: 'partial', // 仅检测层：tool_call/tool_call_update 可拦截，但桥侧不透传 ACP toolCallId
    clientFsTerminal: 'unused',       // 声明 fs:false, terminal:false 后未收到调用
    sessionMode: 'full',              // 支持 close/resume/list/fork/cancel 后继续 prompt，无 delete
  }),
  probeSource: 'reports/ANTIGRAVITY-ACP-PROBE.md',
  probedCliVersion: '1.6.5',
})

/** 本插件实际发出与处理的 JSON-RPC 方法清单（供 CI 方法名闸校验）。 */
export const USED_OUTBOUND_METHODS = Object.freeze([
  'initialize',
  'session/new',
  'session/set_config_option',
  'session/prompt',
  'session/cancel',
  'session/close',
  'session/delete',
])

export const USED_INBOUND_METHODS = Object.freeze([
  'session/request_permission',
  'session/update',
])

/**
 * 偏移账本：每处偏离 ACP v1 稳定面或依赖厂商特性的地方均显式登记。
 * 供 test/offsets.test.mjs 的方法名闸 + 结构化断言校验。
 */
export const OFFSET_LEDGER = Object.freeze([
  {
    id: 'AGY-O1',
    kind: 'cli-isolation',
    item: '--gemini-dir <abs> --app-data-dir <rel> --include-default-customizations=false --disable-telemetry',
    reason: '隔离 HOME 会导致 session/new 返回 -32000 Authentication required；保留真实 HOME 并配合 --gemini-dir 与相对 --app-data-dir 可同时保留钥匙串登录态与隔离用户配置。',
    evidence: 'reports/ANTIGRAVITY-ACP-PROBE.md §3（agy 1.6.5 实测）',
    reviewCondition: '官方提供独立配置根目录环境变量且不破坏钥匙串鉴权时复核。',
  },
  {
    id: 'AGY-O2',
    kind: 'permission-rules',
    item: 'settings.json deny(command/read_file/write_file/read_url/execute_url/download_url) + ask(mcp(*))',
    reason: 'Antigravity 权限优先级为 Deny > Ask > Allow，禁止写 deny mcp(*)；即使如此 search_web 与 invoke_subagent 仍逃逸，因此必须降级为 isolation: degraded。',
    evidence: 'reports/ANTIGRAVITY-ACP-PROBE.md §4.2（agy 1.6.5 实测）',
    reviewCondition: '官方提供禁用内置工具/联网/子代理的可靠开关并经实测无逃逸后，才可重新评估升级为 enforced。',
  },
  {
    id: 'AGY-O3',
    kind: 'config-readback',
    item: 'session/set_config_option(mode=default) + 读回校验',
    reason: '防止账号默认或配置漂移落到 auto/accept-edits 模式；读回非 default 立即 fail-closed。',
    evidence: 'reports/ANTIGRAVITY-ACP-PROBE.md §2（agy 1.6.5 实测）',
    reviewCondition: '持续保留。',
  },
  {
    id: 'AGY-O4',
    kind: 'capability-gated-delete',
    item: 'session/delete 仅在 agentCapabilities.sessionCapabilities.delete 存在时发送',
    reason: 'agy 1.6.5 未广告 sessionCapabilities.delete，直接调用返回 -32601 Method not found；销毁会话主路径为 session/close。',
    evidence: 'reports/ANTIGRAVITY-ACP-PROBE.md §1–§2（agy 1.6.5 实测）',
    reviewCondition: '持续保留（遵循 ACP v1 能力门控）。',
  },
  {
    id: 'AGY-O5',
    kind: 'runtime-probe-fields',
    item: 'tool_call / tool_call_update 读取 name 与 rawInput.{ServerName,ToolName}',
    reason: 'agy 1.6.5 在 tool_call 与 tool_call_update 中提供 name/args/rawInput；在 degraded 模式下任何工具活动均 fail-closed 终止，且不把探针宣称为执行级隔离。',
    evidence: 'reports/ANTIGRAVITY-ACP-PROBE.md §4.1（agy 1.6.5 实测）',
    reviewCondition: 'v2 协议冻结或 agy 帧结构变更时复核。',
  },
  {
    id: 'AGY-O6',
    kind: 'quota-cli',
    item: 'agy usage --json',
    reason: 'ACP v1 稳定面无额度查询方法；agy usage --json 实测 0 model turn 且不新建会话，失败时显示「暂时读不到」不回显旧值。',
    evidence: 'reports/ANTIGRAVITY-ACP-PROBE.md §5（agy 1.6.5 实测）',
    reviewCondition: 'ACP 标准化额度查询方法稳定后复核。',
  },
])

/** 离线校验：所有已用方法名必须在标准表或偏移账本的 method 项中登记。 */
export function verifyMethodGate() {
  const allowedOutbound = new Set([
    ...AGENT_METHODS,
    ...PROTOCOL_METHODS,
    ...OFFSET_LEDGER.filter(row => row.kind === 'outbound-method').map(row => row.item),
  ])
  const allowedInbound = new Set([
    ...CLIENT_METHODS,
    ...PROTOCOL_METHODS,
    ...OFFSET_LEDGER.filter(row => row.kind === 'inbound-method').map(row => row.item),
  ])
  const unknownOutbound = USED_OUTBOUND_METHODS.filter(m => !allowedOutbound.has(m))
  const unknownInbound = USED_INBOUND_METHODS.filter(m => !allowedInbound.has(m))
  return { ok: unknownOutbound.length === 0 && unknownInbound.length === 0, unknownOutbound, unknownInbound }
}
