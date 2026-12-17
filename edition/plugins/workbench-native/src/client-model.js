import {createSnapshotStore} from '@deepseek-ai/dsh-client-store'
import {pluginNotice, pluginMigrationSettled, shownPluginNotice} from './plugin-notice.js'

export function autoNotice(job) {
  if (job.state === 'error' || job.failed > 0 || job.excluded > 0) return {kind:job.imported > 0 ? 'partial' : 'failed', imported:job.imported}
  return job.imported > 0 ? {kind:'done', imported:job.imported} : null
}

export function importModel(remote, pickDirectory, refreshSessions) {
  const state = createSnapshotStore({job:null, busy:false, failed:false, notice:null, plugins:null})
  let disposed = false, timer, pluginTimer, pluginPolls = 0, generation = 0, refreshPending = false, refreshedJob, autoJob
  const update = patch => { if (!disposed) state.update(draft => Object.assign(draft, patch)) }
  const accept = async response => {
    if (!response.ok) throw Error('Import request failed')
    update({job:response.value, failed:false})
    // 只提示这个窗口看着走完的自动导入，重新加载窗口不重复提示。
    if (response.value.auto && ['scanning','ready','running'].includes(response.value.state)) autoJob = response.value.id
    if (response.value.auto && autoJob === response.value.id && ['complete','error'].includes(response.value.state)) {
      autoJob = undefined
      update({notice:autoNotice(response.value)})
    }
    if (!disposed && ['complete','error'].includes(response.value.state) && response.value.imported > 0 && refreshedJob !== response.value.id) {
      await refreshSessions()
      refreshedJob = response.value.id
    }
    if (!disposed && (['scanning','running'].includes(response.value.state) || (response.value.auto && response.value.state === 'ready'))) timer = setTimeout(refresh, 500)
  }
  async function run(operation) {
    if (disposed || state.getSnapshot().busy) return
    const current = generation
    clearTimeout(timer); update({busy:true, failed:false})
    try { const response = await operation(); if (current === generation && response !== null) await accept(response) }
    catch (error) { if (current === generation) update({failed:true}) }
    finally {
      update({busy:false})
      if (!disposed && refreshPending) { refreshPending = false; await refresh() }
    }
  }
  async function refresh() { await run(() => remote.importStatus()) }
  // 旧版插件在会话导入之后由 Host 重新安装，这里只等结果。问不到就不提示，不影响使用。
  async function watchPlugins() {
    clearTimeout(pluginTimer); pluginTimer = undefined
    if (disposed) return
    try {
      const response = await remote.pluginMigration()
      if (disposed || !response.ok) return
      update({plugins:pluginNotice(response.value)})
      if (!pluginMigrationSettled(response.value) && ++pluginPolls < 600) pluginTimer = setTimeout(watchPlugins, 3000)
    } catch { /* 下次打开窗口再问 */ }
  }
  return {
    state, refresh,
    reset() {
      generation++; clearTimeout(timer); update({job:null})
      if (state.getSnapshot().busy) refreshPending = true
      else void refresh()
    },
    // 优先让 Host 打开系统选择框；旧桌面壳没有时才用界面的选择框把路径交给 Host。
    choose:() => run(async () => {
      if (typeof remote.chooseImport === 'function') {
        const response = await remote.chooseImport()
        if (!response.ok) return response
        if (response.value.picker === 'canceled') return null
        if (response.value.picker === 'inspected') return {ok:true, value:response.value.status}
      }
      const source = await pickDirectory()
      return source === null || disposed ? null : remote.inspectImport(source)
    }),
    // 界面连上后请 Host 自动导入。失败不打断使用，用户仍可在设置页手动选择目录。
    detect:() => run(async () => {
      try {
        if (!['idle', undefined].includes(state.getSnapshot().job?.state)) return null
        const response = await remote.autoImport()
        if (response.ok && response.value.auto && response.value.state === 'error') autoJob = response.value.id
        return response.ok ? response : null
      } catch { return null }
      finally { void watchPlugins() }
    }),
    // 提示条已经显示或正在轮询时不重复问。
    recheckPlugins:() => { if (!disposed && pluginTimer === undefined && state.getSnapshot().plugins === null) void watchPlugins() },
    dismissNotice:() => update({notice:null}),
    dismissPlugins:() => {
      const shown = shownPluginNotice(state.getSnapshot().plugins)
      update({plugins:null}); void Promise.resolve().then(() => remote.acknowledgePluginMigration(shown)).catch(() => {})
    },
    confirm:jobId => run(() => remote.importData(jobId)),
    cancel:() => run(() => remote.cancelImport()),
    dispose() { disposed = true; clearTimeout(timer); clearTimeout(pluginTimer) },
  }
}
