// doctor / version（§6.1、§9.2）：环境自检；`--verify` 按 share/manifest.json 逐文件核对安装目录。
// 每项检查带分组（install / runtime / network / identity / update）与稳定的 id；`--json` 输出结构化结果。
import { spawnSync } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { readConfig, trustedCa } from '../config.mjs'
import { EXIT } from '../errors.mjs'
import { probeIndex } from '../host-client.mjs'
import { readInstanceLock } from '../lock.mjs'
import { DATA_SCHEMA_VERSION, journalSchemaVersion, readMigrationJournal } from '../migrations.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { requiredFiles, resolve } from '../paths.mjs'
import { pidIdentity } from '../pid-identity.mjs'
import { findOrphans, orphanPorts } from '../process-tree.mjs'
import { portFree } from '../process.mjs'
import { tokenOf } from '../redact.mjs'
import { accountStatus } from '../session.mjs'
import { componentState, readComponents } from './component.mjs'
import { runProxyChecks } from './proxy.mjs'
import { readState, runningState } from '../state.mjs'
import { SWITCHED_PHASES, readUpdateJournal } from '../update-journal.mjs'
import { verifyPackageTree } from '../verify-package.mjs'

export const DOCTOR_GROUPS = Object.freeze(['install', 'runtime', 'network', 'identity', 'update'])
/** requiredFiles 的固定顺序对应的检查 id。 */
const REQUIRED_IDS = Object.freeze(['supervisor-bin', 'dsh-bin', 'campus-package', 'policy-file', 'runtime-patch', 'build-info'])

/** 无头服务器上 Chrome for Testing 常缺的系统库 → Debian/Ubuntu 包名（只给提示，不替用户装）。 */
const PACKAGE_HINTS = {
  'libnss3.so': 'libnss3', 'libnspr4.so': 'libnspr4', 'libatk-1.0.so.0': 'libatk1.0-0', 'libatk-bridge-2.0.so.0': 'libatk-bridge2.0-0',
  'libcups.so.2': 'libcups2', 'libdrm.so.2': 'libdrm2', 'libgbm.so.1': 'libgbm1', 'libasound.so.2': 'libasound2',
  'libpango-1.0.so.0': 'libpango-1.0-0', 'libcairo.so.2': 'libcairo2', 'libxkbcommon.so.0': 'libxkbcommon0',
  'libXcomposite.so.1': 'libxcomposite1', 'libXdamage.so.1': 'libxdamage1', 'libXfixes.so.3': 'libxfixes3',
  'libXrandr.so.2': 'libxrandr2', 'libgtk-3.so.0': 'libgtk-3-0',
}

const isLoopback = host => host === '127.0.0.1' || host === '::1'

async function exists(file) {
  try { await stat(file); return true } catch { return false }
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return undefined }
}

/** 版本信息（version、doctor、update 共用）。 */
export async function versions(layout) {
  const build = (await readJson(layout.buildFile)) ?? {}
  const dsh = (await readJson(layout.dshPackage)) ?? {}
  let node = 'unknown'
  if (layout.node !== null && await exists(layout.node)) {
    const result = spawnSync(layout.node, ['--version'], { encoding: 'utf8' })
    if (result.status === 0) node = result.stdout.trim()
  }
  return {
    version: typeof build.version === 'string' ? build.version : 'unknown',
    dshVersion: typeof build.dshVersion === 'string' ? build.dshVersion : (typeof dsh.version === 'string' ? dsh.version : 'unknown'),
    node,
    nodeExpected: typeof build.node === 'string' ? build.node : undefined,
    dshPackageVersion: typeof dsh.version === 'string' ? dsh.version : undefined,
  }
}

export async function version(args = []) {
  const options = parseMachineOptions(args)
  const layout = resolve()
  if (layout.versionRoot === null) { process.stderr.write('tokenworks: 没有找到安装目录。\n'); return EXIT.notFound }
  const info = await versions(layout)
  if (options.json === true) {
    emitJson({ ok: true, version: info.version, dshVersion: info.dshVersion, node: info.node, nodeExpected: info.nodeExpected ?? null, installRoot: layout.versionRoot })
    return EXIT.ok
  }
  out(`Runtime ${info.version}`)
  out(`DSH ${info.dshVersion}`)
  out(`Node ${info.node}`)
  out(`安装目录 ${layout.versionRoot}`)
  return EXIT.ok
}

/** 退出码：0 全部通过；1 有检查没通过。 */
export async function doctor(args) {
  const options = parseMachineOptions(args, { booleans: ['verify'] })
  const layout = resolve()
  const results = []
  const check = (group, id, label, ok, detail = '', level = 'fail') => {
    results.push({ group, id, label, ok, level: ok ? (level === 'warn' ? 'warn' : 'ok') : 'fail', detail })
    return ok
  }

  if (layout.versionRoot === null) {
    check('install', 'install-root', '安装目录', false, `${layout.current} 不存在；先运行安装脚本`)
  } else {
    check('install', 'install-root', '安装目录', true, layout.versionRoot)
    const required = requiredFiles(layout)
    for (let index = 0; index < required.length; index++) {
      const [label, file] = required[index]
      if (file === null) continue
      check('install', REQUIRED_IDS[index] ?? `required-${index}`, label, await exists(file), file)
    }
  }

  const info = await versions(layout)
  check('install', 'version-info', '版本信息', info.version !== 'unknown', `Runtime ${info.version}，DSH ${info.dshVersion}，Node ${info.node}`)
  // 只有清单明确拆出的组件才允许缺省；未拆包的旧版本仍须提供原来的运行文件。
  const absent = new Set()
  if (layout.versionRoot !== null) {
    const components = await readComponents(layout.versionRoot)
    for (const entry of components?.components ?? []) {
      const state = await componentState(layout.versionRoot, entry)
      if (state.files === state.expected) check('install', `component-${entry.id}`, `组件 ${entry.title}`, true, `${entry.id} 已安装`)
      else if (state.files > 0) check('install', `component-${entry.id}`, `组件 ${entry.title}`, false, `${entry.id} 只装了 ${state.files}/${state.expected} 个文件；tokenworks component install ${entry.id} 重装`)
      else {
        absent.add(entry.id)
        check('install', `component-${entry.id}`, `组件 ${entry.title}`, true, `${entry.id} 没有安装；tokenworks component install ${entry.id}`, 'warn')
      }
    }
  }
  if (info.nodeExpected !== undefined && info.node !== 'unknown') {
    check('install', 'bundled-node', '自带 Node', info.node === `v${info.nodeExpected}`, `期望 v${info.nodeExpected}，实际 ${info.node}`)
  }
  if (info.dshPackageVersion !== undefined) {
    check('install', 'dsh-version', 'DSH 版本一致', info.dshPackageVersion === info.dshVersion, `构建信息 ${info.dshVersion}，包 ${info.dshPackageVersion}`)
  }

  for (const [id, label, directory] of [['data-dir', '数据目录', layout.dataHome], ['state-dir', '状态目录', layout.stateHome]]) {
    if (!(await exists(directory))) { check('runtime', id, label, true, `${directory}（尚未创建）`, 'warn'); continue }
    const mode = (await stat(directory)).mode & 0o777
    check('runtime', id, label, mode === 0o700, `${directory} 权限 ${mode.toString(8)}（应为 700）`)
  }
  const state = await readState(layout)
  if (state !== null) {
    const mode = (await stat(layout.stateFile)).mode & 0o777
    check('runtime', 'state-file-mode', '状态文件权限', mode === 0o600, `${layout.stateFile} 权限 ${mode.toString(8)}（应为 600）`)
  }

  const config = await readConfig(layout)
  const { running, state: current, verified } = await runningState(layout)
  const ready = running && (current.phase ?? 'ready') === 'ready'
  if (running) {
    check('runtime', 'process', '进程', true, `运行中（PID ${current.pid}，${current.baseURL}）`)
    if (!ready) check('runtime', 'readiness', '就绪', false, `阶段 ${current.phase}；看 ${layout.logFile}`)
    else {
      check('runtime', 'readiness', '就绪', true, `阶段 ${current.phase ?? 'ready'}`)
      if (current.checks?.configuration === false) check('identity', 'school-configuration', '学校登录配置', true, '还没有下发；在 Web 界面里下载，或 tokenworks config import <文件>', 'warn')
    }
  } else if (state?.exitCode !== undefined && state.exitCode !== null) check('runtime', 'process', '进程', true, `未运行，上次退出码 ${state.exitCode}`, 'warn')
  else check('runtime', 'process', '进程', true, '未运行', 'warn')
  // 状态文件里的 PID 现在是别的进程（PID 复用）：按未运行处理，stop 不会向它发信号。
  if (!running && state !== null && Number.isInteger(state.pid) && pidIdentity(state.pid) !== null) {
    check('runtime', 'pid-reuse', '状态文件', true, `PID ${state.pid} 现在是别的进程${verified === 'heuristic' ? '（旧格式状态，按命令行判断）' : '（PID 复用）'}；已按未运行处理`, 'warn')
  }
  const holder = await readInstanceLock(layout)
  if (holder !== null) {
    check('runtime', 'instance-lock', '实例锁', running, running ? `PID ${holder.pid} 持有（${holder.command || holder.role}）` : `PID ${holder.pid} 持有实例锁，但状态文件说没在运行（监督进程正在启动？）`, running ? 'fail' : 'warn')
  } else if (running && verified === 'identity') check('runtime', 'instance-lock', '实例锁', false, '状态文件说在运行，但没有监督进程持有实例锁')
  else check('runtime', 'instance-lock', '实例锁', true, '空闲')

  // 网络：监听地址、对外地址、TLS、端口与（运行时的）Web 首页。
  if (!isLoopback(config.host)) check('network', 'listen-address', '监听地址', true, `${config.host} 不是本机回环地址；确认这是你要的（§8.1）`, 'warn')
  else check('network', 'listen-address', '监听地址', true, `${config.host}:${config.port}`)
  if (config.publicUrl !== null) check('network', 'public-url', '对外地址', true, `${config.publicUrl}（自备反向代理）`)
  const ca = await trustedCa(config).catch(error => error)
  if (config.tls !== null) check('network', 'tls', 'TLS', typeof ca === 'string', typeof ca === 'string' ? '证书可读' : ca.message)
  if (!running) {
    // 状态文件丢了或已过期、进程还在：按端口找本实例的孤儿 Runtime。
    const orphans = findOrphans(layout, orphanPorts(config, state))
    if (orphans.length > 0) {
      check('network', 'orphans', '孤儿 Runtime', false, `本实例的 Runtime 进程还在监听（PID ${orphans.map(identity => identity.pid).join('、')}），状态文件已丢；tokenworks stop 清理`)
    } else check('network', 'port', '端口', await portFree(config.port, config.host), `${config.host}:${config.port} 空闲`)
  } else if (ready) {
    const reachable = await probeIndex({ baseURL: current.baseURL, token: tokenOf(current.launchURL), ca: typeof ca === 'string' ? ca : undefined })
    check('network', 'http', 'Web 首页', reachable, reachable ? `${current.baseURL} 可达` : `${current.baseURL} 带 token 取不到首页`)
    // 配了对外地址（自备反代）就顺手跑一遍反代检查：Host 头、Origin、WebSocket、Cookie、TLS、学校登录回调地址。
    if (config.publicUrl !== null && typeof current.launchURL === 'string') {
      const items = await runProxyChecks({
        layout, config, state: current, target: new URL(config.publicUrl), ca: typeof ca === 'string' ? ca : undefined,
        token: tokenOf(current.launchURL),
      }).catch(error => [{ label: '反向代理', ok: false, level: 'fail', detail: error?.message ?? String(error) }])
      const failed = items.filter(item => !item.ok)
      const warned = items.filter(item => item.ok && item.level === 'warn')
      check('network', 'proxy', '反向代理', failed.length === 0,
        failed.length > 0 ? failed.map(item => `${item.label}：${item.detail}`).join('；')
          : warned.length > 0 ? `${warned.map(item => item.label).join('、')}有提示；tokenworks proxy-check 看详情` : `${config.publicUrl} 各项通过`,
        failed.length > 0 ? 'fail' : warned.length > 0 ? 'warn' : 'ok')
    }
  }

  // 身份：学校账号与手机远程口令文件。
  if (ready) {
    const account = await accountStatus(layout)
    if (account === null) check('identity', 'account', '学校账号', true, '连不上 Host，账号状态未知', 'warn')
    else if (account.state === 'connected') check('identity', 'account', '学校账号', true, `已登录：${account.userName ?? account.profileId}${account.credentialReady ? '' : '（模型凭据未就绪）'}`)
    else check('identity', 'account', '学校账号', true, '未登录（tokenworks login）', 'warn')
  }
  if (config.remotePassphraseFile !== null) {
    if (!(await exists(config.remotePassphraseFile))) check('identity', 'remote-passphrase-file', '远程口令文件', false, `${config.remotePassphraseFile} 不存在`)
    else {
      const mode = (await stat(config.remotePassphraseFile)).mode & 0o777
      check('identity', 'remote-passphrase-file', '远程口令文件权限', mode === 0o600, `${config.remotePassphraseFile} 权限 ${mode.toString(8)}（应为 600）`)
    }
  }

  if (!absent.has('office') && layout.primaryRuntime !== null) {
    const python = path.join(layout.primaryRuntime, 'dependencies', 'python', 'bin', 'python3')
    const officeNode = path.join(layout.primaryRuntime, 'dependencies', 'node', 'bin', 'node')
    check('runtime', 'office-python', 'Office Python', await exists(python), python)
    check('runtime', 'office-node', 'Office Node', await exists(officeNode), officeNode)
  }

  if (layout.mediaBrowser !== null && await exists(layout.mediaBrowser)) {
    const ldd = spawnSync('ldd', [layout.mediaBrowser], { encoding: 'utf8' })
    if (ldd.status === 0) {
      const missing = ldd.stdout.split('\n').filter(line => line.includes('not found')).map(line => line.trim().split(/\s+/)[0])
      check('runtime', 'media-browser', '媒体浏览器', missing.length === 0, missing.length === 0 ? layout.mediaBrowser
        : `缺系统库：${missing.map(name => `${name}${PACKAGE_HINTS[name] ? `（Debian/Ubuntu：${PACKAGE_HINTS[name]}）` : ''}`).join('、')}`)
    } else check('runtime', 'media-browser', '媒体浏览器', true, `${layout.mediaBrowser}（没有 ldd，跳过系统库检查）`, 'warn')
  } else if (!absent.has('browser') && layout.mediaBrowser !== null) {
    check('runtime', 'media-browser', '媒体浏览器', false, `${layout.mediaBrowser} 不存在；浏览器搜索与网页抓取不可用`)
  }

  const fonts = spawnSync('fc-list', [':lang=zh'], { encoding: 'utf8' })
  if (fonts.error !== undefined) check('runtime', 'fonts', '中文字体', true, '没有 fc-list，无法检查；Office 预览可能缺字', 'warn')
  else if (fonts.stdout.trim().length > 0) check('runtime', 'fonts', '中文字体', true, '已安装')
  else check('runtime', 'fonts', '中文字体', true, '没有中文字体；Office 预览与媒体渲染可能缺字', 'warn')

  // 升级事务：journal 停在中途或回退失败时，这里说明怎么恢复。
  const journal = await readUpdateJournal(layout)
  if (journal === null) check('update', 'update-journal', '升级事务', true, '没有记录')
  else if (journal.phase === 'committed') check('update', 'update-journal', '升级事务', true, `上次升级 ${journal.oldVersion} → ${journal.newVersion} 已完成`)
  else if (journal.phase === 'rolled-back') {
    check('update', 'update-journal', '升级事务', true, `上次从 ${journal.oldVersion} 升到 ${journal.newVersion} 失败，已切回（${journal.rollback?.reason ?? journal.failure?.message ?? '原因未记'}）`, 'warn')
  } else if (journal.phase === 'rollback-failed') {
    check('update', 'update-journal', '升级事务', false, `升级到 ${journal.newVersion} 失败且没能切回（${journal.rollback?.reason ?? '原因未记'}）：手工把 ${layout.current} 指向 ${path.join(layout.prefix, 'versions', journal.oldVersion)}，再 tokenworks restart`)
  } else if (journal.failure?.classification === 'environment') {
    check('update', 'update-journal', '升级事务', true, `${journal.newVersion} 的文件完整，但在当前环境里起不来；已保留该版本，没有屏蔽`, 'warn')
  } else {
    check('update', 'update-journal', '升级事务', true, `上次升级 ${journal.oldVersion} → ${journal.newVersion} 在 ${journal.phase} 阶段中断；tokenworks update 会先${SWITCHED_PHASES.has(journal.phase) ? '切回上一版' : '清掉临时目录再重来'}`, 'warn')
  }
  const blocked = (await readJson(layout.updateFile))?.blocked
  if (Array.isArray(blocked) && blocked.length > 0) {
    check('update', 'blocked-versions', '屏蔽的版本', true, blocked.map(entry => `${entry?.version}（${entry?.reason}）`).join('；'), 'warn')
  }
  const migrations = await readMigrationJournal(layout)
  const schema = journalSchemaVersion(migrations)
  if (schema > DATA_SCHEMA_VERSION) {
    check('update', 'data-schema', '数据迁移', false, `数据在 schema ${schema}，本版本只认到 ${DATA_SCHEMA_VERSION}；升级到匹配的版本，或 tokenworks rollback 还原数据备份`)
  } else if (migrations.failure !== null) {
    check('update', 'data-schema', '数据迁移', false, `上次迁移 ${migrations.failure.kind} 失败：${migrations.failure.message}；tokenworks start 会重试`)
  } else {
    check('update', 'data-schema', '数据迁移', true, `schema ${schema}${schema < DATA_SCHEMA_VERSION ? `（tokenworks start 时迁到 ${DATA_SCHEMA_VERSION}）` : ''}`)
  }

  if (options.verify === true) {
    if (layout.versionRoot === null) check('install', 'manifest-verify', '安装清单核对', false, '没有安装目录')
    else {
      const verified = await verifyPackageTree(layout.versionRoot, { manifestFile: layout.manifestFile }).then(
        result => ({ ok: true, detail: `${result.files} 个文件全部一致` }),
        error => ({ ok: false, detail: error?.message ?? String(error) }),
      )
      check('install', 'manifest-verify', '安装清单核对', verified.ok, verified.detail)
    }
  }

  const healthy = results.every(result => result.ok)
  if (options.json === true) {
    const count = (group, predicate) => results.filter(result => result.group === group && predicate(result)).length
    emitJson({
      ok: true,
      healthy,
      summary: { failed: results.filter(result => !result.ok).length, warnings: results.filter(result => result.ok && result.level === 'warn').length },
      groups: Object.fromEntries(DOCTOR_GROUPS.map(group => [group, {
        ok: count(group, result => !result.ok) === 0,
        failed: count(group, result => !result.ok),
        warnings: count(group, result => result.ok && result.level === 'warn'),
      }])),
      checks: results.map(({ group, id, ok, level, detail }) => ({ group, id, ok, level, detail })),
    })
    return healthy ? EXIT.ok : EXIT.failed
  }
  for (const result of results) {
    const mark = result.ok ? (result.level === 'warn' ? '!' : '✓') : '✗'
    out(`${mark} ${result.label}${result.detail ? `：${result.detail}` : ''}`)
  }
  return healthy ? EXIT.ok : EXIT.failed
}
