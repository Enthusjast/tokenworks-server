// doctor / version（§6.1）：环境自检；`--verify` 全量核对 manifest.json。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { readConfig } from '../config.mjs'
import { parseOptions } from '../options.mjs'
import { requiredFiles, resolve } from '../paths.mjs'
import { portFree } from '../process.mjs'
import { readState, runningState } from '../state.mjs'

const out = line => process.stdout.write(`${line}\n`)

/** 无头服务器上 Chrome for Testing 常缺的系统库 → Debian/Ubuntu 包名（只给提示，不替用户装）。 */
const PACKAGE_HINTS = {
  'libnss3.so': 'libnss3', 'libnspr4.so': 'libnspr4', 'libatk-1.0.so.0': 'libatk1.0-0', 'libatk-bridge-2.0.so.0': 'libatk-bridge2.0-0',
  'libcups.so.2': 'libcups2', 'libdrm.so.2': 'libdrm2', 'libgbm.so.1': 'libgbm1', 'libasound.so.2': 'libasound2',
  'libpango-1.0.so.0': 'libpango-1.0-0', 'libcairo.so.2': 'libcairo2', 'libxkbcommon.so.0': 'libxkbcommon0',
  'libXcomposite.so.1': 'libxcomposite1', 'libXdamage.so.1': 'libxdamage1', 'libXfixes.so.3': 'libxfixes3',
  'libXrandr.so.2': 'libxrandr2', 'libgtk-3.so.0': 'libgtk-3-0',
}

async function exists(file) {
  try { await stat(file); return true } catch { return false }
}

export async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return undefined }
}

/** 版本信息（version、doctor 共用）。 */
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

export async function version() {
  const layout = resolve()
  if (layout.versionRoot === null) { process.stderr.write('tokenworks: 没有找到安装目录。\n'); return 1 }
  const info = await versions(layout)
  out(`Runtime ${info.version}`)
  out(`DSH ${info.dshVersion}`)
  out(`Node ${info.node}`)
  out(`安装目录 ${layout.versionRoot}`)
  return 0
}

export async function doctor(args) {
  const options = parseOptions(args, { booleans: ['verify'] })
  const layout = resolve()
  const results = []
  const check = (ok, label, detail = '', level = 'fail') => {
    results.push({ ok, label, detail, level })
    return ok
  }

  if (layout.versionRoot === null) {
    check(false, '安装目录', `${layout.current} 不存在；先运行安装脚本`)
  } else {
    check(true, '安装目录', layout.versionRoot)
    for (const [label, file] of requiredFiles(layout)) {
      if (file === null) continue
      check(await exists(file), label, file)
    }
  }

  const info = await versions(layout)
  check(info.version !== 'unknown', '版本信息', `Runtime ${info.version}，DSH ${info.dshVersion}，Node ${info.node}`)
  if (info.nodeExpected !== undefined && info.node !== 'unknown') {
    check(info.node === `v${info.nodeExpected}`, '自带 Node', `期望 v${info.nodeExpected}，实际 ${info.node}`)
  }
  if (info.dshPackageVersion !== undefined) {
    check(info.dshPackageVersion === info.dshVersion, 'DSH 版本一致', `构建信息 ${info.dshVersion}，包 ${info.dshPackageVersion}`)
  }

  for (const [label, directory] of [['数据目录', layout.dataHome], ['状态目录', layout.stateHome]]) {
    if (!(await exists(directory))) { check(true, label, `${directory}（尚未创建）`, 'warn'); continue }
    const mode = (await stat(directory)).mode & 0o777
    check(mode === 0o700, label, `${directory} 权限 ${mode.toString(8)}（应为 700）`)
  }
  const state = await readState(layout)
  if (state !== null) {
    const mode = (await stat(layout.stateFile)).mode & 0o777
    check(mode === 0o600, '状态文件权限', `${layout.stateFile} 权限 ${mode.toString(8)}（应为 600）`)
  }

  const config = await readConfig(layout)
  const { running, state: current } = await runningState(layout)
  if (running) check(true, '进程', `运行中（PID ${current.pid}，${current.baseURL}）`)
  else if (state?.exitCode !== undefined && state.exitCode !== null) check(true, '进程', `未运行，上次退出码 ${state.exitCode}`, 'warn')
  else check(true, '进程', '未运行', 'warn')
  if (!running) {
    check(await portFree(config.port, config.host), '端口', `${config.host}:${config.port} 空闲`)
  }

  const python = path.join(layout.primaryRuntime ?? '', 'dependencies', 'python', 'bin', 'python3')
  const officeNode = path.join(layout.primaryRuntime ?? '', 'dependencies', 'node', 'bin', 'node')
  check(await exists(python), 'Office Python', python)
  check(await exists(officeNode), 'Office Node', officeNode)

  if (layout.mediaBrowser !== null && await exists(layout.mediaBrowser)) {
    const ldd = spawnSync('ldd', [layout.mediaBrowser], { encoding: 'utf8' })
    if (ldd.status === 0) {
      const missing = ldd.stdout.split('\n').filter(line => line.includes('not found')).map(line => line.trim().split(/\s+/)[0])
      check(missing.length === 0, '媒体浏览器', missing.length === 0 ? layout.mediaBrowser
        : `缺系统库：${missing.map(name => `${name}${PACKAGE_HINTS[name] ? `（Debian/Ubuntu：${PACKAGE_HINTS[name]}）` : ''}`).join('、')}`)
    } else check(true, '媒体浏览器', `${layout.mediaBrowser}（没有 ldd，跳过系统库检查）`, 'warn')
  } else check(false, '媒体浏览器', `${layout.mediaBrowser} 不存在；浏览器搜索与网页抓取不可用`)

  const fonts = spawnSync('fc-list', [':lang=zh'], { encoding: 'utf8' })
  if (fonts.error !== undefined) check(true, '中文字体', '没有 fc-list，无法检查；Office 预览可能缺字', 'warn')
  else check(fonts.stdout.trim().length > 0, '中文字体', fonts.stdout.trim().length > 0 ? '已安装' : '没有中文字体；Office 预览与媒体渲染可能缺字', 'warn')

  if (config.remotePassphraseFile !== null) {
    if (!(await exists(config.remotePassphraseFile))) check(false, '远程口令文件', `${config.remotePassphraseFile} 不存在`)
    else {
      const mode = (await stat(config.remotePassphraseFile)).mode & 0o777
      check(mode === 0o600, '远程口令文件权限', `${config.remotePassphraseFile} 权限 ${mode.toString(8)}（应为 600）`)
    }
  }

  if (options.verify === true) {
    const manifest = await readJson(layout.manifestFile)
    if (manifest === undefined || !Array.isArray(manifest.files)) check(false, '安装清单', `${layout.manifestFile} 不可读`)
    else {
      const wrong = []
      for (const entry of manifest.files) {
        const file = path.join(layout.versionRoot, entry.path)
        if (!(await exists(file))) { wrong.push(`${entry.path}（缺失）`); continue }
        if (await hashFile(file) !== entry.sha256) wrong.push(entry.path)
      }
      check(wrong.length === 0, '安装清单核对', wrong.length === 0 ? `${manifest.files.length} 个文件全部一致` : `不一致：${wrong.slice(0, 10).join('、')}${wrong.length > 10 ? ` 等 ${wrong.length} 个` : ''}`)
    }
  }

  for (const result of results) {
    const mark = result.ok ? (result.level === 'warn' ? '!' : '✓') : '✗'
    out(`${mark} ${result.label}${result.detail ? `：${result.detail}` : ''}`)
  }
  return results.every(result => result.ok) ? 0 : 1
}
