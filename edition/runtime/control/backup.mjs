// 实例备份与恢复（Phase 9 / D）：把一个实例的 data/、state/、config/ 打成 tar.zst，恢复时整目录换掉。
//
// 不变量：
// 1. 恢复前先核对 .sha256——不核对的恢复等于让任何能写备份目录的人往实例里塞任意文件；
// 2. 解包走 extractArchive（只收普通文件与目录、只收这三个前缀），不直接 `tar -x`；
// 3. 换目录是「旧的挪到 *.old、新的挪进来、确认成功再删 *.old」，中途失败把 *.old 挪回来——
//    实例要么是旧数据，要么是新数据，不会是半新半旧；
// 4. 归档里不带 socket 与轮转过的日志（*.sock、runtime.log.*）：它们没有恢复价值，还会把归档撑大。
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { lstat, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { extractArchive } from '../cli/lib/archive.mjs'
import { failure } from '../cli/lib/errors.mjs'
import { validateInstanceId } from './layout.mjs'

/** 备份与恢复覆盖的三个目录（相对实例目录）。 */
const RESTORED = Object.freeze(['data', 'state', 'config'])

const BACKUP_NAME = /-(\d{8}T\d{6}Z)\.tar\.zst$/

function stamp(at) {
  const iso = new Date(at).toISOString()
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`
}

async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function pathExists(target) {
  try { await lstat(target); return true } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false
    throw error
  }
}

function readChecksum(archive) {
  let text
  try { text = readFileSync(`${archive}.sha256`, 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') throw failure('backup-corrupt', `备份缺少校验文件：${path.basename(archive)}.sha256`)
    throw error
  }
  const match = /^([a-f0-9]{64})\s/.exec(text)
  if (match === null) throw failure('backup-corrupt', `备份的校验文件读不懂：${path.basename(archive)}.sha256`)
  return match[1]
}

function failed(result) {
  return result?.error !== undefined && result?.error !== null || result?.status !== 0
}

function detailOf(result) {
  if (result?.error !== undefined && result?.error !== null) return `${result.error.code ?? 'spawn-failed'}: ${result.error.message ?? String(result.error)}`
  const stderr = typeof result?.stderr === 'string' ? result.stderr.trim() : ''
  return stderr.length > 0 ? stderr : `退出码 ${result?.status}`
}

/**
 * @param {ReturnType<import('./layout.mjs').resolveControl>} control
 * @param {object} [options]
 * @param {(command: string, args: string[], options?: object) => any} [options.exec]
 * @param {() => number} [options.now]
 * @param {(from: string, to: string) => Promise<void>} [options.renameImpl] 换目录用的 rename（测试里用来注入故障）
 */
export function createBackup(control, { exec = spawnSync, now = () => Date.now(), renameImpl = rename } = {}) {
  const backupsDir = path.resolve(control.backupsDir)

  /** 备份文件必须落在备份目录里，且是普通文件。 */
  function resolveBackup(file) {
    if (typeof file !== 'string' || file.length === 0) throw failure('no-such-backup', '没有给备份文件')
    const target = path.resolve(backupsDir, file)
    const relative = path.relative(backupsDir, target)
    if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw failure('no-such-backup', '备份文件必须在备份目录里')
    }
    let info
    try { info = lstatSync(target) } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw failure('no-such-backup', `没有这个备份：${file}`)
      throw error
    }
    if (!info.isFile()) throw failure('no-such-backup', `不是备份文件：${file}`)
    return target
  }

  async function swap(dir, staging) {
    const moved = []
    try {
      for (const name of RESTORED) {
        const current = path.join(dir, name)
        const incoming = path.join(staging, name)
        const old = path.join(dir, `${name}.old`)
        await rm(old, { recursive: true, force: true })
        const had = await pathExists(current)
        if (had) await renameImpl(current, old)
        moved.push({ current, old, had })
        if (await pathExists(incoming)) await renameImpl(incoming, current)
        else await mkdir(current, { recursive: true, mode: 0o700 })
      }
    } catch (error) {
      // 中途失败：把已经换进来的新目录挪走，把 *.old 挪回原位。
      for (const entry of moved.reverse()) {
        await rm(entry.current, { recursive: true, force: true }).catch(() => {})
        if (entry.had) await renameImpl(entry.old, entry.current).catch(() => {})
      }
      throw error
    }
    // 换成功了才删旧数据；删不掉也只是多占点磁盘，不影响这次恢复的结果。
    for (const entry of moved) if (entry.had) await rm(entry.old, { recursive: true, force: true }).catch(() => {})
  }

  return {
    async create(instance) {
      const target = control.instance(validateInstanceId(instance?.id))
      // 三个目录先补齐：归档里必须总有这三个根，恢复时才知道该换什么。
      for (const name of RESTORED) await mkdir(path.join(target.dir, name), { recursive: true, mode: 0o700 })
      await mkdir(backupsDir, { recursive: true, mode: 0o700 })
      const file = path.join(backupsDir, `${target.id}-${stamp(now())}.tar.zst`)
      const result = exec('tar', [
        '--zstd', '-cf', file,
        '--exclude=*.sock',
        '--exclude=runtime.log.*',
        '-C', target.dir,
        ...RESTORED,
      ], { encoding: 'utf8' })
      if (failed(result)) {
        await rm(file, { force: true }).catch(() => {})
        throw failure('backup-failed', `备份 ${target.id} 失败：${detailOf(result)}`)
      }
      const info = await stat(file)
      const sha256 = await hashFile(file)
      await writeFile(`${file}.sha256`, `${sha256}  ${path.basename(file)}\n`, { mode: 0o600 })
      return { file, bytes: info.size, sha256 }
    },

    list(instanceId) {
      const id = validateInstanceId(instanceId)
      let entries
      try { entries = readdirSync(backupsDir) } catch (error) {
        if (error?.code === 'ENOENT') return []
        throw error
      }
      const found = []
      for (const entry of entries.sort()) {
        if (!entry.startsWith(`${id}-`) || BACKUP_NAME.test(entry) === false) continue
        const file = path.join(backupsDir, entry)
        let info
        try { info = lstatSync(file) } catch { continue }
        if (!info.isFile()) continue
        // 没有可读校验文件的归档列出来也没用：它恢复不了。
        let sha256
        try { sha256 = readChecksum(file) } catch { continue }
        found.push({ file, bytes: info.size, sha256, createdAt: info.mtimeMs })
      }
      return found.sort((left, right) => left.createdAt - right.createdAt || left.file.localeCompare(right.file))
    },

    async restore(instance, file) {
      const target = control.instance(validateInstanceId(instance?.id))
      const archive = resolveBackup(file)
      const expected = readChecksum(archive)
      const actual = await hashFile(archive)
      if (actual !== expected) {
        throw failure('backup-corrupt', `备份的 SHA-256 对不上：${path.basename(archive)}`)
      }
      const staging = path.join(target.dir, `.restore-${randomUUID()}`)
      await mkdir(staging, { recursive: true, mode: 0o700 })
      let extracted
      try {
        extracted = await extractArchive(archive, staging, { allowedPrefixes: [...RESTORED] })
        await swap(target.dir, staging)
      } catch (error) {
        if (typeof error?.code === 'string' && error.code.startsWith('archive-')) {
          throw failure(error.code, `备份解不开：${error.message}`)
        }
        throw error
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {})
      }
      return { files: extracted.files }
    },
  }
}
