# TokenWorks Antigravity CLI Plugin (`edition/plugins/tokenworks-antigravity`)

> **Status: Bundled opt-in plugin (listed on the Plugins page; requires explicit user consent).**
> Includes the bilingual Settings → Plugins → Antigravity page (CLI detection, consent & sign-in, quota display, model toggles), `LlmAdapter` model-list integration, and the `ask_antigravity` side-question tool. Honestly declares `isolation: 'degraded'` per `reports/ANTIGRAVITY-ACP-PROBE.md` (side-questions offer no tools; the model-list path mounts a local `127.0.0.1` MCP tool bridge and offers host tools that TokenWorks still confirms and runs; neither path passes a workspace).

This plugin connects TokenWorks to the user-installed official **Antigravity CLI (`agy`)** over **ACP (stdio JSON-RPC)**.

## Known Limits and Open Items

- **P0-1 (reason for the degraded level)**: built-in `search_web` and `invoke_subagent` still escape without approval in `agy 1.6.5`, so the plugin can only declare `isolation: 'degraded'`, never `enforced`, and never passes a workspace. Re-evaluate only after a newer CLI can reliably disable both and a probe shows no escape.
- **P2-1**: `lib/quota.js` (`agy usage --json`, 0 model turns) does not use an isolated config directory and is not cancelled by the unified `turnOff()`.
- **P2-2**: the transport is a custom Web Streams NDJSON layer, not yet migrated to the official `@agentclientprotocol/sdk`.
- Fixed items (P1-4 no silent fallback to the CLI default model, P1-6 rejecting subagents and calls without `agent.session`) are recorded in the [plugin audit](../../../docs/audits/plugins/@ustc__tokenworks-antigravity.md).

## Compliance & Security Boundaries

- **Scope**: Opt-in only for users in Antigravity-supported regions, age 18+, using personal quota. Disabled by default; requires explicit user consent stating that confirmed prompts are sent to Google under Google Consumer Terms of Service.
- **CLI Handling**: Drives only the user's unmodified official `agy` binary with `AGY_CLI_DISABLE_AUTO_UPDATE=true`. Never executes remote installer scripts (`curl | sh` / `irm | iex`), never modifies `PATH`, and never uses npm.
- **Credential Redline**: Never reads, copies, or exports OS keychain entries, browser state, or OAuth tokens. Authentication is handled solely by official `agy login` (background browser sign-in restricted to `accounts.google.com`, with a copyable terminal command fallback) or reusing existing local sign-in.
- **Capability Declaration & Degradation**: Per the real-machine probe report (`reports/ANTIGRAVITY-ACP-PROBE.md`, `agy 1.6.5`), `search_web` and `invoke_subagent` bypass `mode=default` + 6 deny rules without requesting permission. Accordingly, this plugin honestly declares **`isolation: 'degraded'`** (empty temp `cwd`, no workspace, verified `mode=default` readback, fail-closed runtime probe). The tool surface differs per path:
  - **`ask_antigravity` one-shot side-question**: `mcpServers: []`, no tools offered, all permission requests rejected, and every outbound prompt confirmed by the user.
  - **Model list (`LlmAdapter`)**: mounts a local `127.0.0.1` HTTP MCP tool bridge (per-session random Bearer secret) and offers host tools filtered by `isOffered` (excluding `mail_*`, `memory_*`, `send_wechat`, `ask_qoder`, `ask_antigravity`, `ask_codex`, a rule shared with Qoder and Codex); TokenWorks confirms and runs every call. The probe only allows bridge tools offered in this session; built-in web search, subagents, other MCP servers and unoffered tools fail closed.
  - **Decision of 2026-12-30**: the model-list tool bridge is kept, and this README, the Settings notices and the probe conclusions were rewritten accordingly (report §7). `degraded` still holds after re-check, because the downgrade reason is the built-in web-search and subagent escape, which is unrelated to the bridge.

## Real-Machine Acceptance Checklist

1. **Default-off & Consent Gate**: Refuses `ask_antigravity`, `refreshModels`, and `quota` before consent; `turnOff()` persists `agreed: false` across reloads.
2. **Handshake & Capability Gating**: Reads `protocolVersion=1`, `agentInfo`, `agentCapabilities`; never sends `session/delete` when `sessionCapabilities.delete` is absent.
3. **Config Isolation & Auth**: `--gemini-dir <abs-temp> --app-data-dir tw-session --include-default-customizations=false --disable-telemetry` preserves OS keychain auth without touching `~/.gemini/config/` or `~/.gemini/antigravity-cli/`.
4. **Mode Lock**: `session/set_config_option(mode=default)` verified on readback; fails closed on mismatch.
5. **Runtime Isolation Probe**: Side-question path fails closed on any `tool_call` / `tool_call_update` (including pre-session updates) or foreign `sessionId` (including foreign `session/request_permission`). Model-list path only allows `call_mcp_tool` on this session's bridge for tools offered in this session; every other tool activity and any foreign `sessionId` still fail closed with `not_isolated`.
6. **Quota**: `agy usage --json` runs with 0 model turns; returns `unavailable` (never stale values) on any failure.
7. **Cancel & Cleanup**: `AbortSignal` aborts in-flight `prompt()`, sends `session/cancel`, terminates the process tree, and removes temp directories on normal/cancel/error paths.
8. **Frame Tap**: Disabled by default; when enabled, emits bounded-line whitelist metadata only (never prompt/output values or base64).

## Context budget

The plugin uses each model's optional `contextWindow` and prefers the latest ACP `usage_update.size` for that model. When neither is available, the meter and automatic compaction use a provisional local budget of 200,000 tokens.

Before sending a full transcript or an incremental prompt, the plugin estimates its size by dividing UTF-8 bytes by three and rounding up. This heuristic can overestimate or underestimate usage and excludes CLI overhead. Oversized prompts trigger a request for compaction. If the summary request is also too large, start a new chat with the current goal and completed actions.

Each `session/prompt` text is also limited to 180,000 UTF-8 bytes including instructions and framing. This local guard applies to all models in this plugin, based on synthetic tests with Neon High on agy 1.6.5. History already held in a live session does not count towards this message limit. Tool schemas travel through the local MCP bridge. MCP tool results are outside this text check. After process eviction, start a new chat if both replay and compaction exceed the limit.

Turn accounting prefers response `usage` and falls back to the same turn's `turnUsage` notification. It counts the two sources only once. Usage can reflect a partial input.

After a completed main turn, idle timeout or pool eviction closes the process and bridge. The plugin retains up to eight private temporary directories for 30 minutes each. They may contain CLI conversation data. Within the same plugin instance, matching history, model, effort, system instructions and tools allow `session/resume` with fresh bridge credentials. The plugin verifies the session ID and sends only new messages. Subagents and outstanding tool calls are excluded. Session disposal, model disablement, sign-in and plugin shutdown clear the corresponding cache. Crashes may leave temporary files behind. The plugin does not discover previous sessions on disk after restart.
