# @ustc/tokenworks-tool-search

[中文](README.md)

Client-controlled on-demand Tool Search host plugin for USTC TokenWorks. Runs in the Host only and has no UI. It defers specialized extension and external MCP tool declarations until discovered via `search_tools`, reducing per-step schema overhead while preserving prompt-prefix cache stability.

## Design

- **Safe defaults**: `enabled` defaults to `false` (complete no-op when disabled, allowing one-switch rollback); `requireAdditionOnly` defaults to `true` (enables deferred loading for new sessions only when the initial model declares `toolUpdate === 'addition-only'`). `extraAlwaysOn` and `extraDeferred` allow adding exact tool names or prefixes.
- **Tool grouping**:
  - **Always-On**: core base tools, `search_tools`, `mail_*`, `memory_*`, `job_*`, and `send_wechat`. Under the research preset (`ustc-research` and legacy alias `tw-research`), `literature_*` tools are also treated as always-on.
  - **Deferred**: `literature` (`literature_*`), `knowledge_studio` (`knowledge_studio_*`), `office` (`office_document`, `office_spreadsheet`, `office_presentation`, `office_pdf` and `office_*`), `media` (image, speech synthesis/transcription, video/media render tools), `browser` (`browser`), and external `mcp` tools (`mcp__` prefix, logical category `mcp:<server>`).
- **Static system prompt invariant**: registers `tokenworks-tool-search:catalog` (`order: 178`) with strictly static, byte-constant guidance text. It never enumerates dynamic MCP servers or activated tools and never varies with `toolSet`.
- **Synchronous O(1) capability cache**: refreshes `${provider}/${model} -> toolUpdate` asynchronously on startup and `llm/adapters-updated`; `agent/created` performs only a synchronous table lookup without awaiting.
- **Unified session state machine (0 `tool-removal`)**:
  - Bypasses PTC (`run_code`) sessions and sessions where a Preset hides `search_tools`;
  - On resumed legacy sessions, Completions sessions, or their `/btw` forks whose `requestHeader().tools` lacks `search_tools`, synchronously hides `search_tools` to match the existing header exactly;
  - On resumed deferred sessions or `/btw` / `fork` children of deferred parents, seeds `activatedSet` from `requestHeader().tools` so no tool is removed;
  - Session-sticky across mid-session model switches;
  - Listens to `session/event` and synchronously recomputes `activatedSet` from surviving `surface.nodes` events whenever `surface.contentGeneration` changes (e.g. `dsh-rewind` or compaction);
  - Listens to `tools/change` under a per-agent reentrancy lock to immediately defer hot-connected MCP tools.
- **Two-phase exact visibility**: `search_tools` searches read-only over `ctx.tools.getAll(scopeParentOf(agent))` (respecting Preset restrictions with zero `tools/change`), atomically installs the new `restrict` before disposing the old one, re-verifies each candidate via `ctx.tools.get(name, agent) !== undefined`, and records `{ activatedTools }` in `output.presentationMeta`.

## Tests

```bash
npm --prefix edition/plugins/tokenworks-tool-search test
```
