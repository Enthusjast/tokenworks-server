#!/usr/bin/env node
// 更新对外安装包入口；不签名、不提交，也不改在线更新清单。
// 可选 <安装文件名>.sha256=<sha256>：新底座安装包另写 static/desktop/stable/<版本>/<安装文件名>.sha256（公开校验文件，
// 与 Windows 更新源同一位置），跳转表格式不变。值应取自 CI 核对过的记录（ci/release-desktop.sh 传入）。
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {downloadRoutes, setDownloadRedirect} from './update-map.mjs'
const [repo, version, ...args] = process.argv.slice(2)
const hashes = new Map()
const specs = args.filter(arg => {
  const match = /^([^=]+)\.sha256=([a-f0-9]{64})$/.exec(arg)
  if (match) hashes.set(match[1], match[2])
  else if (/^[^=]+\.sha256=/.test(arg)) throw Error(`校验值格式不对：${arg}`)
  return !match
})
if (!repo || !/^\d+\.\d+\.\d+$/.test(version ?? '') || !specs.length)
  throw Error('用法：update-downloads.mjs <更新仓库> <正式版本> <安装文件名>=<云盘下载地址>... [<安装文件名>.sha256=<sha256>...]')
const names = {
  [`TokenWorks-${version}-macos-arm64.dmg`]: 'macos',
  [`TokenWorks-${version}-windows-x64-setup.exe`]: 'windows',
  'TokenWorks-Setup.exe': 'windows',
  [`TokenWorks-${version}-x86_64.AppImage`]: 'linux',
  // 新底座（0.2.201 起）的安装包名
  [`TokenWorks-${version}-mac-arm64.dmg`]: 'macos',
  [`TokenWorks-${version}-win-x64.exe`]: 'windows',
  [`TokenWorks-${version}-linux-x86_64.AppImage`]: 'linux',
}
const path = join(repo, 'nginx/tokenworks-updates-map.conf')
let text = readFileSync(path, 'utf8')
const seen = new Set()
for (const spec of specs) {
  const separator = spec.indexOf('=')
  const name = spec.slice(0, separator), link = spec.slice(separator + 1)
  const platform = names[name]
  if (separator < 1 || !platform || seen.has(platform)) throw Error('安装文件名无效或平台重复')
  seen.add(platform)
  text = setDownloadRedirect(text, downloadRoutes[platform], link)
}
const newBase = new Set([`TokenWorks-${version}-mac-arm64.dmg`, `TokenWorks-${version}-win-x64.exe`, `TokenWorks-${version}-linux-x86_64.AppImage`])
const specNames = new Set(specs.map(spec => spec.slice(0, spec.indexOf('='))))
for (const name of hashes.keys()) if (!specNames.has(name) || !newBase.has(name)) throw Error(`校验值不对应本次切换的新底座安装包：${name}`)
// 全部参数通过校验后一次写入；缺少的平台继续指向此前正式安装包。
writeFileSync(path, text)
for (const [name, sha256] of hashes) {
  const directory = join(repo, 'static/desktop/stable', version)
  mkdirSync(directory, {recursive: true})
  writeFileSync(join(directory, `${name}.sha256`), `${sha256}  ${name}\n`)
}
console.log(`固定下载入口更新为 ${version}：${[...seen].join(', ')}`)
