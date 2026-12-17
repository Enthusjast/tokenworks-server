# Failure triage (tokenworks-failure-report)

[中文](README.md)

USTC runs its own model platform. When a turn fails on the platform (for example "model … returned a completed response with no content", a stream timeout or a 5xx), operators need to see that turn to find the cause. This plugin shows "Send to USTC for triage" at the end of the failed turn; after the user confirms, the failed model request (or, when it is no longer available, the record of that turn) is sent to ai-bootstrap `POST /ai/api/v1/failure`.

This is separate from error reports (tokenworks-bootstrap, on by default, codes only): it carries conversation content, so it is sent only when the user clicks and confirms. There is no automatic submission and no "always attach" switch.

## When it shows

The turn ended with reason `error` and a code other than `ABORTED`, `AUTH`, `QUOTA`, `ACCOUNT_QUOTA` or `CONTEXT_WINDOW_EXCEEDED`. A submitted turn shows its reference instead. If the session is no longer loaded, the dialog asks the user to reopen it. When the turn ran on a provider the user configured themselves rather than the school route, the button is still there, but opening it only says the turn did not fail on the model platform; nothing is built or sent.

## What is sent

There are two kinds of content. The dialog shows the matching description and lets the user expand everything that will be sent before confirming.

**The failed model request (the usual case).** tokenworks-bootstrap keeps each session's most recent failed request in memory (`lib/failed-request.js`, at most 20 sessions, dropped after a success or an account change). While it is still there and belongs to this turn, `buildRequestRecord` sends that request itself. The model API is stateless, so one request carries the whole context:

- the system prompt and automatically injected context (AGENTS.md, skill instructions, local memory and so on);
- **the whole conversation** up to that point, including earlier turns, tool call arguments and tool output;
- the full tool definitions, model name, reasoning effort and other request parameters;
- the envelope: error code and message (at most 4,000 characters), model ID, `responseId`, session ID, turn, version, OS, architecture, time and whether it was truncated.
- the user-installed plugin list, when there is one: plugins the profile's `package.json` records and the installation does not ship, at most 50, each with its package name and source kind (npm, git, url, link, file, other), plus the version range for npm; no git addresses or local paths. Many turn failures start with which plugins are installed. ai-bootstrap must accept this field first; an older server rejects it.

Attachments are reduced to type, size and dimensions, and file names, content hashes and local paths in attachment notes are removed. **Nothing else is redacted**: file content that tools read, paths in tool arguments and in the system prompt (which may contain the computer user name), and names or e-mail addresses that appear in the conversation or memory are sent as they are.

The limit is 960 KB. Above it, long text in earlier messages is shortened (16384 → 4096 → 1024 → 256 characters, the last two messages untouched), then middle messages are dropped, and `truncated` is set.

**Fallback: this turn from the session log.** When the request is no longer in memory (for example after a restart), `buildFailureRecord` takes the events from `turn/start` to `turn/end`: user and assistant text and failed attempts cut at about 8,000 characters, tool call names and arguments, tool output cut at about 2,000 characters; the system prompt, developer messages, injected context and reasoning as lengths only; tool names only in the header. This is one turn only, capped at 256 KB with the same step-wise shortening, then the first 20 and last 60 events.

Neither kind adds the staff or student ID or the IP address.

## How it is sent

The host's `tokenworksFailure.preview` returns size and count without sending; `tokenworksFailure.submit` sends through tokenworks-bootstrap `submitFailure()` with the sign-in token (never anonymously). The server requires sign-in, keeps only `sub_hash`, writes a separate file deleted after 30 days, allows 20 per user per day, and is read only by platform operators; see the ai-bootstrap README. The UI shows the reference ID after sending.

## Development

```bash
npm test
npm run build     # rebuilds lib/client.js from src/client.ts (run npm ci --prefix tools/build/client-bundles --ignore-scripts first); the output is committed and CI checks the two match
```
