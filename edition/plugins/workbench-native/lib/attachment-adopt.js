import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from './atomic-write.mjs'

// The official attachment store finds a pasted image or an uploaded file by its content hash under
// <home>/attachments/v1. An import keeps the old tree as a copy under attachments/imports/<source>/,
// where the store never looks, so a session that carried an image failed on its next turn with
// ATTACHMENT_NOT_FOUND. The objects are named by their own hash, which makes merging them safe:
// the same name is the same content, and nothing already in the store is replaced.
const STORES = ['objects', 'file-objects', 'files']
const HASH = /^[a-f0-9]{64}$/
const ADOPTED_MARKER = '.adopted-v1'

async function entries(path) {
  let info
  try { info = await lstat(path) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  // Directory links are never followed, as in the import itself.
  if (!info.isDirectory() || info.isSymbolicLink()) return []
  return readdir(path)
}
async function hashFile(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
async function adopt(source, target, sha256) {
  const info = await lstat(source)
  if (!info.isFile() || info.isSymbolicLink()) return false
  try { await lstat(target); return false } catch (error) { if (error.code !== 'ENOENT') throw error }
  // The store verifies the hash on every read; a damaged copy would only turn "missing" into "corrupt".
  if (await hashFile(source) !== sha256) return false
  await mkdir(dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  try { await copyFile(source, temporary); await rename(temporary, target) }
  finally { await rm(temporary, { force: true }) }
  return true
}

/**
 * Put the attachments of imported sessions where the attachment store reads them.
 * Runs after an import and once at startup, which also repairs imports made by 0.2.201.
 * @param {string} home - current data home.
 * @returns {Promise<number>} number of objects added to the store.
 */
export async function adoptImportedAttachments(home) {
  const imports = join(home, 'attachments', 'imports'), live = join(home, 'attachments', 'v1')
  let adopted = 0
  for (const source of await entries(imports)) {
    const sourceDir = join(imports, source)
    const sourceInfo = await lstat(sourceDir).catch(error => (error.code === 'ENOENT' ? null : Promise.reject(error)))
    if (!sourceInfo || !sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) continue
    const marker = join(sourceDir, ADOPTED_MARKER)
    const markerInfo = await lstat(marker).catch(error => (error.code === 'ENOENT' ? null : Promise.reject(error)))
    if (markerInfo !== null && markerInfo.isFile() && !markerInfo.isSymbolicLink()) continue
    for (const store of STORES) {
      const root = join(sourceDir, 'v1', store)
      for (const prefix of await entries(root)) {
        for (const sha256 of await entries(join(root, prefix))) {
          if (!HASH.test(sha256) || !sha256.startsWith(prefix)) continue
          const from = join(root, prefix, sha256), to = join(live, store, prefix, sha256)
          if (store !== 'files') { if (await adopt(from, to, sha256)) adopted++; continue }
          // files/<prefix>/<hash>/<original name>: one named alias of the object.
          for (const name of await entries(from)) if (await adopt(join(from, name), join(to, name), sha256)) adopted++
        }
      }
    }
    if (markerInfo === null) {
      // 0o666：与改用共享写法之前一样按 umask 定权限。
      await writeFileAtomic(marker, '1\n', { mode: 0o666 })
    }
  }
  return adopted
}
