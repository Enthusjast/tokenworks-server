# Concurrent model requests

[简体中文](README.md)

A FIFO queue on the official llm/stream extension point limits active model requests across the current Host. TokenWorks defaults to 3 shared slots for main sessions, subagents, workflows and auxiliary calls such as compaction. Tools and waits do not hold slots, allowing nested tasks at a limit of 1.

Open Settings → General → Concurrent model requests, enter a whole number from 1 to 64, then leave the field or press Enter to save. Active requests finish when the limit decreases; increasing it admits waiting requests. Cancellation removes queued requests, while completion, errors and early stream closure release active slots. Saving an empty input restores the deployment default.

This migration uses the existing lib/native.js entry and official volatile configuration. Preferences live in the isolated application's profiles/desktop/cordis.patch.yml; no EduWork environment or injected service is needed. The offline importer preserves explicit totals, converts old maxParallelSubagents: N to N + 1, and leaves empty preferences inherited. Original files and backups remain intact. Subagent counts and workflow task counts are separate limits.

Other clients, direct HTTP calls in separate processes, image generation and TTS are outside this queue. Server account limits still apply.

The school distribution also sets official `subagent.maxActiveSubagents` to the previous default of 2. Saved user choices take precedence; legacy import preserves positive safe integers accepted by the official schema. `tools/probes/probe-subagent-defaults.mjs <campus build directory>` uses the official runtime with synthetic model streams to check rejection of a third active child, immediate capacity changes and preference persistence across restart.

From the school repository root after preparing official dependencies, set the PowerShell variable $env:EDUWORK_TEST_RUNTIME = $PWD.Path and run node --test edition/plugins/dsh-request-concurrency/test/concurrency.test.mjs. The variable retains its original test name but points to this repository, not EduWork. Tests use actual official Loader, LLM, Settings, disk preferences and importer with synthetic requests, without real credentials or school models. See [NOTICE.md](NOTICE.md) for source and review details.
