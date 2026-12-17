# School desktop entry

[中文](README.md)

Bundled with the installer, this package supplies Host-only signed configuration and school skills. It retains the Ed25519 protocol. Gateway keys do not pass through this package, and configuration bodies are not exposed to the UI.

Campus settings navigation icons register through `settings.section.icon`; the archive plugin keeps its own icon. See `THIRD_PARTY_NOTICES.md` for reused artwork and its license.

Settings → School configuration supports manual checks and downloads; updates apply at the next start. A recovery page handles missing first-run configuration and reloads the client after school services become available. Configuration bodies stay in the Host. A new configuration is confirmed only after the sign-in view reads public account information and commits its render; unconfirmed updates roll back at the next start. The school source disables online skill replacement; existing services retain personal settings and skills.

Expand “Import signed configuration file” and select the administrator-provided JSON package. Files are read locally, limited to 24 MiB, and subject to the same signature and version checks. Enable the retry option only to retry a rolled-back version or repair a missing current configuration. Cancelling leaves configuration unchanged.

The configuration update channel defaults to Stable; use Development only at your administrator’s request. Selection is saved immediately and survives restart, without downloading or replacing active configuration. Switching back still rejects older configuration. Channel changes are unavailable while an update awaits application or confirmation. The desktop shell provides separate software update checks, downloads, and installation with restart, retaining school signature, hash, and version validation. Ordinary development packages do not connect to the production update feed.

From the edition repository, run `node --test edition/plugins/tokenworks-desktop/test/*.test.mjs`. See `docs/CICD.md` for actual progress, and NOTICE and `tools/upstream/SOURCES.json` for source attribution and review. This package is not published to npm separately.
