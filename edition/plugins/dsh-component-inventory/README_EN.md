# Product component inventory

[中文](README.md)

Bundled read-only productComponents.list service for Settings → About. The build generates inventory.json from desktop.lock.json, the official runtime.json, actual package versions and selected campus packages. No EduWork checkout, assembly directory or legacy release.json is used.

Runtime inspection reuses inspectMediaRuntime and the official discoverRuntime plus bundled Python authoring-library checks. Opening About never prepares resources, starts a converter or executes tools. Electron shows its locked bundled version, not a claimed shell-process measurement. System voices remain system-provided. File readiness does not establish successful conversion, browsing or synthesis.

The response contains public build facts, without credentials, absolute paths, user directories or logs. This private package ships through tools/Build-Desktop.ps1. tools/Check-Campus.ps1 includes unit checks and the real official Gateway probe; run the probe directly with node tools/probes/probe-component-inventory.mjs <campus directory> <official checkout>. This migration targets Windows; the existing macOS release path remains intact.

Source and retained MulanPSL-2.0 AND MIT licenses are recorded in NOTICE and tools/upstream/SOURCES.json. Review: docs/audits/plugins/@chatecnu-work__dsh-component-inventory-native.md. Final complete installer acceptance remains pending.
