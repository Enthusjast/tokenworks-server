# tokenworks-bootstrap

[中文](README.md)

The TokenWorks bootstrap client. Authentication and distribution follow Claude Desktop managed configuration and **the interface is fully compatible with it**: the same `bootstrapUrl`, the same OIDC Broker and the same `bootstrap-config-v1` document. The server needs no TokenWorks-specific format.

## How it works

The official desktop migration reloads the client after school configuration recovery. The sign-in view rereads public organization information and account state for each connection, discarding old responses. Only a successful committed render acknowledges configuration startup. The retained EduWork release does not install that acknowledgement service; the sign-in protocol and in-memory gateway key lifetime are unchanged.

```
The user completes a dsh-oidc identity-only sign-in (the entry named by profileId in eduwork.jsonc)
  → ctx.oidcAccounts.authorizedFetch(profileId, bootstrapUrl)
      dsh-oidc holds, attaches and refreshes the token; this plugin never sees it
  → readBootstrapConfig(): extract the v1 subset, ignore Claude-only keys
  → toProviderConfig(): add the /v1 path, complete capabilities from the model catalog
  → register with ctx.llm through @eduwork/dsh-oidc/provider, the same implementation as institution models
  → each model request takes the current in-memory key through resolveCredential
  → refetch at expiresAt or the recheck interval; key and model list switch without a restart
```

The integration uses these public interfaces:

| Need | Uses |
| --- | --- |
| Request bootstrap with the sign-in token | dsh-oidc's host-side `authorizedFetch()`. Identity-only sign-in may request URLs on the issuer's origin; the Broker and bootstrap share `id.ustc.edu.cn` |
| Register a model service at run time and replace its credential | `apply()` of `@eduwork/dsh-oidc/provider` (exported since `0.3.0-dev.2`): `replaceConfig()` swaps routes, `resolveCredential()` supplies the key per request |

## States

| Situation | Behaviour |
| --- | --- |
| Fetch succeeds | Register or update the route; refetch at the earlier of `expiresAt` and the recheck interval |
| Not signed in | Remove the route; refetch after an account change (`oidc/accounts-changed`) |
| 401 (the server no longer accepts the local token) | Remove the route and sign out so the sign-in page returns; refetch after signing in again |
| 403 (not eligible) | Remove the route; wait for an account change |
| Network or server error | Keep the current key until `expiresAt`, retry after 1, 2, 5, 10 minutes; remove it once expired |
| 409 `llm_enrollment_required` / `llm_key_unusable` | Retry as above; the snapshot `issue` becomes `llm-enrollment` / `llm-key-unusable`, and the sidebar account button and Settings → Models tell the user to fix it on the LLM platform; cleared on success. Within one run, `llm-enrollment` lasting over 30 minutes becomes a clickable "setup is taking too long" notice. `llm-key-unusable` also drops any old key still held so it is not used against the gateway |
| Model gateway reports 401 (personal platform API key rejected, not the local sign-in token) | Code becomes `GATEWAY_KEY_INVALID` and the raw body (which may echo the key) is dropped. Conversation turns handled by `lib/key-retry.js` force `refreshFresh()` (bypassing the `onKeyInvalid` 60-second cooldown and any older in-flight fetch) and retry the current step only if a different non-empty key was installed (at most once per session step). Otherwise the final message is rewritten to the real cause (key unchanged, fetch failed, key disabled, etc.), pointing to llm.ustc.edu.cn rather than signing out of USTC identity |
| 503 `llm_key_pending` / 409 `llm_no_authorized_models` | The `issue` becomes `llm-key-pending` / `llm-no-models`, explained in the bottom strip and under the sidebar account button. When the response carries `Retry-After`, the first 4 retries follow it (5 seconds to 10 minutes); later ones are never faster than the backoff |
| Other failures while no configuration is usable (network, 5xx, rate limit, non-JSON response) | The `issue` becomes `config-unavailable`: the strip says why the model list is empty and that a retry is under way; while the interface is open, a refetch happens at most once a minute. A temporary failure while a configuration is still in use shows nothing. A document this version cannot read or apply, with no earlier configuration, gives `config-rejected` and asks the user to update |
| Document uses items v1 does not support (`x-api-key`, custom headers) | Do not apply it; keep the current configuration |
| A conversation starts before the route is ready | The code stays `NOT_READY`; the message names the reason: signed out, still fetching, fetch failing (with the status or error code), not eligible, platform account being set up, platform key disabled |
| The gateway reports more images than the model accepts (`carries N image items, above this model's limit of M`) | `lib/gateway-failures.js` turns it into `IMAGE_OFFLOAD_REQUIRED` with N−M, so the bundled compaction-image-offload replaces the oldest images with text placeholders and retries; the gateway's limit applies, nothing is configured |
| The platform's inference engine fails in the stream (`stream_error: Stream error: engine …`, or LiteLLM's `… Stream error: engine …`), and Responses `server_error` / `internal_error` | The base reports non-retryable `PI_AI_ERROR`; `lib/gateway-failures.js` turns it into `SERVER`, retried up to 5 times by the retry policy; if it still fails, a Chinese explanation is added, the raw text and "submit to the school" stay |

**The key lives only in memory.** It is never written to disk or a credential store and is fetched again after each sign-in restore; logs and errors contain only states and key names.

**Session header.** Model requests to the campus gateway carry `x-tokenworks-session-id`: the locally generated random session ID (no account information), the same for every request in a session, so the gateway can group requests by session. Calls without a session ID omit it. `withSessionHeader` in `lib/gateway-route.js` adds it through the `PiAiAdapter` `prepareHeaders` option.

## Extension points for bundled plugins

Two interfaces used by bundled plugins such as [remaining quota](../tokenworks-usage/README_EN.md):

- The host runtime service `tokenworksBootstrap` exposes `gatewayInfo()`: once sign-in configuration is active it returns `{ routeId, baseURL }`, otherwise `null`. Plugins derive gateway query URLs from it, read the current key through `resolveCredential(routeId)`, and receive configuration changes through `subscribe`.
- The client service `accountMenuEntries` accepts `{ id, Component }` entries rendered in registration order between the name row and “Settings” in the account popup. Registering the same `id` again replaces that entry.

## Configuration

| Field | Meaning |
| --- | --- |
| `enabled` | Whether the plugin runs |
| `bootstrapUrl` | Same name and meaning as the Claude Desktop managed key |
| `bootstrapOidc.issuer` | Matches the managed key, for reference; sign-in itself uses the entry named by `profileId`, whose client ID arrives with the signed configuration |
| `profileId` | `id` of the identity-only entry in `eduwork.jsonc`, default `ustc` |
| `routeId` / `displayName` | Route ID and display name of the model service; a non-empty `displayName` in the distribution takes precedence, then the document’s `deploymentDisplayName` |
| `openaiPath` | OpenAI-compatible path, default `/v1` (Claude uses `/v1/messages`, this plugin `/v1/chat/completions`) |
| `modelCatalog` | Model ID → `{ capabilities: { tools, reasoning, vision }, contextWindow, maxOutputTokens, reasoningEfforts?, defaultReasoningEffort?, compat? }`. Fallback only: the same fields sent by bootstrap (ai-bootstrap `CLIENT_MODELS_JSON` extensions) win field by field; models in neither are treated as text-only without reasoning |
| `allowInsecureDevelopment` | Allow HTTP for local testing only |
| `gatewayHostSuffixes` | The gateway address in the bootstrap document must be one of these domains or a subdomain; default `[".ustc.edu.cn"]`, an empty list disables the check. Not checked in development mode (previous row) |
| `campusCheckUrl` | Campus-network check URL (nginx answers `{"campus":0\|1}` by source IP). When confirmed off campus, timeout/connection model errors suggest the iWAN tunnel; the sidebar shows the network state. Empty disables the server-side hint |
| `reportUrl` | Error-report endpoint, default `https://id.ustc.edu.cn/ai/api/v1/report` (ai-bootstrap). Empty disables the feature and hides the switch in Settings → General |
| `usageUrl` | Quota endpoint, default `https://id.ustc.edu.cn/ai/api/v1/usage` (ai-bootstrap queries the platform snapshot). The bundled tokenworks-usage plugin calls it through `fetchUsage()` with the sign-in token; empty hides the quota entry |
| `quotaResetUrl` | Quota reset endpoint, default `https://id.ustc.edu.cn/ai/api/v1/quota-reset` (ai-bootstrap checks eligibility, then asks the platform to reset the day's quota). tokenworks-usage reads `{url}/status` through `fetchQuotaResetStatus()` and sends `POST {url}` through `requestQuotaReset()`; empty hides the reset button |
| `modelStatusUrl` | School model status endpoint, default `https://id.ustc.edu.cn/ai/api/v1/model-status` (ai-bootstrap fetches the platform home page's normal/congested status once a minute and trims it). Sent without the sign-in token, only while school models are in use, at most once a minute; failures back off by `Retry-After` or 1→2→5→10 minutes, and a 404 is rechecked after an hour. tokenworks-models reads it through `modelStatus.read()`; empty turns it off |
| `failureUrl` | Failure triage endpoint, default `https://id.ustc.edu.cn/ai/api/v1/failure` (ai-bootstrap). tokenworks-failure-report sends a failed turn the user confirmed through `submitFailure()` with the sign-in token, never anonymously; empty hides the submit button |

## Personal models

Below the sign-in button there is a deliberately quiet "Use your own model" entry (same colour and size as the footer). It explains that conversations go straight to the provider the user picks and which USTC features are unavailable. After confirming:

- the choice is stored in `tokenworks-personal.json` in the data directory (`{"active":true}`, mode 600) and the sign-in page stops appearing;
- Settings → Models opens, where the official models page takes the API key, endpoint and models;
- while the default model still points at the school route, each interface poll tries to switch it to the first personal provider that lists a model; a model the user picked is left alone;
- the account button reads "Your own model · Not signed in to USTC", hides the campus-network state and school configuration notices, and its menu offers "Sign in with USTC Unified Identity" to return to the sign-in page;
- a message sent while the default is still the school route explains how to pick the user's own model;
- while no personal model is usable, a bottom bar says so with a button that opens Settings → Models; the first time a default appears during this run (adopted automatically or picked by the user) it says "… is now the default model" for 8 seconds. This comes from the `model` field of `personalStatus()` (the current default when it is a personal provider's model, otherwise null);
- Settings → Models hides the school account card and shows one row, "School account · Signed out", with "Sign in with USTC Unified Identity" (tokenworks-models). It is the same path as the account menu: leave personal mode and return to the sign-in page. All three places say the default switches back to a school model and the user's own models and conversations are kept.

Signing in to USTC (the school configuration arrives) leaves personal mode, and `ensureDefaultModel` moves the default back to the school model; personal providers and sessions stay. `deploymentMode` matches Claude Desktop's managed key: `any` (default) shows the entry, `school` allows school sign-in only (Claude's `1p`). The remote methods are `personalStatus()` / `setPersonal(active)` on this plugin's `tokenworksAccount` (see "Remote service for the UI").

## Account-switch notice

The data directory is not separated by sign-in: under one operating-system account, whoever signs in later sees the earlier person's conversations, local memory and settings. `lib/account-switch.js` warns and does a minimal clean-up; it does not isolate anything.

- After sign-in it reads `sub` from OIDC UserInfo with the login token and stores a salted hash in `tokenworks-account.json` in the data directory (mode 0600; the ID itself is not stored). The first record raises no notice.
- When the hash differs from the last one, it emits `tokenworks/account-switched` and the UI covers the workbench with a one-time notice. `dsh-wechat` logs WeChat out on that event; the login plugin clears the mailbox password and `dsh-mail` updates the address.
- The notice offers "Continue", which records it as read, and "Sign out", which returns to the sign-in page and keeps the notice for the next sign-in. Switching back to the earlier account raises it again.
- If UserInfo cannot be read, it retries every 30 seconds, three times at most; with no identity there is no notice and no clean-up.
- The UI reads and writes the state through `accountSwitchStatus` and `dismissAccountSwitch` on this plugin's `tokenworksAccount`.

Not handled: conversations, memory, settings, browser sign-ins and self-added model keys all remain, and there is no "clear" option. People sharing a computer should each use their own system account.

## Remote service for the UI

The host side also registers a remote service `tokenworksAccount` (`lib/account-remote.js`; the host runtime service already uses the name `tokenworksBootstrap`) for this plugin's UI and for tokenworks-models:

| Method | Used by |
| --- | --- |
| `reportingStatus()` / `setReporting(enabled)` | The error-report switch in Settings → General; `available: false` means the deployment turned reports off |
| `personalStatus()` / `setPersonal(active)` | "Use your own model" on the sign-in page, and "Sign in with USTC Unified Identity" in the account menu and Settings → Models |
| `accountSwitchStatus()` / `dismissAccountSwitch()` | The account-switch notice and its "Continue" |

The formats live in `lib/account-schemas.js` and reach typert through `./typert` and `./remote` in `package.json`. The UI source `src/client.ts` imports `lib/typert.remote-client.js` and mounts it (`ctx.remote.$mount`), so there is only one copy of the formats; zod is bundled into the UI. Sign-in issues and organisation banners still come from tokenworks-models' `list()`.

When the service is not mounted, cannot be mounted or fails:

| Case | Error-report switch | Account-switch notice | Sign-in page |
| --- | --- | --- | --- |
| Not mounted yet (starting up) | Hidden | Hidden | Shown as usual; blank cover first if personal models were used last time |
| UI mount fails (rejected formats) | Hidden | Hidden | Personal models treated as unavailable at once: page shown without "Use your own model" |
| Host side missing, or a call fails | Hidden (an unread state is never shown as off); a failed save asks to retry | Hidden; a failed "Continue" keeps the notice with an error | Treated as unavailable, re-read after 5 s; a failed switch stays on the confirmation with an error |
| No answer at all | Hidden | Hidden | Unavailable after 5 s; the blank cover lifts and the sign-in page shows |

The model picker decides personal mode from `personal` in the `list()` result, independently of this service, and assumes school mode when it is missing.

## Error reports

On by default; users can turn it off in Settings → General → Error reports. Reports go only to `reportUrl` (the USTC server), never to a third party. `lib/error-report.js` only reads records the app already keeps:

- crash reports in the logs folder: the file name (time and host / web-boot / renderer / main) plus, from the first 2 KB, the exit code, the renderer exit reason or the first line of the error section, reduced to an error code or fingerprint; on the new base a report headed `phase: startup` (Host not yet ready) counts as a startup failure. For a Host exit the end of the error section (the last 16K characters of stderr; Host reports are read up to 256 KB) is checked for the fixed wording of V8/Node fatal output: memory exhaustion gives `oom/<code>`, V8 check failures, `FATAL ERROR` and Node assertions give `v8-fatal/<code>`; otherwise crashpad's 0xFFFF7001–7003 (how a native crash ends when the Host, run as Electron in Node mode, has no crash handler) gives `native/<code>`;
- which plugins a startup failure involved: when a Host or web-boot crash report (first 64 KB read) holds the required-plugin diagnostic, extra `startup-plugin` events follow, with reasons `host/failed/<package>` (the Failed plugins section), `host/waiting/<entry id>` (required plugins left waiting for services), `host/incompatible/<package>:<version>` (disabled as incompatible with this base) and `web-boot/failed|waiting/<package>`. The leading `@` of a package name and a version's build metadata are dropped; only bundled packages and the `@deepseek-ai` and `@ustc` scopes are named, user-installed packages and entries become `user-plugin`, and failure messages and stacks are not read; at most 3 per kind and 8 per failure, the rest as `<source>/more`. Server side: `error_report.py --type startup-plugin`;
- the new DSH base (0.2.201 on): the shell passes the Electron logs folder in `TOKENWORKS_DESKTOP_LOG_DIR`, where the desktop patch keeps two fixed-field records: `campus-diagnostics/` (startup begin, Host ready and workspace opened with elapsed times and the preparation time, startup failure; GPU process exits; hardware acceleration turned off on Linux VMs, WSL and hosts without a render device (`gpu-disabled`); unresponsive pages; page memory above 1.5/2/3 GB) and `campus-updates/` (the failed step and fixed error class of software updates); a startup over 60 s carries its slowest stage (`app`, `prepare`, `host`, `window`) in the reason, such as `60s/host`; the version comes from the shell's `TOKENWORKS_USER_AGENT_PRODUCT`;
- model platform timeouts: `lib/gateway-failures.js` recognises them in the school route's failures and counts them in-process, not through a log: stream idle timeouts as `llm-timeout`, requests that never get a response as `llm-request-timeout`, with the route/model id as reason;
- the EduWork edition (0.2.109 and earlier): the updater's `update-trace.jsonl` (failed updates, rollbacks, delta fallbacks) and `desktop-host.log` (startup failures, startups over 60 s, startups closed midway, GPU process exits, unresponsive pages and failed background updates).

Each event carries only its type, reason code, count, time and version; the batch adds the system and version, architecture and a random install ID (`DSH_HOME/tokenworks-report.json`). Reason codes are phase names, allow-listed system error codes (such as `ECONNRESET`, `0xC0000005`) the error domain and code of Mac update errors (such as `sparkle:2001`) and fixed words (`timeout`, `access-denied`, …); an unrecognised English error is sent only as a 6-character fingerprint (a hash taken after removing paths, digits and Chinese), and an all-Chinese error as `other-zh`. Log text, paths, user names and conversations are never sent. When signed in the request carries the token through dsh-oidc and the server keeps only `sub_hash`; reports are sent signed out too.

The first collection runs 1 minute after start, then every 30 minutes. Identical events are merged and counted; at most 20 per batch and 50 per day; network failures and server 5xx are retried next time. When first enabled it backfills one week of crash and update records and reads the log from its current end; turning it off drops unsent events, and turning it back on starts from that moment. Server-side validation, storage and retention: ai-bootstrap README, “错误上报”.

## Keys read in v1

`inferenceProvider` (must be `gateway`), `inferenceCredentialKind` (`static` or absent), `inferenceGatewayBaseUrl`, `inferenceGatewayApiKey`, `inferenceGatewayAuthScheme` (v1 supports `bearer` only), `inferenceCustomHeaders` (not supported in v1), `inferenceModels`, `expiresAt`, `configRecheckIntervalMinutes`, `disableNonessentialTelemetry`, `disableEssentialTelemetry`, `deploymentDisplayName`, `organizationInstructions` (read, not yet injected into prompts), `banner` (`text`, an https `linkUrl` and hex `backgroundColor`/`textColor`, shown as a full-width bar at the bottom of the window), `imageModels` (image models, below). Other keys are recorded by name only.

`imageModels` is sent only when the personal key is authorized for image generation. Each entry contributes `name`, `endpoint` (must end in `/images/generations`), `labelOverride` and `sizes`; a malformed entry is dropped on its own. The plugin registers them with the core media-openai runtime service `mediaImageProviders` (`lib/image-providers.js`): the base URL is the gateway URL plus the endpoint without `/images/generations`; requests send `n: 1` and `response_format: "b64_json"`, and omit `size` when no `sizes` are given. The key is not part of the registration; each request reads it from the current configuration. Every configuration fetch registers or withdraws providers to match, so the image tool disappears when the field does. Image models never join the chat model list and do not affect the default model. Generation, approval, saving, timeouts and errors are handled by the core.

## Verification

- The UI source is `src/client.ts`; `npm run build` (that is, `node tools/build/build-client-bundles.mjs`, after `npm ci --prefix tools/build/client-bundles --ignore-scripts`) bundles it into the committed `lib/client.js`. Commit the output too; CI checks they match. The sign-in mark `src/product-mark.png` is inlined as a data URL at build time. Type check: `npm install && npm run typecheck`.
- `npm test` covers the system certificate cleanup ([`lib/system-ca.js`](lib/system-ca.js): an intermediate that Windows cached without its issuer must not block the chain the site sends), document reading, model service configuration, every state of the fetch loop, key replacement, logs free of the key, the campus-network check and iWAN hint, and `gatewayInfo` plus the account-menu extension point.
- Checked against a document generated by `ai-bootstrap` with default settings, and against dsh-oidc's own configuration validator (`resolveEnterpriseProfiles`).

## Later

The bootstrap core can serve other universities, but the current plugin includes USTC campus-network and iWAN UI adaptations. Separate school configuration and text before generalizing it. With `inferenceCredentialKind: helper-script` it could share Holdfast device-bound credentials with Claude Desktop.

### Model descriptions and local context settings

Each `inferenceModels` entry accepts optional `description` (short summary, at most 200 characters) and `details` (full description, at most 4000 characters), rendered as plain text. Optional `badge` is a short label of at most 12 characters (for example 「教职工专属」, staff only), shown after the name in the composer model picker ("Name · badge") and on the settings model card. It is display-only and does not restrict who can pick the model; access control belongs to the server, which decides the model list per identity. `contextWindow` and `maxOutputTokens` describe school-provided limits; the client never infers them from model names. Missing fields remain compatible: models are visible, but local reductions require explicit budget information.

The companion [school model details plugin](../tokenworks-models/README_EN.md) displays full information in settings and a summary of the same data in the composer. Local preferences are stored separately from credentials and survive bootstrap refreshes. `maxOutputTokens` retains its existing mapping to the adapter's `maxTokens` and output reservation; it is not a separate small default-output setting.

Release status: model descriptions and local context settings shipped in 0.2.4. The maintainer confirmed the 0.2.3 acceptance checklist; remaining specific scenarios are tracked in the [backlog](../../../docs/README.md) (Chinese).
