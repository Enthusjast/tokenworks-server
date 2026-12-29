# dsh-archive-manager notice

The desktop release ships the community plugin `@michengai/dsh-archive-manager`
version `1.10.3` unmodified. It is distributed under the Apache License 2.0.

- Source: <https://github.com/MichengAI/dsh-archive-manager>
- Locked tag: `v1.10.3`, commit `b0ba1aecca67a1c0e1177eadd17c83e81fb1a462`
- Package: <https://www.npmjs.com/package/@michengai/dsh-archive-manager/v/1.10.3>
- Copyright 2026 MichengAI

The plugin archives, restores, favourites and permanently deletes sessions,
diagnoses damaged session logs, and reveals a session's folder in the system
file manager. It replaces the left sidebar's workspace slot through its own
`ui-workspace-archive-manager` row; the official `ui-workspace` row stays
enabled underneath.

## Review (2026-10-28, DSH 0.2.1-rc.3)

- No runtime dependencies or install scripts. Peers are DSH
  `>=0.2.0-rc.1 <0.3.0-0` packages supplied by the Runtime.
- Session operations go through DSH session, workspace and storage services.
  Permanent delete and session moves write under the DSH home.
- `lib/native-explorer.js` starts `explorer.exe`, `open` or `xdg-open` with a
  session path, detached, without a shell.
- `lib/plugin-updater.js` is a self-updater: it checks
  `registry.npmjs.org` for a newer version and installs it with
  `minimumReleaseAge=0`, bypassing the release-age wait. The core distribution
  sets `updater: false` on the plugin row; the updater's `isEnabled` then
  reports false, so it neither checks nor installs. The plugin is updated only
  with the desktop release.
- Client (`lib/client.js`): calls only the host's own routes; no external URLs,
  `eval` or browser storage.
- npm provenance: built by GitHub Actions `publish.yml` from `refs/tags/v1.1.18`,
  commit `6b8babc7`. Tarball SHA-256 `9dd47259…48d4`.
- Published 2026-10-27, inside the usual two-week wait. No version older than
  two weeks supports DSH 0.2.1-rc.3; taken early on the maintainer's decision.
- Re-check on every DSH upgrade: it overrides the workspace sidebar slot.
- Check in the dev package: the sidebar still lists workspaces and sessions and
  creates workspaces; archive, restore and favourite work; the plugin page
  offers no online update; damaged-log diagnosis opens.

构建时补丁 `archive-settings-links-hidden-v1`（现为 `patches/01-archive-settings-links-hidden-v1.replace.json`）隐藏设置页的「查看项目」「问题反馈」按钮，其余原样。

2026-11-05：官方桌面构建通过 `tools/patch-archive-official-runtime.mjs` 的 `archive-official-settings-icon-v1` 将设置栏图标注册到 `settings.section.icon`，替换旧 DOM/CSS 注入，修复归档图标与默认齿轮并列显示。原始发布文件保持不变，构建回执记录补丁前后哈希。（该补丁已退役；2026-12-16 起全部学校改动是 `patches/` 下的补丁文件。）

## Re-review (2026-11-02, DSH 0.2.1-rc.5)

1.1.18 to 1.1.22:

- 1.1.19 adds a "sidebar favourite star" switch on the plugin page (default on).
  Its new route `/api/michengai/dsh-archive-manager/sidebar-favorite-star`
  answers GET with the setting and accepts POST only through the same
  `isTrustedUpdateRequest` check as the existing routes (local, same origin);
  the body must be `{ enabled: boolean }`. The setting lives in the plugin's own
  settings file next to `sidebarEntry` and `onlineUpdate`.
- 1.1.20 removes dead code and the unused `@deepseek-ai/dsh-client-store` peer.
- 1.1.21 lets a session whose log is damaged be deleted: flushing and detaching
  the live session before deletion now log a warning instead of aborting.
- 1.1.22 adds a folder icon in the "move to workspace" submenu.
- No new dependencies, network, process or file access beyond the existing
  settings file and session deletion. The new switch uses the primitives
  `Switch` and the existing settings row styles.
- npm provenance: built by GitHub Actions from `refs/tags/v1.1.22`, commit
  `866fd95c`; the subject sha512 matches the published tarball. Tarball SHA-256
  `9dfaf89a…9d42`.
- `archive-settings-links-hidden-v1` still applies: the links anchor is unique
  and unchanged. `updater: false` still stops the npm updater.
- Published 2026-10-30; taken before the two-week wait on the maintainer's
  decision (2026-11-02).
- Check in the dev package: the favourite star switch hides and restores the
  sidebar stars; deleting a session after a failed turn works; the plugin page
  still shows no online update or author links.

## Re-review (2026-11-12, DSH 0.2.2-rc.2)

1.3.3 replaces 1.1.22 as part of the 201 supply-chain update. Diffed against the
vendored 1.1.22 files:

- The self-updater is gone upstream: `lib/plugin-updater.js` and
  `lib/release-age.js` are removed and nothing in 1.3.3 contacts the npm
  registry or starts pnpm. The `updater: false` row setting is now ignored.
- Only `lib/client.js`, `lib/index.js`, `lib/plugin-settings.js` and
  `lib/sidebar-entry.js` changed; `workspace.js`, `session-move.js` and the
  explorer helpers are byte-identical, so delete and move scope is unchanged.
- No runtime dependency or install script. The only external URLs are still the
  two project buttons on the settings page, which `archive-settings-links-hidden-v1`
  keeps hidden (anchor updated for the new bundle).
- 1.3.3 finds the official session menu and registers its settings icon by
  itself; `archive-official-menu-v1` and `archive-official-settings-icon-v1`
  are retired. The header style and lifecycle patches still apply.
- Entry location is now a three-way choice (both, sidebar only, settings only);
  the default stays the settings page. The sidebar star has three display modes.
- npm provenance points at tag `v1.3.3`, commit `2632341a`, workflow
  `publish.yml`. Tarball SHA-256 `ce75e24f…8fc7`.
- Published 2026-11-12, inside the usual two-week wait; taken early on the
  maintainer's decision together with the base upgrade to 0.2.2-rc.2.
- `lib/client.js` was reviewed by pattern search and diff context, not line by line.
- Check in the test package: archive, restore, favourite and delete work; the
  session right-click menu shows the plugin's items once; the settings entry
  shows one icon; no project or feedback button on the settings page.

## Re-review (2026-11-20, DSH 0.2.2-rc.5)

1.4.1 replaces 1.3.3 as part of the 205 supply-chain update (1.3.4 was never
published; 1.3.5–1.3.7, 1.4.0 and 1.4.1 are covered). Diffed against the
vendored 1.3.3 files:

- Same file set; no file added or removed. Changed code: `lib/session-move.js`,
  `lib/workspace.js`, `lib/cache-rebuild-client.js`,
  `lib/cache-rebuild-contract.js`, `lib/archive-discovery.js` (unused import
  dropped) and the client bundle. `index.js` (routes), `plugin-settings.js`,
  `native-explorer.js`, `explorer-path-policy.js` and `host-install.js` are
  byte-identical, so the server registrations, the settings file and the
  explorer launch are unchanged.
- No updater came back: nothing contacts the npm registry, starts pnpm or runs
  `plugin add`. No runtime dependency or install script (`prepack` and
  `prepublishOnly` only run on the author's side). Peers now require
  `>=0.2.2-rc.1 <0.3.0-0`, which 0.2.2-rc.5 satisfies; cordis `>=4.0.1 <5`
  unchanged.
- Cross-directory move (1.4.0/1.4.1): the old in-place teardown (cancel,
  `scope.dispose`, deleting from the agent store) is gone; instead the move is
  refused while `sessions` or `agents` still hold the session, checked before
  any file is touched and again right before the rename. The target is now
  attached before the sources are detached, and a failure restores the
  session directory from the backup, the registry path, invalid and missing
  markers, the source workspace links, and detaches the target only if it did
  not hold the session before; restore failures are reported together instead
  of stopping at the first. Same-directory moves got the same rollback. Paths
  still come only from `sessionPersistence.locate()`, which in 0.2.2-rc.5 is a
  per-session directory, so the recursive removal of the target directory on
  rollback stays inside that session's own folder.
- Cache rebuild (1.3.7): a session whose log is gone (confirmed through the
  persistence `findLog`, a read-only lookup) is skipped and remembered in
  memory instead of failing the whole rebuild; failures carry a stage
  (lookup, read, save, request). Nothing is deleted by this path.
- Client: header now sits in a card (1.3.5); a "copy failure details" button
  writes the failure list with `navigator.clipboard.writeText`. No new
  `fetch` target, `eval`, `innerHTML` or external URL; `localStorage` still only
  keeps the workspace "favourites only" toggle (`1`/`0`). The only external URLs
  remain the two project buttons that `archive-settings-links-hidden-v1` hides.
- Runtime patches: `archive-settings-links-hidden-v1` re-pinned to 1.4.1
  (anchor unchanged, input hash `5698917c…02bf`). The header style patch is now
  `archive-settings-header-v2`: same two rules plus flattening the new header
  card, which would otherwise frame a single intro sentence. The lifecycle
  patch is now `archive-official-lifecycle-v2`: the deletion teardown and
  subagent cascade parts in `lib/workspace.js` are unchanged (input hash
  `5e02ca5f…3dc4b4`); in `lib/session-move.js` the replaced 1.3.3 teardown no
  longer exists, so the patch inserts the owned `agentLoop.disposeAgent` (or
  flush and detach for a session without an Agent) right before upstream's
  first release check on the cross-directory path (input hash
  `01b16bad…958afa`). Upstream's check stays as the postcondition, so an idle
  opened session can still be moved as in 1.3.3, a running one is still
  refused, and an Agent the loop does not own fails the move before any file
  is touched.
- npm provenance points at tag `v1.4.1`, commit `4ff94c44`, workflow
  `publish.yml`; the subject sha512 matches the tarball. Tarball SHA-256
  `51974996…c405`.
- Published 2026-11-20, inside the usual two-week wait (planned for about
  12-03); taken early on the maintainer's decision (2026-11-20).
- `lib/client.js` was reviewed by pattern search and string diff, not line by line.
- Not run here: `tools/probes/probe-archive-runtime.mjs` needs a campus build and
  official Runtime modules. Its menu probe now binds the minified menu-key
  name found in the bundle.
- Check in the test package: moving an opened, idle session to another
  workspace works and the session opens from the new workspace; moving a
  running session is refused; archive, restore, favourite and delete work;
  the cache rebuild in diagnosis skips a session whose log was deleted; the
  settings page shows the intro without a card frame and no project or
  feedback button.

## Re-review (2026-12-12, DSH 0.3.0-rc.1)

1.8.0 replaces 1.4.1 to prepare the move to DSH 0.3.0-rc.1 (`bb6cdc38`).
Covers 1.4.2, 1.5.0–1.5.4, 1.6.0, 1.7.0 and 1.8.0, diffed file by file
against the vendored 1.4.1 (equivalent to `npm diff`). Three checks:

**1. Code security**

- Updater: none. Nothing contacts the npm registry, starts pnpm or runs
  `plugin add`; the self-updater left in 1.3.2. The `updater: false` row
  config in `edition/distribution.json` is still accepted and has nothing left to
  switch off; keep it as a guard should an updater return.
- No runtime dependency, no install script (`prepack`/`prepublishOnly` run on
  the author's side). Engines and peers now `>=0.2.2-rc.1 <0.4.0-0`, so both
  0.2.2-rc.5 and 0.3.0-rc.1 qualify. The peer list is unchanged (same 16
  packages, including `dsh-host-webserver`, `dsh-spill-local`,
  `dsh-storage-domain`); all are supplied by the Runtime.
- `cordis.patch.yml`, `lib/index.js` (HTTP routes), `plugin-settings.js`,
  `native-explorer.js`, `explorer-path-policy.js` and the locale files are
  byte-identical. No new HTTP route, no new child process, no `process.env`
  use beyond the unchanged explorer and settings code, no `eval`.
  It still edits none of the core storage entries listed in
  THIRD_PARTY_PLUGINS §7; its favourites stay in its own
  `archive_manager_favorites` storage domain.
- New typert methods on `workspaceRegistry` (1.7.0):
  `diagnoseDeletedWorkspaces` and `cleanDeletedWorkspaces`, same transport
  and authentication as the existing `deleteSession` and `cleanOrphanSubagents`.
  They find stored sessions whose `cwd` no longer belongs to a registered
  workspace and delete them through the existing `deleteSessionCore` (DSH
  home only; the project folder is never touched). Without an explicit list
  only paths whose directory no longer exists are cleaned; a group with an
  active session is refused; the UI asks for confirmation and lists the
  paths. Empty `--…--` bucket directories are removed with `rmdir` (empty
  only). Paths are compared after `realpath`.
- New `lib/session-lifecycle.js` (1.5.0/1.8.0): the plugin wraps
  `ctx.agents.create`/`resume` and five methods on each Agent it sees
  (`send`, `followup`, `runMaintenance`, `steer`, `inject`) so that a session
  being moved cannot be resumed or written to meanwhile. Before a
  cross-directory move it disposes the handle it recorded and afterwards
  calls `sessionController.resolveAgent` and `workingDirectory.set` to reopen
  the session in the target. This monkey-patches a core service in-process;
  the wrappers are removed on dispose and pass through otherwise. Noted as a
  re-check point for every DSH upgrade.
- Move paths still come from `sessionPersistence.locate()`. rc.1 keeps the
  same JSONL layout (`generationLogPath` unchanged) and still exposes
  `locate`, `root`, `findLog`, `stat`, `list` (TypeScript-private `locate`
  is a runtime method). Our symlink/root checks stay in place (below).
- Cache (1.8.0): reads go through `sessionProjections.getProjectionsFromCache`
  on 0.3 and fall back to `cachedSnapshot` on 0.2; rebuild and post-move
  refresh use `coldSnapshot` on 0.2 and a read-mode `sessionData.open` (handle
  closed at once) plus `sessionProjectionCache.write` on 0.3. Checked against
  rc.1 source: `write()` only needs `readonlyView().getStates()`, `id`,
  `header`, `inheritedEventCount`. `projCache.requireTable().delete()` is
  TypeScript-private but still present in rc.1.
- `persistence.prepare`: upstream's `publishColdSessionRemoval` calls it and
  expects `{ session }`. 0.2.2-rc.5 has no such method (no-op); rc.1's
  `prepare()` is the legacy-history API returning `{ commit }`, so the call
  decodes the whole log and fails on `sessions.enter(undefined)`, caught as a
  warning. Our lifecycle patch replaces that region and no longer calls it;
  the real notification is `api-session/removed` after deletion.
- Client: `fetch` targets unchanged (own `/api/michengai/dsh-archive-manager/*`
  and the host's `/open-in-app/open`); `innerHTML` only for static SVG icons
  (5, as before); `localStorage` only the favourites-only toggle; external
  URLs still only the two project buttons the links patch hides. Reviewed by
  pattern search and string diff, not line by line.
- npm provenance: tag `v1.8.0`, commit `31a76a23`, workflow `publish.yml`;
  subject sha512 matches the tarball. Tarball SHA-256 `77f14140…876d`.

**2. UI/UX**: new cards on the archive settings page (deleted-workspace
residue, rewind sessions in the cache list) use the same `dsham_` classes and
primitives as before. The header card and big title are still flattened by
`archive-settings-header-v2` (anchors unchanged); links hidden by
`archive-settings-links-hidden-v1` (anchor rebound: the JSX binding is now
`s`). Not screenshotted.

**3. Campus simplification**: no new configuration item.

Runtime patches for 1.8.0:

- `archive-settings-links-hidden-v1`, `archive-settings-header-v2`: rehashed /
  re-anchored, same effect.
- `archive-local-security-v1`: `lib/index.js` is unchanged, input hash
  unchanged; upstream has not fixed the loopback prefix check or the body
  reader, so the patch stays.
- `archive-official-lifecycle-v3` (was v2):
  - session move: the release now runs inside upstream's
    `withReleasedSession` callback, re-reads the held Agent/session there and
    retires an Agent upstream did not track through our core
    `agentLoop.disposeAgent`; upstream's tracked path (dispose, move, resume
    in target) is untouched. Our zstd frame-0 fix and the safe physical move
    (root containment, symlink refusal, dedicated-directory detection, EXDEV,
    `wx` staging) are kept, since 1.8.0 still drops the rest of frame 0 and
    has none of those checks; its post-move refresh now calls upstream's
    `refreshMovedSessionCache` (works on 0.2 and 0.3) instead of the
    coldSnapshot-only copy.
  - deletion: teardown through `agentLoop.disposeAgent` kept (upstream still
    only flushes and detaches a live session, leaving its Agent running);
    `publishColdSessionRemoval` dropped as above; the fail-closed subagent
    cascade now returns the deleted descendant ids that 1.7.0's callers read.
  - Depends on the desktop patch keeping `AgentLoop.disposeAgent` on the 0.3
    base (DSH-0.3.1-PREP: agent-loop keeps only `disposeAgent()`). Without it,
    deleting or moving a session with a live Agent fails closed.
- Published 2026-12-12, less than a day before this review: inside the
  two-week wait (earliest 2026-12-26). Taking it now is the owner's call.
- Not run here: `tools/probes/probe-archive-runtime.mjs` needs a campus build with
  the official Runtime; its anchors were updated (`$r`/`q` minified names; a
  moved live session may now be resumed in the target by upstream).
- Check in the test package (both 0.2.2-rc.5 and 0.3.0-rc.1 builds): move an
  opened idle session to another workspace, it reopens/opens from the target;
  a running one is refused; archive, restore, favourite, delete (also a
  session with subagents); cache diagnosis and rebuild; the new
  deleted-workspace card on a removed workspace whose folder is gone; the
  settings header shows no card frame and no project or feedback buttons.

## Re-review (2026-12-13, 1.8.0 -> 1.8.1)

- Changed files: `package.json` (version and devDependencies moved to the DSH
  0.3.0-rc.1 baseline), the CHANGELOGs and the README translations. Every
  `lib/` file, the locales and `cordis.patch.yml` are byte-identical to 1.8.0,
  so the 1.8.0 review and all four runtime patches carry over; only the pinned
  version moved. The three README files this repository maintains stay local.
- Provenance: GitHub Actions `publish.yml`, tag `v1.8.1`, commit `30834ac5`;
  subject sha512 matches the npm integrity and the downloaded tarball.
- Taken under the 2026-12-13 rule: stable upstream releases are adopted once
  the audit passes, without the former two-week wait.

## Re-review (2026-12-14, 1.8.1 -> 1.8.2)

- Published 2026-12-13 (stable). Changed files: `lib/workspace.js`, the two
  CHANGELOGs and `package.json` (version only). `lib/client.js`, the other
  `lib/` files, locales and `cordis.patch.yml` are byte-identical to 1.8.1.
- What changed (#142): the cold-session removal through
  `persistence.prepare()` + `sessions.enter()` is gone upstream (on 0.3 it threw
  a `TypeError` per stored session; our `archive-official-lifecycle-v3` patch
  had already skipped that path since 1.8.0). Batch deletion now buffers the
  archive-set and workspace bookkeeping in a `deferred` object and writes once
  per batch, then publishes the removal events; a failed bookkeeping write is
  reported per session as a failure.
- Security: no new network, process, environment, credential or file access;
  the only new writes are the existing workspace state writes, now batched.
  UI/UX: unchanged. Campus pre-configuration: nothing new to configure.
- Runtime patches: the links and header patches keep their inputs
  (`lib/client.js` unchanged). `archive-official-lifecycle-v3` takes the new
  `lib/workspace.js` hash; its cascade replacement now accepts and forwards
  `deferred`, so subagent children join the same batch instead of writing
  bookkeeping one by one. Other anchors matched unchanged.
- Provenance: GitHub Actions `publish.yml`, tag `v1.8.2`, commit `73862c7a`;
  subject sha512 matches the npm integrity and the downloaded tarball. The
  repository copy equals the tarball byte for byte except the files listed
  with a `localChange` in `tools/upstream/SOURCES.json`.
- Check in the test package: delete a few dozen idle archived sessions at once
  (some with subagents): no warnings in the host log, the sidebar stays usable,
  a new session still appears; delete one live session; move a session.

## Re-review (2026-12-23, 1.8.2 -> 1.10.3)

1.10.3 replaces 1.8.2 as part of the 1223 supply-chain update. Covers 1.9.0,
1.9.1, 1.10.0, 1.10.1, 1.10.2 and 1.10.3, diffed file by file against the
vendored 1.8.2. Three checks:

**1. Code security**

- No updater: nothing contacts the npm registry, starts pnpm or runs
  `plugin add`. `registry.npmjs.org` appears only in the README files. The
  `updater: false` row config in `edition/distribution.json` still has nothing
  to switch off and stays as a guard.
- No runtime dependency, no install script (`build`, `test`, `verify` and the
  release scripts run on the author's side). Engines `>=0.2.2-rc.1 <0.4.0-0`
  and Node `^22.19.0 || >=24.0.0`, both satisfied by the 0.3.0-rc.4 base
  (Node 24.24.0). Peers widened to cordis `>=4.0.1 <5.0.0` and the DSH
  `>=0.2.2-rc.1 <0.4.0-0` family; all supplied by the Runtime.
- `lib/plugin-settings.js` no longer touches the filesystem or `process.env`:
  the standalone `$DSH_HOME/archive-manager/settings.json` and its atomic
  replace/backup code are gone, and settings now go through the DSH native
  settings form (`ui-workspace-archive-manager` namespace). File writes in that
  module drop from 10 to 0.
- `lib/index.js` drops the two settings HTTP routes
  (`sidebar-entry`, `sidebar-favorite-star`); only `open-in-explorer` remains,
  still behind `isTrustedLocalRequest` and `readJsonBody`, which
  `archive-local-security-v1` keeps hardening.
- `lib/workspace.js` adds workspace archiving on the DSH storage domain
  (`archive_manager_workspaces`); the new
  `lib/workspace-archive-contract.js` validates input (workspace id <= 1024
  chars, at most 1e5 entries, non-negative finite timestamps, duplicates
  dropped). No new child process, network call, `eval` or credential access;
  the only external URLs remain the two settings-page project buttons that
  `archive-settings-links-hidden-v1` hides.
- 1.10.2 (#149) consolidates DOM observers in the client bundle; 1.10.3 (#150)
  stops subagent and side sessions of an active parent workspace from being
  listed as deleted-workspace residue or removed by default cleanup after a
  folder move, while independent forked, rewound and orphaned subagent
  conversations are still detected.

**2. UI/UX**: the settings page still uses the official primitives (the
project buttons are `Button` with `variant="outline"`). `archive-settings-header-v2`
keeps flattening the header card and hiding the big title;
`archive-settings-links-hidden-v1` still hides the two project buttons, with
its anchor rebound because 1.10.3 rebuilt the bundle (JSX runtime binding is
now `t`, was `s`). Not screenshotted.

**3. Campus simplification**: no new configuration item. Note for users:
1.10.0 does not import the old `archive-manager/settings.json`, so the entry
location and sidebar star preferences fall back to their defaults
(`settings` / `all`) after this upgrade.

Provenance and integrity: npm publish and SLSA provenance attestations for
`@michengai/dsh-archive-manager@1.10.3` both carry the tarball's sha512, and
the downloaded tarball matches (`sha512-HVsp2Yp9/fapGgKFfQUD6QttCGNc3vQNnswUBBG4MoPJEfSDj197bGXsLoQsfdLz5NN1WHSFnrFqQNuSYIfJOA==`,
npm shasum `a8b5d104…`, tarball SHA-256 `54dfb2bc…4996a`). The SLSA predicate
points at `https://github.com/MichengAI/dsh-archive-manager` commit
`b0ba1aecca67a1c0e1177eadd17c83e81fb1a462`, which is also tag `v1.10.3`.

Runtime patches for 1.10.3 (redone with `vendored-patches.mjs workdir` /
`export`, all six applied without conflict and re-pinned to the new file
hashes; `node tools/build/check-runtime-patch-inputs.mjs` passes):

- `archive-settings-links-hidden-v1`: anchor rebound to the new bundle.
- `archive-settings-header-v2`: same three replacements, new hashes.
- `archive-local-security-v1`: still needed; upstream has not fixed the
  loopback prefix check or the unbounded body reader.
- `archive-official-lifecycle-v3`: applied on the new `lib/session-move.js`
  (byte-identical to 1.8.2) and `lib/workspace.js`; the deletion teardown
  through `agentLoop.disposeAgent` and the fail-closed subagent cascade are
  kept.
- `archive-lifecycle-cleanup-v1` and `archive-organizer-favorites-cache-v1`:
  target files unchanged upstream, hashes unchanged.

Not run here: `tools/probes/probe-archive-runtime.mjs` and real-app acceptance
need a campus build with the official Runtime. Check in the test package:
archive, restore, favourite, delete (including sessions with subagents), move
an opened idle session, workspace archiving and restoring, and that the
settings page shows no card frame and no project or feedback buttons.
