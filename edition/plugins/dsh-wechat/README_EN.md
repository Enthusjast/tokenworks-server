# WeChat session access

[简体中文](README.md)

Control a local DSH session through the official WeChat iLink interface. Desktop and WeChat share session history. Forked from [pan17/dsh-wechat](https://github.com/pan17/dsh-wechat); see [NOTICE.md](NOTICE.md) and LICENSE. Keep the computer running with outbound access to WeChat; no public IP or inbound port is required.

## Getting started

The TokenWorks official desktop edition bundles this plugin; no separate plugin installation or EduWork checkout is needed. Settings live under `wechat` in the active application data directory. New WeChat sessions use its `workspace` subdirectory, separate from login credentials. Boolean switches and status detail save immediately; use Save configuration for text and numeric fields. Empty numeric fields restore their saved values, and failures remain visible without discarding drafts. Settings controls and command help descriptions follow the application's Chinese or English language, including search and expandable examples. Command spellings and copyable examples stay unchanged; `/help` inside WeChat remains Chinese. The maintainer confirmed WeChat testing; see the TokenWorks build and verification record for its scope.

1. Open Settings → WeChat, scan the QR code and confirm in WeChat.
2. Send the bot a message in WeChat to establish the recipient.
3. In the desired desktop session, enter `/wechat`.

The command binds the invoking session ID. If another session was active, its replacement is clearly reported along with the current title, full ID, working directory and a short WeChat manual. Results appear in an expanded notice card, including in empty sessions. Switching does not stop the previous task. Changing desktop focus does not change WeChat routing. Missing login or recipient produces instructions without changing the binding.

## WeChat commands

| Command | Action |
| --- | --- |
| Plain message | Continue the bound session |
| `/s status` | Inspect the current session |
| `/s list`, then `/s switch 2` | List recent sessions and select row 2 |
| `/s list current` | List sessions in the current directory |
| `/s new` (or `/new`) | Reuse a blank session or create one |
| `/ws list`, `/ws switch 1` | List and switch workspaces |
| `/stop` | Interrupt the current task |
| `/steps [minimal\|concise\|standard]` | Work steps: minimal sends one conclusion for the whole task, concise sends the final reply of each turn (default), standard also pushes reasoning and tool calls as one merged "process" message |
| `/flush` (`/f`) | Deliver what minimal mode is holding now |
| `/notify on` | Receive other sessions' decisions; reply using `P1=...` |
| `/notify tasks on` | Receive background completion/error notices; settings can include the full reply |
| `/history`, `/history list 10`, `/history show 3` | Review the bound session by turn (prompt and final reply); `/history list all` lists every turn |
| `/fork list`, `/fork switch 3` | Fork a new session from the end of turn 3 and move WeChat to it; `/fork show 3` shows that turn in full |
| `/next` | Flush messages cached due to WeChat limits |
| `/status`, `/status full` | Workspace, session, model and switches; by default only the session mode and background jobs, `full` shows everything |
| `/skill`, `/skill 2` | List this session's skills or show one skill's details |
| `/preset switch <name>` | Switch this session's Preset (before its first message); `/preset default` sets the default for new sessions |
| `/raw on\|off\|once` | Pass commands and text to the agent unchanged; mistyped commands are no longer forwarded |
| `/help` | Full command help |

Both cross-session notification switches default to off. Ordinary messages target one session. This is a single-user bridge, not a multi-user isolation service. WeChat quotas and interaction context can defer delivery; verify saved routing with `/s status`.

Concise is the default: each turn sends only its last visible reply, without reasoning blocks or intermediate progress, and a failed or aborted turn sends no partial reply. `/steps standard` pushes the merged process instead. In minimal mode, one conclusion is sent after the task has been quiet for 45 seconds (at most 10 minutes), however many rounds auto-continue; `/f` is an alias of `/flush`, **not** of `/steps`. Leaving minimal mode delivers pending output first. Since 0.2.205 the former `/silent` and `/final` commands are replaced by `/steps`, and the previous setting carries over. Approvals, questions and errors are always delivered immediately. Long replies may be split to fit WeChat limits.

## Storage and development

Desktop builds store credentials, synchronization state and bindings under the app data directory's `state/wechat`, separate from upstream `~/.dsh-wechat`. Tokens remain local files with Unix mode 0600, not OS-keychain encrypted. Standalone users can set `storageDir`.

The `/wechat/*` routes behind the settings page pass the DSH connection fence (Host/Origin and login cookie) first, and changes accept only JSON POST requests, so other local programs or web pages cannot call them. Only the WeChat account that scanned the login QR can drive sessions; messages from other accounts are ignored.

Use the repository build and `tools/Check-Campus.ps1`. Outputs are in `lib/`; test changed UI behavior in the development app.

Known WeChat limit: voice messages sent by the bot are dropped by the WeChat client, so audio is always sent as a file; incoming voice is transcribed by WeChat.
