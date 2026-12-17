// Versioned artifacts stay immutable; only these public installer aliases may move.
export const downloadRoutes = {
  macos: '/claude/tokenworks-updates/stable/download/TokenWorks-macos-arm64.dmg',
  windows: '/claude/tokenworks-updates/stable/download/TokenWorks-windows-x64-setup.exe',
  linux: '/claude/tokenworks-updates/stable/download/TokenWorks-linux-x64.AppImage',
}
// 每夜构建版的固定下载入口：主页下载区链接 https://tokenworks.ustc.edu.cn/desktop/nightly/download/<名称>，
// 每次发布 nightly 由 ci/stage-nightly-update.mjs 改指到本次的云盘直链（与正式版入口一样可改，按版本的路径不可改）。
export const nightlyDownloadRoutes = {
  macos: '/claude/tokenworks-updates/desktop/nightly/download/TokenWorks-Nightly-mac-arm64.dmg',
  windows: '/claude/tokenworks-updates/desktop/nightly/download/TokenWorks-Nightly-win-x64.exe',
  linux: '/claude/tokenworks-updates/desktop/nightly/download/TokenWorks-Nightly-linux-x86_64.AppImage',
}
/** 手机 Android 安装包的固定入口（tokenworks.ustc.edu.cn/mobile/android.apk 内部改写到这里），每次发布改指到最新安装包。 */
export const mobileDownloadRoutes = {
  android: '/claude/tokenworks-updates/mobile/download/TokenWorks-Mobile-android.apk',
}
export function setDownloadRedirect(text, route, link) {
  if (![...Object.values(downloadRoutes), ...Object.values(nightlyDownloadRoutes), ...Object.values(mobileDownloadRoutes)].includes(route)) throw Error('不是固定安装包入口')
  const entries = parseUpdateMap(text)
  if (!entries.has(route)) return addImmutableRedirect(text, route, link)
  const next = text.split('\n').map(line => line.trim().startsWith(`${route} `)
    ? `    ${route} ${link};` : line).join('\n')
  parseUpdateMap(next)
  return next
}
export function parseUpdateMap(text) {
  const entries = new Map()
  let opened = false, closed = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (line === 'map $uri $tokenworks_update_redirect {' && !opened) { opened = true; continue }
    if (line === '}' && opened && !closed) { closed = true; continue }
    if (!opened || closed) throw Error('更新跳转表结构无效')
    if (line === 'default "";') continue
    // runtime：无头 Runtime 的包路径 /claude/tokenworks-updates/runtime/<渠道>/<版本>/<文件>（tools/release/runtime-update-source.mjs）。
    const match = /^(\/claude\/tokenworks-updates\/(?:desktop\/nightly|mobile|runtime\/(?:development|stable)|(?:desktop\/)?(?:development|stable))\/[0-9A-Za-z.-]+\/[0-9A-Za-z._-]+) (https:\/\/pan\.ustc\.edu\.cn\/seafile\/seafhttp\/f\/[0-9a-f]+\/);$/.exec(line)
    if (!match || entries.has(match[1])) throw Error('更新跳转行无效或路径重复')
    entries.set(match[1], match[2])
  }
  if (!opened || !closed) throw Error('更新跳转表缺少 map 边界')
  return entries
}
export function addImmutableRedirect(text, route, link) {
  const entries = parseUpdateMap(text)
  const existing = entries.get(route)
  if (existing && existing !== link) throw Error(`已发布下载路径不能改指向：${route}`)
  if (existing) return text
  const result = text.replace(/\n\}\s*$/, `\n    ${route} ${link};\n}\n`)
  if (result === text) throw Error('更新跳转表缺少结束行')
  parseUpdateMap(result)
  return result
}
