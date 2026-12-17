// 旧版插件重新安装的结果提示。只在有结果、用户还没看过、并且这一轮已经停下时显示。
// 同一条提示里还说明启动时被停用的、与内置插件同名的用户安装包（released），以及归档补修归档了几个对话（archived），
// 这两条不用等重装走完。出程序错误后被停用的用户自装插件（contained，见 lib/plugin-containment.js）、底座换版本线后
// 暂停的没声明兼容范围的用户自装插件（paused）也在这里说。
const GROUPS = [
  ['installed', ['installed', 'restart']],
  ['incompatible', ['incompatible']],
  ['failed', ['failed', 'needs-approval', 'missing-source']],
  ['manual', ['manual']],
]

/** @returns {{installed:string[],incompatible:string[],failed:string[],manual:string[],released:string[],contained:string[],paused:string[],archived:number,restart:boolean}|null} */
export function pluginNotice(status) {
  if (!status) return null
  const released = status.released ?? [], archived = status.archived ?? 0, contained = status.contained ?? [], paused = status.paused ?? []
  const results = status.state !== 'running' && !status.acknowledged ? status.results ?? [] : []
  if (!results.length && !released.length && !archived && !contained.length && !paused.length) return null
  const notice = { restart: results.some(item => item.outcome === 'restart'), released, archived, contained, paused }
  for (const [key, outcomes] of GROUPS) notice[key] = results.filter(item => outcomes.includes(item.outcome)).map(item => item.name)
  return notice
}

/** 还要不要继续问 Host：没开始或正在装时继续，走完或已有结果时停。 */
export const pluginMigrationSettled = status => status?.waiting !== true
  && (status?.state === 'done' || (status?.state === 'idle' && status.results?.length > 0))

/** 提示条上用户看到了什么，关掉时告诉 Host，只把这些标为已读。 */
export const shownPluginNotice = notice => ({
  results: (notice?.installed?.length ?? 0) + (notice?.incompatible?.length ?? 0) + (notice?.failed?.length ?? 0) + (notice?.manual?.length ?? 0) > 0,
  archived: notice?.archived ?? 0, released: notice?.released ?? [], contained: notice?.contained ?? [], paused: notice?.paused ?? [],
})

export function pluginNoticeText(notice, text) {
  const list = names => names.join('、')
  const migrated = notice.installed.length + notice.incompatible.length + notice.failed.length + (notice.manual?.length ?? 0) > 0
  return [
    notice.archived ? text('archiveRestored').replace('{n}', String(notice.archived)) : '',
    notice.contained?.length ? text('pluginsContained').replace('{names}', list(notice.contained)) : '',
    notice.paused?.length ? text('pluginsPaused').replace('{names}', list(notice.paused)) : '',
    notice.released?.length ? text('pluginsBuiltin').replace('{names}', list(notice.released)) : '',
    notice.installed.length ? text('pluginsInstalled').replace('{n}', String(notice.installed.length)).replace('{names}', list(notice.installed)) + (notice.restart ? text('pluginsRestart') : '') : '',
    notice.incompatible.length ? text('pluginsIncompatible').replace('{names}', list(notice.incompatible)) : '',
    notice.failed.length ? text('pluginsFailed').replace('{names}', list(notice.failed)) : '',
    notice.manual?.length ? text('pluginsManual').replace('{names}', list(notice.manual)) : '',
    migrated ? text('pluginsSettings') : '',
  ].filter(Boolean).join('')
}
