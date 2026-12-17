// 新底座首次启动时在后台自动导入旧会话，师生不用操作。旧数据位置优先取 0.2.109 的记录（109 随包的 tokenworks-bootstrap/lib/migration.js 写的，dev 里已删除），
// 没有记录时按旧版默认位置找。记录文件在用户目录下，内容不可信：只接受旧版数据目录的结构，导入器也会再次检查路径。旧数据只读不改。
import { execFile } from 'node:child_process'
import { lstat, readFile, readdir, rm, statfs, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, win32 } from 'node:path'

export function migrationSourceFile(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'tokenworks-migration', 'source.json')
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'tokenworks-migration', 'source.json')
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'tokenworks-migration', 'source.json')
}

const isDirectory = path => lstat(path).then(row => row.isDirectory(), () => false)

export function parseUninstallRoot(text) { return /--root\s+"([^"]+)"/.exec(text)?.[1] ?? null }

// 旧版安装时写在当前用户注册表里，自选的安装目录也能拿到。用系统目录下的 reg.exe，不走 PATH。
export function queryUninstallRoot(env = process.env) {
  return new Promise(done => execFile(join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'),
    ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\cn.edu.ustc.tokenworks', '/v', 'UninstallString'],
    { windowsHide: true, timeout: 5000, encoding: 'utf8' }, (error, stdout) => done(error ? null : parseUninstallRoot(stdout))))
}

const DATA_DIRECTORIES = ['tokenworks-electron', 'tokenworks-electron-alpha']
const under = root => DATA_DIRECTORIES.map(name => join(root, name, 'dsh'))
const isOldDataHome = path => basename(path) === 'dsh' && DATA_DIRECTORIES.includes(basename(dirname(path)))

// 安装目录可能在别人也能写的公共位置（如 C:\TokenWorks）。自动导入不经用户确认，所以只在安装目录和整个 data 子树
// 都归当前用户所有、且除当前用户、SYSTEM、Administrators（以及只作用于新建子项的 CREATOR OWNER）外没有人能写时才用；
// 检查不了或有任何疑问就跳过，留给设置页手动导入。权限用系统目录下的 PowerShell 读，不走 PATH；路径经环境变量传入。
const TRUSTED_WRITERS = new Set(['S-1-5-18', 'S-1-5-32-544', 'S-1-3-0', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'])
// WriteData|AppendData|WriteExtendedAttributes|DeleteSubdirectoriesAndFiles|WriteAttributes|Delete|ChangePermissions|TakeOwnership|GenericAll|GenericWrite|MaximumAllowed
const WRITE_RIGHTS = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000 | 0x02000000
const MAX_ACL_ITEMS = 5000
const ACL_SCRIPT = `$ErrorActionPreference='Stop'
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$sid=[Security.Principal.SecurityIdentifier]
$items=New-Object Collections.Generic.List[object]
$reparse=$false
$paths=@(Get-Item -LiteralPath $env:TW_ACL_ROOT -Force)
$paths+=@(Get-Item -LiteralPath $env:TW_ACL_DATA -Force)
$paths+=@(Get-ChildItem -LiteralPath $env:TW_ACL_DATA -Recurse -Force -Attributes !ReparsePoint | Select-Object -First ${MAX_ACL_ITEMS + 1})
$paths+=@(Get-ChildItem -LiteralPath $env:TW_ACL_DATA -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1)
foreach($i in $paths){
 if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){$reparse=$true;continue}
 $a=Get-Acl -LiteralPath $i.FullName
 $rules=@($a.GetAccessRules($true,$true,$sid)|ForEach-Object{@{sid=$_.IdentityReference.Value;allow=($_.AccessControlType -eq 'Allow');rights=[int64]$_.FileSystemRights}})
 $items.Add(@{owner=$a.GetOwner($sid).Value;rules=$rules})}
ConvertTo-Json -Depth 6 -Compress @{me=$me;reparse=$reparse;items=$items.ToArray()}`

/** 解析 PowerShell 的输出，判断安装目录及 data 子树是否只有当前用户（和系统管理身份）能写。任何异常都算不可信。 */
export function privateTreeFromAcl(text) {
  try {
    const row = JSON.parse(text)
    const list = value => Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : null
    const items = list(row?.items), me = row?.me
    if (typeof me !== 'string' || !/^S-1-(?:5-21|12-1)-[\d-]+$/.test(me) || row.reparse !== false || !items?.length || items.length > MAX_ACL_ITEMS + 2) return false
    return items.every(item => {
      const rules = item?.rules == null ? [] : list(item.rules)
      if (item?.owner !== me || !rules) return false
      return rules.every(rule => {
        if (typeof rule?.sid !== 'string' || typeof rule.allow !== 'boolean' || !Number.isSafeInteger(rule.rights)) return false
        if (!rule.allow || (rule.rights & WRITE_RIGHTS) === 0) return true
        return rule.sid === me || TRUSTED_WRITERS.has(rule.sid)
      })
    })
  } catch { return false }
}

export function privateInstallTree(root, env = process.env) {
  const system = env.SystemRoot || 'C:\\Windows'
  const powershell = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise(done => execFile(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ACL_SCRIPT],
    { windowsHide: true, timeout: 60000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8',
      env: { ...env, TW_ACL_ROOT: root, TW_ACL_DATA: join(root, 'data') } },
    (error, stdout) => done(!error && privateTreeFromAcl(stdout))))
}

/** 没有升到 0.2.109、因而没有记录的用户：按旧版的默认位置找，依次尝试。 */
export async function defaultDataHomes({ platform = process.platform, env = process.env, home = homedir(), uninstallRoot = queryUninstallRoot, privateTree = privateInstallTree } = {}) {
  if (platform === 'darwin') return under(join(home, 'Library', 'Application Support'))
  if (platform === 'win32') {
    // 旧版默认放在 %LOCALAPPDATA%；移动失败或更早的安装仍在安装目录的 data 下（只在通过上面的权限检查时用）。
    const local = under(env.LOCALAPPDATA || join(home, 'AppData', 'Local'))
    const root = await uninstallRoot(env)
    if (!root || !win32.isAbsolute(root)) return local
    // 前两处已有会话就不必检查安装目录。
    for (const source of local) if (await isDirectory(join(source, 'sessions'))) return local
    return [...local, ...(await privateTree(root, env).catch(() => false) ? under(join(root, 'data')) : [])]
  }
  return under(env.XDG_DATA_HOME || join(home, '.local', 'share'))
}

async function recorded(file) {
  try {
    const record = JSON.parse(await readFile(file, 'utf8'))
    if (record?.schemaVersion !== 1 || record.product !== 'tokenworks' || typeof record.dataHome !== 'string' || !isAbsolute(record.dataHome)) return null
    return { source: record.dataHome, version: typeof record.version === 'string' ? record.version.slice(0, 80) : '' }
  } catch { return null }
}

export async function findMigrationSource({ file = migrationSourceFile(), findDefaults = defaultDataHomes } = {}) {
  const found = await recorded(file)
  if (found && isOldDataHome(found.source) && await isDirectory(join(found.source, 'sessions'))) return found
  for (const source of await findDefaults().catch(() => [])) if (await isDirectory(join(source, 'sessions'))) return { source, version: '' }
  return null
}

async function directorySize(path) {
  const item = await lstat(path).catch(() => null)
  if (!item?.isDirectory()) return item?.isFile() ? item.size : 0
  let total = 0
  for (const name of await readdir(path).catch(() => [])) total += await directorySize(join(path, name))
  return total
}

// 会话有备份、转换后的快照和导入后的文件三份，附件有备份和导入后两份。取不到可用空间时不拦。
export async function enoughSpace(source, targetHome, free = async path => { const row = await statfs(path); return row.bavail * row.bsize }) {
  const needed = await directorySize(join(source, 'sessions')) * 3 + await directorySize(join(source, 'attachments')) * 2 + 512 * 1024 * 1024
  return await free(targetHome).catch(() => Infinity) >= needed
}

// 上次被中断的检查留下的临时目录。已提交的 backup-* 不动。
async function removeUnfinishedScans(targetHome) {
  const root = join(targetHome, 'imports')
  if (!(await lstat(root).catch(() => null))?.isDirectory()) return
  for (const name of await readdir(root)) if (name.startsWith('.staging-')) await rm(join(root, name), { recursive: true, force: true })
}

const MAX_ATTEMPTS = 3
async function readState(path) {
  try { const row = JSON.parse(await readFile(path, 'utf8')); return { attempts: Number.isInteger(row.attempts) ? row.attempts : 0, done: row.done === true } }
  catch { return { attempts: 0, done: false } }
}
const writeState = (path, state) => writeFile(path, JSON.stringify(state), { mode: 0o600 })

async function finishAutoImport(importer, path, state, log) {
  await importer.running
  let job = importer.status()
  if (job.state === 'ready' && job.total === 0) {
    await writeState(path, { ...state, done: true })
    await importer.cancel()
    log('tokenworks-import: nothing to import')
    return
  }
  if (job.state === 'ready') { importer.start(job.id); await importer.running; job = importer.status() }
  // 只有走完才不再尝试：中途关闭或检查失败，下次启动继续，已导入的会话按记录跳过。
  if (job.state === 'complete') await writeState(path, { ...state, done: true })
  log(`tokenworks-import: ${job.state} imported=${job.imported} skipped=${job.skipped} failed=${job.failed} excluded=${job.excluded}`)
}

/**
 * 找到旧数据就开始检查并在后台导入，返回时检查已开始。最多尝试三次，每次都会留一份备份，之后只能在设置页手动导入。
 * 返回的 settled 在导入走完或确实没有旧数据时为 true；失败、空间不足或还没走完为 false。清理旧程序要等它为 true。
 */
export async function startAutoImport({ importer, targetHome, file = migrationSourceFile(), findDefaults = defaultDataHomes, hasSpace = enoughSpace, log = () => {} }) {
  const path = join(targetHome, '.tokenworks-migration-import.json'), previous = await readState(path)
  if (previous.done) return { settled: Promise.resolve(true) }
  if (previous.attempts >= MAX_ATTEMPTS) return { settled: Promise.resolve(false) }
  const found = await findMigrationSource({ file, findDefaults })
  if (!found) return { settled: Promise.resolve(true) }
  if (importer.status().state !== 'idle') return { settled: Promise.resolve(false) }
  const state = { attempts: previous.attempts + 1, done: false }
  await writeState(path, state)
  await removeUnfinishedScans(targetHome)
  if (!await hasSpace(found.source, targetHome)) {
    importer.blocked(found.source, '磁盘空间不足，旧会话没有自动导入。清理磁盘后可在此手动导入。')
    log('tokenworks-import: not enough disk space')
    return { settled: Promise.resolve(false) }
  }
  importer.preview(found.source, { auto: true })
  const settled = finishAutoImport(importer, path, state, log).then(async () => (await readState(path)).done,
    error => { log(`tokenworks-import: did not finish: ${error?.code ?? 'error'}`); return false })
  return { settled }
}
