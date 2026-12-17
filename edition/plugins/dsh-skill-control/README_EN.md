# Skill availability control

[简体中文](README.md)

Wraps the official FileSystemSkillProvider while retaining its parser, precedence, scopes, watchers and resource paths. The Host chatecnu-skills settings filter both model and user catalogs. Personal files belong to profileContext.home; bundled files use the shipped directory and unpacked resources in ASAR installations.

Institution credentials and account bindings remain enforced. Image skills require an available provider; unrelated accounts and late responses from removed providers cannot expose them. Retired skill names map to artifact-* names. Only credential status is inspected; no key is read or exposed.

The campus assembly copies complete school, artifact, Studio, browser and skill-creator bundles into the controlled directory, disabling the artifact and Studio packages' direct registrations. Each preset with filesystem skills uses the same wrapper; Office auxiliary skills follow the relevant toggles. CAD is off by default and becomes model- and user-invocable after explicit enablement.

Source and original tests come from dsh-plugins/skill-control-native at school core 1d375d8. Exact source hashes are recorded in tools/upstream/SOURCES.json; MulanPSL-2.0/MIT licenses are retained. Original policy and lifecycle checks pass with official 0.2.2-alpha.3 dependencies; tools/probes/probe-skill-policy-runtime.mjs exercises the complete campus Host. Real UI acceptance remains tracked in docs/CICD.md.
