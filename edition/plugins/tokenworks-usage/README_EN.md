# tokenworks-usage

[中文](README.md)

A bundled plugin that shows the remaining quota on the USTC LLM platform in the USTC TokenWorks account popup. Adapted from `@unchen/dsh-tokenworks-usage` (MIT, © unchen) and maintained with the distribution.

## What it shows

Open the account menu at the bottom left and expand “Remaining quota” above “Settings”:

- Collapsed, it shows the binding tier (the tier with the least known remaining amount), for example `3h 12.30`.
- Expanded, it shows the remaining amount, limit and reset countdown for each tier, for example `12.30 / 30.00` and `35m`. Hover over the countdown for its reset label. Bars represent remaining quota, with a warning color at 75% used and an alert color at 90%; the binding tier's label is highlighted.
- When the platform snapshot is syncing, awaiting an update or failed to sync, the expanded view starts with a notice, and tiers with unknown spend show “not provided” rather than 0. Overspending shows “Over X / Y”. Quota constrained by other tiers before reset has stripes, with estimates available on hover.
- Separate rows for the same duration carry “key” or “account” labels. Below them are RPM, parallel and TPM limits. The key name and the platform snapshot time each occupy a line; long aliases are truncated and shown in full on hover. Explicit `null` limits show `∞`, unknown limits show `—`. The last line states what the amounts are: “Amounts are the platform usage snapshot (synced about once a minute), not real-time billing”.

The entry reads usage when the popup opens, shows “Loading…” while waiting, then updates the summary. It does not refresh while the popup stays open, because the platform snapshot only changes about every 60 seconds. The host caches successful results for 60 seconds from response completion and queries again after the cache expires. Failed requests retain the last data with an error message and can be retried after 5 seconds. The entry is hidden when sign-in configuration is unavailable; configuration changes clear the data and trigger a new request.

## Reset today's quota

Once the day's quota is used up, the expanded view shows "Reset today's quota" with the resets left this week. Clicking asks for confirmation first, and warns when the quota refreshes on its own within the hour. Usage refreshes right after a successful reset.

- The server decides eligibility, limits and whether the quota is used up (ai-bootstrap `GET /ai/api/v1/quota-reset/status` and `POST /ai/api/v1/quota-reset`, staff ID taken from the sign-in token). The client only relays the result.
- When a reset is not possible the reason is shown: no resets left (with the next available time), quota not used up, usage syncing, promotion not running.
- Hidden when the server has no such endpoint (404) or the promotion is off. Status is cached for 20 seconds; a failed status query does not affect the usage display.
- Each click sends a new `Idempotency-Key`; repeated clicks share one request. If the request fails, the cached status is dropped and the server is asked again next time.

## How it works

```
tokenworks-bootstrap (holds the gateway configuration; fetchUsage() requests usageUrl with the sign-in token)
  → ai-bootstrap GET /ai/api/v1/usage
      queries the platform's GET /api/open/v1/users/{staff_id}/usage for the signed-in staff ID,
      restricted to the key it issued (the platform API needs the application token, which stays on the server)
  → the usage host parses, merges and caches; sends to the UI over the Remote namespace tokenworksUsage
  → the client renders the entry in the account popup through accountMenuEntries
```

The app sends only the sign-in token held by dsh-oidc and never sees platform application credentials. The gateway URL and key only tell whether sign-in configuration is ready or has changed. See “Quota usage” in the ai-bootstrap README for the server endpoint.

The platform returns its locally synced snapshot, not a live counter: the first query reports syncing, and snapshots refresh roughly every 60 seconds. When a snapshot is missing, stale (`snapshot_stale`) or past a reset boundary (`snapshot_reset_elapsed`), amounts are null; the UI shows “not provided” with a notice and never shows or estimates 0.

Amounts carry no currency symbol: the platform usage API declares no currency unit (the same number appears as `$` in the gateway's budget error), so the client neither declares a currency nor converts anything. The panel is a snapshot while the gateway rejects requests using its own live counter, so the two can differ by about a minute; when a request is rejected, the gateway's numbers are the authority.

## Budget merging

- `key.budget_windows` holds the key's tiers (for example 3h, 12h, 24h), with spend from `current_spend`.
- `account` is the quota account the key references: user- or project-shared accounts are labeled “account”, and a standalone key's main budget is labeled “key”. A shared account counts once.
- Durations are normalized before comparison; for example, `24h` and `1d` represent the same tier. Tiers with equal limits and matching known reset times merge using the larger known spend; different limits or reset times produce separate rows and a host log entry.
- Unlimited tiers (`limit_status=unlimited`) are not shown. RPM, parallel and TPM are configured caps; fields listed in `unknown_fields` show `—`.

Quota that expires before use is estimated from each tier's budget and reset cycle.

## Development

```bash
npm test        # run tests against the checked-in artifact
npm install     # install build and typecheck dependencies
npm run build   # rebuild lib/client.js from src/client.ts (run npm ci --prefix tools/build/client-bundles --ignore-scripts first); the output is committed and CI checks the two match
npm run typecheck
```

Host modules live in `lib/`, and client source in `src/client.ts`. After editing the client, rebuild and update its checked-in artifact. The core compiles the client again during product assembly.

Tests cover snapshot parsing and data states, budget merging, caching, backoff, concurrent requests, sign-in configuration changes, menu wiring and the wire format. UI and end-to-end acceptance must be completed in a real dev build; see the [backlog](../../../docs/README.md) for the checklist.

Users who installed standalone `@unchen/dsh-tokenworks-usage` should uninstall it before upgrading to avoid duplicate entries in the account popup.

## License

MIT, © unchen. See [LICENSE](LICENSE).
