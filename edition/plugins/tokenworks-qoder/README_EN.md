# Qoder plugin (BETA)

[中文](README.md)

> Bundled from 0.3.4 and listed on the Plugins page; unavailable until you sign in. For macOS, Linux and Windows. TokenWorks wrote this plugin; it is not an official Qoder product. The installer carries neither the Qoder CLI nor any Qoder credential. The terms we rely on are in the [plugin audit](../../../docs/audits/plugins/@ustc__tokenworks-qoder-pilot.md) (Chinese).

This plugin adds one tool to TokenWorks, `ask_qoder(task)`. The school model can propose a question for Qoder. The user sees the full text every time, and it is sent only after they agree.

## Behaviour

- Bundled and listed on the Plugins page; until the user signs in it registers no side-question tool, mounts no models, starts no CLI and keeps every model off. It works only after the user types `/qoder on` and signs in. The plugin finds the Qoder CLI program, `qoderclicn`, by itself, but runs it only when the user turns it on or agrees to send.
- It asks every time; there is no "always allow". The tool itself asks, so Auto review or another plugin's allow rule cannot skip it. If the user declines, nobody answers, or the permission mode has confirmation turned off (Full Access), nothing is sent.
- A task can be up to 1,200 characters. Longer ones are refused, not shortened. Text with invisible or direction-changing characters is also refused. The prompt puts "[TEXT TO SEND]" before the text and marks line breaks with "⏎"; the desktop prompt shows repeated spaces as one.
- It works only in a main conversation, not in subagents, and one call runs at a time.
- Each run is limited to 3 minutes, not counting the wait for the user. The jobs panel shows progress and can stop it.
- On failure the school model gets a clear error and is told to continue without Qoder: not installed, not signed in, no credits, network or service problem, timed out, cancelled, refused, isolation check failed, or too much output.

## How Qoder is run

The official CLI runs in one-shot mode. The task goes in through standard input, so it never appears in the process arguments:

```text
qoderclicn --tools "" --disallowed-tools ImageUnderstand,mcp_call,mcp_get,mcp_list --strict-mcp-config --setting-sources "" --permission-mode dont_ask --max-turns 1 --no-session-persistence ... -p
```

The full list is in [`lib/one-shot.js`](lib/one-shot.js). Bypass permissions is never used. The working folder is empty, temporary and deleted afterwards. If the CLI starts and reports any tool, MCP server or bypass mode, the plugin stops it at once.

Qoder gets its own folder, `<DSH_HOME>/plugins/tokenworks-qoder`, separate from the user's normal `~/.qoder-cn`. The plugin removes every `QODER*` setting and token from the environment and relies only on the user's own sign-in in that folder. It does not read the sign-in, and the CLI's error output is neither logged nor sent to the model.

To move to ACP later, replace `lib/one-shot.js` with another implementation of `run(task, { signal, onProgress })`, described in [`lib/runner.js`](lib/runner.js).

## Using it

Open **Plugins → Qoder**, read the notice and choose **Agree and sign in**. Your browser opens Qoder's sign-in page, where you use your own account. The page then updates by itself; there is no separate switch to turn on.

If browser sign-in cannot start, a Terminal window opens instead (macOS). You can also choose **Use Terminal instead**. On Linux, the page and `/qoder on` then give one command to paste into a terminal. Windows has no terminal sign-in: if the browser cannot be opened, the app offers to copy the sign-in link.

| Page state | What you can do |
| --- | --- |
| Off | Read the notice, agree and sign in |
| Qoder CLI not found | Download and install it, install it yourself, check again |
| Downloading or installing | See the progress, cancel |
| Signing in | Open the browser again, use Terminal instead, cancel |
| Signed in | Turn off and delete the sign-in |
| Sign-in expired | Read the notice, agree and sign in again, turn off and delete the sign-in |

The same actions work as commands in a chat:

| Type | What it does |
| --- | --- |
| `/qoder on` | Shows the notice. Does not sign in yet |
| `/qoder on agree` | Agrees to the notice and turns it on. Finds the Qoder CLI and lets you sign in with your own Qoder account in the browser. It starts working by itself once you have signed in |
| `/qoder` | Shows the status and the next step |
| `/qoder off` | Turns it off. Stops any running call and deletes the Qoder sign-in, logs and leftover temporary folders kept here |

Once it is on, just say "ask Qoder…". The school model does not see `ask_qoder` until sign-in is finished. If the sign-in expires, the tool disappears again; type `/qoder on` and follow the notice to sign in.

### Asking users to update an old CLI

The CLI a user installed may be older than the tested 1.2.7. After sign-in the plugin reads `--version` once in the background (see [`lib/cli-version.js`](lib/cli-version.js)). If it is older, the page, `/qoder` and the "tool that should be off" error ask the user to update. **It does not block anything**:

- "Download the update" puts 1.2.7 in TokenWorks' own folder and uses that copy from then on. The user's own CLI is not changed. The existing sign-in should carry over; this has not been tested with a real account that signed in with an older version.
- When users update their own CLI, the notice goes away by itself. Each file is read once, and again only if it changes.
- Nothing on the user's computer is run before sign-in, and an unreadable version shows no notice.

The plugin settings normally need no change. Set them only to choose a specific CLI or time limit:

```json
{ "cliPath": "/absolute/path/qoderclicn", "timeoutMs": 180000 }
```

**Run `/qoder off` before removing the plugin.** The base does not tell a plugin to clean up its data when it is uninstalled.

The page is in [`lib/client.js`](lib/client.js), written by hand with no build step. Its host calls are listed in [`lib/typert-schemas.js`](lib/typert-schemas.js). They return state, models and usage, never an account or credential. The page and the commands share the same logic.

Qoder CLI does the sign-in itself: the plugin runs `qoderclicn login` in the background, and that command opens the browser and stores the credentials (see [`lib/browser-login.js`](lib/browser-login.js)). The plugin only looks for the sign-in link in the output, to offer "Open browser again". The link stays in memory, is never logged or sent to the page, and only https links to Qoder's own site are accepted.

## Sharing and the notice before sign-in

On 2026-12-27 the project owner chose to keep Qoder's default sharing on: Qoder may use de-identified content to improve its service. The plugin does not set `privacy.usageStatisticsEnabled` and offers no privacy mode switch.

A prominent notice therefore comes before sign-in. It says where the text goes (including third-party model providers), that sharing is on, what never to send, and that Qoder's user agreement applies. The page shows it in every state where the user can sign in. `/qoder on` only shows the notice; `/qoder on agree` signs in. Keep the two texts in [`lib/client.js`](lib/client.js) and [`lib/plugin.js`](lib/plugin.js) in step.

## Qoder models in the model list

Besides `ask_qoder`, the user can turn on Qoder models on the plugin page. They then appear in the model list in a chat and can use TokenWorks' tools.

- All models are off by default. The first time one is turned on, a notice explains that the whole conversation goes to Qoder without asking each time, and the user must agree. Qoder is never the default while the user is signed in to the university, and never a fallback. Without a university sign-in and with no other model, TokenWorks makes the first one turned on the default and says so.
- Each conversation runs one `qoderclicn --acp` with Qoder's own tools, user MCP servers and rules turned off. It connects only to a local MCP server ([`lib/tool-bridge.js`](lib/tool-bridge.js)) on `127.0.0.1` with a random secret.
- Some models skip `mcp_call` and call TokenWorks' tools directly as `mcp__tokenworks__<name>`. That is allowed too: such a call can only reach the local tool bridge, which refuses tools it does not offer, and TokenWorks still confirms and runs the rest. Any other tool stops the reply at once, and the message names it.
- When the model wants a tool, the plugin hands the call to TokenWorks and waits. TokenWorks asks for permission, runs the tool and records it, as with a school model. Email (`mail_*`), WeChat sending (`send_wechat`), local memory (`memory_*`) and the three external side-question tools (`ask_qoder`, `ask_antigravity`, `ask_codex`) are not offered, a rule shared with Antigravity and Codex. Memory tools can open other conversations, which goes beyond what the user agreed to; memories that TokenWorks itself cites in the conversation are still sent with it.
- The system prompt and the tool list go into Qoder's own system prompt (`--system-prompt-file`, written to a permission-restricted temporary file, so nothing is on the command line and other programs cannot see it); the first message carries only the whole conversation, over stdin. Later messages send only what is new. If the history, tools, model, reasoning effort or context size change, it starts again. For compaction the system prompt lists no tools and no local tool bridge is connected, so a summary is not treated as a task to continue with tools and uses less context. An older CLI that does not know `--system-prompt-file` falls back to sending them with the first message.
- Qoder lists the reasoning efforts each model supports, which differ per model and include `none` for no reasoning. The plugin sorts them by depth, shows them in the model list and sets the chosen one through ACP's `session/set_config_option`. An effort Qoder no longer offers is refused before anything is sent.
- The plugin page sets a context size for each model: 200K, 400K or 1M ([Qoder's own sizes](https://docs.qoder.cn/cli/models.md)), 1M unless changed. The plugin passes it as `--context-window` when a conversation starts and reports the same number to TokenWorks, so both compact at the same size. A change applies from the next reply; a reply waiting for a tool finishes first. `Auto` and `Fast` let Qoder pick the model without saying which, so they are not listed.
- The Qoder group in the model list is titled "Alibaba · Qoder CN Teams (donated)". Under it, credits are listed per bucket as on Qoder's own usage page (plan credits, add-on credits, shared package, each as "used / total · left", with the refresh date on the plan line), without progress bars, followed by a "Claim more credits" link; when credits cannot be read only the title shows. The subtitle and link come from base patch P30. The numbers come from the official SDK's `getUsageInfo()`, which sends no message and uses no credits. They are read again when the app starts already signed in, when the model list appears, after each reply and on "Refresh models", and not more than once every 30 seconds.
- The plugin page has three blocks once signed in: status and credits, the model list, and "Turn off and delete sign-in" with one line of explanation. Credits are one "used / total · left" line instead of one line per bucket. The model list has columns for context, credit rate and the switch.
- Stopping cancels only the current turn (`session/cancel`) and keeps the session and whatever was already written. The next message first checks that the turn TokenWorks recorded matches what Qoder kept; if it does, the same session continues and only the new content is sent, and if it does not (rolled back, edited or compacted), it starts again. While Qoder waits for a tool result the turn cannot be cancelled on its own, so the process ends as before. The process also ends when the conversation is closed, the model or Qoder is turned off, or after 5 idle minutes. It waits up to 1 hour for a tool result.
- Qoder writes conversations to its own session records and logs, kept for 30 days with no switch to turn that off. [`lib/traces.js`](lib/traces.js) deletes the records and logs of each run when it ends, for `ask_qoder` too.
- Qoder models whose model-list description includes `Vision` accept images: images the user adds, images handled by other models earlier in the conversation and images returned by tools go to Qoder in their original order. Models without `Vision` stay text-only, and TokenWorks replaces their images with text descriptions. If Qoder cannot fit a compaction request, the error suggests raising the Qoder context size or starting a new conversation. Credits used are shown below the message box; remaining credits are described below. The plugin page and the out-of-credits message also point to the [USTC shared credits page](https://tokenworks.ustc.edu.cn/qoder/).

Before a long conversation switches models, the host asks Qoder to compact the context first. If Qoder has run out of credits or its sign-in expired, switching to another model is blocked at the same step. The error explains this: claim Qoder credits, sign in again, or start a new conversation with another model. This is not a context-window-size error.

## Remaining credits

After sign-in the plugin page shows plan, add-on and organization shared credits and the expiry date. [`lib/quota.js`](lib/quota.js) reads them with [`getUsageInfo()`](https://docs.qoder.cn/cli/sdk/cost-usage) from Qoder's official China SDK, `@qodercn-ai/qodercn-agent-sdk`. It sends no message and uses no credits. Chats still go over ACP.

- It reads when the page opens or the user chooses Refresh, and reuses a result for 30 seconds. If it cannot read them, it says so and shows no old numbers.
- Qoder's overall percentage is not shown: it reads 100% once the plan is used up, even when shared credits remain. `isQuotaExceeded` decides whether everything is used up.
- The SDK's default shared daemon is not used. The base starts one process per read and ends it afterwards.
- The installer carries four unmodified SDK files (about 0.3 MB) checked by hash, without running its install script. Its only external import, `@modelcontextprotocol/sdk`, serves in-process MCP servers, which are not used here, so [`shims/`](shims/) holds a placeholder.

## Tests

```sh
npm test
node test/real-services.mjs <official source at the locked version> <official checkout with dependencies>
```

Both use the simulated CLI in `test/fake-qoder.mjs`, with no network and no credits. The second runs the plugin inside the official base's real services; the school model is simulated too.

## Installing Qoder CLI for the user

When no CLI is found, the page offers **Download and install** and names the source, version, size and user agreement. Nothing starts until the user clicks. [`lib/installer.js`](lib/installer.js) downloads the locked version 1.2.6 from Qoder's official address, checks its size and SHA-256, unpacks it with the system `tar`, runs `--version` once and moves it to `<DSH_HOME>/plugins/tokenworks-qoder-cli/<version>`.

It runs neither the official install script nor `qoderclicn install`, so PATH, `~/.qoder-cn` and `~/.local/bin` stay as they are. A CLI the user installed comes first. Turning Qoder off keeps this program; **Delete Qoder CLI** removes it while signed out. Installed for real on macOS arm64 on 2026-12-27; not yet on Linux or Windows.

## Checked with the real CLI

Checked on 2026-12-27 with CLI 1.2.6 on macOS arm64 and the maintainer's own account:

- A computer with only the Qoder IDE also has `qodercn`, a forwarding script that exits with 127 when there is no CLI. The plugin looks for `qoderclicn` only.
- All flags are accepted; a misspelled one is an error.
- `--tools ""` leaves `ImageUnderstand`, `mcp_call`, `mcp_get` and `mcp_list` on, so each is denied with `--disallowed-tools`. If a later version adds another tool, the isolation check stops the call and this list needs an update.
- An MCP server and a custom rule planted in the separate folder had no effect.
- `login` works without a terminal window: it opens the browser, prints the link and waits.
- When signed out, the CLI exits with 1 and only says "Not logged in" on standard error.
- A question through the plugin's own code got its full answer in about 2 seconds.
- Signing in added no Qoder entry to the system keychain. Deleting the separate folder left nothing behind; the normal `~/.qoder-cn` sign-in is still there and the plugin changed no file in it.
- Reasoning effort (same day, read-only probe, no message sent and no credits used): the account returns 15 models. `session/new` lists the config options `mode` and `model`, plus `reasoning_effort` when the current model has levels; `Auto` has none. Switching through the models showed each one's levels, for example xhigh, high, low, none for Qwen4-Max, xhigh, high, max, low, medium, none for Step-5, and high, low, max for GLM-5.4. The order is not fixed, so the plugin sorts by depth; `none` means no reasoning. Setting the level to `none` with `session/set_config_option` read back the same.
- Context size (same day, about 120 credits): about 300K tokens of records, then about 30K more, then a question about 3 records in the first batch (token counts are estimates). Qwen3.8-Flash got 0 of 3 without `--context-window` or at 200K, saying the early conversation had been compacted, and 3 of 3 at 400K and 1M. All 14 listed models start and answer at 400K and 1M, but long conversations were not tried on each. ACP does not report the actual window.
- `total_credits` accumulates over a session: the same short message three times returned 0.0115, 0.0167 and 0.0220. The plugin records only what each reply adds.

Checked again on 2026-12-30 (CLI 1.2.6 and the bundled 1.2.7, macOS arm64, about 0.05 credits):

- `--system-prompt-file` is not in `--help`, but both versions accept it and honour it: a fixed answer written in the system prompt was given as told. An older CLI reports `unknown option` and exits at once, and the plugin then falls back to sending them with the first message.
- After `session/cancel` the same `sessionId` accepts another `session/prompt`; when a reply is cancelled mid-output, what it had already written stays in the session (asked to repeat the random string on its last line, the model answered correctly).

Still unchecked: the exit code of a successful `login` (the plugin uses it to tell that sign-in is finished), and the real error codes for an expired sign-in, no network and no credits. `/qoder off` removes the local sign-in only; it does not sign out on Qoder's server.

## Windows

- Needs Windows x64; the Qoder CLI does not support arm64. Only the `qoderclicn.exe` from the install script counts: PATH first, then `%USERPROFILE%\.qoder-cn\bin\qoderclicn`. If there is no file without a version number, the newest `qoderclicn-<version>.exe` is used. The `.cmd` from npm drops empty arguments, which would leave Qoder's tools on, so it is not used.
- The desktop app opens the sign-in page. The CLI gets `BROWSER=www-browser`, as described in the [official docs](https://docs.qoder.cn/cli/authentication), and only prints the link. The official base keeps everything the CLI starts in one process group, so a browser opened by the CLI could be closed with it when sign-in ends.
- Temporary folders go in the current user's `%TEMP%`.
- Not yet tested on real Windows with the real CLI. The install folder comes from community reports; the official docs do not name it. If acceptance fails, remove `win32` from `SUPPORTED` in [`lib/plugin.js`](lib/plugin.js), and the tool, page and command all disappear.
