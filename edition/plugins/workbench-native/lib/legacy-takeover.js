// 0.2.201 覆盖安装旧版（EduWork 底座）后，在 Windows 上清理旧程序：新版用 electron-builder 安装，登记项和旧版不同，
// 不清理的话「已安装的应用」里会有两个词元工坊。只删旧发行清单里的程序文件；data、config、.env 和用户自己的文件都保留，
// 旧数据是导入来源，也是重装 0.2.109 回退时要用的。只在正式身份上运行，并且要等自动导入结束，
// 因为没升过 0.2.109 的用户要靠旧版的安装登记才能找到 <安装目录>\data 下的旧会话。
import { execFile } from 'node:child_process'
import { lstat, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { queryUninstallRoot } from './migration-source.js'

export const RELEASE_APP_ID = 'cn.edu.ustc.tokenworks'
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\cn.edu.ustc.tokenworks'
// 与旧卸载程序（EduWork dsh-desktop/internal/winsetup）保留的内容一致。
const KEEP = new Set(['data', 'config', '.env', '.env.local'])
// 删除中途失败时，应用标识文件可能已删掉；先写这个标记，下次启动凭发行清单和它继续。全部删完才删它。
const MARKER = '.tokenworks-takeover.json'

const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase()

/** 发行清单列出的顶层名称（小写），只有这些和旧版的 .eduwork-* 临时目录会被删除。 */
export function managedEntries(manifest) {
  const files = manifest?.files
  if (!Array.isArray(files) || files.length === 0) throw Error('invalid release manifest')
  const managed = new Set(['release-manifest.json'])
  for (const file of files) {
    const top = typeof file?.path === 'string' ? file.path.replaceAll('\\', '/').split('/')[0].toLowerCase() : ''
    if (!top || top === '.' || top === '..' || top.includes(':')) throw Error('invalid release manifest path')
    managed.add(top)
  }
  return managed
}

// 旧版快捷方式名：产品名加英文名（「词元工坊 TokenWorks」），更早的版本只用产品名。
export function legacyShortcutNames(app) {
  const clean = name => name.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_') + '.lnk'
  const release = app.releaseName && !app.productName.toLowerCase().includes(app.releaseName.toLowerCase()) ? ` ${app.releaseName}` : ''
  return [...new Set([clean(app.productName + release), clean(app.productName)])]
}

/** 确认目录确实是旧版词元工坊的安装目录。不是就返回 null，什么都不动。 */
export async function loadLegacyApp(root, env = process.env) {
  if (!root || !isAbsolute(root) || dirname(root) === root || (env.USERPROFILE && same(root, env.USERPROFILE))) return null
  try {
    const manifest = JSON.parse(await readFile(join(root, 'RELEASE-MANIFEST.json'), 'utf8'))
    const app = await readFile(join(root, 'resources', 'app', 'eduwork.desktop.json'), 'utf8')
      .catch(() => readFile(join(root, MARKER), 'utf8')).then(JSON.parse)
    if (app?.appId !== RELEASE_APP_ID || app.shell !== 'electron' || typeof app.productName !== 'string' || !app.productName.trim()) return null
    return { root, managed: managedEntries(manifest), productName: app.productName, releaseName: typeof app.releaseName === 'string' ? app.releaseName : '' }
  } catch { return null }
}

// 路径和名称经环境变量传入，不拼进脚本。用 System32 下的 PowerShell，不走 PATH。
// 只用 -Command 跑内联命令，不加载脚本文件，所以不改执行策略，遵守学校或单位的组策略（#39 评审）。
function powershell(script, values, env = process.env) {
  const exe = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((done, fail) => execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...env, ...values }, windowsHide: true, timeout: 30000, encoding: 'utf8' }, (error, stdout) => error ? fail(error) : done(stdout.trim())))
}

const RUNNING = "$ErrorActionPreference='Stop';$r=$env:TW_ROOT.TrimEnd('\\')+'\\';"
  + "@(Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($r,[StringComparison]::OrdinalIgnoreCase) }).Count"
// 新版自己的快捷方式也可能叫「词元工坊.lnk」，所以只删指向旧安装目录的。
const SHORTCUTS = "$ErrorActionPreference='Stop';$r=$env:TW_ROOT.TrimEnd('\\')+'\\';$w=New-Object -ComObject WScript.Shell;$n=0;"
  + "foreach($d in @([Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('Desktop'))){foreach($name in $env:TW_LINKS.Split('|')){"
  + "$p=Join-Path $d $name;if(Test-Path -LiteralPath $p){$t=$w.CreateShortcut($p).TargetPath;"
  + "if($t -and $t.StartsWith($r,[StringComparison]::OrdinalIgnoreCase)){Remove-Item -LiteralPath $p -Force;$n++}}}};$n"

function deleteUninstallKey(env = process.env) {
  return new Promise((done, fail) => execFile(join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), ['delete', UNINSTALL_KEY, '/f'],
    { windowsHide: true, timeout: 5000 }, error => error ? fail(error) : done()))
}

/**
 * 清理旧版程序。中途有文件删不掉（比如旧版还开着）就保留安装登记，下次启动再试；全部删完才删登记和快捷方式。
 * @returns {Promise<'skipped'|'none'|'invalid'|'busy'|'partial'|'done'>}
 */
export async function takeOverLegacyInstall({ env = process.env, platform = process.platform, uninstallRoot = queryUninstallRoot,
  shell = powershell, unregister = deleteUninstallKey, remove = path => rm(path, { recursive: true, force: true }), log = () => {} } = {}) {
  if (platform !== 'win32' || env.TOKENWORKS_APP_ID !== RELEASE_APP_ID) return 'skipped'
  const root = await uninstallRoot(env)
  if (!root) return 'none'
  const app = await loadLegacyApp(root, env)
  if (!app) { log('tokenworks-legacy: registered folder is not an old TokenWorks installation, left as is'); return 'invalid' }
  if (Number(await shell(RUNNING, { TW_ROOT: root }, env)) > 0) { log('tokenworks-legacy: old app is running, will retry'); return 'busy' }
  await writeFile(join(root, MARKER), JSON.stringify({ appId: RELEASE_APP_ID, shell: 'electron', productName: app.productName, releaseName: app.releaseName }))
  let removed = 0, failed = 0
  // 发行清单最后删：它在，下次启动才能认出这个目录。
  const names = (await readdir(root)).sort((a, b) => (a.toLowerCase() === 'release-manifest.json') - (b.toLowerCase() === 'release-manifest.json'))
  for (const name of names) {
    const lower = name.toLowerCase()
    if (KEEP.has(lower) || !(app.managed.has(lower) || lower.startsWith('.eduwork-'))) continue
    if (lower === 'release-manifest.json' && failed) break
    try { await remove(join(root, name)); removed++ } catch { failed++ }
  }
  if (failed) { log(`tokenworks-legacy: removed=${removed} failed=${failed}, will retry`); return 'partial' }
  const shortcuts = Number(await shell(SHORTCUTS, { TW_ROOT: root, TW_LINKS: legacyShortcutNames(app).join('|') }, env)) || 0
  // 登记若已指向别处（期间又装了旧版），就不删。
  const current = await uninstallRoot(env)
  if (current && same(current, root)) await unregister(env)
  await rm(join(root, MARKER), { force: true })
  if ((await lstat(root).catch(() => null))?.isDirectory()) await rmdir(root).catch(() => {}) // 只有空目录才删得掉
  log(`tokenworks-legacy: old program removed entries=${removed} shortcuts=${shortcuts}`)
  return 'done'
}
