# Conversation rewind

[简体中文](README.md)

Rewind conversations alone or include tracked files. Snapshots stay in the current application data directory. Review affected content before restoring. Before files are restored, their current content is copied to `pre-restore/` in the session's snapshot directory (the ten newest sets are kept); `index.jsonl` there lists the original paths.

Bundled with TokenWorks. See [NOTICE.md](NOTICE.md) and `LOCK.json` for version and origin. Use the repository build; this copy is not installed or published separately.

School adaptations are build-time patch files in `patches/` (applied by `tools/build/vendored-patches.mjs`; see `docs/THIRD_PARTY_PLUGINS.md`). Run checks through `tools/Check-Campus.ps1`. Original licenses are retained.
