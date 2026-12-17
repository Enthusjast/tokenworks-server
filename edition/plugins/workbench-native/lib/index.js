import {Remote, TypertRemoteService} from '@deepseek-ai/dsh-typert-protocol'
import {DataImporter} from './data-import.js'
import {exportDiagnostics} from './diagnostics.js'
import {startAutoImport, findMigrationSource} from './migration-source.js'
import {takeOverLegacyInstall} from './legacy-takeover.js'
import {adoptImportedAttachments} from './attachment-adopt.js'
import {startPluginMigration} from './plugin-migration.js'
import {archiveNotice, detachSubagentSessions, restoreLegacyArchive} from './legacy-archive.js'
import {migrateLegacySkills} from './skill-migration.js'
import {migrateLegacyModels, piAiEditor} from './model-migration.js'
import {migrateLegacyMemories} from './memory-migration.js'
import {bundledPackageNames, pausedNotice, readReleasedPackages, releasedNotice} from './released-packages.js'
import {containedNotice, createPluginContainment} from './plugin-containment.js'

export const name = 'workbench-native'

/**
 * Fold one stored session into the official projection cache, the way its first cold read would,
 * so the session list has its title and last activity without the session being opened.
 * The cache is an optional service; without it the list fills in when the session is visited.
 */
export async function indexImportedSession(ctx, id) {
  const cache = ctx.get('sessionProjectionCache')
  if (typeof cache?.coldSnapshot !== 'function') return indexByResume(ctx, id)
  const read = await ctx.sessionPersistence.open(id, 'read')
  try {
    const { events } = await read.read()
    cache.coldSnapshot(read.header, read.inheritedEventCount, events)
    return true
  } finally { await read.close() }
}

/**
 * DSH 0.3 removed coldSnapshot (upgrade guide session-state-map): the cache now
 * writes rows only from a constructed Session. A Session list row without them
 * still lists, untitled, until it is opened. Resume the imported session once
 * through the official Agent registry and dispose it, which is what opening it
 * does: the cache writes its rows on dispose. A live session is left alone.
 * This stores the resume marker in the imported log, as a first visit would.
 */
async function indexByResume(ctx, id) {
  const agents = ctx.get('agents')
  if (typeof agents?.resume !== 'function' || !ctx.get('sessionProjectionCache')) return false
  if (agents.get?.(id)) return false
  const handle = await agents.resume({ resumeSessionId: id })
  await handle.dispose()
  return true
}

/**
 * 用户在会话里最后一次发消息的时间（毫秒）；没发过为 undefined，会话已不存在（用户删了）为 null。只读，不改会话。
 * 只看用户消息：打开会话、生成标题等可能追加别的记录，不算续聊。
 */
export async function lastActivity(ctx, id) {
  if (!await ctx.sessionPersistence.stat(id)) return null
  const read = await ctx.sessionPersistence.open(id, 'read')
  try {
    const { events } = await read.read()
    let last
    for (const event of events) {
      if (event?.type === 'user/message' && Number.isFinite(event.time) && (last === undefined || event.time > last)) last = event.time
    }
    return last
  } finally { await read.close() }
}
const initializers = []

export default class Workbench extends TypertRemoteService {
  static inject = ['profileContext', 'sessionPersistence', 'workspaceRegistry', 'productComponents']
  constructor(ctx) {
    super(ctx, 'workbench')
    for (const initialize of initializers) initialize.call(this)
    this.released = releasedNotice({profileDir:ctx.profileContext.dir, home:ctx.profileContext.home})
    this.paused = pausedNotice({profileDir:ctx.profileContext.dir, home:ctx.profileContext.home})
    this.archives = archiveNotice({home:ctx.profileContext.home})
    this.contained = containedNotice({home:ctx.profileContext.home})
    this.containPlugins()
    this.importer = new DataImporter({
      home:ctx.profileContext.home, persistence:ctx.sessionPersistence,
      register:async (cwd, id) => (await ctx.workspaceRegistry.create(cwd)).attachSession(id),
      archive:id => ctx.workspaceRegistry.archiveSession(id),
      pin:id => ctx.workspaceRegistry.pinSession(id),
      index:id => indexImportedSession(ctx, id),
      adopt:() => adoptImportedAttachments(ctx.profileContext.home),
    })
    // A confirmed import finishes before unloading its persistence provider.
    ctx.effect(() => () => this.importer.close())
    ctx.effect(() => {
      const abort = new AbortController()
      const log = message => { ctx.logger.info(message); console.log(message) }
      // 0.2.201–0.2.206 导入时把子代理会话也挂进了工作区，其中空白子代理会让新建会话报 session/agent-busy；启动时摘除关联，原文件保留。
      this.subagentsDetached = detachSubagentSessions({
        registry:ctx.workspaceRegistry, persistence:ctx.sessionPersistence,
        sessions:ctx.get('sessions'), signal:abort.signal, log,
      }).catch(error => { if (!abort.signal.aborted) log(`tokenworks-import: subagents not detached: ${error?.code ?? 'error'}`) })
      return async () => { abort.abort(); await this.subagentsDetached }
    })
  }
  // 用户自装的插件在事件监听里出程序错误时跳过它、停用它，不连累新建会话，见 plugin-containment.js。
  // 旧的官方底座（没有 events.contain）上不做。
  containPlugins() {
    const ctx = this.ctx
    if (typeof ctx.events?.contain !== 'function') return
    const log = message => { ctx.logger.warn(message); console.warn(message) }
    const containment = createPluginContainment({home:ctx.profileContext.home, log, bundled:() => bundledPackageNames(),
      listBundles:async () => (await ctx.get('pluginManager')?.listBundles()) ?? [],
      // 停用写进插件配置，用户可以在「插件」页重新打开。没有热重载时到下次启动才真正停下，这期间仍由隔离兜着。
      disable:async name => {
        const result = await ctx.get('pluginManager')?.setBundleEnabled(name, false)
        return result !== undefined && result.error === undefined && result.application !== 'failed'
      },
      report:event => ctx.get('tokenworksBootstrap')?.reporting?.note(event)})
    ctx.effect(() => ctx.events.contain(containment), 'tokenworks: contain user plugins')
    const refresh = () => void containment.refresh()
    ctx.on('plugin-manager/changed', refresh)
    ctx.inject(['pluginManager'], refresh)
    refresh()
  }
  // 界面连上时调用。导入在 Host 内进行，窗口重新加载不会打断；同一次运行只启动一次。
  async autoImport() {
    // 同时写到标准输出，进入桌面日志；只有状态和计数，不含路径和会话内容。
    const log = message => { this.ctx.logger.info(message); console.log(message) }
    // 0.2.201 导入的会话，图片附件没有放进附件库，续聊会报附件缺失；每次启动补一次，已补过的只是查一遍目录。
    this.adopted ??= adoptImportedAttachments(this.ctx.profileContext.home)
      .then(count => { if (count) log(`tokenworks-import: attachments adopted=${count}`) })
      .catch(error => log(`tokenworks-import: attachments not adopted: ${error?.code ?? 'error'}`))
    await this.adopted
    await this.subagentsDetached
    if (process.env.TOKENWORKS_APP_ID === 'cn.edu.ustc.tokenworks.nightly') return this.importer.status()
    // 导入结束后（或确实没有旧数据）再清理旧版程序，见 legacy-takeover.js；只在 Windows 正式身份上生效。
    this.autoStart ??= startAutoImport({importer:this.importer, targetHome:this.ctx.profileContext.home, log})
      .then(({settled}) => {
        // 会话导入走完（或确实没有旧数据、或没走完）之后再装旧版的插件，两件事不抢磁盘。只走一次，见 plugin-migration.js。
        void settled.catch(() => false).then(async () => { this.plugins ??= startPluginMigration({home:this.ctx.profileContext.home,
          findSource:async () => (await findMigrationSource())?.source ?? null, pluginManager:this.ctx.get('pluginManager'),
          bundled:await bundledPackageNames(), log}) })
        // 0.2.201、0.2.202 导入时没有带上旧版的归档状态：补一次，只走一次；导入后又续聊过的不动，见 legacy-archive.js。
        void settled.catch(() => false).then(() => { this.archiveRestored ??= restoreLegacyArchive({home:this.ctx.profileContext.home,
          findSource:async () => (await findMigrationSource())?.source ?? null, registry:this.ctx.workspaceRegistry,
          cwdOf:async id => (await this.ctx.sessionPersistence.stat(id))?.header.cwd, lastActivity:id => lastActivity(this.ctx, id), log})
          .catch(error => log(`tokenworks-import: archive not restored: ${error?.code ?? 'error'}`))
          .finally(() => { this.archiveSettled = true }) })
        // 旧版的个人技能：交给技能管理插件导入，见 skill-migration.js。该插件未启用时不做，下次启动再看。
        void settled.catch(() => false).then(() => {
          const skills = this.ctx.get('skillManager')
          if (typeof skills?.importDirectory !== 'function') return
          this.skills ??= migrateLegacySkills({home:this.ctx.profileContext.home,
            findSource:async () => (await findMigrationSource())?.source ?? null, importDirectory:path => skills.importDirectory(path), log})
            .catch(error => log(`tokenworks-import: skills not imported: ${error?.code ?? 'error'}`)) })
        // 旧版里自己添加的模型服务（个人 API 等）：0.2.201–0.2.208 导入时没有带上，升级后「自定义模型全没了」。
        // 经配置编辑器补回新版没有的服务商，只做一次；Key 不迁移，要在设置页重新填，见 model-migration.js。
        void settled.catch(() => false).then(() => {
          this.models ??= migrateLegacyModels({home:this.ctx.profileContext.home,
            findSource:async () => (await findMigrationSource())?.source ?? null,
            editor:() => piAiEditor(this.ctx.get('configEditor')), reserved:['ustc-llm'], log})
            .catch(error => log(`tokenworks-import: models not imported: ${error?.code ?? 'error'}`)) })
        // 旧版的本地记忆：交给记忆插件导入，见 memory-migration.js。该插件未启用时不做，下次启动再看。
        void settled.catch(() => false).then(() => {
          const memories = this.ctx.get('localMemories')
          if (typeof memories?.importData !== 'function') return
          this.memories ??= migrateLegacyMemories({home:this.ctx.profileContext.home,
            findSource:async () => (await findMigrationSource())?.source ?? null, importData:document => memories.importData(document), log})
            .catch(error => log(`tokenworks-import: memories not imported: ${error?.code ?? 'error'}`)) })
        // 用户自己装过 npm 上的 @eduwork/dsh-memory（启动时已被停用，见 released-packages.js）：它把记忆存在数据目录的
        // memory.sqlite3 里，与 109 同一格式。导入内置的记忆插件；每次停用只做一次，原文件不改。
        void settled.catch(() => false).then(async () => {
          const memories = this.ctx.get('localMemories')
          if (typeof memories?.importData !== 'function') return
          const home = this.ctx.profileContext.home
          const release = (await readReleasedPackages(this.ctx.profileContext.dir)).findLast(entry => entry.name === '@eduwork/dsh-memory')
          if (!release) return
          this.userMemories ??= migrateLegacyMemories({home, findSource:async () => home, importData:document => memories.importData(document), log,
            marker:'.tokenworks-user-memory-import.json', key:release.releasedAt, label:'user-memories'})
            .catch(error => log(`tokenworks-import: user-memories not imported: ${error?.code ?? 'error'}`)) })
        void settled.then(ready => ready && takeOverLegacyInstall({log}))
          .catch(error => log(`tokenworks-legacy: did not finish: ${error?.code ?? 'error'}`)) })
      .catch(error => { this.archiveSettled = true; log(`tokenworks-import: auto import did not start: ${error?.code ?? 'error'}`) })
    await this.autoStart
    return this.importer.status()
  }
  // 手动导入的来源目录由 Host 打开系统文件夹选择框取得，路径不经过界面，界面里注入的内容无法指定别的目录。
  // 桌面壳还没有提供目录选择（desktopServices.pickDirectory）时返回 unavailable，界面退回自己的选择框。
  async chooseImport() {
    const pick = this.nativeDirectoryPicker()
    if (!pick) return {picker:'unavailable', status:this.importer.status()}
    if (['running', 'scanning'].includes(this.importer.status().state)) throw Error('已有数据检查或导入正在进行，请等待完成。')
    const source = await pick()
    if (typeof source !== 'string' || !source) return {picker:'canceled', status:this.importer.status()}
    return {picker:'inspected', status:this.importer.preview(source)}
  }
  nativeDirectoryPicker() {
    const services = this.ctx.get('desktopServices')
    if (typeof services?.pickDirectory !== 'function' || services.canPickDirectory?.() === false) return null
    return () => services.pickDirectory()
  }
  // 界面传来的路径只在没有系统选择框时接受（旧桌面壳的退路）；有系统选择框时一律拒绝。
  inspectImport(source) {
    if (this.nativeDirectoryPicker()) throw Error('请使用系统文件夹选择框选择旧数据目录。')
    return this.importer.preview(source)
  }
  importData(jobId) { return this.importer.start(jobId) }
  cancelImport() { return this.importer.cancel() }
  importStatus() { return this.importer.status() }
  async pluginMigration() {
    const [released, archived, contained, paused] = await Promise.all([this.released.pending().catch(() => []), this.archives.pending().catch(() => 0),
      this.contained.pending().catch(() => []), this.paused.pending().catch(() => [])])
    // waiting：归档补修还没走完，归档数可能稍后才有，界面要接着问。
    return {...this.plugins?.status() ?? {state:'idle', acknowledged:true, results:[]}, released, archived, contained, paused, waiting:this.archiveSettled !== true}
  }
  /**
   * 用户关掉提示条。只把用户看到的那些标为已读：看到时重装还没出结果、之后才写出的归档数或停用记录，下次照常提示。
   * @param {{results:boolean, archived:number, released:string[], contained?:string[], paused?:string[]}} shown
   */
  async acknowledgePluginMigration(shown = {results:false, archived:0, released:[], contained:[], paused:[]}) {
    const migration = shown.results && this.plugins?.status().state !== 'running' ? this.plugins?.acknowledge() : undefined
    await Promise.all([migration, this.released.acknowledge(shown.released).catch(() => {}), this.archives.acknowledge(shown.archived).catch(() => {}),
      this.contained.acknowledge(shown.contained ?? []).catch(() => {}), this.paused.acknowledge(shown.paused ?? []).catch(() => {})])
    return this.pluginMigration()
  }
  async exportDiagnostics() {
    return exportDiagnostics({logs:process.env.TOKENWORKS_DESKTOP_LOG_DIR,home:this.ctx.profileContext.home,
      inventory:await this.ctx.productComponents.list(),importStatus:this.importer.status(),
      contentUpdate:this.ctx.get('tokenworksUpdates')?.status()})
  }
}

for (const method of ['autoImport','chooseImport','inspectImport','importData','cancelImport','importStatus','pluginMigration','acknowledgePluginMigration','exportDiagnostics']) {
  Remote(method)(Workbench.prototype[method], {kind:'method', name:method, static:false, private:false,
    addInitializer(initialize) { initializers.push(initialize) },
  })
}
