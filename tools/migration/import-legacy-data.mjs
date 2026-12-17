// Import an offline desktop-017 home into a new, isolated official Desktop home.
import { access, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { load as loadYaml } from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import * as persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import { workspaceDomainSpec } from '@deepseek-ai/dsh-workspace'
import { validateOverrides } from '../../edition/plugins/tokenworks-bootstrap/lib/model-preferences.js'
import { configuredRequestLimit } from '../../edition/plugins/dsh-request-concurrency/lib/index.js'
import { normalizeSkillNames } from '../../edition/plugins/dsh-skill-settings/lib/policy.js'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const shippedDefaultDisabled = JSON.parse(await readFile(new URL('../../edition/distribution.json',import.meta.url),'utf8')).skills
  .filter(skill=>!skill.defaultEnabled).map(skill=>skill.name)
async function exists(file) {
  try { await access(file); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}
async function filesAt(root, entry) {
  const info = await lstat(join(root, entry))
  if (info.isSymbolicLink()) throw Error('Legacy data contains a symbolic link; import refused')
  if (info.isFile()) return [entry]
  if (!info.isDirectory()) throw Error('Legacy data contains a non-file entry; import refused')
  const files = []
  for (const child of await readdir(join(root, entry))) files.push(...await filesAt(root, join(entry, child)))
  return files
}
async function checkAncestors(root, entry) {
  let current = root
  for (const part of entry.split('/')) {
    current = join(current, part)
    if ((await lstat(current)).isSymbolicLink()) throw Error('Legacy data contains a symbolic link; import refused')
  }
}
function preferences(rows) {
  if (!Array.isArray(rows)) throw Error('Legacy profile patch must be a list')
  const transferred = [], retained = []
  const fields = {
    'agent-default-model': { provider: 'string', model: 'string', reasoningEffort: 'string' },
    'tokenworks-guide': { tourSeen: 'boolean' },
    'tokenworks-skins': { skin: 'string' },
    'eduwork-concurrency': { maxConcurrentRequests: 'number', maxParallelSubagents: 'number' },
    'subagent': { maxActiveSubagents: 'number' },
    'chatecnu-skills': { disabled: 'skill-names', enabled: 'skill-names', defaultDisabled: 'skill-names' },
  }
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(row.id)) throw Error('Legacy profile contains an invalid plugin id')
    const permitted = fields[row.id]
    if (!permitted) { retained.push(row.id); continue }
    if (!row.config || typeof row.config !== 'object' || Array.isArray(row.config)
      || Object.entries(row.config).some(([key, value]) => permitted[key] === 'skill-names'
        ? !Array.isArray(value) || value.some(name => typeof name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
        : typeof value !== permitted[key])) throw Error(`Unsupported preferences for ${row.id}`)
    if (['eduwork-concurrency','chatecnu-skills','subagent'].includes(row.id) && !Object.keys(row.config).length) continue
    if (row.id === 'subagent' && (!Number.isSafeInteger(row.config.maxActiveSubagents) || row.config.maxActiveSubagents < 1)) throw Error('Unsupported preferences for subagent')
    // Do not import code locations, plugin activation overrides or login configuration.
    transferred.push({ id: row.id, config: row.id === 'eduwork-concurrency'
      ? { maxConcurrentRequests: configuredRequestLimit(row.config, {}) }
      : row.id === 'chatecnu-skills' ? {
        ...Object.fromEntries(Object.entries(row.config).map(([key,names])=>[key,normalizeSkillNames(names)])),
        defaultDisabled: normalizeSkillNames([...(row.config.defaultDisabled ?? []),...shippedDefaultDisabled]),
      } : row.config })
  }
  return { transferred, retained }
}

/** Copy selected user data after the caller has stopped old and new desktop processes. */
export async function importLegacyData(sourceDirectory, targetDirectory) {
  const source = await realpath(sourceDirectory)
  const target = resolve(targetDirectory)
  const parent = await realpath(dirname(target))
  const fromSource = relative(source, join(parent, basename(target)))
  const outside = fromSource === '..' || fromSource.startsWith(`..${sep}`) || isAbsolute(fromSource)
  if (!fromSource || !outside) throw Error('Import target must be outside the legacy home')
  if (await exists(target)) throw Error('Import target already exists; choose a new isolated directory')
  const patchPath = 'profiles/desktop-017/cordis.patch.yml'
  await checkAncestors(source, patchPath)
  const { transferred, retained } = preferences(loadYaml(await readFile(join(source, patchPath), 'utf8')))
  const selected = ['sessions', patchPath]
  for (const item of ['attachments', 'skills', 'storages/workspace.json', 'tokenworks-models.json']) if (await exists(join(source, item))) selected.push(item)
  for (const item of selected) await checkAncestors(source, item)
  if (selected.includes('tokenworks-models.json')) validateOverrides(JSON.parse(await readFile(join(source, 'tokenworks-models.json'), 'utf8')))
  const files = (await Promise.all(selected.map(entry => filesAt(source, entry)))).flat()
  const backup = await mkdtemp(`${target}.backup-`)
  const hashes = {}
  for (const file of files) {
    const bytes = await readFile(join(source, file))
    hashes[file] = digest(bytes)
    await mkdir(dirname(join(backup, file)), { recursive: true })
    await writeFile(join(backup, file), bytes, { flag: 'wx' })
  }
  // Detect a writer that changed any selected source file during the snapshot.
  const after = (await Promise.all(selected.map(entry => filesAt(source, entry)))).flat()
  if (JSON.stringify(after.sort()) !== JSON.stringify([...files].sort())) throw Error(`Legacy file set changed during backup; backup retained: ${backup}`)
  for (const file of files) if (digest(await readFile(join(source, file))) !== hashes[file]) throw Error(`Legacy data changed during backup; source retained, backup: ${backup}`)
  await writeFile(join(backup, 'backup-manifest.json'), JSON.stringify({ schemaVersion: 1, files: hashes }, null, 2) + '\n')
  const staging = await mkdtemp(`${target}.import-`)
  for (const file of files.filter(file => file !== patchPath)) {
    await mkdir(dirname(join(staging, file)), { recursive: true })
    await copyFile(join(backup, file), join(staging, file))
  }
  const profile = join(staging, 'profiles/desktop')
  await mkdir(profile, { recursive: true })
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify(transferred, null, 2) + '\n')
  const ctx = new Context()
  let sessions = 0, events = 0, workspaces = 0
  try {
    await ctx.plugin(persistence, { root: join(staging, 'sessions') })
    const listed = await ctx.sessionPersistence.list()
    // On POSIX the session store keeps a process lock, session.lock, beside each session's log (Windows uses a named mutex); it is not a session.
    const storedFiles = files.filter(file => file.startsWith('sessions' + sep) && basename(file) !== 'session.lock')
    if (listed.length !== storedFiles.length) throw Error('Legacy sessions require an additional format or generation review')
    for (const entry of listed) {
      const handle = await ctx.sessionPersistence.open(entry.header.id, 'read')
      try { events += (await handle.read()).events.length; sessions++ }
      finally { await handle.close() }
    }
    if (selected.includes('storages/workspace.json')) {
      await ctx.plugin(Storage)
      await ctx.plugin(storageJson, { root: join(staging, 'storages') })
      await ctx.plugin(storageDomain, { backend: 'json' })
      const domain = await ctx.storageDomain.open(workspaceDomainSpec)
      try { workspaces = domain.table('workspaces').size }
      finally { await domain.close() }
    }
  } catch (error) {
    throw Error(`Legacy data validation failed (${error.code ?? error.name}); backup and staged files retained: ${backup}, ${staging}`)
  } finally { await ctx.fiber.dispose() }
  // No existing destination is replaced. Original logs and attachment bytes stay in the backup.
  if (await exists(target)) throw Error('Import target appeared during validation; staged data retained')
  await rename(staging, target)
  return { target, backup, sessions, events, workspaces, copiedFiles: files.length, preferences: transferred.map(row => row.id), retainedPreferences: retained }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error('Usage: import-legacy-data.mjs <closed legacy dsh home> <new isolated home>')
  console.log(JSON.stringify(await importLegacyData(process.argv[2], process.argv[3]), null, 2))
}
