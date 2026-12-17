# WeChat session access

[中文](WECHAT.md)

Since 0.2.5, TokenWorks bundles an integration maintained from [pan17/dsh-wechat](https://github.com/pan17/dsh-wechat), using the official WeChat iLink interface. Keep the computer running with access to WeChat services. No public IP or inbound port is required. WeChat and the desktop share the local session history.

## Connect and bind

1. Open WeChat in Settings, click Scan to sign in, scan the QR code and confirm in WeChat. Since 0.2.101 the app no longer shows a QR code at startup when signed out; a previously connected account reconnects automatically after restart.
2. **Send the bot any message in WeChat first** so the app can identify the recipient; after scanning alone, the desktop app cannot push to WeChat.
3. Enter `/wechat` in the desktop session you want to use.

The expanded notice shows the workspace and session title, working directory and a short guide, including in an empty session. Rebinding reports the switch and does not stop the previous task. Switching desktop windows does not change the WeChat binding. Ordinary WeChat messages go to one bound session. Without a connection or recipient, the command provides connection instructions without changing the binding.

Work steps default to Concise: only the final text reply of each turn is sent, thinking and intermediate progress are filtered, and a failed or aborted turn sends no partial reply. Approvals, questions and errors can still be delivered. `/steps standard` pushes the merged process instead; `/steps minimal` sends one conclusion after the whole task has been quiet for 45 seconds (at most 10 minutes), and `/flush` (`/f`) delivers it now. The same setting is under Settings → WeChat → Message delivery. Since 0.2.205 the former Silent and Final-only switches are these three modes, and your previous setting carries over. Long replies may be split. Send `/next` when platform limits cause messages to be buffered. A saved binding does not guarantee immediate delivery; use `/s status` to check it.

## Commands

| Command | Action |
| --- | --- |
| Ordinary message | Continue the bound session |
| `/s status` | Show the current session |
| `/s list` → `/s switch 2` | List sessions and switch to the second |
| `/s list current` | List sessions in the current working directory |
| `/s new` (or `/new`) | Reuse an empty session or create one |
| `/ws list`, `/ws switch 1` | List and switch workspaces |
| `/stop` | Stop the current session task |
| `/notify on`, `/notify off` | Enable/disable approvals and questions from other sessions |
| `/notify tasks on`, `/notify tasks off` | Enable/disable completion and error alerts from other sessions |
| `/next` | Continue buffered delivery |
| `/status`, `/status full` | Workspace, session, model and switches; by default only the session mode and background jobs, `full` shows everything |
| `/skill`, `/skill 2` | Skills available in this session, or the second skill's details |
| `/preset switch <name>` | Switch this session's Preset (before its first message); `/preset default` sets the default for new sessions |
| `/raw on`, `/raw once`, `/raw off` | Pass commands and text to the AI unchanged; `once` applies to the next message only |
| `/help` | Full help |

Both cross-session notification switches default to off and can also be changed in WeChat settings. Enabling them adds alerts; it does not broadcast ordinary messages to every session.

## Data and boundaries

Credentials, synchronization state and bindings reside under `state/wechat` in the app data directory. Development and stable apps use separate directories. Tokens are local files with Unix permissions 0600; system keychain integration is not implemented. This is a single-user integration, not a multi-user isolation service. WeChat actions can access local files and tools under the session permission policy.

Real QR login, desktop/WeChat interaction, approvals, restart recovery and complete Windows acceptance remain tracked in the [backlog](BACKLOG.md) (Chinese). Bundling does not establish acceptance of every scenario.
