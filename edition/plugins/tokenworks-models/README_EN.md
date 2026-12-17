# School model details and local context limits

[中文](README.md)

Settings → Models lists bootstrap-provided school models, descriptions, capabilities, reasoning levels, school context limits and maximum output. Local reductions are stored in `tokenworks-models.json` in the user data directory. They are never sent to the server and contain no credentials. The composer model picker shows only the model name and platform status (below).

- Names, `description` (short summary), `details` (full description), capabilities, `contextWindow` and `maxOutputTokens` come from `tokenworks-bootstrap`. Descriptions render as plain text.
- Platform status: each model row carries `status` (`healthy` / `unhealthy` (congested) / `unknown`, plus the platform's check time) from tokenworks-bootstrap's `modelStatus` (the platform home page status relayed by ai-bootstrap `/model-status`), matched by exact model id; `null` when unavailable or checked more than 15 minutes ago. The composer model picker (the official `ui-model-selection` extension point `conversation.input.model.label`, component `ModelLabel`) puts a small green dot (official `StateDot`) after a normal school model's name and a warning-toned "Congested" `Tag` after a congested one, in option rows and the root menu's current value; the composer trigger gets only a warning dot before the name, and only when congested. Hovering shows the platform status and check time. Unknown, older than 15 minutes (rechecked at render time), personal-model mode and other providers show the plain name. The extension point replaces both the name and the catalog badge, so `ModelLabel` redraws the badge where the official picker puts it. Settings cards show a status tag, suggest another model when congested, and list the check time under details. Status is advisory: it never blocks selection or switches models.
- Editing requires explicit context/output limits and a safe adjustment range. Models without limits remain visible without editable reductions.
- Saving applies to the next request; an active generation keeps its existing configuration. Maximum output is unchanged.
- Restore default follows the school configuration. A reduced school limit or increased output reservation invalidates incompatible local limits, falls back to the school default and displays a notice. Saved values remain until reset.
- The lower bound uses pinned rc.2 compaction defaults: max output + 65536 tokens of headroom + at least 131072 tokens of history before compaction (and 80% of the window no lower than that), so a lower limit does not compact a few thousand tokens every turn. With 384000 max output the bound is 580608. Saved values below it no longer apply; Settings says so and follows the school limit. Recheck budgets if advanced compaction policies or per-request output parameters are customized; this feature does not manage them.
- Smaller limits may compact earlier and lose detail, without guaranteed usage savings.
- Manual file edits require restarting. Settings refuse to overwrite external edits. Corrupt files preserve school-default models but disable local changes until the file is repaired and the app restarted.

Example local file (replace the model ID with an actual provided ID and use a value in the displayed range):

```json
{"schemaVersion":1,"contextOverrides":{"example-model":131072}}
```

The remote service `tokenworksModels` has only `list()` and `setContext(modelID, value)`. It exposes model metadata and local limits, never gateway URLs, keys or login tokens. The result's `personal` says whether personal models are in use (tokenworks-bootstrap's state, `false` when unreadable); the model picker and settings use it without a second call. The error-report switch, the account-switch notice and personal models live on tokenworks-bootstrap's own remote service `tokenworksAccount` (see [tokenworks-bootstrap](../tokenworks-bootstrap/README_EN.md#remote-service-for-the-ui)).

In personal mode the school-models section at the bottom of Settings → Models becomes one row, "School account · Signed out", with a "Sign in with USTC Unified Identity" button (`PersonalSchoolRow`, which also hides the dsh-oidc school card); the button calls `tokenworksAccount.setPersonal(false)` to return to the sign-in page and fires `tokenworks:personal-changed` so the account button re-reads at once. When `tokenworksAccount` is missing (tokenworks-bootstrap's UI did not load) the button reports that it could not switch. Available models are cleared when signed out or configuration is withdrawn.

Development: product assembly compiles `src/client.ts`; `lib/client.js` is the synchronized generated artifact. Run the browser regression with pinned product dependencies and Chrome:

```bash
EDUWORK_TEST_RUNTIME=/path/to/product/d EDUWORK_TEST_BROWSER=/path/to/chrome node edition/plugins/tokenworks-models/test/browser.mjs
```

Synthetic browser checks do not replace dev application acceptance for sign-in, conversations and the real backend.

Model details appear at the bottom of Settings → Models (`settings.models.footer`, right after the sign-in card) and link to https://llm.ustc.edu.cn/. The composer model picker shows the model name and platform status only.

Image models (bootstrap `imageModels`) are listed under the school models as a read-only "Image models" group with name, model ID and sizes; they cannot be selected or edited and do not appear in the composer model picker. Nothing is shown without image models. Since 0.2.108 the section no longer lives inside the dsh-oidc organization card: the published dsh-oidc card has no model-details hook, which is why earlier versions did not show it.
