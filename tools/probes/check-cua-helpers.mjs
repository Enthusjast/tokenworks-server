// 安装包冒烟：「自动电脑操作」的原生助手都在，名字是学校的（edition/desktop/cua-rebrand.json）。
// 0.3.1、0.3.2 的 Mac 包漏了辅助应用，开关一打开就回滚成“设置未保存”，默认关闭的验收没发现（12-15）。
// Mac 正式版还核对签名和公证票据。Linux 没有 CUA 后端，官方也不挂载，跳过。
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { loadMapping } from '../build/cua-rebrand.mjs'

const MODULES = 'app.asar.unpacked/dsh/node_modules/@deepseek-ai'

/** current.json 选中的辅助应用；缺文件时报出应当放它的目录。 */
export function macHelperApplication(resources, arch = 'arm64', applicationName = loadMapping().applicationName) {
  const directory = join(resources, MODULES, 'dsh-cua-macos/native/bin', `darwin-${arch}`)
  const receipt = join(directory, 'current.json')
  if (!existsSync(receipt)) throw new Error(`CUA helper missing: ${receipt} (tools/build/build-cua-macos-helper.sh did not run)`)
  const { bundle } = JSON.parse(readFileSync(receipt, 'utf8'))
  if (!/^[0-9a-f]{64}$/u.test(bundle ?? '')) throw new Error(`CUA helper receipt names no bundle: ${receipt}`)
  const application = join(directory, bundle, applicationName)
  if (!statSync(join(application, 'Contents/MacOS/dsh-cua-native'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`CUA helper executable missing in ${application}`)
  }
  return application
}

/** 目录下按文件名找出全部同名文件（Windows 助手按架构分子目录）。 */
function findFiles(root, name) {
  if (!existsSync(root)) return []
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name === name).map(entry => join(entry.parentPath, entry.name))
}

/** Windows 三个助手的位置（包目录 → exe 名）。 */
export const WINDOWS_HELPERS = [
  ['dsh-cua-windows/native/bin', 'dsh-cua-windows.exe'],
  ['dsh-cua-animations/native/bin', 'dsh-cua-animator.exe'],
  ['dsh-app-cast/native/bin', 'dsh-app-cast-helper.exe'],
]

/**
 * @param resources - 安装包的 Resources（Mac）或 resources 目录。
 * @param options.signed - Mac 正式版：核对签名与公证票据。
 * @returns 检查过的文件。
 */
export function checkCuaHelpers(resources, { platform = process.platform, signed = false, mapping = loadMapping() } = {}) {
  if (platform === 'darwin') {
    const application = macHelperApplication(resources, 'arm64', mapping.applicationName)
    const plist = join(application, 'Contents/Info.plist')
    const read = key => execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], { encoding: 'utf8' }).trim()
    for (const entry of mapping.plist) {
      if (read(entry.key) !== entry.school) throw new Error(`CUA helper ${entry.key} is "${read(entry.key)}", expected "${entry.school}"`)
    }
    for (const localization of mapping.localizations ?? []) {
      const strings = join(application, 'Contents/Resources', `${localization.language}.lproj/InfoPlist.strings`)
      if (!existsSync(strings)) throw new Error(`CUA helper localization missing: ${strings}`)
      const content = readFileSync(strings, 'utf8')
      if (!content.includes(`"${localization.displayName}"`)) {
        throw new Error(`CUA helper localization ${strings} does not name "${localization.displayName}"`)
      }
    }
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', application], { stdio: 'inherit' })
    if (signed) execFileSync('/usr/bin/xcrun', ['stapler', 'validate', application], { stdio: 'inherit' })
    return [application]
  }
  if (platform === 'win32') {
    const checked = []
    const names = new Set([mapping.displayName, ...(mapping.localizations ?? []).map(localization => localization.displayName)])
    for (const [directory, exe] of WINDOWS_HELPERS) {
      const files = findFiles(join(resources, MODULES, directory), exe)
      if (files.length === 0) throw new Error(`CUA helper missing: ${exe} under ${join(resources, MODULES, directory)}`)
      for (const file of files) {
        const product = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          '[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Item -LiteralPath $env:CUA_HELPER).VersionInfo.ProductName'],
        { encoding: 'utf8', env: { ...process.env, CUA_HELPER: file } }).trim()
        if (!names.has(product)) throw new Error(`CUA helper ${file} product name is "${product}", expected one of ${[...names].join(', ')}`)
        checked.push(file)
      }
    }
    return checked
  }
  return []
}
