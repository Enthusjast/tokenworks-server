# dsh-btw notice

The desktop release ships the community plugin `@michengai/dsh-btw` version
`1.4.6` unmodified. It is distributed under the Apache License 2.0.

- Source: <https://github.com/MichengAI/dsh-btw>
- Locked tag: `v1.4.6`, commit `8e65219bb0c95acd345c169f11c528f97846fe24`
- Package: <https://www.npmjs.com/package/@michengai/dsh-btw/v/1.4.6>
- Copyright 2026 MichengAI

The plugin adds `/btw` side questions and a selection menu that answer from the
current session context in a separate bubble. Answers run in a forked subagent
with every tool denied except `send_message` to its own parent session, which
the model is told to use only when the user asks for the answer to be sent
back to the main conversation. The school build applies
`btw-tools-locked-v1` at build time, which also denies `send_message` (audit
2026-11-24 L18): side questions answer in text only and never post into the
main session.

## Review (2026-10-02, DSH 0.2.0-rc.2)

- No runtime dependencies. Peers (`cordis`, `dsh-commands`, `dsh-subagent`,
  `dsh-tools`, `react`) are supplied by the DSH Runtime.
- Server (`lib/index.js`, about 500 lines): registers `/btw` with
  `recordInput: false`, starts a `fork` subagent with a tool filter and an
  answer-only persona, and denies all tools for its fork labels through
  `tools.guard`. Each question has a 30-minute watchdog timeout (90 seconds before 0.1.23). No network, file
  system, subprocess or environment access.
- Client (`lib/client.js`): bundles `react-markdown`; no `fetch`, WebSocket,
  `eval`, browser storage or external URLs. The only `innerHTML` is the
  Markdown library's character-reference decoder.
- Selection asking relies on DSH conversation DOM markers and was verified by
  the author on 0.1.5-rc.2; check it on every DSH upgrade.

## Re-review (2026-10-18, DSH 0.2.1-rc.2)

0.1.15 refuses to load on DSH 0.2.1-rc.2 (host version gate, and
`subagents.start` was replaced by `startActivation`), so `/btw` disappeared.
1.0.0 supports 0.2.0-rc.1 through 0.2.1-rc.2 and starts the side-ask with
`startActivation`, restricting the child scope with `tools.restrict` to an
empty allow list; `tools.guard` denial remains. npm provenance points at tag
`v1.0.0`. Still no runtime dependencies, install scripts, network, file
system, subprocess or browser storage access.

## Re-review (2026-10-24, DSH 0.2.1-rc.3)

1.0.5 adds `0.2.1-rc.3` to the supported hosts; its only change from 1.0.4 is
the peer ranges and the compatibility test list. 1.0.1 to 1.0.4 add quoting a
selection into the main composer as Mention chips with optional notes, using
the host input trigger (`dsh-client-ui-input-trigger`, now injected and
declared as a peer). 1.0.3 fixed the quote text telling the main-session model
not to call tools.

- npm provenance points at tag `v1.0.5`. Rebuilding that tag with
  `npm ci --ignore-scripts` and `scripts/build.mjs` reproduces all 31 files of
  the published tarball byte for byte.
- The author's compatibility suite passes on DSH 0.2.1-rc.3 (133 tests, 40
  host packages at rc.3).
- Server: still imports only `dsh-session` and `dsh-system-prompt`; the
  side-ask still runs with an empty tool allow list plus the `tools.guard`
  denial. No network, file system, subprocess or environment access.
- Client: now bundles its own `react-dom` 18.3.1 for `createPortal` (client
  grows from 444 KB to 715 KB). The only new browser API is
  `navigator.clipboard.writeText` for the copy-answer button. Still no
  `fetch`, WebSocket, `eval` or browser storage.
- Check in the dev package: selection asking, quote chips and notes in the
  main composer, and that the main session still calls tools after quoting.

## Re-review (2026-10-26, DSH 0.2.1-rc.3)

1.0.6 to 1.1.0. The main reason to upgrade is 1.0.9: on 1.0.5 a side-ask could
run a tool (for example `ops_bash`) when the host announced the subagent late,
because the guard only recognised the child by its descriptor label. 1.0.9
registers the child session id before the side-ask starts and falls back to the
child's own descriptor, so the guard no longer depends on that timing.

- Tool exposure changed in 1.0.6: to reuse the main session's prompt cache the
  child keeps the main session's tool definitions and system prompt, and
  `tools.restrict` is no longer called. The model therefore sees every tool;
  `tools.guard` is now the only barrier. The server imports only
  `dsh-session`.
- New in 1.1.0: the guard lets `send_message` through when `agent_id` equals the
  child's `header.parentSession` exactly; every other tool, and `send_message`
  to any other agent, is still denied. Whether to send back is decided by the
  prompt alone, so text in the context could lead the model to post a message
  into the main session. That message is model text addressed to the main
  agent, not a tool call, and the main session's own approvals still apply.
- 1.0.6 also caps the side-ask output budget at 32,000 tokens (or the main
  task's budget if smaller). 1.0.7 declares `engines.dsh` `>=0.2.0-rc.1 <0.3.0-0`
  and widens the peers to the same range. 1.0.8 only moves dev dependencies
  to rc.3.
- Still no runtime dependencies or install scripts. `semver` is a dev
  dependency bundled at build time. Server and client have no `fetch`,
  WebSocket, `eval`, `child_process`, file system or browser storage access.
- npm provenance: built by GitHub Actions from `refs/tags/v1.1.0`, commit
  `cb05744c`, and its subject sha512 matches the published tarball. Rebuilding
  the tag with `npm ci --ignore-scripts`, `scripts/build.mjs` and `npm pack`
  gives SHA-256 `d5c3d439…25b6`, identical to the published tarball.
- Check in the dev package: `/btw` and selection asking still answer; asking a
  side question to run a command is refused; "send this back to the main
  conversation" posts one message to the main session and nothing else.

## Re-review (2026-10-28, DSH 0.2.1-rc.3)

1.1.0 to 1.1.1 adds a plugin icon and nothing else. Compared with the 1.1.0
tarball, `lib/` and every other shipped file are identical except
`CHANGELOG*.md` and `package.json`, which gains `"icon": "assets/icon.svg"` and
lists that file in `files`. The new `assets/icon.svg` (1,058 bytes) is plain
paths with a gradient defined in the same file: no script, event handler,
`foreignObject` or outside reference.

- npm provenance: built by GitHub Actions `publish.yml` from `refs/tags/v1.1.1`,
  commit `26756217`. Tarball SHA-256 `1c1ff19d…6ed1`.
- Published 2026-10-27, inside the usual two-week wait. Taken early on the
  maintainer's decision because no code changed.
- Check in the dev package: the plugin list shows the new icon; `/btw` still
  answers as before.

## Re-review (2026-11-02, DSH 0.2.1-rc.5)

1.1.1 to 1.3.1 (1.2.0, 1.3.0 and 1.3.1, all 10-29 to 11-01):

- **Tool allowlist (medium).** 1.3.0 adds a plugin setting `allowedTools`
  (default empty). The side-ask guard `createAnswerOnlyGuard` now permits a tool
  when `isReplyToParent(...)` or its name is in the list; names match exactly,
  arguments are not restricted. `send_message` is excluded from the list and
  still only reaches `header.parentSession`. The setting is volatile and read on
  every call; a read failure falls back to the empty list. With the default
  empty list the guard is as strict as 1.1.1. A guard can only refuse, so a
  listed tool still goes through host approval; a user who lists `ops_bash` and
  runs with automatic approval lets a prompt injection in the context run
  commands from a side question.
- When a custom prompt is set and the list is empty, the "tools will be
  refused" sentence is not appended (CHANGELOG says it always is). The guard,
  not the prompt, enforces the refusal.
- New runtime dependency `@deepseek-ai/schemastery >=3.18.1 <4` (imported, not
  bundled); 3.18.5 is already in the Runtime and source-probe lock. New peers
  `dsh-client-ui-primitives`, `dsh-client-ui-slots` and optional
  `dsh-client-ui-settings`. Still no install scripts.
- Server: no network, file system, `child_process` or environment access; the
  30-minute timeout and cancellation are unchanged; internal commands keep
  `recordInput: false`.
- Client: only `react`, `react/jsx-runtime` and the primitives are required
  (no bundled react-dom). No `fetch`, WebSocket, `eval`, browser storage,
  `postMessage` or `dangerouslySetInnerHTML`; the only `innerHTML` is the
  Markdown library's entity decoding; one `navigator.clipboard.writeText`.
- "Quote text" inserts the selection into the main composer
  (`input.insertQuote`, then `insertReference`, then a `> ` block); nothing is
  sent until the user sends.
- More private DOM: `NativeBtwAsk` observes `document.body`, copies the host
  button class into `[data-text-interaction-surface]` and reorders host buttons;
  it also reads `[data-conversation-scroll]`, `[data-chat-flow-kind]` and still
  wraps `commandUi`. It now also uses the official slot
  `conversation.chat.text-interaction`.
- The settings card uses the primitives `Button`; its two text areas are native
  but styled only with `--dsw-alias-*` variables.
- npm provenance: built by GitHub Actions from `refs/tags/v1.3.1`, commit
  `b7f3f5e8`; the subject sha512 matches the published tarball. Tarball SHA-256
  `b12e7625…939e`.
- Published 2026-11-01; taken before the two-week wait on the maintainer's
  decision (2026-11-02).
- Check in the dev package: with the allowlist empty, a side question asked to
  run a command is refused and "send this back" posts one message to the main
  session; listing one tool still shows host approval inside the side bubble;
  the selection toolbar shows "Quote" and "Ask BTW" without layout jumps on rc.5;
  quoting keeps tool use working in the main session.
- Decision (2026-11-03): the maintainer locked the allowlist. Runtime patch
  `btw-tools-locked-v1` (now `patches/01-btw-tools-locked-v1.patch`) makes
  the server read the list as always empty and removes the field from the
  settings card; the custom prompt is unchanged. Dev package check: the
  settings card shows only the prompt, and a side question asked to run a
  command is refused.
- On every DSH upgrade re-check `[data-text-interaction-surface]`,
  `[data-conversation-scroll]` and the `commandUi` wrapper.

## Re-review (2026-11-12, DSH 0.2.2-rc.2)

1.3.10 replaces 1.3.1 as part of the 201 supply-chain update. Diffed against the
vendored 1.3.1 bundles:

- No network, subprocess, file system, environment, `eval` or telemetry use was
  added; the server still imports only `schemastery` and `dsh-session`. No
  runtime dependency or install script was added.
- The answer-only guard now also accepts the parent's agent name (from the
  host's `subagents.namesOf`, or `lead` for the root) as the `send_message`
  target, and reads the target from `agent` or `agent_id`. It still allows only
  `send_message` to the direct parent.
- The side question starts with the official activation shape on its own, so
  `btw-official-activation-v1` is retired. `btw-tools-locked-v1` still applies;
  it now also rewrites the six new dictionaries' settings description.
- 1.3.6 adds eight UI languages and per-language READMEs; 1.3.7 and 1.3.8
  restyle the bubble and dock and drop unused components.
- npm provenance points at tag `v1.3.10`, commit `84177e2a`, workflow
  `publish.yml`. Tarball SHA-256 `53bc4ab3…33b4`.
- Published within the usual two-week wait; taken early on the maintainer's
  decision together with the base upgrade to 0.2.2-rc.2.
- Check in the test package: `/btw` answers, the selection menu shows one
  toolbar, the settings card has no tool list.

## Re-review (2026-11-20, DSH 0.2.2-rc.5)

1.3.10 to 1.4.2 (1.3.11 on 11-14, 1.3.12 on 11-18, 1.4.1 and 1.4.2 on 11-19).
Diffed against the 1.3.10 tarball:

- Package: `engines.dsh` and every peer now start at `0.2.2-rc.1`
  (`>=0.2.2-rc.1 <0.3.0-0`), which includes 0.2.2-rc.5. Runtime dependency
  still only `@deepseek-ai/schemastery >=3.18.1 <4`; no install scripts. One
  new type file (`lib/types/server/inflight-seed.d.ts`), none removed.
- 1.3.12, side questions survive a dropped connection. A disconnect of the
  `btw-run` call no longer cancels the job; only closing the bubble
  (`btw-close`), the 30-minute timeout or stopping `/btw` does. Finished
  results are kept in memory for 5 minutes (at most 1,000 entries and 2 million
  characters). The client polls a new same-origin route
  `GET /api/michengai-btw/job?session=&id=` registered through
  `connection.fetch`, falling back to a new hidden command `btw-query`
  (`recordInput: false`, scoped to the calling session). The route does not
  check that the session belongs to the caller, but needs the random job id,
  and sits behind the host's `/api` fence like the official routes. The client
  `fetch` is relative to the host; still no external URL, WebSocket, `eval`,
  browser storage or `dangerouslySetInnerHTML`.
- 1.4.2, the side question sees the turn in progress. The plugin registers its
  own subagent provider `michengai-btw-fork` (same capabilities as the
  official `fork`, `inheritsParentContext`) whose seed is the parent log
  closed with the official `buildForkSeed` or `interruptedTurnClosers`, with
  the `session/end-seed` marker removed; when the host lacks
  `registerProvider` it keeps the official `fork`. The official
  `tool-subagent` only uses its configured provider, so the model cannot pick
  this one. The child is still registered with `ownId` before activation and
  `tools.guard` is unchanged: every tool is denied except `send_message` to
  the direct parent. The fallback to the old `subagents.start` API is gone.
- 1.4.1 drops the pre-0.2.2 quote fallbacks: quoting uses the host
  `insertQuote`, otherwise writes a `> ` block into the draft; nothing is sent
  until the user sends. The quote preview lost its own icon and hover card.
  No new settings or UI controls.
- `btw-tools-locked-v1` is still needed (the `allowedTools` setting and its
  guard path are unchanged) and applies unchanged; only the pinned version
  and input hashes moved to 1.4.2. `tools/probes/probe-btw-runtime.mjs` now also
  checks that the side question starts on `michengai-btw-fork`, that the
  guard holds there before the child is announced, and that the provider is
  removed on dispose; it passes against the official rc.5 packages.
- npm provenance: GitHub Actions `publish.yml` from `refs/tags/v1.4.2`, commit
  `a4f573d8`; the subject sha512 matches the published tarball. Tarball
  SHA-256 `80f49bcf…7120`. The tag was not rebuilt locally.
- Published 2026-11-19, inside the usual two-week wait; taken early on the
  maintainer's decision (2026-11-20).
- Check in the test package: a `/btw` asked while the main session is running
  a long tool call knows about that call; a side question with long thinking
  (over 5 minutes) still delivers its answer; closing a running bubble stops
  it; asking a side question to run a command is refused; "send this back"
  posts one message to the main session; the quote toolbar and the settings
  card (prompt only) still look right; the side child does not show up in
  the subagent list or sidebar.

## Re-review (2026-12-12, DSH 0.3.0-rc.1)

1.4.2 to 1.4.6 (1.4.3 on 11-24, 1.4.4 on 11-29, 1.4.5 on 12-07, 1.4.6 on
2026-12-12 13:06 UTC). Diffed the two npm tarballs file by file; 16 of 58
files changed, none added or removed.

- `lib/client.js` is byte-identical to 1.4.2. The changelogs for 1.4.3 to
  1.4.5 claim compatibility only; across 1.4.2 to 1.4.6 the only code changes
  are the two in `lib/index.js` below (plus type declarations).
- `package.json`: `engines.dsh` and every DSH peer widen to
  `>=0.2.2-rc.1 <0.4.0-0` (covers 0.3.0-rc.1), `cordis` to
  `>=4.0.2 <5.0.0`, `react` to `^18.3.1 || ^19.3.1`. Runtime dependency still
  only `@deepseek-ai/schemastery`; no install scripts (`prepack` is the
  author's build and does not run on install). Dev dependencies moved to
  `0.3.0-alpha.1`.
- `lib/index.js` (+67 lines), two changes for the 0.3 host:
  - The plugin's own provider `michengai-btw-fork` now also declares
    `continuable: true`. rc.1 removed `prepareContinuable` and its
    `registerProvider` rejects a provider with neither `continuable` nor
    `start` (`UNSUPPORTED_CAPABILITY`); 1.4.2 therefore fell back to the
    official `fork` on rc.1. The manager now selects history itself (up to
    the last `turn/end`), so `prepareContinuable` stays only for older hosts
    and is never called on rc.1. Nothing else in the package depends on it.
  - New `buildOpenTurnDigest`: when the official `fork` reports
    `continuable: true`, the still-running turn of the main session (user and
    assistant text, tool-call names and arguments, tool results; 800
    characters per item, 4,000 in all) is appended to the side question's
    prompt under a bilingual "read-only reference, do not execute" heading.
    The text comes from `parent.session.snapshotEvents()` in memory, is the
    same content the side question would have seen in its seed under 1.4.2,
    and stays inside the side child (it is persisted in the child's own
    session log like the rest of the prompt). It adds no new channel: no
    network, file system, subprocess, environment, `eval`/`Function` or
    external URL.
- No new commands, tools, hooks, routes, settings or UI. `createAnswerOnlyGuard`,
  `SideJobs`, the hidden commands and `/api/michengai-btw/job` are unchanged.
  The side child is still registered with `ownId` before activation; on rc.1
  `startActivation` with a reserved `childId` requires a continuable provider,
  which both `michengai-btw-fork` and the official `fork` are.
- The tools lock still holds: the guard denies every tool including
  `send_message`, and the new reference block is only text in the prompt. A
  prompt injection in the main session's running turn can at most shape the
  side answer's text, as before. Host interfaces used by the server
  (`subagents.registerProvider/getProvider/startActivation/rootOf/namesOf`,
  `tools.guard/get`, `commands.register/list`, `session/event`,
  `agent/created`, `connection.fetch.register`, `Session.snapshotEvents`,
  `header.parentSession`, `SessionId`, `buildForkSeed`,
  `interruptedTurnClosers`) and by the client (`commandUi`, `inputTriggers`,
  `uiConversation`, `configForms`, `Button`, `Modal`, `QuotePreview`,
  `MarkdownText`) were found in the rc.1 sources.
- As before on rc.5, a local continuable child always enters the parent's
  catalog even with `delivery: "caller"`, and is persisted. After the side
  question ends its guard is released, so if the main model later messages
  that child it runs with the main session's tools; this is no more than the
  main model can do with its own `fork`, but check in the test package that
  the side child is not listed for the model or in the sidebar.
- Patches: `btw-tools-locked-v1` and `btw-lifecycle-hygiene-v1` apply
  unchanged (all anchors match once); only the pinned version and the
  `lib/index.js` input hash moved. None is fixed upstream, none retired.
  `tools/probes/probe-btw-runtime.mjs` now models the rc.1 provider contract
  (`continuable`, no `prepareContinuable`).
- npm provenance: GitHub Actions `publish.yml` from `refs/tags/v1.4.6`,
  commit `8e65219b`; the subject sha512 matches the published tarball.
  Tarball SHA-256 `a7543ed9…6edd`. The tag was not rebuilt locally.
- Three checks: security as above; UI unchanged (client identical); campus
  presets unchanged (no new settings, prompt field only).
- Published 2026-12-12, inside the two-week wait (would clear on
  2026-12-26). Taking it before then is the maintainer's decision; it is
  needed because 1.4.2 declares `<0.3.0-0` and loses the in-flight context
  on 0.3 hosts.
- Check in the test package on 0.3.0-rc.1: `/btw` asked while the main
  session runs a long tool call mentions that call and does not act on it;
  asking a side question to run a command or "send this back" is refused and
  nothing appears in the main session; closing a running bubble stops it; a
  side question with long thinking still delivers after a reconnect; the
  quote toolbar and the settings card (prompt only) look right; the side
  child does not appear in the subagent list or sidebar.

## Re-review (2026-12-13, 1.4.6 -> 1.4.7)

- Changed files: `package.json` (version and devDependencies moved to the DSH
  0.3.0-rc.1 baseline) and the two CHANGELOGs. Every `lib/` file, the locales
  and `cordis.patch.yml` are byte-identical to 1.4.6, so the earlier review and
  both patches carry over; only the pinned version moved.
- Provenance: GitHub Actions `publish.yml`, tag `v1.4.7`, commit `1464d5f4`;
  subject sha512 matches the npm integrity and the downloaded tarball.
- Taken under the 2026-12-13 rule: stable upstream releases are adopted once
  the audit passes, without the former two-week wait.

## Re-review (2026-12-26, 1.4.7 -> 1.6.1, DSH 0.3.0-rc.5)

Taken on the maintainer's decision, the day it was published.

- New: up to 20 earlier side exchanges per session are added to the prompt and
  restored in the page (memory only, bounded, with expiry), and a side question
  asked during a running turn starts from a full fork of that turn.
- 1.5 replaced the direct reply with a preview the user confirms. The school
  build keeps replies locked: `btw-tools-locked-v1` still drops the reply from
  the guard and the prompt, and now also stops `installFeedbackBridge`, so both
  child paths take upstream's own deny branch. The confirmation card is never
  shown. The maintainer
  decided on 2026-12-26 to keep it locked in 0.3.4.
- Three fetch routes (job, history, pending reply), all same-origin and
  registered through `connection.fetch.register`. No other network access,
  child process, environment read or file write.
- `btw-lifecycle-hygiene-v1` no longer touches `lib/index.js`: upstream now
  drops late results and clears state on dispose. The client part stays.
- 1.6.1 stops queued main-session input from leaking into a side question.
- Provenance: attestations match the tarball; commit `07203831`, tag `v1.6.1`.
- Checked: patch, guard and job unit tests. Not run: the host probe, the real
  app. Check there: a follow-up question, reload, clearing memory, a question
  during a running tool call, and that "send this back" sends nothing.
