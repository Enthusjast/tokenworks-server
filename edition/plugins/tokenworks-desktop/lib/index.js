import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { readFile } from 'node:fs/promises'
import z from '@deepseek-ai/schemastery'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as skillControl from '@chatecnu-work/dsh-skill-control-native'
import { ConfigurationUpdates } from './configuration-updates.js'
import { ConfigurationStartup } from './configuration-startup.js'
import ConfigurationService from './configuration-service.js'
import WorkspaceSkillsService from './workspace-skills-service.js'

export const name = 'tokenworks-desktop'
export const inject = ['profileContext']
// 用户可改的偏好，存在本机的配置里，界面在通用设置（src/plugin-authoring-row.js）。
// allowPluginAuthoring：是否开放安装第三方插件和让 Agent 创建插件，默认打开（负责人 2026-11-13 决定），用户可关闭。
export const Config = z.object({
  allowPluginAuthoring: z.boolean().default(true).volatile(),
})

/** Host-only deployment data and the browser launcher used by the bundled OIDC plugin. */
export async function apply(ctx, config) {
  // 宿主侧也读这个开关：关闭时插件管理拒绝安装（界面入口之外，Agent 的 plugin 工具和创造模式的安装也走这里）。
  // 字段是 volatile，取值时读当前值，不必重启。
  ctx.provide('pluginAuthoringPolicy', { allowed: () => {
    const field = config?.allowPluginAuthoring
    return (typeof field?.get === 'function' ? field.get() : field) !== false
  } })
  const publisher = JSON.parse(await readFile(new URL('../publisher-bootstrap.json', import.meta.url), 'utf8'))
  const environment = JSON.parse(await readFile(new URL('../build.json', import.meta.url), 'utf8'))
  const updates = new ConfigurationUpdates({
    publisher, home: ctx.profileContext.home,
    environment: { ...environment, capabilities: ['package:@eduwork/dsh-oidc'] },
  })
  let consumersReady=false
  ctx.inject(['oidcAccounts','tokenworksBootstrap'],scope=>{
    consumersReady=true
    scope.effect(()=>()=>{ consumersReady=false })
  })
  const startup=new ConfigurationStartup({updates,
    seed:join(ctx.profileContext.home,'tokenworks/signed-configuration.json'),
    publish:configuration=>ctx.provide('tokenworksConfiguration',configuration),healthy:()=>consumersReady,
  })
  ctx.effect(()=>()=>startup.close())
  await startup.start()
  ctx.plugin(ConfigurationService,startup)
  ctx.plugin(HistoryIndexProgress)
  ctx.plugin(skillControl, {
    providerName: 'tokenworks', includeDefaultRoots: false, watch: false,
    skillDir: fileURLToPath(new URL('../skills/', import.meta.url)),
  })
  // 工作区技能要先经用户允许（审计 A4）：界面在输入框上方列出待允许的技能，经这个服务记下允许。
  ctx.plugin(WorkspaceSkillsService, {
    home: ctx.profileContext.home,
    bundledSkillDir: fileURLToPath(new URL('../skills/', import.meta.url)).replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked'),
  })
}

// 只暴露当前调用的计数，不向界面传递历史内容、查询文本或会话列表。
const progressInitializers = []
class HistoryIndexProgress extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, 'tokenworksHistoryIndex')
    for (const initialize of progressInitializers) initialize.call(this)
    this.lookup = id => ctx.get('localMemories')?.searchProgress?.get(id) ?? null
  }

  async progress(callId) { return this.lookup(callId) }
}
Remote('progress')(HistoryIndexProgress.prototype.progress, {
  kind: 'method', name: 'progress', static: false, private: false,
  addInitializer(initialize) { progressInitializers.push(initialize) },
})
