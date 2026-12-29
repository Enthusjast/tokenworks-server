/**
 * WeChat slash-command parsers.
 *
 * Ported and trimmed from wechat-opencode (MIT) —
 * https://github.com/pan17/wechat-opencode (src/adapter/workspace-cmd.ts).
 * Only the commands the DSH bridge handles itself are kept: DSH owns
 * workspace/session/agent/model management in its GUI, so those commands
 * are intentionally absent here.
 *
 * This module also owns the two `/help` renderers (`formatHelp` and
 * `helpTopicBlock`). Their wording is NOT written here — it comes from
 * `src/help-catalog.ts`, the same catalog the settings page renders, so the
 * WeChat reply and the GUI panel can never disagree.
 */
import type { StatusMode, WorkStepsMode } from "../config.js";
export type HelpCommand = {
    kind: "help";
};
export type StatusCommand = {
    kind: "status";
    mode?: StatusMode;
};
/** 工作步骤展示: bare `/steps` is status; otherwise one of the three modes. */
export type WorkStepsCommand = {
    kind: "steps";
    mode: WorkStepsMode | "status";
};
export type MergeCommand = {
    kind: "merge";
    mode: "on" | "off" | "status";
};
/**
 * `/media` — 图片/文件与文字合并发送 + 附件交付措辞.
 *
 * One command, two independent switches (whether to hold a caption-less
 * attachment for the sentence typed next, and how the saved file is spelled in
 * the prompt), because a user asks for them together ("send the picture AND the
 * question") and splitting them across two commands would make neither
 * discoverable.
 *
 * `at|path` changes the SPELLING only: `adapter/inbound.ts` hands over a pointer
 * in both cases and never inlines the file's content.
 */
export type MediaCommand = {
    kind: "media";
    target: "merge";
    mode: "on" | "off";
} | {
    kind: "media";
    target: "ref";
    style: "at" | "path";
} | {
    kind: "media";
    target: "status";
};
export type SurfaceCommand = {
    kind: "surface";
    mode: "on" | "off" | "status";
};
/**
 * `/raw` — 强制透传开关.
 *
 * While this is on, EVERY inbound text goes to the agent verbatim: native
 * dispatch, every local parser, the mistyped-command usage reply, the
 * unknown-command hint and the `LOCAL_COMMAND_NAMES` shadowing all stand down.
 * The one exception is the command that turns it back off, because otherwise
 * the only way out would be restarting the plugin.
 *
 * `once` is the one-shot form: the NEXT message is passed through and the
 * switch turns itself off. That covers "paste this one `/xxx` to the model"
 * without leaving a mode on by accident — which matters because while it is on
 * the bridge stops answering commands, and a user who forgot would think the
 * bot broke.
 */
export type RawCommand = {
    kind: "raw";
    mode: "on" | "off" | "status" | "once";
};
export type StopCommand = {
    kind: "stop";
};
export type RejectQuestionCommand = {
    kind: "reject-question";
};
export type RejectPermissionCommand = {
    kind: "reject-permission";
};
export type NotifyCommand = {
    kind: "status";
} | {
    kind: "on";
} | {
    kind: "off";
} | {
    kind: "tasks-on";
} | {
    kind: "tasks-off";
};
export type SlashCommand = HelpCommand | StatusCommand | WorkStepsCommand | MergeCommand | MediaCommand | StopCommand | RejectQuestionCommand | RejectPermissionCommand;
/**
 * Parse `/help` (aliases `/h`, `/?`), optionally with a command name.
 *
 *   /help                 → `true`   (the listing)
 *   /help s               → `{ topic: "s" }`  (that command's examples)
 *   /help session         → `{ topic: "session" }`
 *   /help fuck            → `{ unknown: "fuck" }` (listing + "没有这条命令")
 *   /help me write a test → `{ unknown: "me write a test" }` (same)
 *
 * Everything after `/help` is a COMMAND NAME, so a line that does not resolve
 * to a documented command is still a help request: it gets "没有 /xxx 这条命令"
 * plus the listing, never a forwarded sentence. Forwarding it would answer a
 * help request with "未知命令 /help", which is the one reply guaranteed to be
 * wrong — the user is asking for help. This matches `man`, which answers an
 * unknown page with an error and its own usage instead of ignoring the word.
 *
 * The only non-help shape left is `/help` followed by NOTHING but whitespace,
 * which is the plain listing.
 */
export declare function parseHelpCommand(text: string): boolean | {
    topic: string;
} | {
    unknown: string;
};
/**
 * Parse `/status` — bare for a report, `brief` / `full` to switch how much of
 * the trailing 「会话级状态」 section is printed.
 *
 * The switch is spelled exactly like every other local toggle (`/merge off`):
 * a lowercase English word, no Chinese aliases. `/status now`
 * stays unparsed on purpose — it is not a mode, and answering it with the
 * usage line is better than silently treating it as a report request.
 */
export declare function parseStatusCommand(text: string): StatusCommand | null;
/**
 * Parse `/steps` — view or switch 工作步骤展示.
 *
 * Bare command defaults to status. Chinese and English mode names are both
 * accepted so a user who reads either the settings page or the docs can type
 * what they remember.
 */
export declare function parseWorkStepsCommand(text: string): WorkStepsCommand | null;
/**
 * Parse `/merge` (alias `/mg`) — query or toggle the inbound merge window
 * (打字合并). Bare command defaults to status.
 *
 * The alias must not collide with an existing name: `/m` is NOT used (it
 * would be the shortest but is not obviously "merge"), and `/mg` is free —
 * `tests/merge-window.test.ts` asserts the whole alias table for collisions.
 */
export declare function parseMergeCommand(text: string): MergeCommand | null;
/**
 * Parse `/media` (alias `/md`) — 图片/文件与文字合并发送, plus how a saved
 * attachment is spelled in the prompt:
 *
 *   /media                    → status (both switches + the current wording)
 *   /media on|off             → hold a caption-less image/file/video and send
 *                               it together with the text typed next
 *   /media at|path            → `@路径` reference (default) vs. the plain-path
 *                               "文件已保存到: 路径" wording — SPELLING only,
 *                               neither inlines the file's content
 *
 * `/md` is safe: `/m`, `/mo` and `/me` are already taken or ambiguous, while
 * `/md` collides with nothing in `LOCAL_COMMAND_NAMES` (asserted by the alias
 * guard in tests/media-merge.test.ts).
 */
export declare function parseMediaCommand(text: string): MediaCommand | null;
/**
 * Parse `/surface` (alias `/wxprompt`) — query or toggle the WeChat
 * surface-prompt injection. Bare command defaults to status. The prompt
 * text itself is edited from the settings page, not this command.
 */
export declare function parseSurfaceCommand(text: string): SurfaceCommand | null;
/**
 * Parse `/raw` (alias `/passthru`) — 强制透传开关.
 *
 *   /raw             → status
 *   /raw on | off    → toggle
 *   /raw once        → pass through the NEXT message, then turn itself off
 *
 * The name has to be recognized even while the switch is ON — otherwise the
 * switch would be a one-way door — so `parseRawCommand` is the one parser the
 * passthrough bypass deliberately consults (see `isPassthroughCommand`).
 *
 * `/passthru` is the documentation-friendly synonym: "raw" alone reads like a
 * rendering mode, while "passthru" says what it does to the command layer.
 */
export declare function parseRawCommand(text: string): RawCommand | null;
/**
 * True when `text` is the `/raw` command ITSELF, in any of its forms.
 *
 * The passthrough gate uses this to let the escape hatch through: with `/raw
 * on` active, every other line bypasses the bridge, but the line that says
 * `/raw off` must still be read as a command — otherwise turning it off would
 * require editing state.json.
 *
 * Deliberately narrower than `parseRawCommand` returning anything: a BARE
 * `/raw` (status query) also counts, because a user checking "is it on?" while
 * it is on should get an answer, not a forwarded `/raw`.
 */
export declare function isRawCommandText(text: string): boolean;
/** Parse `/stop`. */
export declare function parseStopCommand(text: string): StopCommand | null;
/**
 * Parse `/notify` (aliases `/watch`, `/notice`) — cross-session decision
 * push, plus an independent task-event toggle:
 *   /notify                → status
 *   /notify status         → status
 *   /notify on|off         → decision-card gate
 *   /notify tasks on|off   → background turn/end + error notices
 */
export declare function parseNotifyCommand(text: string): NotifyCommand | null;
/**
 * Parse `/next` — the explicit continuation for outbound messages cached by
 * the WeChat per-window send limit (the limit notices tell the user to send
 * this). Any ordinary user message also auto-flushes the cache, but `/next`
 * is recognized so it is not mistaken for an unknown command and forwarded.
 */
export declare function parseNextCommand(text: string): boolean;
/**
 * Parse `/flush` (alias `/f`) — deliver whatever 极简模式 is currently
 * holding, without waiting for the quiescence timer. This is the
 * escape hatch for "I can see it is done, tell me now".
 */
export declare function parseFlushCommand(text: string): boolean;
/** Parse `/reject-question` (alias `/rq`). */
export declare function parseRejectQuestionCommand(text: string): RejectQuestionCommand | null;
/**
 * Parse a `P{n}=…` / `P{n}:…` / `P{n}-…` prefix that addresses one pending
 * card by its WeChat number. Used so a lone cross-session card cannot
 * swallow a bare reply meant for the current session, and so `P1=/rq`
 * closes that card instead of being forwarded as chat.
 */
export declare function parsePnCardReply(text: string): {
    index: number;
    rest: string;
} | null;
/** Every `P{n}=` / `P{n}-` segment in the line, in order. */
export declare function parseAllPnCardReplies(text: string): Array<{
    index: number;
    rest: string;
}>;
/** Parse `/reject-permission` (alias `/rp`). */
export declare function parseRejectPermissionCommand(text: string): RejectPermissionCommand | null;
/**
 * Detect an unknown leading-slash command for the hint reply.
 *
 * Returns null for a name this plugin owns. "/help fuck" answering "未知命令
 * /help" is the one reply guaranteed to be wrong — the user is literally
 * asking for help — and the same holds for a documented command with a bad
 * argument (`/model foo`), where `commandUsageHint` answers instead.
 */
export declare function detectUnknownSlashCommand(text: string): string | null;
/**
 * True when `text` names a command this bridge owns but is not a valid line
 * for it — `/s lsit`, `/workspacelist`, `/model foo`.
 *
 * Used by {@link isBypassSlashCommand}: a mistyped command is still the user
 * typing a command, so a pending question/approval card must not swallow it as
 * a free-text answer. The reply is the usage line, sent by `handleMessage`.
 */
export declare function isMistypedLocalCommand(text: string): boolean;
/**
 * The reply for a command line the bridge owns but could not execute.
 *
 * `/model foo` is not an unknown command — `/model` is printed in the `/help`
 * listing, so answering "未知命令 /model" contradicts what the user just read.
 * The command exists; the argument does not, so the reply quotes the line, the
 * grammar, two copyable examples, and the `/help <命令>` pointer.
 *
 * The caller must NOT forward the line afterwards: a mistyped command sent to
 * the agent costs a whole turn of prose the user has to talk their way out of,
 * which is exactly the polluted context this reply exists to prevent.
 */
export declare function commandUsageHint(text: string): string | null;
/**
 * Parse just the lowercase command name out of a leading-slash line.
 *
 * Mirrors the wire contract of `@deepseek-ai/dsh-commands.parseCommand`:
 * a slash at byte zero, a lowercase name containing letters, digits, `_`,
 * or `-`, followed by either end-of-input or whitespace. Anything that
 * survives the name is the handler's `rawInput` (separator whitespace
 * included — handlers own their own grammar).
 *
 * Returns `null` for: empty input, missing leading slash, name starting
 * with a digit, uppercase letters, or any other shape the registry
 * itself would reject. Callers use the result to look up a definition
 * with `ctx.commands.find(agent, name)` before deciding whether to
 * dispatch natively or fall through to forwarding.
 *
 * @param text The raw inbound WeChat text (untrimmed — leading whitespace
 *   is rejected so an accidental " /plan off" never matches).
 * @returns The lowercase command name, or `null` if the line is not a
 *   recognized native-command shape.
 */
export declare function parseCommandName(text: string): string | null;
/**
 * Rows shown by a numbered list command (`/s list`, `/workspace list`)
 * when the caller does not ask for more. `all` (or an explicit larger
 * number) lifts the window; the default is deliberately small because
 * WeChat splits a long reply into 4000-char messages and only 10 of
 * those fit in one gateway window.
 */
export declare const LIST_DEFAULT = 20;
export type WorkspaceCommand = {
    kind: "list";
    limit?: number;
    all?: boolean;
} | {
    kind: "status";
} | {
    kind: "switch";
    target: string;
} | {
    kind: "add";
    path: string;
};
export type SessionCommand = {
    kind: "list";
    scope?: "current";
    limit?: number;
    all?: boolean;
} | {
    kind: "switch";
    index: number;
    scope?: "current";
} | {
    kind: "new";
} | {
    kind: "status";
} | {
    kind: "pin";
    index?: number;
} | {
    kind: "unpin";
    index?: number;
};
export type PresetCommand = {
    kind: "list";
}
/** Switch the preset of the bound session (allowed only before its first turn). */
 | {
    kind: "switch";
    target: string;
}
/** Read or write the deployment default preset (new sessions from now on). */
 | {
    kind: "default";
    target?: string;
} | {
    kind: "status";
};
export type ModelCommand = {
    kind: "list";
    provider?: string;
} | {
    kind: "switch";
    target: string;
} | {
    kind: "status";
};
export type PermCommand = {
    kind: "status";
} | {
    kind: "list";
} | {
    kind: "switch";
    target: string;
} | {
    kind: "default";
    target?: string;
};
export type ReasoningCommand = {
    kind: "status";
} | {
    kind: "list";
} | {
    kind: "switch";
    target: string;
} | {
    kind: "clear";
};
/**
 * `/team` — 智能体团队协作（Agent Teams）开关.
 *
 * DSH retired the native `/team on` / `/team off` commands in 0.2.1-rc.3 in
 * favour of `ctx.agentTeams.setEnabled(rootAgent, enabled)` (the model menu
 * switch). Bare `/team` reports status like `/merge` and `/surface`.
 */
export type TeamCommand = {
    kind: "team";
    mode: "on" | "off" | "toggle" | "status";
};
/** Busy-time delivery behavior switch (`/enter`), shared with the DSH setting. */
export type EnterCommand = {
    kind: "status";
} | {
    kind: "switch";
    target: "queue" | "steer";
};
/**
 * Parse `/workspace` (alias `/ws`):
 *   (bare) | list [all|<数量>] | status | switch <path|n> | add <path>
 *
 * Bare `/ws` reports status, the same shape every other management command
 * uses (`/reasoning`, `/enter`, `/notify`, `/surface`). It used to parse to
 * `null`, which made the bridge answer "未知命令 /workspace" for a command the
 * `/help` listing documents two lines above — the most confusing possible
 * reply, because the user just read the name there.
 */
export declare function parseWorkspaceCommand(text: string): WorkspaceCommand | null;
/**
 * Parse `/session` (alias `/s`):
 *   list [current] [all|<数量>] | switch [current] <n> | new | status
 *   | pin [编号] | unpin [编号]
 *
 * `/new` is accepted as a bare shorthand for `new` (see the body): it is the
 * name users type when they want a fresh conversation, so it must never be
 * forwarded to the agent as prose.
 *
 * `switch current <n>` selects the same current-working-directory scope as
 * `list current`; the explicit scope keeps the command deterministic instead
 * of relying on a hidden "last list" state. The window tokens may appear on
 * either side of `current` (`list current 50` / `list 50 current`).
 *
 * `pin` / `unpin` carry an optional row number from the latest `/s list`
 * (same numbering `switch` uses). Without one they act on the user's
 * currently bound session, so a bare `/s pin` needs no list first.
 */
export declare function parseSessionCommand(text: string): SessionCommand | null;
/**
 * Parse `/preset` (alias `/p`; legacy aliases `/agent`, `/a` still parse):
 *   list | switch <名称|编号> | default [名称|编号] | status
 *
 * Two different facts, two different subcommands:
 *
 *   - `switch` is SESSION-scoped: it changes the preset the bound session runs,
 *     through the host's own `agentPresets.select`. DSH only allows that before
 *     the session's first turn, which is why a started session is refused
 *     rather than silently switched for "later".
 *   - `default` is DEPLOYMENT-scoped: it writes the DSH settings document
 *     (`agent-preset-registry.selectedDefault`, legacy `agent-presets.default`)
 *     — the same default the GUI settings page edits, so both sides stay in
 *     sync and every NEW session picks it up.
 */
export declare function parsePresetCommand(text: string): PresetCommand | null;
/**
 * Parse `/model`:
 *   list [provider] | switch <provider/model> | status
 *
 * `switch` keeps the rest of the line intact — OpenRouter-style model ids
 * contain `/` (`inclusionai/ling-3.0-flash-fin:free`), so the provider
 * split happens later against the known provider list. A missing target
 * still parses so the handler can print usage instead of forwarding.
 */
export declare function parseModelCommand(text: string): ModelCommand | null;
/**
 * Split `provider/model` after a known provider id or name. Model ids may
 * themselves contain `/`, so this is not `split("/")[0]`.
 *
 * Longest matching prefix wins (`foo-bar/x` beats `foo` if both exist).
 * Returns null when no known provider owns the first segment.
 */
export declare function splitProviderModelTarget(target: string, providers: ReadonlyArray<{
    id: string;
    name?: string;
}>): {
    provider: string;
    model: string;
} | null;
/**
 * Parse `/perm` (alias `/permission`):
 *   status | list | switch <名称|编号> | default [名称|编号]
 *
 * Session-level switches (`switch`) go through the native permissionPresets
 * service and take effect on the current session immediately; `default`
 * writes the DSH settings document (`permission` namespace) — the same
 * default the GUI settings page's Permission row edits, so both sides stay
 * in sync and new sessions pick it up natively.
 */
export declare function parsePermCommand(text: string): PermCommand | null;
/**
 * Parse `/reasoning`:
 *   (bare) | list | default | switch <等级>
 *
 * The reasoning effort rides the same selection as the model: `/reasoning`
 * with no argument reports the current/default effort and the current
 * model's supported levels; `default` clears it (provider/model default);
 * `switch <等级>` switches the effort (by id or display name), applying to
 * the current session immediately and persisting as the new default.
 * The explicit `switch` keyword matches the other management commands
 * (`/workspace`, `/session`, `/preset`, `/model`, `/perm`).
 */
export declare function parseReasoningCommand(text: string): ReasoningCommand | null;
/**
 * Parse `/team`:
 *   (bare) | status | on | off | toggle
 *
 * Same lowercase-English switch spelling as `/merge` and `/surface`. Anything
 * else returns `null` so the mistyped-command rule answers with usage instead
 * of forwarding a broken switch attempt to the agent.
 */
export declare function parseTeamCommand(text: string): TeamCommand | null;
/**
 * Parse `/enter` (alias `/busy`) — busy-time delivery behavior, shared with
 * the DSH General Settings 「繁忙时 Enter 键行为」 preference
 * (`ui-conversation.busyEnter`):
 *   /enter              → status
 *   /enter status       → status
 *   /enter queue|q|排队 → switch to queue (running messages wait for a new turn)
 *   /enter steer|s|插话 → switch to steer (splice into the running turn)
 *
 * Returns null for unknown subcommands so the text falls through to the
 * unknown-command hint + agent forwarding.
 */
export declare function parseEnterCommand(text: string): EnterCommand | null;
/**
 * Rows `/history` prints when the caller does not ask for more.
 *
 * Smaller than {@link LIST_DEFAULT} on purpose: `/history` answers "what did we
 * just say", and five turns is roughly one screen of WeChat. The window can be
 * lifted with `list <数量>` / `list all`, exactly like `/fork list`.
 */
export declare const HISTORY_DEFAULT = 5;
/**
 * `/history`（回看）— 按轮次回看当前会话，与 `/fork` 同一套折叠。
 *
 *   /history                   → 同 `/history list`
 *   /history list [all|数量]   → 每轮一行（默认最近 5 轮），末轮全文
 *   /history show <编号>       → 第 N 轮的完整提问与完整回复
 *
 * 每轮只保留「该轮第一条人类提示词 + 该轮最终回复」：过程中间的助手消息
 * （工具调用前后的碎句）不再出现——那不是这一轮说了什么，而是它怎么说的。
 * 折叠来自 `ops.readSessionTurns()`，与 `/fork` 逐字同源，所以两个命令对同一份
 * 日志给出的编号永远一致，`show N` 看到的是同一轮。
 *
 * `list` 的窗口语法与 `/fork list`、`/s list` 完全一致（同一个
 * {@link parseListLimit}）：`all` 现在是「全部轮次」，不再是旧版的「含系统
 * 消息」——注入类消息（压缩检查点 / 插件上下文 / goal 续跑）本来就不该出现在
 * 「你说过什么」的列表里。
 */
export type HistoryCommand = {
    kind: "list";
    limit?: number;
    all?: boolean;
} | {
    kind: "show";
    index: number;
};
/**
 * `/at` (引用) — the WeChat stand-in for the GUI composer's `@` completion.
 *
 * WeChat has no composer attachment surface, so a reference cannot be
 * inserted at a caret. Instead `/at` STAGES a reference and the next message
 * delivered to the agent carries it: the model then sees the same tokens the
 * GUI would have produced (`@[标题](dsh-session:…)` for a session, `@path` /
 * `@"path with spaces"` for a file).
 *
 *   /at                      → list what is staged
 *   /at s <编号|关键词>       → stage another session (by /s list row or a substring)
 *   /at f <路径>              → stage a file or directory
 *   /at rm <编号>             → drop one staged reference
 *   /at clear                → drop every staged reference
 *
 * `target` is the raw rest-of-line: a path may contain spaces, and the caller
 * strips one pair of surrounding quotes (the `@"…"` spelling the GUI shows).
 */
export type AtCommand = {
    kind: "list";
} | {
    kind: "clear";
} | {
    kind: "remove";
    index: number;
} | {
    kind: "session";
    target: string;
} | {
    kind: "file";
    target: string;
};
export declare function parseAtCommand(text: string): AtCommand | null;
/**
 * True if text looks like an `/at` attempt (including an invalid argument),
 * used to decide whether to show usage instead of forwarding to the agent.
 */
export declare function isAtCommandAttempt(text: string): boolean;
/**
 * Parse `/history [list [all|数量] | show <编号>]`.
 *
 * Mirrors {@link parseForkCommand} minus `switch`: the same window grammar
 * (`parseListLimit`), the same "exactly one positive integer" rule for `show`,
 * and the same refusal to guess at anything else.
 *
 * The old spellings are deliberately gone: `/history 10` (bare count) and
 * `/history all` (system messages) both fail closed here, and the usage reply
 * teaches `list 10` / `list all` instead of quietly meaning something a `/fork`
 * user would not expect.
 */
export declare function parseHistoryCommand(text: string): HistoryCommand | null;
/**
 * `/fork`（分叉）— 以当前会话的某一轮为切点开一个新会话。
 *
 *   /fork                      → 同 `/fork list`
 *   /fork list [all|<数量>]    → 轮次列表（默认 20 行，并显示「共 N 轮」「显示 20/37」）
 *   /fork show <编号>          → 第 N 轮的完整提问与完整回复
 *   /fork switch <编号>        → 从第 N 轮末尾分叉，并把微信绑定切到新会话
 *
 * `list` 的窗口语法与 `/s list`、`/workspace list` 完全一致（同一个
 * {@link parseListLimit}），所以 `all` / 数字 / `all 5` 的行为逐字相同。详情因此
 * 单独占 `show` 一个子命令：`list 5` 永远是「看 5 行」，不会和「看第 5 轮」混淆。
 *
 * 编号是**全表行号**（1…N），与 `/s list` 一致：窗口只影响显示，不影响解析，
 * 所以只显示 20 行时 `/fork show 25` 照样能到第 25 轮（同 `/s switch 25`）。
 */
export type ForkCommand = {
    kind: "list";
    limit?: number;
    all?: boolean;
} | {
    kind: "show";
    index: number;
} | {
    kind: "switch";
    index: number;
};
export declare function parseForkCommand(text: string): ForkCommand | null;
/**
 * True if text looks like a `/fork` attempt (including an invalid argument).
 *
 * Same contract as {@link isAtCommandAttempt}: a mistyped line gets its usage
 * reply instead of being forwarded to the agent as prose.
 */
export declare function isForkCommandAttempt(text: string): boolean;
/**
 * The turn fields the WeChat renderers read.
 *
 * Structural subset of `SessionTurn` (`src/dsh/ops.ts`) so this module keeps
 * its single dependency (the help catalog) and stays trivially unit-testable.
 * Shared by `/fork` and `/history`: both print the SAME fold, so a type named
 * after either command would misdescribe the other.
 */
export interface TurnView {
    prompt: string;
    reply: string;
    /** `turn/end` seq; absent means the turn is still running. */
    endSeq?: number;
    /** When the human spoke (`user/message` event time). */
    promptTime?: number;
    /** When the turn closed (`turn/end` event time); absent while it runs. */
    replyTime?: number;
}
/**
 * `/fork list` — one line per turn, newest window by default.
 *
 * The window is a TAIL window (the latest turns are the interesting ones),
 * but the printed numbers stay absolute (1…N) so a row the user reads here
 * addresses the same turn in `/fork show` / `/fork switch`, and so a row
 * outside the window keeps its number.
 */
export declare function renderForkList(turns: readonly TurnView[], window?: {
    limit?: number;
    all?: boolean;
}): string;
/**
 * One turn in full, for `/fork show` and `/history show`.
 *
 * Deliberately NOT truncated: the whole point of naming a turn is to read it.
 * Oversized bodies are handled downstream by `splitText` (per-message chunking)
 * and the `/next` queue.
 *
 * `emoji` is the ONLY difference between the two commands' detail views
 * (`🔀` fork, `📜` history): the body has to stay identical, because it is the
 * same turn either way, and the footer's fork hint is true from both.
 */
export declare function renderTurnDetail(turn: TurnView, index: number, emoji?: string): string;
/** `/fork show <编号>` — that turn, in full. */
export declare function renderForkDetail(turn: TurnView, index: number): string;
/** `/history show <编号>` — the same turn `/fork show` prints, read not forked. */
export declare function renderHistoryDetail(turn: TurnView, index: number): string;
/**
 * `/history list` — the same turns `/fork list` shows, read as a transcript.
 *
 * Every row is 「你的提示词 → 该轮最终回复」; the NEWEST turn is printed in full
 * (prompt and reply, untruncated) because it is the answer the reader is most
 * likely to be looking for — "what did it just say" — and it is exactly what
 * the old flat `/history` did with the latest assistant message. The earlier
 * rows are previews only, which is what lets five turns fit in one bubble.
 *
 * The window is a TAIL window that always ends at the newest turn, so
 * `index === total` is always "the last turn" regardless of how many rows are
 * shown. Numbers stay absolute (1…N), the same coordinate `/fork` uses, so
 * `/history show 25` reaches turn 25 while only 5 rows are printed.
 */
export declare function renderHistoryList(turns: readonly TurnView[], window?: {
    limit?: number;
    all?: boolean;
}): string;
/**
 * `/skill`（技能）— 列出当前会话的技能，或看某一个的详细说明。
 *
 *   /skill        → 列出技能（编号 + 一句话说明）
 *   /skill 2      → 第 2 个的详细说明
 *   /skill office → 按名字看某个技能的详细说明
 *
 * **它不执行技能。** 执行技能的方式是直接把 `/技能名` 发出去：宿主
 * `dsh-tool-skill` 会扫描用户消息里的 `/名称` 手势并注入技能正文，与 GUI 里
 * 在输入框打 `/技能名` 完全同一条路。所以 `/skill` 只负责「让你知道有哪些、
 * 分别是什么」，执行交给那条本来就存在的通道。
 *
 * 由此产生的一个边界：技能名如果与 bridge 自己的命令同名（`/help`、`/status`
 * 之类），直接打 `/名字` 会被当成命令而不是手势。这时用 `/raw on` 透传即可
 * ——`/raw` 期间所有拦截全部让开，`/名字` 原样交给 agent，宿主的扫描照常生效。
 * 列表里会提示这一点。
 */
export type SkillCommand = {
    kind: "list";
} | {
    kind: "show";
    target: string;
};
export declare function parseSkillCommand(text: string): SkillCommand | null;
/**
 * True if text looks like an `/skill` attempt (including an invalid argument).
 *
 * Same contract as {@link isAtCommandAttempt}: a mistyped line gets its usage
 * reply instead of being forwarded as prose.
 */
export declare function isSkillCommandAttempt(text: string): boolean;
/**
 * True if `text` is a recognized slash command that should BYPASS any
 * pending question/approval card and execute normally.
 *
 * The bridge pre-empts the next user text after a `question/requested` or
 * `approval/requested` frame, treating it as the card's answer. Without
 * this helper, typing a management command (e.g. `/next`) while a card
 * is shown silently submits the command text as the card's custom-text
 * answer (questions) or rejects it as "unrecognized reply" (approvals),
 * dropping the user's real intent.
 *
 * Card-specific commands (`/rq`, leftover `/rp`) are intentionally
 * excluded so they keep card semantics. `/help` is
 * included: its only effect is "print the help text", which
 * `handleMessage` already handles; the card handlers' two duplicate
 * `parseHelpCommand` branches become dead code once `/help` bypasses.
 *
 * Empty text returns false (the empty-text card hint still fires).
 */
export declare function isBypassSlashCommand(text: string): boolean;
/**
 * Host `ctx.commands` names a WeChat message may run. Other native commands
 * (`/permission`, `/undo`, `/rewind`, `/export`, plugin commands, ...) change
 * permissions, files or settings on the computer and stay desktop-only.
 */
export declare const REMOTE_NATIVE_COMMANDS: ReadonlySet<string>;
/**
 * DSH `ctx.commands` names already documented by the local whitelist
 * below. Used by `formatHelp(nativeCommands)` to de-duplicate the
 * "/xxx — 说明" section so users do not see two rows for the same
 * name (the local row stays the authoritative one because it carries
 * the full subcommand grammar; native rows only describe their
 * discovery-surface description).
 */
export declare const LOCAL_COMMAND_NAMES: ReadonlySet<string>;
/** The /help reply, optionally augmented with native command descriptors. */
export declare function formatHelp(nativeCommands?: ReadonlyArray<{
    name: string;
    description?: string;
    input?: {
        hint?: string;
    };
}>): string;
/**
 * One command's full example list, for WeChat `/help <命令>`.
 *
 * Every example the settings panel shows is listed here too, in the same order
 * and with the same `note` — so a user who reads `/help s` in WeChat sees
 * exactly what the panel's `/session` row expands to.
 *
 * @param topic Command name or any alias, with or without the leading slash.
 * @returns The block, or `null` when `topic` is not a documented command (the
 *   caller then shows the listing instead of inventing an answer).
 */
export declare function helpTopicBlock(topic: string): string | null;
/**
 * Render one projection value into a WeChat-bounded one-liner.
 *
 * The `ctx.sessionProjections.snapshot(session).values` map is
 * `Record<string, unknown>` — the bridge does not (and intentionally
 * cannot) know each plugin's exact shape. Generic rule:
 *
 * - `null` / `undefined` → literal text `null` / `undefined` so users
 *   can see at a glance whether a key has state (vs. being absent).
 * - `string` / `number` / `boolean` / `bigint` → `String(v)`.
 * - `function` / `symbol` → `undefined` (skip — never legitimate value).
 * - everything else (objects, arrays) → `JSON.stringify(v)` in compact
 *   form. If the result is longer than 120 code units, truncate to 117
 *   and append `…` — WeChat per-message cap is 4 KB but a single
 *   projection line should stay readable on phone screens.
 * - circular references / BigInt / values JSON cannot serialize →
 *   `undefined`; the caller skips the key and logs once. We never
 *   surface an unsanitized shape back to the user.
 *
 * Pure function — no I/O, no side effects, fully testable.
 *
 * @param v The projection's view output (schema-validated host side).
 * @returns A WeChat-ready one-liner, or `undefined` to drop the row.
 */
export declare function renderProjectionValue(v: unknown): string | undefined;
/**
 * Render the full projection section that `/status` appends under the
 * "── 会话级状态 ──" banner.
 *
 * Algorithm:
 *   1. For each key (alphabetically sorted within its group), pick a
 *      smart renderer when known or fall back to `renderProjectionValue`.
 *   2. Group keys into `[模式]`, `[用量与统计]`, `[会话]`, `[其它]`
 *      buckets; emit each non-empty bucket as `[label]` + indented
 *      `• key:` lines (with multi-line continuation indented deeper).
 *   3. Empty buckets are dropped. The caller decides whether the
 *      whole section appears.
 *
 * Smart renderer exceptions are caught and downgraded to the JSON
 * fallback for that single key; other keys still render. The caller
 * does not see exceptions and `/status` stays intact.
 *
 * @param values The `snapshot(session).values` map from
 *   `ctx.sessionProjections`.
 * @param options.mode `"full"` (default) renders every bucket; `"brief"`
 *   renders `[模式]` only. The default is `"full"` so every existing caller
 *   (and every existing test) keeps the pre-0.14 output; the bridge passes
 *   `config.statusMode` explicitly.
 * @returns Pre-formatted lines ready to be appended to `/status`.
 *   Empty when `values` has no keys with renderable output.
 */
export declare function renderProjectionSection(values: Record<string, unknown>, options?: {
    mode?: StatusMode;
}): string[];
/**
 * The subset of one `JobView` the `/status` block reads.
 *
 * Declared structurally (not imported from `@deepseek-ai/*`) so the bridge
 * keeps its zero-runtime-coupling contract; the host's `JobView` is a
 * superset and fits by duck typing.
 */
export interface BackgroundJobView {
    id: string;
    kind: string;
    label: string;
    status: string;
    progress?: string;
    startedAt?: number;
}
/** How many running jobs get their own line before the rest are summarised. */
export declare const BACKGROUND_JOB_DETAIL_MAX = 5;
/**
 * Render the `[后台任务]` block for one session's jobs.
 *
 * Output shape (same indentation as the projection buckets, so the two blocks
 * read as one section):
 *
 * ```
 * [后台任务]
 *   • 🟢 共 3 个 · 运行中 2 个
 *     ▶ bash · npm run build（已运行 2m）
 *     ▶ bash · vitest --watch（已运行 40s） · 编译中
 * ```
 *
 * Rules:
 *   - **Empty input → `[]`.** Nothing running and nothing recorded is not news;
 *     a `共 0 个` row on every single `/status` is exactly the kind of noise
 *     「简洁」 exists to remove. The caller then prints no banner either, so a
 *     host without the `jobs` service and a host with no jobs look identical.
 *   - Jobs exist but none is running → one line, `⚪ 共 N 个`. The count is the
 *     answer to "did anything pile up?"; per-job detail is only useful while
 *     something is alive.
 *   - More than {@link BACKGROUND_JOB_DETAIL_MAX} running jobs → the first N
 *     (oldest first) plus `… 另有 M 个运行中`.
 *   - `label` / `progress` are truncated so one row cannot wrap into a wall on
 *     a phone; the whole row is capped at 400 chars for the same reason.
 *
 * Pure function: `now` is injectable so the age column is testable.
 */
export declare function renderBackgroundJobsSection(jobs: readonly BackgroundJobView[], now?: number): string[];
