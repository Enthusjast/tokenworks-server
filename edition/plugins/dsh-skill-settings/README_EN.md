# ChatECNU Work DSH skill settings

[简体中文](README.md)

This Host-plane plugin owns the durable `chatecnu-skills` settings namespace.
It is mounted once in the desktop composition, so the native settings UI can
enable or disable Skills even before a project or Agent session exists.

The package owns policy state only. Skill discovery and filtering remain in the
Agent-plane `@chatecnu-work/dsh-skill-control-native` provider.

The official adapter uses Loader volatile Config and disk settings, with no legacy settings.register dependency. disabled, enabled and defaultDisabled retain their original semantics and retired-name mappings. Source and original checks come from skill-settings-native at school core 1d375d8; MulanPSL-2.0/MIT licenses and per-file hashes in tools/upstream/SOURCES.json are retained.
