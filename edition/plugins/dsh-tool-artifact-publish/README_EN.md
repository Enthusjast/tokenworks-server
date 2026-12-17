# Generated deliverables

[简体中文](README.md)

Bundled Host adapter for generated/edited images, speech, video and Office output. It validates non-empty project files and records official durable deliverable events. Preview and opening use the official UI; existing files use the official `present` tool. No legacy `artifact_publish` tool is registered.

Generator paths remain relative to the original Session project, including after working-directory changes. Scoped filesystem validation rejects traversal, absolute paths and junction escapes. Failed, cancelled, policy-blocked or closed-turn calls do not publish. Nested output commits only after the outer call succeeds. File contents are not copied; the official opening policy still applies.

No user configuration, network, credentials or updater. Extracted from school core `1d375d8`; source hashes and retained MulanPSL-2.0 AND MIT licenses are recorded in `tools/upstream/SOURCES.json` and NOTICE. `tools/Check-Campus.ps1` runs path tests and the actual official execution probe with synthetic generators. Real-app and installer acceptance are tracked in the build and verification record.
