// 插件安装与卸载（计划 §11.1）：解析 → 限额下载并核对 sha512 → 安全解包 → 静态检查 → 展示 →
// owner 口令 → lockfile → 装进隔离的 profile 目录（pnpm --ignore-scripts）→ 重启 → 健康检查 → 失败回滚。
// 每一步都走 deps 里的接缝，测试不碰网络也不碰真 Host。
import { mkdir, readdir, realpath, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { extractArchive } from '../archive.mjs'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, err, out } from '../output.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'
import { redact } from '../redact.mjs'
import { hashFile } from '../verify-package.mjs'
import { appendAudit } from './audit.mjs'
import { MAX_EXTRACT_BYTES, MAX_EXTRACT_FILES, MAX_TARBALL_BYTES, findPackageRoot, integrityMatches, toPlainTar } from './download.mjs'
import { readLock, writeLockEntry } from './lock.mjs'
import { addBundle, backupProfile, installedRoot, removeBundle, restoreProfile } from './profile.mjs'
import { isValidPackageName, parsePluginSpec } from './registry.mjs'
import { describeDeclared, describeDetected, inspectTree } from './static-check.mjs'

const USAGE_INSTALL = '用法：tokenworks plugin install <名字>[@<精确版本>] [--yes] [--json]'
const USAGE_REMOVE = '用法：tokenworks plugin remove <名字> [--yes] [--json]'

/** owner 口令没通过时 Host 给的错误码：都记一条 denied，再把 Host 的原话带出去。 */
const OWNER_DENIAL_CODES = new Set(['confirm-rejected', 'confirm-locked', 'confirm-unavailable'])

const lastLine = text => String(text ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''

const auditRecord = (deps, meta, action, outcome, extra = {}) => ({
  time: deps.now().toISOString(),
  action,
  name: meta.name,
  version: meta.version,
  resolved: meta.resolved,
  integrity: meta.integrity,
  user: deps.user(),
  outcome,
  ...extra,
})

/** 第 4 步：把来源、版本、完整性、依赖、权限与文件数摆给人看。 */
function showSummary(say, meta, report) {
  say(`来源：${meta.registry ?? '未知 registry'}${meta.repository === null ? '' : `（仓库：${meta.repository}）`}`)
  say(`版本：${meta.name}@${meta.version}`)
  say(`完整性：${meta.integrity}`)
  const dependencies = Object.entries(meta.dependencies)
  say(`依赖：${dependencies.length === 0 ? '无' : dependencies.map(([name, range]) => `${name}@${range}`).join('、')}`)
  say(`许可：${meta.license ?? '未声明'}`)
  say(`权限（声明）：${describeDeclared(report.permissions.declared)}`)
  say(`权限（检测）：${describeDetected(report.permissions.detected)}`)
  say(`文件：${report.fileCount} 个，${report.totalBytes} 字节`)
  for (const warning of report.warnings) say(`注意：${warning.message}`)
  for (const file of report.native.files) say(`native 模块：${file}`)
}

/** owner 口令核对；被拒就记一条 denied，再把 Host 的原话抛出去。 */
async function confirmOwner(layout, deps, meta) {
  const passphrase = await deps.readSecret('owner 口令：')
  try {
    await deps.verifyOwner(passphrase)
  } catch (error) {
    if (OWNER_DENIAL_CODES.has(error?.code)) {
      await appendAudit(layout, auditRecord(deps, meta, 'denied', 'denied', { reason: error.code }))
    }
    throw error
  }
}

/**
 * 装进 profile 的文件必须和核对过的压缩包逐文件一致。pnpm 是按名字从 registry 再取一次的：
 * 两次取到的东西不能不一样，多出来的文件（包自带的 node_modules 除外）也不行。
 * @param {string} root 装好的包目录
 * @param {{path: string, sha256: string}[]} files 核对过的压缩包里的文件表
 * @returns {Promise<string[]>} 不一致的地方；空数组就是一致
 */
async function fileDrift(root, files) {
  const expected = new Map(files.map(entry => [entry.path, entry.sha256]))
  const problems = []
  const seen = new Set()
  const walk = async (directory, prefix) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (prefix === '' && entry.name === 'node_modules') continue
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) { await walk(path.join(directory, entry.name), relative); continue }
      if (!entry.isFile()) { problems.push(`${relative} 不是普通文件`); continue }
      seen.add(relative)
      const digest = expected.get(relative)
      if (digest === undefined) { problems.push(`${relative} 多出来`); continue }
      if (await hashFile(path.join(directory, entry.name)) !== digest) problems.push(`${relative} 内容不一致`)
    }
  }
  await walk(root, '')
  for (const file of expected.keys()) if (!seen.has(file)) problems.push(`${file} 缺失`)
  return problems
}

/**
 * `tokenworks plugin install <名字>[@<精确版本>] [--yes] [--json]`
 * @param {object} layout
 * @param {string[]} args
 * @param {Record<string, Function>} deps 接缝：resolveMetadata / download / pnpm / readSecret / verifyOwner / confirm / restart / health / user / now
 * @returns {Promise<number>} 退出码
 */
export async function installPlugin(layout, args, deps) {
  const options = parseMachineOptions(args, { booleans: ['yes'] })
  if (options.positional.length !== 1) throw failure('usage', USAGE_INSTALL)
  const requested = parsePluginSpec(options.positional[0])
  const say = options.json === true ? err : out
  const meta = await deps.resolveMetadata(requested)
  const staging = path.join(layout.stateHome, 'plugin-staging', `${meta.name.replace('/', '+')}@${meta.version}`)
  const audit = (action, outcome, extra) => appendAudit(layout, auditRecord(deps, meta, action, outcome, extra))
  try {
    // 第 2 步：限额下载、核对 sha512、安全解包。
    await rm(staging, { recursive: true, force: true })
    await ensurePrivateDir(staging)
    const tree = path.join(staging, 'tree')
    await mkdir(tree, { recursive: true, mode: 0o700 })
    const archive = path.join(staging, 'package.tgz')
    const received = await deps.download(meta.tarball, archive, { maxBytes: MAX_TARBALL_BYTES })
    if (!integrityMatches(received.integrity, meta.integrity)) {
      throw failure('integrity-mismatch', `下载到的压缩包与 registry 声明的 sha512 对不上：${meta.name}@${meta.version}`)
    }
    const tar = await toPlainTar(archive, path.join(staging, 'package.tar'))
    await extractArchive(tar, tree, { maxFiles: MAX_EXTRACT_FILES, maxBytes: MAX_EXTRACT_BYTES, allowedTopLevel: null })

    // 第 3 步：静态检查（不执行任何插件代码）。
    const staged = await inspectTree(await findPackageRoot(tree), { expectedName: meta.name, expectedVersion: meta.version })
    if (!staged.ok) throw failure('plugin-rejected', `静态检查没有通过：${staged.problems.map(problem => problem.message).join('；')}`)

    // 第 4 步：展示。
    showSummary(say, meta, staged)

    // 检测到而没声明的能力：要么 --yes，要么当场确认；非交互又没 --yes 就以退出码 14 结束。
    if (staged.undeclared.length > 0) {
      for (const item of staged.undeclared) err(`未声明的能力：${item.message}`)
      const accepted = await deps.confirm('这些能力没有在 package.json 里声明，仍然安装？', { yes: options.yes === true })
      if (accepted !== true) {
        await audit('denied', 'denied', { reason: 'undeclared-capability' })
        throw failure('plugin-declined', '已取消安装。')
      }
    }

    // 第 5 步：owner 口令；这一步之前不写 lockfile、不动 profile。
    await confirmOwner(layout, deps, meta)

    // 第 6 步：lockfile。
    const previous = (await readLock(layout)).plugins[meta.name] ?? null
    await writeLockEntry(layout, meta.name, {
      version: meta.version,
      resolved: meta.resolved,
      integrity: meta.integrity,
      tarballSha256: received.sha256,
      files: staged.files,
      permissions: staged.permissions,
      installedAt: deps.now().toISOString(),
      installedBy: deps.user(),
    })

    // 第 8 步：装进隔离的 profile 目录；先备份，失败就还原。
    const backup = await backupProfile(layout, meta.name)
    const restore = async () => {
      await restoreProfile(layout, backup)
      await writeLockEntry(layout, meta.name, previous)
    }
    const added = await deps.pnpm(['add', `${meta.name}@${meta.version}`, '--save-exact', '--ignore-scripts'], { cwd: layout.profileDir })
    if (added.code !== 0) {
      await restore()
      await audit('install', 'failed', { reason: `pnpm add 退出码 ${added.code}` })
      throw failure('install-failed', `pnpm add 失败（退出码 ${added.code}）：${redact(lastLine(added.stderr))}`)
    }
    await addBundle(layout, meta.name)
    const installedRootPath = await realpath(installedRoot(layout, meta.name))
    const installed = await inspectTree(installedRootPath, { expectedName: meta.name, expectedVersion: meta.version })
    const checks = { ok: installed.ok, problems: installed.problems.map(problem => problem.id), permissions: installed.permissions }
    if (!installed.ok) {
      await restore()
      await audit('install', 'failed', { reason: 'installed-tree-mismatch', checks })
      throw failure('plugin-rejected', `装进 profile 的树与声明对不上：${installed.problems.map(problem => problem.message).join('；')}`)
    }
    const drift = await fileDrift(installedRootPath, staged.files)
    if (drift.length > 0) {
      await restore()
      await audit('install', 'failed', { reason: 'installed-files-differ', checks })
      throw failure('plugin-rejected', `装进 profile 的文件与核对过的压缩包不一致：${drift.slice(0, 5).join('、')}${drift.length > 5 ? ` 等 ${drift.length} 处` : ''}`)
    }

    // 第 9 步：重启 + 健康检查；不健康就回滚。
    const restarted = await deps.restart() === true
    const healthy = restarted && await deps.health() === true
    if (!healthy) {
      const reason = restarted ? 'health-check-failed' : 'restart-failed'
      await restore()
      await deps.restart()
      await audit('rollback', 'rolled-back', { reason, checks })
      throw failure('plugin-rollback', `${meta.name}@${meta.version} 装上之后 Host 没有恢复健康，已回滚（${reason}）。`)
    }

    // 第 7 步：审计（结果出来了才记，一次安装一条）。
    await audit('install', 'ok', { checks })
    if (options.json === true) {
      emitJson({
        ok: true,
        plugin: {
          name: meta.name,
          version: meta.version,
          resolved: meta.resolved,
          integrity: meta.integrity,
          permissions: staged.permissions,
          files: staged.fileCount,
          bytes: staged.totalBytes,
        },
        restarted,
        healthy,
      })
      return EXIT.ok
    }
    say(`已安装 ${meta.name}@${meta.version}；Host 已重启，健康检查通过。`)
    return EXIT.ok
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * `tokenworks plugin remove <名字> [--yes] [--json]`
 * @param {object} layout
 * @param {string[]} args
 * @param {Record<string, Function>} deps
 * @returns {Promise<number>} 退出码
 */
export async function removePlugin(layout, args, deps) {
  const options = parseMachineOptions(args, { booleans: ['yes'] })
  if (options.positional.length !== 1) throw failure('usage', USAGE_REMOVE)
  const name = options.positional[0]
  if (!isValidPackageName(name)) throw failure('invalid-name', `不是合法的 npm 包名：${name}`)
  const say = options.json === true ? err : out
  const previous = (await readLock(layout)).plugins[name] ?? null
  const present = await stat(installedRoot(layout, name)).then(() => true, () => false)
  if (previous === null && !present) {
    throw failure('not-installed', `没有安装 ${name}；用 tokenworks plugin list 看已装的插件。`, { exit: 1 })
  }
  const meta = { name, version: previous?.version ?? null, resolved: previous?.resolved ?? null, integrity: previous?.integrity ?? null }
  const audit = (action, outcome, extra) => appendAudit(layout, auditRecord(deps, meta, action, outcome, extra))

  await confirmOwner(layout, deps, meta)

  const backup = await backupProfile(layout, name)
  const restore = async () => {
    await restoreProfile(layout, backup)
    await writeLockEntry(layout, name, previous)
  }
  const removed = await deps.pnpm(['remove', name, '--ignore-scripts'], { cwd: layout.profileDir })
  if (removed.code !== 0) {
    await restore()
    await audit('remove', 'failed', { reason: `pnpm remove 退出码 ${removed.code}` })
    throw failure('remove-failed', `pnpm remove 失败（退出码 ${removed.code}）：${redact(lastLine(removed.stderr))}`)
  }
  await removeBundle(layout, name)
  await writeLockEntry(layout, name, null)

  const restarted = await deps.restart() === true
  const healthy = restarted && await deps.health() === true
  if (!healthy) {
    const reason = restarted ? 'health-check-failed' : 'restart-failed'
    await restore()
    await deps.restart()
    await audit('rollback', 'rolled-back', { reason })
    throw failure('plugin-rollback', `卸载 ${name} 之后 Host 没有恢复健康，已回滚（${reason}）。`)
  }
  await audit('remove', 'ok')
  if (options.json === true) {
    emitJson({ ok: true, plugin: { name, version: meta.version }, removed: true, restarted, healthy })
    return EXIT.ok
  }
  say(`已卸载 ${name}；Host 已重启，健康检查通过。`)
  return EXIT.ok
}
