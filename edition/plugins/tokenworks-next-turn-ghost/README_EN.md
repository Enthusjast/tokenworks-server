# Next-turn suggestion

After a reply, one predicted next message appears as ghost text in the empty composer. Tab only fills the draft and **never sends**; Esc hides the ghost text.

- On by default; turn it off under Settings → Features → Next-turn suggestion. When off, the host injects nothing and the client shows nothing.
- Exactly one suggestion: no ranked list, no cycling keys, no key-cap badge.
- **No extra model request**: no HTTP routes, no model calls, no session storage reads, no subprocesses, no environment reads, no file writes, no telemetry, no third-party links.

## How it works

1. **Host** (`lib/index.js`) registers one system-prompt section with
   `ctx.systemPrompt.section({ name, order, interpolate: false, text, retirement })`. It asks the model to append, after the complete visible answer,
   one CommonMark link reference definition on its own final line:
   `[tokenworks-next-turn]: # "TOKENWORKS_NEXT_TURN: one sentence"`. Reference definitions render as nothing, so the reader never sees it.
   When the switch is off, the `retirement` notice withdraws the convention.
2. **Session filter** (`lib/prompt.js`): sessions whose `header.origin` is `subagent` / `side`, sessions with `delegationDepth > 0`,
   and assemblies without a session are never injected.
3. **Client** (`lib/client.js`) parses that line out of the last settled assistant text and overlays the ghost text on the official placeholder.

## Privacy and cost (read this)

1. **The hidden block lands in the session log, exports and backups, and is resent as history in later turns.** The definition line is part of
   the assistant message: it is invisible in the UI but it is stored, exported, backed up, and replayed to the model as history.
2. **The guessed words count toward the main reply and are not free.** The suggestion is written by the main reply, so it consumes the main
   reply's output budget and shows up in the session log and usage accounting.

## Length

- The instruction asks for one sentence: at most 60 Chinese characters or 120 English characters.
- The client hard-truncates at **160 Unicode code points** (code-point safe, never splits a surrogate pair).
- The limit is configurable (40–400) under Settings → Features → Next-turn suggestion; writes go through the official
  `ctx.configForms` (`ctx.remote.settings.mutate`).

## Turns without ghost text

No ghost text when the turn ended waiting for a question or an approval, was interrupted, was truncated by max tokens, when the last item is not
ordinary assistant text, or when the answer is structured / JSON output. The instruction states the same exclusions.

## Exact key-takeover conditions

Tab and Esc are taken only when all of these hold: the ghost text is visible, the focus is inside the composer, the turn has ended, and the draft is empty.
Nothing is taken when:

- an IME composition is active (`event.isComposing`, keyCode 229, or the host editor carries `data-composer-composing`);
- the draft starts with `/` or `@`, or a composer menu is open (the official "Tab settles the completion" behaviour is preserved);
- Tab carries Shift / Ctrl / Alt / Cmd;
- another handler already handled the key (`event.defaultPrevented`).

Esc only hides visible ghost text; the ghost text exists only after a turn ended, so the official Esc-Esc stop gesture is untouched.

## UI and base-upgrade risk

Only `--dsw-*` theme tokens are used, no hardcoded colours; the official placeholder is hidden with an inline `visibility`
(previous value recorded on entry and restored on exit), never `!important`.

These are the only DOM selectors, and they must be re-checked after a base upgrade:

| Selector | Purpose |
|---|---|
| `[data-composer-card]` | find the composer card, measure, and check that the focus is inside it |
| `[data-composer-placeholder]` | measure the ghost text position, hide it while visible |
| `[data-composer-input]` | check that the focus is in the editor and whether an IME composition is active |
| `[data-trigger-menu], [data-composer-card] [role="listbox"]` | check whether a command / reference menu is open |

## Layout

- `lib/prompt.js`: constants, config reading, session filter, instruction text (no schemastery, imported directly by the tests).
- `lib/index.js`: host half; registers the prompt section and the settings page policy only.
- `lib/client.js`: client half (composer ghost text + settings page), hand-written module-loader wrapper, not produced by a bundler.
- `test/`: `node --test` unit tests (adversarial parsing, code-point truncation, key decisions, session filter).
- UI languages: Chinese, English.
