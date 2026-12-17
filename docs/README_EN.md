# Project documentation

[中文](README.md)

Checked on 2026-12-16. The current stable release is 0.3.3, built on the official DeepSeek desktop: `../desktop.lock.json` (`productVersion`) and `../VERSION` define the version, and `../edition/desktop/deepseek.patch` holds the USTC patch. `../core.lock.json` only belongs to the EduWork-based 0.2.109 and earlier. Release notes record declared delivery; reported problems and behavior awaiting real-app acceptance remain in the backlog.

0.3.3 was released on 2026-12-16. See [BACKLOG](BACKLOG.md) for current issues; the three stable installer links always point to the latest release, see the [deployment guide](DEPLOY-RUNBOOK.md#74-固定安装包下载入口).

## Find documentation by purpose

| Purpose | Document |
| --- | --- |
| Installation, features and upstream versions | [Chinese README](../README.md), [English README](../README_EN.md) |
| Bundled capabilities, skills and prerequisites | [FEATURES.md](FEATURES.md) (Chinese) |
| Open problems, plans and acceptance checks | [BACKLOG.md](BACKLOG.md) (Chinese) |
| Development layout, branches, receipts and security rules | [AGENTS.md](../AGENTS.md) (Chinese) |
| Building, signing, notarization, releases and updates | [CICD.md](CICD.md) (Chinese) |
| Server deployment, signed configuration and update sources | [DEPLOY-RUNBOOK.md](DEPLOY-RUNBOOK.md) (Chinese) |
| Bundled and first-launch configuration | [Desktop configuration](../edition/desktop/README_EN.md) |
| Model configuration after sign-in and campus-network status | [Bootstrap plugin](../edition/plugins/tokenworks-bootstrap/README_EN.md) |
| Model details and local context caps | [Models plugin](../edition/plugins/tokenworks-models/README.md) (Chinese) |
| Remaining quota in the account popup | [Usage plugin](../edition/plugins/tokenworks-usage/README_EN.md) |
| Send a failed turn to USTC for triage | [Failure triage plugin](../edition/plugins/tokenworks-failure-report/README_EN.md) |
| Color themes | [Skins plugin](../edition/plugins/tokenworks-skins/README_EN.md) |
| Home background animation (USTC scenes) | [Hero scenes plugin](../edition/plugins/tokenworks-hero-scenes/README_EN.md) |
| Offline user guide and first-run tour | [Guide plugin](../edition/plugins/tokenworks-guide/README_EN.md) |
| WeChat connection, session binding and commands | [WECHAT_EN.md](WECHAT_EN.md) |
| Community plugin review, pinning and upgrades | [THIRD_PARTY_PLUGINS.md](THIRD_PARTY_PLUGINS.md) (Chinese) |
| Upstreams and maintenance of bundled plugins | [PLUGIN-UPSTREAMS.md](upstream/PLUGIN-UPSTREAMS.md) (Chinese) |
| Version delivery records | [Release notes](releases/), [0.3.3](releases/0.3.3.md), [0.3.2](releases/0.3.2.md) (Chinese) |
| Signing runner and Linux build host | [WINDOWS-RUNNER.md](ops/WINDOWS-RUNNER.md), [CODESIGN-RUNNER.md](ops/CODESIGN-RUNNER.md), [MAC-RUNNER.md](ops/MAC-RUNNER.md), [LINUX-RUNNER.md](ops/LINUX-RUNNER.md) (Chinese) |
| Migrating to the new desktop base (0.2.109 → 0.2.201) | [MIGRATION-201.md](ops/MIGRATION-201.md) (Chinese) |
| Roadmap and discussion drafts | [ROADMAP.md](planning/ROADMAP.md), [MCP discussion](planning/MCP-DISCUSSION.md), [token binding](planning/TOKEN-BINDING.md) (Chinese) |
| Security audits | [2026-10-05](audits/SECURITY-AUDIT-2026-10-05.md), [2026-10-17](audits/SECURITY-AUDIT-2026-10-17.md), [2026-10-21](audits/SECURITY-AUDIT-2026-10-21.md) (Chinese) |
| Recovering damaged session data | [SESSION-RECOVERY.md](SESSION-RECOVERY.md) (Chinese) |
| Nuozi pet and Mermaid provenance and licenses | [NUOZI-PET.md](NUOZI-PET.md), [MERMAID.md](MERMAID.md) (Chinese) |

## Worktrees and directories

Use stable directories for everyday development rather than naming local directories after runtime versions:

```text
dsh-desk/
├── TokenWorks/                 # Current product development worktree
├── EduWork/                    # Matching core worktree
├── tokenworks-updates/         # Update source
├── dsh-wechat/                 # WeChat plugin source
├── deepseek-harness/           # DSH upstream source, read-only reference
├── notes/                      # Internal notes outside the repos
└── worktrees/
    ├── eduwork-upstream-pr/    # Worktrees for upstream PRs
    └── pr-runtime-access/
```

On 2026-10-03, the former `020/TokenWorks` and `020/EduWork` moved to the everyday development paths above. On 2026-10-23 both repositories' Git directories moved from the old `worktrees/legacy/` back to `TokenWorks/.git` and `EduWork/.git`; both are now main worktrees and the old directory is retired.

Before editing, run `git worktree list` and `git status --short --branch`, and check `VERSION` and `core.lock.json`. The everyday worktree may use a fix branch; it does not necessarily use Git's main branch. Tags and lock files manage versions.

Build scripts for the old base (0.2.109 and earlier) require the matching core at sibling `../EduWork`; the new base (0.2.201 onward) and the content-signing script do not. The update source may be at `../tokenworks-updates`, `../../tokenworks-updates`, or the path specified by `UPDATES_REPO`; this machine currently uses the first location. Move build worktrees as a pair, maintain Git associations with worktree commands, and check absolute paths in external tasks when moving again.

## Documentation maintenance

- Keep new issues and behavior awaiting acceptance in BACKLOG. After acceptance, move them into the matching release notes with the platform and validation result.
- Notes for the next release can be drafted early as `releases/<version>.md`. A version above `../VERSION` is not generated into the release site (`tools/site/build-site-releases.mjs`) until `VERSION` is bumped at release.
- Preserve the historical context of published notes. Record delivery discrepancies in BACKLOG and confirm corrections with the maintainer. Source code and unit tests alone do not establish delivery.
- Update both language READMEs and the relevant runbook when runtime, configuration or release procedures change. Check scripts, pins and relative paths.
- Documentation belongs to the source receipt file set. Run the source audit after changes; `source-receipt.json` is not committed and is generated locally before the audit.
