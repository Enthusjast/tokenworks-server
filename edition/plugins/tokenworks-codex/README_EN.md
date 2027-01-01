# TokenWorks Codex (Beta)

The desktop bundle includes Codex models, the side-question tool `ask_codex` and ACP SDK 2.16.1. It appears on the Plugins page; until you sign in it registers no tool, starts no CLI, sends no questions and keeps every model off.

Use your own account and credits only where the service and data transfer are permitted. Install Node.js 24 and npm, then follow the [macOS, Linux or Windows setup commands](README.md) to install codex-acp 2.18.0 and Codex 0.180.0 separately. In the plugin manager, clicking "Agree and sign in" runs `codex login` in the background with an isolated `CODEX_HOME` and opens the OpenAI sign-in page in your browser (falling back to a copyable terminal command if unavailable). Ask a main conversation with approvals enabled to use `ask_codex`. Review each question before sending. The limit is 1200 characters counting line breaks twice, one request at a time, with a 120 second timeout after launch.

For side questions, only the approved prompt is passed, without history, workspace or host tools.

To use Codex for chat, refresh the model list and enable a model after signing in. First enablement requires separate consent, including for previous test installations. Selecting Codex sends conversation history (including earlier messages), system instructions, tool definitions, arguments and results to OpenAI without individual confirmation. This consent covers all subsequently enabled Codex models until you disconnect.

Codex can request workspace reads, edits and commands through the local bridge under current TokenWorks permissions. Mail, WeChat sending, local memory and all three external side-question tools are excluded. Their results may still appear in conversation history. Codex can add context and store credentials, history and settings under ~/.tokenworks-codex-acp. Keep that directory free of custom settings and MCP servers. Install only trusted software.

The plugin requires read-only mode in an empty temporary directory, denies permissions and stops side questions on tool activity. The read-only restriction does not cover host tools run by TokenWorks. A persistent denial may affect future network policy. Local files can still be read and sent to OpenAI before notification. Avoid sensitive environments. Disabling cancels active work but cannot recall data. Use the same CODEX_HOME for `codex logout`. Disabling retains the account directory and installed tools.

## Context budget

The plugin uses each model's optional `contextWindow` and prefers the latest ACP `usage_update.size` for that model. When neither is available, the meter and automatic compaction use a provisional local budget of 200,000 tokens.

Before sending a full transcript or an incremental prompt, the plugin estimates its size by dividing UTF-8 bytes by three and rounding up. This heuristic can overestimate or underestimate usage and excludes CLI overhead. Oversized prompts trigger a request for compaction. If the summary request is also too large, start a new chat with the current goal and completed actions.
