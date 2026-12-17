# Personal skill management

[中文](README.md)

Bundled with TokenWorks for personal skill creation, directory import and recoverable removal. Skills belong to the current official profile's `home/skills`; removal moves them to `home/.skill-trash` without changing another installation's data.

Extracted from `dsh-plugins/skill-manager-native` at school core commit `1d375d8834a91dca6d954d954cd0ba9850eaf5b5`. Original tests and MulanPSL-2.0/MIT licenses are retained; source hashes are in `tools/upstream/SOURCES.json`. The official adapter uses `profileContext.home` and the pinned full YAML parser. Name, path, link, file count and size checks remain; staging cleanup errors are no longer swallowed.

The Skills sidebar entry is the only management page (Settings no longer repeats it), with search, creation, folder import and immediate toggles. Personal removal requires confirmation and can be recovered from `.skill-trash`. The catalog includes disabled and unready skills, plus project skills discovered for the current conversation. Saved disabled names remain available for re-enabling. Changing the conversation or preset refreshes the catalog. Project and bundled skills cannot be removed here. Chinese and English views use official controls and themes.

From the edition root, run `node --test edition/plugins/dsh-skill-manager/test/*.test.mjs`; after building, run `node tools/probes/probe-skill-manager-runtime.mjs <campus-package-directory>` and `node tools/probes/probe-skill-policy-runtime.mjs <campus-package-directory> <official-source-directory>`. All 24 checks pass; official Loader/Gateway probes verify filesystem safety, authorization, readiness and enablement. Real-app checks cover creation, directory import, reference bytes, toggles, menu refresh, school model invocation and Chinese/light plus English/dark views. Final UI removal and the complete installer remain pending. Status: `docs/CICD.md`; independent review: `docs/audits/plugins/@chatecnu-work__dsh-skill-manager-native.md`.

The new sidebar/project catalog passed bundling and 12 focused model/display checks. Native acceptance waits for the user’s away signal and is not included in the earlier UI results.
