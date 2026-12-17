// 在应用内的地址 /eduwork-user-guide/ 提供随包使用教程，离线可读；并保存新手引导是否已看过。
// tourSeen 为 volatile 字段：DSH 设置服务按插件条目 id（tokenworks-guide）写入 cordis.patch.yml。
import z from '@deepseek-ai/schemastery'
import { ROUTE, createGuideHandler } from './serve.js'

export const name = 'tokenworks-guide'
export const inject = ['webServer']

export const Config = z.object({
  tourSeen: z.boolean().default(false).volatile(),
})

export function apply(ctx) {
  // 引导状态不在插件配置页显示表单。
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  // DSH 0.3 routes default to auth 'required'. The guide is the same public page as the download site and
  // loads in a sandboxed iframe, so it stays anonymous as it was on 0.2.2-rc.5.
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: ROUTE, auth: 'anonymous', handler: createGuideHandler() }), 'tokenworks-guide: route')
}
