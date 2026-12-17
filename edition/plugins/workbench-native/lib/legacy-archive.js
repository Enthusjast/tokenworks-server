import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// The old version kept its workspace list in <old home>/storages/workspace.json: which sessions each
// workspace shows, and which sessions the user archived. An import that only reads the session files
// brings every conversation back into the sidebar, archived ones included, and re-creates the workspace
// of a conversation whose workspace had been removed. A top-level conversation the old list no longer
// showed (its workspace was removed, or it was taken out of one) is imported but not put back in the
// sidebar. Sub-agent sessions (`origin === 'subagent'`) belong to their parent conversation and are
// never attached to a workspace; forked top-level conversations keep their workspace attachment.
const LIMIT = 16 * 1024 * 1024
const MARKER = '.tokenworks-archive-restore.json'
const SEEN = '.tokenworks-archive-notice.json'
// A run with failures (a conversation was running, a log could not be archived) is retried at most this often.
const MAX_ATTEMPTS = 3
const strings = value => Array.isArray(value) ? value.filter(row => typeof row === 'string' && row) : []

/** Read the old workspace list. The file is user data and is not trusted: anything unexpected yields empty sets. */
export async function readLegacyRegistry(sourceHome) {
  const empty = { archived: new Set(), listed: new Set(), pinned: new Set() }
  try {
    const file = join(sourceHome, 'storages', 'workspace.json'), info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > LIMIT) return empty
    const state = JSON.parse(await readFile(file, 'utf8')), tables = state?.tables?.workspaces
    const listed = new Set()
    if (tables && typeof tables === 'object' && !Array.isArray(tables)) for (const row of Object.values(tables)) for (const id of strings(row?.sessionIds)) listed.add(id)
    return { archived: new Set(strings(state?.global?.archivedSessionIds)), listed, pinned: new Set(strings(state?.global?.pinnedSessionIds)) }
  } catch { return empty }
}

// An old list that names no session at all (missing, damaged, another format) decides nothing.
// Sub-agent child sessions (`origin === 'subagent'`) belong to their parent's sub-agent catalog,
// never to a workspace's top-level `sessionIds` (attaching a blank sub-agent wedges New Session).
const shown = (legacy, header) => header.origin !== 'subagent' && (legacy.listed.size === 0
  ? !legacy.archived.has(header.id)
  : legacy.listed.has(header.id) || (header.parentSession !== undefined && header.parentSession !== null && !legacy.archived.has(header.id)))

/**
 * Put a newly imported session where the old version had it: attached to a workspace when the old
 * sidebar showed it, pinned when it was pinned there, and archived when it was archived.
 * @param header - the session's header in the old data; `id`, `parentSession`, and `origin` are read.
 */
export async function placeImported(legacy, header, { register, archive, pin = async () => {} }) {
  const visible = shown(legacy, header)
  if (visible) await register()
  if (legacy.archived.has(header.id)) await archive()
  // Pinning is a convenience: losing it must not report the session as misplaced.
  else if (visible && legacy.pinned.has(header.id)) await pin().catch(() => {})
}

/** A session met again by a later import stays as the user has it now; only its workspace entry is ensured. */
export async function placeExisting(legacy, header, { register }) {
  if (shown(legacy, header)) await register()
}

/**
 * When the first import ran: the earliest import backup (its staging folder gets its last entry just before
 * the conversations are written), else the ledger. Undefined when neither can be read.
 */
async function importedAt(home) {
  const imports = join(home, 'imports'), times = []
  try {
    for (const row of await readdir(imports, { withFileTypes: true }))
      if (row.isDirectory() && row.name.startsWith('backup-')) times.push((await lstat(join(imports, row.name))).mtimeMs)
  } catch { /* fall back to the ledger */ }
  if (!times.length) try { const info = await lstat(join(imports, 'sessions.json')); times.push(info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs) } catch { return undefined }
  return Math.min(...times)
}

/**
 * One-time repair for imports made by 0.2.201 and 0.2.202, which archived nothing. Sessions the old
 * version had archived are archived again, unless the user went on with them after the import (a
 * message newer than the import): those stay where the user has them. A workspace the import created
 * only for archived sessions is removed from the list (its folder and conversations stay on disk).
 * Runs once per data home.
 * @param lastActivity - time of the user's newest message in a session in milliseconds, undefined when it has none,
 *   null for a session no longer stored (the user deleted it; there is nothing to archive). A session whose log
 *   cannot be read is archived as before.
 * The record keeps running totals and `done`; 0.2.203 wrote it only when finished, without `done`.
 */
export async function restoreLegacyArchive({ home, findSource, registry, cwdOf, lastActivity, log = () => {} }) {
  const marker = join(home, MARKER)
  const prior = { archived: 0, kept: 0, gone: 0, workspaces: 0, attempts: 0 }
  try {
    const row = JSON.parse(await readFile(marker, 'utf8'))
    if (row?.done !== false) return null
    for (const field of Object.keys(prior)) if (Number.isSafeInteger(row[field]) && row[field] >= 0) prior[field] = row[field]
  } catch (error) { if (error.code !== 'ENOENT') return null }
  let ledger
  try { ledger = JSON.parse(await readFile(join(home, 'imports', 'sessions.json'), 'utf8')) } catch { return null }
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) return null
  const source = await findSource()
  if (!source) return null
  const legacy = await readLegacyRegistry(source), since = await importedAt(home)
  const result = { archived: 0, kept: 0, gone: 0, failed: 0, workspaces: 0 }, orphaned = new Set(), reasons = new Map()
  const gone = () => { result.gone++ }
  for (const [key, id] of Object.entries(ledger)) {
    const oldId = key.slice(0, key.lastIndexOf(':'))
    if (typeof id !== 'string' || !legacy.archived.has(oldId)) continue
    if (registry.archivedSessionIds.includes(id)) { if (!legacy.listed.has(oldId)) orphaned.add(id); continue }
    try {
      // Without a known import time nothing can be told apart, and the session is archived as before;
      // so is a session whose log cannot be read.
      let last
      try { last = await lastActivity(id) } catch { last = undefined }
      if (last === null) { gone(); continue }
      if (since !== undefined && last !== undefined && last > since) { result.kept++; continue }
      if (!legacy.listed.has(oldId)) orphaned.add(id)
      await registry.archiveSession(id); result.archived++
    } catch (error) {
      if (error?.name === 'WorkspaceUnknownSessionError') { gone(); continue }
      result.failed++
      const reason = String(error?.name ?? error?.code ?? 'error').replace(/[^\w-]/g, '').slice(0, 40) || 'error'
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
    }
  }
  // Only a workspace whose every conversation was archived out of a removed workspace is taken off the list.
  const checked = new Set()
  for (const id of orphaned) {
    try {
      const cwd = await cwdOf(id)
      if (!cwd || checked.has(cwd)) continue
      checked.add(cwd)
      const workspace = await registry.resolveByPath(cwd), archivedNow = registry.archivedSessionIds
      if (!workspace || workspace.sessionIds.length === 0) continue
      if (workspace.sessionIds.every(row => orphaned.has(row) && archivedNow.includes(row)) && await registry.delete(workspace.id)) result.workspaces++
    } catch { /* the workspace stays listed */ }
  }
  // Without a failure the work is done; with one (a conversation was running) the next start tries again, up to
  // MAX_ATTEMPTS runs. The counts add up over runs, so the notice names every conversation archived.
  const attempts = prior.attempts + 1, done = result.failed === 0 || attempts >= MAX_ATTEMPTS
  await writeFile(marker, JSON.stringify({ schemaVersion: 1, done, attempts, failed: result.failed,
    archived: prior.archived + result.archived, kept: prior.kept + result.kept, gone: prior.gone + result.gone,
    workspaces: prior.workspaces + result.workspaces }) + '\n', 'utf8').catch(() => {})
  const why = reasons.size ? ` (${[...reasons].map(([name, n]) => `${name}=${n}`).join(' ')})` : ''
  log(`tokenworks-import: archive restored=${result.archived} kept=${result.kept} gone=${result.gone} failed=${result.failed}${why} workspaces=${result.workspaces}`)
  return result
}

/**
 * The count of conversations the repair archived (0.2.203 wrote the same record), until the user has
 * seen it once.
 * @returns {{pending():Promise<number>, acknowledge():Promise<void>}}
 */
export function archiveNotice({ home }) {
  const read = async name => { try { return JSON.parse(await readFile(join(home, name), 'utf8')) } catch { return null } }
  const pending = async () => {
    const [row, seen] = await Promise.all([read(MARKER), read(SEEN)])
    // Told once the repair is finished, with the total of every run.
    if (row?.done === false) return 0
    const archived = Number.isSafeInteger(row?.archived) && row.archived > 0 ? row.archived : 0
    return archived > 0 && seen?.archived !== archived ? archived : 0
  }
  return {
    pending,
    /** @param shown - the count the user was shown; a different count (written since) stays pending. */
    async acknowledge(shown) {
      const archived = await pending()
      if (archived > 0 && archived === shown) await writeFile(join(home, SEEN), JSON.stringify({ archived }) + '\n', { mode: 0o600 })
    },
  }
}

/**
 * Detach any `origin === 'subagent'` session that an earlier import (0.2.201–0.2.206) or bootstrap
 * attached to a workspace's `sessionIds`. Sub-agent logs stay on disk and in their parent session's
 * catalog; only the stray top-level workspace membership is removed so `uiWorkspace` never picks a
 * blank sub-agent as a reusable New Session target.
 */
export async function detachSubagentSessions({ registry, persistence, sessions, signal, log = () => {} }) {
  const candidateIds = new Set()
  for (const ws of registry.list()) for (const id of ws.sessionIds) candidateIds.add(id)
  if (candidateIds.size === 0 || signal?.aborted) return { detached: 0, failed: 0 }
  const subagents = new Set()
  for (const live of sessions?.list?.() ?? []) {
    if (live?.header?.origin === 'subagent' && candidateIds.has(live.header.id)) subagents.add(live.header.id)
  }
  const stored = await persistence.list(signal ? { signal } : undefined)
  if (signal?.aborted) return { detached: 0, failed: 0 }
  for (const row of stored) {
    if (row?.header?.origin === 'subagent' && candidateIds.has(row.header.id)) subagents.add(row.header.id)
  }
  if (subagents.size === 0) return { detached: 0, failed: 0 }
  let detached = 0, failed = 0
  for (const ws of registry.list()) {
    for (const id of [...ws.sessionIds]) {
      if (!subagents.has(id)) continue
      if (signal?.aborted) return { detached, failed }
      try { await ws.detachSession(id); detached++ } catch {
        if (signal?.aborted) return { detached, failed }
        failed++
      }
    }
  }
  if (signal?.aborted) return { detached, failed }
  if (detached > 0 || failed > 0) log(`tokenworks-import: subagents detached=${detached}${failed ? ` failed=${failed}` : ''}`)
  return { detached, failed }
}
