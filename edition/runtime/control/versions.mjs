// 版本库（Phase 9 / D）：一份签名包导入一次，所有实例共享；实例只换 `current` 符号链接。
//
// 不变量：
// 1. 清单与签名先过学校的更新协议（verifiedSoftwareRelease），归档的字节数与 SHA-256 再对一遍清单——
//    签名只证明「这份清单是发行方发的」，归档本身还得是清单说的那一份；
// 2. 不许降级：已导入的版本里最高的一个就是下限，低于它的清单按 rollback 拒绝；
// 3. 解包走 extractArchive，解完还要过 verifyPackageTree（整棵树与包内清单逐字节一致）；
// 4. 换版本只动符号链接：先建临时链接再 rename，实例不会看到「current 不存在」的瞬间。
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { extractArchive } from '../cli/lib/archive.mjs'
import { failure } from '../cli/lib/errors.mjs'
import { verifyPackageTree } from '../cli/lib/verify-package.mjs'
import {
  SOFTWARE_MANIFEST_LIMIT,
  SOFTWARE_SIGNATURE_LIMIT,
  compareSoftwareVersions,
  softwareUpdateSource,
  verifiedSoftwareRelease,
} from '../../shared/software-update-protocol.mjs'

/** 发行包的目标平台与渠道指针清单名（与 CLI 的 update 一致）。 */
const TARGET = 'runtime-linux-x64'
const MANIFEST_NAME = `latest-${TARGET}.json`

const VERSION_NAME = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/

/** 什么都没导入时的版本下限：precedenceVersion 要求一个合法的版本号，不能传 undefined。 */
const VERSION_FLOOR = '0.0.0'

async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function wrap(error, fallbackCode, prefix) {
  if (typeof error?.code === 'string' && error.code.length > 0) return failure(error.code, `${prefix}：${error.message}`)
  return failure(fallbackCode, `${prefix}：${error?.message ?? error}`)
}

/**
 * @param {ReturnType<import('./layout.mjs').resolveControl>} control
 * @param {object} options
 * @param {() => number} [options.now]
 * @param {{baseURL: string, publicKey: string, backupPublicKey?: string|null, distribution: string, channel?: string}} options.publisher
 * @param {(url: string) => Promise<any>} [options.fetchImpl]
 * @param {{update: (id: string, patch: object) => object}} [options.registry] 给了就由 activate/rollback 顺手写版本
 * @param {Function} [options.exec] 预留：导入走 extractArchive，不需要外部命令
 */
export function createVersions(control, { exec = spawnSync, now = () => Date.now(), publisher, fetchImpl = fetch, registry } = {}) {
  void exec
  const versionsDir = control.versionsDir

  function pathFor(version) {
    if (typeof version !== 'string' || !VERSION_NAME.test(version)) {
      throw failure('invalid-version', `版本号不合法：${JSON.stringify(version ?? null)}`)
    }
    return path.join(versionsDir, version)
  }

  function channelOf() {
    return typeof publisher?.channel === 'string' && publisher.channel.length > 0 ? publisher.channel : 'stable'
  }

  function buildSource() {
    const baseURL = String(publisher?.baseURL ?? '').replace(/\/$/, '')
    try {
      return softwareUpdateSource({
        manifestURL: `${baseURL}/${channelOf()}/${MANIFEST_NAME}`,
        publicKey: publisher?.publicKey,
        ...(typeof publisher?.backupPublicKey === 'string' && publisher.backupPublicKey.length > 0
          ? { backupPublicKey: publisher.backupPublicKey }
          : {}),
        distribution: publisher?.distribution,
        target: TARGET,
      })
    } catch (error) {
      throw failure(error?.code ?? 'invalid-source', `更新源配置无效：${error?.message ?? error}`, { details: { code: error?.code ?? null } })
    }
  }

  /** 清单与签名：给文件路径就读文件，给 http(s) 地址就下载。 */
  async function readSource(source, limit, what) {
    if (typeof source !== 'string' || source.length === 0) throw failure('invalid-manifest', `没有给${what}`)
    if (/^https?:\/\//i.test(source)) {
      let response
      try { response = await fetchImpl(source) } catch (error) {
        throw failure('invalid-manifest', `取不到${what}：${error?.message ?? error}`)
      }
      if (response === null || typeof response !== 'object') throw failure('invalid-manifest', `${what}的响应不是对象`)
      if (response.ok === false) throw failure('invalid-manifest', `取不到${what}（HTTP ${response.status ?? '未知'}）`)
      const bytes = typeof response.arrayBuffer === 'function'
        ? Buffer.from(await response.arrayBuffer())
        : Buffer.from(response)
      if (bytes.length > limit) throw failure('oversized-manifest', `${what}超过上限（${limit} 字节）`)
      return bytes
    }
    const info = await stat(source).catch(() => null)
    if (info === null || !info.isFile()) throw failure('invalid-manifest', `读不到${what}：${source}`)
    if (info.size > limit) throw failure('oversized-manifest', `${what}超过上限（${limit} 字节）`)
    return await readFile(source)
  }

  function list() {
    let entries
    try { entries = readdirSync(versionsDir) } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    const found = []
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue
      const version = entry.slice(0, -'.json'.length)
      if (!VERSION_NAME.test(version) || !existsSync(path.join(versionsDir, version))) continue
      let document
      try { document = JSON.parse(readFileSync(path.join(versionsDir, entry), 'utf8')) } catch { continue }
      if (document === null || typeof document !== 'object' || document.version !== version
        || typeof document.importedAt !== 'number' || typeof document.sha256 !== 'string') continue
      found.push({ version, path: path.join(versionsDir, version), importedAt: document.importedAt, sha256: document.sha256 })
    }
    return found.sort((left, right) => left.importedAt - right.importedAt || left.version.localeCompare(right.version))
  }

  /** 已导入的最高版本（版本号序，不是导入时间序）。 */
  function highestImported() {
    const imported = list()
    if (imported.length === 0) return null
    let highest = imported[0]
    for (const entry of imported.slice(1)) {
      let newer
      try { newer = compareSoftwareVersions(entry.version, highest.version) > 0 } catch { newer = entry.importedAt > highest.importedAt }
      if (newer) highest = entry
    }
    return highest.version
  }

  function currentVersionOf(instance) {
    const link = path.join(control.instance(instance.id).prefix, 'current')
    try {
      const target = readlinkSync(link)
      const name = path.basename(target)
      return VERSION_NAME.test(name) ? name : null
    } catch { return null }
  }

  /** 原子换链接：先在同目录建临时链接，再 rename 盖掉 current。 */
  function switchLink(link, target) {
    mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 })
    const temporary = `${link}.${process.pid}.${randomUUID()}.tmp`
    symlinkSync(target, temporary)
    try { renameSync(temporary, link) } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
  }

  return {
    list,

    path: pathFor,

    async import({ archive, manifest, signature } = {}) {
      if (typeof archive !== 'string' || archive.length === 0) throw failure('invalid-artifact', '没有给归档文件')
      const source = buildSource()
      const [body, signed] = await Promise.all([
        readSource(manifest, SOFTWARE_MANIFEST_LIMIT, '更新清单'),
        readSource(signature, SOFTWARE_SIGNATURE_LIMIT, '清单签名'),
      ])
      const highest = highestImported()
      let release
      try {
        release = verifiedSoftwareRelease(body, signed, {
          source,
          selectedChannel: channelOf(),
          // 没有导入过任何版本时用 0.0.0 当地板；降级由 highestVersion 拦（没有就传 null）。
          currentVersion: highest ?? VERSION_FLOOR,
          highestVersion: highest,
          now: now(),
        })
      } catch (error) {
        throw failure(error?.code ?? 'invalid-manifest', `更新清单没有通过校验：${error?.message ?? error}`, { details: { code: error?.code ?? null } })
      }
      if (release.format !== 'runtime-tarball') throw failure('invalid-manifest', `清单里的产物不是 Runtime 包（${release.format}）`)

      const version = release.version
      const target = pathFor(version)
      if (existsSync(target) || existsSync(`${target}.json`)) {
        throw failure('version-exists', `版本 ${version} 已经导入过`, { details: { version } })
      }

      const info = await stat(archive).catch(() => null)
      if (info === null || !info.isFile()) throw failure('invalid-artifact', `读不到归档文件：${archive}`)
      if (info.size !== release.artifact.bytes) {
        throw failure('invalid-artifact', `归档大小与清单不一致（${info.size} ≠ ${release.artifact.bytes}）`, { details: { version } })
      }
      const digest = await hashFile(archive)
      if (digest !== release.artifact.sha256) {
        throw failure('invalid-artifact', '归档的 SHA-256 与清单不一致', { details: { version } })
      }

      await mkdir(target, { recursive: true, mode: 0o755 })
      try {
        // 只认普通文件与目录、不许越界；顶层不限（版本目录的顶层就是 bin/lib/share 这些）。
        await extractArchive(archive, target, { allowedTopLevel: null })
        await verifyPackageTree(target)
      } catch (error) {
        rmSync(target, { recursive: true, force: true })
        throw wrap(error, 'package-invalid', `版本 ${version} 的包不可用`)
      }
      await writeFile(`${target}.json`, `${JSON.stringify({ version, importedAt: now(), sha256: digest }, null, 2)}\n`, { mode: 0o600 })
      return { version }
    },

    activate(instance, version) {
      const target = pathFor(version)
      if (!existsSync(target)) throw failure('no-such-version', `没有导入过版本 ${version}`, { details: { version } })
      const link = path.join(control.instance(instance.id).prefix, 'current')
      const previous = currentVersionOf(instance) ?? instance.version ?? instance.previousVersion ?? null
      switchLink(link, target)
      if (registry !== undefined) registry.update(instance.id, { version, previousVersion: previous })
      return { previous }
    },

    rollback(instance) {
      const previous = instance.previousVersion
      if (typeof previous !== 'string' || previous.length === 0) {
        throw failure('no-previous-version', `实例 ${instance.id} 没有可回退的版本`)
      }
      const target = pathFor(previous)
      if (!existsSync(target)) throw failure('no-such-version', `版本库里没有 ${previous}，回退不了`, { details: { version: previous } })
      switchLink(path.join(control.instance(instance.id).prefix, 'current'), target)
      if (registry !== undefined) registry.update(instance.id, { version: previous, previousVersion: null })
      return { version: previous }
    },
  }
}
