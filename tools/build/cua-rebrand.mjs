// 自动电脑操作（CUA）原生助手的学校名称，按 edition/desktop/cua-rebrand.json 应用。
//
//   node tools/build/cua-rebrand.mjs apply <官方检出>          打补丁之后、构建之前：改 Info.plist、InfoPlist.strings 本地化和两个 .csproj
//   node tools/build/cua-rebrand.mjs stamp-app-cast <目录>    补丁里 package-target.ts 在编译 Windows app-cast 助手之后调用
//
// 只改元数据与 Info.plist / InfoPlist.strings 本地化；应用包文件名和权限请求行为在 deepseek.patch 里。每一项先核对官方原值：已是学校值就跳过（同一检出再次构建），
// 既不是官方原值也不是学校值就失败，提醒升级底座时对照官方新版本更新映射文件。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const MARKER = '<!-- TokenWorks: edition/desktop/cua-rebrand.json -->'
const APP_CAST = 'dsh-app-cast-helper'

/** @param {string} [root] 本仓根目录。 */
export function loadMapping(root = ROOT) {
  const mapping = JSON.parse(readFileSync(join(root, 'edition/desktop/cua-rebrand.json'), 'utf8'))
  if (mapping.schemaVersion !== 1) throw new Error(`cua-rebrand: unsupported schemaVersion ${mapping.schemaVersion}`)
  return mapping
}

const escapeXml = value => String(value).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/**
 * 改 plist 里一个字符串键的值。
 * @returns 改写后的文本；已是学校值时原样返回。
 */
export function rebrandPlist(text, { key, upstream, school }, file = 'Info.plist') {
  const pattern = new RegExp(`(<key>${escapeRegExp(key)}</key>\\s*<string>)([^<]*)(</string>)`, 'gu')
  const matches = [...text.matchAll(pattern)]
  if (matches.length !== 1) throw new Error(`cua-rebrand: ${file} has ${matches.length} ${key} entries, expected 1`)
  const current = matches[0][2]
  if (current === escapeXml(school)) return text
  if (current !== escapeXml(upstream)) {
    throw new Error(`cua-rebrand: ${file} ${key} is "${current}", expected upstream "${upstream}"; update edition/desktop/cua-rebrand.json for the new base`)
  }
  return text.replace(pattern, (_, head, _value, tail) => head + escapeXml(school) + tail)
}

/** 学校要写进 Windows 版本信息的四项（MSBuild 属性名）。 */
export function msbuildProperties(mapping) {
  return {
    Product: mapping.displayName,
    AssemblyTitle: mapping.displayName,
    Company: mapping.companyName,
    Copyright: mapping.legalCopyright,
  }
}

/**
 * 在 .csproj 的锚点行后加上版本信息属性。官方自己开始设这些属性时失败，免得两边打架。
 * @returns 改写后的文本；已加过同样的内容时原样返回。
 */
export function rebrandMsbuild(text, { anchor }, mapping, file = 'project') {
  const properties = msbuildProperties(mapping)
  const anchors = text.split(anchor).length - 1
  if (anchors !== 1) throw new Error(`cua-rebrand: ${file} has ${anchors} "${anchor}" lines, expected 1`)
  const line = text.slice(text.lastIndexOf('\n', text.indexOf(anchor)) + 1, text.indexOf(anchor))
  const indent = /^\s*$/u.test(line) ? line : '    '
  const block = [MARKER, ...Object.entries(properties).map(([name, value]) => `<${name}>${escapeXml(value)}</${name}>`)]
    .map(entry => indent + entry).join('\n')
  if (text.includes(MARKER)) {
    if (text.includes(`${anchor}\n${block}\n`) || text.includes(`${anchor}\r\n${block.replace(/\n/gu, '\r\n')}\r\n`)) return text
    throw new Error(`cua-rebrand: ${file} carries a different TokenWorks block; rebuild from a clean official checkout`)
  }
  for (const name of Object.keys(properties)) {
    if (new RegExp(`<${name}[\\s>]`, 'u').test(text)) {
      throw new Error(`cua-rebrand: ${file} now sets <${name}> upstream; review edition/desktop/cua-rebrand.json`)
    }
  }
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  return text.replace(anchor, anchor + newline + block.replace(/\n/gu, newline))
}

const escapeStringsValue = value => String(value).replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')

/** 打补丁之后、构建之前，在官方检出里应用映射。 */
export function applySourceRebrand(upstream, mapping = loadMapping()) {
  const changed = []
  const files = new Map()
  const read = file => files.get(file) ?? readFileSync(join(upstream, file), 'utf8')
  for (const entry of mapping.plist) files.set(entry.file, rebrandPlist(read(entry.file), entry, entry.file))
  for (const entry of mapping.msbuild) files.set(entry.file, rebrandMsbuild(read(entry.file), entry, mapping, entry.file))
  for (const [file, text] of files) {
    if (text === readFileSync(join(upstream, file), 'utf8')) continue
    writeFileSync(join(upstream, file), text)
    changed.push(file)
  }
  for (const localization of mapping.localizations ?? []) {
    const file = join(mapping.localizationRoot, `${localization.language}.lproj`, 'InfoPlist.strings')
    const text = `"CFBundleDisplayName" = "${escapeStringsValue(localization.displayName)}";\n` +
      `"CFBundleName" = "${escapeStringsValue(localization.displayName)}";\n`
    const path = join(upstream, file)
    if (existsSync(path)) {
      if (readFileSync(path, 'utf8') !== text) {
        throw new Error(`cua-rebrand: ${file} differs from the school localization; rebuild from a clean official checkout`)
      }
    } else {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
      changed.push(file)
    }
  }
  return changed
}

/** 从 a.b.c(-pre) 取出 Windows 版本信息要的四段数字。 */
export function versionParts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version)
  if (!match) throw new Error(`cua-rebrand: cannot read version "${version}"`)
  return [Number(match[1]), Number(match[2]), Number(match[3]), 0]
}

/** resedit 是官方打包依赖（app-builder-lib）带的；prepare-desktop-dev 把它链进本仓 node_modules。 */
async function loadResEdit(upstream) {
  try {
    const module = await import('resedit')
    return module.default ?? module
  } catch (error) {
    if (upstream === undefined) throw error
    const desktop = createRequire(join(upstream, 'apps/desktop/package.json'))
    let builder
    try { builder = createRequire(desktop.resolve('app-builder-lib/package.json')) }
    catch { builder = createRequire(createRequire(desktop.resolve('electron-builder/package.json')).resolve('app-builder-lib/package.json')) }
    return builder('resedit')
  }
}

/** 给 PE 文件写入（或改写）版本信息字符串，返回新的文件内容。 */
export function stampVersionResource(ResEdit, bytes, mapping, version) {
  const executable = ResEdit.NtExecutable.from(bytes, { ignoreCert: true })
  const resource = ResEdit.NtExecutableResource.from(executable)
  const info = ResEdit.Resource.VersionInfo.fromEntries(resource.entries)[0] ?? ResEdit.Resource.VersionInfo.createEmpty()
  const [major, minor, patch, build] = versionParts(version)
  const languages = [
    { language: 1033, name: mapping.displayName },
    ...(mapping.localizations ?? []).filter(localization => Number.isInteger(localization.windowsLanguage))
      .map(localization => ({ language: localization.windowsLanguage, name: localization.displayName })),
  ]
  for (const { language, name } of languages) {
    info.setFileVersion(major, minor, patch, build, language)
    info.setProductVersion(major, minor, patch, build, language)
    info.setStringValues({ lang: language, codepage: 1200 }, {
      ProductName: name,
      FileDescription: name,
      CompanyName: mapping.companyName,
      LegalCopyright: mapping.legalCopyright,
      FileVersion: version,
      ProductVersion: version,
    })
  }
  info.outputToResourceEntries(resource.entries)
  resource.outputResource(executable)
  return Buffer.from(executable.generate())
}

/**
 * 编译之后给 app-cast 助手写入版本信息，并把构建记录里的 sha256 改成新文件的值。
 * 只接受与构建记录一致的文件，免得给一个来路不明的 exe 补上「合法」记录。
 * @param directory - native/bin/win32-<arch>
 */
export async function stampAppCast(directory, { mapping = loadMapping(), ResEdit } = {}) {
  const exe = join(directory, `${APP_CAST}.exe`)
  const recordPath = join(directory, `${APP_CAST}.json`)
  const record = JSON.parse(readFileSync(recordPath, 'utf8'))
  const bytes = readFileSync(exe)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (record.sha256 !== sha256) throw new Error(`cua-rebrand: ${exe} differs from its build record; rebuild the helper`)
  const nativeRoot = resolve(directory, '../..')
  const upstream = resolve(nativeRoot, '../../../..')
  const { version } = JSON.parse(readFileSync(join(nativeRoot, '../package.json'), 'utf8'))
  const stamped = stampVersionResource(ResEdit ?? await loadResEdit(upstream), bytes, mapping, version)
  writeFileSync(exe, stamped)
  writeFileSync(recordPath, JSON.stringify({ ...record, sha256: createHash('sha256').update(stamped).digest('hex') }) + '\n')
  return exe
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, target] = process.argv.slice(2)
  if (command === 'apply' && target) {
    const changed = applySourceRebrand(resolve(target))
    console.log(changed.length ? `cua-rebrand: renamed ${changed.join(', ')}` : 'cua-rebrand: already applied')
  } else if (command === 'stamp-app-cast' && target) {
    console.log(`cua-rebrand: stamped ${await stampAppCast(resolve(target))}`)
  } else {
    console.error('Usage: node tools/build/cua-rebrand.mjs apply <official checkout> | stamp-app-cast <native/bin/win32-<arch>>')
    process.exit(2)
  }
}
