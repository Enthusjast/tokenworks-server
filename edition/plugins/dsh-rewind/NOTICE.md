# dsh-rewind notice

The desktop release ships the community plugin `dsh-rewind-plugin` version
`0.28.0` with the school build-time adaptations below, including a backported security fix (2026-12-26). It is distributed under the MIT License.

Official desktop adaptation (reworked 2026-11-12 for 0.22.1, ported 2026-11-20 to 0.23.0 and 2026-12-12 to 0.28.0 as `rewind-official-runtime-v4`): the published files remain the locked inputs. The build copies each current file into the session's `pre-restore/<time>/` directory before a restore replaces or deletes it (a failed copy refuses that file; the ten newest sets are kept), and writes the conversation marker only after every file is back, so a file failure leaves the selected message available for retry. It also keeps the 2026-11-26 restore and prune hardening (exact parent check, byte comparison instead of the mtime shortcut, pruning that protects every live session under the session lock). The cleanup-off fix is retired: 0.28.0 no longer has the server writer that dropped it, and a build guard fails if it returns. The earlier attachment, path-separator, journal and RPC-registration adaptations are retired because 0.22.1 no longer has that code. This copy is private and bundled with TokenWorks; it is not a separate npm release.

- Source: <https://github.com/SiriLee/dsh-rewind>
- Locked tag: `v0.28.0`, commit `1d6a9cad70b8ef2f835df529cd4a4a5335a516e4`
- Package: <https://www.npmjs.com/package/dsh-rewind-plugin/v/0.28.0>
- Copyright (c) 2026 SiriLee

The plugin rewinds a conversation in place to an earlier user message, from a
button on each user message or the `/rewind` (`/undo`) command, and can restore
the files that the `write`, `edit` and `apply_patch` tools changed since then. The npm name `dsh-rewind`
belongs to another author; this is `dsh-rewind-plugin`.

## Review (2026-10-28, DSH 0.2.1-rc.3)

- No runtime dependencies or install scripts (`prepare` only runs the build in
  the author's checkout). Peers are DSH `^0.2.1-rc.1` host and client packages,
  all supplied by the Runtime; `engines.dsh` is `>=0.2.1-rc.1 <0.3.0-0`.
- Conversation rewind appends one hide-and-replace marker to the session log,
  the same mechanism `/compact` uses. The log is never rewritten; hidden turns
  stay in it.
- File restore backs up a file's previous contents before `write`/`edit`
  change it, skipping files over 8 MiB. Changes made through shell commands are
  not tracked. Backups live in `<DSH home>/rewind-snapshots/`, resolved with
  `@deepseek-ai/dsh-home-paths`, so they stay inside the desktop data directory.
- Server (`lib/index.js`) and client (`lib/client.js`): no `fetch`, WebSocket,
  `child_process`, `eval` or environment access. File writes are limited to
  the snapshot directory and the restore of tracked files.
- npm provenance: built by GitHub Actions `publish.yml` from `refs/tags/v0.19.1`,
  commit `632d123d`. Tarball SHA-256 `971b63cc…e7d5`.
- Published 2026-10-26, inside the usual two-week wait. No version older than
  two weeks supports DSH 0.2.1-rc.3; taken early on the maintainer's decision.
- The core distribution turns on the snapshot auto-cleanup (30 days of
  inactivity), which is off upstream. The plugin saves a choice equal to its
  own default (off) by removing the user's override, so switching cleanup off
  may fall back to this distribution value; check it in the dev package.
- Check in the dev package: rewind to an earlier message with and without
  files; a file edited by `edit` comes back; the composer is refilled with the
  target message; snapshots appear under the data directory, not `~/.dsh`.

## Re-review (2026-11-12, DSH 0.2.2-rc.2)

0.22.1 replaces 0.19.1 on the maintainer's decision. Read against the vendored
0.19.1 bundles:

- No network client, subprocess, environment access, `eval`, telemetry, runtime
  dependency or install script was added. The client calls two same-origin
  routes, `./api/dsh-rewind/preview` and `./api/dsh-rewind/candidates`; the
  server registers them with the official `connection.fetch.register`, they
  are read-only, need an attached session, and are refused without the host's
  authentication (checked against the real host).
- Storage changed from per-call snapshots to one checkpoint per user message
  (store format 3: `meta.json`, `checkpoints/`, `versions/`). Snapshots written
  by 0.19.1 are not read; they stay on disk until the session's directory is
  cleaned up. Files changed before the upgrade cannot be restored by rewinding
  to messages sent before it.
- Upstream removed the rescue copies, restore journal and rollback. A restore
  now replaces each file by copy-and-rename and deletes files that did not
  exist at the checkpoint. `rewind-official-runtime-v2` adds the pre-restore
  copies described above; they have no restore command, the files and their
  original paths are in `index.jsonl` of each set.
- Restore still only touches paths recorded for the session's own `write` and
  `edit` calls, skips links, files over 8 MiB and paths whose parent directory
  changed.
- The image refill passes complete attachment references itself, so the client
  is no longer patched. `rewind-cleanup-switch-v1` still applies.
- npm provenance points at tag `v0.22.1`, commit `ef96607a`. Tarball SHA-256
  `c0d0badf…af1e`.
- Published 2026-11-12, the day it was taken, inside the usual two-week wait.
- Checked: unit tests for the copies and the cleanup switch; the host probe on
  the 0.2.2-rc.2 runtime (routes, failed copy keeps files and conversation,
  retry restores, observations refreshed, history retained). Not yet checked in
  the test package: the rewind button and dialog, image refill, the settings
  card, the five new UI languages.

## Re-review (2026-11-20, DSH 0.2.2-rc.5)

0.23.0 replaces 0.22.1. 0.22.2 only pinned the panel position on Firefox; that
client code is included unchanged. Read against the vendored 0.22.1 bundles:

- No network client, subprocess, environment access, `eval`, telemetry, runtime
  dependency or install script was added. Peers and `engines.dsh`
  (`>=0.2.2-rc.1 <0.3.0-0`) are unchanged and cover 0.2.2-rc.5.
- Rewind no longer runs through the hidden `/rewind-plugin` command. The client
  calls three same-origin routes registered with `connection.fetch.register`:
  `GET ./api/dsh-rewind/v1/health`, `POST ./api/dsh-rewind/v1/preview` and
  `POST ./api/dsh-rewind/v1/commit`, plus the existing `candidates`. Commit is
  the first write route: it needs an attached session, a JSON body, and the
  caller's head sequence (`head-changed` otherwise), and runs one rewind per
  session at a time. On the 0.2.2-rc.5 host it is refused without the login
  cookie and from another origin. `/rewind` and `/undo` typed in the composer
  now rewind the conversation only.
- Upstream `commit` appends the conversation marker before restoring files.
  `rewind-official-runtime-v3` restores first and, when a file fails, answers
  an error without the marker, so the message stays available for retry;
  restored files still refresh their observations. The pre-restore copies are
  unchanged. The client shows only a generic "could not be completed" text for
  that error; the file list is in the host log.
- A new `files` commit mode restores files without touching the conversation.
  The bundled client does not offer it.
- Restore paths, the 8 MiB limit, link and parent checks, and the snapshot
  store (format 3) are unchanged; snapshots and `pre-restore/` sets written by
  the 0.22.1 build are read and restored as before. Earlier rewinds stay hidden:
  the client now finds them from the marker events, which 0.22.1 wrote the same
  way, and still hides the old `/rewind-plugin` command rows.
- New client setting `uiOwner` (`auto` by default, not shown in the settings
  card) hides the plugin's buttons when the page sets
  `data-dsh-rewind-claim`. Neither the 0.2.2-rc.5 desktop nor TokenWorks sets
  it, so nothing changes.
- `rewind-cleanup-switch-v1` still applies; only its pinned input changed.
- npm provenance points at tag `v0.23.0`, commit `ea222dc4`. Tarball SHA-256
  `14d43a88…b4f0`. Upstream no longer ships `README.en.md`; the maintained
  `README.md` and `README_EN.md` stay, upstream `README.zh.md` is not vendored.
- Published 2026-11-20, the day it was taken, inside the usual two-week wait;
  taken early on the maintainer's decision.
- Checked: unit tests for the copies and the cleanup switch; the host probe on
  the 0.2.2-rc.5 runtime (unauthenticated, cross-site, stale-head and invalid
  requests refused; failed copy keeps files and conversation; retry restores,
  observations refreshed, history retained); a 0.22.1 snapshot restored by the
  adapted 0.23.0. Not yet checked in the test package: the rewind button and
  dialog, image refill, the error hints, a restore slower than the client's
  8-second wait, the Firefox-only placement fix (not used by the desktop).

## Re-review (2026-12-12, DSH 0.3.0-rc.1)

0.28.0 replaces 0.23.0 for the move to the official DSH 0.3.0-rc.1 core; it
requires `>=0.3.0-rc.1 <0.4.0-0` and cannot run on 0.2.2. Read as
`npm diff --diff=dsh-rewind-plugin@0.23.0 --diff=dsh-rewind-plugin@0.28.0`
(0.24.0 through 0.28.0, 34 files) against the vendored 0.23.0, and checked
against the rc.1 source (`bb6cdc38`):

- No network client, subprocess, environment access, `eval`/`Function`,
  `innerHTML`, telemetry, runtime dependency or install script was added.
  Client `fetch` stays on the same four same-origin routes; the only browser
  storage is still the `dsh-rewind.debug` log filter. `node >=24.9.0` was
  dropped from `engines`; the peer `@deepseek-ai/dsh-commands` was removed.
- Routes: unchanged paths (`v1/health`, `v1/preview`, `v1/commit`,
  `candidates`), still registered with `connection.fetch.register`
  (`lib/index.js:1694`). In rc.1 such exact routes are reached only by the
  authenticated owner peer; others get 403 (`ConnectionFetchRoute` in
  `packages/client/connection/src/rpc.ts`). Preview and commit now also accept
  `messageId` instead of `seq` (`lib/index.js:1470`): exactly one of the two,
  resolved to the newest user message with that id in the attached session.
- Commands: the Host no longer registers `/rewind`, `/undo` or
  `/snapshot-auto-cleanup`. `/rewind` and `/undo` are client command
  contributions (`commandUi.register`, `lib/client.js:2808`) that open the
  message picker and then the same mode dialog as the button, so they can now
  restore files too; they step aside when the Host catalog (`remote.commands.list`,
  read-only) already has a command with that name. The cleanup command is
  gone; cleanup is set only in the settings card. The client also provides a
  page service `dshRewind` (`lib/client.js:2854`) through which another page
  plugin can open the dialog or hide the buttons; it cannot commit by itself.
- File tracking: `apply_patch` is now tracked like `write`/`edit`; paths come
  from the patch headers (`Add/Update/Delete File`, `Move to`,
  `lib/index.js:1327`) and go through the same `fs.resolve` and
  `processPathFromHostPath` checks before a snapshot is taken. Calls that run on
  another execution host (`exec.host`, e.g. SSH) are skipped
  (`lib/index.js:1364`). Restore code (`restoreAfter`, `parentStillMatches`,
  `isUnsafeTarget`, the 8 MiB limit) is byte-identical to 0.23.0; only the
  whole-session clear was removed.
- Snapshots: store format 3 and the session format check are unchanged
  (`CURRENT_STORE_VERSION = 3`; DSH session format is 4 in both 0.2.2-rc.5 and
  0.3.0-rc.1), so checkpoints and `pre-restore/` sets written by the 0.23.0
  build should load. Not run here: executing the 0.23.0 tarball to write a
  fresh fixture was not done; check with a real profile.
- Auto-cleanup: the 24-hour sweep state file
  (`snapshot-cleanup-last-sweep.json`) and `autoSweepIntervalMs` are gone; the
  sweep runs once per plugin activation when enabled.
- Upstream `commit` still appends the marker before restoring files
  (`lib/index.js:1194`); `rewind-official-runtime-v4` keeps the restore-first
  order with the new `readLog`/`messageId` code. The 11-26 hardening still
  applies unchanged (upstream restore and prune code is identical); its three
  replacements for the removed `/snapshot-auto-cleanup run` were dropped.
- Client host interfaces checked in rc.1: slots `conversation.chat.node`
  (official `steering` row, priority 0), the new list slot
  `conversation.chat.user-actions` (the user-row button moved here; rc.1 wraps
  each entry in `[data-slot-item]`) and `conversation.session.header.actions`;
  DOM hooks `[data-composer-input]`, `[data-composer-card]`,
  `[data-conversation-session]` (now used to find the composer of the right
  session), `[data-pending-steering]`, `[data-message-attachments]`, all present
  in rc.1. No CSS Modules class selectors are used, so the rc.1 class-name
  change does not affect it. The Firefox placement code and CSS anchor
  positioning were replaced by script positioning.
- `uiOwner`/`data-dsh-rewind-claim` behave as before; TokenWorks sets neither.
- npm provenance points at tag `v0.28.0`, commit `1d6a9cad` (GitHub Actions
  `publish.yml`). Tarball SHA-256 `124dfe51…9f69`.
- Published 2026-12-12, the day it was taken, inside the usual two-week wait;
  0.26.0 (2026-12-01) is the newest version outside it but still targets
  DSH 0.2.x, so no reviewed-and-waited version supports 0.3.0-rc.1. Taking it
  is left to the maintainer.
- Checked here: unit tests for the adaptation (restore-first order, hardening,
  pre-restore copies, the retirement guard). Not run: the host probe, which
  needs the 0.3.0-rc.1 runtime; its assertions were updated (no Host commands,
  `apply_patch` tracked, `messageId` target, rc.1 login URL). To check in the
  test package: the button now in the official action row, `/rewind` picker
  and dialog with files, pending-message retract, image refill, the settings
  card, a 0.23.0 snapshot restored after the upgrade.

## Security re-review (2026-12-26, DSH 0.3.0-rc.5)

GHSA-25cq-78h3-3hjh (medium, published 2026-12-24) affects every version up to
0.29.0, including the bundled 0.28.0. The plugin copied a file into the
checkpoint store before the host sandbox had decided on the write, so a denied
write outside the workspace still left a copy, and a later rewind could rewrite
or delete that file.

- Fixed here by `rewind-authorized-capture-v1`, a backport of upstream commit
  `26683879`: the pre-touch state stays in memory and is stored only for paths
  the same call reports through `fs/observed`. In rc.5 the official `write`,
  `edit` and `apply_patch` tools emit that event only after a successful
  mutation (`packages/fs/tool-fs/src/mutation-result.ts`, `patch/execute.ts`).
- 0.29.1 was not taken. Since 0.29.0 the store is a prebuilt native binary for
  five platforms, whose source is not in the npm package. It needs its own
  review, signing and packaging work.
- Known limit: checkpoints written by earlier versions are not cleaned. A path
  recorded there by a denied write stays restorable until that session's
  snapshots are pruned (30 days of inactivity by default).
- Checked: the regression test fails without the patch and passes with it;
  restore tests on the rc.5 packages. Not run: the host probe and the real app.
