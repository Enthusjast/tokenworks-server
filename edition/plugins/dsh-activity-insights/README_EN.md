# DSH local activity insights

[中文](README.md)

A bundled, read-only TokenWorks page for active days, streaks, provider-reported tokens, tools and skills. No separate setup or analytics upload. This private package ships with the desktop build and is not published to npm.

Official sessionQuery observations are released after reading. persistence.list({signal}) revisions allow unchanged cold sessions to reuse summaries; live sessions fold events after the stored cursor. inheritedEventCount excludes inherited events. A projection adapted from official session-stats counts only this session's model and tool runtime, excluding inherited and idle time. Source and licenses are recorded in NOTICE and tools/upstream/SOURCES.json.

Validated caches live under profileContext.home at derived/activity-insights/v5/. They contain counts, dates, names, durations, revisions and cursors, never message bodies, prompts, tool arguments/results, paths or workspace names. Older caches rebuild. Missing token usage is not estimated; the page reports coverage and unreadable sessions.

Requires sessionQuery, profileContext and sessionProjections. Optional oidcAccounts supplies local public identity metadata, never gateway keys. Account changes immediately clear the previous avatar. Cancellation and disposal stop scanning; concurrent callers cancel independently, and the last caller cancels the shared scan.

Defaults: cacheMs=60000 (10 seconds–10 minutes), concurrency=2 (1–4), requestTimeoutMs=30000 (5 seconds–2 minutes), profileTimeoutMs=3000 (0.5–10 seconds), cacheNamespace=default (safe filename segment). Invalid configuration fails at load.

Build from the distribution repository with tools/Build-Desktop.ps1 -DevelopmentOnly; validate with tools/Check-Campus.ps1. Focused tests: node --test edition/plugins/dsh-activity-insights/test/*.test.mjs. Official Host probe: node tools/probes/probe-activity-runtime.mjs <campus build directory>.

2026-11-04: 23 behavior checks and the isolated official Host probe passed. Chinese/light, English/dark, refresh and token selection were checked in the real development app. Independent review is recorded in docs/audits/plugins/@chatecnu-work__dsh-activity-insights-native.md. Final installer and real logout refresh remain pending.
